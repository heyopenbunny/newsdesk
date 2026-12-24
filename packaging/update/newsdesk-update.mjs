// Installs the newest Newsdesk release from GitHub. Run as root by pkexec through the polkit
// action io.github.newsdesk_oss.newsdesk.update (allowed without a password for the user at the
// desktop, never for remote or inactive sessions). The caller chooses nothing: no file, no URL,
// no version. This script fetches the release list itself, takes only a version newer than the
// installed package, checks the .deb against the release's SHA256SUMS and that it really is the
// newsdesk package of that version, and only then runs apt-get.
// Trust: SHA256SUMS must carry a valid Ed25519 signature (SHA256SUMS.sig) from the maintainers'
// offline key, whose public half is below — a GitHub release alone (e.g. a leaked token) is not
// enough to install anything. Prereleases are skipped.
//   newsdesk-update            install the newest release if there is one
//   newsdesk-update --check    do everything except the install
// Exit codes: 0 installed, 3 nothing newer, 1 error. Run as a normal user it only checks.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const API = 'https://api.github.com/repos/newsdesk-oss/newsdesk/releases?per_page=10';
const UA = { 'User-Agent': 'newsdesk-updater' };
const ROOT = process.getuid() === 0;
const CHECK = !ROOT || process.argv.includes('--check');
const DIR = ROOT ? '/var/cache/newsdesk/updates' : fs.mkdtempSync('/tmp/newsdesk-update-');
const MAX = 400 * 1024 * 1024;
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAwCi2bR5Bu07WJQo+Y/p2pPhnj4TaX6eYS4j30QYVsZo=
-----END PUBLIC KEY-----`;
const get = (url, ms) => fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) }).then((r) => {
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r;
});

const vnum = (v) => String(v).replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const say = (m) => console.log('newsdesk-update: ' + m);

async function main() {
  // (A non-root test run may pretend to have an older version; root always asks dpkg.)
  const installed = (!ROOT && process.env.NEWSDESK_UPDATE_TEST_INSTALLED)
    || execFileSync('dpkg-query', ['-W', '-f=${Version}', 'newsdesk'], { encoding: 'utf8' }).trim();
  const res = await get(API, 30e3);
  const rel = (await res.json()).filter((r) => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name) && newer(r.tag_name, installed))
    .sort((a, b) => (newer(a.tag_name, b.tag_name) ? -1 : 1))[0];
  if (!rel) { say(`${installed} is the latest`); return 3; }
  const version = rel.tag_name.slice(1);
  const name = `newsdesk_${version}_amd64.deb`;
  const deb = rel.assets.find((a) => a.name === name);
  const sums = rel.assets.find((a) => a.name === 'SHA256SUMS');
  const sig = rel.assets.find((a) => a.name === 'SHA256SUMS.sig');
  if (!deb || !sums || !sig) throw new Error(`release ${version} has no ${name}, SHA256SUMS or SHA256SUMS.sig`);
  const sumsText = Buffer.from(await (await get(sums.browser_download_url, 30e3)).arrayBuffer());
  const sigBytes = Buffer.from((await (await get(sig.browser_download_url, 30e3)).text()).trim(), 'base64');
  if (!crypto.verify(null, sumsText, PUBLIC_KEY, sigBytes)) throw new Error('SHA256SUMS signature is not valid');
  const want = sumsText.toString('utf8').split('\n')
    .map((l) => l.trim().split(/\s+/)).find(([, n]) => n === name)?.[0];
  if (!/^[0-9a-f]{64}$/.test(want || '')) throw new Error('no checksum for ' + name);

  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const file = path.join(DIR, name);
  if (deb.size > MAX) throw new Error('download too large');
  const dl = await get(deb.browser_download_url, 10 * 60e3);
  if (Number(dl.headers.get('content-length')) > MAX) throw new Error('download too large');
  const buf = Buffer.from(await dl.arrayBuffer());
  if (buf.length > MAX) throw new Error('download too large');
  if (crypto.createHash('sha256').update(buf).digest('hex') !== want) throw new Error('checksum mismatch');
  fs.writeFileSync(file, buf, { mode: 0o600 });
  const field = (f) => execFileSync('dpkg-deb', ['-f', file, f], { encoding: 'utf8' }).trim();
  if (field('Package') !== 'newsdesk' || field('Version') !== version) throw new Error('not the newsdesk ' + version + ' package');

  if (CHECK) { say(`would install ${version} (installed ${installed}); checksum and package OK`); fs.rmSync(DIR, { recursive: true, force: true }); return 0; }
  say(`installing ${version} (was ${installed})`);
  execFileSync('apt-get', ['install', '-y', '--no-install-recommends', '-o', 'DPkg::Lock::Timeout=600', file], { stdio: 'inherit', env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
  fs.rmSync(DIR, { recursive: true, force: true });
  return 0;
}
main().then((code) => process.exit(code), (e) => { console.error('newsdesk-update: ' + e.message); process.exit(1); });
