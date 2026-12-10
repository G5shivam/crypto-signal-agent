// ═══════════════════════════════════════════════════════════════
// Shared market analysis — used by the /api/signal route and the bot
// ═══════════════════════════════════════════════════════════════

import { calculateIndicators, fetchKlines, fetchTickerStats } from "./indicators.js";
import { generateSignal, generateRuleBasedSignal } from "./tradingEngine.js";

export const TIMEFRAME_TO_INTERVAL = { "1m": "1m", "5m": "5m", "15m": "15m", "1H": "1h", "4H": "4h", "1D": "1d" };

/**
 * Fetches market data for a symbol, calculates indicators on the entry,
 * 4H and 1D timeframes, and produces a signal.
 *
 * useAI = true  → Claude (falls back to rules when no API key is set)
 * useAI = false → rule-based engine only (deterministic, free)
 */
export async function analyzeSymbol({ symbol, name, full, mode = "SPOT", timeframe = "1H", useAI = true }) {
  const interval = TIMEFRAME_TO_INTERVAL[timeframe] || "1m";

  const [klines, klines4h, klines1d, ticker] = await Promise.all([
    // EMA200 needs well over 200 candles to settle, so fetch enough history on every timeframe
    fetchKlines(symbol, interval, 500),
    fetchKlines(symbol, "4h", 300),
    fetchKlines(symbol, "1d", 300),
    fetchTickerStats(symbol),
  ]);

  const indicators = calculateIndicators(klines);
  const htfIndicators = calculateIndicators(klines4h);
  const dailyIndicators = calculateIndicators(klines1d);
  const currentPrice = klines[klines.length - 1]?.close;

  const data = {
    symbol, name: name || symbol, full: full || symbol, mode, timeframe, interval,
    currentPrice,
    ticker: ticker[0] || {},
    indicators,
    htfIndicators,
    dailyIndicators,
    klines: klines.slice(-20),
  };

  const signal = useAI ? await generateSignal(data) : generateRuleBasedSignal(data);
  return { signal, currentPrice, indicators, htfIndicators, dailyIndicators };
}
