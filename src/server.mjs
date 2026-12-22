// HTTP API + static web app.
//   node src/server.mjs            (PORT, default 4600)
import crypto from 'node:crypto';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { q, migrate } from './db.mjs';
import { applyEvents, loadProfile, resetProfile } from './profile.mjs';
import { feedPage } from './rank.mjs';
import { TOPICS, TOPIC_IDS } from './topics.mjs';
import { LANGUAGES, LANG_IDS } from './languages.mjs';
import { authUser, registerAuthRoutes } from './auth.mjs';
import { vapidKeys, markOpened, SLOTS, readiness } from './notify.mjs';

const PORT = Number(process.env.PORT || 4600);
const EVENT_TYPES = new Set(['impression', 'click', 'dwell', 'like', 'dislike', 'save', 'share', 'hide_source', 'hide_topic']);
const LANGS = new Set(LANG_IDS);

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 256 * 1024 });
await migrate();
await app.register(fastifyStatic, { root: path.resolve(new URL('../public', import.meta.url).pathname) });

// Signed-in accounts need their session token (header, or `token` in a sendBeacon body).
const getUser = (id, req, bodyToken) => authUser(id, req.headers['x-nd-token'] || bodyToken);
registerAuthRoutes(app);
app.get('/login', (_req, reply) => reply.sendFile('login.html'));
const cleanLangs = (l) => { const v = (Array.isArray(l) ? l : []).filter((x) => LANGS.has(x)); return v.length ? v : ['en', 'hi']; };
const cleanTopics = (t) => (Array.isArray(t) ? t : []).filter((x) => TOPIC_IDS.includes(x)).slice(0, 30);

// Languages that actually have feeds, with how many — the app only offers these.
app.get('/api/languages', async () => {
  const { rows } = await q(`SELECT lang, count(*)::int AS feeds FROM feeds WHERE active GROUP BY lang`);
  const n = Object.fromEntries(rows.map((r) => [r.lang, r.feeds]));
  return LANGUAGES.filter((l) => n[l.id]).map(({ id, name, native }) => ({ id, name, native, feeds: n[id] }));
});

app.get('/api/topics', async () => TOPICS.map(({ id, label, hi }) => ({ id, label, hi })));

app.post('/api/users', async (req) => {
  const id = crypto.randomUUID();
  await q(`INSERT INTO users (id, langs, followed) VALUES ($1,$2,$3)`, [id, cleanLangs(req.body?.langs), cleanTopics(req.body?.followed)]);
  return { id };
});

app.get('/api/users/:id', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const p = await loadProfile(u.id);
  const top = (m, n) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ key: k, score: +v.toFixed(2) }));
  return {
    id: u.id, langs: u.langs, followed: u.followed,
    account: u.google_sub ? { name: u.name, email: u.email, picture: u.picture } : null,
    notify: { enabled: u.notify_enabled, slots: SLOTS, ...(await readiness(u.id)) },
    profile: {
      events: p.eventCount,
      topTopics: top(p.topicAff, TOPICS.length).map((t) => ({ ...t, label: TOPICS.find((x) => x.id === t.key)?.label || t.key })),
      topSources: top(p.sourceAff, 8),
      hiddenTopics: p.hiddenTopics, hiddenSources: p.hiddenSources,
    },
  };
});

app.patch('/api/users/:id', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (req.body?.langs) await q(`UPDATE users SET langs=$2 WHERE id=$1`, [u.id, cleanLangs(req.body.langs)]);
  if (req.body?.followed) await q(`UPDATE users SET followed=$2 WHERE id=$1`, [u.id, cleanTopics(req.body.followed)]);
  if (typeof req.body?.notify === 'boolean') await q(`UPDATE users SET notify_enabled=$2 WHERE id=$1`, [u.id, req.body.notify]);
  if (req.body?.unhide) await q(`UPDATE user_profiles SET hidden_topics='{}', hidden_sources='{}' WHERE user_id=$1`, [u.id]);
  return { ok: true };
});

app.post('/api/users/:id/reset', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  await resetProfile(u.id);
  return { ok: true };
});

app.get('/api/feed', async (req, reply) => {
  const u = await getUser(req.query.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const tz = Math.max(-720, Math.min(840, Number(req.query.tz) || 0));
  const session = String(req.query.session || u.id).slice(0, 64);
  if (req.query.tz !== undefined && tz !== u.tz) await q(`UPDATE users SET tz=$2 WHERE id=$1`, [u.id, tz]);
  return feedPage(u, { session, offset, limit, tz });
});

// Batched from the client (sendBeacon on page hide, or every few seconds).
app.post('/api/events', async (req, reply) => {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return reply.code(400).send({ error: 'bad json' }); } }
  const u = await getUser(body?.user, req, body?.token);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const events = (Array.isArray(body.events) ? body.events : []).slice(0, 200)
    .filter((e) => EVENT_TYPES.has(e?.type))
    .map((e) => ({ articleId: /^\d+$/.test(String(e.articleId)) ? String(e.articleId) : null, type: e.type, value: Number.isFinite(e.value) ? e.value : null, meta: e.meta && typeof e.meta === 'object' ? e.meta : null }));
  if (!events.length) return { accepted: 0 };
  await q(`INSERT INTO events (user_id, article_id, type, value, meta)
           SELECT $1, x.article_id, x.type, x.value, x.meta FROM jsonb_to_recordset($2) AS x(article_id bigint, type text, value real, meta jsonb)
           WHERE x.article_id IS NULL OR EXISTS (SELECT 1 FROM articles a WHERE a.id = x.article_id)`,
    [u.id, JSON.stringify(events.map((e) => ({ article_id: e.articleId, type: e.type, value: e.value, meta: e.meta })))]);
  await applyEvents(u.id, events);
  return { accepted: events.length };
});

// ───────── notifications ─────────
// Desktop popup polls this; each notification is handed to the desktop once.
app.get('/api/notifications/pending', async (req, reply) => {
  const u = await getUser(req.query.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const { rows } = await q(`
    UPDATE notifications SET delivered_desktop_at = now()
    WHERE user_id = $1 AND delivered_desktop_at IS NULL AND created_at > now() - interval '3 hours'
    RETURNING id, ack, title, body, url, article_id`, [u.id]);
  return rows.map((n) => ({ id: String(n.id), ack: n.ack, title: n.title, body: n.body, url: n.url, articleId: String(n.article_id) }));
});

// Opened from the desktop or a push notification; the per-notification `ack` is the credential.
app.post('/api/notifications/:id/opened', async (req, reply) => {
  if (!/^\d+$/.test(req.params.id)) return reply.code(400).send({ error: 'bad id' });
  const n = await markOpened(req.params.id, String(req.body?.ack || ''));
  return n ? { ok: true } : reply.code(404).send({ error: 'unknown notification' });
});

app.get('/api/push/key', async () => ({ publicKey: vapidKeys().publicKey }));

app.post('/api/push/subscribe', async (req, reply) => {
  const u = await getUser(req.body?.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const s = req.body?.subscription;
  if (!s?.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return reply.code(400).send({ error: 'bad subscription' });
  await q(`INSERT INTO push_subscriptions (endpoint, user_id, keys) VALUES ($1,$2,$3)
           ON CONFLICT (endpoint) DO UPDATE SET user_id=$2, keys=$3`, [s.endpoint, u.id, { p256dh: s.keys.p256dh, auth: s.keys.auth }]);
  return { ok: true };
});

app.post('/api/push/unsubscribe', async (req) => {
  if (req.body?.endpoint) await q(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [String(req.body.endpoint)]);
  return { ok: true };
});

// sendBeacon posts text/plain.
app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => done(null, body));

app.get('/api/stats', async () => {
  const { rows: [s] } = await q(`SELECT
    (SELECT count(*)::int FROM feeds WHERE active) AS feeds,
    (SELECT count(*)::int FROM feeds WHERE active AND error_count > 0) AS failing_feeds,
    (SELECT count(*)::int FROM articles) AS articles,
    (SELECT count(*)::int FROM articles WHERE embedding IS NULL) AS pending_embed,
    (SELECT count(*)::int FROM articles WHERE lang='hi') AS hindi,
    (SELECT count(DISTINCT cluster_id)::int FROM articles) AS stories,
    (SELECT max(fetched_at) FROM articles) AS last_fetch`);
  return s;
});

await app.listen({ port: PORT, host: '127.0.0.1' });
console.log(`newsdesk on http://127.0.0.1:${PORT}`);
