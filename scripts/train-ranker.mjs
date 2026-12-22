// Learn how much each ranking feature predicts a genuine read, from what users were actually
// shown (impression events carry the served features) and what they did with it.
//   node scripts/train-ranker.mjs
//
// Label: 1 if the user read the story (dwell ≥ 8 s, or liked / saved / shared it), else 0.
// Model: L2-regularised logistic regression on standardised features, plus log(1+position) as a
// training-only feature so the model doesn't learn "top cards get clicked" (position bias); it is
// dropped when serving. Evaluated on the most recent 20% of impressions (time split) against the
// hand-tuned score; adopted only if it wins by a margin with enough positives.
import fs from 'node:fs';
import { q, pool } from '../src/db.mjs';
import { FEATURES, MODEL_FILE } from '../src/ranker-model.mjs';

const MIN_POSITIVES = 200;
const MIN_AUC_GAIN = 0.005;

function auc(scores, labels) {
  const idx = scores.map((s, i) => i).sort((a, b) => scores[a] - scores[b]);
  let rankSum = 0, pos = 0;
  idx.forEach((i, r) => { if (labels[i]) { rankSum += r + 1; pos++; } });
  const neg = labels.length - pos;
  return pos && neg ? (rankSum - pos * (pos + 1) / 2) / (pos * neg) : 0.5;
}

export async function train({ write = true, log = console.log } = {}) {
  const { rows } = await q(`
    SELECT i.meta, i.created_at,
           EXISTS (SELECT 1 FROM events e WHERE e.user_id = i.user_id AND e.article_id = i.article_id
                     AND ((e.type = 'dwell' AND e.value >= 8) OR e.type IN ('like','save','share'))) AS label
    FROM events i
    WHERE i.type = 'impression' AND i.meta ? 'f' AND i.created_at > now() - interval '30 days'
    ORDER BY i.created_at`);
  const data = rows.map((r) => ({
    x: [...FEATURES.map((k) => Number(r.meta.f[k] ?? 0)), Math.log1p(Number(r.meta.pos ?? 0))],
    y: r.label ? 1 : 0,
  }));
  const positives = data.filter((d) => d.y).length;
  log(`impressions ${data.length}, reads ${positives}`);
  if (data.length < 100 || positives < 20) { log('not enough data yet'); return null; }

  const split = Math.floor(data.length * 0.8);
  const trainSet = data.slice(0, split), test = data.slice(split);
  const D = FEATURES.length + 1;
  const mean = Array(D).fill(0), std = Array(D).fill(0);
  for (const d of trainSet) d.x.forEach((v, j) => (mean[j] += v / trainSet.length));
  for (const d of trainSet) d.x.forEach((v, j) => (std[j] += (v - mean[j]) ** 2 / trainSet.length));
  for (let j = 0; j < D; j++) std[j] = Math.sqrt(std[j]) || 1;
  const z = (x) => x.map((v, j) => (v - mean[j]) / std[j]);

  // Batch gradient descent; positives re-weighted so a rare "read" still moves the weights.
  const w = Array(D).fill(0);
  let b = 0;
  const posW = (trainSet.length - positives) / Math.max(1, trainSet.filter((d) => d.y).length);
  const lr = 0.1, l2 = 1e-3;
  const Z = trainSet.map((d) => z(d.x));
  for (let it = 0; it < 600; it++) {
    const g = Array(D).fill(0);
    let gb = 0, wsum = 0;
    for (let i = 0; i < Z.length; i++) {
      const p = 1 / (1 + Math.exp(-(Z[i].reduce((s, v, j) => s + v * w[j], b))));
      const sw = trainSet[i].y ? posW : 1;
      const err = (p - trainSet[i].y) * sw;
      for (let j = 0; j < D; j++) g[j] += err * Z[i][j];
      gb += err; wsum += sw;
    }
    for (let j = 0; j < D; j++) w[j] -= lr * (g[j] / wsum + l2 * w[j]);
    b -= lr * gb / wsum;
  }

  // Held-out comparison. Serving drops the position feature, so score test rows without it too.
  const learned = test.map((d) => z(d.x).slice(0, FEATURES.length).reduce((s, v, j) => s + v * w[j], 0));
  const baseline = test.map((d) => d.x.slice(0, FEATURES.length).reduce((a, c) => a + c, 0));
  const labels = test.map((d) => d.y);
  const aucLearned = auc(learned, labels), aucBase = auc(baseline, labels);
  const adopted = positives >= MIN_POSITIVES && aucLearned > aucBase + MIN_AUC_GAIN;

  const model = {
    trainedAt: new Date().toISOString(),
    impressions: data.length, positives,
    auc: +aucLearned.toFixed(4), baselineAuc: +aucBase.toFixed(4), adopted,
    weights: Object.fromEntries(FEATURES.map((k, j) => [k, +w[j].toFixed(4)])),
    positionWeight: +w[FEATURES.length].toFixed(4),
    mean: Object.fromEntries(FEATURES.map((k, j) => [k, mean[j]])),
    std: Object.fromEntries(FEATURES.map((k, j) => [k, std[j]])),
  };
  log(`held-out AUC: learned ${model.auc} vs hand-tuned ${model.baselineAuc} → ${adopted ? 'ADOPTED' : 'not adopted'}${positives < MIN_POSITIVES ? ` (needs ≥ ${MIN_POSITIVES} reads)` : ''}`);
  log(`weights ${JSON.stringify(model.weights)} position ${model.positionWeight}`);
  if (write) fs.writeFileSync(MODEL_FILE, JSON.stringify(model, null, 2));
  return model;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await train();
  await pool.end();
}
