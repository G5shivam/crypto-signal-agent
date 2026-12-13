#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// Trains and evaluates trend strategy v3.   Usage: npm run train
//
// Discipline (decided before looking at any results):
//   TRAIN       2019-01-01 → 2023-07-01   choose strategy variant + risk per trade, fit model
//   VALIDATION  2023-07-01 → 2025-01-01   check variant, choose model threshold
//   TEST        2025-01-01 → today        evaluated ONCE, at the end, reported as-is
// Writes models/trend-v3.json (used by the bot) and models/trend-v3-report.md.
//
// v3 vs v2 (models/trend-v2-*, kept for comparison):
//   • point-in-time universe: each year, the top 20 coins by the PREVIOUS year's
//     Binance USDT volume (research/universe.js), delisted coins included. v1/v2
//     used 10 of today's large caps, which is hindsight and gives few trades.
//   • risk per trade AND max open positions chosen on train
//   • results are also split into the original 10 coins vs coins the rules were never tuned on
//
// v2 vs v1:
//   • wider grid: trailing stop 3.5–8 ATR (v1 stopped at 3.5, the edge of its grid)
//     and initial stop 2–3 ATR
//   • variant chosen by train SQN (consistency), not raw expectancy
//   • risk per trade chosen on train so max drawdown stays under the PRD's 15%
//   • other exit ideas (partial take-profit, time stop, stricter BTC filter...)
//     are measured on train + validation and reported, but only adopted via the grid
// ═══════════════════════════════════════════════════════════════

import { writeFileSync, mkdirSync } from "fs";
import { loadHistory } from "../backtest/history.js";
import { computeFeatures } from "../strategy/features.js";
import { DEFAULT_PARAMS, FEATURE_NAMES } from "../strategy/trendStrategy.js";
import { trainLogistic, predict, auc, calibration } from "../strategy/model.js";
import { generateCandidates, simulatePortfolio, portfolioStats, COSTS } from "./simulate.js";
import { buildUniverse } from "./universe.js";

// The fixed list v1 and v2 traded. Kept only to report "coins the rules were tuned on" vs the rest.
const ORIGINAL_10 = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "AVAXUSDT", "DOTUSDT", "LINKUSDT"];
const TOP_N = 20;
const D = s => Date.parse(s + "T00:00:00Z");
const DATA_START = D("2018-01-01");
const SPLITS = {
  train: [D("2019-01-01"), D("2023-07-01")],
  validation: [D("2023-07-01"), D("2025-01-01")],
  test: [D("2025-01-01"), Date.now()],
};
const NAME = "trend-v3";
const PORTFOLIO = { riskPct: 1, maxOpen: 4, maxPositionPct: 25, maxDailyLossPct: 3, startingBalance: 10_000 };
// Portfolio settings tried on train: the combination with the highest train CAGR
// among those with train drawdown < MAX_DD wins
const RISK_LEVELS = [1, 0.75, 0.5];  // % of equity per trade
const MAX_OPEN_LEVELS = [4, 6, 8];
const MAX_DD = 15;
const MIN_TRAIN_TRADES = 150;
const GRID = [];
for (const breakoutLookback of [20, 55])
  for (const trailAtr of [3.5, 4.5, 5.5, 6.5, 8])
    for (const stopAtr of [2, 2.5, 3])
      for (const usePullback of [true, false]) GRID.push({ ...DEFAULT_PARAMS, breakoutLookback, trailAtr, stopAtr, usePullback });
// One-at-a-time changes to the chosen variant, reported for transparency (not used to choose)
const IDEAS = [
  ["partial take-profit: half at +1R, rest to break-even", { partialAtR: 1 }],
  ["partial take-profit: half at +2R", { partialAtR: 2 }],
  ["time stop: exit if < +0.5R after 30 candles (5 days)", { timeStopBars: 30 }],
  ["BTC must be in a full daily uptrend (EMA50 > EMA200)", { btcStrict: true }],
  ["stronger trend required (ADX ≥ 25)", { adxMin: 25 }],
  ["more volume required (≥ 1.5× average)", { volMin: 1.5 }],
];

const f2 = n => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(2));
const f1 = n => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(1));
const day = t => new Date(t).toISOString().slice(0, 10);
const log = (...a) => console.log(...a);

// ─── Universe + data ───
const universeByYear = await buildUniverse({ topN: TOP_N, fromYear: 2019, onProgress: log });
log("Universe (top " + TOP_N + " by the previous year's volume):");
for (const [y, list] of Object.entries(universeByYear)) log(`  ${y}: ${list.map(x => x.replace(/USDT$/, "")).join(" ")}`);
const setByYear = Object.fromEntries(Object.entries(universeByYear).map(([y, list]) => [y, new Set(list)]));
const inUniverse = (symbol, t) => setByYear[new Date(t).getUTCFullYear()]?.has(symbol) ?? false;

log("\nLoading history (cached after the first run)...");
const data = {};
const noData = [];
for (const s of new Set(["BTCUSDT", ...Object.values(universeByYear).flat()])) {
  const h4 = await loadHistory(s, "4h", DATA_START, Date.now());
  const d1 = await loadHistory(s, "1d", DATA_START, Date.now());
  // Coins delisted before 2019 (e.g. BCC, VEN) rank on 2018 volume but have nothing left to trade
  if (h4.length < 300 || d1.length < 50) { noData.push(s); continue; }
  data[s] = { f: computeFeatures(h4), d: computeFeatures(d1) };
}
const SYMBOLS = Object.keys(data);
log(`  ${SYMBOLS.length} coins loaded${noData.length ? `; no usable history for ${noData.join(", ")}` : ""}`);
const btc = data.BTCUSDT.d;
let portfolio = { ...PORTFOLIO };
const sim = (params, [from, to], extra = {}) => simulatePortfolio(data, btc, params, { ...portfolio, eligible: inUniverse, from, to, ...extra });
const variantName = q => `breakout ${q.breakoutLookback}, stop ${q.stopAtr} ATR, trail ${q.trailAtr} ATR, pullback ${q.usePullback ? "on" : "off"}`;

// ─── Stage 1: choose the strategy variant and risk per trade on TRAIN only ───
log(`\nStage 1 — ${GRID.length} strategy variants on TRAIN (2019-01 → 2023-07)`);
const gridRows = GRID.map(params => ({ params, s: sim(params, SPLITS.train).stats }));
for (const { params: q, s } of gridRows) {
  log(`  ${variantName(q).padEnd(56)} →  ${String(s.trades).padStart(4)} trades  ${f2(s.expectancyR).padStart(5)}R  PF ${f2(s.profitFactor)}  SQN ${f2(s.sqn)}  DD ${f1(s.maxDrawdownPct)}%`);
}
const eligible = gridRows.filter(r => r.s.trades >= MIN_TRAIN_TRADES);
const best = (eligible.length ? eligible : gridRows).sort((a, b) => (b.s.sqn ?? -Infinity) - (a.s.sqn ?? -Infinity))[0];
const params = best.params;
log(`  → chosen (highest train SQN with ≥ ${MIN_TRAIN_TRADES} trades): ${variantName(params)}`);

const riskRows = [];
for (const maxOpen of MAX_OPEN_LEVELS)
  for (const riskPct of RISK_LEVELS) riskRows.push({ riskPct, maxOpen, s: sim(params, SPLITS.train, { riskPct, maxOpen }).stats });
for (const r of riskRows) log(`  risk ${r.riskPct}% × max ${r.maxOpen} positions → train CAGR ${f1(r.s.cagrPct)}%, max drawdown ${f1(r.s.maxDrawdownPct)}%`);
const withinDd = riskRows.filter(r => r.s.maxDrawdownPct < MAX_DD);
const chosenPortfolio = withinDd.length
  ? withinDd.sort((a, b) => b.s.cagrPct - a.s.cagrPct)[0]
  : [...riskRows].sort((a, b) => a.s.maxDrawdownPct - b.s.maxDrawdownPct)[0];
const { riskPct, maxOpen } = chosenPortfolio;
portfolio = { ...PORTFOLIO, riskPct, maxOpen };
log(`  → ${riskPct}% risk per trade, max ${maxOpen} positions (${withinDd.length ? `highest train CAGR with drawdown < ${MAX_DD}%` : `no combination stayed under ${MAX_DD}% on train; this one has the lowest drawdown`})`);

log("\n  Other ideas, one at a time on the chosen variant (reported, not used to choose):");
const ideaRows = [["chosen variant as is", {}], ...IDEAS].map(([name, change]) => {
  const q = { ...params, ...change };
  return { name, train: sim(q, SPLITS.train).stats, val: sim(q, SPLITS.validation).stats };
});
for (const r of ideaRows) log(`    ${r.name.padEnd(54)} train ${f2(r.train.expectancyR).padStart(5)}R PF ${f2(r.train.profitFactor)} | validation ${f2(r.val.expectancyR).padStart(5)}R PF ${f2(r.val.profitFactor)}`);

// ─── Stage 2: train the win-probability model ───
log("\nStage 2 — model");
const candidates = SYMBOLS.flatMap(s => generateCandidates(s, data[s].f, data[s].d, btc, params, COSTS, t => inUniverse(s, t)));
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
// Equal-weight basket of the coins that were in the universe when the test period began
const testBasket = universeByYear[new Date(SPLITS.test[0]).getUTCFullYear()].filter(x => data[x]);
const basketBH = testBasket.reduce((s, x) => s + bh(x), 0) / testBasket.length;
const st = test.stats;
log(`  strategy${useModel ? " + model" : ""}: ${st.trades} trades, win ${f1(st.winRatePct)}%, ${f2(st.expectancyR)}R/trade, PF ${f2(st.profitFactor)}, return ${f1(st.returnPct)}%, max DD ${f1(st.maxDrawdownPct)}%, in market ${f1(st.exposurePct)}% of the time`);
if (useModel) log(`  strategy without model: ${testNoModel.stats.trades} trades, ${f2(testNoModel.stats.expectancyR)}R/trade, return ${f1(testNoModel.stats.returnPct)}%`);
log(`  buy & hold: BTC ${f1(btcBH)}%, equal-weight basket ${f1(basketBH)}%`);

// Same thresholds as the PRD (section 7)
const checks = [
  ["≥ 100 trades over train+validation+test", gridRows.find(r => r.params === params).s.trades + noFilterVal.trades + st.trades >= 100],
  ["Out-of-sample expectancy > 0.15R (validation)", (useModel ? chosenT.s : noFilterVal).expectancyR > 0.15],
  ["Out-of-sample expectancy > 0.15R (test)", st.expectancyR > 0.15],
  ["Profit factor > 1.4 (test)", st.profitFactor > 1.4],
  ["Max drawdown < 15% (test)", st.maxDrawdownPct < MAX_DD],
  ["Sharpe > 1 (test)", st.sharpe > 1],
];
const pass = checks.every(c => c[1]);
log(`\nVERDICT: ${pass ? "✅ passes — next step is 90 days of paper trading" : "❌ does not pass every PRD threshold"}`);
for (const [name, ok] of checks) log(`  ${ok ? "✓" : "✗"} ${name}`);

// ─── Save model + report ───
mkdirSync("models", { recursive: true });
const modelFile = {
  name: NAME,
  trainedAt: new Date().toISOString(),
  timeframe: "4H",
  // Coins that may be bought, per calendar year (ranked on the year before). universe = the latest year.
  universeByYear,
  universe: universeByYear[Math.max(...Object.keys(universeByYear).map(Number))],
  splits: Object.fromEntries(Object.entries(SPLITS).map(([k, [a, b]]) => [k, [day(a), day(b)]])),
  params,
  // Risk per trade the results were measured with; the bot defaults to it for this model
  riskPct,
  maxOpen,
  threshold,
  useModelFilter: useModel,
  featureNames: FEATURE_NAMES,
  ...finalModel,
  metrics: { trainAuc, valAuc, validation: (useModel ? chosenT.s : noFilterVal), test: st, testWithoutModel: testNoModel.stats, btcBuyHoldPct: btcBH, basketBuyHoldPct: basketBH, pass },
};
writeFileSync(`models/${NAME}.json`, JSON.stringify(modelFile, null, 2));

const weights = FEATURE_NAMES.map((n, j) => [n, finalModel.weights[j]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
const exitCounts = test.trades.reduce((m, t) => ((m[t.exitReason] = (m[t.exitReason] || 0) + 1), m), {});
const bySymbol = SYMBOLS.map(s => {
  const tr = test.trades.filter(t => t.symbol === s);
  return [s, tr.length, tr.length ? tr.reduce((a, t) => a + t.rMultiple, 0) / tr.length : null, tr.reduce((a, t) => a + t.pnl, 0)];
}).filter(r => r[1] > 0).sort((a, b) => b[3] - a[3]);

// Do the rules work on coins they were never tuned on? (v1/v2 were built on ORIGINAL_10 only)
const groupStats = trades => {
  const r = trades.map(t => t.rMultiple);
  const win = r.filter(x => x > 0).reduce((a, b) => a + b, 0), loss = -r.filter(x => x <= 0).reduce((a, b) => a + b, 0);
  return { trades: r.length, expectancyR: r.length ? r.reduce((a, b) => a + b, 0) / r.length : null, pfR: loss ? win / loss : null };
};
const finalRuns = { train: sim(params, SPLITS.train, useModel ? { model: trainOnly, threshold } : {}), validation: sim(params, SPLITS.validation, useModel ? { model: trainOnly, threshold } : {}), test };
const splitRows = Object.entries(finalRuns).map(([period, run]) => ({
  period,
  original: groupStats(run.trades.filter(t => ORIGINAL_10.includes(t.symbol))),
  others: groupStats(run.trades.filter(t => !ORIGINAL_10.includes(t.symbol))),
}));
log("\n  Original 10 coins vs the rest (R per trade, profit factor in R):");
for (const r of splitRows) log(`    ${r.period.padEnd(10)} original 10: ${String(r.original.trades).padStart(3)} trades ${f2(r.original.expectancyR)}R PF ${f2(r.original.pfR)} | other coins: ${String(r.others.trades).padStart(3)} trades ${f2(r.others.expectancyR)}R PF ${f2(r.others.pfR)}`);
const row = s => `| ${s.trades} | ${f1(s.winRatePct)}% | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f1(s.returnPct)}% | ${f1(s.cagrPct)}% | ${f1(s.maxDrawdownPct)}% | ${f2(s.sharpe)} | ${f1(s.exposurePct)}% |`;
const header = "| Trades | Win rate | Expectancy | Profit factor | Return | CAGR | Max drawdown | Sharpe | Time in market |\n|---|---|---|---|---|---|---|---|---|";

writeFileSync(`models/${NAME}-report.md`, `# Trend strategy v3 — training report

Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train\`.

**Verdict: ${pass ? "passes every PRD threshold. Next step: 90 days of paper trading before any real money." : "does not pass every PRD threshold. Do not trade real money with it."}**

${checks.map(([n, ok]) => `- ${ok ? "✓" : "✗"} ${n}`).join("\n")}

## Test period (${day(SPLITS.test[0])} → ${day(SPLITS.test[1])}), never used for any decision

${header}
${row(st)}

${useModel ? `Without the model filter the strategy made ${testNoModel.stats.trades} trades at ${f2(testNoModel.stats.expectancyR)}R per trade (${f1(testNoModel.stats.returnPct)}% return).\n\n` : ""}Buy and hold over the same period: BTC ${f1(btcBH)}%, equal-weight basket of the ${testBasket.length} coins in the universe at the start ${f1(basketBH)}%.

### Do the rules work on coins they were never tuned on?

The first two versions were designed on 10 hand-picked coins. This table separates those from every other coin in the universe.

| Period | Original 10: trades | Avg R | PF (in R) | Other coins: trades | Avg R | PF (in R) |
|---|---|---|---|---|---|---|
${splitRows.map(r => `| ${r.period} | ${r.original.trades} | ${f2(r.original.expectancyR)}R | ${f2(r.original.pfR)} | ${r.others.trades} | ${f2(r.others.expectancyR)}R | ${f2(r.others.pfR)} |`).join("\n")}

### Test period by coin

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
${bySymbol.map(([s, n, r, pnl]) => `| ${s} | ${n} | ${f2(r)} | $${f2(pnl)} |`).join("\n")}

Exits: ${Object.entries(exitCounts).map(([k, n]) => `${k.replace(/_/g, " ").toLowerCase()} ${n}`).join(", ") || "none"}.

## How it was built

)}.", ")}.
- **Costs:** ${COSTS.fee * 100}% fee per side, ${COSTS.slippage * 100}% slippage per fill, entries at the next candle's open, stops checked against the candle low before the high.
- **Portfolio rules:** ${riskPct}% of equity risked per trade and at most ${maxOpen} positions (both chosen on train, see below), ${PORTFOLIO.maxPositionPct}% max per position, new trades stop for the day after a ${PORTFOLIO.maxDailyLossPct}% loss.
- **Splits:** train ${day(SPLITS.train[0])} → ${day(SPLITS.train[1])}, validation → ${day(SPLITS.validation[1])}, test → today.

### Stage 1: strategy variant (train period only)

All variants were run at 1% risk per trade.

| Breakout | Initial stop | Trailing stop | Pullback entries | Trades | Expectancy | Profit factor | SQN | Max drawdown | CAGR |
|---|---|---|---|---|---|---|---|---|---|
${gridRows.map(({ params: q, s }) => `| ${q.breakoutLookback} candles | ${q.stopAtr} ATR | ${q.trailAtr} ATR | ${q.usePullback ? "on" : "off"} | ${s.trades} | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f2(s.sqn)} | ${f1(s.maxDrawdownPct)}% | ${f1(s.cagrPct)}% |`).join("\n")}

Chosen: highest train SQN with at least ${MIN_TRAIN_TRADES} trades → **${variantName(params)}**.

Portfolio settings (train period, chosen variant):

| Risk per trade | Max positions | Train CAGR | Train max drawdown |
|---|---|---|---|
${riskRows.map(r => `| ${r.riskPct}% | ${r.maxOpen} | ${f1(r.s.cagrPct)}% | ${f1(r.s.maxDrawdownPct)}% |`).join("\n")}

Chosen: **${riskPct}% risk, max ${maxOpen} positions**${withinDd.length ? `, the highest train CAGR with drawdown under ${MAX_DD}%` : `. No combination stayed under ${MAX_DD}% on train, so this is the one with the lowest drawdown`}.

### Other ideas tested (train and validation only, not adopted unless noted)

| Change to the chosen variant | Train expectancy | Train PF | Validation expectancy | Validation PF |
|---|---|---|---|---|
${ideaRows.map(r => `| ${r.name} | ${f2(r.train.expectancyR)}R | ${f2(r.train.profitFactor)} | ${f2(r.val.expectancyR)}R | ${f2(r.val.profitFactor)} |`).join("\n")}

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

- **Survivorship bias is reduced, not gone:** the universe is rebuilt each year from the previous year's volume and includes coins that were later delisted. Coins Binance has removed from its API entirely would still be missing.
- **One market history:** 2019–2026 includes two bull and two bear markets. That's still a small number of regimes.
- **Fills:** real slippage in fast markets can be worse than ${COSTS.slippage * 100}%, especially on stop-outs.
- **Past performance does not guarantee future results.**
`);
log(`\nSaved models/${NAME}.json and models/${NAME}-report.md`);
