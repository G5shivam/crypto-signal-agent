import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFeatures, bollingerSeries } from "../server/strategy/features.js";
import { SHORT_STRATEGY, evaluateShort, openShort, stepShort, rShort } from "../server/strategy/shortStrategy.js";
import { RANGE_STRATEGY, evaluateRange, openRange, stepRange } from "../server/strategy/rangeStrategy.js";
import { simulatePortfolio, COSTS } from "../server/research/simulate.js";
import { fundingIndex } from "../server/research/funding.js";

const H4 = 4 * 3_600_000, D1 = 86_400_000;
function makeCandles(n, step, priceAt, t0 = Date.UTC(2020, 0, 1)) {
  return Array.from({ length: n }, (_, i) => {
    const c = priceAt(i), o = i ? priceAt(i - 1) : c;
    return { time: t0 + i * step, closeTime: t0 + (i + 1) * step - 1, open: o, high: Math.max(o, c) * 1.003, low: Math.min(o, c) * 0.997, close: c, volume: 100 + (i % 7) * 10 };
  });
}
const falling = i => 100 * Math.exp(-i * 0.002) * (1 + 0.03 * Math.sin(i / 6));
const dailyDown = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(-i * 0.01)));
const dailyUp = computeFeatures(makeCandles(400, D1, i => 100 * Math.exp(i * 0.01)));
const loose = { breakoutLookback: 20, adxMin: 0, volMin: 0 };
const balanced = (r, start = 10_000) => Math.abs(r.curve.at(-1).equity - (start + r.trades.reduce((s, t) => s + t.pnl, 0))) < 1e-6;

test("short: only in a daily downtrend with BTC below its EMA200, stop above the entry", () => {
  const f = computeFeatures(makeCandles(1500, H4, falling));
  const count = (d, btc) => f.candles.map((_, i) => evaluateShort(i, f, d, btc, loose)).filter(s => s.action === "SHORT").length;
  assert.ok(count(dailyDown, dailyDown) > 0, "expected shorts in a downtrend");
  assert.equal(count(dailyUp, dailyDown), 0, "no shorts when the coin's daily trend is up");
  assert.equal(count(dailyDown, dailyUp), 0, "no shorts when BTC is above its daily EMA200");
  const pos = openShort(f, 500, { atr: 2 }, { stopAtr: 2 }, COSTS);
  assert.ok(pos.stop > pos.fill && Math.abs(pos.stop - pos.fill - 4) < 1e-9);
  assert.ok(pos.fill < f.candles[500].open, "selling to open fills slightly below the open");
});

test("short: profit when price falls, about -1R at the stop, gaps fill at the open, funding adds to R", () => {
  const candle = (open, high, low, close) => ({ time: 0, closeTime: 1, open, high, low, close });
  const f = { candles: [candle(100, 100, 100, 100), candle(100, 101, 95, 96), candle(96, 111, 96, 110), candle(120, 121, 119, 120)], atr: [null, null, null, null] };
  const d = { candles: [], ema200: [], close: [] };
  const p = { stopAtr: 2, trailAtr: 3, regimeExit: false };
  const pos = openShort(f, 0, { atr: 5 }, p, COSTS); // stop 10 above the fill
  assert.equal(stepShort(pos, f, 1, d, p, COSTS), null, "price fell: still open");
  assert.ok(rShort(pos, 90, COSTS) > 0.9, "a 10% fall is about +1R before costs");
  const stopped = stepShort({ ...pos }, f, 2, d, p, COSTS);
  assert.equal(stopped.reason, "STOP_LOSS");
  assert.ok(stopped.price > pos.stop, "buying back costs slippage above the stop");
  const r = rShort(pos, stopped.price, COSTS);
  assert.ok(r < -1 && r > -1.1, `R at the stop should be just under -1, got ${r}`);
  const gap = stepShort({ ...pos }, f, 3, d, p, COSTS);
  assert.equal(gap.reason, "STOP_GAP");
  assert.ok(gap.price > 120, "a gap through the stop fills at the open, far beyond the stop");
  assert.ok(rShort({ ...pos, fundingPerUnit: 1 }, 100, COSTS) > rShort(pos, 100, COSTS), "funding received improves R");
});

test("short portfolio: makes money in a downtrend, books balance, funding is booked", () => {
  const data = Object.fromEntries(["AAAUSDT", "BBBUSDT"].map((s, n) => [s, { f: computeFeatures(makeCandles(1500, H4, i => falling(i + n * 17))), d: dailyDown }]));
  const base = { from: 0, to: Infinity, strategy: SHORT_STRATEGY, startingBalance: 10_000 };
  const r = simulatePortfolio(data, dailyDown, loose, base);
  assert.ok(r.trades.length > 0 && r.trades.every(t => t.side === "SHORT"));
  assert.ok(r.stats.returnPct > 0, "shorting a steady downtrend should profit");
  assert.ok(balanced(r), "final equity must equal start + realised P&L");
  for (const t of r.trades.filter(x => x.exitReason === "STOP_LOSS")) assert.ok(t.exitPrice > t.entryPrice, "a stopped short is bought back higher");

  const paid = simulatePortfolio(data, dailyDown, loose, { ...base, funding: () => 0.0001 });
  assert.ok(balanced(paid));
  assert.ok(paid.trades.some(t => t.funding > 0), "positive funding is received by shorts");
  assert.ok(paid.stats.returnPct > r.stats.returnPct);
  const charged = simulatePortfolio(data, dailyDown, loose, { ...base, funding: () => -0.0001 });
  assert.ok(balanced(charged) && charged.stats.returnPct < r.stats.returnPct, "negative funding costs shorts money");

  const blocked = simulatePortfolio(data, dailyDown, loose, { ...base, eligible: () => false });
  assert.equal(blocked.trades.length, 0, "no perpetual contract, no short");
});

test("range: buys a stretched dip in a flat market and exits at the average, stop first", () => {
  // Flat market with a regular wobble and an occasional sharp dip
  const flat = i => 100 * (1 + 0.01 * Math.sin(i / 3)) * (i % 97 === 50 ? 0.95 : 1);
  const f = computeFeatures(makeCandles(1500, H4, flat));
  const p = { ...RANGE_STRATEGY.defaults, rsiMax: 45, adxMax: 100, regime: "any" };
  const buys = f.candles.map((_, i) => evaluateRange(i, f, dailyUp, dailyUp, p)).filter(s => s.action === "BUY");
  assert.ok(buys.length > 0, "expected dip buys");
  assert.equal(f.candles.map((_, i) => evaluateRange(i, f, dailyDown, dailyUp, { ...p, regime: "up" })).filter(s => s.action === "BUY").length, 0, "daily filter blocks coins below their EMA200");

  const r = simulatePortfolio({ AAAUSDT: { f, d: dailyUp } }, dailyUp, p, { from: 0, to: Infinity, strategy: RANGE_STRATEGY, startingBalance: 10_000 });
  assert.ok(r.trades.length > 0 && r.trades.every(t => t.side === "LONG"));
  assert.ok(r.trades.some(t => t.exitReason === "TARGET"));
  assert.ok(balanced(r));

  // One candle touches both the stop and the target: the stop counts
  const candle = (open, high, low, close) => ({ time: 0, closeTime: 1, open, high, low, close });
  const g = { candles: [candle(100, 100, 100, 100), candle(100, 110, 90, 105)], bbMid: [104, 104] };
  const pos = openRange(g, 0, { atr: 2 }, { stopAtr: 2 }, COSTS);
  assert.equal(stepRange(pos, g, 1, {}, { maxBars: 30 }, COSTS).reason, "STOP_LOSS");
  const h = { candles: [candle(100, 100, 100, 100), candle(100, 106, 99, 105)], bbMid: [104, 104] };
  const hit = stepRange(openRange(h, 0, { atr: 2 }, { stopAtr: 2 }, COSTS), h, 1, {}, { maxBars: 30 }, COSTS);
  assert.equal(hit.reason, "TARGET");
  assert.ok(hit.price < 104 && hit.price > 103.9, "fills at the average, less slippage");
  // Time stop: flagged on the last allowed candle, exits at the next open
  const flatG = { candles: Array.from({ length: 5 }, () => candle(100, 100.5, 99.5, 100)), bbMid: [200, 200, 200, 200, 200] };
  const tp = openRange(flatG, 0, { atr: 2 }, { stopAtr: 2 }, COSTS);
  assert.equal(stepRange(tp, flatG, 1, {}, { maxBars: 3 }, COSTS), null);
  assert.equal(stepRange(tp, flatG, 2, {}, { maxBars: 3 }, COSTS), null);
  assert.equal(stepRange(tp, flatG, 3, {}, { maxBars: 3 }, COSTS).reason, "TIME_STOP");
});

test("bollinger and funding index", () => {
  const b = bollingerSeries([1, 2, 3, 4, 5], 3);
  assert.equal(b.mid[1], null);
  assert.equal(b.mid[4], 4);
  assert.ok(Math.abs(b.sd[4] - Math.sqrt(2 / 3)) < 1e-9);
  const idx = fundingIndex({ A: [[1000, 0.01], [2000, 0.02], [3000, -0.01]], B: [] });
  assert.equal(idx.sum("A", 1000, 2000), 0.03);
  assert.equal(idx.sum("A", 1001, 1999), 0);
  assert.ok(Math.abs(idx.sum("A", 0, 9999) - 0.02) < 1e-12);
  assert.equal(idx.sum("B", 0, 9999), 0);
  assert.equal(idx.hasPerp("A", 999), false, "before the contract existed");
  assert.equal(idx.hasPerp("A", 2500), true);
  assert.equal(idx.hasPerp("A", 3000 + 10 * 3_600_000), false, "after the contract was delisted");
  assert.equal(idx.hasPerp("B", 2000), false);
});

// ─── Through the backtest and the paper scoreboard ───
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { runTrendBacktest } from "../server/backtest/trendBacktest.js";
import { paperReport, listModels } from "../server/bot/paperReport.js";

const END = Date.UTC(2026, 0, 1);
const fallingAt = t => 100 * Math.exp(-((t - Date.UTC(2020, 0, 1)) / H4) * 0.0005) * (1 + 0.03 * Math.sin(t / H4 / 6));
async function fallingHistory(symbol, interval, from, to) {
  const step = interval === "4h" ? H4 : D1;
  const out = [];
  for (let t = Math.ceil(from / step) * step; t + step <= to; t += step) {
    const o = fallingAt(t), c = fallingAt(t + step);
    out.push({ time: t, closeTime: t + step - 1, open: o, high: Math.max(o, c) * 1.003, low: Math.min(o, c) * 0.997, close: c, volume: 80 + ((t / step) % 9) * 10 });
  }
  return out;
}
const PERP_START = END - 60 * D1;
// BTC has a contract for the last 60 days only; ETH has none
const fakeFunding = async symbol => ({
  perp: symbol === "BTCUSDT" ? symbol : null,
  rows: symbol === "BTCUSDT" ? Array.from({ length: 180 }, (_, i) => [PERP_START + i * 8 * 3_600_000, 0.0001]) : [],
});
const SHORT_MODEL = {
  name: "short-test", strategy: "short", trainedAt: new Date(END - 150 * D1).toISOString(), universe: ["BTCUSDT", "ETHUSDT"],
  splits: { test: ["2025-01-01", "2026-01-01"] }, params: { breakoutLookback: 20, adxMin: 0, volMin: 0, stopAtr: 2, trailAtr: 3 },
  riskPct: 0.5, maxOpen: 4, useModelFilter: false,
};

test("backtest runs a short model: SHORT trades, only where a contract existed, funding booked", async () => {
  const r = await runTrendBacktest({ days: 150, end: END, env: {}, model: SHORT_MODEL, loadHistory: fallingHistory, loadFunding: fakeFunding });
  assert.equal(r.settings.strategy, "short");
  assert.ok(r.trades.length > 0, "a falling market should produce shorts");
  assert.ok(r.trades.every(t => t.side === "SHORT" && t.symbol === "BTCUSDT"), "ETH has no contract, so it is never shorted");
  assert.ok(r.trades.every(t => Date.parse(t.openedAt) >= PERP_START), "no shorts before the contract existed");
  assert.ok(r.trades.some(t => t.funding > 0));
  assert.equal(r.summary.trades, r.trades.length);
});

test("paper scoreboard lists trend models first, then candidates, and replays each with its own rules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "models-"));
  const base = { trainedAt: new Date(END - 100 * D1).toISOString(), universe: ["BTCUSDT", "ETHUSDT"], splits: { test: ["2025-01-01", "2026-01-01"] }, useModelFilter: false };
  const write = (file, model) => writeFileSync(join(dir, file), JSON.stringify({ ...base, ...model }));
  write("short-v1.json", { ...SHORT_MODEL, name: "short-v1", trainedAt: new Date(END - 40 * D1).toISOString() });
  write("range-v1.json", { name: "range-v1", strategy: "range", params: { rsiMax: 45, adxMax: 100, regime: "any" } });
  write("trend-v2.json", { name: "trend-v2", params: { breakoutLookback: 20, adxMin: 0, volMin: 0 } });
  write("trend-v10.json", { name: "trend-v10", params: { breakoutLookback: 20, adxMin: 0, volMin: 0 } });
  write("notes.json", {});
  const files = listModels(dir);
  assert.deepEqual(files.map(f => f.split("/").at(-1)), ["trend-v2.json", "trend-v10.json", "short-v1.json", "range-v1.json"]);

  const r = await paperReport({ env: {}, modelFiles: files, end: END, loadHistory: fallingHistory, loadFunding: fakeFunding, stateFile: join(dir, "none.json") });
  assert.equal(r.activeModel, "trend-v10", "the bot runs the newest trend model");
  assert.deepEqual(r.replays.map(m => [m.model, m.strategy]), [["trend-v2", "trend"], ["trend-v10", "trend"], ["short-v1", "short"], ["range-v1", "range"]]);
  const short = r.replays.find(m => m.model === "short-v1");
  assert.equal(short.since, new Date(END - 40 * D1).toISOString(), "a model frozen later only counts from its own freeze date");
  assert.ok(short.closedTrades + short.open.length > 0);
  assert.equal(r.replays.find(m => m.model === "trend-v10").closedTrades, 0, "the long-only trend model stays out of a falling market");
});
