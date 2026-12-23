// Search quality check on the local data: for each query, the top 10 results with their
// similarity and word hits, plus timing. Judge by eye (or label) — used to set MIN_SIM.
import { queryVec, terms, searchArticles } from '../src/search.mjs';
import { pool } from '../src/db.mjs';
const queries = process.argv.slice(2).length ? process.argv.slice(2)
  : ['Sooryavanshi', 'Delhi air pollution', 'Gaza ceasefire', 'iPhone', 'Bitcoin price', 'सोने का भाव', 'Anthropic Claude', 'Ukraine war'];
for (const text of queries) {
  const vec = await queryVec(text); const words = terms(text); const t0 = Date.now();
  const rows = await searchArticles({ vec, words, langs: ['en', 'hi'], limit: 10 });
  console.log(`\n## ${text}  (${Date.now() - t0} ms, ${rows.length} results)`);
  for (const r of rows) console.log(`  ${(+r.sim).toFixed(3)} ${r.hits ? `${r.hits}/${words.length}w` : '   '} ${r.title.slice(0, 80)}`);
}
await pool.end();
