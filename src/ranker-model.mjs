// Learned ranking weights (data/ranker.json, written by scripts/train-ranker.mjs). Used only when
// the trainer marked the model `adopted` — i.e. it beat the hand-tuned score on held-out data.
// Otherwise learnedScore() returns null and the ranker keeps the hand-tuned sum.
import fs from 'node:fs';
import { dataPath } from './paths.mjs';

export const MODEL_FILE = dataPath('ranker.json');
export const FEATURES = ['interest', 'session', 'topic', 'source', 'follow', 'popular', 'fresh', 'seen', 'readAlready'];

let model = null, mtime = 0, checkedAt = 0;
function current() {
  if (Date.now() - checkedAt < 60e3) return model;
  checkedAt = Date.now();
  try {
    const m = fs.statSync(MODEL_FILE).mtimeMs;
    if (m !== mtime) { mtime = m; model = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8')); }
  } catch { model = null; mtime = 0; }
  return model;
}

export function learnedScore(parts) {
  const m = current();
  if (!m?.adopted) return null;
  let s = 0;
  for (const k of FEATURES) s += m.weights[k] * (((parts[k] ?? 0) - m.mean[k]) / m.std[k]);
  return s;
}
