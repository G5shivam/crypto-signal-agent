// ═══════════════════════════════════════════════════════════════
// Win-probability model (L2-regularised logistic regression).
//
// Deliberately simple: with a few thousand trades, a small linear model
// generalises far better than a complex one, and its weights are readable
// (you can see WHICH conditions make a setup more likely to win).
// Output is a probability, checked for calibration on unseen data, so a
// "62% confidence" means roughly 62% of such trades actually won.
// ═══════════════════════════════════════════════════════════════

import { readFileSync, existsSync } from "fs";
import { resolve } from "path";

const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-35, Math.min(35, z))));

/**
 * X: number[][] (rows of features), y: 0/1 labels.
 * Returns { weights, bias, mean, std } — features are standardised with
 * statistics from the TRAINING data only.
 */
export function trainLogistic(X, y, { lambda = 1.0, lr = 0.1, iterations = 3000 } = {}) {
  const n = X.length, m = X[0].length;
  const mean = new Array(m).fill(0), std = new Array(m).fill(0);
  for (const row of X) row.forEach((v, j) => (mean[j] += v / n));
  for (const row of X) row.forEach((v, j) => (std[j] += (v - mean[j]) ** 2 / n));
  for (let j = 0; j < m; j++) std[j] = Math.sqrt(std[j]) || 1;
  const Z = X.map(row => row.map((v, j) => (v - mean[j]) / std[j]));

  const w = new Array(m).fill(0);
  let b = Math.log((y.reduce((s, v) => s + v, 0) + 1) / (n - y.reduce((s, v) => s + v, 0) + 1)); // start at base rate
  for (let it = 0; it < iterations; it++) {
    const gw = new Array(m).fill(0);
    let gb = 0;
    for (let r = 0; r < n; r++) {
      const err = sigmoid(b + Z[r].reduce((s, v, j) => s + v * w[j], 0)) - y[r];
      for (let j = 0; j < m; j++) gw[j] += err * Z[r][j];
      gb += err;
    }
    for (let j = 0; j < m; j++) w[j] -= lr * (gw[j] / n + (lambda / n) * w[j]);
    b -= lr * (gb / n);
  }
  return { weights: w, bias: b, mean, std };
}

export function predict(model, features) {
  const z = features.reduce((s, v, j) => s + ((v - model.mean[j]) / model.std[j]) * model.weights[j], model.bias);
  return sigmoid(z);
}

/** Area under the ROC curve: 0.5 = coin flip, 1.0 = perfect ranking. */
export function auc(scores, labels) {
  const pairs = scores.map((s, i) => [s, labels[i]]).sort((a, b) => a[0] - b[0]);
  let rankSum = 0, pos = 0;
  for (let i = 0; i < pairs.length; ) {
    let j = i;
    while (j < pairs.length && pairs[j][0] === pairs[i][0]) j++;
    const avgRank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (pairs[k][1]) { rankSum += avgRank; pos++; }
    i = j;
  }
  const neg = pairs.length - pos;
  return pos && neg ? (rankSum - (pos * (pos + 1)) / 2) / (pos * neg) : null;
}

/** Predicted vs actual win rate in probability buckets. */
export function calibration(scores, labels, buckets = [0, 0.2, 0.3, 0.4, 0.5, 0.6, 1.01]) {
  const out = [];
  for (let b = 0; b < buckets.length - 1; b++) {
    const idx = scores.map((s, i) => i).filter(i => scores[i] >= buckets[b] && scores[i] < buckets[b + 1]);
    if (!idx.length) continue;
    out.push({
      range: `${Math.round(buckets[b] * 100)}-${Math.round(Math.min(buckets[b + 1], 1) * 100)}%`,
      trades: idx.length,
      predictedPct: (idx.reduce((s, i) => s + scores[i], 0) / idx.length) * 100,
      actualPct: (idx.reduce((s, i) => s + labels[i], 0) / idx.length) * 100,
    });
  }
  return out;
}

/**
 * Coins the strategy may buy at time t. Newer models carry a point-in-time
 * universe per calendar year (ranked on the year before); if the year is
 * missing (e.g. the model has not been retrained since New Year), the most
 * recent earlier year is used. Older models have one fixed list.
 */
export function universeFor(model, t = Date.now()) {
  const byYear = model?.universeByYear;
  if (!byYear) return model?.universe || [];
  const year = new Date(t).getUTCFullYear();
  const years = Object.keys(byYear).map(Number).filter(y => y <= year);
  return years.length ? byYear[Math.max(...years)] : [];
}

let cached = null;
/** Loads the trained model shipped with the app (models/trend-v3.json; v1 and v2 are kept for comparison). */
export function loadTrendModel(file = process.env.TREND_MODEL_FILE || "models/trend-v3.json") {
  if (cached && cached.file === file) return cached.model;
  const path = resolve(file);
  if (!existsSync(path)) return null;
  const model = JSON.parse(readFileSync(path, "utf8"));
  cached = { file, model };
  return model;
}
