// Search over the last two weeks, in any of the user's languages. Meaning (e5 "query:" vectors
// against the stored "passage:" vectors) plus plain words: e5-small handles a bare name like
// "Sooryavanshi" poorly, so a story whose title or summary contains every word also counts.
// Used by /api/search, by saved searches in the feed, and by "More like this".
import { embed } from './embed.mjs';
import { q, toSql } from './db.mjs';

// Inclusion and ranking, measured on real queries (scripts/search-check.mjs) and reviewed (EGM):
//   included: every query word in the story and similarity ≥ 0.78, or (some or no words) ≥ 0.86
//   score:    similarity
//             + 0.08 if every word is in the headline (or the story is in the topic the query names)
//             + 0.04 if every word is somewhere in the story, + 0.02 × share if only some are
//             + up to 0.06 for freshness, halving every 24 h (news search should lean recent)
export const MIN_SIM = 0.86, ALL_WORDS_MIN_SIM = 0.78;
export const TITLE_BONUS = 0.08, ALL_WORDS_BONUS = 0.04, SOME_WORDS_BONUS = 0.02, FRESH_BONUS = 0.06, FRESH_HALF_LIFE_S = 86400;

import { STOP } from './stopwords.mjs';

export async function queryVec(text) {
  const [v] = await embed([text.trim()], 'query');
  return v;
}

// Search words: 2+ letters (any script; "AI", "UK" matter), common words dropped, at most 5.
// Latin plurals of 5+ letters lose the s ("tariffs" → "tariff"; the match is a prefix, so the
// plural still matches).
export function terms(text) {
  const words = (text.toLowerCase().replace(/\./g, '').match(/[\p{L}\p{M}\p{N}]{2,}/gu) || [])
    .filter((w) => !STOP.has(w))
    .map((w) => (/^[a-z]{5,}$/.test(w) && /[^s]s$/.test(w) ? w.slice(0, -1) : w));
  return [...new Set(words)].slice(0, 5);
}

// A word as a Postgres regex (used with ~* against text with dots removed, so "A.I." reads "AI").
// Latin: at a word start ("iran" → Iran, Iranian); ≤ 3 letters only as a whole word ("ai" isn't in
// "said"). Other scripts: Postgres word classes don't cover Indic marks, so the edges are spaces or
// punctuation ("भाव" isn't in "प्रभाव"); short words need both edges.
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const EDGE = '[[:space:][:punct:]]';
export function wordPattern(t) {
  if (/^[a-z0-9]+$/.test(t)) return `\\m${esc(t)}${t.length <= 3 ? '\\M' : ''}`;
  return `(^|${EDGE})${esc(t)}${[...t].length <= 3 ? `(${EDGE}|$)` : ''}`;
}

// A query that names a topic ("AI", "cricket", "क्रिकेट", "F1") also brings in that topic's
// stories, and is offered as that topic to follow.
const TOPIC_ALIASES = { f1: 'motorsport', 'formula 1': 'motorsport', 'formula one': 'motorsport', nfl: 'us-sports', nba: 'us-sports',
  hollywood: 'entertainment', 'stock market': 'markets', stocks: 'markets', climate: 'environment', space: 'science', games: 'gaming' };
const GENERIC_IDS = new Set(['states', 'auto', 'sports']);   // ordinary words, not topic names
export function topicFor(text, topics) {
  const k = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (TOPIC_ALIASES[k]) return TOPIC_ALIASES[k];
  return topics.find((t) => (t.id === k && !GENERIC_IDS.has(k)) || t.label.toLowerCase() === k || t.hi === text.trim())?.id ?? null;
}

// One regex per query word, matching any of its spellings ({ word: [other-script spellings] }).
export const patternsFor = (words, alts = {}) => words.map((w) => [w, ...(alts[w] || [])].map(wordPattern).join('|'));

export async function searchArticles({ vec, words = [], alts = {}, topic = null, langs, hiddenSources = [], hiddenTopics = [], offFeeds = [], days = 14, limit = 30, minSim = MIN_SIM }) {
  const { rows } = await q(`
    WITH m AS (
      SELECT a.id, a.cluster_id, a.url, a.title, a.summary, a.image, a.image_w, a.publisher, a.lang, a.topics, a.published_at,
             1 - (a.embedding <=> $1) AS sim,
             (SELECT count(*) FROM unnest($2::text[]) p WHERE translate(a.title, '.', '') ~* p)::int AS th,
             (SELECT count(*) FROM unnest($2::text[]) p
               WHERE translate(a.title, '.', '') ~* p OR translate(coalesce(a.summary, ''), '.', '') ~* p)::int AS wh,
             ($9::text IS NOT NULL AND $9 = ANY(a.topics)) AS in_topic
      FROM articles a
      WHERE a.published_at > now() - ($3 || ' days')::interval AND a.embedding IS NOT NULL
        AND a.lang = ANY($4) AND NOT (a.publisher = ANY($5)) AND NOT (a.topics && $6)
        AND EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND NOT (af.feed_id = ANY($10::int[])))
    ), s AS (
      SELECT m.*, cardinality($2::text[]) AS n,
             (m.in_topic OR (cardinality($2::text[]) > 0 AND m.th = cardinality($2::text[]))) AS in_title,
             (m.in_topic OR (cardinality($2::text[]) > 0 AND m.wh = cardinality($2::text[]))) AS all_words
      FROM m
    ), best AS (               -- one per story cluster: the member that matches the words best
      SELECT DISTINCT ON (cluster_id) * FROM s ORDER BY cluster_id, in_title DESC, all_words DESC, wh DESC, sim DESC
    )
    SELECT id::text, url, title, summary, image, image_w AS "imageW", publisher, lang, topics, published_at AS "publishedAt", sim, wh AS hits
    FROM best
    WHERE (all_words AND sim >= ${ALL_WORDS_MIN_SIM}) OR sim >= $7
    ORDER BY sim
             + CASE WHEN in_title THEN ${TITLE_BONUS} WHEN all_words THEN ${ALL_WORDS_BONUS}
                    WHEN wh > 0 THEN ${SOME_WORDS_BONUS} * wh / n ELSE 0 END
             + ${FRESH_BONUS} * power(0.5, extract(epoch FROM now() - published_at) / ${FRESH_HALF_LIFE_S}) DESC,
             published_at DESC
    LIMIT $8`,
    [toSql(vec), patternsFor(words, alts), String(days), langs, hiddenSources, hiddenTopics, minSim, limit, topic, offFeeds]);
  return rows;
}

// The same word rule as wordPattern, as a JavaScript RegExp (for checks done in the server process).
const jsEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function jsWordRegex(spellings) {
  const one = (t) => (/^[a-z0-9]+$/.test(t)
    ? `(?<![\\p{L}\\p{N}])${jsEsc(t)}${t.length <= 3 ? '(?![\\p{L}\\p{N}])' : ''}`
    : `(?<![\\p{L}\\p{M}])${jsEsc(t)}${[...t].length <= 3 ? '(?![\\p{L}\\p{M}])' : ''}`);
  return new RegExp(spellings.map(one).join('|'), 'iu');
}
