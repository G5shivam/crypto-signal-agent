// ═══════════════════════════════════════════════════════════════
// Live evaluation of trend strategy v1 — the same features, rules and
// model as the research pipeline, applied to the latest CLOSED candles.
// ═══════════════════════════════════════════════════════════════

import { fetchKlines } from "../indicators.js";
import { computeFeatures } from "./features.js";
import { evaluate, DEFAULT_PARAMS } from "./trendStrategy.js";
import { predict, loadTrendModel } from "./model.js";

/** Drops the still-forming candle: research only ever saw closed candles. */
async function closedKlines(symbol, interval, limit) {
  const k = await fetchKlines(symbol, interval, limit);
  const now = Date.now();
  return k.filter(c => c.closeTime < now);
}

/**
 * Returns the strategy's view of the last closed 4H candle for `symbol`:
 *   { candleCloseTime, action, signal?, atr, highsSince(t), dailyBelowEma200, model }
 */
export async function analyzeTrend(symbol) {
  const model = loadTrendModel();
  const params = { ...DEFAULT_PARAMS, ...(model?.params || {}) };
  const [h4, d1, btc1] = await Promise.all([
    closedKlines(symbol, "4h", 600),
    closedKlines(symbol, "1d", 400),
    symbol === "BTCUSDT" ? null : closedKlines("BTCUSDT", "1d", 400),
  ]);
  const f = computeFeatures(h4);
  const d = computeFeatures(d1);
  const btc = btc1 ? computeFeatures(btc1) : d;
  const i = h4.length - 1;
  const result = evaluate(i, f, d, btc, params);
  const dj = d.candles.length - 1;

  const view = {
    candleCloseTime: h4[i].closeTime,
    action: result.action,
    reason: result.reason,
    atr: f.atr[i],
    trailAtr: params.trailAtr,
    regimeExit: params.regimeExit && d.ema200[dj] !== null && d.close[dj] < d.ema200[dj],
    /** Highest high of closed 4H candles that opened after time t. */
    highestSince: t => Math.max(...h4.filter(c => c.time >= t).map(c => c.high), -Infinity),
  };

  if (result.action === "BUY") {
    const prob = model ? predict(model, result.features) : null;
    view.signal = {
      signal: "BUY",
      setup: result.setup,
      confidence: prob === null ? 50 : Math.round(prob * 100),
      entry: result.price,
      stopLoss: result.stopLoss,
      takeProfit: null,       // no fixed target: exits by trailing stop
      trailing: true,
      trailAtr: params.trailAtr,
      atr: result.atr,
      // The model's own threshold (chosen on validation data) replaces BOT_MIN_CONFIDENCE
      minConfidence: model?.useModelFilter ? Math.round(model.threshold * 100) : 0,
      reason: `${result.setup === "BREAKOUT" ? `Breakout above the ${params.breakoutLookback}-candle high` : "Pullback to EMA50 then EMA20 reclaim"} in a daily uptrend with BTC above its daily EMA200.` +
        (prob === null ? " No trained model found — confidence unavailable."
          : model.useModelFilter ? ` Model win probability ${Math.round(prob * 100)}% (historical base rate ~${Math.round((model.metrics?.validation?.winRatePct ?? 35))}%).`
          : ` Model score ${Math.round(prob * 100)}% is informational only: it showed no skill on validation data, so it does not filter trades.`),
      engine: model ? model.name : "trend-rules",
    };
  }
  return view;
}
