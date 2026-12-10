#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// Trains and evaluates trend strategy v1.   Usage: npm run train
//
// Discipline (decided before looking at any results):
//   TRAIN       2019-01-01 → 2023-07-01   choose strategy variant, fit model
//   VALIDATION  2023-07-01 → 2025-01-01   check variant, choose model threshold
//   TEST        2025-01-01 → today        evaluated ONCE, at the end, reported as-is
// Writes models/trend-v1.json (used by the bot) and models/trend-v1-report.md.
// ═══════════════════════════════════════════════════════════════

import { writeFileSync, mkdirSync } from "fs";
import { loadHistory } from "../backtest/history.js";
import { computeFeatures } from "../strategy/features.js";
import { DEFAULT_PARAMS, FEATURE_NAMES } from "../strategy/trendStrategy.js";
import { trainLogistic, predict, auc, calibration } from "../strategy/model.js";
import { generateCandidates, simulatePortfolio, portfolioStats, COSTS } from "./simulate.js";

const UNIVERSE = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "AVAXUSDT", "DOTUSDT", "LINKUSDT"];
const D = s => Date.parse(s + "T00:00:00Z");
const DATA_START = D("2018-01-01");
const SPLITS = {
  train: [D("2019-01-01"), D("2023-07-01")],
  validation: [D("2023-07-01"), D("2025-01-01")],
  test: [D("2025-01-01"), Date.now()],
};
const PORTFOLIO = { riskPct: 1, maxOpen: 4, maxPositionPct: 25, maxDailyLossPct: 3, startingBalance: 10_000 };
const GRID = [];
for (const breakoutLookback of [20, 55])
  for (const trailAtr of [2.5, 3.5])
    for (const usePullback of [true, false]) GRID.push({ ...DEFAULT_PARAMS, breakoutLookback, trailAtr, usePullback });

const f2 = n => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(2));
const f1 = n => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(1));
const day = t => new Date(t).toISOString().slice(0, 10);
const log = (...a) => console.log(...a);

// ─── Data ───
log("Loading history (cached after the first run)...");
const data = {};
for (const s of UNIVERSE) {
  const h4 = await loadHistory(s, "4h", DATA_START, Date.now());
  const d1 = await loadHistory(s, "1d", DATA_START, Date.now());
  data[s] = { f: computeFeatures(h4), d: computeFeatures(d1) };
  log(`  ${s.padEnd(9)} 4H ${String(h4.length).padStart(5)} candles from ${day(h4[0].time)}`);
}
const btc = data.BTCUSDT.d;
const sim = (params, [from, to], extra = {}) => simulatePortfolio(data, btc, params, { ...PORTFOLIO, from, to, ...extra });

// ─── Stage 1: choose the strategy variant on TRAIN only ───
log("\nStage 1 — strategy variants on TRAIN (2019-01 → 2023-07)");
const gridRows = GRID.map(params => ({ params, s: sim(params, SPLITS.train).stats }));
for (const { params, s } of gridRows) {
  log(`  breakout ${String(params.breakoutLookback).padStart(2)}  trail ${params.trailAtr}ATR  pullback ${params.usePullback ? "on " : "off"}  →  ${String(s.trades).padStart(4)} trades  ${f2(s.expectancyR).padStart(5)}R  PF ${f2(s.profitFactor)}  DD ${f1(s.maxDrawdownPct)}%  CAGR ${f1(s.cagrPct)}%`);
}
const eligible = gridRows.filter(r => r.s.trades >= 150);
const best = (eligible.length ? eligible : gridRows).sort((a, b) => b.s.expectancyR - a.s.expectancyR)[0];
const params = best.params;
log(`  → chosen: breakout ${params.breakoutLookback}, trail ${params.trailAtr}ATR, pullback ${params.usePullback ? "on" : "off"}`);

// ─── Stage 2: train the win-probability model ───
log("\nStage 2 — model");
const candidates = UNIVERSE.flatMap(s => generateCandidates(s, data[s].f, data[s].d, btc, params));
const inSplit = ([a, b]) => candidates.filter(c => c.t >= a && c.t < b);
const trainC = inSplit(SPLITS.train), valC = inSplit(SPLITS.validation);
const baseRate = c => (c.reduce((s, x) => s + x.win, 0) / c.length) * 100;
log(`  candidate trades: train ${trainC.length} (win ${f1(baseRate(trainC))}%), validation ${valC.length} (win ${f1(baseRate(valC))}%)`);

const trainOnly = trainLogistic(trainC.map(c => c.features), trainC.map(c => c.win), { lambda: 5 });
const valScores = valC.map(c => predict(trainOnly, c.features));
const trainAuc = auc(trainC.map(c => predict(trainOnly, c.features)), trainC.map(c => c.win));
const valAuc = auc(valScores, valC.map(c => c.win));
log(`  AUC train ${f2(trainAuc)}, validation ${f2(valAuc)}  (0.50 = no skill)`);
const valCalibration = calibration(valScores, valC.map(c => c.win));
for (const b of valCalibration) log(`    predicted ${b.range.padEnd(7)} → ${String(b.trades).padStart(4)} trades, actually won ${f1(b.actualPct)}% (model said ${f1(b.predictedPct)}%)`);

// Choose the probability threshold on VALIDATION (including "no filter")
log("\n  Threshold on VALIDATION (2023-07 → 2025-01):");
const noFilterVal = sim(params, SPLITS.validation).stats;
const thresholdRows = [{ threshold: 0, s: noFilterVal }];
log(`    no model filter  → ${String(noFilterVal.trades).padStart(4)} trades  ${f2(noFilterVal.expectancyR)}R  PF ${f2(noFilterVal.profitFactor)}  return ${f1(noFilterVal.returnPct)}%`);
for (const threshold of [0.25, 0.3, 0.35, 0.4, 0.45]) {
  const s = sim(params, SPLITS.validation, { model: trainOnly, threshold }).stats;
  thresholdRows.push({ threshold, s });
  log(`    prob ≥ ${threshold.toFixed(2)}      → ${String(s.trades).padStart(4)} trades  ${f2(s.expectancyR)}R  PF ${f2(s.profitFactor)}  return ${f1(s.returnPct)}%`);
}
const chosenT = thresholdRows.filter(r => r.s.trades >= 40).sort((a, b) => b.s.expectancyR - a.s.expectancyR)[0];
const useModel = chosenT.threshold > 0 && valAuc > 0.53;
const threshold = useModel ? chosenT.threshold : 0;
log(`  → ${useModel ? `using model filter, threshold ${threshold}` : "model filter not helpful on validation — shipping without it (confidence still reported)"}`);

// Final model for deployment: same settings, refit on train + validation (never sees test)
const fitC = [...trainC, ...valC];
const finalModel = trainLogistic(fitC.map(c => c.features), fitC.map(c => c.win), { lambda: 5 });

// ─── Stage 3: the one-time TEST ───
log("\nStage 3 — TEST (2025-01 → today), run once");
const test = sim(params, SPLITS.test, useModel ? { model: finalModel, threshold } : {});
const testNoModel = sim(params, SPLITS.test);
const bh = s => {
  const k = data[s].f.candles.filter(c => c.closeTime >= SPLITS.test[0]);
  return (k.at(-1).close / k[0].open - 1) * 100;
};
const btcBH = bh("BTCUSDT");
const basketBH = UNIVERSE.reduce((s, x) => s + bh(x), 0) / UNIVERSE.length;
const st = test.stats;
log(`  strategy${useModel ? " + model" : ""}: ${st.trades} trades, win ${f1(st.winRatePct)}%, ${f2(st.expectancyR)}R/trade, PF ${f2(st.profitFactor)}, return ${f1(st.returnPct)}%, max DD ${f1(st.maxDrawdownPct)}%, in market ${f1(st.exposurePct)}% of the time`);
if (useModel) log(`  strategy without model: ${testNoModel.stats.trades} trades, ${f2(testNoModel.stats.expectancyR)}R/trade, return ${f1(testNoModel.stats.returnPct)}%`);
log(`  buy & hold: BTC ${f1(btcBH)}%, equal-weight basket ${f1(basketBH)}%`);

// Same thresholds as the PRD (section 7)
const checks = [
  ["≥ 100 trades over train+validation+test", gridRows.find(r => r.params === params).s.trades + noFilterVal.trades + st.trades >= 100],
  ["Out-of-sample expectancy > 0.15R (validation)", (useModel ? chosenT.s : noFilterVal).expectancyR > 0.15],
  ["Out-of-sample expectancy > 0 (test)", st.expectancyR > 0],
  ["Profit factor > 1.4 (test)", st.profitFactor > 1.4],
  ["Max drawdown < 15% (test)", st.maxDrawdownPct < 15],
];
const pass = checks.every(c => c[1]);
log(`\nVERDICT: ${pass ? "✅ passes — next step is 90 days of paper trading" : "❌ does not pass every PRD threshold"}`);
for (const [name, ok] of checks) log(`  ${ok ? "✓" : "✗"} ${name}`);

// ─── Save model + report ───
mkdirSync("models", { recursive: true });
const modelFile = {
  name: "trend-v1",
  trainedAt: new Date().toISOString(),
  timeframe: "4H",
  universe: UNIVERSE,
  splits: Object.fromEntries(Object.entries(SPLITS).map(([k, [a, b]]) => [k, [day(a), day(b)]])),
  params,
  threshold,
  useModelFilter: useModel,
  featureNames: FEATURE_NAMES,
  ...finalModel,
  metrics: { trainAuc, valAuc, validation: (useModel ? chosenT.s : noFilterVal), test: st, testWithoutModel: testNoModel.stats, btcBuyHoldPct: btcBH, basketBuyHoldPct: basketBH, pass },
};
writeFileSync("models/trend-v1.json", JSON.stringify(modelFile, null, 2));

const weights = FEATURE_NAMES.map((n, j) => [n, finalModel.weights[j]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
const exitCounts = test.trades.reduce((m, t) => ((m[t.exitReason] = (m[t.exitReason] || 0) + 1), m), {});
const bySymbol = UNIVERSE.map(s => {
  const tr = test.trades.filter(t => t.symbol === s);
  return [s, tr.length, tr.length ? tr.reduce((a, t) => a + t.rMultiple, 0) / tr.length : null, tr.reduce((a, t) => a + t.pnl, 0)];
});
const row = s => `| ${s.trades} | ${f1(s.winRatePct)}% | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f1(s.returnPct)}% | ${f1(s.cagrPct)}% | ${f1(s.maxDrawdownPct)}% | ${f2(s.sharpe)} | ${f1(s.exposurePct)}% |`;
const header = "| Trades | Win rate | Expectancy | Profit factor | Return | CAGR | Max drawdown | Sharpe | Time in market |\n|---|---|---|---|---|---|---|---|---|";

writeFileSync("models/trend-v1-report.md", `# Trend strategy v1 — training report

Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train\`.

**Verdict: ${pass ? "passes every PRD threshold. Next step: 90 days of paper trading before any real money." : "does not pass every PRD threshold. Do not trade real money with it."}**

${checks.map(([n, ok]) => `- ${ok ? "✓" : "✗"} ${n}`).join("\n")}

## Test period (${day(SPLITS.test[0])} → ${day(SPLITS.test[1])}), never used for any decision

${header}
${row(st)}

${useModel ? `Without the model filter the strategy made ${testNoModel.stats.trades} trades at ${f2(testNoModel.stats.expectancyR)}R per trade (${f1(testNoModel.stats.returnPct)}% return).\n\n` : ""}Buy and hold over the same period: BTC ${f1(btcBH)}%, equal-weight basket of the 10 coins ${f1(basketBH)}%.

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
${bySymbol.map(([s, n, r, pnl]) => `| ${s} | ${n} | ${f2(r)} | $${f2(pnl)} |`).join("\n")}

Exits: ${Object.entries(exitCounts).map(([k, n]) => `${k.replace(/_/g, " ").toLowerCase()} ${n}`).join(", ") || "none"}.

## How it was built

- **Data:** Binance 4H and daily candles for ${UNIVERSE.join(", ")}.
- **Costs:** ${COSTS.fee * 100}% fee per side, ${COSTS.slippage * 100}% slippage per fill, entries at the next candle's open, stops checked against the candle low before the high.
- **Portfolio rules:** ${PORTFOLIO.riskPct}% of equity risked per trade, at most ${PORTFOLIO.maxOpen} positions, ${PORTFOLIO.maxPositionPct}% max per position, new trades stop for the day after a ${PORTFOLIO.maxDailyLossPct}% loss.
- **Splits:** train ${day(SPLITS.train[0])} → ${day(SPLITS.train[1])}, validation → ${day(SPLITS.validation[1])}, test → today.

### Stage 1: strategy variant (train period only)

| Breakout | Trailing stop | Pullback entries | Trades | Expectancy | Profit factor | Max drawdown | CAGR |
|---|---|---|---|---|---|---|---|
${gridRows.map(({ params: q, s }) => `| ${q.breakoutLookback} candles | ${q.trailAtr} ATR | ${q.usePullback ? "on" : "off"} | ${s.trades} | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f1(s.maxDrawdownPct)}% | ${f1(s.cagrPct)}% |`).join("\n")}

Chosen: highest train expectancy with at least 150 trades → breakout ${params.breakoutLookback}, trailing ${params.trailAtr} ATR, pullback entries ${params.usePullback ? "on" : "off"}.

### Stage 2: win-probability model

Logistic regression on ${FEATURE_NAMES.length} features, trained on ${trainC.length} historical trades (${f1(baseRate(trainC))}% won). AUC: train ${f2(trainAuc)}, validation ${f2(valAuc)} (0.50 = no better than chance).

Calibration on validation (does "X% likely" mean X% actually won?):

| Model said | Trades | Model's average | Actually won |
|---|---|---|---|
${valCalibration.map(b => `| ${b.range} | ${b.trades} | ${f1(b.predictedPct)}% | ${f1(b.actualPct)}% |`).join("\n")}

Threshold choice on validation:

| Filter | Trades | Expectancy | Profit factor | Return |
|---|---|---|---|---|
${thresholdRows.map(({ threshold: th, s }) => `| ${th ? `prob ≥ ${th}` : "none"} | ${s.trades} | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f1(s.returnPct)}% |`).join("\n")}

${useModel ? `Used: probability ≥ ${threshold}.` : "The model filter did not clearly help on validation, so the bot trades every valid setup and only reports the probability as its confidence."}

Most influential features (final model, standardised weights; positive = more likely to win):

${weights.map(([n, w]) => `- \`${n}\`: ${w >= 0 ? "+" : ""}${w.toFixed(3)}`).join("\n")}

## Limitations

- **Survivorship bias:** the coins are today's large caps. Coins that collapsed (e.g. LUNA, FTT) aren't in the data, which flatters every crypto backtest.
- **One market history:** 2019–2026 includes two bull and two bear markets. That's still a small number of regimes.
- **Fills:** real slippage in fast markets can be worse than ${COSTS.slippage * 100}%, especially on stop-outs.
- **Past performance does not guarantee future results.**
`);
log("\nSaved models/trend-v1.json and models/trend-v1-report.md");
