import { test } from "node:test";
import assert from "node:assert/strict";
import { generateRuleBasedSignal } from "../server/tradingEngine.js";
import { calculateIndicators } from "../server/indicators.js";

function series(n, fn) {
  return Array.from({ length: n }, (_, i) => {
    const c = fn(i);
    return { open: c, high: c * 1.004, low: c * 0.996, close: c, volume: 100 };
  });
}

function signalFor(klines, mode = "SWING") {
  const ind = calculateIndicators(klines);
  return generateRuleBasedSignal({
    currentPrice: klines.at(-1).close, mode, ticker: {},
    indicators: ind, htfIndicators: ind, dailyIndicators: ind,
  });
}

test("rule engine: levels are on the correct side for BUY and SELL", () => {
  for (const ks of [series(500, i => 100 + i * 0.2), series(500, i => 300 - i * 0.2)]) {
    const s = signalFor(ks);
    if (s.signal === "BUY") assert.ok(s.stopLoss < s.entry && s.takeProfit > s.entry, JSON.stringify(s));
    if (s.signal === "SELL") assert.ok(s.stopLoss > s.entry && s.takeProfit < s.entry, JSON.stringify(s));
    assert.ok(s.confidence >= 0 && s.confidence <= 100);
  }
});

test("rule engine: cheap coins keep their price precision", () => {
  const s = signalFor(series(500, i => 0.5 + Math.sin(i / 9) * 0.02));
  assert.notEqual(s.stopLoss, s.entry, "stop must not collapse onto entry");
  assert.ok(String(s.entry).replace(/^0\./, "").length >= 3, `entry ${s.entry} lost precision`);
});
