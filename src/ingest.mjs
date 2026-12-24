// Ingestion worker: feeds.json → fetch → articles → embeddings/topics/story clusters.
//   node src/ingest.mjs          loop every 10 min
//   node src/ingest.mjs --once   single pass
import fs from 'node:fs';
import pLimit from 'p-limit';
import { q, migrate, toSql, pool } from './db.mjs';
import { fetchText, parseFeed, pagePhoto } from './feed-parse.mjs';
import { safeFetchText } from './safe-fetch.mjs';
import { recordPublisherDays } from './publisher-stats.mjs';
import { distressScore } from './calm.mjs';
import { asArr } from './vec.mjs';
import { embed } from './embed.mjs';
import { topicsFor } from './topics.mjs';
import { articleLang } from './languages.mjs';
import { probeImageSize, upgradeImageUrl } from './image-size.mjs';
import { MODEL_FILE } from './ranker-model.mjs';
import { train } from '../scripts/train-ranker.mjs';
import { runNotifications } from './notify.mjs';

const INTERVAL_MS = 10 * 60e3;
const MAX_AGE_DAYS = 7;          // ignore older items in a feed
const KEEP_DAYS = 14;            // prune after
const SAME_STORY_SIM = Number(process.env.SAME_STORY_SIM || 0.92); // cosine sim → same cluster
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// Strip tracking params and fragments so the same story URL dedupes.
function canonical(u) {
  try {
    const url = new URL(u);
    url.hash = '';
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|cmp$|ncid$|ito$|at_)/i.test(k)) url.searchParams.delete(k);
    return url.href;
  } catch { return u; }
}

export async function syncFeeds() {
  const feeds = JSON.parse(fs.readFileSync(new URL('../feeds/feeds.json', import.meta.url), 'utf8'));
  for (const f of feeds) {
    await q(`INSERT INTO feeds (url, publisher, lang, country, category, title, active)
             VALUES ($1,$2,$3,$4,$5,$6,true)
             ON CONFLICT (url) DO UPDATE SET publisher=$2, lang=$3, country=$4, category=$5, title=$6, active=true, custom=false`,
      [f.url, f.publisher, f.lang, f.country, f.category, f.title || null]);
  }
  // Feeds people added (custom) are theirs: the built-in list never switches them off.
  await q(`UPDATE feeds SET active=false WHERE NOT custom AND NOT (url = ANY($1))`, [feeds.map((f) => f.url)]);
  return feeds.length;
}

export async function fetchFeed(feed) {
  try {
    // A feed someone added is fetched through the guard that keeps typed-in addresses off this
    // computer and the local network (also when it later redirects).
    const res = await (feed.custom ? safeFetchText : fetchText)(feed.url, { etag: feed.etag, lastModified: feed.last_modified });
    if (res.status === 304) {
      await q(`UPDATE feeds SET last_fetched_at=now(), last_ok_at=now(), error_count=0 WHERE id=$1`, [feed.id]);
      return 0;
    }
    const { items } = parseFeed(res.text);
    const cutoff = Date.now() - MAX_AGE_DAYS * 86400e3;
    let added = 0;
    // Per-article language: the feed's, unless the headline is clearly in another script
    // (several Indian feeds mix English and Hindi items). See src/languages.mjs.
    const langOf = (t) => articleLang(t, feed.lang);
    // An added feed is read up to 100 items per fetch (a hostile one could list tens of thousands).
    for (const it of feed.custom ? items.slice(0, 100) : items) {
      const published = it.publishedAt && it.publishedAt.getTime() > cutoff ? it.publishedAt : it.publishedAt ? null : new Date();
      if (!published) continue;
      // One row per link; every feed that carries it is noted in article_feeds. A story an added
      // feed brought in first is taken over by a built-in feed that also carries it, so it shows
      // under the real outlet for everyone (an added feed is off for everyone but its adder).
      const r = await q(
        `WITH ins AS (
           INSERT INTO articles (feed_id, url, title, summary, image, author, tags, lang, publisher, category, published_at, untrusted)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (url) DO UPDATE SET feed_id = EXCLUDED.feed_id, publisher = EXCLUDED.publisher, category = EXCLUDED.category
             WHERE NOT $12 AND articles.feed_id IN (SELECT id FROM feeds WHERE custom)
           RETURNING id, (xmax = 0) AS inserted),
         tgt AS (SELECT id FROM ins UNION ALL SELECT id FROM articles WHERE url = $2),
         link AS (INSERT INTO article_feeds (article_id, feed_id) SELECT DISTINCT id, $1 FROM tgt ON CONFLICT DO NOTHING)
         SELECT count(*) FILTER (WHERE inserted)::int AS added FROM ins`,
        [feed.id, canonical(it.link), it.title.slice(0, 400), it.summary || null, it.image || null,
          it.author?.slice(0, 200) || null, it.tags, langOf(it.title), feed.publisher, feed.category, published, !!feed.custom]);
      added += r.rows[0].added;
    }
    await q(`UPDATE feeds SET etag=$2, last_modified=$3, last_fetched_at=now(), last_ok_at=now(), error_count=0, last_error=NULL WHERE id=$1`,
      [feed.id, res.etag || null, res.lastModified || null]);
    return added;
  } catch (e) {
    await q(`UPDATE feeds SET last_fetched_at=now(), error_count=error_count+1, last_error=$2 WHERE id=$1`, [feed.id, e.message.slice(0, 300)]);
    return 0;
  }
}

export async function fetchAll() {
  // Only feeds someone has on: a built-in feed unless every user switched it off, an added feed
  // while at least one user has it on.
  const { rows: feeds } = await q(`
    SELECT f.* FROM feeds f WHERE f.active AND CASE
      WHEN f.custom THEN EXISTS (SELECT 1 FROM user_feeds uf WHERE uf.feed_id = f.id AND uf.enabled)
      ELSE NOT EXISTS (SELECT 1 FROM users) OR EXISTS (SELECT 1 FROM users u WHERE NOT EXISTS (
        SELECT 1 FROM user_feeds uf WHERE uf.feed_id = f.id AND uf.user_id = u.id AND NOT uf.enabled)) END
    ORDER BY f.last_fetched_at NULLS FIRST`);
  // Politeness: one request at a time per site, 2 s apart (a burst of a site's feeds from one
  // machine trips bot checks, e.g. The Guardian's); up to 12 sites in parallel.
  const bySite = new Map();
  for (const f of feeds) { const h = new URL(f.url).host; if (!bySite.has(h)) bySite.set(h, []); bySite.get(h).push(f); }
  const limit = pLimit(12);
  const perSite = await Promise.all([...bySite.values()].map((list) => limit(async () => {
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      if (i) await new Promise((r) => setTimeout(r, 2000));
      n += await fetchFeed(list[i]);
    }
    return n;
  })));
  const counts = perSite;
  return { feeds: feeds.length, added: counts.reduce((a, b) => a + b, 0), failed: (await q(`SELECT count(*)::int n FROM feeds WHERE active AND error_count>0`)).rows[0].n };
}

// Embed new articles, label topics, and attach each to an existing story cluster when a
// near-identical article (any outlet, any language) from the last 3 days exists.
export async function embedPending(batch = 32) {
  let total = 0;
  for (;;) {
    const { rows } = await q(`SELECT id, title, summary, lang, url, tags FROM articles WHERE embedding IS NULL ORDER BY published_at DESC LIMIT $1`, [batch]);
    if (!rows.length) break;
    const vecs = await embed(rows.map((r) => `${r.title}. ${(r.summary || '').slice(0, 300)}`));
    for (let i = 0; i < rows.length; i++) {
      const v = vecs[i];
      const topics = await topicsFor(v, rows[i].lang, `${rows[i].title} ${rows[i].summary || ''}`, { url: rows[i].url, tags: rows[i].tags });
      const near = await q(
        `SELECT id, cluster_id, 1 - (embedding <=> $1) AS sim FROM articles
         WHERE embedding IS NOT NULL AND published_at > now() - interval '3 days' AND id <> $2
         ORDER BY embedding <=> $1 LIMIT 1`, [toSql(v), rows[i].id]);
      const hit = near.rows[0] && near.rows[0].sim >= SAME_STORY_SIM ? near.rows[0] : null;
      const distress = await distressScore(v, `${rows[i].title} ${rows[i].summary || ''}`);
      await q(`UPDATE articles SET embedding=$2, topics=$3, cluster_id=$4, distress=$5 WHERE id=$1`,
        [rows[i].id, toSql(v), topics, hit ? hit.cluster_id ?? hit.id : rows[i].id, distress]);
    }
    total += rows.length;
    if (total % 320 === 0) log(`  embedded ${total}`);
  }
  return total;
}

// Photo quality: read each new photo's pixel size from its header (first ≤ 64 KB). Where the
// image service allows it, switch to a sharper version of the same photo first. The feed leaves
// out photos under 300×170 and only uses ≥ 640px-wide ones for the big lead card.
export async function probeImages(limit = 600) {
  const { rows } = await q(`SELECT id, image FROM articles WHERE image IS NOT NULL AND NOT image_checked
                            AND published_at > now() - interval '7 days' ORDER BY published_at DESC LIMIT $1`, [limit]);
  const lim = pLimit(16);
  await Promise.all(rows.map((r) => lim(async () => {
    let url = r.image, size = await probeImageSize(url);
    const better = upgradeImageUrl(url);
    if (better !== url) {
      const s2 = await probeImageSize(better);
      if (s2 && (!size || s2.w > size.w)) { url = better; size = s2; }
    }
    await q(`UPDATE articles SET image=$2, image_w=$3, image_h=$4, image_checked=true WHERE id=$1`, [r.id, url, size?.w ?? null, size?.h ?? null]);
  })));
  return rows.length;
}

// Popularity = how many outlets cover the story (log) + how much users engaged with it (log).
export async function refreshPopularity() {
  await q(`
    WITH cov AS (
      SELECT cluster_id, count(DISTINCT publisher) AS outlets FROM articles
      WHERE published_at > now() - interval '3 days' GROUP BY cluster_id),
    -- Engagement counts reading, not clicking: a click only counts when that reader then stayed
    -- 8+ seconds; a click they abandoned sooner counts against the story (clickbait sinks).
    per_reader AS (
      SELECT e.user_id, e.article_id,
             bool_or(e.type = 'click') AS clicked,
             max(CASE WHEN e.type = 'dwell' THEN e.value END) AS dwell,
             sum(CASE e.type WHEN 'like' THEN 2 WHEN 'share' THEN 2 WHEN 'save' THEN 1.5 ELSE 0 END) AS acts
      FROM events e
      WHERE e.created_at > now() - interval '2 days' AND e.article_id IS NOT NULL
      GROUP BY e.user_id, e.article_id),
    eng AS (
      SELECT a.cluster_id,
             sum(r.acts + CASE WHEN r.dwell >= 8 THEN 1 WHEN r.clicked THEN -0.5 ELSE 0 END) AS score
      FROM per_reader r JOIN articles a ON a.id = r.article_id GROUP BY a.cluster_id)
    UPDATE articles a SET popularity = ln(1 + cov.outlets) + 0.5 * ln(1 + greatest(coalesce(eng.score, 0), -0.9))
    FROM cov LEFT JOIN eng ON eng.cluster_id = cov.cluster_id
    WHERE a.cluster_id = cov.cluster_id AND a.published_at > now() - interval '3 days'`);
}

export async function prune() {
  // Saved stories are kept (someone's bookmark); everything else goes after KEEP_DAYS.
  const r = await q(`DELETE FROM articles a WHERE a.published_at < now() - ($1 || ' days')::interval
                     AND NOT EXISTS (SELECT 1 FROM events e WHERE e.article_id = a.id AND e.type = 'save')`, [KEEP_DAYS]);
  return r.rowCount;
}

// Stand-in photos: a publisher's logo or "default" picture used for every story it has no photo
// for (e.g. Navbharat Times' masthead on 170 stories). A story with one has no real photo, and
// stories without a photo aren't shown — so clear it. Caught by the same picture being used for
// several different stories (names don't work: some sites keep real photos under /logo/).
export async function dropGenericImages() {
  const r = await q(`UPDATE articles SET image = NULL, image_w = NULL, image_h = NULL
    WHERE image IN (SELECT image FROM articles WHERE image IS NOT NULL AND published_at > now() - interval '7 days'
                    GROUP BY image HAVING count(DISTINCT title) >= 4)`);
  return r.rowCount;
}

// Many feeds (Aaj Tak, Amar Ujala, Economic Times, Al Jazeera, DW, …) carry no photos, and
// stories without one aren't shown. Their article pages declare a share picture: fetch it,
// newest first, one request per site at a time (1 s apart), at most 40 pages per site per cycle.
export async function fillPagePhotos({ perSite = 40 } = {}) {
  // Also stories whose feed photo is too small to show (CBS sends 60×60 thumbnails).
  const { rows } = await q(`SELECT a.id, a.url, (a.untrusted OR a.feed_id IS NULL OR coalesce(f.custom, true)) AS custom FROM articles a LEFT JOIN feeds f ON f.id = a.feed_id
                            WHERE (a.image IS NULL OR (a.image_checked AND a.image_w < 300)) AND NOT a.page_checked
                            AND a.published_at > now() - interval '2 days' ORDER BY a.published_at DESC LIMIT 3000`);
  const bySite = new Map();
  for (const r of rows) {
    let h; try { h = new URL(r.url).host; } catch { continue; }
    if (!bySite.has(h)) bySite.set(h, []);
    if (bySite.get(h).length < perSite) bySite.get(h).push(r);
  }
  let found = 0;
  const limit = pLimit(10);
  await Promise.all([...bySite.values()].map((list) => limit(async () => {
    for (let i = 0; i < list.length; i++) {
      if (i) await new Promise((r) => setTimeout(r, 1000));
      const r = list[i];
      let img = null;
      // Story links from an added feed are typed-in addresses too: fetched through the guard.
      try { const res = await (r.custom ? safeFetchText : fetchText)(r.url, { timeoutMs: 8000 }); img = pagePhoto(res.text || '', res.url || r.url); } catch {}
      if (img) found++;
      await q(`UPDATE articles SET page_checked = true, image = coalesce($2, image), image_checked = CASE WHEN $2::text IS NULL THEN image_checked ELSE false END WHERE id = $1`, [r.id, img]);
    }
  })));
  return { checked: [...bySite.values()].reduce((n, l) => n + l.length, 0), found };
}

// Stories embedded before calm mode existed get their distress score here, a batch per cycle.
export async function fillDistress(limit = 3000) {
  const { rows } = await q(`SELECT id, title, summary, embedding::text AS e FROM articles WHERE distress IS NULL AND embedding IS NOT NULL
                            ORDER BY published_at DESC LIMIT $1`, [limit]);
  if (!rows.length) return 0;
  const scores = [];
  for (const r of rows) scores.push(await distressScore(asArr(r.e), `${r.title} ${r.summary || ''}`));
  // one statement per batch (thousands of single UPDATEs were slow on an upgraded install)
  await q(`UPDATE articles a SET distress = x.d FROM unnest($1::bigint[], $2::real[]) AS x(id, d) WHERE a.id = x.id`,
    [rows.map((r) => r.id), scores]);
  return rows.length;
}

export async function cycle() {
  const t = Date.now();
  const f = await fetchAll();
  log(`fetched ${f.feeds} feeds, +${f.added} articles, ${f.failed} feeds failing`);
  const g = await dropGenericImages();
  if (g) log(`stand-in photos dropped: ${g}`);
  // Processing (CPU) and measuring photos (network) run side by side; after a long sleep the
  // backlog is thousands, so keep measuring until it's cleared (newest first).
  const photos = (async () => {
    try { const pp = await fillPagePhotos(); if (pp.checked) log(`page photos: ${pp.found} found on ${pp.checked} pages`); } catch (err) { log('page photos failed', err.message); }
    let n = 0, k; do { k = await probeImages(); n += k; } while (k === 600 && n < 6000); return n;
  })();
  const [e, im] = await Promise.all([embedPending(), photos]);
  if (im) log(`photos checked: ${im}`);
  const dz = await fillDistress();
  if (dz) log(`calm-mode scores: ${dz}`);
  await refreshPopularity();
  // Sum up settled days per outlet before their articles are pruned (the publisher record).
  try { const t0 = Date.now(); const d = await recordPublisherDays(); if (d) log(`source record: ${d} day(s) added in ${((Date.now() - t0) / 1000).toFixed(1)}s`); } catch (err) { log('source record failed', err.message); }
  const p = await prune();
  log(`embedded ${e}, pruned ${p}, cycle ${((Date.now() - t) / 1000).toFixed(0)}s`);
  try { const n = await runNotifications(); if (n) log(`notifications sent: ${n}`); } catch (err) { log('notifications failed', err.message); }
  // Retrain the learned ranker once a day (it only takes over if it beats the hand-tuned score).
  let trainedAt = 0;
  try { trainedAt = Date.parse(JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8')).trainedAt) || 0; } catch {}
  if (Date.now() - trainedAt > 24 * 36e5) {
    try { await train({ log: (m) => log('ranker:', m) }); } catch (err) { log('ranker training failed', err.message); }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await migrate();
  log(`feeds synced: ${await syncFeeds()}`);
  if (process.argv.includes('--once')) {
    await cycle();
    await pool.end();
  } else {
    // Schedule on the wall clock, checked every 30 s: a timer alone doesn't count time the laptop
    // was asleep, so after waking up the first fetch could be most of an interval away.
    for (;;) {
      const started = Date.now();
      try { await cycle(); } catch (e) { log('cycle failed', e); }
      while (Date.now() - started < INTERVAL_MS) await new Promise((r) => setTimeout(r, 30e3));
    }
  }
}
