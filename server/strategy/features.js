// ═══════════════════════════════════════════════════════════════
// Causal indicator series.
// Every value at index i uses ONLY candles 0..i — never the future.
// The same code runs in research (whole history at once) and live
// (the latest window), so backtests and the bot see identical numbers.
// ═══════════════════════════════════════════════════════════════

export function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let e = 0;
  for (let i = 0; i < period; i++) e += values[i];
  e /= period;
  out[period - 1] = e;
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

/** Wilder's smoothing (used by RSI, ATR, ADX). */
function wilder(values, period, startAt = 0) {
  const out = new Array(values.length).fill(null);
  if (values.length < startAt + period) return out;
  let s = 0;
  for (let i = startAt; i < startAt + period; i++) s += values[i];
  s /= period;
  out[startAt + period - 1] = s;
  for (let i = startAt + period; i < values.length; i++) {
    s = (s * (period - 1) + values[i]) / period;
    out[i] = s;
  }
  return out;
}

export function atrSeries(k, period = 14) {
  const tr = k.map((c, i) => i === 0 ? c.high - c.low
    : Math.max(c.high - c.low, Math.abs(c.high - k[i - 1].close), Math.abs(c.low - k[i - 1].close)));
  return wilder(tr, period, 1);
}

export function rsiSeries(closes, period = 14) {
  const gains = [0], losses = [0];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gains.push(Math.max(d, 0));
    losses.push(Math.max(-d, 0));
  }
  const ag = wilder(gains, period, 1), al = wilder(losses, period, 1);
  return ag.map((g, i) => g === null ? null : al[i] === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / al[i]));
}

/** ADX: how strong the trend is (not its direction). >20-25 = trending. */
export function adxSeries(k, period = 14) {
  const n = k.length;
  const plusDM = new Array(n).fill(0), minusDM = new Array(n).fill(0), tr = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = k[i].high - k[i - 1].high, down = k[i - 1].low - k[i].low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(k[i].high - k[i].low, Math.abs(k[i].high - k[i - 1].close), Math.abs(k[i].low - k[i - 1].close));
  }
  const sTR = wilder(tr, period, 1), sP = wilder(plusDM, period, 1), sM = wilder(minusDM, period, 1);
  const dx = new Array(n).fill(null), plusDI = new Array(n).fill(null), minusDI = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (sTR[i] === null || sTR[i] === 0) continue;
    plusDI[i] = (100 * sP[i]) / sTR[i];
    minusDI[i] = (100 * sM[i]) / sTR[i];
    const sum = plusDI[i] + minusDI[i];
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(plusDI[i] - minusDI[i])) / sum;
  }
  const firstDx = dx.findIndex(v => v !== null);
  const adx = firstDx < 0 ? new Array(n).fill(null) : wilder(dx.map(v => v ?? 0), period, firstDx);
  return { adx, plusDI, minusDI };
}

/** Highest high / lowest low of the PREVIOUS n candles (excludes the current one). */
export function donchian(k, n) {
  const high = new Array(k.length).fill(null), low = new Array(k.length).fill(null);
  for (let i = n; i < k.length; i++) {
    let h = -Infinity, l = Infinity;
    for (let j = i - n; j < i; j++) { if (k[j].high > h) h = k[j].high; if (k[j].low < l) l = k[j].low; }
    high[i] = h;
    low[i] = l;
  }
  return { high, low };
}

/** Last candle volume vs the average of the previous n. */
export function volumeRatioSeries(k, n = 20) {
  const out = new Array(k.length).fill(null);
  let sum = 0;
  for (let i = 0; i < k.length; i++) {
    if (i >= n) out[i] = sum > 0 ? k[i].volume / (sum / n) : null;
    sum += k[i].volume;
    if (i >= n) sum -= k[i - n].volume;
  }
  return out;
}

/** Bollinger basis: simple moving average and standard deviation of the last n closes (including the current one). */
export function bollingerSeries(closes, n = 20) {
  const mid = new Array(closes.length).fill(null), sd = new Array(closes.length).fill(null);
  let sum = 0, sumSq = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    sumSq += closes[i] ** 2;
    if (i >= n) { sum -= closes[i - n]; sumSq -= closes[i - n] ** 2; }
    if (i >= n - 1) {
      mid[i] = sum / n;
      sd[i] = Math.sqrt(Math.max(0, sumSq / n - mid[i] ** 2));
    }
  }
  return { mid, sd };
}

/** All series the strategy needs, for one candle history. */
export function computeFeatures(k) {
  const close = k.map(c => c.close);
  const { adx, plusDI, minusDI } = adxSeries(k, 14);
  const bb = bollingerSeries(close, 20);
  return {
    bbMid: bb.mid,
    bbSd: bb.sd,
    candles: k,
    close,
    ema20: emaSeries(close, 20),
    ema50: emaSeries(close, 50),
    ema200: emaSeries(close, 200),
    atr: atrSeries(k, 14),
    rsi: rsiSeries(close, 14),
    adx, plusDI, minusDI,
    don20: donchian(k, 20),
    don55: donchian(k, 55),
    volRatio: volumeRatioSeries(k, 20),
  };
}

/** Index of the last candle in `candles` that had closed by time t (binary search). */
export function lastClosedAt(candles, t) {
  let lo = 0, hi = candles.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].closeTime <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
