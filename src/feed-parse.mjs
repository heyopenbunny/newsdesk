// Fetch + parse RSS 2.0, Atom and RSS 1.0 (RDF) into one item shape. Shared by the feed
// validator and the ingestion worker.
import { XMLParser } from 'fast-xml-parser';

// Two ways to introduce ourselves. Most sites serve feeds to a browser-like client; some (e.g.
// The Guardian) reject a client that claims to be Chrome but isn't, and serve an honestly named
// feed reader instead. Start browser-like, switch for a site that refuses, and remember per site.
const UA_BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 NewsdeskBot/0.1';
const UA_READER = 'Newsdesk/0.2 (RSS reader; +https://github.com/newsdesk-oss/newsdesk)';
const preferReader = new Set();   // hosts that refused the browser-like name
// A bot-check page instead of the feed: try again later, don't treat the feed as broken.
const CHALLENGE = /<title>\s*(Client Challenge|Just a moment|Attention Required|Access denied)|challenge-platform|cf-chl-/i;
const isRefusal = (r) => r.status === 403 || r.status === 406 || r.status === 429 || r.challenge;

async function fetchOnce(url, ua, { timeoutMs, etag, lastModified }) {
  const headers = { 'User-Agent': ua, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5' };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 304) return { status: 304, url: res.url, text: '' };
  if (!res.ok) return { status: res.status };
  const buf = Buffer.from(await res.arrayBuffer());
  // Most feeds are UTF-8; honour an explicit legacy charset if one is declared.
  const ct = res.headers.get('content-type') || '';
  const declared = (ct.match(/charset=([\w-]+)/i) || buf.subarray(0, 200).toString('latin1').match(/encoding=["']([\w-]+)/i) || [])[1];
  let text;
  try { text = new TextDecoder(declared && !/utf-?8/i.test(declared) ? declared : 'utf-8').decode(buf); }
  catch { text = buf.toString('utf8'); }
  const challenge = /html/i.test(ct) && CHALLENGE.test(text.slice(0, 4000));
  return { status: res.status, url: res.url, text, challenge, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
}

export async function fetchText(url, { timeoutMs = 15000, etag, lastModified } = {}) {
  const host = new URL(url).host;
  const first = preferReader.has(host) ? UA_READER : UA_BROWSER;
  let r = await fetchOnce(url, first, { timeoutMs, etag, lastModified });
  if (isRefusal(r)) {
    const other = first === UA_READER ? UA_BROWSER : UA_READER;
    const r2 = await fetchOnce(url, other, { timeoutMs, etag, lastModified });
    if (!isRefusal(r2)) {
      if (other === UA_READER) preferReader.add(host); else preferReader.delete(host);
      r = r2;
    }
  }
  if (r.challenge) throw new Error('bot check page (will retry)');
  if (r.status !== 304 && !r.text) throw new Error(`HTTP ${r.status}`);
  return r;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: false,
  textNodeName: '#text',
  cdataPropName: false,
  // The library's default limits (1,000 entity uses, 100 KB expanded) are hit by ordinary long
  // feeds full of &amp; in photo URLs (The Guardian World). Raise them for normal entities, keep
  // the DOCTYPE-entity guards tight (that's where expansion attacks live).
  processEntities: { enabled: true, maxTotalExpansions: 200000, maxExpandedLength: 20_000_000, maxExpansionDepth: 10, maxEntityCount: 100 },
  htmlEntities: true,
  isArray: (name) => ['item', 'entry', 'link', 'category', 'media:content', 'media:thumbnail', 'enclosure'].includes(name),
});

const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const txt = (v) => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return String(v['#text'] ?? '');
  return String(v);
};

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
// Script/style blocks removed with indexOf, not a lazy regex: "<script" repeated with no closing tag
// made that regex scan to the end each time (seconds to minutes on a hostile feed).
function dropBlocks(s) {
  let out = '', i = 0;
  const low = s.toLowerCase();
  for (;;) {
    const a = low.indexOf('<script', i), b = low.indexOf('<style', i);
    const start = a < 0 ? b : b < 0 ? a : Math.min(a, b);
    if (start < 0) return out + s.slice(i);
    const tag = start === a ? '</script' : '</style';
    const end = low.indexOf(tag, start);
    out += s.slice(i, start) + ' ';
    if (end < 0) return out;                           // unclosed: drop the rest
    const close = low.indexOf('>', end);
    i = close < 0 ? s.length : close + 1;
  }
}
const MAX_FIELD = 20000;     // titles and summaries are cut to a few hundred characters anyway
export function stripHtml(s) {
  return dropBlocks(String(s || '').slice(0, MAX_FIELD))
    .replace(/<[^>]{0,2000}>/g, ' ')
    .replace(/&(#?\w+);/g, (m, e) => ENTITY[e] ?? (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : m))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(v) {
  const s = txt(v).trim();
  if (!s) return null;
  const d = new Date(s);
  if (!isNaN(d)) return d > new Date(Date.now() + 36e5) ? null : d; // drop future-dated junk
  // Some Indian feeds use "21 Dec 2026 10:05 PM IST"-style strings.
  const m = s.replace(/\bIST\b/, '+0530');
  const d2 = new Date(m);
  return isNaN(d2) ? null : d2;
}

function firstImage(it, html) {
  // Several sizes of one photo (The Guardian: 140/460/700 px): take the widest.
  const media = arr(it['media:content']).filter((m) => m?.['@_url'] && (!m['@_medium'] || m['@_medium'] === 'image') && !/\.(mp4|mp3|m3u8)(\?|$)/i.test(m['@_url']));
  if (media.length) return media.reduce((a, b) => ((+b['@_width'] || 0) > (+a['@_width'] || 0) ? b : a))['@_url'];
  for (const m of arr(it['media:thumbnail'])) if (m?.['@_url']) return m['@_url'];
  const group = it['media:group'];
  if (group) for (const m of arr(group['media:content'])) if (m?.['@_url'] && /image/.test(m['@_type'] || m['@_medium'] || 'image')) return m['@_url'];
  for (const e of arr(it.enclosure)) if (e?.['@_url'] && /^image\//.test(e['@_type'] || '')) return e['@_url'];
  if (it.image?.img?.['@_src']) return it.image.img['@_src'];          // <image><img src=…></image> (Express PK)
  if (it.image) return txt(it.image.url ?? it.image) || null;
  const m = /<img[^>]+src=["']([^"']+)["']/i.exec(html || '');
  return m ? m[1] : null;
}

function atomLink(links) {
  const ls = arr(links);
  const alt = ls.find((l) => typeof l === 'object' && (!l['@_rel'] || l['@_rel'] === 'alternate')) || ls[0];
  return typeof alt === 'object' ? alt?.['@_href'] : txt(alt);
}

export function parseFeed(xml) {
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml.slice(0, 3000))) throw new Error('not a feed');
  const doc = parser.parse(xml);
  let title = '', raw = [], kind;
  if (doc.rss) {
    kind = 'rss';
    const ch = doc.rss.channel || {};
    title = txt(ch.title);
    raw = arr(ch.item);
  } else if (doc.feed) {
    kind = 'atom';
    title = txt(doc.feed.title);
    raw = arr(doc.feed.entry);
  } else if (doc['rdf:RDF']) {
    kind = 'rdf';
    title = txt(doc['rdf:RDF'].channel?.title);
    raw = arr(doc['rdf:RDF'].item);
  } else throw new Error('unknown feed format');

  const items = raw.map((it) => {
    const html = txt(it['content:encoded']) || txt(it.content) || txt(it.description) || txt(it.summary);
    const link = kind === 'atom' ? atomLink(it.link) : txt(arr(it.link)[0]) || txt(it.guid);
    return {
      guid: txt(it.guid) || txt(it.id) || link,
      title: stripHtml(txt(it.title)),
      link: (link || '').trim(),
      summary: cleanSummary(stripHtml(txt(it.description) || txt(it.summary) || html)).slice(0, 600),
      publishedAt: parseDate(it.pubDate ?? it.published ?? it.updated ?? it['dc:date']),
      image: firstImage(it, html),
      author: stripHtml(txt(it['dc:creator']) || txt(it.author?.name ?? it.author)),
      tags: arr(it.category).map((c) => stripHtml(typeof c === 'object' ? c['@_term'] ?? c['#text'] : c)).filter(Boolean).slice(0, 10),
    };
  }).filter((i) => i.title && /^https?:\/\//.test(i.link));
  return { kind, title: stripHtml(title), items };
}

// Feed boilerplate that isn't part of the story: "Read More: <url>", WordPress's "The post X
// appeared first on Y.", "Continue reading…", bare links.
export function cleanSummary(s) {
  return String(s || '')
    .replace(/\s*(read more|continue reading|read full story|click here)\b[\s:.…-]*(https?:\/\/\S+)?\s*$/i, '')
    .replace(/\s*the post .{3,200}? appeared first on .{2,120}?\.?\s*$/i, '')
    .replace(/\s*https?:\/\/\S+/g, '')
    .replace(/\s*(\[…\]|\[\.\.\.\]|…)\s*$/, '…')
    .trim();
}

// <link rel="alternate" type="application/rss+xml|atom+xml" href="..."> on a publisher homepage.
export async function discoverFeeds(home) {
  const { text, url } = await fetchText(home);
  const out = [];
  for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel=["']?alternate/i.test(tag) || !/type=["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
    if (href) out.push(new URL(href.replace(/&amp;/g, '&'), url).href);
  }
  return [...new Set(out)];
}


// The picture a news page declares for sharing (og:image / twitter:image), for feeds whose
// items carry no photo. Only the page head is looked at.
export function pagePhoto(html, pageUrl) {
  const head = html.slice(0, 200000);
  for (const key of ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src']) {
    const re = new RegExp(`<meta[^>]{1,1000}?(?:property|name)=["']${key.replace(/:/g, '\\:')}["'][^>]{0,1000}>`, 'i');
    const tag = re.exec(head)?.[0];
    const content = tag && /content=["']([^"']+)["']/i.exec(tag)?.[1];
    if (content) {
      try { return new URL(content.replace(/&amp;/g, '&').trim(), pageUrl).href; } catch {}
    }
  }
  return null;
}
