// ═══════════════════════════════════════════════════════════════
// Backtester — replays the bot's real rules over historical candles.
//
// Uses the same signal engine (rule-based), the same entry checks
// (TradingBot.checkEntry), the same position sizing (openPosition) and
// the same trade accounting (closePosition) as the live bot.
//
// Realism rules:
//   • No look-ahead: a signal uses only candles closed at that moment;
//     4H/1D data only includes candles that had already closed.
//   • Entries fill at the NEXT candle's open (+ slippage), not the signal close.
//   • 0.1% fee on each side, plus slippage on every fill.
//   • Within a candle we assume the worst order (low before high), so if
//     both stop and target are touched in one candle it counts as a loss.
//   • Stops that gap (open beyond the stop) fill at the open, not the stop.
// ═══════════════════════════════════════════════════════════════

import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { calculateIndicators } from "../indicators.js";
import { generateRuleBasedSignal } from "../tradingEngine.js";
import { TradingBot, loadBotConfig } from "../bot/tradingBot.js";
import { TIMEFRAME_TO_INTERVAL } from "../analysis.js";
import { loadHistory } from "./history.js";

const FEE_RATE = 0.001;
const ENTRY_WINDOW = 500; // candles of history the live bot sees on its entry timeframe
const HTF_WINDOW = 300;
const WARMUP = 300;       // don't trade until indicators (EMA200) have settled

/** Broker that fills at whatever price the backtester sets for the current moment. */
class SimBroker {
  constructor(cash, slippage) {
    this.name = "backtest";
    this.cash = cash;
    this.slippage = slippage;
    this.prices = {};
    this.held = {};
  }
  async init() {}
  async getPrice(symbol) { return this.prices[symbol]; }
  async getQuoteBalance() { return this.cash; }
  async marketBuy(symbol, quote) {
    const price = this.prices[symbol] * (1 + this.slippage);
    const fee = quote * FEE_RATE;
    const qty = (quote - fee) / price;
    this.cash -= quote;
    this.held[symbol] = (this.held[symbol] || 0) + qty;
    return { qty, avgPrice: price, quoteSpent: quote, fee, orderId: "bt" };
  }
  async marketSell(symbol, qty) {
    const price = this.prices[symbol] * (1 - this.slippage);
    const gross = qty * price;
    const fee = gross * FEE_RATE;
    this.cash += gross - fee;
    this.held[symbol] = (this.held[symbol] || 0) - qty;
    return { qty, avgPrice: price, quoteReceived: gross - fee, fee, orderId: "bt" };
  }
}

/** Index of the last candle in `series` that had closed by time `t`. */
function lastClosedIndex(series, t, from) {
  let i = from;
  while (i + 1 < series.length && series[i + 1].closeTime <= t) i++;
  return i;
}

/**
 * @param {object} opts
 * @param {string[]} opts.symbols
 * @param {string} opts.timeframe  e.g. "1H"
 * @param {number} opts.days       how much history to test
 * @param {object} [opts.env]      bot settings (defaults to process.env, i.e. your .env)
 * @param {number} [opts.slippage] per fill, default 0.05%
 * @param {(msg: string) => void} [opts.onProgress]
 */
export async function runBacktest({ symbols, timeframe, days, env = process.env, slippage = 0.0005, onProgress = () => {} }) {
  const interval = TIMEFRAME_TO_INTERVAL[timeframe];
  if (!interval) throw new Error(`Unknown timeframe ${timeframe}`);

  const end = Date.now();
  const testStart = end - days * 86_400_000;

  // Load history, including enough extra before the test window to warm up indicators
  const data = {};
  for (const symbol of symbols) {
    onProgress(`Downloading ${symbol} history...`);
    const entryWarmupMs = (WARMUP + 10) * intervalToMs(interval);
    data[symbol] = {
      entry: await loadHistory(symbol, interval, testStart - entryWarmupMs, end),
      h4: await loadHistory(symbol, "4h", testStart - (HTF_WINDOW + 10) * 4 * 3_600_000, end),
      d1: await loadHistory(symbol, "1d", testStart - (HTF_WINDOW + 10) * 86_400_000, end),
    };
    if (data[symbol].entry.length < WARMUP + 50) throw new Error(`Not enough history for ${symbol}`);
  }

  // A real TradingBot running on simulated time with a simulated broker
  let clock = testStart;
  const dir = mkdtempSync(join(tmpdir(), "backtest-"));
  const config = loadBotConfig({ ...env, BOT_STRATEGY: "legacy", BOT_MODE: "paper", BOT_SYMBOLS: symbols.join(","), BOT_TIMEFRAME: timeframe, BOT_STATE_FILE: join(dir, "state.json") });
  const bot = new TradingBot(config, env, { now: () => clock });
  const startingCash = config.paperBalance;
  bot.broker = new SimBroker(startingCash, slippage);
  bot.saveState = () => {};
  bot.log = () => {};

  // Merge every symbol's candles into one timeline, ordered by close time
  const timeline = [];
  for (const symbol of symbols) {
    data[symbol].entry.forEach((k, i) => { if (i >= WARMUP && k.closeTime >= testStart) timeline.push({ t: k.closeTime, symbol, i }); });
  }
  timeline.sort((a, b) => a.t - b.t);

  const cursors = Object.fromEntries(symbols.map(s => [s, { h4: 0, d1: 0, h4Ind: null, d1Ind: null, h4At: -1, d1At: -1 }]));
  const pendingEntries = {}; // symbol → signal waiting for next candle's open
  const equityCurve = [];
  let lastEquityT = 0;

  for (let n = 0; n < timeline.length; n++) {
    const { t, symbol, i } = timeline[n];
    const series = data[symbol].entry;
    const k = series[i];
    clock = t;
    const broker = bot.broker;

    // 1. A signal from the previous candle fills at this candle's open
    if (pendingEntries[symbol]) {
      const signal = pendingEntries[symbol];
      delete pendingEntries[symbol];
      broker.prices[symbol] = k.open;
      // Re-check with the real fill price: if it gapped past the stop or target, skip
      if (!bot.state.positions[symbol] && k.open > signal.stopLoss && k.open < signal.takeProfit) {
        const shifted = { ...signal, entry: k.open };
        await bot.openPosition(symbol, shifted);
      }
    }

    // 2. Manage an open position through this candle: open → low → high → close
    const pos = bot.state.positions[symbol];
    if (pos) {
      for (const [p, isOpen] of [[k.open, true], [k.low, false], [k.high, false], [k.close, false]]) {
        if (p <= pos.stopLoss) {
          broker.prices[symbol] = isOpen ? p : pos.stopLoss; // gap → fill at open
          await bot.closePosition(symbol, pos.stopLoss >= pos.entryPrice ? "BREAK_EVEN_STOP" : "STOP_LOSS");
          break;
        }
        if (p >= pos.takeProfit) {
          broker.prices[symbol] = isOpen ? p : pos.takeProfit;
          await bot.closePosition(symbol, "TAKE_PROFIT");
          break;
        }
        if (!pos.breakEven && p >= pos.entryPrice + pos.initialRisk * config.breakEvenAtR) {
          pos.stopLoss = pos.entryPrice * 1.002;
          pos.breakEven = true;
        }
      }
    }

    // 3. Daily loss limit (uses close prices of all open positions)
    broker.prices[symbol] = k.close;
    for (const s of Object.keys(bot.state.positions)) {
      if (broker.prices[s] === undefined) broker.prices[s] = data[s].entry[0].close;
    }
    await bot.updateDaily();

    // 4. Signal on the just-closed candle, using only data available now
    const c = cursors[symbol];
    c.h4 = lastClosedIndex(data[symbol].h4, t, c.h4);
    c.d1 = lastClosedIndex(data[symbol].d1, t, c.d1);
    if (c.h4At !== c.h4) { c.h4Ind = calculateIndicators(data[symbol].h4.slice(Math.max(0, c.h4 - HTF_WINDOW + 1), c.h4 + 1)); c.h4At = c.h4; }
    if (c.d1At !== c.d1) { c.d1Ind = calculateIndicators(data[symbol].d1.slice(Math.max(0, c.d1 - HTF_WINDOW + 1), c.d1 + 1)); c.d1At = c.d1; }
    const window = series.slice(Math.max(0, i - ENTRY_WINDOW + 1), i + 1);
    const indicators = calculateIndicators(window);
    const signal = generateRuleBasedSignal({
      symbol, mode: config.strategyMode, timeframe, currentPrice: k.close, ticker: {},
      indicators, htfIndicators: c.h4Ind, dailyIndicators: c.d1Ind,
    });

    if (bot.state.positions[symbol]) {
      if (signal.signal === "SELL" && signal.confidence >= config.minConfidence) {
        await bot.closePosition(symbol, "SELL_SIGNAL");
      }
    } else if (i + 1 < series.length && !bot.checkEntry(symbol, signal, c.h4Ind)) {
      // Count positions already queued so we never exceed the limit
      const queued = Object.keys(pendingEntries).length;
      if (Object.keys(bot.state.positions).length + queued < config.maxOpenPositions) pendingEntries[symbol] = signal;
    }

    // Equity sample (at most hourly, to keep the curve small)
    if (t - lastEquityT >= 3_600_000 || n === timeline.length - 1) {
      equityCurve.push({ t, equity: await bot.equity() });
      lastEquityT = t;
    }
  }

  // Close anything still open at the last price so results are complete
  for (const symbol of Object.keys(bot.state.positions)) {
    bot.broker.prices[symbol] = data[symbol].entry.at(-1).close;
    await bot.closePosition(symbol, "END_OF_TEST");
  }
  const finalEquity = bot.broker.cash;
  equityCurve.push({ t: end, equity: finalEquity });

  const trades = [...bot.state.trades].reverse(); // oldest first
  const buyHold = Object.fromEntries(symbols.map(s => {
    const first = data[s].entry.find(k => k.closeTime >= testStart);
    return [s, (data[s].entry.at(-1).close / first.close - 1) * 100];
  }));

  return {
    settings: {
      symbols, timeframe, days, slippagePct: slippage * 100, feePct: FEE_RATE * 100,
      from: new Date(testStart).toISOString(), to: new Date(end).toISOString(),
      strategyMode: config.strategyMode, minConfidence: config.minConfidence, minRiskReward: config.minRiskReward,
      riskPerTradePct: config.riskPerTradePct, maxPositionPct: config.maxPositionPct,
      maxOpenPositions: config.maxOpenPositions, maxDailyLossPct: config.maxDailyLossPct,
      startingBalance: startingCash,
    },
    summary: summarize(trades, equityCurve, startingCash, finalEquity),
    halves: splitHalves(trades, testStart, end),
    bySymbol: Object.fromEntries(symbols.map(s => [s, { ...tradeStats(trades.filter(t => t.symbol === s)), buyHoldPct: buyHold[s] }])),
    byExitReason: countBy(trades, t => t.exitReason),
    trades,
    equityCurve,
  };
}

function intervalToMs(interval) {
  const n = parseInt(interval);
  const unit = interval.slice(-1);
  return n * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[unit];
}

function countBy(items, key) {
  const out = {};
  for (const it of items) out[key(it)] = (out[key(it)] || 0) + 1;
  return out;
}

export function tradeStats(trades) {
  const wins = trades.filter(t => t.pnl > 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(trades.filter(t => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0));
  return {
    trades: trades.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : null,
    totalPnl: trades.reduce((s, t) => s + t.pnl, 0),
    expectancyR: trades.length ? trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length : null,
    profitFactor: grossLoss ? grossWin / grossLoss : (grossWin > 0 ? Infinity : null),
    avgWinR: wins.length ? wins.reduce((s, t) => s + t.rMultiple, 0) / wins.length : null,
    avgLossR: trades.length - wins.length ? trades.filter(t => t.pnl <= 0).reduce((s, t) => s + t.rMultiple, 0) / (trades.length - wins.length) : null,
  };
}

function summarize(trades, curve, start, final) {
  let peak = -Infinity, maxDd = 0;
  for (const { equity } of curve) {
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, (peak - equity) / peak);
  }
  // Sharpe from daily returns
  const daily = new Map();
  for (const { t, equity } of curve) daily.set(Math.floor(t / 86_400_000), equity);
  const vals = [...daily.values()];
  const rets = vals.slice(1).map((v, i) => v / vals[i] - 1);
  const mean = rets.reduce((s, r) => s + r, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length || 1));
  return {
    ...tradeStats(trades),
    returnPct: (final / start - 1) * 100,
    finalBalance: final,
    maxDrawdownPct: maxDd * 100,
    sharpe: sd ? (mean / sd) * Math.sqrt(365) : null,
  };
}

/** Results for each half of the period: a real edge should show up in both. */
export function splitHalves(trades, start, end) {
  const mid = start + (end - start) / 2;
  return {
    firstHalf: tradeStats(trades.filter(t => Date.parse(t.closedAt) < mid)),
    secondHalf: tradeStats(trades.filter(t => Date.parse(t.closedAt) >= mid)),
  };
}

/** Plain-language verdict using the PRD's promotion thresholds. */
export function verdict(result) {
  const s = result.summary;
  const reasons = [];
  if (s.trades < 100) reasons.push(`only ${s.trades} trades (need 100+ for a reliable answer)`);
  if (!(s.expectancyR > 0.15)) reasons.push(`expectancy ${fmt(s.expectancyR)}R (need > 0.15R)`);
  if (!(s.profitFactor > 1.4)) reasons.push(`profit factor ${fmt(s.profitFactor)} (need > 1.4)`);
  if (!(s.maxDrawdownPct < 15)) reasons.push(`max drawdown ${fmt(s.maxDrawdownPct)}% (need < 15%)`);
  const { firstHalf: a, secondHalf: b } = result.halves;
  if (!a.trades || !b.trades) reasons.push("no trades in one half of the period (it stayed in cash), so consistency can't be checked");
  else if (!(a.expectancyR > 0 && b.expectancyR > 0)) reasons.push("not profitable in both halves of the period");
  if (result.settings?.outOfSample === false) reasons.push("window overlaps the model's training data, so this is not an honest out-of-sample test");
  return { pass: reasons.length === 0, reasons };
}

function fmt(n) {
  return n === null || n === undefined ? "—" : Number.isFinite(n) ? n.toFixed(2) : "∞";
}
