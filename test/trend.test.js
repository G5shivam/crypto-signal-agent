import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { computeFeatures, lastClosedAt, emaSeries, donchian } from "../server/strategy/features.js";
import { evaluate, trailStop } from "../server/strategy/trendStrategy.js";
import { trainLogistic, predict, auc, calibration } from "../server/strategy/model.js";
import { generateCandidates, simulatePortfolio } from "../server/research/simulate.js";
import { TradingBot, loadBotConfig } from "../server/bot/tradingBot.js";

const H4 = 4 * 3_600_000, D1 = 86_400_000;
function makeCandles(n, step, priceAt, t0 = Date.UTC(2020, 0, 1)) {
  return Array.from({ length: n }, (_, i) => {
    const c = priceAt(i), o = i ? priceAt(i - 1) : c;
    return { time: t0 + i * step, closeTime: t0 + (i + 1) * step - 1, open: o, high: Math.max(o, c) * 1.003, low: Math.min(o, c) * 0.997, close: c, volume: 100 + (i % 7) * 10 };
  });
}
// A noisy uptrend with periodic pullbacks
const trendPrice = i => 100 * Math.exp(i * 0.002) * (1 + 0.03 * Math.sin(i / 6));

test("features are causal: values at i don't change when future candles are added", () => {
  const k = makeCandles(700, H4, trendPrice);
  const full = computeFeatures(k);
  const cut = computeFeatures(k.slice(0, 400));
  for (const key of ["ema20", "ema200", "atr", "rsi", "adx", "volRatio"]) {
    for (const i of [250, 399]) assert.equal(cut[key][i], full[key][i], `${key}[${i}]`);
  }
  assert.equal(cut.don55.high[399], full.don55.high[399]);
});

test("Donchian excludes the current candle; EMA seeds with SMA", () => {
  const k = makeCandles(30, H4, i => i);
  const d = donchian(k, 5);
  assert.ok(d.high[10] < k[10].high, "must not include candle 10 itself");
  assert.equal(emaSeries([1, 2, 3, 4], 3)[2], 2);
});

test("ADX and RSI stay within 0..100", () => {
  const f = computeFeatures(makeCandles(500, H4, trendPrice));
  for (const v of [...f.adx, ...f.rsi]) if (v !== null) assert.ok(v >= 0 && v <= 100, `${v}`);
});

test("lastClosedAt never returns a candle that closes after t", () => {
  const k = makeCandles(50, D1, () => 1);
  const t = k[10].closeTime + 5;
  assert.equal(lastClosedAt(k, t), 10);
  assert.equal(lastClosedAt(k, k[0].closeTime - 1), -1);
});

test("strategy only buys in a daily uptrend with BTC above its EMA200", () => {
  const h4 = computeFeatures(makeCandles(1500, H4, trendPrice));
  const up = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(i * 0.01)));
  const down = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(-i * 0.01)));
  const buysWith = (d, btc) => h4.candles.map((_, i) => evaluate(i, h4, d, btc)).filter(s => s.action === "BUY").length;
  assert.ok(buysWith(up, up) > 0, "expected some buys in an uptrend");
  assert.equal(buysWith(down, up), 0, "no buys when the coin's daily trend is down");
  assert.equal(buysWith(up, down), 0, "no buys when BTC is below its daily EMA200");
});

test("a BUY signal's stop is below price by stopAtr x ATR", () => {
  const h4 = computeFeatures(makeCandles(1500, H4, trendPrice));
  const d = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(i * 0.01)));
  const s = h4.candles.map((_, i) => evaluate(i, h4, d, d)).find(x => x.action === "BUY");
  assert.ok(Math.abs(s.price - s.stopLoss - 2 * s.atr) < 1e-9);
  assert.equal(s.features.length, 13);
  assert.ok(s.features.every(Number.isFinite));
});

test("trailing stop only moves up", () => {
  assert.equal(trailStop(90, 100, 2, 3), 94);
  assert.equal(trailStop(95, 100, 2, 3), 95);
});

test("logistic regression learns a separable pattern and reports AUC/calibration", () => {
  const X = [], y = [];
  for (let i = 0; i < 400; i++) { const x = (i % 40) / 40; X.push([x, Math.sin(i)]); y.push(x > 0.5 ? 1 : 0); }
  const m = trainLogistic(X, y, { lambda: 0.1, iterations: 2000 });
  assert.ok(predict(m, [0.9, 0]) > 0.8);
  assert.ok(predict(m, [0.1, 0]) < 0.2);
  assert.ok(auc(X.map(r => predict(m, r)), y) > 0.95);
  assert.equal(auc([0.1, 0.2], [0, 1]), 1);
  assert.equal(auc([0.2, 0.1], [0, 1]), 0);
  assert.ok(calibration([0.1, 0.9], [0, 1]).length > 0);
});

test("simulator: candidates have finite R and the portfolio respects max positions", () => {
  const syms = ["AAAUSDT", "BBBUSDT", "CCCUSDT"];
  const d = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(i * 0.01)));
  const data = Object.fromEntries(syms.map((s, n) => [s, { f: computeFeatures(makeCandles(1500, H4, i => trendPrice(i + n * 17))), d }]));
  const c = generateCandidates("AAAUSDT", data.AAAUSDT.f, d, d);
  assert.ok(c.length > 0 && c.every(x => Number.isFinite(x.R)));
  const r = simulatePortfolio(data, d, undefined, { from: 0, to: Infinity, maxOpen: 1 });
  const events = r.trades.flatMap(t => [[t.openedAt, 1], [t.closedAt, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0;
  for (const [, delta] of events) { open += delta; assert.ok(open <= 1, "more than maxOpen positions at once"); }
  assert.ok(Number.isFinite(r.stats.returnPct));
});

test("bot: trend strategy is the default with the trained universe on 4H", () => {
  const c = loadBotConfig({});
  assert.equal(c.strategy, "trend");
  assert.equal(c.timeframe, "4H");
  assert.ok(c.symbols.length >= 10 && c.symbols.includes("BTCUSDT"), "the model universe for this year");
  assert.equal(loadBotConfig({ BOT_STRATEGY: "legacy" }).symbols.length, 2);
});

test("bot: trailing positions have no take-profit, no break-even, and exit as TRAILING_STOP", async () => {
  const env = { BOT_STATE_FILE: join(mkdtempSync(join(tmpdir(), "trend-")), "s.json") };
  const bot = new TradingBot(loadBotConfig(env), env);
  const prices = { BTCUSDT: 100 };
  let cash = 10_000;
  bot.broker = {
    getPrice: async s => prices[s], getQuoteBalance: async () => cash,
    marketBuy: async (s, q) => { cash -= q; return { qty: q / prices[s], avgPrice: prices[s], quoteSpent: q, fee: 0 }; },
    marketSell: async (s, qty) => { cash += qty * prices[s]; return { qty, avgPrice: prices[s], quoteReceived: qty * prices[s], fee: 0 }; },
  };
  const signal = { signal: "BUY", confidence: 45, minConfidence: 40, entry: 100, stopLoss: 96, takeProfit: null, trailing: true, trailAtr: 3.5, setup: "BREAKOUT" };
  assert.equal(bot.checkEntry("BTCUSDT", signal, null), null);
  assert.match(bot.checkEntry("BTCUSDT", { ...signal, confidence: 30 }, null), /confidence 30% < 40%/);
  await bot.openPosition("BTCUSDT", signal);
  const pos = bot.state.positions.BTCUSDT;
  assert.equal(pos.takeProfit, null);
  prices.BTCUSDT = 200; // way past any old fixed target: must NOT exit
  await bot.monitorPositions();
  assert.ok(bot.state.positions.BTCUSDT, "no take-profit exit for trailing positions");
  assert.equal(pos.breakEven, false, "no break-even move for trailing positions");
  pos.stopLoss = 150; // as if the trail had been raised
  prices.BTCUSDT = 149;
  await bot.monitorPositions();
  assert.equal(bot.state.trades[0].exitReason, "TRAILING_STOP");
});

test("simulator: partial take-profit and time stop keep the books consistent", () => {
  const syms = ["AAAUSDT", "BBBUSDT"];
  const d = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(i * 0.01)));
  const data = Object.fromEntries(syms.map((s, n) => [s, { f: computeFeatures(makeCandles(1500, H4, i => trendPrice(i + n * 17))), d }]));
  for (const extra of [{ partialAtR: 1 }, { timeStopBars: 10, timeStopMinR: 5 }, {}]) {
    const r = simulatePortfolio(data, d, { breakoutLookback: 20, adxMin: 0, volMin: 0, ...extra }, { from: 0, to: Infinity, startingBalance: 10_000 });
    assert.ok(r.trades.length > 0);
    const pnl = r.trades.reduce((s, t) => s + t.pnl, 0);
    // Everything is closed at the end, so final equity must equal start + realised P&L
    assert.ok(Math.abs(r.curve.at(-1).equity - (10_000 + pnl)) < 1e-6, `books don't balance for ${JSON.stringify(extra)}`);
    assert.ok(r.trades.every(t => Number.isFinite(t.rMultiple)));
    if (extra.timeStopBars) assert.ok(r.trades.some(t => t.exitReason === "TIME_STOP"), "expected time-stop exits");
  }
  // Partial exits blend R: a half sold at +1R means a later break-even stop still nets about +0.5R
  const partial = generateCandidates("AAAUSDT", data.AAAUSDT.f, d, d, { breakoutLookback: 20, adxMin: 0, volMin: 0, partialAtR: 1 });
  for (const c of partial.filter(x => x.exitReason === "BREAK_EVEN_STOP")) assert.ok(c.R > 0.4 && c.R < 0.6, `R ${c.R}`);
});

test("bot: trend risk per trade defaults to the model's tested risk unless set", async () => {
  const { writeFileSync } = await import("fs");
  const file = join(mkdtempSync(join(tmpdir(), "model-")), "m.json");
  writeFileSync(file, JSON.stringify({ name: "t", riskPct: 0.5, params: {} }));
  assert.equal(loadBotConfig({ TREND_MODEL_FILE: file }).riskPerTradePct, 0.5);
  assert.equal(loadBotConfig({ TREND_MODEL_FILE: file, BOT_RISK_PER_TRADE: "1" }).riskPerTradePct, 1);
  assert.equal(loadBotConfig({ TREND_MODEL_FILE: file, BOT_STRATEGY: "legacy" }).riskPerTradePct, 1);
});
