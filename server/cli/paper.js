#!/usr/bin/env node
// Paper-trading scoreboard.   Usage: npm run paper [-- --since 2026-12-13]
// Shows, for every trained model, what it would have done since the paper period began
// (replayed from candles), next to what the running paper bot actually did.

import { writeFileSync, mkdirSync } from "fs";
import { loadEnv } from "../env.js";
import { paperReport } from "../bot/paperReport.js";

loadEnv();
const i = process.argv.indexOf("--since");
const since = i > 0 ? Date.parse(process.argv[i + 1]) : undefined;
if (i > 0 && !Number.isFinite(since)) {
  console.error("--since needs a date like 2026-12-13");
  process.exit(1);
}

const f = (n, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toFixed(d));
const day = s => s.slice(0, 16).replace("T", " ");
const r = await paperReport({ since, onProgress: m => console.log(m) });

console.log(`
══════════════ PAPER TRADING since ${day(r.since)} UTC (${f(r.days, 1)} days) ══════════════
Active model: ${r.activeModel}. A verdict needs ${r.minTrades} closed trades. Targets: > ${r.targets.expectancyR}R per trade, profit factor > ${r.targets.profitFactor}, drawdown < ${r.targets.maxDrawdownPct}%.

REPLAY: what each model would have done with the bot online for every candle
  model      coins  closed  open   avg R     PF   return   max DD   backtest said (test)`);
for (const m of r.replays) {
  console.log(`  ${(m.model + (m.active ? " *" : "")).padEnd(11)}${String(m.coins).padStart(4)}  ${String(m.closedTrades).padStart(6)}  ${String(m.open.length).padStart(4)}  ${f(m.expectancyR).padStart(5)}R  ${f(m.profitFactor).padStart(5)}  ${f(m.returnPct).padStart(6)}%  ${f(m.maxDrawdownPct, 1).padStart(5)}%   ${f(m.backtest.testExpectancyR)}R, PF ${f(m.backtest.testProfitFactor)}`);
}
console.log("  (* = the model the bot is running)");
for (const m of r.replays) {
  if (!m.trades.length && !m.open.length) continue;
  console.log(`\n  ${m.model}:`);
  for (const t of m.trades) console.log(`    ${t.symbol.padEnd(10)} ${day(t.openedAt)} → ${day(t.closedAt)}  ${(t.rMultiple >= 0 ? "+" : "") + f(t.rMultiple)}R  ${t.exitReason}`);
  for (const t of m.open) console.log(`    ${t.symbol.padEnd(10)} ${day(t.openedAt)} → open               ${(t.unrealisedR >= 0 ? "+" : "") + f(t.unrealisedR)}R  (unrealised)`);
}

console.log("\nLIVE PAPER BOT: what the running bot actually did");
if (!r.live.found) {
  console.log(`  No paper bot state yet (${r.live.stateFile}). Start the server with BOT_MODE=paper and start the bot from the Bot page.`);
} else {
  console.log(`  ${r.live.running ? "Running" : "STOPPED"}, last scan ${r.live.lastScanAt ? day(r.live.lastScanAt) + " UTC" : "never"}. Closed ${r.live.closedTrades}, open ${r.live.open.length}, avg ${f(r.live.expectancyR)}R, PF ${f(r.live.profitFactor)}, P&L $${f(r.live.totalPnl)}`);
  for (const t of r.live.trades) console.log(`    ${t.symbol.padEnd(10)} ${day(t.openedAt)} → ${day(t.closedAt)}  ${(t.rMultiple >= 0 ? "+" : "") + f(t.rMultiple)}R  ${t.exitReason}`);
  for (const p of r.live.open) console.log(`    ${p.symbol.padEnd(10)} ${day(p.openedAt)} → open   entry $${p.entryPrice}  stop $${f(p.stopLoss, 6)}`);
  const act = r.replays.find(m => m.active);
  if (act && act.closedTrades + act.open.length !== r.live.closedTrades + r.live.open.length) {
    console.log(`  ⚠ The replay of ${act.model} has ${act.closedTrades + act.open.length} trades but the live bot has ${r.live.closedTrades + r.live.open.length}. The bot was probably offline for some candle closes.`);
  }
}

const act = r.replays.find(m => m.active);
console.log(`\nVERDICT (${act.model}): ${act.verdict.text}`);

mkdirSync("data/paper", { recursive: true });
writeFileSync("data/paper/latest.json", JSON.stringify(r, null, 2));
console.log("\nFull report: data/paper/latest.json");
