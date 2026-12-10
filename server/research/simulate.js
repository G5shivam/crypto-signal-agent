// ═══════════════════════════════════════════════════════════════
// Research simulator for the trend strategy.
//
// Same realism rules as the bot backtester:
//   • signal on a closed candle → fill at the NEXT candle's open
//   • 0.1% fee per side + slippage on every fill
//   • inside a candle the low is checked before the high (worst case)
//   • a candle that opens below the stop fills at the open (gap risk)
//   • trailing stop only uses data from closed candles
// ═══════════════════════════════════════════════════════════════

import { evaluate, trailStop, DEFAULT_PARAMS } from "../strategy/trendStrategy.js";
import { lastClosedAt } from "../strategy/features.js";
import { predict } from "../strategy/model.js";

export const COSTS = { fee: 0.001, slippage: 0.0005 };

function openPos(f, j, signal, p, costs) {
  const fill = f.candles[j].open * (1 + costs.slippage);
  const stop = fill - p.stopAtr * signal.atr;
  return { entryIdx: j, fill, stop, initialStop: stop, highest: f.candles[j].open, exitNextOpen: false };
}

/**
 * Advances a position through candle j. Returns { price, reason } if it exits, else null.
 * Mutates pos (trailing stop, highest high).
 */
function stepPos(pos, f, j, d, p, costs) {
  const k = f.candles[j];
  if (j > pos.entryIdx && pos.exitNextOpen) return { price: k.open * (1 - costs.slippage), reason: "REGIME_EXIT" };
  if (j > pos.entryIdx && k.open <= pos.stop) return { price: k.open * (1 - costs.slippage), reason: "STOP_GAP" };
  if (k.low <= pos.stop) {
    return { price: pos.stop * (1 - costs.slippage), reason: pos.stop > pos.initialStop ? "TRAILING_STOP" : "STOP_LOSS" };
  }
  pos.highest = Math.max(pos.highest, k.high);
  if (f.atr[j] !== null) pos.stop = trailStop(pos.stop, pos.highest, f.atr[j], p.trailAtr);
  if (p.regimeExit) {
    const dj = lastClosedAt(d.candles, k.closeTime);
    if (dj >= 0 && d.ema200[dj] !== null && d.close[dj] < d.ema200[dj]) pos.exitNextOpen = true;
  }
  return null;
}

function rMultiple(pos, exitPrice, costs) {
  const pnlPerUnit = exitPrice * (1 - costs.fee) - pos.fill * (1 + costs.fee);
  return pnlPerUnit / (pos.fill - pos.initialStop);
}

/**
 * Every trade the strategy would take on one coin, one at a time, ignoring
 * capital limits. These are the training examples for the model.
 */
export function generateCandidates(symbol, f, d, btc, params = DEFAULT_PARAMS, costs = COSTS) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const out = [];
  let pos = null, pending = null;
  for (let j = 0; j < f.candles.length; j++) {
    if (pending) {
      pos = { ...openPos(f, j, pending.signal, p, costs), signal: pending.signal, t: pending.t };
      pending = null;
    }
    if (pos) {
      const exit = stepPos(pos, f, j, d, p, costs);
      if (exit) {
        const R = rMultiple(pos, exit.price, costs);
        out.push({ symbol, t: pos.t, features: pos.signal.features, setup: pos.signal.setup, R, win: R > 0 ? 1 : 0, exitReason: exit.reason, bars: j - pos.entryIdx });
        pos = null;
      }
      continue;
    }
    if (j + 1 >= f.candles.length) break;
    const s = evaluate(j, f, d, btc, p);
    if (s.action === "BUY") pending = { signal: s, t: f.candles[j].closeTime };
  }
  return out;
}

/**
 * Full portfolio simulation across coins with the bot's risk rules.
 * opts: { from, to, model, threshold, riskPct, maxOpen, maxPositionPct, maxDailyLossPct, startingBalance, minOrder }
 */
export function simulatePortfolio(data, btc, params = DEFAULT_PARAMS, opts = {}, costs = COSTS) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const o = { riskPct: 1, maxOpen: 4, maxPositionPct: 25, maxDailyLossPct: 3, startingBalance: 10_000, minOrder: 10, ...opts };
  const symbols = Object.keys(data);

  // Timeline: every 4H close time inside the window, mapped to each coin's candle index
  const times = new Set();
  const idx = {};
  for (const s of symbols) {
    idx[s] = new Map();
    data[s].f.candles.forEach((k, j) => {
      if (k.closeTime >= o.from && k.closeTime < o.to) { times.add(k.closeTime); idx[s].set(k.closeTime, j); }
    });
  }
  const timeline = [...times].sort((a, b) => a - b);

  let cash = o.startingBalance;
  const positions = {}, pending = {}, lastClose = {};
  const trades = [], curve = [];
  let day = null, dayStart = cash, halted = false, barsInMarket = 0;

  const equity = () => cash + Object.entries(positions).reduce((s, [sym, ps]) => s + ps.qty * lastClose[sym], 0);
  const close = (sym, exit, t) => {
    const ps = positions[sym];
    const proceeds = ps.qty * exit.price * (1 - costs.fee);
    cash += proceeds;
    const pnl = proceeds - ps.quoteSpent;
    trades.push({
      symbol: sym, setup: ps.setup, prob: ps.prob, openedAt: ps.t, closedAt: t,
      entryPrice: ps.fill, exitPrice: exit.price, pnl, rMultiple: rMultiple(ps, exit.price, costs), exitReason: exit.reason,
    });
    delete positions[sym];
  };

  for (const t of timeline) {
    // Phase A: fills, then manage open positions through this candle
    for (const s of symbols) {
      const j = idx[s].get(t);
      if (j === undefined) continue;
      const f = data[s].f;
      if (pending[s]) {
        const sig = pending[s];
        delete pending[s];
        const ps = openPos(f, j, sig, p, costs);
        const eq = equity();
        const stopPct = (ps.fill - ps.stop) / ps.fill;
        const size = Math.min((eq * o.riskPct) / 100 / stopPct, (eq * o.maxPositionPct) / 100, cash * 0.98);
        if (size >= o.minOrder && stopPct > 0) {
          cash -= size;
          positions[s] = { ...ps, qty: (size * (1 - costs.fee)) / ps.fill, quoteSpent: size, setup: sig.setup, prob: sig.prob, t };
        }
      }
      if (positions[s]) {
        const exit = stepPos(positions[s], f, j, data[s].d, p, costs);
        if (exit) close(s, exit, t);
      }
      lastClose[s] = f.candles[j].close;
    }

    // Daily loss limit (UTC days), as in the bot
    const eq = equity();
    const dKey = Math.floor(t / 86_400_000);
    if (dKey !== day) { day = dKey; dayStart = eq; halted = false; }
    if (eq < dayStart * (1 - o.maxDailyLossPct / 100)) halted = true;
    if (Object.keys(positions).length) barsInMarket++;
    curve.push({ t, equity: eq });

    // Phase B: new signals on this close, best first, into free slots
    if (halted) continue;
    const signals = [];
    for (const s of symbols) {
      const j = idx[s].get(t);
      if (j === undefined || positions[s] || pending[s] || j + 1 >= data[s].f.candles.length) continue;
      const sig = evaluate(j, data[s].f, data[s].d, btc, p);
      if (sig.action !== "BUY") continue;
      sig.prob = o.model ? predict(o.model, sig.features) : null;
      if (o.model && sig.prob < o.threshold) continue;
      signals.push([s, sig]);
    }
    signals.sort((a, b) => (b[1].prob ?? b[1].features[0]) - (a[1].prob ?? a[1].features[0]));
    for (const [s, sig] of signals) {
      if (Object.keys(positions).length + Object.keys(pending).length >= o.maxOpen) break;
      pending[s] = sig;
    }
  }

  // Close anything still open at the end of the window
  const tEnd = timeline.at(-1);
  for (const s of Object.keys(positions)) close(s, { price: lastClose[s] * (1 - costs.slippage), reason: "END_OF_PERIOD" }, tEnd);

  return { trades, curve, stats: portfolioStats(trades, curve, o.startingBalance, barsInMarket / (timeline.length || 1)) };
}

export function portfolioStats(trades, curve, start, exposure) {
  const wins = trades.filter(t => t.pnl > 0), losses = trades.filter(t => t.pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0), grossLoss = -losses.reduce((s, t) => s + t.pnl, 0);
  const final = curve.at(-1)?.equity ?? start;
  let peak = -Infinity, maxDd = 0;
  for (const { equity } of curve) { peak = Math.max(peak, equity); maxDd = Math.max(maxDd, (peak - equity) / peak); }
  const daily = new Map();
  for (const { t, equity } of curve) daily.set(Math.floor(t / 86_400_000), equity);
  const v = [...daily.values()];
  const rets = v.slice(1).map((x, i) => x / v[i] - 1);
  const mean = rets.reduce((s, r) => s + r, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length || 1));
  const years = curve.length ? (curve.at(-1).t - curve[0].t) / (365 * 86_400_000) : 0;
  return {
    trades: trades.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : null,
    expectancyR: trades.length ? trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length : null,
    avgWinR: wins.length ? wins.reduce((s, t) => s + t.rMultiple, 0) / wins.length : null,
    avgLossR: losses.length ? losses.reduce((s, t) => s + t.rMultiple, 0) / losses.length : null,
    profitFactor: grossLoss ? grossWin / grossLoss : null,
    returnPct: (final / start - 1) * 100,
    cagrPct: years > 0.1 ? ((final / start) ** (1 / years) - 1) * 100 : null,
    maxDrawdownPct: maxDd * 100,
    sharpe: sd ? (mean / sd) * Math.sqrt(365) : null,
    exposurePct: exposure * 100,
  };
}
