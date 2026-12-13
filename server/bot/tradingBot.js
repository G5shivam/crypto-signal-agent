// ═══════════════════════════════════════════════════════════════
// Trading Bot — scans for signals, opens long spot positions with
// risk-based sizing, and exits on stop-loss / take-profit / sell signal.
//
// Safety rules (enforced in code, not left to the signal engine):
//   • Fixed % of equity risked per trade, position size capped
//   • Max open positions, daily loss limit that halts new entries
//   • Stop moves to break-even once price reaches +1R
//   • Live mode requires an explicit confirmation env var
// Spot only: a SELL signal closes an open long, it never opens a short.
// ═══════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, unlinkSync } from "fs";
import { dirname, resolve } from "path";
import { analyzeSymbol } from "../analysis.js";
import { PaperBroker, BinanceBroker } from "./brokers.js";
import { analyzeTrend } from "../strategy/live.js";
import { trailStop } from "../strategy/trendStrategy.js";
import { loadTrendModel, universeFor } from "../strategy/model.js";

// Fallback if no trained model file is found (the 10 coins trend v1 was built on)
const TREND_UNIVERSE = "BTCUSDT,ETHUSDT,BNBUSDT,SOLUSDT,XRPUSDT,ADAUSDT,DOGEUSDT,AVAXUSDT,DOTUSDT,LINKUSDT";
// A signal older than this is not acted on: the backtest assumes a fill right after the candle closes
const DEFAULT_ENTRY_MAX_DELAY_MIN = 30;

/**
 * Each mode keeps its own state file, so switching between paper and testnet
 * never mixes their positions. data/bot-state.json (the old shared name) is
 * still used if it already belongs to this mode.
 */
function defaultStateFile(mode) {
  const legacy = "data/bot-state.json";
  try {
    if (existsSync(legacy) && JSON.parse(readFileSync(legacy, "utf8")).mode === mode) return legacy;
  } catch { /* unreadable legacy file: use the per-mode name */ }
  return `data/bot-state-${mode}.json`;
}

const LIVE_CONFIRMATION = "I_UNDERSTAND_REAL_MONEY_RISK";
const MAX_LOG = 200;

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function loadBotConfig(env = process.env) {
  const mode = (env.BOT_MODE || "paper").toLowerCase();
  if (!["paper", "testnet", "live"].includes(mode)) throw new Error(`BOT_MODE must be paper, testnet or live (got "${mode}")`);

  // trend  = trend strategy + trained model (4H, see models/trend-v2-report.md)
  // legacy = original indicator-score / AI signals
  const strategy = (env.BOT_STRATEGY || "trend").toLowerCase();
  if (!["trend", "legacy"].includes(strategy)) throw new Error(`BOT_STRATEGY must be trend or legacy (got "${strategy}")`);
  const isTrend = strategy === "trend";
  const model = isTrend ? loadTrendModel(env.TREND_MODEL_FILE || undefined) : null;

  const config = {
    mode,
    strategy,
    // Trend: the model's universe for the current year (top coins by last year's volume)
    symbols: (env.BOT_SYMBOLS || (isTrend ? universeFor(model).join(",") || TREND_UNIVERSE : "BTCUSDT,ETHUSDT")).split(",").map(s => s.trim().toUpperCase()).filter(Boolean),
    timeframe: isTrend ? "4H" : env.BOT_TIMEFRAME || "1H", // the model was trained on 4H only
    strategyMode: (env.BOT_STRATEGY_MODE || "SWING").toUpperCase(),
    useAI: env.BOT_USE_AI === "true",
    // Trend defaults to the risk its model was tested with (keeps drawdown within what was measured)
    riskPerTradePct: num(env.BOT_RISK_PER_TRADE, model?.riskPct ?? 1),
    // Defaults match the settings the trend strategy was tested with
    maxPositionPct: num(env.BOT_MAX_POSITION_PCT, 25),
    maxOpenPositions: num(env.BOT_MAX_OPEN_POSITIONS, model?.maxOpen ?? 4),
    maxDailyLossPct: num(env.BOT_MAX_DAILY_LOSS, 3),
    minConfidence: num(env.BOT_MIN_CONFIDENCE, 70),
    minRiskReward: num(env.BOT_MIN_RR, 2),
    minOrderUsd: num(env.BOT_MIN_ORDER_USD, 10),
    cooldownMinutes: num(env.BOT_COOLDOWN_MINUTES, 60),
    breakEvenAtR: num(env.BOT_BREAKEVEN_AT_R, 1),
    scanSeconds: num(env.BOT_SCAN_SECONDS, 300),
    monitorSeconds: num(env.BOT_MONITOR_SECONDS, 15),
    paperBalance: num(env.BOT_PAPER_BALANCE, 10_000),
    entryMaxDelayMinutes: num(env.BOT_ENTRY_MAX_DELAY_MIN, DEFAULT_ENTRY_MAX_DELAY_MIN),
    stateFile: resolve(env.BOT_STATE_FILE || defaultStateFile(mode)),
    autostart: env.BOT_AUTOSTART === "true",
  };

  for (const s of config.symbols) {
    if (!s.endsWith("USDT")) throw new Error(`Only USDT pairs are supported (got ${s})`);
  }
  if (config.riskPerTradePct <= 0 || config.riskPerTradePct > 5) throw new Error("BOT_RISK_PER_TRADE must be between 0 and 5 (%)");
  if (config.maxPositionPct <= 0 || config.maxPositionPct > 100) throw new Error("BOT_MAX_POSITION_PCT must be between 0 and 100");
  if (config.maxDailyLossPct <= 0) throw new Error("BOT_MAX_DAILY_LOSS must be greater than 0");
  if (config.monitorSeconds < 5) throw new Error("BOT_MONITOR_SECONDS must be at least 5");

  if (mode === "live" && env.BOT_LIVE_CONFIRM !== LIVE_CONFIRMATION) {
    throw new Error(`Live trading uses real money. Set BOT_LIVE_CONFIRM=${LIVE_CONFIRMATION} to enable it.`);
  }
  return config;
}

/** Is a process with this id still running? */
function processAlive(pid) {
  try {
    process.kill(pid, 0); // signal 0 only checks, it does not kill
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function emptyState() {
  return { running: false, positions: {}, trades: [], events: [], cooldowns: {}, daily: null, halt: null, lastScanAt: 0 };
}

export class TradingBot {
  /** options.now lets the backtester run the bot on simulated time. */
  constructor(config, env = process.env, { now = () => Date.now() } = {}) {
    this.config = config;
    this.env = env;
    this.now = now;
    this.state = this.loadState();
    this.broker = null;
    this.timer = null;
    this.busy = false;
    this.consecutiveErrors = 0;
  }

  // ─── Persistence ───

  loadState() {
    try {
      if (existsSync(this.config.stateFile)) {
        const saved = JSON.parse(readFileSync(this.config.stateFile, "utf8"));
        if (saved.mode && saved.mode !== this.config.mode) {
          throw new Error(`State file ${this.config.stateFile} belongs to ${saved.mode} mode but BOT_MODE is ${this.config.mode}. Use a different BOT_STATE_FILE.`);
        }
        return { ...emptyState(), ...saved };
      }
    } catch (err) {
      if (err.message.includes("belongs to")) throw err;
      console.error("Bot: could not read state file, starting fresh:", err.message);
    }
    return emptyState();
  }

  saveState() {
    const file = this.config.stateFile;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...this.state, mode: this.config.mode }, null, 2));
    renameSync(tmp, file); // atomic replace, so a crash can't leave a half-written file
  }

  log(type, message, extra = {}) {
    const entry = { time: new Date(this.now()).toISOString(), type, message, ...extra };
    this.state.events.unshift(entry);
    this.state.events.length = Math.min(this.state.events.length, MAX_LOG);
    console.log(`[bot:${this.config.mode}] ${type}: ${message}`);
  }

  // ─── Lifecycle ───

  /**
   * Only one process may run a bot on a state file. A second one would place
   * every order twice and the two would overwrite each other's records.
   * The lock is a file holding the owner's process id; a lock whose process
   * has died is taken over.
   */
  acquireLock() {
    const file = `${this.config.stateFile}.lock`;
    mkdirSync(dirname(file), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writeFileSync(file, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }), { flag: "wx" }); // fails if it exists
        this.lockFile = file;
        return;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
      let owner = null;
      try { owner = JSON.parse(readFileSync(file, "utf8")).pid; } catch { /* unreadable lock: treat as stale */ }
      if (owner === process.pid) { this.lockFile = file; return; }
      if (owner && processAlive(owner)) {
        throw new Error(`Another bot process (pid ${owner}) is already running on ${this.config.stateFile}. Stop that one first.`);
      }
      try { unlinkSync(file); } catch { /* someone else removed it */ }
    }
    throw new Error(`Could not lock ${this.config.stateFile}`);
  }

  releaseLock() {
    if (!this.lockFile) return;
    try {
      if (JSON.parse(readFileSync(this.lockFile, "utf8")).pid === process.pid) unlinkSync(this.lockFile);
    } catch { /* already gone */ }
    this.lockFile = null;
  }

  async start() {
    if (this.timer) return;
    this.acquireLock();
    if (!this.exitHook) {
      this.exitHook = () => this.releaseLock();
      process.once("exit", this.exitHook);
    }
    // Another process may have traded on this file since this one loaded it
    if (!this.broker) this.state = this.loadState();
    if (!this.broker) {
      this.broker = this.config.mode === "paper"
        ? new PaperBroker({ startingBalance: this.config.paperBalance, state: this.state })
        : new BinanceBroker({
            apiKey: this.env.BINANCE_API_KEY,
            apiSecret: this.env.BINANCE_API_SECRET,
            testnet: this.config.mode === "testnet",
          });
      await this.broker.init(this.config.symbols);
    }
    this.state.running = true;
    this.consecutiveErrors = 0;
    this.log("START", `Bot started on ${this.broker.name} — ${this.config.symbols.join(", ")} @ ${this.config.timeframe}`);
    this.saveState();
    this.timer = setInterval(() => this.tick(), this.config.monitorSeconds * 1000);
    this.tick();
  }

  stop(reason = "Stopped by user", keepPositionsNote = true) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.state.running = false;
    this.log("STOP", keepPositionsNote ? `${reason}. Open positions are kept and will be managed when restarted.` : reason);
    this.saveState();
    this.releaseLock();
  }

  /** Emergency: stop the bot and market-sell every open position. */
  async kill() {
    this.stop("Kill switch activated — closing all positions", false);
    while (this.busy) await new Promise(r => setTimeout(r, 200));
    this.busy = true;
    const results = [];
    try {
      for (const symbol of Object.keys(this.state.positions)) {
        try {
          await this.closePosition(symbol, "KILL_SWITCH");
          results.push({ symbol, closed: true });
        } catch (err) {
          this.log("ERROR", `Kill switch failed to close ${symbol}: ${err.message}`);
          results.push({ symbol, closed: false, error: err.message });
        }
      }
    } finally {
      this.busy = false;
      this.saveState();
    }
    return results;
  }

  // ─── Main loop ───

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.updateDaily();
      await this.monitorPositions();
      if (this.now() - this.state.lastScanAt >= this.config.scanSeconds * 1000) {
        await this.scanForEntries();
        this.state.lastScanAt = this.now();
      }
      this.consecutiveErrors = 0;
    } catch (err) {
      this.consecutiveErrors++;
      this.log("ERROR", err.message);
      if (this.consecutiveErrors >= 10) this.stop("Stopped after 10 consecutive errors");
    } finally {
      this.busy = false;
      this.saveState();
    }
  }

  async equity() {
    let total = await this.broker.getQuoteBalance();
    for (const [symbol, pos] of Object.entries(this.state.positions)) {
      total += pos.qty * (await this.broker.getPrice(symbol));
    }
    return total;
  }

  /** Tracks equity per UTC day and halts new entries when the daily loss limit is hit. */
  async updateDaily() {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const equity = await this.equity();
    if (!this.state.daily || this.state.daily.date !== today) {
      this.state.daily = { date: today, startEquity: equity, realizedPnl: 0 };
      if (this.state.halt?.daily) {
        this.state.halt = null;
        this.log("RESUME", "New trading day — daily loss halt cleared");
      }
    }
    this.state.daily.equity = equity;
    const changePct = ((equity - this.state.daily.startEquity) / this.state.daily.startEquity) * 100;
    if (!this.state.halt && changePct <= -this.config.maxDailyLossPct) {
      this.state.halt = { daily: true, reason: `Daily loss ${changePct.toFixed(2)}% hit the ${this.config.maxDailyLossPct}% limit. No new trades until tomorrow (UTC).` };
      this.log("HALT", this.state.halt.reason);
    }
  }

  async monitorPositions() {
    for (const [symbol, pos] of Object.entries(this.state.positions)) {
      const price = await this.broker.getPrice(symbol);
      pos.lastPrice = price;

      if (price <= pos.stopLoss) {
        const reason = pos.trail && pos.stopLoss > pos.initialStop ? "TRAILING_STOP"
          : pos.stopLoss >= pos.entryPrice ? "BREAK_EVEN_STOP" : "STOP_LOSS";
        await this.closePosition(symbol, reason);
      } else if (pos.takeProfit != null && price >= pos.takeProfit) {
        await this.closePosition(symbol, "TAKE_PROFIT");
      } else if (!pos.trail && !pos.breakEven && price >= pos.entryPrice + pos.initialRisk * this.config.breakEvenAtR) {
        // Lock in a no-loss trade once it has moved +1R (covers fees with a small buffer)
        pos.stopLoss = pos.entryPrice * 1.002;
        pos.breakEven = true;
        this.log("MANAGE", `${symbol} reached +${this.config.breakEvenAtR}R — stop moved to break-even $${pos.stopLoss.toFixed(4)}`);
      }
    }
  }

  async scanForEntries() {
    if (this.config.strategy === "trend") return this.scanTrend();
    const cfg = this.config;
    for (const symbol of cfg.symbols) {
      const { signal, htfIndicators } = await analyzeSymbol({
        symbol, mode: cfg.strategyMode, timeframe: cfg.timeframe, useAI: cfg.useAI,
      });
      const pos = this.state.positions[symbol];

      // Exit an open long on a confident SELL signal
      if (pos) {
        if (signal.signal === "SELL" && signal.confidence >= cfg.minConfidence) {
          await this.closePosition(symbol, "SELL_SIGNAL", signal.reason);
        }
        continue;
      }

      const reject = this.checkEntry(symbol, signal, htfIndicators);
      if (reject) {
        if (signal.signal === "BUY") this.log("SKIP", `${symbol} BUY (${signal.confidence}%) skipped: ${reject}`);
        continue;
      }
      await this.openPosition(symbol, signal);
    }
  }

  /**
   * Trend strategy: acts once per closed 4H candle per coin, exactly like the
   * research simulation: trail stops, regime exits, then new entries
   * (highest model probability first).
   */
  async scanTrend() {
    const seen = (this.state.lastCandle ||= {});
    const buys = [];
    // Coins that dropped out of this year's universe are still managed until their trade exits
    const symbols = new Set([...this.config.symbols, ...Object.keys(this.state.positions)]);
    for (const symbol of symbols) {
      const view = await analyzeTrend(symbol);
      if (seen[symbol] === view.candleCloseTime) continue; // already acted on this candle
      seen[symbol] = view.candleCloseTime;

      const pos = this.state.positions[symbol];
      if (pos) {
        if (view.regimeExit) {
          await this.closePosition(symbol, "REGIME_EXIT", "Daily close below EMA200");
        } else if (pos.trail && view.atr) {
          const highest = Math.max(pos.trail.highest, view.highestSince(Date.parse(pos.openedAt)));
          const newStop = trailStop(pos.stopLoss, highest, view.atr, pos.trail.atrMult);
          pos.trail.highest = highest;
          if (newStop > pos.stopLoss) {
            this.log("MANAGE", `${symbol} trailing stop raised $${pos.stopLoss.toPrecision(6)} -> $${newStop.toPrecision(6)}`, { symbol });
            pos.stopLoss = newStop;
          }
        }
        continue;
      }
      if (!view.signal || !this.config.symbols.includes(symbol)) continue;
      // The backtest fills right after the candle closes. If the bot was offline then,
      // buying hours later at a different price is not the trade that was tested.
      const lateMin = (this.now() - view.candleCloseTime) / 60_000;
      if (lateMin > this.config.entryMaxDelayMinutes) {
        this.log("SKIP", `${symbol} ${view.signal.setup} skipped: the signal is ${Math.round(lateMin)} min old (bot was not running when the candle closed)`, { symbol });
        continue;
      }
      buys.push([symbol, view.signal]);
    }

    buys.sort((a, b) => b[1].confidence - a[1].confidence);
    for (const [symbol, signal] of buys) {
      const reject = this.checkEntry(symbol, signal, null);
      if (reject) {
        this.log("SKIP", `${symbol} ${signal.setup} (${signal.confidence}%) skipped: ${reject}`, { symbol });
        continue;
      }
      await this.openPosition(symbol, signal);
    }
  }

  /** Returns a rejection reason, or null if the trade passes every rule. */
  checkEntry(symbol, signal, htf) {
    const cfg = this.config;
    if (signal.signal !== "BUY") return "not a BUY";
    if (this.state.halt) return this.state.halt.reason;
    if (Object.keys(this.state.positions).length >= cfg.maxOpenPositions) return `max ${cfg.maxOpenPositions} open positions`;
    if ((this.state.cooldowns[symbol] || 0) > this.now()) return "cooling down after last trade";
    // Strategies with a trained model carry their own validated threshold
    const minConf = signal.minConfidence ?? cfg.minConfidence;
    if (signal.confidence < minConf) return `confidence ${signal.confidence}% < ${minConf}%`;

    const { entry, stopLoss, takeProfit } = signal;
    if (signal.trailing) {
      if (!(stopLoss < entry)) return "invalid stop level";
    } else {
      if (!(stopLoss < entry && takeProfit > entry)) return "invalid stop/target levels";
      const rr = (takeProfit - entry) / (entry - stopLoss);
      if (rr < cfg.minRiskReward) return `risk:reward 1:${rr.toFixed(2)} < 1:${cfg.minRiskReward}`;
    }
    const stopPct = (entry - stopLoss) / entry;
    if (stopPct < 0.002) return "stop too tight (fees would dominate)";
    if (stopPct > 0.15) return "stop too wide (>15%)";
    if ((htf?.trend?.strength ?? 0) < 0) return "4H trend is bearish";
    return null;
  }

  async openPosition(symbol, signal) {
    const cfg = this.config;
    const equity = await this.equity();
    const cash = await this.broker.getQuoteBalance();
    const stopPct = (signal.entry - signal.stopLoss) / signal.entry;
    const targetPct = signal.takeProfit != null ? (signal.takeProfit - signal.entry) / signal.entry : null;

    // Risk-based sizing: lose at most riskPerTradePct of equity if the stop is hit
    const riskAmount = equity * (cfg.riskPerTradePct / 100);
    let size = riskAmount / stopPct;
    size = Math.min(size, equity * (cfg.maxPositionPct / 100), cash * 0.98);
    if (size < cfg.minOrderUsd) {
      this.log("SKIP", `${symbol} position size $${size.toFixed(2)} below minimum $${cfg.minOrderUsd}`);
      return;
    }

    const fill = await this.broker.marketBuy(symbol, size);
    // Rebuild stop/target around the real fill price, keeping the same % distances
    const entryPrice = fill.avgPrice;
    const position = {
      symbol,
      qty: fill.qty,
      entryPrice,
      stopLoss: entryPrice * (1 - stopPct),
      initialStop: entryPrice * (1 - stopPct),
      takeProfit: targetPct != null ? entryPrice * (1 + targetPct) : null,
      trail: signal.trailing ? { atrMult: signal.trailAtr, highest: entryPrice } : null,
      setup: signal.setup,
      initialRisk: entryPrice * stopPct,
      quoteSpent: fill.quoteSpent,
      entryFee: fill.fee,
      openedAt: new Date(this.now()).toISOString(),
      orderId: fill.orderId,
      confidence: signal.confidence,
      reason: signal.reason,
      engine: signal.engine || "ai",
      breakEven: false,
    };
    this.state.positions[symbol] = position;
    this.log("BUY", `${symbol} bought ${fill.qty} @ $${entryPrice.toFixed(4)} ($${fill.quoteSpent.toFixed(2)}) — SL $${position.stopLoss.toPrecision(6)}, ${position.takeProfit != null ? `TP $${position.takeProfit.toPrecision(6)}` : `trailing stop ${signal.trailAtr}x ATR`}`, { symbol });
    this.saveState();
  }

  async closePosition(symbol, exitReason, note) {
    const pos = this.state.positions[symbol];
    if (!pos) return;
    let fill;
    try {
      fill = await this.broker.marketSell(symbol, pos.qty);
    } catch (err) {
      if (err.code === "NO_BALANCE") {
        // Coins were moved or sold outside the bot — stop tracking the position
        this.log("WARN", `${symbol} position no longer held on the exchange; removed from tracking`);
        delete this.state.positions[symbol];
        return;
      }
      throw err;
    }

    const pnl = fill.quoteReceived - pos.quoteSpent;
    const trade = {
      symbol,
      entryPrice: pos.entryPrice,
      exitPrice: fill.avgPrice,
      qty: fill.qty,
      pnl,
      pnlPct: (pnl / pos.quoteSpent) * 100,
      rMultiple: pnl / (pos.quoteSpent * (pos.initialRisk / pos.entryPrice)),
      exitReason,
      note,
      openedAt: pos.openedAt,
      closedAt: new Date(this.now()).toISOString(),
      engine: pos.engine,
      confidence: pos.confidence,
    };
    this.state.trades.unshift(trade);
    this.state.trades.length = Math.min(this.state.trades.length, 1000);
    if (this.state.daily) this.state.daily.realizedPnl += pnl;
    this.state.cooldowns[symbol] = this.now() + this.config.cooldownMinutes * 60_000;
    delete this.state.positions[symbol];
    this.log("SELL", `${symbol} sold @ $${fill.avgPrice.toFixed(4)} — ${exitReason}, P&L ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)} (${trade.rMultiple.toFixed(2)}R)`, { symbol });
    this.saveState();
  }

  /**
   * Recalculates equity on demand. The loop does this every check while running;
   * this keeps the dashboard accurate while the bot is stopped (e.g. after a kill).
   */
  async refreshEquity() {
    if (!this.broker || this.busy || this.timer) return;
    try {
      const equity = await this.equity();
      const today = new Date(this.now()).toISOString().slice(0, 10);
      if (!this.state.daily || this.state.daily.date !== today) {
        this.state.daily = { date: today, startEquity: equity, realizedPnl: 0 };
      }
      this.state.daily.equity = equity;
    } catch (err) {
      console.error("Bot: equity refresh failed:", err.message);
    }
  }

  // ─── Reporting ───

  stats() {
    const t = this.state.trades;
    const wins = t.filter(x => x.pnl > 0);
    const losses = t.filter(x => x.pnl <= 0);
    const grossWin = wins.reduce((s, x) => s + x.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, x) => s + x.pnl, 0));
    return {
      trades: t.length,
      winRate: t.length ? (wins.length / t.length) * 100 : null,
      totalPnl: t.reduce((s, x) => s + x.pnl, 0),
      avgR: t.length ? t.reduce((s, x) => s + x.rMultiple, 0) / t.length : null,
      profitFactor: grossLoss ? grossWin / grossLoss : null,
      note: t.length < 30 ? "Fewer than 30 trades — results are not statistically meaningful yet." : undefined,
    };
  }

  /** Summary of the trained model behind the trend strategy, for the dashboard. */
  modelInfo() {
    if (this.config.strategy !== "trend") return null;
    const m = loadTrendModel();
    if (!m) return { missing: true };
    return {
      name: m.name,
      trainedAt: m.trainedAt,
      threshold: m.useModelFilter ? Math.round(m.threshold * 100) : null,
      params: m.params,
      pass: m.metrics?.pass,
      test: m.metrics?.test,
      testPeriod: m.splits?.test,
      btcBuyHoldPct: m.metrics?.btcBuyHoldPct,
    };
  }

  status() {
    const { paperBalances, ...state } = this.state;
    const { stateFile, ...config } = this.config;
    return {
      ...state,
      running: Boolean(this.timer),
      config,
      broker: this.broker?.name || this.config.mode,
      paperBalances: this.config.mode === "paper" ? paperBalances : undefined,
      model: this.modelInfo(),
      stats: this.stats(),
      trades: state.trades.slice(0, 50),
      events: state.events.slice(0, 50),
    };
  }
}
