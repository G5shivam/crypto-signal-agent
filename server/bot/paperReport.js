// ═══════════════════════════════════════════════════════════════
// Paper-trading scoreboard (forward test).
//
// Paper trading only counts if it covers days AFTER a model was frozen:
// nothing in that period could have influenced the model. This report has
// two halves:
//
//   1. Replay. For each model in models/trend-v*.json, what a bot that was
//      online for every candle would have done since the start date, using
//      the same simulator, costs and portfolio rules as the backtest. It is
//      rebuilt from candles each time, so laptop sleep or a server restart
//      cannot leave holes in it, and several models can be compared for free.
//
//   2. Live bot. The trades the running paper bot actually made (from its
//      state file). If these drift from the replay of the active model, the
//      difference is execution: downtime, late entries, fills.
//
// A verdict needs enough trades. Below MIN_TRADES the report says "too early".
// ═══════════════════════════════════════════════════════════════

import { readFileSync, readdirSync, existsSync } from "fs";
import { resolve, join } from "path";
import { runTrendBacktest } from "../backtest/trendBacktest.js";
import { tradeStats } from "../backtest/backtest.js";
import { loadBotConfig } from "./tradingBot.js";

export const MIN_TRADES = 30;
// PRD thresholds a paper run must meet before real money is even discussed
export const TARGETS = { expectancyR: 0.15, profitFactor: 1.4, maxDrawdownPct: 15 };

const D1 = 86_400_000;
const readJson = file => JSON.parse(readFileSync(file, "utf8"));

/** Trained models on disk, oldest version first. */
export function listModels(dir = "models") {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => /^trend-v\d+\.json$/.test(f)).sort((a, b) => parseInt(a.slice(7)) - parseInt(b.slice(7))).map(f => join(dir, f));
}

/** Plain-language reading of a set of closed trades against the targets. */
export function judge(stats, maxDrawdownPct) {
  const n = stats.trades;
  if (n < MIN_TRADES) {
    return { ready: false, pass: null, text: `Too early: ${n} of ${MIN_TRADES} closed trades needed before the numbers mean anything.` };
  }
  const fails = [];
  if (!(stats.expectancyR > TARGETS.expectancyR)) fails.push(`expectancy ${stats.expectancyR.toFixed(2)}R (need > ${TARGETS.expectancyR}R)`);
  if (!(stats.profitFactor > TARGETS.profitFactor)) fails.push(`profit factor ${stats.profitFactor?.toFixed(2) ?? "—"} (need > ${TARGETS.profitFactor})`);
  if (!(maxDrawdownPct < TARGETS.maxDrawdownPct)) fails.push(`max drawdown ${maxDrawdownPct.toFixed(1)}% (need < ${TARGETS.maxDrawdownPct}%)`);
  return fails.length
    ? { ready: true, pass: false, text: `Fails: ${fails.join("; ")}.` }
    : { ready: true, pass: true, text: "Passes every target on paper. Next step would be a small live test, not full size." };
}

function maxDrawdown(curve) {
  let peak = -Infinity, dd = 0;
  for (const { equity } of curve) { peak = Math.max(peak, equity); dd = Math.max(dd, (peak - equity) / peak); }
  return dd * 100;
}

/**
 * @param {object} [opts]
 * @param {object} [opts.env]
 * @param {string[]} [opts.modelFiles]  defaults to every models/trend-v*.json
 * @param {string} [opts.activeFile]    the model the bot runs (TREND_MODEL_FILE or the newest)
 * @param {number} [opts.since]         start of the paper period; defaults to when the active model was trained
 * @param {number} [opts.end]
 * @param {Function} [opts.loadHistory] injectable for tests
 * @param {string} [opts.stateFile]     the paper bot's state file
 */
export async function paperReport({ env = process.env, modelFiles = listModels(), activeFile, since, end = Date.now(), loadHistory, stateFile, onProgress = () => {} } = {}) {
  if (!modelFiles.length) throw new Error("No trained models found in models/. Run `npm run train` first.");
  const files = modelFiles.map(f => resolve(f));
  const active = resolve(activeFile || env.TREND_MODEL_FILE || modelFiles.at(-1));
  const models = files.map(file => ({ file, model: readJson(file) }));
  const activeModel = models.find(m => m.file === active)?.model ?? models.at(-1).model;
  const start = since ?? Date.parse(activeModel.trainedAt);
  if (!Number.isFinite(start) || start >= end) throw new Error("The paper period has not started yet");

  // The replay must not inherit one-off overrides meant for the live bot's coin list
  const { BOT_SYMBOLS, ...simEnv } = env;
  const replays = [];
  for (const { file, model } of models) {
    onProgress(`Replaying ${model.name}...`);
    const r = await runTrendBacktest({ from: start, end, env: simEnv, model, ...(loadHistory ? { loadHistory } : {}) });
    // Trades the simulator force-closed at "now" are really still open
    const closed = r.trades.filter(t => t.exitReason !== "END_OF_PERIOD");
    const open = r.trades.filter(t => t.exitReason === "END_OF_PERIOD");
    const stats = tradeStats(closed);
    const dd = maxDrawdown(r.equityCurve);
    replays.push({
      model: model.name, active: file === active || model === activeModel,
      backtest: { testExpectancyR: model.metrics?.test?.expectancyR ?? null, testProfitFactor: model.metrics?.test?.profitFactor ?? null, pass: model.metrics?.pass ?? null },
      riskPerTradePct: r.settings.riskPerTradePct, coins: r.settings.symbols.length,
      closedTrades: stats.trades, winRatePct: stats.winRatePct, expectancyR: stats.expectancyR, profitFactor: stats.profitFactor,
      returnPct: r.summary.returnPct, maxDrawdownPct: dd,
      open: open.map(t => ({ symbol: t.symbol, openedAt: t.openedAt, entryPrice: t.entryPrice, lastPrice: t.exitPrice, unrealisedR: t.rMultiple })),
      trades: closed.map(t => ({ symbol: t.symbol, openedAt: t.openedAt, closedAt: t.closedAt, rMultiple: t.rMultiple, pnl: t.pnl, exitReason: t.exitReason })),
      verdict: judge(stats, dd),
    });
  }

  // What the running paper bot actually did
  const file = stateFile || loadBotConfig({ ...env, BOT_MODE: "paper" }).stateFile;
  let live = { found: false, stateFile: file };
  if (existsSync(file)) {
    const s = readJson(file);
    const trades = (s.trades || []).filter(t => Date.parse(t.openedAt) >= start);
    const stats = tradeStats(trades);
    live = {
      found: true, stateFile: file, running: !!s.running, lastScanAt: s.lastScanAt ? new Date(s.lastScanAt).toISOString() : null,
      closedTrades: stats.trades, winRatePct: stats.winRatePct, expectancyR: stats.expectancyR, profitFactor: stats.profitFactor,
      totalPnl: stats.totalPnl,
      open: Object.values(s.positions || {}).map(p => ({ symbol: p.symbol, openedAt: p.openedAt, entryPrice: p.entryPrice, stopLoss: p.stopLoss })),
      trades: trades.map(t => ({ symbol: t.symbol, openedAt: t.openedAt, closedAt: t.closedAt, rMultiple: t.rMultiple, pnl: t.pnl, exitReason: t.exitReason })),
    };
  }

  return {
    generatedAt: new Date(end).toISOString(),
    since: new Date(start).toISOString(),
    days: (end - start) / D1,
    activeModel: activeModel.name,
    minTrades: MIN_TRADES, targets: TARGETS,
    replays, live,
  };
}
