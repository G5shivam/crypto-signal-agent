#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// Trains and evaluates the candidate strategies that complement trend v3:
//   short-v1  shorts breakdowns in a falling market (1× futures, real funding)
//   range-v1  buys stretched dips in a sideways market (spot)
// Usage: npm run train:candidates [-- short|range]     (default: both)
//
// Same discipline as research/train.js, decided before looking at any results:
//   TRAIN       2019-01-01 → 2023-07-01   choose the variant, risk per trade and max positions
//   VALIDATION  2023-07-01 → 2025-01-01   reported as a check; nothing is chosen on it
//   TEST        2025-01-01 → today        evaluated ONCE, at the end, reported as-is
// Variant: highest train SQN among variants with ≥ 100 train trades.
// Portfolio: highest train CAGR among risk/position settings with train drawdown < 15%.
// Universe: the same yearly top-20-by-last-year's-volume list as trend v3;
//           a coin can only be shorted once its perpetual contract existed.
// Writes models/<name>.json and models/<name>-report.md.
// ═══════════════════════════════════════════════════════════════

import { writeFileSync, mkdirSync } from "fs";
import { loadHistory } from "../backtest/history.js";
import { computeFeatures } from "../strategy/features.js";
import { SHORT_STRATEGY } from "../strategy/shortStrategy.js";
import { RANGE_STRATEGY } from "../strategy/rangeStrategy.js";
import { simulatePortfolio, COSTS } from "./simulate.js";
import { buildUniverse } from "./universe.js";
import { loadFundingIndex } from "./funding.js";

const D = s => Date.parse(s + "T00:00:00Z");
const DATA_START = D("2018-01-01");
const SPLITS = {
  train: [D("2019-01-01"), D("2023-07-01")],
  validation: [D("2023-07-01"), D("2025-01-01")],
  test: [D("2025-01-01"), Date.now()],
};
const TOP_N = 20;
const PORTFOLIO = { riskPct: 1, maxOpen: 4, maxPositionPct: 25, maxDailyLossPct: 3, startingBalance: 10_000 };
const RISK_LEVELS = [1, 0.75, 0.5];
const MAX_OPEN_LEVELS = [4, 6, 8];
const MAX_DD = 15;
const MIN_TRAIN_TRADES = 100;

const grid = axes => Object.entries(axes).reduce((rows, [key, values]) => rows.flatMap(r => values.map(v => ({ ...r, [key]: v }))), [{}]);

const CANDIDATES = {
  short: {
    name: "short-v1",
    title: "Short strategy v1",
    strategy: SHORT_STRATEGY,
    grid: grid({ breakoutLookback: [20, 55], stopAtr: [2, 3], trailAtr: [3, 4.5, 6.5] }),
    columns: [["Breakdown", q => `${q.breakoutLookback} candles`], ["Initial stop", q => `${q.stopAtr} ATR`], ["Trailing stop", q => `${q.trailAtr} ATR`]],
    rules: [
      "**Regime:** only short when the coin's daily close is below its daily EMA200 with EMA50 < EMA200, and Bitcoin is below its daily EMA200.",
      "**Entry:** 4H close below the lowest low of the last N candles, ADX ≥ 20, −DI > +DI, volume at least average. Filled at the next candle's open.",
      "**Exit:** stop above the entry, then a trailing stop above the lowest low since entry. Also exits if the coin's daily close moves back above its EMA200.",
      "**Instrument:** perpetual futures at 1×, so a position never exceeds the cash behind it. A coin can only be shorted once its contract existed.",
      "**Funding:** the real historical funding rate is paid or received every 8 hours while a short is open.",
    ],
    limitations: [
      "**Prices are spot candles**, used as a stand-in for the futures price. The two track closely, but futures wicks can differ and hit a stop that spot did not.",
      "**Short squeezes:** price can jump far past a stop. The simulation fills gaps at the next open; inside a candle it assumes the stop price plus normal slippage, which can be optimistic in a squeeze.",
      "**Exchange risk:** futures add liquidation and counterparty risk that spot does not have. At 1× liquidation needs price to roughly double before the stop acts.",
    ],
  },
  range: {
    name: "range-v1",
    title: "Range strategy v1",
    strategy: RANGE_STRATEGY,
    grid: grid({ bandSd: [2, 2.5], rsiMax: [30, 35], adxMax: [20, 25, 100], stopAtr: [1.5, 2.5], regime: ["up", "any"] }),
    columns: [["Band", q => `${q.bandSd} sd`], ["RSI ≤", q => q.rsiMax], ["ADX ≤", q => (q.adxMax >= 100 ? "off" : q.adxMax)], ["Stop", q => `${q.stopAtr} ATR`], ["Daily filter", q => (q.regime === "up" ? "above EMA200" : "none")]],
    rules: [
      "**Regime:** only when the 4H market is not trending (ADX at or below the limit). The daily filter, when on, also requires the coin's daily close above its daily EMA200.",
      "**Entry:** 4H close below the lower Bollinger band (20 candles) with a low RSI. Filled at the next candle's open.",
      "**Exit:** take profit when price returns to the 20-candle average; stop below the entry; give up after 30 candles (5 days).",
      "**Instrument:** spot, long only.",
    ],
    limitations: [
      "**Target fills:** the take-profit is assumed to fill at the 20-candle average with normal slippage whenever the candle's high reaches it.",
      "**Small wins, larger losses:** this kind of strategy wins often but each stop costs several wins, so results depend heavily on the win rate holding up.",
    ],
  },
};

const f2 = n => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(2));
const f1 = n => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(1));
const day = t => new Date(t).toISOString().slice(0, 10);
const log = (...a) => console.log(...a);

const wanted = process.argv.slice(2).filter(a => !a.startsWith("-"));
const unknown = wanted.filter(w => !CANDIDATES[w]);
if (unknown.length) {
  console.error(`Unknown candidate: ${unknown.join(", ")}. Choose from: ${Object.keys(CANDIDATES).join(", ")}`);
  process.exit(1);
}
const todo = wanted.length ? wanted : Object.keys(CANDIDATES);

// ─── Universe + data (shared by every candidate) ───
const universeByYear = await buildUniverse({ topN: TOP_N, fromYear: 2019, onProgress: log });
const setByYear = Object.fromEntries(Object.entries(universeByYear).map(([y, list]) => [y, new Set(list)]));
const inUniverse = (symbol, t) => setByYear[new Date(t).getUTCFullYear()]?.has(symbol) ?? false;

log("Loading history (cached after the first run)...");
const data = {};
for (const s of new Set(["BTCUSDT", ...Object.values(universeByYear).flat()])) {
  const h4 = await loadHistory(s, "4h", DATA_START, Date.now());
  const d1 = await loadHistory(s, "1d", DATA_START, Date.now());
  if (h4.length < 300 || d1.length < 50) continue; // delisted before 2019
  data[s] = { f: computeFeatures(h4), d: computeFeatures(d1) };
}
const SYMBOLS = Object.keys(data);
const btc = data.BTCUSDT.d;
log(`  ${SYMBOLS.length} coins loaded`);
const bh = s => {
  const k = data[s].f.candles.filter(c => c.closeTime >= SPLITS.test[0]);
  return (k.at(-1).close / k[0].open - 1) * 100;
};

mkdirSync("models", { recursive: true });
for (const key of todo) {
  const c = CANDIDATES[key];
  log(`\n════════ ${c.title} (${c.name}) ════════`);

  let eligible = inUniverse, funding = null;
  if (key === "short") {
    log("Loading funding rates (first run takes about 5 minutes: Binance limits this data)...");
    const idx = await loadFundingIndex(SYMBOLS, { onProgress: m => process.stdout.write(`\r  ${m.padEnd(50)}`) });
    process.stdout.write("\n");
    eligible = (s, t) => inUniverse(s, t) && idx.hasPerp(s, t);
    funding = idx.sum;
  }
  let portfolio = { ...PORTFOLIO };
  const sim = (params, [from, to], extra = {}) =>
    simulatePortfolio(data, btc, params, { ...portfolio, strategy: c.strategy, eligible, ...(funding ? { funding } : {}), from, to, ...extra });
  const variant = q => c.columns.map(([name, get]) => `${name.toLowerCase()} ${get(q)}`).join(", ");

  // ─── Stage 1: variant and portfolio settings, on TRAIN only ───
  log(`Stage 1: ${c.grid.length} variants on TRAIN (2019-01 → 2023-07)`);
  const gridRows = c.grid.map(q => ({ params: { ...c.strategy.defaults, ...q }, s: sim(q, SPLITS.train).stats }));
  for (const { params: q, s } of gridRows) log(`  ${variant(q).padEnd(78)} → ${String(s.trades).padStart(4)} trades ${f2(s.expectancyR).padStart(6)}R  PF ${f2(s.profitFactor)}  SQN ${f2(s.sqn)}  DD ${f1(s.maxDrawdownPct)}%`);
  const enough = gridRows.filter(r => r.s.trades >= MIN_TRAIN_TRADES);
  const best = [...(enough.length ? enough : gridRows)].sort((a, b) => (b.s.sqn ?? -Infinity) - (a.s.sqn ?? -Infinity))[0];
  const params = best.params;
  log(`  → chosen (highest train SQN with ≥ ${MIN_TRAIN_TRADES} trades): ${variant(params)}`);

  const riskRows = [];
  for (const maxOpen of MAX_OPEN_LEVELS)
    for (const riskPct of RISK_LEVELS) riskRows.push({ riskPct, maxOpen, s: sim(params, SPLITS.train, { riskPct, maxOpen }).stats });
  const withinDd = riskRows.filter(r => r.s.maxDrawdownPct < MAX_DD);
  const chosen = withinDd.length ? [...withinDd].sort((a, b) => b.s.cagrPct - a.s.cagrPct)[0] : [...riskRows].sort((a, b) => a.s.maxDrawdownPct - b.s.maxDrawdownPct)[0];
  const { riskPct, maxOpen } = chosen;
  portfolio = { ...PORTFOLIO, riskPct, maxOpen };
  log(`  → ${riskPct}% risk per trade, max ${maxOpen} positions (${withinDd.length ? `highest train CAGR with drawdown < ${MAX_DD}%` : `nothing stayed under ${MAX_DD}% on train; lowest drawdown`})`);

  // ─── Stage 2: VALIDATION, a check only ───
  const train = sim(params, SPLITS.train).stats;
  const val = sim(params, SPLITS.validation).stats;
  log(`Stage 2: VALIDATION (2023-07 → 2025-01): ${val.trades} trades, ${f2(val.expectancyR)}R/trade, PF ${f2(val.profitFactor)}, return ${f1(val.returnPct)}%, max DD ${f1(val.maxDrawdownPct)}%`);

  // ─── Stage 3: the one-time TEST ───
  const test = sim(params, SPLITS.test);
  const st = test.stats;
  const btcBH = bh("BTCUSDT");
  const fundingTotal = test.trades.reduce((a, t) => a + (t.funding || 0), 0);
  log(`Stage 3: TEST (2025-01 → today), run once: ${st.trades} trades, win ${f1(st.winRatePct)}%, ${f2(st.expectancyR)}R/trade, PF ${f2(st.profitFactor)}, return ${f1(st.returnPct)}%, max DD ${f1(st.maxDrawdownPct)}%, Sharpe ${f2(st.sharpe)}, in market ${f1(st.exposurePct)}% of the time`);
  if (funding) log(`  funding over the test: ${fundingTotal >= 0 ? "received" : "paid"} $${f2(Math.abs(fundingTotal))} in total`);
  log(`  BTC buy & hold over the same period: ${f1(btcBH)}%`);

  const checks = [
    ["≥ 100 trades over train+validation+test", train.trades + val.trades + st.trades >= 100],
    ["Out-of-sample expectancy > 0.15R (validation)", val.expectancyR > 0.15],
    ["Out-of-sample expectancy > 0.15R (test)", st.expectancyR > 0.15],
    ["Profit factor > 1.4 (test)", st.profitFactor > 1.4],
    [`Max drawdown < ${MAX_DD}% (test)`, st.maxDrawdownPct < MAX_DD],
    ["Sharpe > 1 (test)", st.sharpe > 1],
  ];
  const pass = checks.every(x => x[1]);
  log(`VERDICT: ${pass ? "✅ passes — next step is paper trading" : "❌ does not pass every PRD threshold"}`);
  for (const [name, ok] of checks) log(`  ${ok ? "✓" : "✗"} ${name}`);

  // ─── Save model + report ───
  writeFileSync(`models/${c.name}.json`, JSON.stringify({
    name: c.name,
    strategy: key,
    trainedAt: new Date().toISOString(),
    timeframe: "4H",
    universeByYear,
    universe: universeByYear[Math.max(...Object.keys(universeByYear).map(Number))],
    splits: Object.fromEntries(Object.entries(SPLITS).map(([k, [a, b]]) => [k, [day(a), day(b)]])),
    params, riskPct, maxOpen,
    threshold: 0, useModelFilter: false,
    metrics: { train, validation: val, test: st, btcBuyHoldPct: btcBH, pass },
  }, null, 2));

  const exitCounts = test.trades.reduce((m, t) => ((m[t.exitReason] = (m[t.exitReason] || 0) + 1), m), {});
  const bySymbol = SYMBOLS.map(s => {
    const tr = test.trades.filter(t => t.symbol === s);
    return [s, tr.length, tr.length ? tr.reduce((a, t) => a + t.rMultiple, 0) / tr.length : null, tr.reduce((a, t) => a + t.pnl, 0)];
  }).filter(r => r[1] > 0).sort((a, b) => b[3] - a[3]);
  const header = "| Period | Trades | Win rate | Expectancy | Profit factor | Return | Max drawdown | Sharpe | Time in market |\n|---|---|---|---|---|---|---|---|---|";
  const row = (name, s) => `| ${name} | ${s.trades} | ${f1(s.winRatePct)}% | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f1(s.returnPct)}% | ${f1(s.maxDrawdownPct)}% | ${f2(s.sharpe)} | ${f1(s.exposurePct)}% |`;

  writeFileSync(`models/${c.name}-report.md`, `# ${c.title} — training report

Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC by \`npm run train:candidates\`.

**Verdict: ${pass ? "passes every PRD threshold. Next step: paper trading before any real money." : "does not pass every PRD threshold. Do not trade real money with it."}**

${checks.map(([n, ok]) => `- ${ok ? "✓" : "✗"} ${n}`).join("\n")}

## Results

The test period was never used for any decision. Train chose the settings; validation is a check only.

${header}
${row(`Train ${day(SPLITS.train[0])} → ${day(SPLITS.train[1])}`, train)}
${row(`Validation → ${day(SPLITS.validation[1])}`, val)}
${row(`**Test → ${day(SPLITS.test[1])}**`, st)}

BTC buy and hold over the test period: ${f1(btcBH)}%.${funding ? ` Funding over the test: ${fundingTotal >= 0 ? "received" : "paid"} $${f2(Math.abs(fundingTotal))} in total on a $${PORTFOLIO.startingBalance} account.` : ""}

### Test period by coin

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
${bySymbol.map(([s, n, r, pnl]) => `| ${s} | ${n} | ${f2(r)} | $${f2(pnl)} |`).join("\n") || "| — | 0 | — | — |"}

Exits: ${Object.entries(exitCounts).map(([k, n]) => `${k.replace(/_/g, " ").toLowerCase()} ${n}`).join(", ") || "none"}.

## The rules

${c.rules.map(r => `- ${r}`).join("\n")}

## How it was built

- **Universe (no hindsight):** each calendar year, the top ${TOP_N} coins by the previous year's Binance USDT volume, delisted coins included (the same list trend v3 uses).
- **Costs:** ${COSTS.fee * 100}% fee per side, ${COSTS.slippage * 100}% slippage per fill, entries at the next candle's open, the worst order of events assumed inside each candle.
- **Portfolio rules:** ${riskPct}% of equity risked per trade and at most ${maxOpen} positions (both chosen on train), ${PORTFOLIO.maxPositionPct}% max per position, new trades stop for the day after a ${PORTFOLIO.maxDailyLossPct}% loss.

### Variants (train period only, 1% risk, max 4 positions)

| ${c.columns.map(x => x[0]).join(" | ")} | Trades | Expectancy | Profit factor | SQN | Max drawdown |
|${"---|".repeat(c.columns.length + 5)}
${gridRows.map(({ params: q, s }) => `| ${c.columns.map(x => x[1](q)).join(" | ")} | ${s.trades} | ${f2(s.expectancyR)}R | ${f2(s.profitFactor)} | ${f2(s.sqn)} | ${f1(s.maxDrawdownPct)}% |`).join("\n")}

Chosen: highest train SQN with at least ${MIN_TRAIN_TRADES} trades → **${variant(params)}**.

### Portfolio settings (train period, chosen variant)

| Risk per trade | Max positions | Train CAGR | Train max drawdown |
|---|---|---|---|
${riskRows.map(r => `| ${r.riskPct}% | ${r.maxOpen} | ${f1(r.s.cagrPct)}% | ${f1(r.s.maxDrawdownPct)}% |`).join("\n")}

Chosen: **${riskPct}% risk, max ${maxOpen} positions**${withinDd.length ? `, the highest train CAGR with drawdown under ${MAX_DD}%` : `. Nothing stayed under ${MAX_DD}% on train, so this is the setting with the lowest drawdown`}.

## Limitations

${c.limitations.map(l => `- ${l}`).join("\n")}
- **The test period has been seen before.** Earlier versions of the trend strategy were tested on 2025–26, so it was already known to be a falling market when this strategy was designed. Settings were still chosen on train data only.
- **Past performance does not guarantee future results.**
`);
  log(`Saved models/${c.name}.json and models/${c.name}-report.md`);
}
