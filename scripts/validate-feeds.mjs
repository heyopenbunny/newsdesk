// Validate every candidate feed and pick the top 200 into feeds/feeds.json.
//   node scripts/validate-feeds.mjs [--limit 200]
// A feed qualifies when it fetches, parses as RSS/Atom/RDF, and its newest item is < 7 days old.
// Dead or stale URLs get a second chance via <link rel="alternate"> autodiscovery on the homepage.
import fs from 'node:fs';
import path from 'node:path';
import pLimit from 'p-limit';
import { candidates as curated } from '../feeds/candidates.mjs';
import { discovered as discoveredHi } from '../feeds/discovered-hi.mjs';
import { candidatesIntl } from '../feeds/candidates-intl.mjs';
import { articleLang, LANG_IDS } from '../src/languages.mjs';
import { fetchText, parseFeed, discoverFeeds } from '../src/feed-parse.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Per-language targets: English and Hindi as before; up to 8 feeds for every other language.
const TARGETS = { en: 140, hi: 60 };
const OTHER_TARGET = 8;
const PER_PUBLISHER_CAP = 6;      // keeps one big publisher from filling the list
const DAY = 86400e3;
// Curated first: on a duplicate URL the hand-written row (better publisher/category) wins.
const candidates = [...curated, ...candidatesIntl, ...discoveredHi.filter((d) => !curated.some((c) => c.url === d.url))];

async function probe(url, declaredLang) {
  const res = await fetchText(url);
  const feed = parseFeed(res.text);
  const now = Date.now();
  const dates = feed.items.map((i) => i.publishedAt?.getTime()).filter(Boolean);
  const newest = dates.length ? Math.max(...dates) : null;
  // Language actually used by the majority of headlines (same rule as ingest).
  const votes = {};
  for (const it of feed.items) { const l = articleLang(it.title, declaredLang); votes[l] = (votes[l] || 0) + 1; }
  const detectedLang = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0] || declaredLang;
  return {
    finalUrl: res.url,
    title: feed.title,
    items: feed.items.length,
    newest: newest ? new Date(newest).toISOString() : null,
    ageHours: newest ? Math.round((now - newest) / 36e5) : null,
    items48h: dates.filter((d) => now - d < 2 * DAY).length,
    imageRatio: feed.items.length ? +(feed.items.filter((i) => i.image).length / feed.items.length).toFixed(2) : 0,
    summaryRatio: feed.items.length ? +(feed.items.filter((i) => (i.summary || '').length > 40).length / feed.items.length).toFixed(2) : 0,
    detectedLang,
  };
}

const fresh = (r) => r && r.items > 0 && r.ageHours !== null && r.ageHours < 7 * 24;

function score(r) {
  // Recency dominates (a news feed that is not updating is useless), then richness of cards.
  const recency = r.ageHours <= 6 ? 3 : r.ageHours <= 24 ? 2 : r.ageHours <= 72 ? 1 : 0.3;
  const volume = Math.min(r.items48h, 30) / 10;            // 0..3
  const cards = r.imageRatio * 1.5 + r.summaryRatio * 0.5;  // 0..2
  return +(recency + volume + cards).toFixed(2);
}

async function validate(c) {
  const out = { ...c, status: 'dead', error: null, discovered: false };
  try {
    const r = await probe(c.url, c.lang);
    Object.assign(out, r, { status: fresh(r) ? 'ok' : 'stale' });
  } catch (e) {
    out.error = e.message;
  }
  if (out.status !== 'ok' && c.home) {
    // Autodiscovery: the publisher's own advertised feeds; keep the best fresh one.
    try {
      const found = await discoverFeeds(c.home);
      let best = null;
      for (const url of found.slice(0, 6)) {
        try {
          const r = await probe(url, c.lang);
          if (fresh(r) && (!best || score(r) > score(best))) best = { ...r, url };
        } catch {}
      }
      if (best) Object.assign(out, best, { status: 'ok', discovered: true, error: null });
    } catch {}
  }
  if (out.status === 'ok') out.score = score(out);
  return out;
}

const limit = pLimit(16);
let done = 0;
const results = await Promise.all(candidates.map((c) => limit(async () => {
  const r = await validate(c);
  done++;
  if (done % 25 === 0) process.stderr.write(`  ${done}/${candidates.length}\n`);
  return r;
})));

// Dedupe on final URL (two candidates can redirect or autodiscover to the same feed).
const seen = new Set();
const ok = results
  .filter((r) => r.status === 'ok')
  .filter((r) => { const k = (r.finalUrl || r.url).replace(/^https?:\/\//, '').replace(/\/$/, ''); if (seen.has(k)) return false; seen.add(k); return true; })
  // Trust detected script over the declared language (catches English editions of Hindi sites).
  .map((r) => ({ ...r, lang: r.detectedLang }))
  .sort((a, b) => b.score - a.score);

// Per publisher: at most PER_PUBLISHER_CAP feeds, and a new category beats a better-scoring
// repeat of one already taken (pass 1 = distinct categories only, pass 2 = fill to the cap).
function pick(pool, n) {
  const count = {}, cats = {}, chosen = [];
  for (const pass of [1, 2]) {
    for (const r of pool) {
      if (chosen.length >= n) break;
      if (chosen.includes(r) || (count[r.publisher] || 0) >= PER_PUBLISHER_CAP) continue;
      const key = r.publisher + '|' + r.category;
      if (pass === 1 && cats[key]) continue;
      chosen.push(r); count[r.publisher] = (count[r.publisher] || 0) + 1; cats[key] = true;
    }
  }
  return chosen;
}
const selected = LANG_IDS.flatMap((l) => pick(ok.filter((r) => r.lang === l), TARGETS[l] ?? OTHER_TARGET))
  .sort((a, b) => b.score - a.score);

const feeds = selected.map((r, i) => ({
  rank: i + 1,
  publisher: r.publisher,
  title: r.title,
  url: r.url,
  home: r.home,
  lang: r.lang,
  country: r.country,
  category: r.category,
  score: r.score,
  itemsLast48h: r.items48h,
  imageRatio: r.imageRatio,
  discovered: r.discovered,
}));
fs.writeFileSync(path.join(ROOT, 'feeds/feeds.json'), JSON.stringify(feeds, null, 2));

// Human-readable report of every candidate, for fixing dead ones later.
const line = (r) => `| ${r.status} | ${r.publisher} | ${r.category} | ${r.lang} | ${r.ageHours ?? '-'} | ${r.items48h ?? '-'} | ${r.discovered ? 'yes' : ''} | ${r.url} | ${r.error ?? ''} |`;
fs.writeFileSync(path.join(ROOT, 'feeds/report.md'), [
  `# Feed validation — ${new Date().toISOString()}`, '',
  `Candidates ${results.length} · ok ${ok.length} · stale ${results.filter((r) => r.status === 'stale').length} · dead ${results.filter((r) => r.status === 'dead').length} · selected ${feeds.length} (en ${feeds.filter((f) => f.lang === 'en').length}, hi ${feeds.filter((f) => f.lang === 'hi').length})`, '',
  '| status | publisher | category | lang | newest (h) | items 48h | discovered | url | error |',
  '|---|---|---|---|---|---|---|---|---|',
  ...results.sort((a, b) => a.status.localeCompare(b.status) || a.publisher.localeCompare(b.publisher)).map(line),
].join('\n'));

const by = (k) => Object.entries(feeds.reduce((m, f) => ((m[f[k]] = (m[f[k]] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
console.log(`candidates ${results.length} | ok ${ok.length} | stale ${results.filter((r) => r.status === 'stale').length} | dead ${results.filter((r) => r.status === 'dead').length} | rescued by autodiscovery ${ok.filter((r) => r.discovered).length}`);
console.log(`selected ${feeds.length}: ${by('lang').map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`countries: ${by('country').map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`categories: ${by('category').slice(0, 15).map(([k, v]) => `${k} ${v}`).join(', ')}`);
