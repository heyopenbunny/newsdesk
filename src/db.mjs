// Postgres pool (project-local cluster, see README) + idempotent migration.
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';
import pgvector from 'pgvector/pg';
import { asArr } from './vec.mjs';

export const pool = new pg.Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5544),
  user: process.env.PGUSER || 'newsdesk',
  database: process.env.PGDATABASE || 'newsdesk',
  max: 10,
});

export const q = (text, params) => pool.query(text, params);
export const toSql = pgvector.toSql;

export async function migrate() {
  const sql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  // The server and the collector start together and both migrate: on an empty database two
  // CREATE TABLE IF NOT EXISTS for the same table at once fail ("duplicate key … pg_type"), which
  // crashed the server on a fresh install. One at a time: the second waits, then finds it all done.
  // And only when schema.sql changed: re-running it takes a lock on every table in turn, and the
  // second process doing that while the first was already adding feeds deadlocked (feeds → users).
  const hash = crypto.createHash('sha256').update(sql).digest('hex');
  const c = await pool.connect();
  try {
    await c.query('SELECT pg_advisory_lock(4600001)');
    await c.query(`CREATE TABLE IF NOT EXISTS schema_state (id int PRIMARY KEY, hash text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows: [done] } = await c.query(`SELECT hash FROM schema_state WHERE id = 1`);
    if (done?.hash !== hash) {
      await c.query(sql);
      await c.query(`INSERT INTO schema_state (id, hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET hash = $1, applied_at = now()`, [hash]);
    }
  } finally {
    await c.query('SELECT pg_advisory_unlock(4600001)').catch(() => {});
    c.release();
  }
  // Parse vector columns into arrays on every connection, registered once and globally (a
  // per-connection async registration races the first query).
  const { rows: [t] } = await q(`SELECT oid FROM pg_type WHERE typname = 'vector'`);
  pg.types.setTypeParser(t.oid, (v) => asArr(v));
}
