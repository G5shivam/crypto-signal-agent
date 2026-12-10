import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calcRSI, ema, sma, calcMACD, calcBollingerBands, calcATR, calcVolume,
  calcSupportResistance, calcTrend, calcEMAs, calculateIndicators,
} from "../server/indicators.js";

const close = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `expected ${a} ≈ ${b} (±${tol})`);
const candle = (c, range = 2, volume = 100) => ({ open: c, high: c + range / 2, low: c - range / 2, close: c, volume });

test("RSI matches a hand-computed Wilder example", () => {
  // Classic 14-period dataset. Exact values: avg gain 0.23857, avg loss 0.1 → 70.464,
  // then Wilder smoothing → 66.250 (spreadsheets that round intermediates show ~70.5 / 66.3)
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00];
  const rsi = calcRSI(closes, 14);
  close(rsi.values[0], 70.464, 0.001);
  close(rsi.values[1], 66.250, 0.001);
});

test("RSI edge cases: only gains = 100, only losses = 0, flat = 50, too short = null", () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(calcRSI(up).value, 100);
  assert.equal(calcRSI(up).status, "OVERBOUGHT");
  assert.equal(calcRSI([...up].reverse()).value, 0);
  assert.equal(calcRSI(Array(30).fill(5)).value, 50);
  assert.equal(calcRSI([1, 2, 3]).value, null);
});

test("SMA and EMA", () => {
  assert.equal(sma([1, 2, 3, 4], 2), 3.5);
  // Seeded with SMA(1,2,3)=2, k=0.5 → 3, 4, ..., 9
  assert.equal(ema([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3), 9);
  assert.equal(ema(Array(50).fill(7), 20), 7);
  assert.equal(ema([1, 2], 5), null);
});

test("MACD is zero for a flat series and bullish for an accelerating rise", () => {
  const flat = calcMACD(Array(60).fill(10));
  assert.equal(flat.macd, 0);
  assert.equal(flat.histogram, 0);
  const rising = calcMACD(Array.from({ length: 60 }, (_, i) => 100 + i * i * 0.05));
  assert.ok(rising.macd > 0);
  assert.ok(rising.crossover.startsWith("BULLISH"));
  assert.equal(calcMACD([1, 2, 3]).macd, null);
});

test("Bollinger Bands: flat price gives zero width and middle position (no NaN)", () => {
  const bb = calcBollingerBands(Array(30).fill(10));
  assert.equal(bb.width, 0);
  assert.equal(bb.position, 50);
  const spread = calcBollingerBands([...Array(19).fill(10), 20]);
  assert.ok(spread.upper > spread.middle && spread.middle > spread.lower);
  assert.ok(spread.position > 80, "a spike up should sit near the upper band");
});

test("ATR equals the candle range when price is flat", () => {
  const atr = calcATR(Array.from({ length: 30 }, () => candle(100, 4)));
  close(atr.value, 4, 1e-9);
  close(atr.percent, 4, 1e-9);
});

test("Volume ratio compares the last candle to the average", () => {
  const ks = [...Array.from({ length: 19 }, () => candle(10, 1, 100)), candle(10, 1, 300)];
  const v = calcVolume(ks);
  close(v.ratio, 300 / 110, 1e-9);
  assert.equal(v.status, "HIGH");
});

test("Support/resistance: nearest levels are the closest ones, on the correct side", () => {
  // Strong cluster far below (lows at 80, many touches) and a single nearer low at 95
  const ks = [
    ...Array.from({ length: 10 }, () => ({ open: 85, high: 86, low: 80, close: 85, volume: 1 })),
    { open: 96, high: 97, low: 95, close: 96, volume: 1 },
    { open: 100, high: 110, low: 99, close: 100, volume: 1 },
    { open: 100, high: 101, low: 99.5, close: 100, volume: 1 },
  ];
  const sr = calcSupportResistance(ks);
  assert.ok(sr.nearestSupport < 100 && sr.nearestSupport >= 95, `support ${sr.nearestSupport}`);
  assert.ok(sr.nearestResistance > 100 && sr.nearestResistance <= 101.5, `resistance ${sr.nearestResistance}`);
  assert.ok(sr.support.every(l => l < 100));
  assert.ok(sr.resistance.every(l => l > 100));
});

test("Trend: long steady rise is a strong uptrend with golden cross", () => {
  const closes = Array.from({ length: 300 }, (_, i) => 100 + i);
  const trend = calcTrend(closes, calcEMAs(closes));
  assert.equal(trend.trend, "STRONG_UPTREND");
  assert.equal(trend.goldenCross, true);
  const down = [...closes].reverse();
  assert.equal(calcTrend(down, calcEMAs(down)).trend, "STRONG_DOWNTREND");
});

test("calculateIndicators returns finite numbers for realistic data", () => {
  let p = 100;
  const ks = Array.from({ length: 500 }, (_, i) => {
    p *= 1 + Math.sin(i / 7) * 0.01;
    return { open: p, high: p * 1.005, low: p * 0.995, close: p, volume: 100 + (i % 10) };
  });
  const ind = calculateIndicators(ks);
  for (const v of [ind.rsi.value, ind.macd.macd, ind.emas.ema200, ind.bollinger.position, ind.atr.value, ind.volume.ratio]) {
    assert.ok(Number.isFinite(v), `expected finite, got ${v}`);
  }
});
