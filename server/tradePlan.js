// ═══════════════════════════════════════════════════════════════
// Trade plans — turns a raw signal into something a trader can act on:
// entry + "don't chase" limit, stop, two targets, position size, costs, verdict.
//
// Desk rules encoded here:
//   • No stop, no trade. A stop on the wrong side of entry = no trade.
//   • Reward must be worth it: target 2 must pay ≥ 1.5R after fees, else SKIP.
//   • Take half at target 1, move the stop to break-even, let the rest run to target 2.
//   • Size from risk, not conviction: risk a fixed % of the account per trade.
//   • Spot account: no leverage, so position value is capped at the account size.
// ═══════════════════════════════════════════════════════════════

export const COSTS = { feePct: 0.1, slippagePct: 0.05 }; // per side, in %
export const TIMEFRAME_MS = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "1H": 3600e3, "4H": 14400e3, "1D": 86400e3 };
const ENTRY_VALID_CANDLES = 6;   // a plan is stale after this many candles
const TRADE_HORIZON_CANDLES = 48; // journal grades the trade within this window

const round = (n, p = 8) => (Number.isFinite(n) ? Number(n.toPrecision(p)) : null);

/** Round-trip cost (fees + slippage, both sides) as a fraction of price */
export function roundTripCost(costs = COSTS) {
  return (2 * (costs.feePct + costs.slippagePct)) / 100;
}

export function buildPlan({ signal, timeframe, mode = "SPOT", accountSize = 1000, riskPct = 1, now = Date.now(), costs = COSTS }) {
  const tfMs = TIMEFRAME_MS[timeframe] || TIMEFRAME_MS["1H"];
  const base = {
    engine: signal.engine || "ai",
    confidence: Number.isFinite(signal.confidence) ? signal.confidence : null,
    reason: signal.reason || "",
    warning: signal.warning || "",
    timeframe,
    mode,
    createdAt: now,
    validUntil: now + ENTRY_VALID_CANDLES * tfMs,
    expiresAt: now + TRADE_HORIZON_CANDLES * tfMs,
  };
  const entry = Number(signal.entry);
  if (!Number.isFinite(entry) || entry <= 0) return { ...base, side: "NONE", verdict: "SKIP", entry: null, notes: ["Signal had no valid entry price."] };

  const side = signal.signal === "BUY" ? "LONG" : signal.signal === "SELL" ? "SHORT" : "NONE";
  if (side === "NONE") {
    return { ...base, side, verdict: "NO TRADE", entry, notes: ["No edge right now. Waiting is a position too."] };
  }

  const dir = side === "LONG" ? 1 : -1;
  const stop = Number(signal.stopLoss);
  const target = Number(signal.takeProfit);
  const notes = [];

  const risk = (entry - stop) * dir; // price distance to stop, positive when valid
  if (!Number.isFinite(stop) || risk <= 0) {
    return { ...base, side, verdict: "SKIP", entry, notes: ["Stop-loss is missing or on the wrong side of entry."] };
  }
  const reward = (target - entry) * dir;
  if (!Number.isFinite(target) || reward <= 0) {
    return { ...base, side, verdict: "SKIP", entry, stop, notes: ["Target is missing or on the wrong side of entry."] };
  }

  const stopPct = (risk / entry) * 100;
  const costPerUnit = entry * roundTripCost(costs);
  const costR = costPerUnit / risk;
  const rrGross = reward / risk;
  const rr2Net = rrGross - costR;
  const tp1R = Math.max(1, rrGross / 2);
  const tp1 = entry + dir * tp1R * risk;
  const tp2 = target;
  const chaseLimit = entry + dir * 0.25 * risk;
  // Blended result if the plan works: half at TP1, half at TP2
  const blendedNetR = 0.5 * tp1R + 0.5 * rrGross - costR;

  if (stopPct < 0.15) notes.push(`Stop is only ${stopPct.toFixed(2)}% away — normal noise can hit it.`);
  if (stopPct > 15) notes.push(`Stop is ${stopPct.toFixed(1)}% away — very wide; size will be small.`);
  if (costR > 0.25) notes.push(`Fees and slippage eat ${costR.toFixed(2)}R of each trade on this timeframe.`);
  if (side === "SHORT" && mode !== "FUTURES") notes.push("Bearish setup. On spot: don't buy, and consider selling what you hold. Shorting needs a futures account.");

  // Position size from risk
  const riskBudget = (accountSize * riskPct) / 100;
  let qty = riskBudget / (risk + costPerUnit);
  let notional = qty * entry;
  let capped = false;
  if (notional > accountSize) {
    capped = true;
    qty = accountSize / entry;
    notional = accountSize;
    notes.push("Position capped at your full account size (no leverage on spot), so you risk less than your setting.");
  }
  const riskAmount = qty * (risk + costPerUnit);

  let verdict;
  if (side === "SHORT" && mode !== "FUTURES") {
    // Can't short on spot: the useful call is "don't buy / sell what you hold"
    verdict = "AVOID";
  } else if (rr2Net < 1.5) {
    verdict = "SKIP";
    notes.unshift(`Reward is too small: target pays ${rr2Net.toFixed(2)}R after costs (need ≥ 1.5R).`);
  } else if ((base.confidence ?? 0) >= 60 && rr2Net >= 2) {
    verdict = "TAKE";
  } else {
    verdict = "WATCH";
    notes.unshift("Setup is valid but not strong. Wait for confirmation or trade smaller.");
  }

  return {
    ...base,
    side,
    verdict,
    entry: round(entry),
    chaseLimit: round(chaseLimit),
    stop: round(stop),
    tp1: round(tp1),
    tp2: round(tp2),
    stopPct: round(stopPct, 4),
    rrTp1: round(tp1R, 3),
    rrTp2: round(rrGross, 3),
    rrTp2Net: round(rr2Net, 3),
    blendedNetR: round(blendedNetR, 3),
    costR: round(costR, 3),
    size: { qty: round(qty, 6), notional: round(notional, 6), riskAmount: round(riskAmount, 6), riskBudget: round(riskBudget, 6), capped },
    notes,
  };
}

/**
 * Grades a logged signal against the candles that came after it.
 * Plan: enter at `entry` when logged; take half at TP1 and move stop to
 * break-even; rest runs to TP2; anything open at expiry is closed at market.
 * If a candle touches both the stop and a target, we assume the stop hit first.
 *
 * Returns null while the trade is still open, else { outcome, resultR, closedAt }.
 */
export function evaluateOutcome(sig, candles, { now = Date.now(), costs = COSTS } = {}) {
  if (sig.side !== "LONG" && sig.side !== "SHORT") return { outcome: "no_trade", resultR: 0, closedAt: sig.created_at };
  const dir = sig.side === "LONG" ? 1 : -1;
  const risk = (sig.entry - sig.stop) * dir;
  if (!(risk > 0)) return { outcome: "invalid", resultR: 0, closedAt: sig.created_at };
  const costR = (sig.entry * roundTripCost(costs)) / risk;
  const r = price => ((price - sig.entry) * dir) / risk;
  const tp1R = r(sig.tp1);
  const tp2R = r(sig.tp2);

  let stop = sig.stop;
  let tp1Hit = false;
  let last = null;
  for (const c of candles) {
    if (c.time < sig.created_at) continue; // only candles that opened after the signal
    if (c.time > sig.expires_at) break;
    last = c;
    const adverse = dir === 1 ? c.low <= stop : c.high >= stop;
    const fav = p => (dir === 1 ? c.high >= p : c.low <= p);
    if (adverse) {
      // Conservative: stop first when a candle touches both
      const res = tp1Hit ? 0.5 * tp1R + 0.5 * r(stop) : r(stop);
      return { outcome: tp1Hit ? "tp1_then_breakeven" : "stopped", resultR: round(res - costR, 4), closedAt: c.closeTime };
    }
    if (!tp1Hit && fav(sig.tp1)) {
      tp1Hit = true;
      stop = sig.entry; // break-even for the remaining half
    }
    if (tp1Hit && fav(sig.tp2)) {
      return { outcome: "tp2", resultR: round(0.5 * tp1R + 0.5 * tp2R - costR, 4), closedAt: c.closeTime };
    }
  }
  if (now < sig.expires_at) return null; // still running
  if (!last) return { outcome: "expired", resultR: 0, closedAt: sig.expires_at };
  const exitR = r(last.close);
  const res = tp1Hit ? 0.5 * tp1R + 0.5 * exitR : exitR;
  return { outcome: "expired", resultR: round(res - costR, 4), closedAt: last.closeTime };
}

/** Track-record numbers for a set of closed trades (result_r in R units) */
export function summarize(results) {
  const rs = results.filter(Number.isFinite);
  const n = rs.length;
  if (!n) return { trades: 0, winRate: null, avgR: null, totalR: 0, profitFactor: null };
  const wins = rs.filter(x => x > 0);
  const grossWin = wins.reduce((a, b) => a + b, 0);
  const grossLoss = -rs.filter(x => x < 0).reduce((a, b) => a + b, 0);
  const total = rs.reduce((a, b) => a + b, 0);
  return {
    trades: n,
    winRate: round((wins.length / n) * 100, 4),
    avgR: round(total / n, 4),
    totalR: round(total, 4),
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 4) : null,
  };
}
