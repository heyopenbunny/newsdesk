// Feed ranking: Days layout (Today, Yesterday, ...), each day ranked for the user.
//
// score = interests (long-term vector) + right-now interests (session vector)
//       + topic affinity + source affinity + followed topics
//       + popularity (how many outlets cover the story, how much users engaged)
//       + freshness within the day
//       − already-seen penalty
// New users lean on popularity and followed topics; personal signals take over as events
// accumulate (confidence ramps to 1 by ~30 counted events).
//
// The ranked list is built once per feed session and paged out of memory, so infinite scroll
// never repeats or skips a story while the ranking keeps learning in the background.
import { q, toSql } from './db.mjs';
import { loadProfile, interestCentroids } from './profile.mjs';
import { TOPICS } from './topics.mjs';
import { learnedScore } from './ranker-model.mjs';
import { terms, jsWordRegex } from './search.mjs';
import { otherScript } from './suggest.mjs';
import { CALM_THRESHOLD } from './calm.mjs';
import { offFeedIds, publisherPositions } from './feeds.mjs';

const WINDOW_DAYS = 7;
const PER_DAY = 150;
const NEAR_COPY = 0.92, SAME_EVENT = 0.85;   // cosine similarity between two stories' embeddings
const unit = (text) => {
  if (!text) return null;
  const v = Float32Array.from(JSON.parse(text));
  let n = 0; for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
};
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };              // best N per day, then the feed moves on to the previous day
const EXPLORE_EVERY = 8;          // 1 slot in 8 is something outside the user's usual topics
const SESSION_TTL_MS = 30 * 60e3;
const sessions = new Map();       // sessionId -> { userId, items, created }

const topicLabel = Object.fromEntries(TOPICS.map((t) => [t.id, t.label]));
// Affinities relative to the user's own strongest one, square-rooted so a solid second interest
// still counts: (-1, 1). Absolute sums grow with activity and would saturate any fixed scale.
function relative(map) {
  const max = Math.max(1, ...Object.values(map).map(Math.abs));
  return (v) => Math.sign(v) * Math.sqrt(Math.abs(v) / max);
}

function minmax(rows, key) {
  let lo = Infinity, hi = -Infinity;
  for (const r of rows) if (r[key] != null) { lo = Math.min(lo, r[key]); hi = Math.max(hi, r[key]); }
  const span = hi - lo || 1;
  for (const r of rows) r[key + 'N'] = r[key] == null ? 0 : (r[key] - lo) / span;
}

// Local calendar day for the client's timezone (minutes east of UTC).
function dayKey(date, tzMin) {
  return new Date(date.getTime() + tzMin * 60e3).toISOString().slice(0, 10);
}
function dayLabel(key, todayKey) {
  const diff = Math.round((Date.parse(todayKey) - Date.parse(key)) / 86400e3);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return new Date(key + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// A saved search is the user saying "I want this": its matches get a fixed lift on top of the score
// (outside the learned model, which never saw this signal), scaled to whichever scorer is active.
const SAVED_SIM = 0.84, SAVED_FULL = 0.88, SAVED_WORDS_MIN_SIM = 0.80;
const SAVED_BOOST = 0.35, SAVED_BOOST_LEARNED = 1.2;
// Breaking: a story that 7+ different outlets first published within 1 hour, OR 10+ within 2 hours,
// shown for 6 hours after it qualified. Backtested on a week of stored news (all languages): 1 hour
// alone ~6 a week (Clint Eastwood's death, US–China truce); "7 within 2 hours" ~16, but it labelled
// celebrity and routine-politics stories, so slower stories need the higher bar (adds e.g. a nationwide
// fuel-price cut). It gets a modest lift, even outside the user's interests. Alerts use 10+ in 1 hour.
const BREAKING_RULES = [[7, 60], [10, 120]], BREAKING_FOR_H = 6;
const BREAKING_BOOST = 0.15, BREAKING_BOOST_LEARNED = 0.6;
// The user's step for an outlet (Advanced settings → Publishers): Less / More / Top. A day's top 50
// sit in a band ~0.25 wide. Measured on a real feed: More took two outlets from 0 and 2 stories in
// the top 50 to 3 and 5, Top to 13 each (the one-outlet-in-three-cards rule caps it), Less from 5
// to 0. Scaled like the other lifts when the learned ranker is active.
const OUTLET_LIFT = { '-1': -0.15, 1: 0.07, 2: 0.2 }, OUTLET_LEARNED_SCALE = SAVED_BOOST_LEARNED / SAVED_BOOST;
const LIFTS = new Set(['saved', 'breaking', 'outlet']);        // added on top: the learned model never saw these
function score(parts) {
  const learned = learnedScore(parts);
  const base = learned ?? Object.entries(parts).reduce((a, [k, v]) => a + (LIFTS.has(k) ? 0 : v), 0);
  return base + (parts.saved || 0) * (learned == null ? SAVED_BOOST : SAVED_BOOST_LEARNED)
    + (parts.breaking || 0) * (learned == null ? BREAKING_BOOST : BREAKING_BOOST_LEARNED)
    + (parts.outlet || 0) * (learned == null ? 1 : OUTLET_LEARNED_SCALE);
}
// Stories breaking now: cluster id → { outlets, firstAt }. rules: [[min outlets, within minutes], …],
// any one is enough. An outlet's "first" publication is over the story's whole history, so follow-ups
// on a story that has run for days don't look like a fresh burst.
export async function breakingNow(rules = BREAKING_RULES) {
  const maxW = Math.max(...rules.map((r) => r[1]));
  const { rows } = await q(`
    WITH recent AS (SELECT DISTINCT cluster_id FROM articles WHERE published_at > now() - make_interval(hours => $3, mins => $4)),
    firsts AS (                 -- when each outlet first published each story
      SELECT cluster_id, publisher, min(published_at) AS t FROM articles
      WHERE cluster_id IN (SELECT cluster_id FROM recent) GROUP BY 1, 2
      HAVING min(published_at) > now() - make_interval(hours => $3, mins => $4)),
    rules AS (SELECT * FROM unnest($1::int[], $2::int[]) AS r(n, w)),
    bursts AS (
      SELECT f1.cluster_id, f1.t, r.n, count(DISTINCT f2.publisher) AS outlets, max(f2.t) AS last_t
      FROM firsts f1 CROSS JOIN rules r
      JOIN firsts f2 ON f2.cluster_id = f1.cluster_id AND f2.t BETWEEN f1.t AND f1.t + make_interval(mins => r.w)
      GROUP BY 1, 2, 3)
    SELECT cluster_id, max(outlets)::int AS outlets, min(t) AS first_at FROM bursts
    WHERE outlets >= n AND last_t > now() - make_interval(hours => $3) GROUP BY 1`,
    [rules.map((r) => r[0]), rules.map((r) => r[1]), BREAKING_FOR_H, maxW]);
  return new Map(rows.map((r) => [String(r.cluster_id), { outlets: r.outlets, firstAt: r.first_at }]));
}
const rescore = (r) => { r.score = score(r.parts); };

async function buildFeed(user, tzMin) {
  const p = await loadProfile(user.id);
  const conf = Math.min(1, p.eventCount / 30);
  const params = [user.langs, p.hiddenSources, p.hiddenTopics, p.longVec ? toSql(p.longVec) : null, p.sessionVec ? toSql(p.sessionVec) : null, user.id];
  // "Read that already": the user's recent reads (2 days, newest 25). Candidates in a read story's
  // cluster are dropped; near-copies of a read story (same event, other wording) are pushed down.
  const { rows: read } = await q(`
    SELECT DISTINCT ON (a.id) a.id, a.cluster_id, a.embedding::text AS e, e.created_at FROM events e JOIN articles a ON a.id = e.article_id
    WHERE e.user_id = $1 AND e.type IN ('click','dwell') AND e.created_at > now() - interval '2 days'
    ORDER BY a.id, e.created_at DESC`, [user.id]);
  const recentReads = read.sort((x, y) => y.created_at - x.created_at).slice(0, 25);
  const readClusters = new Set(read.map((r) => String(r.cluster_id)));
  params.push(recentReads.length ? JSON.stringify(recentReads.map((r) => r.e)) : null);
  // Multi-interest: one centroid per top topic the user genuinely read (≥ 8 s, or liked/saved/
  // shared) in the last 14 days, weighted by how much. A single averaged vector sits *between* two
  // interests (cricket + AI) and matches neither; the nearest centroid matches each.
  const cents = await interestCentroids(user.id);
  const [breaking, offFeeds, positions] = await Promise.all([breakingNow(), offFeedIds(user.id), publisherPositions(user.id)]);
  // Saved searches ("Sooryavanshi", "Delhi air"): stories that match get a boost and say why.
  const { rows: saved } = await q(`SELECT query, vec::text AS v FROM saved_searches WHERE user_id = $1 ORDER BY created_at`, [user.id]);
  // Each word as one regex covering its other-script spellings too (Sooryavanshi ↔ सूर्यवंशी).
  const savedWords = await Promise.all(saved.map(async (x) => {
    const ws = terms(x.query);
    const alts = Object.fromEntries(await Promise.all(ws.map(async (w) => [w, await otherScript(w, user.langs)])));
    // One JavaScript RegExp per word (any of its spellings), checked in the server process on the
    // stories already close to the search — not in Postgres, where ~100 patterns for 20 searches
    // overflowed its 32-pattern cache (seconds per feed), and one "all words" lookahead pattern per
    // search was far worse (minutes).
    return ws.map((w) => jsWordRegex([w, ...(alts[w] || [])]));
  }));
  // parts.saved in 0..1 (meaning closeness, or all of a search's words in the story → 1), and which
  // search matched, for the card's reason.
  const savedMatch = (r) => {
    let best = 0, which = null;
    saved.forEach((x, i) => {
      let m = Math.min(1, Math.max(0, ((r.sim_saved?.[i] ?? 0) - SAVED_SIM) / (SAVED_FULL - SAVED_SIM)));
      if (r.words_saved?.[i]) m = 1;
      if (m > best) { best = m; which = x.query; }
    });
    r.parts.saved = best; r.savedQuery = which;
  };
  const maxN = Math.max(1, ...cents.map((c) => c.n));
  // Weight is only a tie-break: e5 similarities live in a narrow band, so scaling them would bury a
  // smaller interest. How much each interest counts is the topic-affinity term's job.
  const centsParam = cents.length ? JSON.stringify(cents.map((c) => ({ v: c.v, w: Math.sqrt(c.n / maxN) }))) : null;
  // Two passes, because comparing every candidate (~9k) with every recent read was most of the
  // time (680 ms of a 1 s request). Pass 1 scores all candidates on the cheap signals and returns
  // numbers only; pass 2 adds the "read that already" check and the text for a shortlist. The
  // read-already term can only push a story down, so a story outside the shortlist couldn't win.
  if (cents.length) params[3] = null;                // the single long vector is only a fallback
  const readsParam = params.pop();                   // pass 2 only
  params.push(centsParam);
  params.push(saved.length ? JSON.stringify(saved.map((x) => ({ v: x.v }))) : null);
  params.push(user.calm ? CALM_THRESHOLD : null);     // calm mode: leave distressing stories out
  params.push(offFeeds);                              // feeds this user switched off ($10)
  const { rows } = await q(`
    WITH cents AS MATERIALIZED (SELECT c.v::vector AS v, c.w FROM json_to_recordset(coalesce($7::json, '[]'::json)) AS c(v text, w float)),
         sq AS MATERIALIZED (SELECT ord, (x->>'v')::vector AS v FROM json_array_elements(coalesce($8::json, '[]'::json)) WITH ORDINALITY AS t(x, ord))
    SELECT a.id, a.publisher, a.lang, a.topics, a.cluster_id, a.published_at, a.popularity,
           CASE WHEN $4::vector IS NULL THEN NULL ELSE 1 - (a.embedding <=> $4::vector) END AS sim_long,
           CASE WHEN $5::vector IS NULL THEN NULL ELSE 1 - (a.embedding <=> $5::vector) END AS sim_sess,
           coalesce(s.impressions, 0) AS impressions, coalesce(s.clicked, false) AS clicked,
           (SELECT max((1 - (a.embedding <=> c.v)) + 0.005 * c.w) FROM cents c) AS sim_multi,
           ARRAY(SELECT 1 - (a.embedding <=> s.v) FROM sq s ORDER BY s.ord) AS sim_saved
    FROM articles a
    LEFT JOIN (
      SELECT article_id, count(*) FILTER (WHERE type = 'impression') AS impressions, bool_or(type IN ('click','dwell')) AS clicked
      FROM events WHERE user_id = $6 GROUP BY article_id) s ON s.article_id = a.id
    WHERE a.published_at > now() - interval '${WINDOW_DAYS} days'
      AND a.embedding IS NOT NULL
      AND a.image IS NOT NULL          -- stories without a photo are left out of the feed
      AND (a.image_w IS NULL OR (a.image_w >= 300 AND a.image_h >= 170))   -- …and blurry ones
      AND a.lang = ANY($1)
      AND NOT (a.publisher = ANY($2))
      AND NOT (a.topics && $3)
      AND ($9::real IS NULL OR coalesce(a.distress, 0) < $9)
      AND EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND NOT (af.feed_id = ANY($10::int[])))`, params);

  const candidates = rows.filter((r) => !r.clicked && !readClusters.has(String(r.cluster_id)));
  // Saved searches, words: names embed poorly ("Sooryavanshi" stories sit at 0.83–0.87), so a story
  // close to a search (≥ 0.80) that contains all of its words counts as a full match.
  if (saved.length) {
    const near = candidates.filter((r) => r.sim_saved.some((x) => x >= SAVED_WORDS_MIN_SIM));
    if (near.length) {
      const { rows: texts } = await q(`SELECT id, title, summary FROM articles WHERE id = ANY($1)`, [near.map((r) => r.id)]);
      const text = new Map(texts.map((t) => [String(t.id), `${t.title} ${t.summary || ''}`.replace(/\./g, '')]));
      for (const r of near) {
        const t = text.get(String(r.id)) || '';
        r.words_saved = savedWords.map((res, i) => r.sim_saved[i] >= SAVED_WORDS_MIN_SIM && res.length > 0 && res.every((re) => re.test(t)));
      }
    }
  }
  minmax(candidates, 'sim_long');
  minmax(candidates, 'sim_multi');
  const multi = cents.length > 0;
  minmax(candidates, 'sim_sess');
  minmax(candidates, 'popularity');
  const followed = new Set(user.followed);
  const now = Date.now();
  const topicRel = relative(p.topicAff);
  const sourceRel = relative(p.sourceAff);

  for (const r of candidates) {
    const topicAff = Math.max(...r.topics.map((t) => p.topicAff[t] || 0), 0) + Math.min(...r.topics.map((t) => p.topicAff[t] || 0), 0);
    const parts = {
      interest: (multi ? 0.5 * r.sim_multiN : p.longVec ? 0.45 * r.sim_longN : 0) * conf,
      session: (p.sessionVec ? 0.25 : 0) * r.sim_sessN,
      topic: 0.25 * topicRel(topicAff),
      source: 0.1 * sourceRel(p.sourceAff[r.publisher] || 0),
      follow: r.topics.some((t) => followed.has(t)) ? 0.3 * (1 - 0.5 * conf) : 0,
      popular: (0.1 + 0.3 * (1 - conf)) * r.popularityN,
      fresh: 0.08 * Math.pow(0.5, (now - r.published_at.getTime()) / (6 * 36e5)),
      seen: -0.12 * Math.min(r.impressions, 4),
      readAlready: 0,                // filled in by pass 2 for the shortlist
    };
    r.parts = parts;
    if (breaking.has(String(r.cluster_id))) parts.breaking = 1;
    const step = positions.get(r.publisher);
    if (step) parts.outlet = OUTLET_LIFT[step] || 0;
    savedMatch(r);
    rescore(r);
  }

  // Group by local day, newest day first.
  const todayKey = dayKey(new Date(), tzMin);
  const byDay = new Map();
  for (const r of candidates) {
    const k = dayKey(r.published_at, tzMin);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(r);
  }
  // Coverage per story uses the whole day. The shortlist keeps the best 3× of what a day shows,
  // plus the best exploration candidates (popular, outside the user's top topics), which can sit
  // much deeper in the ranking than the 3× cut.
  const topTopics = new Set(Object.entries(p.topicAff).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t));
  const explorable = (r) => !r.topics.some((t) => topTopics.has(t)) && r.popularityN > 0.3;
  const outletsByDay = new Map();
  const shortlist = [];
  for (const [key, list] of byDay) {
    const outlets = new Map();
    for (const r of list) outlets.set(r.cluster_id, (outlets.get(r.cluster_id) || 0) + 1);
    outletsByDay.set(key, outlets);
    const keep = new Set([...list].sort((a, b) => b.score - a.score).slice(0, PER_DAY * 3));
    for (const r of list.filter(explorable).sort((a, b) => b.score - a.score).slice(0, 60)) keep.add(r);
    byDay.set(key, [...keep]);
    shortlist.push(...keep);
  }
  // Pass 2: text + read-already similarity for the shortlist only.
  if (shortlist.length) {
    const { rows: more } = await q(`
      WITH reads AS MATERIALIZED (SELECT x::text::vector AS v FROM json_array_elements_text(coalesce($2::json, '[]'::json)) x)
      SELECT a.id, a.url, a.title, a.summary, a.image, a.image_w, a.image_h,
             (SELECT max(1 - (a.embedding <=> r.v)) FROM reads r) AS sim_read
      FROM articles a WHERE a.id = ANY($1)`, [shortlist.map((r) => r.id), readsParam]);
    const byId = new Map(more.map((m) => [String(m.id), m]));
    for (const r of shortlist) {
      const m = byId.get(String(r.id));
      if (!m) continue;
      Object.assign(r, { url: m.url, title: m.title, summary: m.summary, image: m.image, imageW: m.image_w, imageH: m.image_h });
      // 0 below 0.86 similarity to something just read, full −0.4 at 0.94+.
      r.parts.readAlready = -0.4 * Math.min(1, Math.max(0, ((m.sim_read ?? 0) - 0.86) / 0.08));
      rescore(r);
    }
  }
  const out = [];
  const usedClusters = new Set();
  for (const key of [...byDay.keys()].sort().reverse()) {
    const pool = byDay.get(key).filter((r) => r.url).sort((a, b) => b.score - a.score);
    // Embeddings for the cards that can realistically be picked (for the same-event checks below).
    const head = pool.slice(0, 250);
    if (head.length) {
      const { rows: ev } = await q(`SELECT id, embedding::text AS e FROM articles WHERE id = ANY($1)`, [head.map((r) => r.id)]);
      const e = new Map(ev.map((x) => [String(x.id), x.e]));
      for (const r of head) r.e = e.get(String(r.id));
    }
    const outlets = outletsByDay.get(key);   // coverage count per story, shown as "+N sources"
    const picked = [];
    const recentPubs = [], recentTopics = [];
    // Same event told twice: a near-copy in another cluster (or language) is merged into the shown
    // card's "+N sources"; a looser match (same event, other angle or language) is kept 6+ cards away.
    const recentVecs = [];
    const vecOf = (r) => (r.vec ??= unit(r.e));               // parsed only for cards considered
    const nearCopyOf = (r) => vecOf(r) && picked.find((x) => x.vec && dot(x.vec, r.vec) >= NEAR_COPY);
    const echoes = (r) => vecOf(r) && recentVecs.some((v) => dot(v, r.vec) >= SAME_EVENT);
    // No topic takes more than 40% of a day: one dominant interest (or one huge news day) must
    // not crowd out a user's other interests, or they never get read and so never get learned.
    const topicCount = {};
    const underCap = (r) => (topicCount[r.topics[0]] || 0) < Math.max(3, 0.4 * (picked.length + 1));
    let i = 0;
    while (picked.length < PER_DAY && pool.length) {
      let idx, explored = false;
      const exploring = picked.length % EXPLORE_EVERY === EXPLORE_EVERY - 1 && conf > 0.2;
      if (exploring) {
        // A popular story outside the user's current top topics.
        idx = pool.findIndex((r) => !usedClusters.has(r.cluster_id) && explorable(r) && !echoes(r));
        explored = idx >= 0;
      }
      if (idx === undefined || idx < 0) {
        // Best remaining story that is not a repeat of a shown story, not the same publisher as
        // the last 3 cards, and not a 3rd consecutive card on the same topic. Look ahead 40.
        idx = pool.slice(0, 60).findIndex((r) => !usedClusters.has(r.cluster_id) && !recentPubs.includes(r.publisher)
          && !(recentTopics.length >= 2 && recentTopics.every((t) => t === r.topics[0])) && underCap(r) && !echoes(r));
        if (idx < 0) idx = pool.findIndex((r) => !usedClusters.has(r.cluster_id) && !echoes(r));
        if (idx < 0) idx = pool.findIndex((r) => !usedClusters.has(r.cluster_id));
        if (idx < 0) break;
      }
      const [r] = pool.splice(idx, 1);
      usedClusters.add(r.cluster_id);
      const twin = nearCopyOf(r);
      if (twin) { twin.outlets += outlets.get(r.cluster_id) || 1; continue; }
      if (vecOf(r)) { recentVecs.push(r.vec); if (recentVecs.length > 6) recentVecs.shift(); }
      topicCount[r.topics[0]] = (topicCount[r.topics[0]] || 0) + 1;
      recentPubs.push(r.publisher); if (recentPubs.length > 3) recentPubs.shift();
      recentTopics.push(r.topics[0]); if (recentTopics.length > 2) recentTopics.shift();
      delete r.e;
      picked.push({ ...r, explore: explored, outlets: outlets.get(r.cluster_id) || 1 });
      if (++i > 5000) break;
    }
    for (const r of picked) out.push(present(r, key, dayLabel(key, todayKey), followed));
  }
  return out;
}

function reason(r, followed) {
  if (r.explore) return 'Something new for you';
  if (r.parts.saved >= 0.5 && r.savedQuery) return `Matches your search “${r.savedQuery}”`;
  const best = Object.entries(r.parts).filter(([k]) => !['seen', 'fresh', 'readAlready', 'saved', 'breaking', 'outlet'].includes(k)).sort((a, b) => b[1] - a[1])[0];
  const topic = topicLabel[r.topics[0]] || r.topics[0];
  const followedTopic = topicLabel[r.topics.find((t) => followed.has(t))] || topic;
  switch (best?.[0]) {
    case 'interest': case 'session': return `Because you read about ${topic}`;
    case 'topic': return `You like ${topic}`;
    case 'source': return `You often read ${r.publisher}`;
    case 'follow': return `You follow ${followedTopic}`;
    default: return r.outlets > 2 ? `Top story · ${r.outlets} sources` : 'Popular now';
  }
}

function present(r, day, dayLabelText, followed) {
  return {
    id: String(r.id), url: r.url, title: r.title, summary: r.summary, image: r.image, imageW: r.imageW ?? null, imageH: r.imageH ?? null,
    publisher: r.publisher, lang: r.lang, topics: r.topics, topicLabel: topicLabel[r.topics[0]] || r.topics[0],
    publishedAt: r.published_at, day, dayLabel: dayLabelText, outlets: r.outlets, reason: reason(r, followed),
    score: +r.score.toFixed(3),
    // Feature snapshot the card was ranked with; the client echoes it back on impressions so the
    // learned ranker trains on exactly what was served.
    breaking: !!r.parts.breaking,
    f: Object.fromEntries(Object.entries(r.parts).filter(([k]) => !LIFTS.has(k)).map(([k, v]) => [k, +v.toFixed(4)])),
  };
}

export async function feedPage(user, { session, offset = 0, limit = 50, tz = 0 }) {
  for (const [k, s] of sessions) if (Date.now() - s.created > SESSION_TTL_MS) sessions.delete(k);
  let s = sessions.get(session);
  if (!s || s.userId !== user.id || offset === 0) {
    s = { userId: user.id, items: await buildFeed(user, tz), created: Date.now() };
    sessions.set(session, s);
  }
  const items = s.items.slice(offset, offset + limit);
  return { items, offset, nextOffset: offset + items.length, total: s.items.length, done: offset + items.length >= s.items.length };
}
