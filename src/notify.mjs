// "Only when we're sure" notifications: at most 4 a day per user, in fixed local-time slots, and
// only for a fresh story that clears a *personal* confidence bar. A slot with nothing good enough
// sends nothing.
//
// The bar is the user's own reading: a candidate must be at least as close to one of their
// interests as the typical story they actually read (a percentile of those reads' similarity),
// on a topic they strongly like, from a source they don't dislike, and not a rewording of
// something they've read or a card they've already scrolled past. Ignored notifications raise
// the percentile; five ignored in a row pause notifications for two days; an opened one resets.
import crypto from 'node:crypto';
import fs from 'node:fs';
import webpush from 'web-push';
import { q, toSql } from './db.mjs';
import { loadProfile, applyEvents } from './profile.mjs';
import { TOPICS } from './topics.mjs';
import { dataPath } from './paths.mjs';
import { breakingNow } from './rank.mjs';
import { CALM_THRESHOLD } from './calm.mjs';
import { offFeedIds } from './feeds.mjs';

// How many a day is the user's choice (1–10, default 5). The times are spread evenly between 08:00
// and 21:00 local (5 → 08:00, 11:15, 14:30, 17:45, 21:00); breaking alerts count toward the number.
export const DEFAULT_PER_DAY = 5, MIN_PER_DAY = 1, MAX_PER_DAY_CHOICE = 10;
const DAY_START = 8 * 60, DAY_END = 21 * 60;
const clampPerDay = (n) => Math.min(MAX_PER_DAY_CHOICE, Math.max(MIN_PER_DAY, Number(n) || DEFAULT_PER_DAY));
export function slotsFor(n = DEFAULT_PER_DAY) {
  n = clampPerDay(n);
  const step = n > 1 ? (DAY_END - DAY_START) / (n - 1) : 0;
  return Array.from({ length: n }, (_, i) => {
    const m = Math.round((DAY_START + i * step) / 15) * 15;            // on the quarter hour
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  });
}
// A slot can fire for 90 min (less when they're close together); notifications stay ≥ 3 h apart
// at 4 a day or fewer, closer when the user asked for more — never under 1 h.
// Notifications already sent on the user's current local day (a breaking alert at 15:00 mustn't take
// tomorrow's 08:00).
const sentToday = (recent, tzMin, now) => {
  const day = (t) => new Date(new Date(t).getTime() + tzMin * 60e3).toISOString().slice(0, 10);
  return recent.filter((r) => day(r.created_at) === day(now)).length;
};
const spacingMin = (n) => (clampPerDay(n) > 1 ? (DAY_END - DAY_START) / (clampPerDay(n) - 1) : 24 * 60);
const slotWindowMin = (n) => Math.min(90, spacingMin(n) - 15);
const minGapH = (n) => Math.max(1, Math.min(3, (spacingMin(n) - 30) / 60));
export const SLOTS = slotsFor(DEFAULT_PER_DAY);
const FRESH_H = 6;
// A "genuine read" = 8+ s in the story (the same rule the ranker uses), or a like/save/share.
// 30 s was too strict for a popup people skim: a real user with 32 reads, all 6–20 s, never qualified.
export const GENUINE_SECS = 8;
export const MIN_READS = 10;
const BASE_PERCENTILE = 0.75;        // closer than 3 in 4 of the stories the user genuinely read
const MISS_STEP = 0.05;              // +5 points per ignored notification in a row
const MAX_PERCENTILE = 0.95;
const PAUSE_AFTER_MISSES = 5;
const PAUSE_DAYS = 2;
const MISS_AFTER_H = 4;              // unopened for 4 h = ignored

const topicLabel = Object.fromEntries(TOPICS.map((t) => [t.id, t.label]));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), 'notify:', ...a);

// ───────── web push (VAPID keys generated once per install, kept in the data dir) ─────────
let vapid;
export function vapidKeys() {
  if (vapid) return vapid;
  const file = dataPath('vapid.json');
  try { vapid = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
    vapid = webpush.generateVAPIDKeys();
    fs.mkdirSync(dataPath(), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(vapid), { mode: 0o600 });
  }
  webpush.setVapidDetails('mailto:noreply@localhost', vapid.publicKey, vapid.privateKey);
  return vapid;
}

// Which slot (if any) is open now for a user at `tzMin`; returns e.g. "2026-12-22@12:30".
export function openSlot(tzMin, now = new Date(), perDay = DEFAULT_PER_DAY) {
  const local = new Date(now.getTime() + tzMin * 60e3);
  const day = local.toISOString().slice(0, 10);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  for (const s of slotsFor(perDay)) {
    const [h, m] = s.split(':').map(Number);
    const start = h * 60 + m;
    if (minutes >= start && minutes < start + slotWindowMin(perDay)) return `${day}@${s}`;
  }
  return null;
}

const percentile = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

// Decide for one user; returns the notification row created, or a reason it didn't send.
// How close a user is to getting notifications (shown on the interests page).
export async function readiness(userId) {
  const { rows: [r] } = await q(`
    SELECT count(DISTINCT e.article_id)::int AS reads FROM events e
    WHERE e.user_id = $1 AND e.created_at > now() - interval '14 days' AND e.article_id IS NOT NULL
      AND ((e.type = 'dwell' AND e.value >= ${GENUINE_SECS}) OR e.type IN ('like','save','share'))`, [userId]);
  return { reads: r.reads, needed: MIN_READS, readSecs: GENUINE_SECS };
}

// dryRun: decide but don't record or send anything (used by `newsdesk notify-check`).
export async function considerUser(user, { now = new Date(), force = false, dryRun = false } = {}) {
  const perDay = clampPerDay(user.notify_max);
  const slot = force ? `${new Date(now.getTime() + user.tz * 60e3).toISOString().slice(0, 16)}@forced` : openSlot(user.tz, now, perDay);
  if (!slot) return { skip: 'no slot open' };

  const { rows: recent } = await q(`SELECT slot, created_at, opened_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [user.id]);
  if (recent.some((r) => r.slot === slot)) return { skip: 'slot already used' };
  if (!force && recent[0] && now - recent[0].created_at < minGapH(perDay) * 36e5) return { skip: 'too soon after the last one' };
  if (!force && sentToday(recent, user.tz, now) >= perDay) return { skip: 'daily limit reached' };

  // Consecutive ignored notifications (old enough to judge) raise the bar, then pause.
  let misses = 0;
  for (const r of recent) {
    if (r.opened_at) break;
    if (now - r.created_at > MISS_AFTER_H * 36e5) misses++;
  }
  if (misses >= PAUSE_AFTER_MISSES && recent[0] && now - recent[0].created_at < PAUSE_DAYS * 864e5 && !force) return { skip: `paused after ${misses} ignored` };
  const pct = Math.min(MAX_PERCENTILE, BASE_PERCENTILE + MISS_STEP * Math.min(misses, PAUSE_AFTER_MISSES));

  // Interests and the personal bar, from the same reads (≥ 8 s, or liked/saved/shared, 14 days):
  // one centroid per top topic. The bar is how close the user's *genuine* reads (≥ 30 s) are to
  // their interests — measured leave-one-out (each read against centroids built without it),
  // otherwise every read looks closer than any unread story ever could.
  const { rows: reads } = await q(`
    SELECT DISTINCT ON (a.id) a.id, a.topics[1] AS topic, a.embedding::text AS e,
           bool_or((e.type = 'dwell' AND e.value >= ${GENUINE_SECS}) OR e.type IN ('like','save','share')) OVER (PARTITION BY a.id) AS genuine
    FROM events e JOIN articles a ON a.id = e.article_id
    WHERE e.user_id = $1 AND e.created_at > now() - interval '14 days' AND a.embedding IS NOT NULL
      AND ((e.type = 'dwell' AND e.value >= 8) OR e.type IN ('like','save','share'))`, [user.id]);
  const genuine = reads.filter((r) => r.genuine);
  if (genuine.length < MIN_READS) return { skip: `only ${genuine.length} genuine reads (need ${MIN_READS})` };
  const byTopic = new Map();
  for (const r of reads) {
    r.v = JSON.parse(r.e);
    const t = byTopic.get(r.topic) || { sum: new Array(r.v.length).fill(0), n: 0 };
    r.v.forEach((x, i) => (t.sum[i] += x)); t.n++;
    byTopic.set(r.topic, t);
  }
  const interests = [...byTopic.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 5);
  const cos = (a, b) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return d / Math.sqrt(na * nb || 1); };
  const looSims = genuine.map((r) => Math.max(...interests.map(([t, c]) => {
    if (t !== r.topic) return cos(r.v, c.sum);
    if (c.n < 2) return -1;                       // a one-read topic can't vouch for itself
    return cos(r.v, c.sum.map((x, i) => x - r.v[i]));
  }))).filter((x) => x > -1);
  if (looSims.length < MIN_READS / 2) return { skip: 'interests too scattered to be sure yet' };
  const bar = percentile(looSims, pct);
  const centsJson = JSON.stringify(interests.map(([, c]) => `[${c.sum.map((x) => x / c.n).join(',')}]`));

  const p = await loadProfile(user.id);
  const maxTopic = Math.max(1, ...Object.values(p.topicAff).map(Math.abs));
  const strongTopics = Object.entries(p.topicAff).filter(([, v]) => v > 0 && Math.sqrt(v / maxTopic) >= 0.4).map(([t]) => t);
  if (!strongTopics.length) return { skip: 'no strong topic yet' };
  const badSources = Object.entries(p.sourceAff).filter(([, v]) => v < 0).map(([s]) => s);

  const { rows: cands } = await q(`
    WITH c AS MATERIALIZED (SELECT x::text::vector AS v FROM json_array_elements_text($2::json) x),
         seen AS (SELECT DISTINCT article_id FROM events WHERE user_id = $1 AND article_id IS NOT NULL),
         readc AS (SELECT DISTINCT a.cluster_id, a.embedding FROM events e JOIN articles a ON a.id = e.article_id
                   WHERE e.user_id = $1 AND e.type IN ('click','dwell') AND e.created_at > now() - interval '3 days'),
         notified AS (SELECT unnest(article_id || extra_ids) AS id FROM notifications WHERE user_id = $1)
    SELECT a.id, a.title, a.url, a.publisher, a.topics, a.cluster_id, a.popularity, a.published_at,
           (SELECT max(1 - (a.embedding <=> c.v)) FROM c) AS sim,
           (SELECT max(1 - (a.embedding <=> r.embedding)) FROM readc r) AS sim_read,
           (SELECT count(DISTINCT publisher) FROM articles x WHERE x.cluster_id = a.cluster_id) AS outlets
    FROM articles a
    WHERE a.published_at > now() - ($3 || ' hours')::interval
      AND a.embedding IS NOT NULL
      AND a.image IS NOT NULL
      AND (a.image_w IS NULL OR (a.image_w >= 300 AND a.image_h >= 170))
      AND a.lang = ANY($4)
      AND a.topics && $5
      AND NOT (a.topics && $6) AND NOT (a.publisher = ANY($7)) AND NOT (a.publisher = ANY($8))
      AND a.id NOT IN (SELECT article_id FROM seen)
      AND a.id NOT IN (SELECT id FROM notified WHERE id IS NOT NULL)
      -- one notification per story: not another outlet's version of one already sent (breaking too)
      AND a.cluster_id NOT IN (SELECT b.cluster_id FROM notified n JOIN articles b ON b.id = n.id)
      AND a.cluster_id NOT IN (SELECT cluster_id FROM readc)
      AND ($9::real IS NULL OR coalesce(a.distress, 0) < $9)          -- calm mode
      AND EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND NOT (af.feed_id = ANY($10::int[])))   -- a feed carrying it is on`,
    [user.id, centsJson, FRESH_H, user.langs, strongTopics, p.hiddenTopics, p.hiddenSources, badSources, user.calm ? CALM_THRESHOLD : null, await offFeedIds(user.id)]);

  const passing = cands
    .filter((c) => c.sim >= bar && (c.sim_read ?? 0) < 0.86)
    .map((c) => {
      const topicStrength = Math.max(...c.topics.map((t) => (p.topicAff[t] > 0 ? Math.sqrt(p.topicAff[t] / maxTopic) : 0)));
      // How far above the bar, how strong the topic, a little for corroborated stories.
      const confidence = Math.min(1, 0.5 + (c.sim - bar) * 10) * 0.6 + topicStrength * 0.3 + Math.min(1, Math.log1p(c.outlets) / 2.5) * 0.1;
      return { ...c, confidence, topicStrength };
    })
    .sort((a, b) => b.confidence - a.confidence);
  // One per story.
  const best = [];
  for (const c of passing) if (!best.some((b) => b.cluster_id === c.cluster_id)) best.push(c);
  if (!best.length) return { skip: `nothing cleared the bar (${cands.length} fresh candidates, bar ${bar.toFixed(3)} at p${Math.round(pct * 100)})` };

  const [top, ...more] = best.slice(0, 3);
  const topic = topicLabel[top.topics.find((t) => strongTopics.includes(t))] || topicLabel[top.topics[0]];
  const body = `${top.publisher} · for your interest in ${topic}` + (more.length ? ` · +${more.length} more for you` : '');
  if (dryRun) return { wouldSend: { title: top.title, body, confidence: +top.confidence.toFixed(2) }, bar, percentile: pct, candidates: cands.length, passing: best.length };
  const ack = crypto.randomBytes(12).toString('base64url');
  const { rows: [n] } = await q(`
    INSERT INTO notifications (user_id, article_id, extra_ids, slot, title, body, url, confidence, ack)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (user_id, slot) DO NOTHING RETURNING *`,
    [user.id, top.id, more.map((m) => m.id), slot, top.title, body, top.url, top.confidence, ack]);
  if (!n) return { skip: 'slot already used' };
  await sendPush(n);
  return { sent: n, bar, percentile: pct, candidates: cands.length, passing: best.length };
}

async function sendPush(n) {
  const { rows: subs } = await q(`SELECT * FROM push_subscriptions WHERE user_id=$1`, [n.user_id]);
  if (!subs.length) return;
  vapidKeys();
  const payload = JSON.stringify({ id: String(n.id), ack: n.ack, title: n.title, body: n.body, url: n.url, articleId: String(n.article_id) });
  let ok = false;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 3 * 3600, urgency: 'normal' });
      await q(`UPDATE push_subscriptions SET last_ok_at=now() WHERE endpoint=$1`, [s.endpoint]);
      ok = true;
    } catch (e) {
      // 404/410 = the browser dropped the subscription.
      if (e.statusCode === 404 || e.statusCode === 410) await q(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]);
      else log('push failed', e.statusCode || e.message);
    }
  }
  if (ok) await q(`UPDATE notifications SET delivered_push_at=now() WHERE id=$1`, [n.id]);
}

// ───────── breaking news alerts ─────────
// Outside the four slots, a story that 10+ outlets publish within an hour may notify — a higher bar
// than the feed's Breaking label (7). Stored news: one story in a week reached it (Clint Eastwood's
// death, 15 outlets in an hour). It counts toward the user's daily number and respects: 2 h since the last
// notification, quiet hours 22:00–07:00 local, the user's languages, hidden topics/sources, calm
// mode, the pause after 5 ignored notifications, its own on/off switch, and (like the rest) it only
// starts once the user has read enough to be past the "starts after N reads" point.
const ALERT_OUTLETS = 10, ALERT_GAP_H = 2, QUIET_FROM = 22, QUIET_TO = 7;
export async function considerBreaking(user, breaking, { now = new Date(), dryRun = false } = {}) {
  if (!breaking.size) return { skip: 'nothing breaking' };
  const localHour = new Date(now.getTime() + user.tz * 60e3).getUTCHours();
  if (localHour >= QUIET_FROM || localHour < QUIET_TO) return { skip: 'quiet hours' };
  const { rows: recent } = await q(`SELECT article_id, created_at, opened_at, slot FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [user.id]);
  if (user.breaking_alerts === false) return { skip: 'breaking alerts off' };
  const ready = await readiness(user.id);
  if (ready.reads < ready.needed) return { skip: `not started (${ready.reads}/${ready.needed} reads)` };
  if (sentToday(recent, user.tz, now) >= clampPerDay(user.notify_max)) return { skip: 'daily limit reached' };
  if (recent[0] && now - recent[0].created_at < ALERT_GAP_H * 36e5) return { skip: 'too soon after the last one' };
  let misses = 0;
  for (const r of recent) { if (r.opened_at) break; if (now - r.created_at > MISS_AFTER_H * 36e5) misses++; }
  if (misses >= PAUSE_AFTER_MISSES && recent[0] && now - recent[0].created_at < PAUSE_DAYS * 864e5) return { skip: 'paused after ignored notifications' };
  const p = await loadProfile(user.id);
  const clusters = [...breaking.keys()];
  // One story per breaking cluster, in the user's languages, with a photo; not hidden, not already
  // alerted, not read; with calm mode, not distressing.
  const { rows } = await q(`
    SELECT DISTINCT ON (a.cluster_id) a.id, a.cluster_id, a.title, a.publisher, a.url, a.topics
    FROM articles a
    WHERE a.cluster_id = ANY($1::bigint[]) AND a.lang = ANY($2) AND a.image IS NOT NULL
      AND NOT (a.topics && $3) AND NOT (a.publisher = ANY($4))
      AND ($5::real IS NULL OR coalesce(a.distress, 0) < $5)
      AND EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND NOT (af.feed_id = ANY($7::int[])))
      AND NOT EXISTS (SELECT 1 FROM notifications n JOIN articles b ON b.id = ANY(n.article_id || n.extra_ids) WHERE n.user_id = $6 AND b.cluster_id = a.cluster_id)
      AND NOT EXISTS (SELECT 1 FROM events e JOIN articles b ON b.id = e.article_id WHERE e.user_id = $6 AND b.cluster_id = a.cluster_id AND e.type IN ('click', 'dwell'))
    ORDER BY a.cluster_id, a.published_at`,
    [clusters, user.langs, p.hiddenTopics, p.hiddenSources, user.calm ? CALM_THRESHOLD : null, user.id, await offFeedIds(user.id)]);
  if (!rows.length) return { skip: 'breaking stories are hidden, read, already sent, or not in the user\'s languages' };
  const top = rows.sort((a, b) => breaking.get(String(b.cluster_id)).outlets - breaking.get(String(a.cluster_id)).outlets)[0];
  const outlets = breaking.get(String(top.cluster_id)).outlets;
  const body = `Breaking · ${outlets} outlets in the last hour · ${top.publisher}`;
  const slot = `${new Date(now.getTime() + user.tz * 60e3).toISOString().slice(0, 10)}@breaking-${top.cluster_id}`;
  if (dryRun) return { wouldSend: { title: top.title, body } };
  const ack = crypto.randomBytes(12).toString('base64url');
  const { rows: [n] } = await q(`
    INSERT INTO notifications (user_id, article_id, extra_ids, slot, title, body, url, confidence, ack)
    VALUES ($1,$2,'{}',$3,$4,$5,$6,1,$7) ON CONFLICT (user_id, slot) DO NOTHING RETURNING *`,
    [user.id, top.id, slot, top.title, body, top.url, ack]);
  if (!n) return { skip: 'already sent' };
  await sendPush(n);
  return { sent: n };
}

// Called from the ingest loop after each fetch: everyone whose slot is open, then breaking alerts.
export async function runNotifications({ now = new Date() } = {}) {
  const { rows: users } = await q(`SELECT id, tz, langs, calm, notify_max, breaking_alerts FROM users WHERE notify_enabled`);
  const breaking = await breakingNow([[ALERT_OUTLETS, 60]]);      // alerts: 10+ within one hour
  let sent = 0;
  for (const u of users) {
    if (!openSlot(u.tz, now, u.notify_max)) continue;
    try {
      const r = await considerUser(u, { now });
      if (r.sent) { sent++; log(`sent to ${u.id.slice(0, 8)}: "${r.sent.title.slice(0, 60)}" (confidence ${r.sent.confidence.toFixed(2)})`); }
    } catch (e) { log('failed for', u.id.slice(0, 8), e.message); }
  }
  for (const u of users) {
    try {
      const r = await considerBreaking(u, breaking, { now });
      if (r.sent) { sent++; log(`breaking alert to ${u.id.slice(0, 8)}: "${r.sent.title.slice(0, 60)}"`); }
    } catch (e) { log('breaking alert failed for', u.id.slice(0, 8), e.message); }
  }
  return sent;
}

// A notification was opened (desktop click or push click): count it as a click on the story.
export async function markOpened(id, ack) {
  const { rows: [n] } = await q(`UPDATE notifications SET opened_at = coalesce(opened_at, now()) WHERE id=$1 AND ack=$2 RETURNING user_id, article_id`, [id, ack]);
  if (!n) return null;
  if (n.article_id) {
    await q(`INSERT INTO events (user_id, article_id, type, meta) VALUES ($1,$2,'click','{"via":"notification"}')`, [n.user_id, n.article_id]);
    await applyEvents(n.user_id, [{ articleId: String(n.article_id), type: 'click' }]);
  }
  return n;
}
