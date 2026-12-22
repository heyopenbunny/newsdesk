// Scan publishers' "RSS index" pages (and homepages) for feed links, probe each, and print the
// fresh ones as candidate rows. Used to refill a language/region that came up short.
//   node scripts/discover-index.mjs <lang> <url> [<url> ...]  > found.json
import pLimit from 'p-limit';
import { fetchText, parseFeed } from '../src/feed-parse.mjs';
import { articleLang } from '../src/languages.mjs';

const [lang, ...pages] = process.argv.slice(2);
const DAY = 86400e3;

function feedLinks(html, base) {
  const out = new Set();
  for (const m of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    const href = m[1].replace(/&amp;/g, '&');
    if (!/rss|feed|\.xml|atom/i.test(href) || /\.(css|js|png|jpg|svg|ico)(\?|$)/i.test(href)) continue;
    try {
      const u = new URL(href, base);
      if (!/^https?:$/.test(u.protocol)) continue;
      out.add(u.href);
    } catch {}
  }
  return [...out];
}

const limit = pLimit(12);
const found = [];
for (const page of pages) {
  let links = [];
  try {
    const r = await fetchText(page);
    // The page may itself be a feed.
    try { parseFeed(r.text); links = [r.url]; } catch { links = feedLinks(r.text, r.url); }
  } catch (e) {
    process.stderr.write(`index fail ${page}: ${e.message}\n`);
    continue;
  }
  const host = new URL(page).hostname.replace(/^www\./, '');
  const rows = await Promise.all(links.slice(0, 80).map((url) => limit(async () => {
    try {
      const r = await fetchText(url, { timeoutMs: 12000 });
      const f = parseFeed(r.text);
      const dates = f.items.map((i) => i.publishedAt?.getTime()).filter(Boolean);
      const newest = dates.length ? Math.max(...dates) : 0;
      // Majority language of the headlines, judged against the requested language.
      const votes = {};
      for (const it of f.items) { const l = articleLang(it.title, lang || 'en'); votes[l] = (votes[l] || 0) + 1; }
      const detected = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!f.items.length || Date.now() - newest > 3 * DAY) return null;
      return { host, url, title: f.title, lang: detected, items: f.items.length, items48h: dates.filter((d) => Date.now() - d < 2 * DAY).length, imgs: f.items.filter((i) => i.image).length };
    } catch { return null; }
  })));
  const ok = rows.filter(Boolean).filter((r) => !lang || r.lang === lang);
  process.stderr.write(`${host}: ${links.length} links, ${ok.length} fresh ${lang || ''} feeds\n`);
  found.push(...ok);
}
console.log(JSON.stringify(found, null, 1));
