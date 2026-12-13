#!/usr/bin/env node
// Usage: npm run backtest -- [--strategy trend|legacy] [--model models/short-v1.json] [--symbols BTCUSDT,ETHUSDT] [--timeframe 1H] [--days 365]
// --model tests any trained model file (trend, short or range) with its own rules.
// --strategy defaults to BOT_STRATEGY (default trend), so it tests what the bot actually trades.
//   trend : trend strategy + trained model (v3) on 4H. Symbols default to the model's universe; --timeframe is ignored.
//           Compare an older model with TREND_MODEL_FILE=models/trend-v2.json npm run backtest
//   legacy: the old indicator-score engine on --timeframe.
// Uses the bot settings from .env (risk, positions, balance...) unless overridden here.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { resolve } from "path";
import { runBacktest, verdict } from "./backtest.js";
import { runTrendBacktest } from "./trendBacktest.js";
import { loadTrendModel } from "../strategy/model.js";

// Load .env the same way the server does
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const args = Object.fromEntries(
  process.argv.slice(2).join(" ").split("--").filter(Boolean).map(a => {
    const [k, ...v] = a.trim().split(/\s+|=/);
    return [k, v.join(" ")];
  }),
);
const strategy = (args.strategy || (args.model ? "trend" : process.env.BOT_STRATEGY) || "trend").toLowerCase();
if (!["trend", "legacy"].includes(strategy)) {
  console.error(`--strategy must be trend or legacy (got "${strategy}")`);
  process.exit(1);
}
const symbolList = args.symbols || process.env.BOT_SYMBOLS || (strategy === "trend" ? "" : "BTCUSDT,ETHUSDT");
const symbols = symbolList.split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
const timeframe = strategy === "trend" ? "4H" : args.timeframe || process.env.BOT_TIMEFRAME || "1H";
const days = Number(args.days || 365);
if (!(days > 0)) {
  console.error("--days must be a positive number");
  process.exit(1);
}
const env = { ...process.env };
// Any --BOT_SETTING=value on the command line overrides .env, e.g. --BOT_MIN_CONFIDENCE 60
for (const [k, v] of Object.entries(args)) if (k.startsWith("BOT_")) env[k] = v;

const f = (n, d = 2) => (n === null || n === undefined ? "—" : Number.isFinite(n) ? n.toFixed(d) : "∞");
const started = Date.now();
const onProgress = m => console.log(m);

const result = strategy === "trend"
  ? await runTrendBacktest({ symbols, days, env, onProgress, ...(args.model ? { model: loadTrendModel(args.model) } : {}) })
  : await runBacktest({ symbols, timeframe, days, env, onProgress });
const s = result.summary;
const v = verdict(result);
const cfg = result.settings;

// One-line summary of a model's rules, by strategy kind
function describe({ strategy: kind, params: q }) {
  if (kind === "short") return `SHORT on a ${q.breakoutLookback}-candle breakdown (1× futures, real funding), stop ${q.stopAtr} ATR, trailing ${q.trailAtr} ATR`;
  if (kind === "range") return `buy dips below the ${q.bandSd}-sd band with RSI ≤ ${q.rsiMax}${q.adxMax < 100 ? ` and ADX ≤ ${q.adxMax}` : ""}, exit at the 20-candle average, stop ${q.stopAtr} ATR, daily filter ${q.regime === "up" ? "on" : "off"}`;
  return `${q.breakoutLookback}-candle breakout, stop ${q.stopAtr} ATR, trailing ${q.trailAtr} ATR`;
}

const settingsText = strategy === "trend"
  ? `Strategy: ${cfg.model} (trained ${cfg.trainedAt?.slice(0, 10)}): ${describe(cfg)},
          model filter ${cfg.modelFilter === null ? "off" : `prob ≥ ${cfg.modelFilter}`}, max ${cfg.maxOpenPositions} positions,
          risk ${cfg.riskPerTradePct}%/trade${cfg.modelRiskPct != null && cfg.modelRiskPct !== cfg.riskPerTradePct ? ` (⚠ the model was tested at ${cfg.modelRiskPct}%, set by BOT_RISK_PER_TRADE)` : ""}, fees ${cfg.feePct}% + slippage ${cfg.slippagePct}% per fill
Data:     ${cfg.outOfSample
      ? `✓ out-of-sample (every day tested is after ${cfg.modelTestStart}, when the model's test period began)`
      : `⚠ IN-SAMPLE: starts before ${cfg.modelTestStart}, so it overlaps the data the model was trained and tuned on. Results are flattered.`}` +
    (cfg.universeByYear ? `\nUniverse: top coins by the previous year's volume, rebuilt each year (${Object.entries(cfg.universeByYear).map(([y, l]) => `${y}: ${l.length}`).join(", ")})` : "") +
    (cfg.skippedSymbols.length ? `\nSkipped:  ${cfg.skippedSymbols.join(", ")} (not in the model's universe, or no history)` : "")
  : `Strategy: legacy indicator score, ${cfg.strategyMode}, min confidence ${cfg.minConfidence}%, min R:R ${cfg.minRiskReward},
          risk ${cfg.riskPerTradePct}%/trade, fees ${cfg.feePct}% + slippage ${cfg.slippagePct}% per fill`;

console.log(`
══════════════ BACKTEST: ${cfg.symbols.length > 12 ? `${cfg.symbols.length} coins` : cfg.symbols.join(", ")} @ ${timeframe}, last ${days} days ══════════════
${settingsText}

Return          ${f(s.returnPct)}%   ($${f(cfg.startingBalance, 0)} → $${f(s.finalBalance)})
Trades          ${s.trades}
Win rate        ${f(s.winRatePct, 1)}%
Expectancy      ${f(s.expectancyR)}R per trade   (avg win ${f(s.avgWinR)}R, avg loss ${f(s.avgLossR)}R)
Profit factor   ${f(s.profitFactor)}
Max drawdown    ${f(s.maxDrawdownPct)}%
Sharpe          ${f(s.sharpe)}${s.exposurePct !== undefined ? `\nTime in market  ${f(s.exposurePct, 1)}%` : ""}

First half      ${result.halves.firstHalf.trades} trades, ${f(result.halves.firstHalf.expectancyR)}R/trade
Second half     ${result.halves.secondHalf.trades} trades, ${f(result.halves.secondHalf.expectancyR)}R/trade

Per coin:`);
const coinRows = Object.entries(result.bySymbol);
const quiet = coinRows.length > 12 ? coinRows.filter(([, st]) => !st.trades).length : 0;
for (const [sym, st] of coinRows) {
  if (quiet && !st.trades) continue;
  console.log(`  ${sym.padEnd(10)} ${String(st.trades).padStart(4)} trades   ${f(st.expectancyR).padStart(6)}R/trade   P&L $${f(st.totalPnl).padStart(9)}   buy & hold ${f(st.buyHoldPct)}%`);
}
if (quiet) console.log(`  ${quiet} other coins: no trades`);
console.log(`\nExits: ${Object.entries(result.byExitReason).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`);
console.log(`\nVERDICT: ${v.pass ? "✅ PASSES the PRD thresholds — next step is paper trading" : "❌ Not ready for real money"}`);
for (const r of v.reasons) console.log(`  • ${r}`);

mkdirSync("data/backtests", { recursive: true });
const out = resolve(`data/backtests/${new Date().toISOString().replace(/[:.]/g, "-")}-${cfg.model || strategy}.json`);
writeFileSync(out, JSON.stringify({ ...result, verdict: v }, null, 2));
console.log(`\nFull results: ${out}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
