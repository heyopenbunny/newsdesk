// Ingestion worker: feeds.json → fetch → articles → embeddings/topics/story clusters.
//   node src/ingest.mjs          loop every 10 min
//   node src/ingest.mjs --once   single pass
import fs from 'node:fs';
import pLimit from 'p-limit';
import { q, migrate, toSql, pool } from './db.mjs';
import { fetchText, parseFeed } from './feed-parse.mjs';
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
    await q(`INSERT INTO feeds (url, publisher, lang, country, category, active)
             VALUES ($1,$2,$3,$4,$5,true)
             ON CONFLICT (url) DO UPDATE SET publisher=$2, lang=$3, country=$4, category=$5, active=true`,
      [f.url, f.publisher, f.lang, f.country, f.category]);
  }
  await q(`UPDATE feeds SET active=false WHERE NOT (url = ANY($1))`, [feeds.map((f) => f.url)]);
  return feeds.length;
}

async function fetchFeed(feed) {
  try {
    const res = await fetchText(feed.url, { etag: feed.etag, lastModified: feed.last_modified });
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
    for (const it of items) {
      const published = it.publishedAt && it.publishedAt.getTime() > cutoff ? it.publishedAt : it.publishedAt ? null : new Date();
      if (!published) continue;
      const r = await q(
        `INSERT INTO articles (feed_id, url, title, summary, image, author, tags, lang, publisher, category, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (url) DO NOTHING`,
        [feed.id, canonical(it.link), it.title.slice(0, 400), it.summary || null, it.image || null,
          it.author?.slice(0, 200) || null, it.tags, langOf(it.title), feed.publisher, feed.category, published]);
      added += r.rowCount;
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
  const { rows: feeds } = await q(`SELECT * FROM feeds WHERE active ORDER BY last_fetched_at NULLS FIRST`);
  const limit = pLimit(12);
  const counts = await Promise.all(feeds.map((f) => limit(() => fetchFeed(f))));
  return { feeds: feeds.length, added: counts.reduce((a, b) => a + b, 0), failed: (await q(`SELECT count(*)::int n FROM feeds WHERE active AND error_count>0`)).rows[0].n };
}

// Embed new articles, label topics, and attach each to an existing story cluster when a
// near-identical article (any outlet, any language) from the last 3 days exists.
export async function embedPending(batch = 32) {
  let total = 0;
  for (;;) {
    const { rows } = await q(`SELECT id, title, summary, lang FROM articles WHERE embedding IS NULL ORDER BY published_at DESC LIMIT $1`, [batch]);
    if (!rows.length) break;
    const vecs = await embed(rows.map((r) => `${r.title}. ${(r.summary || '').slice(0, 300)}`));
    for (let i = 0; i < rows.length; i++) {
      const v = vecs[i];
      const topics = await topicsFor(v, rows[i].lang);
      const near = await q(
        `SELECT id, cluster_id, 1 - (embedding <=> $1) AS sim FROM articles
         WHERE embedding IS NOT NULL AND published_at > now() - interval '3 days' AND id <> $2
         ORDER BY embedding <=> $1 LIMIT 1`, [toSql(v), rows[i].id]);
      const hit = near.rows[0] && near.rows[0].sim >= SAME_STORY_SIM ? near.rows[0] : null;
      await q(`UPDATE articles SET embedding=$2, topics=$3, cluster_id=$4 WHERE id=$1`,
        [rows[i].id, toSql(v), topics, hit ? hit.cluster_id ?? hit.id : rows[i].id]);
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
    eng AS (
      SELECT a.cluster_id, sum(CASE e.type WHEN 'click' THEN 1 WHEN 'like' THEN 2 WHEN 'share' THEN 2 WHEN 'save' THEN 1.5 ELSE 0 END) AS score
      FROM events e JOIN articles a ON a.id = e.article_id
      WHERE e.created_at > now() - interval '2 days' GROUP BY a.cluster_id)
    UPDATE articles a SET popularity = ln(1 + cov.outlets) + 0.5 * ln(1 + coalesce(eng.score, 0))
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

export async function cycle() {
  const t = Date.now();
  const f = await fetchAll();
  log(`fetched ${f.feeds} feeds, +${f.added} articles, ${f.failed} feeds failing`);
  const g = await dropGenericImages();
  if (g) log(`stand-in photos dropped: ${g}`);
  // Processing (CPU) and measuring photos (network) run side by side; after a long sleep the
  // backlog is thousands, so keep measuring until it's cleared (newest first).
  const photos = (async () => { let n = 0, k; do { k = await probeImages(); n += k; } while (k === 600 && n < 6000); return n; })();
  const [e, im] = await Promise.all([embedPending(), photos]);
  if (im) log(`photos checked: ${im}`);
  await refreshPopularity();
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
