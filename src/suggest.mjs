// Autocomplete for the search box: words and names that actually occur in the last week's
// headlines ("soor" → "Vaibhav Sooryavanshi", "delhi a" → "Delhi AQI"), ranked by how often, in the
// user's languages only. Built in memory from titles every 10 minutes; a lookup is a filter over a
// few thousand phrases. Also "did you mean": the closest real word to a misspelt one.
import { q } from './db.mjs';
import { STOP } from './stopwords.mjs';
import { isIndic, keyOf, sameKey } from './translit.mjs';

const REBUILD_MS = 10 * 60e3;
let phrases = [];          // [{ text, key, n, langs:Set }] sorted by n desc
let words = new Map();     // single-word key → phrase (for spelling suggestions)
let builtAt = 0, building = null;

function tokens(title) {
  return (title.match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’.-]*/gu) || [])
    .map((w) => w.replace(/['’.-]+$/u, '').replace(/['’]s$/u, ''));
}
const isLatin = (w) => /^[\p{Script=Latin}\d'’.-]+$/u.test(w);
const isName = (w) => /^\p{Lu}/u.test(w);
// 3+ letters, or a 2-letter acronym written in capitals ("AI", "UK", "EU", "F1").
const isAcronym = (w) => /^(?:\p{Lu}{2}|\p{Lu}\d)$/u.test(w);
const isWordy = (w) => ([...w].length >= 3 || isAcronym(w)) && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w);

async function build() {
  const { rows } = await q(`SELECT title, lang FROM articles WHERE published_at > now() - interval '7 days'`);
  const count = new Map();
  const add = (text, lang, kind) => {
    const key = text.toLowerCase();
    let c = count.get(key);
    if (!c) count.set(key, c = { text, key, n: 0, langs: new Set(), kind });
    c.n++; c.langs.add(lang);
    if (isName(text) && !isName(c.text)) c.text = text;   // prefer the capitalised form
  };
  for (const { title, lang } of rows) {
    const ws = tokens(title);
    const seen = new Set();
    const once = (t, kind) => { const k = t.toLowerCase(); if (!seen.has(k)) { seen.add(k); add(t, lang, kind); } };
    for (let i = 0; i < ws.length; i++) {
      if (isWordy(ws[i])) once(ws[i], 'word');
      // Names: runs of 2–3 capitalised Latin words ("Vaibhav Sooryavanshi")
      if (isName(ws[i]) && isWordy(ws[i]) && isLatin(ws[i])) {
        for (let len = 2; len <= 3 && i + len <= ws.length; len++) {
          const run = ws.slice(i, i + len);
          if (!run.every((w) => isName(w) && isWordy(w) && isLatin(w))) break;
          once(run.join(' '), 'name');
        }
      }
      if (i + 1 < ws.length && isWordy(ws[i]) && isWordy(ws[i + 1])) once(`${ws[i]} ${ws[i + 1]}`, 'pair');
    }
  }
  // One entry for singular and plural ("Gold Price" / "Gold Prices"): counts merge into the commoner.
  for (const c of count.values()) {
    if (!c.key.endsWith('s')) continue;
    const one = count.get(c.key.slice(0, -1));
    if (!one) continue;
    const [keep, drop] = one.n >= c.n ? [one, c] : [c, one];
    keep.n += drop.n; drop.langs.forEach((l) => keep.langs.add(l)); count.delete(drop.key);
  }
  // Two-word phrases that aren't names are kept only when common ("Anthropic launches" isn't).
  phrases = [...count.values()]
    .filter((p) => (p.kind === 'word' ? p.n >= 2 : p.kind === 'name' ? p.n >= 3 : p.n >= 5))
    .sort((a, b) => b.n - a.n);
  words = new Map(phrases.filter((p) => p.kind === 'word').map((p) => [p.key, p]));
  for (const w of words.values()) { w.indic = isIndic(w.key); w.sound = keyOf(w.key); }
  builtAt = Date.now();
}

async function ready() {
  if (Date.now() - builtAt > REBUILD_MS && !building) {
    building = build().catch((e) => console.error('autocomplete rebuild failed:', e.message)).finally(() => { building = null; });
  }
  if (!builtAt) await building;
}
const inLangs = (p, langs) => !langs || [...p.langs].some((l) => langs.includes(l));

// Up to `limit` completions, in this order:
//   1. the typed word itself, when it's a known word ("ai" → "AI"; casing from the headlines)
//   2. phrases that continue it ("AI agents", "AI chips")
//   3. other phrases starting with it ("Air", "Airport")
//   4. phrases with a word starting with it ("soor" → "Vaibhav Sooryavanshi")
export async function suggest(prefix, limit = 6, langs = null) {
  await ready();
  const p = prefix.toLowerCase().replace(/\s+/g, ' ').trimStart();
  if (p.trim().length < 2) return [];
  const out = [], seen = new Set();
  const push = (x) => { if (!seen.has(x.key) && inLangs(x, langs)) { seen.add(x.key); out.push(x.text); } };
  const exact = phrases.find((x) => x.key === p.trim());
  if (exact && exact.text !== prefix.trim()) push(exact);     // only if it adds something (casing)
  else if (exact) seen.add(exact.key);
  for (const x of phrases) { if (out.length >= limit) break; if (x.key.startsWith(`${p.trim()} `)) push(x); }
  for (const x of phrases) { if (out.length >= limit) break; if (x.key.startsWith(p)) push(x); }
  if (out.length < limit && !p.includes(' ')) {
    for (const x of phrases) { if (out.length >= limit) break; if (x.key.includes(' ') && x.key.split(' ').some((w) => w.startsWith(p))) push(x); }
  }
  if (!out.length) { const fixed = await correct(prefix, langs); if (fixed) out.push(fixed); }
  return out;
}

// "Did you mean": each word of 5+ letters that isn't a known word is replaced by the most common
// known word within 1 (5–6 letters) or 2 (7+) edits. Returns the corrected query, or null.
export async function correct(text, langs = null) {
  await ready();
  let changed = false;
  const fixed = text.trim().split(/\s+/).map((w) => {
    const k = w.toLowerCase();
    if ([...k].length < 5 || words.has(k) || STOP.has(k)) return w;
    const maxD = [...k].length <= 6 ? 1 : 2;
    let best = null;
    for (const p of words.values()) {
      if (Math.abs(p.key.length - k.length) > maxD || !inLangs(p, langs)) continue;
      if (best && p.n <= best.n) continue;
      if (editDistance(k, p.key, maxD) <= maxD) best = p;
    }
    if (!best) return w;
    changed = true;
    return k === w ? best.key : best.text;          // keep the user's lower case if they typed it
  });
  return changed ? fixed.join(' ') : null;
}

// Levenshtein distance, giving up once it exceeds max.
function editDistance(a, b, max) {
  const A = [...a], B = [...b];
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= B.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[B.length];
}

// The same name in the other script, as used in the week's headlines: "sooryavanshi" → सूर्यवंशी,
// "सूर्यवंशी" → Sooryavanshi; Gurmukhi too. Only words in the user's languages, seen 2+ times; the
// two commonest. Measured on 30 name pairs: 23 found, 0 of 12 look-alike words ("Gandhi"/गंदी
// "dirty") wrongly matched (src/translit.mjs).
export async function otherScript(word, langs = null) {
  await ready();
  const k = keyOf(word), indic = isIndic(word);
  if (k.length < 4) return [];
  const out = [];
  for (const w of words.values()) {
    if (w.indic === indic || w.n < 2 || !inLangs(w, langs)) continue;
    if (sameKey(k, w.sound)) out.push(w);
  }
  return out.sort((a, b) => b.n - a.n).slice(0, 2).map((w) => w.key);
}
