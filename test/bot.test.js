import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { TradingBot, loadBotConfig } from "../server/bot/tradingBot.js";
import { floorToStep } from "../server/bot/brokers.js";

/** In-memory broker: fills at a price the test controls, 0.1% fee. */
class FakeBroker {
  constructor(cash = 10_000) {
    this.name = "fake";
    this.cash = cash;
    this.prices = {};
    this.held = {};
    this.orders = [];
  }
  async init() {}
  async getPrice(symbol) { return this.prices[symbol]; }
  async getQuoteBalance() { return this.cash; }
  async marketBuy(symbol, quote) {
    const price = this.prices[symbol];
    const fee = quote * 0.001;
    const qty = (quote - fee) / price;
    this.cash -= quote;
    this.held[symbol] = (this.held[symbol] || 0) + qty;
    this.orders.push({ side: "BUY", symbol, quote });
    return { qty, avgPrice: price, quoteSpent: quote, fee, orderId: "b" };
  }
  async marketSell(symbol, qty) {
    const price = this.prices[symbol];
    const gross = qty * price;
    const fee = gross * 0.001;
    this.cash += gross - fee;
    this.held[symbol] -= qty;
    this.orders.push({ side: "SELL", symbol, qty });
    return { qty, avgPrice: price, quoteReceived: gross - fee, fee, orderId: "s" };
  }
}

function makeBot(envOverrides = {}, cash = 10_000) {
  const dir = mkdtempSync(join(tmpdir(), "bot-test-"));
  // Fixed 1% risk so these tests do not depend on the trained model file on disk
  const env = { BOT_MODE: "paper", BOT_RISK_PER_TRADE: "1", BOT_STATE_FILE: join(dir, "state.json"), ...envOverrides };
  const bot = new TradingBot(loadBotConfig(env), env);
  bot.broker = new FakeBroker(cash);
  return bot;
}

const buySignal = (over = {}) => ({ signal: "BUY", confidence: 80, entry: 100, stopLoss: 98, takeProfit: 106, reason: "test", ...over });
const bullishHtf = { trend: { strength: 2 } };

// ─── Config safety ───

test("config: live mode refuses to start without explicit confirmation", () => {
  assert.throws(() => loadBotConfig({ BOT_MODE: "live" }), /real money/);
  assert.equal(loadBotConfig({ BOT_MODE: "live", BOT_LIVE_CONFIRM: "I_UNDERSTAND_REAL_MONEY_RISK" }).mode, "live");
});

test("config: rejects unsafe or invalid values", () => {
  assert.throws(() => loadBotConfig({ BOT_RISK_PER_TRADE: "10" }), /RISK_PER_TRADE/);
  assert.throws(() => loadBotConfig({ BOT_SYMBOLS: "BTCEUR" }), /USDT/);
  assert.throws(() => loadBotConfig({ BOT_MODE: "yolo" }), /BOT_MODE/);
});

// ─── Entry rules ───

test("entry: accepts a BUY that passes every rule", () => {
  assert.equal(makeBot().checkEntry("BTCUSDT", buySignal(), bullishHtf), null);
});

test("entry: rejects low confidence, poor reward:risk, bad levels, bearish 4H", () => {
  const bot = makeBot();
  assert.match(bot.checkEntry("BTCUSDT", buySignal({ confidence: 50 }), bullishHtf), /confidence/);
  assert.match(bot.checkEntry("BTCUSDT", buySignal({ takeProfit: 102 }), bullishHtf), /risk:reward/);
  assert.match(bot.checkEntry("BTCUSDT", buySignal({ stopLoss: 101 }), bullishHtf), /invalid/);
  assert.match(bot.checkEntry("BTCUSDT", buySignal(), { trend: { strength: -3 } }), /bearish/);
  assert.match(bot.checkEntry("BTCUSDT", buySignal({ signal: "HOLD" }), bullishHtf), /not a BUY/);
  assert.match(bot.checkEntry("BTCUSDT", buySignal({ stopLoss: 99.9, takeProfit: 101 }), bullishHtf), /too tight/);
});

test("entry: respects max positions, cooldown and halt", () => {
  const bot = makeBot({ BOT_MAX_OPEN_POSITIONS: "1" });
  bot.state.positions.ETHUSDT = {};
  assert.match(bot.checkEntry("BTCUSDT", buySignal(), bullishHtf), /max 1/);
  bot.state.positions = {};
  bot.state.cooldowns.BTCUSDT = Date.now() + 60_000;
  assert.match(bot.checkEntry("BTCUSDT", buySignal(), bullishHtf), /cooling/);
  bot.state.cooldowns = {};
  bot.state.halt = { reason: "Daily loss" };
  assert.match(bot.checkEntry("BTCUSDT", buySignal(), bullishHtf), /Daily loss/);
});

// ─── Position sizing ───

test("sizing: a stop-out loses about the configured risk (1% of equity)", async () => {
  const bot = makeBot({ BOT_MAX_POSITION_PCT: "100" });
  bot.broker.prices.BTCUSDT = 100;
  await bot.openPosition("BTCUSDT", buySignal()); // 2% stop → $100 risk / 2% = $5,000 position
  const pos = bot.state.positions.BTCUSDT;
  close(pos.quoteSpent, 5_000, 0.01);
  const lossAtStop = pos.quoteSpent - pos.qty * pos.stopLoss;
  close(lossAtStop, 100, 6); // ≈ 1% of $10k, plus the entry fee
});

test("sizing: capped by max position % and available cash", async () => {
  const bot = makeBot({ BOT_MAX_POSITION_PCT: "20" });
  bot.broker.prices.BTCUSDT = 100;
  await bot.openPosition("BTCUSDT", buySignal());
  close(bot.state.positions.BTCUSDT.quoteSpent, 2_000, 0.01);
});

test("sizing: skips orders below the minimum size", async () => {
  const bot = makeBot({}, 5);
  bot.broker.prices.BTCUSDT = 100;
  await bot.openPosition("BTCUSDT", buySignal());
  assert.equal(bot.state.positions.BTCUSDT, undefined);
  assert.equal(bot.broker.orders.length, 0);
});

// ─── Exits ───

async function openAt100(bot) {
  bot.broker.prices.BTCUSDT = 100;
  await bot.openPosition("BTCUSDT", buySignal());
  return bot.state.positions.BTCUSDT;
}

test("exit: stop-loss sells, records a loss near -1R and starts a cooldown", async () => {
  const bot = makeBot();
  await openAt100(bot);
  bot.broker.prices.BTCUSDT = 97.9;
  await bot.monitorPositions();
  assert.equal(bot.state.positions.BTCUSDT, undefined);
  const t = bot.state.trades[0];
  assert.equal(t.exitReason, "STOP_LOSS");
  assert.ok(t.pnl < 0);
  close(t.rMultiple, -1, 0.2);
  assert.ok(bot.state.cooldowns.BTCUSDT > Date.now());
});

test("exit: take-profit sells for a gain near +3R", async () => {
  const bot = makeBot();
  await openAt100(bot);
  bot.broker.prices.BTCUSDT = 106.5;
  await bot.monitorPositions();
  const t = bot.state.trades[0];
  assert.equal(t.exitReason, "TAKE_PROFIT");
  assert.ok(t.pnl > 0);
  close(t.rMultiple, 3, 0.4);
});

test("exit: stop moves to break-even at +1R, then exits without a loss", async () => {
  const bot = makeBot();
  const pos = await openAt100(bot);
  bot.broker.prices.BTCUSDT = 102.1; // +1R
  await bot.monitorPositions();
  assert.equal(pos.breakEven, true);
  assert.ok(pos.stopLoss > pos.entryPrice);
  bot.broker.prices.BTCUSDT = 100.1;
  await bot.monitorPositions();
  const t = bot.state.trades[0];
  assert.equal(t.exitReason, "BREAK_EVEN_STOP");
  const maxFees = pos.quoteSpent * 0.0025; // two 0.1% fees plus a little rounding
  assert.ok(t.pnl > -maxFees, `break-even exit should lose at most fees (${maxFees}), lost ${t.pnl}`);
});

test("exit: a position sold outside the bot is dropped instead of erroring forever", async () => {
  const bot = makeBot();
  await openAt100(bot);
  bot.broker.marketSell = async () => { throw Object.assign(new Error("none"), { code: "NO_BALANCE" }); };
  bot.broker.prices.BTCUSDT = 90;
  await bot.monitorPositions();
  assert.equal(bot.state.positions.BTCUSDT, undefined);
  assert.equal(bot.state.trades.length, 0);
});

// ─── Daily loss limit ───

test("daily limit: halts new entries after the configured loss, resets next day", async () => {
  const bot = makeBot({ BOT_MAX_DAILY_LOSS: "3" });
  await bot.updateDaily(); // start equity $10,000
  assert.equal(bot.state.halt, null);
  bot.broker.cash = 9_650; // -3.5%
  await bot.updateDaily();
  assert.ok(bot.state.halt?.daily);
  bot.state.daily.date = "2000-01-01"; // pretend the day rolled over
  await bot.updateDaily();
  assert.equal(bot.state.halt, null);
});

// ─── Stats ───

test("stats: win rate, profit factor and average R", () => {
  const bot = makeBot();
  bot.state.trades = [{ pnl: 30, rMultiple: 3 }, { pnl: -10, rMultiple: -1 }, { pnl: -10, rMultiple: -1 }];
  const s = bot.stats();
  close(s.winRate, 33.33, 0.01);
  close(s.profitFactor, 1.5, 1e-9);
  close(s.avgR, 1 / 3, 1e-9);
  close(s.totalPnl, 10, 1e-9);
});

// ─── Exchange rounding ───

test("floorToStep never rounds up past the step size", () => {
  assert.equal(floorToStep(0.123456, "0.00100000"), 0.123);
  assert.equal(floorToStep(1.9999, "1.00000000"), 1);
  assert.equal(floorToStep(0.3, "0.10000000"), 0.3); // float noise must not drop a step
});

function close(a, b, tol) {
  assert.ok(Math.abs(a - b) <= tol, `expected ${a} ≈ ${b} (±${tol})`);
}
