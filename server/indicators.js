// ═══════════════════════════════════════════════════════════════
// Real Technical Indicators Engine — Calculates from Binance klines
// ═══════════════════════════════════════════════════════════════

const BINANCE_BASE = "https://api.binance.com";

// ─── Binance Data Fetchers ───
// Short-lived cache + request de-duplication: many dashboard users and the bot
// asking for the same candles share one Binance request, which keeps us well
// under Binance's rate limits. Every request has a timeout so nothing hangs.

const cache = new Map(); // url -> { expires, promise }
const MAX_CACHE_ENTRIES = 500;

async function binanceGet(path, ttlMs, label) {
  const url = BINANCE_BASE + path;
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.promise;

  const promise = (async () => {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(`Binance ${label}: ${res.status}${body.msg ? " " + body.msg : ""}`);
    }
    return res.json();
  })();
  cache.set(url, { expires: Date.now() + ttlMs, promise });
  promise.catch(() => cache.delete(url)); // never cache failures

  if (cache.size > MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key);
  }
  return promise;
}

// Shorter timeframes change faster, so cache them for less time
const KLINE_TTL = { "1m": 5_000, "5m": 15_000, "15m": 30_000 };

export async function fetchAllPrices() {
  const data = await binanceGet("/api/v3/ticker/price", 3_000, "prices");
  const map = {};
  for (const item of data) {
    map[item.symbol] = parseFloat(item.price);
  }
  return map;
}

export async function fetchTickerStats(symbol) {
  const path = symbol ? `/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}` : "/api/v3/ticker/24hr";
  const data = await binanceGet(path, 10_000, "ticker");
  const arr = Array.isArray(data) ? data : [data];
  return arr.map(t => ({
    symbol: t.symbol,
    priceChange: parseFloat(t.priceChange),
    priceChangePercent: parseFloat(t.priceChangePercent),
    highPrice: parseFloat(t.highPrice),
    lowPrice: parseFloat(t.lowPrice),
    volume: parseFloat(t.volume),
    quoteVolume: parseFloat(t.quoteVolume),
    openPrice: parseFloat(t.openPrice),
    lastPrice: parseFloat(t.lastPrice),
    count: t.count,
  }));
}

export async function fetchKlines(symbol, interval, limit = 200) {
  const path = `/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  const data = await binanceGet(path, KLINE_TTL[interval] ?? 60_000, `klines ${symbol} ${interval}`);
  return data.map(k => ({
    time: k[0],
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
    closeTime: k[6],
    quoteVolume: parseFloat(k[7]),
    trades: k[8],
  }));
}

// ─── Core Math Helpers ───

export function sma(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((s, v) => s + v, 0) / period;
}

export function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = sma(values.slice(0, period), period);
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
  }
  return e;
}

export function emaArray(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const result = [];
  let e = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  result.push(e);
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    result.push(e);
  }
  return result;
}

function stdDev(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean = slice.reduce((s, v) => s + v, 0) / period;
  const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period;
  return Math.sqrt(variance);
}

// ─── Technical Indicator Calculations ───

// Wilder's RSI: first value from simple averages, then Wilder smoothing
function rsiFromAverages(avgGain, avgLoss) {
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

export function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return { value: null, values: [], status: "UNKNOWN" };
  const gains = [];
  const losses = [];
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? -diff : 0);
  }

  let avgGain = gains.slice(0, period).reduce((s, v) => s + v, 0) / period;
  let avgLoss = losses.slice(0, period).reduce((s, v) => s + v, 0) / period;
  const rsiValues = [rsiFromAverages(avgGain, avgLoss)];

  for (let i = period; i < gains.length; i++) {
    avgGain = (avgGain * (period - 1) + gains[i]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    rsiValues.push(rsiFromAverages(avgGain, avgLoss));
  }

  const value = rsiValues[rsiValues.length - 1];
  return {
    value,
    values: rsiValues,
    status: value > 70 ? "OVERBOUGHT" : value < 30 ? "OVERSOLD" : "NEUTRAL",
  };
}

export function calcMACD(closes, fast = 12, slow = 26, signal = 9) {
  if (closes.length < slow + signal) return { macd: null, signal: null, histogram: null, crossover: "NONE" };
  const fastEma = emaArray(closes, fast);
  const slowEma = emaArray(closes, slow);

  const offset = slow - fast;
  const macdLine = [];
  for (let i = 0; i < slowEma.length; i++) {
    macdLine.push(fastEma[i + offset] - slowEma[i]);
  }

  const signalLine = emaArray(macdLine, signal);
  const sigOffset = macdLine.length - signalLine.length;
  const histogram = [];
  for (let i = 0; i < signalLine.length; i++) {
    histogram.push(macdLine[i + sigOffset] - signalLine[i]);
  }

  const lastMACD = macdLine[macdLine.length - 1];
  const lastSignal = signalLine[signalLine.length - 1];
  const lastHist = histogram[histogram.length - 1];
  const prevHist = histogram.length > 1 ? histogram[histogram.length - 2] : 0;

  let crossover = "NONE";
  if (lastHist > 0 && prevHist <= 0) crossover = "BULLISH_CROSS";
  else if (lastHist < 0 && prevHist >= 0) crossover = "BEARISH_CROSS";
  else if (lastHist > 0) crossover = "BULLISH";
  else crossover = "BEARISH";

  return {
    macd: lastMACD,
    signal: lastSignal,
    histogram: lastHist,
    crossover,
    increasing: lastHist > prevHist,
  };
}

export function calcEMAs(closes) {
  return {
    ema9: ema(closes, 9),
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
  };
}

export function calcBollingerBands(closes, period = 20, mult = 2) {
  if (closes.length < period) return { upper: null, middle: null, lower: null, width: null, position: null };
  const middle = sma(closes, period);
  const sd = stdDev(closes, period);
  const upper = middle + mult * sd;
  const lower = middle - mult * sd;
  const currentPrice = closes[closes.length - 1];
  const width = ((upper - lower) / middle) * 100;
  // Flat price → zero-width bands; treat price as sitting in the middle
  const position = upper === lower ? 50 : ((currentPrice - lower) / (upper - lower)) * 100;

  return { upper, middle, lower, width, position: Math.min(100, Math.max(0, position)) };
}

export function calcATR(klines, period = 14) {
  if (klines.length < period + 1) return { value: null, percent: null };
  const trs = [];
  for (let i = 1; i < klines.length; i++) {
    const high = klines[i].high;
    const low = klines[i].low;
    const prevClose = klines[i - 1].close;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  const lastPrice = klines[klines.length - 1].close;
  return { value: atr, percent: (atr / lastPrice) * 100 };
}

export function calcVolume(klines, period = 20) {
  const volumes = klines.map(k => k.volume);
  const avgVol = sma(volumes, period);
  const currentVol = volumes[volumes.length - 1];
  const ratio = avgVol ? currentVol / avgVol : 1;
  return {
    current: currentVol,
    average: avgVol,
    ratio,
    status: ratio > 1.5 ? "HIGH" : ratio > 1.0 ? "ABOVE_AVG" : ratio > 0.5 ? "NORMAL" : "LOW",
  };
}

export function calcSupportResistance(klines, lookback = 50) {
  const recent = klines.slice(-lookback);
  const highs = recent.map(k => k.high).sort((a, b) => b - a);
  const lows = recent.map(k => k.low).sort((a, b) => a - b);
  const currentPrice = klines[klines.length - 1].close;

  // Cluster nearby levels
  function cluster(levels, threshold = 0.005) {
    const clusters = [];
    const used = new Set();
    for (let i = 0; i < levels.length; i++) {
      if (used.has(i)) continue;
      let sum = levels[i];
      let count = 1;
      for (let j = i + 1; j < levels.length; j++) {
        if (used.has(j)) continue;
        if (Math.abs(levels[j] - levels[i]) / levels[i] < threshold) {
          sum += levels[j];
          count++;
          used.add(j);
        }
      }
      clusters.push({ level: sum / count, strength: count });
      used.add(i);
    }
    return clusters;
  }

  // Sorted by distance from price, so [0] really is the nearest level
  const byDistance = (a, b) => Math.abs(a.level - currentPrice) - Math.abs(b.level - currentPrice);
  const resistanceLevels = cluster(highs).filter(l => l.level > currentPrice).sort(byDistance).slice(0, 5);
  const supportLevels = cluster(lows).filter(l => l.level < currentPrice).sort(byDistance).slice(0, 5);

  return {
    resistance: resistanceLevels.map(l => l.level),
    support: supportLevels.map(l => l.level),
    nearestResistance: resistanceLevels[0]?.level || null,
    nearestSupport: supportLevels[0]?.level || null,
  };
}

export function calcTrend(closes, emas) {
  const price = closes[closes.length - 1];
  const { ema9, ema20, ema50, ema200 } = emas;

  let trend = "NEUTRAL";
  let strength = 0;

  if (ema50 && ema200) {
    if (ema50 > ema200 && price > ema50) { trend = "STRONG_UPTREND"; strength = 4; }
    else if (ema50 > ema200 && price > ema200) { trend = "UPTREND"; strength = 3; }
    else if (ema50 < ema200 && price < ema50) { trend = "STRONG_DOWNTREND"; strength = -4; }
    else if (ema50 < ema200 && price < ema200) { trend = "DOWNTREND"; strength = -3; }
    else { trend = "CONSOLIDATION"; strength = 0; }
  } else if (ema20) {
    if (price > ema20) { trend = "SHORT_UPTREND"; strength = 2; }
    else { trend = "SHORT_DOWNTREND"; strength = -2; }
  }

  let goldenCross = false;
  let deathCross = false;
  if (ema50 && ema200) {
    goldenCross = ema50 > ema200;
    deathCross = ema50 < ema200;
  }

  return { trend, strength, goldenCross, deathCross };
}

// ─── Master Calculation ───

export function calculateIndicators(klines) {
  const closes = klines.map(k => k.close);
  const emas = calcEMAs(closes);
  const rsi = calcRSI(closes, 14);
  const macd = calcMACD(closes, 12, 26, 9);
  const bollinger = calcBollingerBands(closes, 20, 2);
  const atr = calcATR(klines, 14);
  const volume = calcVolume(klines, 20);
  const sr = calcSupportResistance(klines, 50);
  const trend = calcTrend(closes, emas);

  return {
    rsi,
    macd,
    emas,
    bollinger,
    atr,
    volume,
    supportResistance: sr,
    trend,
  };
}
