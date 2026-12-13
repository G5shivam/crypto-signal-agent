// ═══════════════════════════════════════════════════════════════
// Range strategy v1: buy dips in a market that is going sideways (spot, long only).
//
// Trend following loses a little on every false breakout when price chops
// in a range. This strategy is built for exactly those periods:
//
//   1. Only when the 4H market is NOT trending: ADX at or below adxMax.
//   2. Enter on a stretched dip: 4H close below the lower Bollinger band
//      (20-candle average − bandSd standard deviations) with RSI at or below rsiMax.
//   3. Take profit when price returns to the 20-candle average (the middle band).
//   4. Stop at entry − stopAtr × ATR, and give up after maxBars candles.
//
// regime "up" also requires the coin's daily close above its daily EMA200,
// so it never buys dips in a coin that is in a long-term downtrend;
// regime "any" has no daily filter.
// ═══════════════════════════════════════════════════════════════

import { dailyRegime } from "./trendStrategy.js";

export const RANGE_DEFAULTS = {
  bandSd: 2,
  rsiMax: 30,
  adxMax: 25,
  stopAtr: 2,
  maxBars: 30, // 5 days of 4H candles
  regime: "up", // "up" | "any"
};

export function evaluateRange(i, f, d, btc, params = RANGE_DEFAULTS) {
  const p = { ...RANGE_DEFAULTS, ...params };
  if (i < 120 || f.bbMid[i] === null || f.atr[i] === null || f.adx[i] === null || f.rsi[i] === null || !(f.atr[i] > 0)) {
    return { action: "NONE", reason: "warming up" };
  }
  if (p.regime === "up") {
    const coin = dailyRegime(d, f.candles[i].closeTime);
    if (!coin) return { action: "NONE", reason: "warming up" };
    if (!coin.above200) return { action: "NONE", reason: "coin below daily EMA200" };
  }
  const c = f.close[i], atr = f.atr[i];
  const lower = f.bbMid[i] - p.bandSd * f.bbSd[i];
  if (!(c < lower && f.rsi[i] <= p.rsiMax && f.adx[i] <= p.adxMax)) return { action: "NONE", reason: "no setup" };
  // Deeper dips (in ATRs below the band) are taken first when slots are limited
  return { action: "BUY", side: 1, setup: "RANGE_DIP", price: c, atr, rank: (lower - c) / atr, features: [f.adx[i] / 100] };
}

export function openRange(f, j, signal, p, costs) {
  const fill = f.candles[j].open * (1 + costs.slippage);
  const stop = fill - p.stopAtr * signal.atr;
  return { side: 1, entryIdx: j, fill, stop, initialStop: stop, exitNextOpen: null, partial: null };
}

/** Advances a range trade through candle j. Returns { price, reason } if it exits, else null. */
export function stepRange(pos, f, j, d, p, costs) {
  const k = f.candles[j];
  if (j > pos.entryIdx && pos.exitNextOpen) return { price: k.open * (1 - costs.slippage), reason: pos.exitNextOpen };
  if (j > pos.entryIdx && k.open <= pos.stop) return { price: k.open * (1 - costs.slippage), reason: "STOP_GAP" };
  // Worst case inside a candle: the low (stop) comes before the high (target)
  if (k.low <= pos.stop) return { price: pos.stop * (1 - costs.slippage), reason: "STOP_LOSS" };
  // The target is the middle band as it stood when this candle opened (no peeking at this candle's close)
  const target = j > 0 ? f.bbMid[j - 1] : null;
  if (target !== null && k.high >= target) return { price: Math.max(target, k.open) * (1 - costs.slippage), reason: "TARGET" };
  if (j - pos.entryIdx + 1 >= p.maxBars) pos.exitNextOpen = "TIME_STOP";
  return null;
}

export const RANGE_STRATEGY = { kind: "range", defaults: RANGE_DEFAULTS, entryAction: "BUY", evaluate: evaluateRange, open: openRange, step: stepRange };
