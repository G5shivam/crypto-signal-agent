// ═══════════════════════════════════════════════════════════════
// Trend strategy v1 — long-only trend following on 4H candles.
//
// The idea (time-series momentum, the best-documented edge in crypto):
//   1. Only trade when the market is in an uptrend (regime filter):
//      the coin's DAILY close is above its daily EMA200 with EMA50 > EMA200,
//      and Bitcoin itself is above its daily EMA200 (alts follow BTC).
//   2. Enter on strength:
//      • BREAKOUT — 4H close above the highest high of the last N candles,
//        with a trending ADX and +DI > -DI, on at least average volume, or
//      • PULLBACK — in a 4H uptrend, price dipped to the EMA50 area and has
//        just reclaimed the EMA20.
//   3. Cut losers fast, let winners run:
//      initial stop = entry − stopAtr × ATR; then a trailing stop at
//      (highest high since entry − trailAtr × ATR), only ever moving up.
//      No fixed take-profit — the big trends pay for all the small losses.
//   4. Exit early if the daily regime breaks (daily close < daily EMA200).
// ═══════════════════════════════════════════════════════════════

import { lastClosedAt } from "./features.js";

export const DEFAULT_PARAMS = {
  breakoutLookback: 20, // 20 or 55 candles
  adxMin: 20,
  volMin: 1.0,
  usePullback: true,
  stopAtr: 2.0,
  trailAtr: 3.0,
  regimeExit: true,
  // Optional rules, off by default (v1 was trained without them)
  btcStrict: false,     // also require BTC's daily EMA50 > EMA200, not just price > EMA200
  partialAtR: null,     // e.g. 1.5 → sell partialFrac at +1.5R, stop on the rest to break-even
  partialFrac: 0.5,
  timeStopBars: null,   // e.g. 30 → exit dead trades still below +timeStopMinR after 30 candles
  timeStopMinR: 0.5,
};

/** Names of the model features, in order. All are scale-free so they work across coins. */
export const FEATURE_NAMES = [
  "adx", "rsi", "atrPct", "distEma50Atr", "distEma200Pct", "logVolRatio",
  "ret20", "ret120", "dailyTrendPct", "dailyEma50Slope", "btcTrendPct", "isBreakout", "breakoutAtr",
];

export function dailyRegime(d, t) {
  const j = lastClosedAt(d.candles, t);
  if (j < 0 || d.ema200[j] === null || d.ema50[j] === null) return null;
  return {
    j,
    up: d.close[j] > d.ema200[j] && d.ema50[j] > d.ema200[j],
    down: d.close[j] < d.ema200[j] && d.ema50[j] < d.ema200[j],
    above200: d.close[j] > d.ema200[j],
    trendPct: d.close[j] / d.ema200[j] - 1,
    ema50Slope: j >= 5 && d.ema50[j - 5] ? d.ema50[j] / d.ema50[j - 5] - 1 : 0,
  };
}

/**
 * Evaluates candle i of the 4H series `f` (just closed at time t).
 * d = the coin's daily features, btc = Bitcoin's daily features.
 * Returns { action: "BUY" | "EXIT" | "NONE", ... }.
 */
export function evaluate(i, f, d, btc, params = DEFAULT_PARAMS) {
  const t = f.candles[i].closeTime;
  const p = { ...DEFAULT_PARAMS, ...params };
  const coin = dailyRegime(d, t);
  const market = dailyRegime(btc, t);
  if (!coin || !market || f.ema200[i] === null || f.atr[i] === null || f.adx[i] === null || i < 120) {
    return { action: "NONE", reason: "warming up" };
  }

  const exit = p.regimeExit && !coin.above200;
  const marketOk = p.btcStrict ? market.up : market.above200;
  if (!coin.up || !marketOk) {
    return { action: exit ? "EXIT" : "NONE", reason: !marketOk ? (p.btcStrict ? "BTC not in a daily uptrend" : "BTC below daily EMA200") : "coin not in daily uptrend" };
  }

  const c = f.close[i], atr = f.atr[i];
  const don = p.breakoutLookback === 55 ? f.don55 : f.don20;
  const breakout = don.high[i] !== null && c > don.high[i] &&
    f.adx[i] >= p.adxMin && f.plusDI[i] > f.minusDI[i] && (f.volRatio[i] ?? 0) >= p.volMin;

  let pullback = false;
  if (p.usePullback && !breakout && f.ema50[i] > f.ema200[i] && c > f.ema200[i]) {
    const dipped = [i, i - 1, i - 2, i - 3].some(j => f.candles[j].low <= f.ema50[j] * 1.01);
    const reclaimed = c > f.ema20[i] && f.close[i - 1] <= f.ema20[i - 1];
    pullback = dipped && reclaimed && f.rsi[i] >= 40 && f.rsi[i] <= 65;
  }

  if (!breakout && !pullback) return { action: "NONE", reason: "no setup" };

  return {
    action: "BUY",
    setup: breakout ? "BREAKOUT" : "PULLBACK",
    price: c,
    atr,
    stopLoss: c - p.stopAtr * atr,
    trailAtr: p.trailAtr,
    features: [
      f.adx[i] / 100,
      f.rsi[i] / 100,
      atr / c,
      (c - f.ema50[i]) / atr,
      c / f.ema200[i] - 1,
      Math.log(Math.max(f.volRatio[i] ?? 1, 0.05)),
      c / f.close[i - 20] - 1,
      c / f.close[i - 120] - 1,
      coin.trendPct,
      coin.ema50Slope,
      market.trendPct,
      breakout ? 1 : 0,
      breakout ? (c - don.high[i]) / atr : 0,
    ],
  };
}

/**
 * Trailing stop update at the close of candle i (shared by research and the live bot).
 * Only ever raises the stop.
 */
export function trailStop(currentStop, highestSinceEntry, atr, trailAtr) {
  return Math.max(currentStop, highestSinceEntry - trailAtr * atr);
}
