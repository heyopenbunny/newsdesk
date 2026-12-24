// Fetching addresses that a user typed in (feeds they add, and the article pages of those feeds).
// Such an address must never reach this computer or the local network: every connection, including
// each redirect, is checked after DNS lookup against private, loopback and link-local ranges, so a
// name that resolves (or re-resolves) to 127.0.0.1 or 192.168.x.x is refused. Only http(s), at most
// MAX_BYTES, within the time limit. Same result shape as feed-parse's fetchText.
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import { Agent, fetch } from 'undici';

const MAX_BYTES = 5 * 1024 * 1024;
// Like feed-parse: an honest feed-reader name first, a browser-like one for sites that refuse it.
const UA = 'Newsdesk/0.2 (RSS reader; +https://github.com/newsdesk-oss/newsdesk)';
const UA_BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 NewsdeskBot/0.1';

// Separate lists per family: a BlockList checks IPv4 against IPv6 rules too, and odd ones match
// every IPv4 address (::1/128 matched 8.8.8.8 in testing).
const blocked4 = new net.BlockList(), blocked6 = new net.BlockList();
// (198.18.0.0/15 isn't blocked: proxy tools answer every DNS name with an address there.)
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked4.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) blocked6.addSubnet(a, p, 'ipv6');

// This machine's own addresses and the networks they're on (its LAN, including a global IPv6 /64
// that the special ranges above don't cover), refreshed every 5 minutes as networks change.
let own4 = new net.BlockList(), own6 = new net.BlockList();
function refreshOwn() {
  const l4 = new net.BlockList(), l6 = new net.BlockList();
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const i of addrs || []) {
      try {
        if (i.family === 'IPv4' || i.family === 4) l4.addSubnet(i.address, Math.min(32, Math.max(16, Number(i.cidr?.split('/')[1]) || 24)), 'ipv4');
        else l6.addSubnet(i.address.split('%')[0], Math.min(64, Number(i.cidr?.split('/')[1]) || 64), 'ipv6');
      } catch {}
    }
  }
  own4 = l4; own6 = l6;
}
refreshOwn();
setInterval(refreshOwn, 5 * 60e3).unref();

// IPv4 inside an IPv6 address: mapped (::ffff:a.b.c.d), NAT64 (64:ff9b::a.b.c.d, used by DNS64
// networks for ordinary public sites) and 6to4 (2002:aabb:ccdd::) are judged by the IPv4 address.
function embeddedV4(ip) {
  const groups = expand6(ip);
  if (!groups) return null;
  const v4 = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  // (an IPv4-compatible ::/96 range in a BlockList matches every IPv4 address, so these are decoded here)
  if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) return v4(groups[6], groups[7]);
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return v4(groups[6], groups[7]);
  if (groups[0] === 0x2002) return v4(groups[1], groups[2]);
  return null;
}
function expand6(ip) {
  let s = ip.split('%')[0];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) { const [a, b, c, d] = dotted[1].split('.').map(Number); s = s.slice(0, -dotted[1].length) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16); }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [], t = tail !== undefined && tail ? tail.split(':') : [];
  const fill = s.includes('::') ? 8 - h.length - t.length : 0;
  const all = [...h, ...Array(fill).fill('0'), ...t].map((x) => parseInt(x || '0', 16));
  return all.length === 8 && all.every((n) => n >= 0 && n <= 0xffff) ? all : null;
}

export function isPrivateAddress(ip) {
  const family = net.isIP(ip);
  if (!family) return true;
  if (family === 4) return blocked4.check(ip, 'ipv4') || own4.check(ip, 'ipv4');
  const v4 = embeddedV4(ip);
  if (v4) return blocked4.check(v4, 'ipv4') || own4.check(v4, 'ipv4');
  return blocked6.check(ip, 'ipv6') || own6.check(ip, 'ipv6');
}

// dns.lookup with every answer checked; refuses the connection if any address is private.
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family }];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error('address not allowed (this computer or local network)'), { code: 'ENOTALLOWED' }));
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}
const agent = new Agent({ connect: { lookup: guardedLookup, timeout: 10e3 } });

export class FetchRefused extends Error {}

// Checks a typed address before any request: http(s) only, no credentials, no literal private IP.
export function checkUrl(input) {
  let url;
  try { url = new URL(String(input).trim()); } catch { throw new FetchRefused("That doesn't look like a web address."); }
  if (!/^https?:$/.test(url.protocol)) throw new FetchRefused('Only http and https addresses work.');
  if (url.username || url.password) throw new FetchRefused('Addresses with a user name or password are not allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? isPrivateAddress(host) : /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan)$/i.test(host)) {
    throw new FetchRefused('Addresses on this computer or your local network are not allowed.');
  }
  return url;
}

// fetch() with the guard: redirects followed by hand (at most 5), each address checked — literal IPs
// never reach the DNS hook, so checkUrl runs on every hop as well.
export async function safeFetch(input, { headers = {}, signal, timeoutMs = 15000 } = {}) {
  let url = checkUrl(input);
  signal ??= AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop < 6; hop++) {
    let res;
    try { res = await fetch(url, { headers, redirect: 'manual', signal, dispatcher: agent }); }
    catch (e) {
      const cause = e.cause || e;
      if (cause.code === 'ENOTALLOWED') throw new FetchRefused('Addresses on this computer or your local network are not allowed.');
      if (e.name === 'TimeoutError' || cause.name === 'TimeoutError' || e.name === 'AbortError') throw new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`);
      throw new Error(cause.code === 'ENOTFOUND' ? "couldn't find that site" : cause.message || e.message);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res.body?.cancel().catch(() => {});
      url = checkUrl(new URL(res.headers.get('location'), url).href);
      continue;
    }
    return Object.assign(res, { finalUrl: url.href });
  }
  throw new Error('too many redirects');
}

export async function safeFetchText(input, { timeoutMs = 15000, etag, lastModified, maxBytes = MAX_BYTES } = {}) {
  const headers = { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5' };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;
  let res = await safeFetch(input, { headers, timeoutMs });
  if ([403, 405, 406, 429].includes(res.status)) {
    res.body?.cancel().catch(() => {});
    res = await safeFetch(input, { headers: { ...headers, 'User-Agent': UA_BROWSER }, timeoutMs });
  }
  if (res.status === 304) return { status: 304, url: res.finalUrl, text: '' };
  if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
  if (Number(res.headers.get('content-length')) > maxBytes) { res.body?.cancel().catch(() => {}); throw new Error('larger than 5 MB'); }
  const chunks = []; let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > maxBytes) throw new Error('larger than 5 MB');
    chunks.push(c);
  }
  const buf = Buffer.concat(chunks);
  const ct = res.headers.get('content-type') || '';
  const declared = (ct.match(/charset=([\w-]+)/i) || buf.subarray(0, 200).toString('latin1').match(/encoding=["']([\w-]+)/i) || [])[1];
  let text;
  try { text = new TextDecoder(declared && !/utf-?8/i.test(declared) ? declared : 'utf-8').decode(buf); }
  catch { text = buf.toString('utf8'); }
  return { status: res.status, url: res.finalUrl, text, contentType: ct, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
}
