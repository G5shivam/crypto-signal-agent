#!/usr/bin/env node
// Usage: npm run backtest -- [--symbols BTCUSDT,ETHUSDT] [--timeframe 1H] [--days 365]
// Uses the bot settings from .env (risk, confidence, R:R ...) unless overridden here.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { resolve } from "path";
import { runBacktest, verdict } from "./backtest.js";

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
const symbols = (args.symbols || process.env.BOT_SYMBOLS || "BTCUSDT,ETHUSDT").split(",").map(s => s.trim().toUpperCase());
const timeframe = args.timeframe || process.env.BOT_TIMEFRAME || "1H";
const days = Number(args.days || 365);
const env = { ...process.env };
// Any --BOT_SETTING=value on the command line overrides .env, e.g. --BOT_MIN_CONFIDENCE 60
for (const [k, v] of Object.entries(args)) if (k.startsWith("BOT_")) env[k] = v;

const f = (n, d = 2) => (n === null || n === undefined ? "—" : Number.isFinite(n) ? n.toFixed(d) : "∞");
const started = Date.now();

const result = await runBacktest({ symbols, timeframe, days, env, onProgress: m => console.log(m) });
const s = result.summary;
const v = verdict(result);

console.log(`
══════════════ BACKTEST: ${symbols.join(", ")} @ ${timeframe}, last ${days} days ══════════════
Settings: ${result.settings.strategyMode}, min confidence ${result.settings.minConfidence}%, min R:R ${result.settings.minRiskReward},
          risk ${result.settings.riskPerTradePct}%/trade, fees ${result.settings.feePct}% + slippage ${result.settings.slippagePct}% per fill

Return          ${f(s.returnPct)}%   ($${f(result.settings.startingBalance, 0)} → $${f(s.finalBalance)})
Trades          ${s.trades}
Win rate        ${f(s.winRatePct, 1)}%
Expectancy      ${f(s.expectancyR)}R per trade   (avg win ${f(s.avgWinR)}R, avg loss ${f(s.avgLossR)}R)
Profit factor   ${f(s.profitFactor)}
Max drawdown    ${f(s.maxDrawdownPct)}%
Sharpe          ${f(s.sharpe)}

First half      ${result.halves.firstHalf.trades} trades, ${f(result.halves.firstHalf.expectancyR)}R/trade
Second half     ${result.halves.secondHalf.trades} trades, ${f(result.halves.secondHalf.expectancyR)}R/trade

Per coin:`);
for (const [sym, st] of Object.entries(result.bySymbol)) {
  console.log(`  ${sym.padEnd(10)} ${String(st.trades).padStart(4)} trades   ${f(st.expectancyR).padStart(6)}R/trade   P&L $${f(st.totalPnl).padStart(9)}   buy & hold ${f(st.buyHoldPct)}%`);
}
console.log(`\nExits: ${Object.entries(result.byExitReason).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`);
console.log(`\nVERDICT: ${v.pass ? "✅ PASSES the PRD thresholds — next step is paper trading" : "❌ Not ready for real money"}`);
for (const r of v.reasons) console.log(`  • ${r}`);

mkdirSync("data/backtests", { recursive: true });
const out = resolve(`data/backtests/${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(out, JSON.stringify({ ...result, verdict: v }, null, 2));
console.log(`\nFull results: ${out}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
