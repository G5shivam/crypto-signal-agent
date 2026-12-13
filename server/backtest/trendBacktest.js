// ═══════════════════════════════════════════════════════════════
// Backtest for a trained model: the trend strategy (trend v3 by default, what the
// bot runs) or one of the candidate strategies (short, range), chosen by the
// model file's "strategy" field.
//
// It reuses the research simulator (server/research/simulate.js) and the
// trained model (models/trend-v3.json, or TREND_MODEL_FILE), so the result matches what
// `npm run train` measured: same entry and exit rules, same model filter,
// same costs and portfolio limits. Portfolio limits come from the bot
// settings in .env; risk per trade defaults to the model's tested risk.
//
// It also reports whether the tested window is truly out-of-sample, i.e.
// whether it starts after the model's TEST split began. Any window that
// overlaps the train/validation years flatters the result.
// ═══════════════════════════════════════════════════════════════

import { loadHistory as defaultLoadHistory } from "./history.js";
import { computeFeatures } from "../strategy/features.js";
import { DEFAULT_PARAMS } from "../strategy/trendStrategy.js";
import { loadTrendModel, universeFor } from "../strategy/model.js";
import { loadBotConfig } from "../bot/tradingBot.js";
import { simulatePortfolio, COSTS } from "../research/simulate.js";
import { tradeStats, splitHalves } from "./backtest.js";
import { SHORT_STRATEGY } from "../strategy/shortStrategy.js";
import { RANGE_STRATEGY } from "../strategy/rangeStrategy.js";
import { loadFundingIndex } from "../research/funding.js";

// Strategies other than the default trend strategy, by the model file's "strategy" field
const STRATEGIES = { short: SHORT_STRATEGY, range: RANGE_STRATEGY };

const H4 = 4 * 3_600_000;
const D1 = 86_400_000;
// Enough history before the window for the daily EMA200 and 4H indicators to settle
const WARMUP_4H = 1_000 * H4;
const WARMUP_1D = 600 * D1;

/**
 * @param {object} opts
 * @param {string[]} [opts.symbols]  defaults to the model's universe (per year, if the model has one)
 * @param {number} [opts.days]       window length, ending at opts.end
 * @param {number} [opts.from]       window start (ms); overrides days. Used by the paper-trading report.
 * @param {object} [opts.env]        bot settings (risk, max positions, balance...)
 * @param {object} [opts.model]      defaults to models/trend-v3.json (or TREND_MODEL_FILE)
 * @param {number} [opts.end]        defaults to now
 * @param {Function} [opts.loadHistory] (symbol, interval, from, to) → candles; injectable for tests
 * @param {Function} [opts.loadFunding] (symbol, {end}) → {rows}; funding history for short models, injectable for tests
 * @param {(msg: string) => void} [opts.onProgress]
 */
export async function runTrendBacktest({
  symbols, days, from: fromOpt, env = process.env, model = loadTrendModel(), end = Date.now(),
  loadHistory = defaultLoadHistory, loadFunding, onProgress = () => {},
}) {
  if (!model) throw new Error("No trained trend model found (models/trend-v3.json). Run `npm run train` first.");
  const from = fromOpt ?? end - days * D1;
  if (!(from < end)) throw new Error("The backtest window is empty");

  // Coins that may be bought: one list per calendar year for point-in-time models, else one fixed list
  const listByYear = new Map();
  for (let y = new Date(from).getUTCFullYear(); y <= new Date(end).getUTCFullYear(); y++) listByYear.set(y, new Set(universeFor(model, Date.UTC(y, 0, 2))));
  const universe = [...new Set([...listByYear.values()].flatMap(set => [...set]))];
  const wanted = symbols?.length ? symbols : universe;
  const skipped = wanted.filter(s => !universe.includes(s));
  let traded = wanted.filter(s => universe.includes(s));
  if (!traded.length) throw new Error(`${model.name} only trades ${universe.join(", ")}`);
  const eligible = (symbol, t) => listByYear.get(new Date(t).getUTCFullYear())?.has(symbol) ?? false;

  const config = loadBotConfig({ ...env, BOT_STRATEGY: "trend", BOT_MODE: "paper" });
  const strategy = STRATEGIES[model.strategy] ?? null;
  const params = { ...(strategy?.defaults ?? DEFAULT_PARAMS), ...(model.params || {}) };
  const isSet = key => env[key] !== undefined && env[key] !== "";

  const data = {};
  const noHistory = [];
  let btc = null;
  for (const symbol of new Set([...traded, "BTCUSDT"])) {
    onProgress(`Downloading ${symbol} history...`);
    const d = computeFeatures(await loadHistory(symbol, "1d", from - WARMUP_1D, end));
    if (symbol === "BTCUSDT") btc = d; // BTC's daily trend is the market filter for every coin
    if (traded.includes(symbol)) {
      const h4 = await loadHistory(symbol, "4h", from - WARMUP_4H, end);
      if (h4.length < 300) { noHistory.push(symbol); continue; } // e.g. delisted before the window
      data[symbol] = { f: computeFeatures(h4), d };
    }
  }
  traded = traded.filter(s => data[s]);
  if (!traded.length) throw new Error("No coin in the universe has enough history for this window");

  // Shorts need a perpetual contract to exist, and pay or receive its funding
  let entryAllowed = eligible, funding = null;
  if (model.strategy === "short") {
    const idx = await loadFundingIndex(traded, { end, onProgress, ...(loadFunding ? { load: loadFunding } : {}) });
    entryAllowed = (symbol, t) => eligible(symbol, t) && idx.hasPerp(symbol, t);
    funding = idx.sum;
  }

  const opts = {
    from, to: end, eligible: entryAllowed,
    ...(strategy ? { strategy } : {}),
    ...(funding ? { funding } : {}),
    // Same defaults as the bot: the model's tested settings unless the env overrides them
    riskPct: isSet("BOT_RISK_PER_TRADE") ? config.riskPerTradePct : model.riskPct ?? config.riskPerTradePct,
    maxOpen: isSet("BOT_MAX_OPEN_POSITIONS") ? config.maxOpenPositions : model.maxOpen ?? config.maxOpenPositions,
    maxPositionPct: config.maxPositionPct,
    maxDailyLossPct: config.maxDailyLossPct,
    startingBalance: config.paperBalance,
    minOrder: config.minOrderUsd,
    ...(model.useModelFilter ? { model, threshold: model.threshold } : {}),
  };
  const sim = simulatePortfolio(data, btc, params, opts);
  const trades = sim.trades.map(t => ({ ...t, openedAt: iso(t.openedAt), closedAt: iso(t.closedAt) }));

  const buyHold = Object.fromEntries(traded.map(s => {
    const k = data[s].f.candles.filter(c => c.closeTime >= from);
    return [s, k.length ? (k.at(-1).close / k[0].open - 1) * 100 : null];
  }));
  const testStart = Date.parse(model.splits?.test?.[0] ?? "");

  return {
    settings: {
      strategy: model.strategy || "trend", model: model.name, trainedAt: model.trainedAt,
      symbols: traded, skippedSymbols: [...skipped, ...noHistory], timeframe: "4H", days: Math.round((end - from) / D1),
      universeByYear: model.universeByYear ? Object.fromEntries([...listByYear].map(([y, set]) => [y, [...set]])) : null,
      from: iso(from), to: iso(end),
      params,
      modelFilter: model.useModelFilter ? model.threshold : null,
      feePct: COSTS.fee * 100, slippagePct: COSTS.slippage * 100,
      riskPerTradePct: opts.riskPct, modelRiskPct: model.riskPct ?? null, maxOpenPositions: opts.maxOpen,
      maxPositionPct: opts.maxPositionPct, maxDailyLossPct: opts.maxDailyLossPct,
      startingBalance: opts.startingBalance,
      // true only if every day tested is after the model's training and tuning data
      outOfSample: Number.isFinite(testStart) && from >= testStart,
      modelTestStart: model.splits?.test?.[0] ?? null,
    },
    summary: { ...sim.stats, finalBalance: sim.curve.at(-1)?.equity ?? opts.startingBalance },
    halves: splitHalves(trades, from, end),
    bySymbol: Object.fromEntries(traded.map(s => [s, { ...tradeStats(trades.filter(t => t.symbol === s)), buyHoldPct: buyHold[s] }])),
    byExitReason: trades.reduce((m, t) => ((m[t.exitReason] = (m[t.exitReason] || 0) + 1), m), {}),
    trades,
    equityCurve: sim.curve,
  };
}

const iso = t => new Date(t).toISOString();
