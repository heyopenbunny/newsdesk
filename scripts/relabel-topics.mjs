// Re-run topic labelling over stored embeddings (after editing src/topics.mjs). No re-embedding.
import { q, pool } from '../src/db.mjs';
import { topicsFor } from '../src/topics.mjs';
import { asArr } from '../src/vec.mjs';
let last = 0, n = 0;
for (;;) {
  const { rows } = await q(`SELECT id, lang, title, summary, url, tags, embedding::text AS e FROM articles WHERE embedding IS NOT NULL AND id > $1 ORDER BY id LIMIT 500`, [last]);
  if (!rows.length) break;
  for (const r of rows) await q(`UPDATE articles SET topics=$2 WHERE id=$1`, [r.id, await topicsFor(asArr(r.e), r.lang, `${r.title} ${r.summary || ''}`, { url: r.url, tags: r.tags })]);
  last = rows.at(-1).id; n += rows.length;
}
console.log('relabelled', n);
await pool.end();
