import { test } from "node:test";
import assert from "node:assert/strict";
import { runTrendBacktest } from "../server/backtest/trendBacktest.js";
import { verdict } from "../server/backtest/backtest.js";

const H4 = 4 * 3_600_000, D1 = 86_400_000;
const END = Date.UTC(2026, 0, 1);

// A noisy uptrend with pullbacks and varying volume, generated for any [from, to) window
const price = t => 100 * Math.exp(((t - Date.UTC(2020, 0, 1)) / H4) * 0.002) * (1 + 0.03 * Math.sin(t / H4 / 6));
function fakeHistory(symbol, interval, from, to) {
  const step = interval === "4h" ? H4 : D1;
  const t0 = Math.ceil(from / step) * step;
  const out = [];
  for (let t = t0; t + step <= to; t += step) {
    const o = price(t), c = price(t + step);
    out.push({ time: t, closeTime: t + step - 1, open: o, high: Math.max(o, c) * 1.003, low: Math.min(o, c) * 0.997, close: c, volume: 80 + ((t / step) % 9) * 10 });
  }
  return out;
}
const MODEL = {
  name: "trend-test", trainedAt: "2025-06-01T00:00:00Z",
  universe: ["BTCUSDT", "ETHUSDT"],
  splits: { test: ["2025-06-01", "2026-01-01"] },
  params: { breakoutLookback: 20, adxMin: 0, volMin: 0, usePullback: true, stopAtr: 2, trailAtr: 3, regimeExit: true },
  useModelFilter: false, threshold: 0,
};
const run = opts => runTrendBacktest({ days: 120, end: END, env: {}, model: MODEL, loadHistory: async (...a) => fakeHistory(...a), ...opts });

test("trend backtest trades the model's universe and reports consistent stats", async () => {
  const r = await run();
  assert.deepEqual(r.settings.symbols, ["BTCUSDT", "ETHUSDT"]);
  assert.ok(r.trades.length > 0, "an uptrend should produce trades");
  assert.equal(r.summary.trades, r.trades.length);
  assert.equal(Object.values(r.byExitReason).reduce((a, b) => a + b, 0), r.trades.length);
  assert.equal(r.halves.firstHalf.trades + r.halves.secondHalf.trades, r.trades.length);
  const from = END - 120 * D1;
  for (const t of r.trades) {
    assert.ok(Date.parse(t.openedAt) >= from && Date.parse(t.closedAt) <= END, "trades stay inside the window");
    assert.ok(Number.isFinite(t.rMultiple));
  }
});

test("trend backtest flags windows that overlap the model's training data", async () => {
  const oos = await run({ days: 120 }); // starts 2025-09: after the test split began
  assert.equal(oos.settings.outOfSample, true);
  assert.ok(!verdict(oos).reasons.some(x => x.includes("training data")));

  const inSample = await run({ days: 400 }); // starts 2024-11: before the test split
  assert.equal(inSample.settings.outOfSample, false);
  assert.ok(verdict(inSample).reasons.some(x => x.includes("training data")));
});

test("trend backtest skips coins outside the model's universe", async () => {
  const r = await run({ symbols: ["BTCUSDT", "PEPEUSDT"] });
  assert.deepEqual(r.settings.symbols, ["BTCUSDT"]);
  assert.deepEqual(r.settings.skippedSymbols, ["PEPEUSDT"]);
  await assert.rejects(run({ symbols: ["PEPEUSDT"] }), /only trades/);
});

test("trend backtest refuses to run without a trained model", async () => {
  await assert.rejects(run({ model: null }), /npm run train/);
});

test("trend backtest only buys coins in that year's universe", async () => {
  // ETH joins the universe in 2026, so a window that ends on 2026-01-01 must not trade it
  const model = { ...MODEL, universe: undefined, universeByYear: { 2025: ["BTCUSDT"], 2026: ["BTCUSDT", "ETHUSDT"] } };
  const y2025 = await run({ model });
  assert.ok(y2025.trades.length > 0);
  assert.ok(y2025.trades.every(t => t.symbol === "BTCUSDT"));
  // A window reaching into 2026 may trade ETH, but only from 1 January 2026
  const into2026 = await run({ model, end: Date.UTC(2026, 3, 1), days: 200 });
  const eth = into2026.trades.filter(t => t.symbol === "ETHUSDT");
  assert.ok(eth.length > 0, "ETH should trade once it is in the universe");
  assert.ok(eth.every(t => Date.parse(t.openedAt) >= Date.UTC(2026, 0, 1)));
});

test("trend backtest uses the model's own risk and max positions unless the env overrides them", async () => {
  const model = { ...MODEL, riskPct: 0.5, maxOpen: 1 };
  const r = await run({ model });
  assert.equal(r.settings.riskPerTradePct, 0.5);
  assert.equal(r.settings.maxOpenPositions, 1);
  const o = await run({ model, env: { BOT_RISK_PER_TRADE: "2", BOT_MAX_OPEN_POSITIONS: "3" } });
  assert.equal(o.settings.riskPerTradePct, 2);
  assert.equal(o.settings.maxOpenPositions, 3);
});
