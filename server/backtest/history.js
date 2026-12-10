// ═══════════════════════════════════════════════════════════════
// Historical candle downloader with an on-disk cache.
// Binance returns at most 1000 candles per request, so long ranges are
// fetched page by page. Closed candles never change, so once downloaded
// they're reused from data/history/ and only new candles are fetched.
// ═══════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { resolve } from "path";

const BINANCE = "https://api.binance.com";
const CACHE_DIR = resolve(process.env.BACKTEST_CACHE_DIR || "data/history");
const PAGE = 1000;

function toCandle(k) {
  return {
    time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4],
    volume: +k[5], closeTime: k[6], quoteVolume: +k[7], trades: k[8],
  };
}

async function fetchPage(symbol, interval, startTime) {
  const url = `${BINANCE}/api/v3/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&limit=${PAGE}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) return (await res.json()).map(toCandle);
    // Back off on rate limits (429/418) and transient errors
    if (attempt >= 5 || ![418, 429, 500, 502, 503, 504].includes(res.status)) {
      throw new Error(`Binance history ${symbol} ${interval}: HTTP ${res.status}`);
    }
    const wait = Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt;
    await new Promise(r => setTimeout(r, wait));
  }
}

/** Closed candles for symbol/interval whose open time falls in [start, end). */
export async function loadHistory(symbol, interval, start, end) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = resolve(CACHE_DIR, `${symbol}-${interval}.json`);
  // Cache format: { from, candles }. `from` is the earliest time we asked Binance for,
  // so coins listed after that date (e.g. SOL in 2020) aren't re-downloaded every run.
  let cached = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  if (Array.isArray(cached)) cached = { from: cached[0]?.time ?? Infinity, candles: cached }; // old format
  let candles = cached?.candles || [];
  let from = cached?.from ?? Infinity;

  // Cache doesn't reach back far enough: download from scratch (simplest correct option)
  if (from > start) { candles = []; from = start; }

  let next = candles.length ? candles.at(-1).time + 1 : start;
  let changed = false;
  while (next < end) {
    const page = await fetchPage(symbol, interval, next);
    if (!page.length) break;
    candles.push(...page);
    changed = true;
    next = page.at(-1).time + 1;
    if (page.length < PAGE) break;
  }

  // Never keep the still-forming candle: it would change after we cache it
  const now = Date.now();
  candles = candles.filter(c => c.closeTime < now);
  if (changed || !cached || cached.from !== from) writeFileSync(file, JSON.stringify({ from, candles }));

  return candles.filter(c => c.time >= start && c.time < end);
}
