// Search over the last two weeks, in any of the user's languages. Meaning (e5 "query:" vectors
// against the stored "passage:" vectors) plus plain words: e5-small handles a bare name like
// "Sooryavanshi" poorly, so a story whose title or summary contains every word also counts.
// Used by /api/search, by saved searches in the feed, and by "More like this".
import { embed } from './embed.mjs';
import { q, toSql } from './db.mjs';

// Measured on real queries (scripts/search-check.mjs): related stories sit at ~0.86+, while a
// meaning-only match below that is often a different event of the same kind ("Gaza ceasefire" →
// a Russia–Ukraine ceasefire at 0.85). So:
//   all the query's words in the story → a result (unless clearly off-topic, < 0.78), +0.06
//   some of them → a result only if also close in meaning (≥ 0.84), +0.02 × share of words
//                  (one common word like "ceasefire" or "Mohammed" isn't enough on its own)
//   none → a result only at ≥ 0.86
export const MIN_SIM = 0.86, SOME_WORDS_MIN_SIM = 0.84, ALL_WORDS_MIN_SIM = 0.78;   // all words, but an unrelated story (0.71) is still out
export const ALL_WORDS_BONUS = 0.06, SOME_WORDS_BONUS = 0.02;

export async function queryVec(text) {
  const [v] = await embed([text.trim()], 'query');
  return v;
}

// Words of 3+ letters (any script), at most 5, for the plain-word match.
export function terms(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) || []))].slice(0, 5);
}

export async function searchArticles({ vec, words = [], langs, hiddenSources = [], hiddenTopics = [], days = 14, limit = 30, minSim = MIN_SIM }) {
  const { rows } = await q(`
    SELECT * FROM (
      SELECT DISTINCT ON (a.cluster_id)
             a.id::text, a.cluster_id, a.url, a.title, a.summary, a.image, a.image_w AS "imageW", a.publisher, a.lang,
             a.topics, a.published_at AS "publishedAt", 1 - (a.embedding <=> $1) AS sim,
             (SELECT count(*) FILTER (WHERE a.title ILIKE '%' || t || '%' OR coalesce(a.summary, '') ILIKE '%' || t || '%')
              FROM unnest($2::text[]) t)::int AS hits
      FROM articles a
      WHERE a.published_at > now() - ($3 || ' days')::interval AND a.embedding IS NOT NULL
        AND a.lang = ANY($4) AND NOT (a.publisher = ANY($5)) AND NOT (a.topics && $6)
      ORDER BY a.cluster_id, a.embedding <=> $1
    ) x
    WHERE (x.hits > 0 AND x.hits = cardinality($2::text[]) AND x.sim >= ${ALL_WORDS_MIN_SIM})
       OR (x.hits > 0 AND x.sim >= $7 - ${(MIN_SIM - SOME_WORDS_MIN_SIM).toFixed(2)})
       OR x.sim >= $7
    ORDER BY x.sim + CASE WHEN x.hits > 0 AND x.hits = cardinality($2::text[]) THEN ${ALL_WORDS_BONUS}
                          WHEN x.hits > 0 THEN ${SOME_WORDS_BONUS} * x.hits / cardinality($2::text[]) ELSE 0 END DESC, x."publishedAt" DESC
    LIMIT $8`,
    [toSql(vec), words, String(days), langs, hiddenSources, hiddenTopics, minSim, limit]);
  return rows;
}
