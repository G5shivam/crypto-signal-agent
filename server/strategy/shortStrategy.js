// ═══════════════════════════════════════════════════════════════
// Short strategy v1: the mirror image of the trend strategy, for falling markets.
// Traded as a perpetual future at 1× (no leverage): the position size never
// exceeds the cash behind it.
//
//   1. Only short in a downtrend: the coin's DAILY close is below its daily
//      EMA200 with EMA50 < EMA200, and Bitcoin is below its daily EMA200.
//   2. Enter on weakness: 4H close below the lowest low of the last N candles,
//      with a trending ADX, −DI > +DI and at least average volume.
//   3. Stop above the entry: entry + stopAtr × ATR. Then a trailing stop at
//      (lowest low since entry + trailAtr × ATR), only ever moving down.
//   4. Exit early if the daily regime breaks (daily close > daily EMA200).
//
// A short loses when price rises, and price can rise without limit, so the
// stop is not optional and gaps through it are filled at the open.
// Funding is paid or received every 8 hours while the position is open; the
// simulator books the real historical rates.
// ═══════════════════════════════════════════════════════════════

import { lastClosedAt } from "./features.js";
import { dailyRegime } from "./trendStrategy.js";

export const SHORT_DEFAULTS = {
  breakoutLookback: 20, // 20 or 55 candles
  adxMin: 20,
  volMin: 1.0,
  stopAtr: 2.0,
  trailAtr: 3.0,
  regimeExit: true,
};

export function evaluateShort(i, f, d, btc, params = SHORT_DEFAULTS) {
  const p = { ...SHORT_DEFAULTS, ...params };
  const t = f.candles[i].closeTime;
  const coin = dailyRegime(d, t);
  const market = dailyRegime(btc, t);
  if (!coin || !market || f.ema200[i] === null || f.atr[i] === null || f.adx[i] === null || i < 120) {
    return { action: "NONE", reason: "warming up" };
  }
  if (!coin.down || market.above200) {
    return { action: "NONE", reason: market.above200 ? "BTC above daily EMA200" : "coin not in daily downtrend" };
  }
  const c = f.close[i], atr = f.atr[i];
  const don = p.breakoutLookback === 55 ? f.don55 : f.don20;
  const breakdown = don.low[i] !== null && c < don.low[i] &&
    f.adx[i] >= p.adxMin && f.minusDI[i] > f.plusDI[i] && (f.volRatio[i] ?? 0) >= p.volMin;
  if (!breakdown) return { action: "NONE", reason: "no setup" };
  return { action: "SHORT", side: -1, setup: "BREAKDOWN", price: c, atr, rank: f.adx[i] / 100, features: [f.adx[i] / 100] };
}

export function openShort(f, j, signal, p, costs) {
  // Selling to open: slippage works against us, so the fill is slightly lower
  const fill = f.candles[j].open * (1 - costs.slippage);
  const stop = fill + p.stopAtr * signal.atr;
  return { side: -1, entryIdx: j, fill, stop, initialStop: stop, lowest: f.candles[j].open, exitNextOpen: null, fundingPerUnit: 0 };
}

/** Advances a short through candle j. Returns { price, reason } if it is bought back, else null. */
export function stepShort(pos, f, j, d, p, costs) {
  const k = f.candles[j];
  if (j > pos.entryIdx && pos.exitNextOpen) return { price: k.open * (1 + costs.slippage), reason: pos.exitNextOpen };
  if (j > pos.entryIdx && k.open >= pos.stop) return { price: k.open * (1 + costs.slippage), reason: "STOP_GAP" };
  // Worst case inside a candle for a short: the high comes before the low
  if (k.high >= pos.stop) {
    return { price: pos.stop * (1 + costs.slippage), reason: pos.stop < pos.initialStop ? "TRAILING_STOP" : "STOP_LOSS" };
  }
  pos.lowest = Math.min(pos.lowest, k.low);
  if (f.atr[j] !== null) pos.stop = Math.min(pos.stop, pos.lowest + p.trailAtr * f.atr[j]);
  if (p.regimeExit) {
    const dj = lastClosedAt(d.candles, k.closeTime);
    if (dj >= 0 && d.ema200[dj] !== null && d.close[dj] > d.ema200[dj]) pos.exitNextOpen = "REGIME_EXIT";
  }
  return null;
}

/** Net R of a short: price fall minus fees, plus funding received (or minus funding paid). */
export function rShort(pos, exitPrice, costs) {
  return (pos.fill * (1 - costs.fee) - exitPrice * (1 + costs.fee) + (pos.fundingPerUnit || 0)) / (pos.initialStop - pos.fill);
}

export const SHORT_STRATEGY = { kind: "short", defaults: SHORT_DEFAULTS, entryAction: "SHORT", evaluate: evaluateShort, open: openShort, step: stepShort, r: rShort };
