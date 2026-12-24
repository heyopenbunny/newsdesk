// The publisher record: each day summed up per outlet and language before its articles are pruned
// (14 days), so measured trust can use a rolling year. See publisher_daily in schema.sql.
import { q } from './db.mjs';

const SETTLE_DAYS = 2;        // a day is recorded once others have had time to cover its stories
const LOOKBACK_DAYS = 12;     // articles are kept 14 days; record any missing day inside that
const KEEP_DAYS = 400;
const DEF_VERSION = 1;         // bump when a definition below changes (old rows keep theirs)
const MAX_DAYS_PER_CYCLE = 4; // the first pass after an upgrade catches up over a few cycles
const COPY_SIM = 0.98;        // near-verbatim (wire copy); rewrites of the same story sit at 0.95–0.97
// Sensational headline: ends in ? or !, has 2+ shouted words (wire tags in brackets removed first),
// an alarm word in capitals, or a teaser phrase. Single acronyms (ISRO, NASA) don't count.
const SENSATIONAL = `(t ~ '[?!]\\s*$'
  OR t ~ '\\m[A-Z]{4,}\\M.*\\m[A-Z]{4,}\\M'
  OR t ~ '\\m(BREAKING|EXCLUSIVE|SHOCKING|BIG NEWS)\\M'
  OR t ~* '(you won''t believe|here''s why|shocking|jaw-dropping|goes viral|जानें|देखें|वायरल|हैरान|चौंका|खुलासा|होश उड़|देखिए)')`;

export async function recordDay(day) {
  await q(`
    WITH d AS (
      SELECT id, publisher, lang, cluster_id, published_at, embedding,
             regexp_replace(title, '[\\(\\[][^\\)\\]]*[\\)\\]]', '', 'g') AS t
      FROM articles WHERE published_at >= $1::date AND published_at < $1::date + 1),
    stories AS (
      SELECT publisher, lang, count(*)::int AS stories, sum((${SENSATIONAL})::int)::int AS sensational FROM d GROUP BY 1, 2),
    copies AS (
      SELECT d.publisher, d.lang, count(*)::int AS copies FROM d
      WHERE d.cluster_id IS NOT NULL AND d.embedding IS NOT NULL AND EXISTS (
        SELECT 1 FROM articles b WHERE b.cluster_id = d.cluster_id AND b.publisher <> d.publisher
          AND b.published_at < d.published_at AND b.embedding IS NOT NULL AND 1 - (b.embedding <=> d.embedding) >= ${COPY_SIM})
      GROUP BY 1, 2),
    -- stories (cluster + language) first published this day that 3+ outlets in that language covered
    shared AS (
      SELECT a.cluster_id, a.lang FROM articles a
      WHERE a.cluster_id IN (SELECT cluster_id FROM d WHERE cluster_id IS NOT NULL)
      GROUP BY 1, 2
      HAVING count(DISTINCT a.publisher) >= 3 AND min(a.published_at) >= $1::date AND min(a.published_at) < $1::date + 1),
    firsts AS (
      SELECT a.cluster_id, a.lang, a.publisher, min(a.published_at) AS t FROM articles a JOIN shared USING (cluster_id, lang) GROUP BY 1, 2, 3),
    ranked AS (SELECT *, row_number() OVER (PARTITION BY cluster_id, lang ORDER BY t, publisher) AS r FROM firsts),   -- ties: still two
    speed AS (SELECT publisher, lang, count(*)::int AS shared, count(*) FILTER (WHERE r <= 2)::int AS firsts FROM ranked GROUP BY 1, 2)
    INSERT INTO publisher_daily (day, publisher, lang, stories, shared, firsts, copies, sensational, def_version)
    SELECT $1::date, coalesce(s.publisher, sp.publisher), coalesce(s.lang, sp.lang),
           coalesce(s.stories, 0), coalesce(sp.shared, 0), coalesce(sp.firsts, 0), coalesce(c.copies, 0), coalesce(s.sensational, 0), ${DEF_VERSION}
    FROM stories s FULL JOIN speed sp ON sp.publisher = s.publisher AND sp.lang = s.lang
    LEFT JOIN copies c ON c.publisher = coalesce(s.publisher, sp.publisher) AND c.lang = coalesce(s.lang, sp.lang)
    ON CONFLICT (day, publisher, lang) DO UPDATE SET stories = EXCLUDED.stories, shared = EXCLUDED.shared,
      firsts = EXCLUDED.firsts, copies = EXCLUDED.copies, sensational = EXCLUDED.sensational, def_version = EXCLUDED.def_version`, [day]);
  await q(`INSERT INTO publisher_days (day) VALUES ($1::date) ON CONFLICT (day) DO NOTHING`, [day]);
}

// Record every settled day inside the article window that isn't recorded yet (all of them on the
// first run after an upgrade), oldest first. Days before the oldest stored article are skipped:
// a fresh install has no history to sum up.
export async function recordPublisherDays() {
  const { rows } = await q(`
    SELECT d::date::text AS day FROM generate_series(current_date - $1::int, current_date - $2::int, interval '1 day') d
    WHERE NOT EXISTS (SELECT 1 FROM publisher_days p WHERE p.day = d::date)
      AND d::date >= (SELECT min(published_at)::date + 1 FROM articles)
    ORDER BY 1 LIMIT $3`, [LOOKBACK_DAYS, SETTLE_DAYS, MAX_DAYS_PER_CYCLE]);
  for (const r of rows) await recordDay(r.day);
  await q(`DELETE FROM publisher_daily WHERE day < current_date - $1::int`, [KEEP_DAYS]);
  await q(`DELETE FROM publisher_days WHERE day < current_date - $1::int`, [KEEP_DAYS]);
  return rows.length;
}
