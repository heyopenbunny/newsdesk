// Turn interaction events into profile updates. Every event has a signed weight; the article's
// embedding is added to the interest vectors with that weight, and its topics/publisher scores
// move by the same weight. Everything decays: long-term interests halve in 7 days, the session
// vector in 30 minutes — so the feed follows what the user is into *now* without forgetting.
import { q, toSql, pool } from './db.mjs';
import { DIM } from './embed.mjs';
import { zeros, addScaled, scale, decay, asArr } from './vec.mjs';

const LONG_HALF_LIFE = 7 * 86400e3;
const SESSION_HALF_LIFE = 30 * 60e3;

// Reading time is the strongest signal: a quick bounce back is a negative.
// A click is provisional (+0.5); the reading time that follows settles it, so click + bounce nets
// negative (−0.7) and click + a proper read nets +1.5…+2.0.
function dwellWeight(sec) {
  if (sec < 8) return -1.2;     // opened and came straight back: clickbait or a bad match
  if (sec < 30) return 0.3;
  if (sec < 120) return 1.0;
  return 1.5;                   // read it properly
}

export function eventWeight(e) {
  switch (e.type) {
    case 'impression': return (e.value ?? 0) >= 3 ? 0.15 : 0;   // lingered on the card ≥ 3 s
    case 'click': return 0.5;
    case 'dwell': return dwellWeight(Math.min(e.value ?? 0, 600));
    case 'like': return 2;
    case 'dislike': return -2;
    case 'save': return 1.5;
    case 'share': return 2;
    case 'hide_source': return -3;
    case 'hide_topic': return -3;
    default: return 0;
  }
}

const decayMap = (m, k) => Object.fromEntries(Object.entries(m).map(([key, v]) => [key, v * k]).filter(([, v]) => Math.abs(v) > 0.01));

export async function ensureProfile(userId) {
  await q(`INSERT INTO user_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
}

export async function applyEvents(userId, events) {
  if (!events.length) return;
  const ids = [...new Set(events.map((e) => e.articleId).filter(Boolean))];
  const { rows: arts } = await q(`SELECT id, embedding, topics, publisher FROM articles WHERE id = ANY($1)`, [ids]);
  const byId = new Map(arts.map((a) => [String(a.id), a]));

  await ensureProfile(userId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [p] } = await client.query(`SELECT * FROM user_profiles WHERE user_id=$1 FOR UPDATE`, [userId]);
    const now = Date.now();
    const kLong = p.long_at ? decay(now - p.long_at.getTime(), LONG_HALF_LIFE) : 1;
    const kSess = p.session_at ? decay(now - p.session_at.getTime(), SESSION_HALF_LIFE) : 1;

    let longSum = p.long_sum ? scale(asArr(p.long_sum), kLong) : zeros(DIM);
    let longW = p.long_weight * kLong;
    let sessSum = p.session_sum ? scale(asArr(p.session_sum), kSess) : zeros(DIM);
    let sessW = p.session_weight * kSess;
    const topicAff = decayMap(p.topic_affinity, kLong);
    const sourceAff = decayMap(p.source_affinity, kLong);
    const hiddenTopics = new Set(p.hidden_topics);
    const hiddenSources = new Set(p.hidden_sources);

    let counted = 0;
    for (const e of events) {
      const a = byId.get(String(e.articleId));
      if (e.type === 'hide_source' && (e.meta?.publisher || a?.publisher)) hiddenSources.add(e.meta?.publisher || a.publisher);
      if (e.type === 'hide_topic' && (e.meta?.topic || a?.topics?.[0])) hiddenTopics.add(e.meta?.topic || a.topics[0]);
      const w = eventWeight(e);
      if (!w || !a) continue;
      counted++;
      if (a.embedding) {
        const v = asArr(a.embedding);
        longSum = addScaled(longSum, v, w); longW += Math.abs(w);
        sessSum = addScaled(sessSum, v, w); sessW += Math.abs(w);
      }
      // Topic-level negatives are softened for a single bad article (one clickbait cricket story
      // should not bury cricket); explicit hides are handled by the hidden lists above.
      const tw = w < 0 && e.type !== 'hide_topic' ? w * 0.5 : w;
      for (const t of a.topics || []) topicAff[t] = (topicAff[t] || 0) + tw;
      sourceAff[a.publisher] = (sourceAff[a.publisher] || 0) + w;
    }

    await client.query(
      `UPDATE user_profiles SET long_sum=$2, long_weight=$3, long_at=now(), session_sum=$4, session_weight=$5, session_at=now(),
         topic_affinity=$6, source_affinity=$7, hidden_topics=$8, hidden_sources=$9, event_count=event_count+$10, updated_at=now()
       WHERE user_id=$1`,
      [userId, toSql(longSum), longW, toSql(sessSum), sessW, topicAff, sourceAff, [...hiddenTopics], [...hiddenSources], counted]);
    // Hiding a source (⋯ on a story) replaces any More/Top/Less step for it, so unhiding it later
    // brings it back at Normal, as on Sources.
    if (hiddenSources.size) await client.query(`DELETE FROM user_publishers WHERE user_id=$1 AND publisher = ANY($2)`, [userId, [...hiddenSources]]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Read-side: the profile decayed to "now", ready for ranking or display.
export async function loadProfile(userId) {
  const { rows: [p] } = await q(`SELECT * FROM user_profiles WHERE user_id=$1`, [userId]);
  if (!p) return { longVec: null, sessionVec: null, topicAff: {}, sourceAff: {}, hiddenTopics: [], hiddenSources: [], eventCount: 0 };
  const now = Date.now();
  const kLong = p.long_at ? decay(now - p.long_at.getTime(), LONG_HALF_LIFE) : 1;
  const kSess = p.session_at ? decay(now - p.session_at.getTime(), SESSION_HALF_LIFE) : 0;
  return {
    longVec: p.long_sum && p.long_weight * kLong > 0.5 ? asArr(p.long_sum) : null,
    sessionVec: p.session_sum && p.session_weight * kSess > 0.5 ? asArr(p.session_sum) : null,
    topicAff: decayMap(p.topic_affinity, kLong),
    sourceAff: decayMap(p.source_affinity, kLong),
    hiddenTopics: p.hidden_topics,
    hiddenSources: p.hidden_sources,
    eventCount: p.event_count,
  };
}

export async function resetProfile(userId) {
  await q(`DELETE FROM user_profiles WHERE user_id=$1`, [userId]);
  // Saved stories are bookmarks, not reading history: they survive a reset.
  await q(`DELETE FROM events WHERE user_id=$1 AND type NOT IN ('save', 'unsave')`, [userId]);
}

// Recompute a profile from the full event log (after merging an anonymous history into an
// account). Replayed oldest-first; decay between replayed events is not reproduced, which only
// matters for the order-of-days nuance, not for which interests are learned.
export async function rebuildProfile(userId) {
  await q(`DELETE FROM user_profiles WHERE user_id=$1`, [userId]);
  let last = 0;
  for (;;) {
    const { rows } = await q(`SELECT id, article_id, type, value, meta FROM events WHERE user_id=$1 AND id > $2 ORDER BY id LIMIT 500`, [userId, last]);
    if (!rows.length) break;
    await applyEvents(userId, rows.map((r) => ({ articleId: r.article_id && String(r.article_id), type: r.type, value: r.value, meta: r.meta })));
    last = rows.at(-1).id;
  }
}

// The user's interests as one centroid per top topic they genuinely read (≥ 8 s, or liked/saved/
// shared) in the last 14 days. Shared by the ranker and the notifier.
export async function interestCentroids(userId, limit = 5) {
  const { rows } = await q(`
    SELECT a.topics[1] AS topic, avg(a.embedding)::text AS v, count(*)::int AS n
    FROM events e JOIN articles a ON a.id = e.article_id
    WHERE e.user_id = $1 AND e.created_at > now() - interval '14 days'
      AND ((e.type = 'dwell' AND e.value >= 8) OR e.type IN ('like','save','share'))
    GROUP BY 1 ORDER BY n DESC LIMIT $2`, [userId, limit]);
  return rows;
}
