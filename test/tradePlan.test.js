import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan, evaluateOutcome, summarize } from "../server/tradePlan.js";

const sig = (o = {}) => ({ signal: "BUY", confidence: 70, entry: 100, stopLoss: 95, takeProfit: 115, engine: "rule-based", ...o });
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test("long plan: targets, costs, size", () => {
  const p = buildPlan({ signal: sig(), timeframe: "1H", accountSize: 1000, riskPct: 1, now: 0 });
  assert.equal(p.side, "LONG");
  assert.equal(p.verdict, "TAKE");
  near(p.tp1, 107.5);        // halfway to a 3R target = 1.5R
  assert.equal(p.tp2, 115);
  near(p.costR, 0.06);       // 0.3% round trip on a 5-point stop
  near(p.rrTp2Net, 2.94);
  near(p.size.qty, 10 / 5.3, 1e-5); // $10 risk / (5 stop + 0.3 cost)
  assert.equal(p.size.capped, false);
  assert.equal(p.expiresAt, 48 * 3600e3);
});

test("small reward is skipped", () => {
  const p = buildPlan({ signal: sig({ takeProfit: 106 }), timeframe: "1H" });
  assert.equal(p.verdict, "SKIP");
  assert.match(p.notes[0], /Reward is too small/);
});

test("stop on the wrong side means no trade", () => {
  assert.equal(buildPlan({ signal: sig({ stopLoss: 101 }), timeframe: "1H" }).verdict, "SKIP");
  assert.equal(buildPlan({ signal: sig({ signal: "SELL", stopLoss: 95, takeProfit: 90 }), timeframe: "1H" }).verdict, "SKIP");
});

test("hold signal is NO TRADE", () => {
  const p = buildPlan({ signal: sig({ signal: "HOLD" }), timeframe: "1H" });
  assert.equal(p.side, "NONE");
  assert.equal(p.verdict, "NO TRADE");
});

test("short on spot is AVOID; futures short is tradable; low confidence is WATCH", () => {
  const short = { signal: "SELL", entry: 100, stopLoss: 105, takeProfit: 85 };
  const spot = buildPlan({ signal: sig({ ...short, confidence: 80 }), timeframe: "4H", mode: "SPOT" });
  assert.equal(spot.side, "SHORT");
  assert.equal(spot.verdict, "AVOID");
  assert.ok(spot.notes.some(n => /futures/.test(n)));
  const fut = buildPlan({ signal: sig({ ...short, confidence: 50 }), timeframe: "4H", mode: "FUTURES" });
  assert.equal(fut.verdict, "WATCH");
  near(fut.tp1, 92.5);
});

test("position is capped at account size on spot", () => {
  const p = buildPlan({ signal: sig({ stopLoss: 99.5, takeProfit: 103 }), timeframe: "1H", accountSize: 1000, riskPct: 1 });
  assert.equal(p.size.capped, true);
  near(p.size.notional, 1000);
  assert.ok(p.size.riskAmount < p.size.riskBudget);
});

const H = 3600e3;
const S = { side: "LONG", entry: 100, stop: 95, tp1: 107.5, tp2: 115, created_at: 0, expires_at: 48 * H };
const c = (i, low, high, close = (low + high) / 2) => ({ time: i * H, closeTime: (i + 1) * H - 1, low, high, close });
const COST = 0.06;

test("outcome: stopped", () => {
  const r = evaluateOutcome(S, [c(0, 99, 101), c(1, 94, 100)]);
  assert.equal(r.outcome, "stopped");
  near(r.resultR, -1 - COST);
});

test("outcome: TP1 then break-even", () => {
  const r = evaluateOutcome(S, [c(0, 99, 108), c(1, 99.9, 104), c(2, 99, 101)]);
  assert.equal(r.outcome, "tp1_then_breakeven");
  near(r.resultR, 0.75 - COST);
});

test("outcome: TP2", () => {
  const r = evaluateOutcome(S, [c(0, 99, 108), c(1, 104, 116)]);
  assert.equal(r.outcome, "tp2");
  near(r.resultR, 0.5 * 1.5 + 0.5 * 3 - COST);
});

test("outcome: candle touching stop and target counts as a loss", () => {
  assert.equal(evaluateOutcome(S, [c(0, 94, 116)]).outcome, "stopped");
});

test("outcome: still open before expiry, marked at close after", () => {
  assert.equal(evaluateOutcome(S, [c(0, 99, 101)], { now: H }), null);
  const r = evaluateOutcome(S, [c(0, 99, 101, 102)], { now: 49 * H });
  assert.equal(r.outcome, "expired");
  near(r.resultR, 0.4 - COST);
});

test("outcome: short side", () => {
  const short = { side: "SHORT", entry: 100, stop: 105, tp1: 92.5, tp2: 85, created_at: 0, expires_at: 48 * H };
  assert.equal(evaluateOutcome(short, [c(0, 92, 101), c(1, 84, 93)]).outcome, "tp2");
  assert.equal(evaluateOutcome(short, [c(0, 99, 106)]).outcome, "stopped");
});

test("summarize", () => {
  const s = summarize([2, -1, -1, 1]);
  assert.equal(s.trades, 4);
  assert.equal(s.winRate, 50);
  assert.equal(s.avgR, 0.25);
  assert.equal(s.profitFactor, 1.5);
  assert.equal(summarize([]).trades, 0);
});
