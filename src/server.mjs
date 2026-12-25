// HTTP API + static web app.
//   node src/server.mjs            (PORT, default 4600)
import crypto from 'node:crypto';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { q, migrate, toSql } from './db.mjs';
import { applyEvents, loadProfile, resetProfile } from './profile.mjs';
import { feedPage } from './rank.mjs';
import { queryVec, terms, topicFor, searchArticles } from './search.mjs';
import { suggest, correct, otherScript } from './suggest.mjs';
import { CALM_THRESHOLD } from './calm.mjs';
import { probeImageSize, upgradeImageUrl } from './image-size.mjs';
import { TOPICS, TOPIC_IDS } from './topics.mjs';
import { LANGUAGES, LANG_IDS } from './languages.mjs';
import { authUser, registerAuthRoutes } from './auth.mjs';
import { vapidKeys, markOpened, slotsFor, readiness, MIN_PER_DAY, MAX_PER_DAY_CHOICE } from './notify.mjs';
import { offFeedIds, listFeeds, setFeedOn, previewFeed, addFeed, removeFeed, listPublishers, setPublisherPosition, advancedSummary, TRUST_LEVELS } from './feeds.mjs';
import { FetchRefused } from './safe-fetch.mjs';
import { fetchFeed } from './ingest.mjs';
import { fetchText, parseFeed } from './feed-parse.mjs';
import { safeFetchText } from './safe-fetch.mjs';

const PORT = Number(process.env.PORT || 4600);
const EVENT_TYPES = new Set(['impression', 'click', 'dwell', 'like', 'dislike', 'save', 'unsave', 'share', 'hide_source', 'hide_topic']);
const LANGS = new Set(LANG_IDS);

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 256 * 1024 });
// Only requests addressed to this computer: a web page can point its own name at 127.0.0.1 (DNS
// rebinding) and would otherwise drive this API from the browser. A public install lists its own
// host names in NEWSDESK_HOSTS (comma-separated).
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`,
  ...String(process.env.NEWSDESK_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)]);
app.addHook('onRequest', async (req, reply) => {
  if (!HOSTS.has(String(req.headers.host || '').toLowerCase())) return reply.code(421).send({ error: 'unknown host' });
});
// Adding feeds makes the server fetch addresses visitors type; a public install can turn it off.
const ADD_FEEDS = !/^(0|off|false|no)$/i.test(process.env.NEWSDESK_ADD_FEEDS || '');
await migrate();
await app.register(fastifyStatic, { root: path.resolve(new URL('../public', import.meta.url).pathname) });

// Signed-in accounts need their session token (header, or `token` in a sendBeacon body).
const getUser = (id, req, bodyToken) => authUser(id, req.headers['x-nd-token'] || bodyToken);
registerAuthRoutes(app);
app.get('/login', (_req, reply) => reply.sendFile('login.html'));
const cleanLangs = (l) => { const v = (Array.isArray(l) ? l : []).filter((x) => LANGS.has(x)); return v.length ? v : ['en']; };
const cleanTopics = (t) => (Array.isArray(t) ? t : []).filter((x) => TOPIC_IDS.includes(x)).slice(0, 30);

// Languages that actually have feeds, with how many — the app only offers these.
app.get('/api/languages', async () => {
  const { rows } = await q(`SELECT lang, count(*)::int AS feeds FROM feeds WHERE active AND NOT custom GROUP BY lang`);
  const n = Object.fromEntries(rows.map((r) => [r.lang, r.feeds]));
  return LANGUAGES.filter((l) => n[l.id]).map(({ id, name, native }) => ({ id, name, native, feeds: n[id] }));
});

app.get('/api/topics', async () => TOPICS.map(({ id, label, hi }) => ({ id, label, hi })));

app.post('/api/users', async (req) => {
  const id = crypto.randomUUID();
  await q(`INSERT INTO users (id, langs, followed) VALUES ($1,$2,$3)`, [id, cleanLangs(req.body?.langs), cleanTopics(req.body?.followed)]);
  return { id };
});

// ───────── search, saved searches, related stories ─────────
const cleanQuery = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
const savedSearches = async (userId) => (await q(`SELECT id::text, query FROM saved_searches WHERE user_id=$1 ORDER BY created_at`, [userId])).rows;

app.get('/api/search', async (req, reply) => {
  const u = await getUser(req.query.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  let text = cleanQuery(req.query.q);
  if ([...text].length < 2) return { items: [], saved: null, topic: null };
  const [p, offFeeds] = await Promise.all([loadProfile(u.id), offFeedIds(u.id)]);
  // Names also match in the other script the user reads (Sooryavanshi ↔ सूर्यवंशी).
  const altsFor = async (ws) => Object.fromEntries(await Promise.all(ws.map(async (w) => [w, await otherScript(w, u.langs)])));
  const run = async (t) => searchArticles({ vec: await queryVec(t), words: terms(t), alts: await altsFor(terms(t)), topic: topicFor(t, TOPICS), langs: u.langs,
    hiddenSources: p.hiddenSources, hiddenTopics: p.hiddenTopics, offFeeds, limit: Math.min(60, Math.max(1, Math.trunc(Number(req.query.limit)) || 30)) });
  let items = await run(text), correctedFrom = null;
  // A likely misspelling ("sooryavansi", "anthropik": a word no headline uses, a few letters from
  // one that many do): show the corrected search when it finds at least as much.
  const fixed = await correct(text, u.langs);
  if (fixed && fixed.toLowerCase() !== text.toLowerCase()) {
    const other = await run(fixed);
    // (only when it finds something: "boosted" → "boost" finding nothing just hid what was typed)
    if (other.length > 0 && other.length >= items.length) { correctedFrom = text; text = fixed; items = other; }
  }
  const topic = topicFor(text, TOPICS);
  const t = topic && TOPICS.find((x) => x.id === topic);
  const savedRow = (await savedSearches(u.id)).find((s) => s.query.toLowerCase() === text.toLowerCase());
  return {
    query: text, correctedFrom,
    items: items.map(({ sim, hits, ...it }) => it),
    saved: savedRow ? { id: savedRow.id } : null,
    // A query that names a topic is offered as that topic (follow/unfollow), not as a saved search.
    topic: t ? { id: t.id, label: t.label, followed: u.followed.includes(t.id), hidden: p.hiddenTopics.includes(t.id) } : null,
    canFollow: terms(text).length > 0,
    words: [...terms(text), ...Object.values(await altsFor(terms(text))).flat()],   // for highlighting matches in headlines
  };
});

// Autocomplete: the user's followed searches that match first, then words and names from the
// week's headlines in the user's languages. With an empty box, just the followed searches.
app.get('/api/suggest', async (req, reply) => {
  const u = await getUser(req.query.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const text = String(req.query.q ?? '').slice(0, 80);
  const mine = (await savedSearches(u.id)).map((x) => x.query)
    .filter((x) => !text.trim() || x.toLowerCase().startsWith(text.trim().toLowerCase()));
  const found = [...text.trim()].length >= 2 ? await suggest(text, 8, u.langs) : [];
  // Topics whose name starts with what's typed ("ai" → AI, "cri" → Cricket), shown as topics.
  const k = text.trim().toLowerCase();
  const topics = k.length >= 2 ? TOPICS.filter((t) => t.label.toLowerCase().startsWith(k) || t.hi.startsWith(text.trim()))
    .slice(0, 2).map((t) => ({ id: t.id, label: t.label, followed: u.followed.includes(t.id) })) : [];
  const seen = new Set([...mine, ...topics.map((t) => t.label)].map((x) => x.toLowerCase()));
  return { followed: mine.slice(0, 5), topics,
    words: found.filter((w) => !seen.has(w.toLowerCase())).slice(0, 6 - Math.min(mine.length, 3) - topics.length) };
});

const MAX_SAVED_SEARCHES = 20;
app.post('/api/users/:id/searches', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const text = cleanQuery(req.body?.query);
  if (!terms(text).length) return reply.code(400).send({ error: 'Search for a name, place or subject to follow it' });
  // Count and insert in one statement, so two quick taps can't pass the limit together.
  const r = await q(`INSERT INTO saved_searches (user_id, query, vec)
                     SELECT $1, $2, $3 WHERE (SELECT count(*) FROM saved_searches WHERE user_id = $1) < $4
                     ON CONFLICT (user_id, query) DO NOTHING`, [u.id, text, toSql(await queryVec(text)), MAX_SAVED_SEARCHES]);
  const searches = await savedSearches(u.id);
  if (!r.rowCount && !searches.some((s) => s.query === text)) return reply.code(400).send({ error: `You can follow up to ${MAX_SAVED_SEARCHES} searches — remove one first` });
  return { searches };
});

app.delete('/api/users/:id/searches/:sid', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (!/^\d{1,18}$/.test(String(req.params.sid))) return reply.code(400).send({ error: 'bad id' });
  await q(`DELETE FROM saved_searches WHERE user_id=$1 AND id=$2`, [u.id, req.params.sid]);
  return { searches: await savedSearches(u.id) };
});

// "More like this": up to 3 stories close in meaning to one the user just read — but not a
// rewording of it (same cluster or ≥ 0.92), not already read, in the user's languages, with a photo.
app.get('/api/related', async (req, reply) => {
  const u = await getUser(req.query.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (!/^\d{1,18}$/.test(String(req.query.id))) return reply.code(400).send({ error: 'bad id' });
  const p = await loadProfile(u.id);
  const { rows } = await q(`
    WITH src AS (SELECT embedding, cluster_id FROM articles WHERE id = $1)
    SELECT * FROM (
      SELECT DISTINCT ON (a.cluster_id) a.id::text, a.url, a.title, a.summary, a.image, a.publisher, a.lang, a.topics,
             a.published_at AS "publishedAt", 1 - (a.embedding <=> src.embedding) AS sim
      FROM articles a, src
      WHERE a.published_at > now() - interval '3 days' AND a.embedding IS NOT NULL AND a.cluster_id <> src.cluster_id
        AND a.image IS NOT NULL AND (a.image_w IS NULL OR (a.image_w >= 300 AND a.image_h >= 170))
        AND a.lang = ANY($2) AND NOT (a.publisher = ANY($3)) AND NOT (a.topics && $4)
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.user_id = $5 AND e.article_id = a.id AND e.type IN ('click', 'dwell', 'dislike'))
        AND ($8::real IS NULL OR coalesce(a.distress, 0) < $8)          -- calm mode
        AND EXISTS (SELECT 1 FROM article_feeds af WHERE af.article_id = a.id AND NOT (af.feed_id = ANY($9::int[])))   -- a feed carrying it is on
      ORDER BY a.cluster_id, a.embedding <=> src.embedding
    ) x WHERE x.sim BETWEEN $6 AND $7 ORDER BY x.sim DESC LIMIT 3`,
    [req.query.id, u.langs, p.hiddenSources, p.hiddenTopics, u.id, RELATED_MIN, RELATED_MAX, u.calm ? CALM_THRESHOLD : null, await offFeedIds(u.id)]);
  return { items: rows.map(({ sim, ...it }) => it) };
});
const RELATED_MIN = 0.86, RELATED_MAX = 0.91;   // related, not the same story reworded (0.84–0.86 was mostly loose: 'grants to newlyweds' for a court ruling)

// ───────── interest discovery ─────────
// "You've read 6 F1 stories this week — follow F1?" At most one suggestion a week; a topic answered
// "not now" isn't suggested again for 30 days; hidden and followed topics never are.
const SUGGEST_MIN_READS = 5, SUGGEST_EVERY_DAYS = 7, SUGGEST_DECLINE_DAYS = 30;
app.get('/api/users/:id/suggestion', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (u.suggested_at && Date.now() - new Date(u.suggested_at) < SUGGEST_EVERY_DAYS * 864e5) return { suggestion: null };
  const p = await loadProfile(u.id);
  const declined = u.suggest_declined || {};
  const { rows } = await q(`
    SELECT a.topics[1] AS topic, count(DISTINCT a.id)::int AS reads
    FROM events e JOIN articles a ON a.id = e.article_id
    WHERE e.user_id = $1 AND e.created_at > now() - interval '7 days'
      AND ((e.type = 'dwell' AND e.value >= 8) OR e.type IN ('like', 'save', 'share'))
    GROUP BY 1 HAVING count(DISTINCT a.id) >= $2 ORDER BY 2 DESC`, [u.id, SUGGEST_MIN_READS]);
  const pick = rows.find((r) => TOPIC_IDS.includes(r.topic) && !u.followed.includes(r.topic) && !p.hiddenTopics.includes(r.topic)
    && !(declined[r.topic] && Date.now() - new Date(declined[r.topic]) < SUGGEST_DECLINE_DAYS * 864e5));
  if (!pick) return { suggestion: null };
  const t = TOPICS.find((x) => x.id === pick.topic);
  // Offered = used for the week, even if the card is just ignored (it came back on every load).
  await q(`UPDATE users SET suggested_at = now() WHERE id = $1`, [u.id]);
  return { suggestion: { topic: pick.topic, label: t.label, reads: pick.reads } };
});
// { topic, follow: true|false } — either way the week's suggestion is used up.
app.post('/api/users/:id/suggestion', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const topic = String(req.body?.topic || '');
  if (!TOPIC_IDS.includes(topic)) return reply.code(400).send({ error: 'unknown topic' });
  if (req.body?.follow) await q(`UPDATE users SET followed = array_append(array_remove(followed, $2), $2), suggested_at = now() WHERE id = $1`, [u.id, topic]);
  else await q(`UPDATE users SET suggest_declined = suggest_declined || jsonb_build_object($2::text, now()), suggested_at = now() WHERE id = $1`, [u.id, topic]);
  return { ok: true };
});

// Saved stories: articles whose latest save/unsave event is a save, newest first.
app.get('/api/users/:id/saved', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const { rows } = await q(`
    SELECT a.id::text, a.url, a.title, a.image, a.publisher, a.lang, a.published_at AS "publishedAt", s.created_at AS "savedAt"
    FROM (SELECT DISTINCT ON (article_id) article_id, type, created_at FROM events
          WHERE user_id = $1 AND type IN ('save', 'unsave') AND article_id IS NOT NULL
          ORDER BY article_id, created_at DESC) s
    JOIN articles a ON a.id = s.article_id
    WHERE s.type = 'save' ORDER BY s.created_at DESC LIMIT 200`, [u.id]);
  return { items: rows };
});

app.get('/api/users/:id', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const p = await loadProfile(u.id);
  const top = (m, n) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ key: k, score: +v.toFixed(2) }));
  return {
    id: u.id, langs: u.langs, followed: u.followed, calm: !!u.calm, searches: await savedSearches(u.id),
    account: u.google_sub ? { name: u.name, email: u.email, picture: u.picture } : null,
    notify: { enabled: u.notify_enabled, breaking: u.breaking_alerts !== false, perDay: u.notify_max, min: MIN_PER_DAY, max: MAX_PER_DAY_CHOICE, slots: slotsFor(u.notify_max), ...(await readiness(u.id)) },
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
  if (req.body?.followed) {
    const f = cleanTopics(req.body.followed);
    await q(`UPDATE users SET followed=$2 WHERE id=$1`, [u.id, f]);
    // Following a topic undoes hiding it (the latest choice wins; both at once hid it silently).
    await q(`UPDATE user_profiles SET hidden_topics = ARRAY(SELECT t FROM unnest(hidden_topics) t WHERE NOT t = ANY($2::text[])) WHERE user_id=$1`, [u.id, f]);
  }
  if (typeof req.body?.notify === 'boolean') await q(`UPDATE users SET notify_enabled=$2 WHERE id=$1`, [u.id, req.body.notify]);
  if (typeof req.body?.breakingAlerts === 'boolean') await q(`UPDATE users SET breaking_alerts=$2 WHERE id=$1`, [u.id, req.body.breakingAlerts]);
  if (Number.isInteger(req.body?.notifyPerDay)) await q(`UPDATE users SET notify_max=$2 WHERE id=$1`, [u.id, Math.min(MAX_PER_DAY_CHOICE, Math.max(MIN_PER_DAY, req.body.notifyPerDay))]);
  if (typeof req.body?.calm === 'boolean') await q(`UPDATE users SET calm=$2 WHERE id=$1`, [u.id, req.body.calm]);
  if (TRUST_LEVELS.includes(req.body?.trust)) await q(`UPDATE users SET trust=$2 WHERE id=$1`, [u.id, req.body.trust]);
  if (typeof req.body?.webNews === 'boolean') await q(`UPDATE users SET web_news=$2 WHERE id=$1`, [u.id, req.body.webNews]);
  if (req.body?.unhide) await q(`UPDATE user_profiles SET hidden_topics='{}', hidden_sources='{}' WHERE user_id=$1`, [u.id]);
  // Unhide one topic or source: { unhideTopic: 'ai' } / { unhideSource: 'The Hindu' }.
  if (typeof req.body?.unhideTopic === 'string') await q(`UPDATE user_profiles SET hidden_topics = array_remove(hidden_topics, $2) WHERE user_id=$1`, [u.id, req.body.unhideTopic]);
  if (typeof req.body?.unhideSource === 'string') await q(`UPDATE user_profiles SET hidden_sources = array_remove(hidden_sources, $2) WHERE user_id=$1`, [u.id, req.body.unhideSource]);
  return { ok: true };
});

// ───────── Google News results under a search ─────────
// Google publishes a search feed "solely for the purpose of rendering Google News results within a
// personal feed reader for personal, non-commercial use" — what Newsdesk is. The search words go to
// Google (said on screen; switch off in Advanced settings). Results are kept 10 minutes per query.
const webCache = new Map();
const WEB_TTL_MS = 10 * 60e3, WEB_MAX = 8;
// Google's feed has no photos, only each result's source and its home page: show the source's own
// logo instead (apple-touch-icon or the largest icon its home page declares), fetched through the
// guard and remembered a day per site.
const logoCache = new Map();
async function siteLogo(home) {
  let host;
  try { host = new URL(home).hostname; } catch { return null; }
  const hit = logoCache.get(host);
  if (hit && Date.now() - hit.at < 864e5) return hit.url;
  let url = null;
  try {
    const res = await safeFetchText(`https://${host}/`, { timeoutMs: 4000, maxBytes: 1.5e6 });
    const icons = [];
    for (const m of res.text.slice(0, 200000).matchAll(/<link\b[^>]{0,600}>/gi)) {
      const tag = m[0], rel = /rel=["']?([^"'>]+)/i.exec(tag)?.[1]?.toLowerCase() || '';
      if (!/icon/.test(rel) || /mask-icon/.test(rel)) continue;
      const href = /href=(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))/i.exec(tag)?.slice(1).find(Boolean);
      if (!href) continue;
      const size = Number(/sizes=["']?(\d+)/i.exec(tag)?.[1]) || (/apple-touch/.test(rel) ? 180 : 16);
      try { icons.push({ href: new URL(href.replace(/&amp;/g, '&'), res.url).href, size: size + (/apple-touch/.test(rel) ? 1 : 0) }); } catch {}
    }
    const best = icons.filter((i) => /^https:/.test(i.href)).sort((a, b) => b.size - a.size)[0];
    url = best ? best.href : `https://${host}/favicon.ico`;
  } catch { url = null; }
  logoCache.set(host, { url, at: Date.now() });
  if (logoCache.size > 2000) logoCache.delete(logoCache.keys().next().value);
  return url;
}
app.get('/api/websearch', async (req, reply) => {
  const u = await getUser(req.query.user, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (!u.web_news) return { enabled: false, items: [] };
  const text = cleanQuery(req.query.q);
  if ([...text].length < 2) return { enabled: true, items: [] };
  const hindiOnly = !u.langs.includes('en') && u.langs.includes('hi');
  const loc = hindiOnly ? 'hl=hi&gl=IN&ceid=IN:hi' : 'hl=en-IN&gl=IN&ceid=IN:en';
  const key = `${loc}|${text.toLowerCase()}`;
  const hit = webCache.get(key);
  if (hit && Date.now() - hit.at < WEB_TTL_MS) return { enabled: true, items: hit.items };
  try {
    const res = await fetchText(`https://news.google.com/rss/search?q=${encodeURIComponent(text)}&${loc}`, { timeoutMs: 8000 });
    const homes = [...res.text.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => /<source url="([^"]+)"/.exec(m[0])?.[1] || null);
    const items = parseFeed(res.text).items.slice(0, WEB_MAX).map((it, i) => {
      const m = /^(.*\S)\s+-\s+([^-]{2,80})$/.exec(it.title);        // "Headline - Source"
      return { title: m ? m[1] : it.title, publisher: m ? m[2].trim() : 'Google News', url: it.link, publishedAt: it.publishedAt, home: homes[i] };
    }).filter((it) => /^https:\/\/news\.google\.com\//.test(it.url));
    // Logos: at most 3 s in all; whatever isn't ready shows the source's initial instead.
    await Promise.race([Promise.all(items.map(async (it) => { it.logo = it.home ? await siteLogo(it.home) : null; })), new Promise((r) => setTimeout(r, 3000))]);
    for (const it of items) { it.logo ??= null; delete it.home; }
    webCache.set(key, { at: Date.now(), items });
    if (webCache.size > 300) webCache.delete(webCache.keys().next().value);
    return { enabled: true, items };
  } catch (e) {
    return { enabled: true, items: [], error: "Couldn't reach Google News" };
  }
});

// ───────── Advanced settings: publishers, feeds, added feeds ─────────
const FEED_ID = /^\d{1,9}$/;
const POSITION_NAMES = new Set(['hide', 'less', 'normal', 'more', 'top']);
app.get('/api/users/:id/advanced', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  return advancedSummary(u.id);
});
app.get('/api/users/:id/publishers', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  return { items: await listPublishers(u.id) };
});
app.put('/api/users/:id/publishers', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  const publisher = typeof req.body?.publisher === 'string' ? req.body.publisher.trim().slice(0, 200) : '';
  if (!publisher || !POSITION_NAMES.has(req.body?.position)) return reply.code(400).send({ error: 'publisher and position (hide, less, normal, more, top) needed' });
  await setPublisherPosition(u.id, publisher, req.body.position);
  return { ok: true };
});
app.get('/api/users/:id/feeds', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  return { items: await listFeeds(u.id) };
});
app.put('/api/users/:id/feeds/:feed', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (!FEED_ID.test(String(req.params.feed)) || typeof req.body?.on !== 'boolean') return reply.code(400).send({ error: 'feed id and on (true/false) needed' });
  if (!(await setFeedOn(u.id, Number(req.params.feed), req.body.on))) return reply.code(404).send({ error: 'no such feed' });
  return { ok: true };
});
// Adding a feed fetches an address the user typed: one check at a time per user, and every fetch
// goes through the guard in safe-fetch.mjs (no addresses on this computer or the local network).
const feedChecks = new Set();
const MAX_CHECKS = 4;                    // all users together
async function oneAtATime(userId, reply, fn) {
  if (!ADD_FEEDS) return reply.code(403).send({ error: 'Adding feeds is switched off on this Newsdesk.' });
  if (feedChecks.has(userId)) return reply.code(429).send({ error: 'Still checking the last address — try again in a moment.' });
  if (feedChecks.size >= MAX_CHECKS) return reply.code(429).send({ error: 'Newsdesk is busy checking other addresses — try again in a moment.' });
  feedChecks.add(userId);
  try { return await fn(); }
  catch (e) {
    if (e instanceof FetchRefused) return reply.code(422).send({ error: e.message });
    console.error('feed check:', e.message);
    return reply.code(502).send({ error: "Couldn't check that address right now." });
  } finally { feedChecks.delete(userId); }
}
app.post('/api/users/:id/feeds/preview', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  return oneAtATime(u.id, reply, () => previewFeed(req.body?.url));
});
app.post('/api/users/:id/feeds', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  return oneAtATime(u.id, reply, async () => {
    const r = await addFeed(u.id, { url: req.body?.url, lang: req.body?.lang, title: req.body?.title });
    // Fetch it straight away so its stories are there by the collector's next pass.
    if (!r.existed) {
      const { rows: [f] } = await q(`SELECT * FROM feeds WHERE id = $1`, [r.id]);
      if (f) fetchFeed(f).catch(() => {});
    }
    return r;
  });
});
app.delete('/api/users/:id/feeds/:feed', async (req, reply) => {
  const u = await getUser(req.params.id, req);
  if (!u) return reply.code(404).send({ error: 'unknown user' });
  if (!FEED_ID.test(String(req.params.feed))) return reply.code(400).send({ error: 'bad feed id' });
  if (!(await removeFeed(u.id, Number(req.params.feed)))) return reply.code(404).send({ error: 'only a feed you added can be removed' });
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
  const page = await feedPage(u, { session, offset, limit, tz });
  await measureLeadPhotos(page.items);
  return page;
});

// The first card of each day is shown big only if its photo is known to be wide enough. Photos of
// brand-new stories may not be measured yet (the collector does that in batches), so measure the
// few that could become a big card right now, with a tight time limit.
const LEAD_LOOKAHEAD = 5, MIN_W = 300, MIN_H = 170;
async function measureLeadPhotos(items) {
  const todo = [];
  items.forEach((it, i) => {
    if (i && it.day === items[i - 1].day) return;
    for (let k = i; k < Math.min(i + LEAD_LOOKAHEAD, items.length); k++) {
      if (items[k].imageW == null && items[k].image && !todo.includes(items[k])) todo.push(items[k]);
    }
  });
  if (!todo.length) return;
  const drop = new Set();
  await Promise.all(todo.map(async (it) => {
    let url = it.image, size = await probeImageSize(url, { timeoutMs: 1200 });
    const better = upgradeImageUrl(url);
    if (better !== url) {
      const s2 = await probeImageSize(better, { timeoutMs: 1200 });
      if (s2 && (!size || s2.w > size.w)) { url = better; size = s2; }
    }
    if (!size) return;                                   // unknown: leave it for the collector
    it.image = url; it.imageW = size.w; it.imageH = size.h;
    if (size.w < MIN_W || size.h < MIN_H) drop.add(it);
    await q(`UPDATE articles SET image=$2, image_w=$3, image_h=$4, image_checked=true WHERE id=$1`, [it.id, url, size.w, size.h]);
  }));
  if (drop.size) items.splice(0, items.length, ...items.filter((it) => !drop.has(it)));
}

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
  // Hiding a topic also stops following it (the latest choice wins).
  if (events.some((e) => e.type === 'hide_topic')) await q(`UPDATE users u SET followed = ARRAY(SELECT f FROM unnest(u.followed) f WHERE NOT f = ANY(p.hidden_topics))
    FROM user_profiles p WHERE p.user_id = u.id AND u.id = $1`, [u.id]);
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
    (SELECT max(fetched_at) FROM articles) AS last_fetch,
    (SELECT max(fetched_at) FROM articles WHERE embedding IS NOT NULL) AS last_ready`);   // newest article the feed can show
  return s;
});

await app.listen({ port: PORT, host: '127.0.0.1' });
// Load the language model now, not on the first search (that took a few seconds and showed nothing).
setTimeout(() => { queryVec('warm up').catch(() => {}); suggest('warm up').catch(() => {}); }, 1000);
console.log(`newsdesk on http://127.0.0.1:${PORT}`);
