#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
// Point-in-time coin universe, with no hindsight.
//
// For each calendar year Y, the universe is the top N coins by Binance
// USDT quote volume during year Y−1. That is what a trader could have
// known on 1 January of year Y. It includes coins that later collapsed or
// were delisted (Binance still serves their candles), so backtests are not
// flattered by only testing today's survivors.
//
// Excluded: stablecoins and other pegged assets (listed below, plus an
// automatic check for prices that barely move), wrapped/staked copies of
// other coins, and leveraged tokens.
//
// Usage: node server/research/universe.js [--top 20]   (prints each year's list)
// ═══════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { resolve } from "path";
import { fileURLToPath } from "url";

const BINANCE = "https://api.binance.com";
const CACHE = resolve(process.env.BACKTEST_CACHE_DIR || "data/history", "universe-monthly.json");
const CACHE_HOURS = 24;

const PEGGED = new Set([
  "USDC", "BUSD", "TUSD", "PAX", "USDP", "DAI", "FDUSD", "USDS", "USDSB", "SUSD", "UST", "USTC", "USD1", "XUSD", "BFUSD", "USDE", "RLUSD", "PYUSD",
  "EUR", "EURI", "AEUR", "GBP", "AUD", "BRL", "TRY", "RUB", "PAXG",
  "WBTC", "WBETH", "BETH", "BNSOL", "WETH",
]);
const LEVERAGED = /^.+(UP|DOWN)$|^(.*)(BULL|BEAR)$/;
// Real coins whose names happen to end like a leveraged token
const NOT_LEVERAGED = new Set(["JUP", "SUPER", "SYRUP"]);

export function isExcluded(base) {
  return PEGGED.has(base) || (LEVERAGED.test(base) && !NOT_LEVERAGED.has(base));
}

/**
 * Pure ranking step.
 * @param {Record<string, {base: string, years: Record<number, {quoteVolume: number, high: number, low: number, months: number}>}>} volumes
 * @returns {Record<number, string[]>} year → symbols tradable that year (ranked on the year before)
 */
export function rankUniverse(volumes, { topN = 20, fromYear = 2019, toYear = new Date().getUTCFullYear() } = {}) {
  const out = {};
  for (let year = fromYear; year <= toYear; year++) {
    const ranked = [];
    for (const [symbol, v] of Object.entries(volumes)) {
      const prev = v.years[year - 1];
      if (!prev || !(prev.quoteVolume > 0) || isExcluded(v.base)) continue;
      // Anything that stayed within ±10% for at least half a year is pegged to something
      if (prev.months >= 6 && prev.high / prev.low < 1.2) continue;
      ranked.push([symbol, prev.quoteVolume]);
    }
    ranked.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    out[year] = ranked.slice(0, topN).map(r => r[0]);
  }
  return out;
}

async function getJson(url) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (res.ok) return res.json();
    if (attempt >= 5 || ![418, 429, 500, 502, 503, 504].includes(res.status)) throw new Error(`Binance ${res.status} for ${url}`);
    await new Promise(r => setTimeout(r, Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt));
  }
}

/** Yearly USDT quote volume and price range for every USDT pair Binance has ever listed. */
export async function loadYearlyVolumes({ onProgress = () => {} } = {}) {
  if (existsSync(CACHE)) {
    const c = JSON.parse(readFileSync(CACHE, "utf8"));
    if (Date.now() - c.fetchedAt < CACHE_HOURS * 3_600_000) return c.volumes;
  }
  onProgress("Ranking every Binance USDT pair by yearly volume (about a minute, cached for a day)...");
  const info = await getJson(`${BINANCE}/api/v3/exchangeInfo`);
  const pairs = info.symbols.filter(s => s.quoteAsset === "USDT" && (s.isSpotTradingAllowed || s.status !== "TRADING"));
  const volumes = {};
  let next = 0;
  const worker = async () => {
    while (next < pairs.length) {
      const p = pairs[next++];
      const months = await getJson(`${BINANCE}/api/v3/klines?symbol=${p.symbol}&interval=1M&limit=1000`);
      const years = {};
      for (const k of months) {
        const y = new Date(k[0]).getUTCFullYear();
        const e = (years[y] ||= { quoteVolume: 0, high: -Infinity, low: Infinity, months: 0 });
        e.quoteVolume += +k[7];
        e.high = Math.max(e.high, +k[2]);
        e.low = Math.min(e.low, +k[3]);
        e.months++;
      }
      volumes[p.symbol] = { base: p.baseAsset, years };
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  mkdirSync(resolve(CACHE, ".."), { recursive: true });
  writeFileSync(CACHE, JSON.stringify({ fetchedAt: Date.now(), volumes }));
  return volumes;
}

/** year → symbols. The year's list only uses data from before that year began. */
export async function buildUniverse(opts = {}) {
  return rankUniverse(await loadYearlyVolumes(opts), opts);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--top");
  const topN = i > 0 ? Number(process.argv[i + 1]) : 20;
  const u = await buildUniverse({ topN, onProgress: m => console.log(m) });
  for (const [year, list] of Object.entries(u)) console.log(`${year} (${list.length}): ${list.map(s => s.replace(/USDT$/, "")).join(" ")}`);
}
