// Autocomplete for the search box: words and names that actually occur in the last week's
// headlines ("soor" → "Vaibhav Sooryavanshi", "delhi a" → "Delhi AQI"), ranked by how often.
// Built in memory from titles every 10 minutes; a lookup is a filter over a few thousand phrases.
import { q } from './db.mjs';

const REBUILD_MS = 10 * 60e3;
const STOP = new Set(`the and for with from that this after over into will says said about what how why who are was were has have had
its new more than all but not you your his her they their them been amid also just can could would should may might our out off
here there when where which while than then now get gets got make makes made take takes one two three four five first last year
years day days week today live latest news update updates video watch photos report know check full top best big know key amid
under between against during before ahead back still even much many most some such only very like into onto upon via per vs
में की के का को से ने पर और है हैं था थी थे लिए एक यह वह ये वो भी तो कर करें करने किया गया गई नहीं बाद साथ अब जब तक कि
हो होगा होगी रहा रही रहे दिया दी जानें देखें बड़ा बड़ी नया नई आज`.split(/\s+/));

let phrases = [];          // [{ text, key, n }] sorted by n desc
let builtAt = 0, building = null;

function tokens(title) {
  return (title.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.-]*/gu) || []).map((w) => w.replace(/['’.-]+$/u, '').replace(/['’]s$/u, ''));
}
const isName = (w) => /^\p{Lu}/u.test(w);                  // Latin capitalised word
const isWordy = (w) => w.length >= 3 && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w);

async function build() {
  const { rows } = await q(`SELECT title FROM articles WHERE published_at > now() - interval '7 days'`);
  const count = new Map();
  const add = (text) => {
    const key = text.toLowerCase();
    const c = count.get(key);
    if (c) { c.n++; if (/^\p{Lu}/u.test(text) && !/^\p{Lu}/u.test(c.text)) c.text = text; } else count.set(key, { text, key, n: 1 });
  };
  for (const { title } of rows) {
    const ws = tokens(title);
    const seen = new Set();
    const once = (t) => { const k = t.toLowerCase(); if (!seen.has(k)) { seen.add(k); add(t); } };
    for (let i = 0; i < ws.length; i++) {
      if (isWordy(ws[i])) once(ws[i]);
      // Names: runs of 2–3 capitalised words ("Vaibhav Sooryavanshi", "Bank of England" is skipped)
      if (isName(ws[i]) && isWordy(ws[i])) {
        for (let len = 2; len <= 3 && i + len <= ws.length; len++) {
          const run = ws.slice(i, i + len);
          if (!run.every((w) => isName(w) && isWordy(w))) break;
          once(run.join(' '));
        }
      }
      // Two-word phrases in any script ("delhi aqi", "दिल्ली मेट्रो") when both words carry meaning.
      if (i + 1 < ws.length && isWordy(ws[i]) && isWordy(ws[i + 1])) once(`${ws[i]} ${ws[i + 1]}`);
    }
  }
  phrases = [...count.values()].filter((p) => p.n >= (p.key.includes(' ') ? 3 : 2)).sort((a, b) => b.n - a.n);
  builtAt = Date.now();
}

async function ready() {
  if (Date.now() - builtAt > REBUILD_MS && !building) building = build().finally(() => { building = null; });
  if (!builtAt) await building;
}

// Up to `limit` completions for what's typed so far: phrases starting with it first, then phrases
// with a word starting with it (so "soor" also offers "Vaibhav Sooryavanshi").
export async function suggest(prefix, limit = 6) {
  await ready();
  const p = prefix.toLowerCase().replace(/\s+/g, ' ').trimStart();
  if (p.trim().length < 2) return [];
  const out = [], seen = new Set();
  const push = (x) => { if (!seen.has(x.key) && x.key !== p.trim()) { seen.add(x.key); out.push(x.text); } };
  for (const x of phrases) { if (out.length >= limit) break; if (x.key.startsWith(p)) push(x); }
  if (out.length < limit && !p.includes(' ')) {
    for (const x of phrases) { if (out.length >= limit) break; if (x.key.includes(' ') && x.key.split(' ').some((w) => w.startsWith(p))) push(x); }
  }
  return out;
}
