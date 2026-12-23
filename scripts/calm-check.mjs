// Calm-mode calibration: score a random sample of recent English + Hindi stories and print them
// sorted, so the cut between distressing and not can be read off (and checked by eye).
import { q, pool } from '../src/db.mjs';
import { distressScore } from '../src/calm.mjs';
import { asArr } from '../src/vec.mjs';
const n = Number(process.argv[2] || 300);
const { rows } = await q(`SELECT title, topics, embedding::text e FROM articles WHERE published_at > now() - interval '2 days'
                          AND embedding IS NOT NULL AND lang IN ('en','hi') ORDER BY random() LIMIT $1`, [n]);
const scored = [];
for (const r of rows) scored.push({ s: await distressScore(asArr(r.e)), t: r.title, topic: r.topics[0] });
scored.sort((a, b) => b.s - a.s);
for (const x of scored.filter((_, i) => i < 45 || i % 10 === 0)) console.log(x.s.toFixed(3), x.topic.padEnd(14), x.t.slice(0, 80));
await pool.end();
