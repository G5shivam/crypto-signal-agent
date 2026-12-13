// ═══════════════════════════════════════════════════════════════
// Historical funding rates for Binance USDⓈ-M perpetual futures.
//
// Two jobs for the short strategy:
//   1. Honest costs: a short receives funding when the rate is positive and
//      pays it when negative, every 8 hours. The simulator books the real rates.
//   2. Honest eligibility: a coin can only be shorted once its perpetual
//      contract existed. The first funding record marks that date.
//
// Rates are cached in data/history/funding-<SYMBOL>.json and only new ones
// are fetched. Binance limits this endpoint (500 requests per 5 minutes),
// so requests are spaced out.
// ═══════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { resolve } from "path";

const FAPI = "https://fapi.binance.com";
const CACHE_DIR = resolve(process.env.BACKTEST_CACHE_DIR || "data/history");
const FIRST_PERP = Date.UTC(2019, 8, 1); // Binance futures launched in September 2019
const PAGE = 1000;
const SPACING_MS = 650;
const RECHECK_MISSING_MS = 30 * 86_400_000;

let lastRequest = 0;
async function fetchPage(perp, startTime) {
  const url = `${FAPI}/fapi/v1/fundingRate?symbol=${perp}&startTime=${startTime}&limit=${PAGE}`;
  for (let attempt = 1; ; attempt++) {
    const wait = lastRequest + SPACING_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastRequest = Date.now();
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (res.ok) return (await res.json()).map(r => [r.fundingTime, Number(r.fundingRate)]);
    if (res.status === 400) return null; // unknown contract
    if (attempt >= 5 || ![418, 429, 500, 502, 503, 504].includes(res.status)) throw new Error(`Binance funding ${perp}: HTTP ${res.status}`);
    await new Promise(r => setTimeout(r, Number(res.headers.get("retry-after")) * 1000 || 2000 * 2 ** attempt));
  }
}

/**
 * Funding history for the perpetual that tracks a spot symbol.
 * Low-priced coins trade as "1000X" contracts (1000PEPEUSDT); the rate is the same either way.
 * @returns {Promise<{perp: string|null, rows: [number, number][]}>} rows are [time, rate], oldest first
 */
export async function loadFunding(symbol, { end = Date.now() } = {}) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = resolve(CACHE_DIR, `funding-${symbol}.json`);
  let cached = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  if (cached && !cached.perp && Date.now() - cached.checkedAt < RECHECK_MISSING_MS) return { perp: null, rows: [] };

  let perp = cached?.perp ?? null, rows = cached?.rows ?? [];
  if (!perp) {
    for (const candidate of [symbol, `1000${symbol}`]) {
      const page = await fetchPage(candidate, FIRST_PERP);
      if (page?.length) { perp = candidate; rows = page; break; }
    }
    if (!perp) {
      writeFileSync(file, JSON.stringify({ perp: null, rows: [], checkedAt: Date.now() }));
      return { perp: null, rows: [] };
    }
  }
  let changed = !cached?.perp;
  // Funding settles every 8 hours (some contracts every 4), so nothing new can exist sooner than that
  while (rows.length && end - rows.at(-1)[0] > 4 * 3_600_000) {
    const page = await fetchPage(perp, rows.at(-1)[0] + 1);
    if (!page?.length) break;
    rows.push(...page);
    changed = true;
    if (page.length < PAGE) break;
  }
  if (changed) writeFileSync(file, JSON.stringify({ perp, rows, checkedAt: Date.now() }));
  return { perp, rows };
}

/** First index whose time is >= t (binary search). */
function lowerBound(rows, t) {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid][0] < t) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Lookup functions over funding histories.
 * @param {Record<string, [number, number][]>} bySymbol
 * @returns {{ sum(symbol, fromT, toT): number, hasPerp(symbol, t): boolean }}
 */
export function fundingIndex(bySymbol) {
  return {
    /** Sum of the rates charged at times in [fromT, toT]. */
    sum(symbol, fromT, toT) {
      const rows = bySymbol[symbol];
      if (!rows?.length) return 0;
      let total = 0;
      for (let i = lowerBound(rows, fromT); i < rows.length && rows[i][0] <= toT; i++) total += rows[i][1];
      return total;
    },
    /** Could this coin be shorted at time t? Yes once its contract had started and while it was still funded. */
    hasPerp(symbol, t) {
      const rows = bySymbol[symbol];
      return !!rows?.length && t >= rows[0][0] && t <= rows.at(-1)[0] + 9 * 3_600_000;
    },
  };
}

/** Loads funding for many coins and returns the index. */
export async function loadFundingIndex(symbols, { end = Date.now(), onProgress = () => {}, load = loadFunding } = {}) {
  const bySymbol = {};
  let n = 0;
  for (const s of symbols) {
    onProgress(`Funding history ${++n}/${symbols.length}: ${s}`);
    bySymbol[s] = (await load(s, { end })).rows;
  }
  return fundingIndex(bySymbol);
}
