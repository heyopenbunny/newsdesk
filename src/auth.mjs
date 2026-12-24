// Google sign-in via a one-time link, so it works from a normal tab *and* from the Discover Desk
// popup (Google refuses sign-in inside embedded browsers, so the popup hands /login to the
// system browser).
//
//   app:     POST /api/auth/link {anonId}        → {code}
//   browser: /login.html?link=code  → Google button → POST /api/auth/google {credential, link}
//   app:     GET  /api/auth/link/:code (poll)     → {id, token} once, then the link is gone
//
// Signed-in accounts require their session token on every call (header x-nd-token, or `token`
// in a sendBeacon body); anonymous ids keep working without one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { OAuth2Client } from 'google-auth-library';
import { q, pool } from './db.mjs';
import { rebuildProfile } from './profile.mjs';
import { dataPath } from './paths.mjs';

const LINK_TTL_MIN = 10;
const configFile = dataPath('config.json');

export function googleClientId() {
  if (process.env.GOOGLE_CLIENT_ID) return process.env.GOOGLE_CLIENT_ID;
  try { return JSON.parse(fs.readFileSync(configFile, 'utf8')).googleClientId || null; } catch { return null; }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(s || '');

// Resolve a request's user. Signed-in accounts need a valid session token.
export async function authUser(id, token) {
  if (!isUuid(id)) return null;
  const { rows: [u] } = await q(`SELECT * FROM users WHERE id=$1`, [id]);
  if (!u) return null;
  if (!u.google_sub) return u;
  if (!token) return null;
  const { rowCount } = await q(`UPDATE sessions SET last_used=now() WHERE token_hash=$1 AND user_id=$2`, [sha256(String(token)), u.id]);
  return rowCount ? u : null;
}

async function newSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await q(`INSERT INTO sessions (token_hash, user_id) VALUES ($1,$2)`, [sha256(token), userId]);
  return token;
}

// Sign-in → account. Existing Google account: adopt it, folding the anonymous reading history in.
// New Google account: the anonymous user becomes the account, keeping its history as-is.
async function accountFor(payload, anonId) {
  const { sub, email, name, picture } = payload;
  const { rows: [existing] } = await q(`SELECT id FROM users WHERE google_sub=$1`, [sub]);
  const { rows: [anon] } = isUuid(anonId) ? await q(`SELECT id, google_sub FROM users WHERE id=$1`, [anonId]) : { rows: [] };

  if (existing) {
    await q(`UPDATE users SET email=$2, name=$3, picture=$4 WHERE id=$1`, [existing.id, email, name, picture]);
    if (anon && !anon.google_sub && anon.id !== existing.id) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const moved = await client.query(`UPDATE events SET user_id=$1 WHERE user_id=$2`, [existing.id, anon.id]);
        // Advanced settings come along: feeds added, feed switches and source steps (the account's
        // own choice wins where both set the same feed or source).
        await client.query(`UPDATE feeds SET added_by=$1 WHERE added_by=$2`, [existing.id, anon.id]);
        await client.query(`INSERT INTO user_feeds (user_id, feed_id, enabled) SELECT $1, feed_id, enabled FROM user_feeds WHERE user_id=$2
                            ON CONFLICT (user_id, feed_id) DO NOTHING`, [existing.id, anon.id]);
        await client.query(`INSERT INTO user_publishers (user_id, publisher, position) SELECT $1, publisher, position FROM user_publishers WHERE user_id=$2
                            ON CONFLICT (user_id, publisher) DO NOTHING`, [existing.id, anon.id]);
        await client.query(`DELETE FROM users WHERE id=$1`, [anon.id]);
        await client.query('COMMIT');
        if (moved.rowCount) await rebuildProfile(existing.id);
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    }
    return existing.id;
  }
  if (anon && !anon.google_sub) {
    await q(`UPDATE users SET google_sub=$2, email=$3, name=$4, picture=$5 WHERE id=$1`, [anon.id, sub, email, name, picture]);
    return anon.id;
  }
  const id = crypto.randomUUID();
  await q(`INSERT INTO users (id, google_sub, email, name, picture) VALUES ($1,$2,$3,$4,$5)`, [id, sub, email, name, picture]);
  return id;
}

export function registerAuthRoutes(app) {
  app.get('/api/auth/config', async () => ({ googleClientId: googleClientId() }));

  app.post('/api/auth/link', async (req) => {
    await q(`DELETE FROM auth_links WHERE created_at < now() - ($1 || ' minutes')::interval`, [LINK_TTL_MIN]);
    const code = crypto.randomBytes(9).toString('base64url');
    await q(`INSERT INTO auth_links (code, anon_id) VALUES ($1,$2)`, [code, isUuid(req.body?.anonId) ? req.body.anonId : null]);
    return { code, expiresInMinutes: LINK_TTL_MIN };
  });

  // Polled by the app. Hands the session over exactly once.
  app.get('/api/auth/link/:code', async (req, reply) => {
    const { rows: [l] } = await q(`SELECT * FROM auth_links WHERE code=$1 AND created_at > now() - ($2 || ' minutes')::interval`, [req.params.code, LINK_TTL_MIN]);
    if (!l) return reply.code(404).send({ error: 'expired' });
    if (!l.token) return { pending: true };
    await q(`DELETE FROM auth_links WHERE code=$1`, [l.code]);
    return { id: l.user_id, token: l.token };
  });

  app.post('/api/auth/google', async (req, reply) => {
    const clientId = googleClientId();
    if (!clientId) return reply.code(503).send({ error: 'Google sign-in is not configured' });
    let payload;
    try {
      const ticket = await new OAuth2Client(clientId).verifyIdToken({ idToken: String(req.body?.credential || ''), audience: clientId });
      payload = ticket.getPayload();
    } catch {
      return reply.code(401).send({ error: 'invalid Google credential' });
    }
    if (!payload?.sub || payload.email_verified === false) return reply.code(401).send({ error: 'unverified account' });

    let anonId = req.body?.anonId;
    const link = req.body?.link ? (await q(`SELECT * FROM auth_links WHERE code=$1 AND token IS NULL AND created_at > now() - ($2 || ' minutes')::interval`, [String(req.body.link), LINK_TTL_MIN])).rows[0] : null;
    if (req.body?.link && !link) return reply.code(410).send({ error: 'This sign-in link has expired. Start again from Newsdesk.' });
    if (link) anonId = link.anon_id;

    const userId = await accountFor(payload, anonId);
    const token = await newSession(userId);
    if (link) {
      // The app collects this session by polling; this browser gets its own.
      await q(`UPDATE auth_links SET user_id=$2, token=$3 WHERE code=$1`, [link.code, userId, token]);
      return { ok: true, linked: true, name: payload.name, email: payload.email };
    }
    return { ok: true, id: userId, token, name: payload.name, email: payload.email };
  });

  app.post('/api/auth/logout', async (req) => {
    const token = req.headers['x-nd-token'];
    if (token) await q(`DELETE FROM sessions WHERE token_hash=$1`, [sha256(String(token))]);
    return { ok: true };
  });
}
