// ═══════════════════════════════════════════════════════════════
// Research simulator. Runs the trend strategy by default; other strategies
// (short, range) plug in through opts.strategy.
//
// Same realism rules as the bot backtester:
//   • signal on a closed candle → fill at the NEXT candle's open
//   • 0.1% fee per side + slippage on every fill
//   • inside a candle the worst order is assumed: for a long the low comes
//     before the high, for a short the high comes before the low
//   • a candle that opens beyond the stop fills at the open (gap risk)
//   • trailing stop only uses data from closed candles
//   • shorts are futures at 1×: the cash behind a position always covers its
//     full size, and real funding payments are booked while it is open
//
// A strategy is { defaults, entryAction, evaluate(i, f, d, btc, p), open(f, j, signal, p, costs),
// step(pos, f, j, d, p, costs) → { price, reason } | null, r?(pos, exitPrice, costs) }.
// ═══════════════════════════════════════════════════════════════

import { evaluate, trailStop, DEFAULT_PARAMS } from "../strategy/trendStrategy.js";
import { lastClosedAt } from "../strategy/features.js";
import { predict } from "../strategy/model.js";

export const COSTS = { fee: 0.001, slippage: 0.0005 };

function openPos(f, j, signal, p, costs) {
  const fill = f.candles[j].open * (1 + costs.slippage);
  const stop = fill - p.stopAtr * signal.atr;
  return { entryIdx: j, fill, stop, initialStop: stop, highest: f.candles[j].open, exitNextOpen: null, partial: null };
}

/** Stop level that exits a trade at roughly zero after fees and slippage. */
export const breakEvenStop = (fill, costs) => fill * (1 + 2 * (costs.fee + costs.slippage));

/**
 * Advances a position through candle j. Returns { price, reason } if it exits, else null.
 * Mutates pos (trailing stop, highest high, partial take-profit, pending exits).
 *
 * Optional exit rules (all off by default, see DEFAULT_PARAMS):
 *   partialAtR    sell partialFrac of the position once the high reaches +partialAtR R,
 *                 then move the stop on the rest to break-even
 *   timeStopBars  if, after this many candles, the close is still below +timeStopMinR R
 *                 and no partial was taken, exit at the next open (dead trades tie up risk)
 */
function stepPos(pos, f, j, d, p, costs) {
  const k = f.candles[j];
  if (j > pos.entryIdx && pos.exitNextOpen) return { price: k.open * (1 - costs.slippage), reason: pos.exitNextOpen };
  if (j > pos.entryIdx && k.open <= pos.stop) return { price: k.open * (1 - costs.slippage), reason: "STOP_GAP" };
  // Worst case inside a candle: the low comes before the high
  if (k.low <= pos.stop) {
    const reason = pos.beStop && pos.stop <= pos.beStop ? "BREAK_EVEN_STOP" : pos.stop > pos.initialStop ? "TRAILING_STOP" : "STOP_LOSS";
    return { price: pos.stop * (1 - costs.slippage), reason };
  }
  const risk = pos.fill - pos.initialStop;
  if (p.partialAtR && !pos.partial) {
    const target = pos.fill + p.partialAtR * risk;
    if (k.high >= target) {
      pos.partial = { price: Math.max(target, j > pos.entryIdx ? k.open : target) * (1 - costs.slippage), frac: p.partialFrac };
      pos.beStop = breakEvenStop(pos.fill, costs);
      pos.stop = Math.max(pos.stop, pos.beStop);
    }
  }
  pos.highest = Math.max(pos.highest, k.high);
  if (f.atr[j] !== null) pos.stop = trailStop(pos.stop, pos.highest, f.atr[j], p.trailAtr);
  if (p.regimeExit) {
    const dj = lastClosedAt(d.candles, k.closeTime);
    if (dj >= 0 && d.ema200[dj] !== null && d.close[dj] < d.ema200[dj]) pos.exitNextOpen = "REGIME_EXIT";
  }
  if (p.timeStopBars && !pos.exitNextOpen && !pos.partial && j - pos.entryIdx >= p.timeStopBars && k.close < pos.fill + p.timeStopMinR * risk) {
    pos.exitNextOpen = "TIME_STOP";
  }
  return null;
}

/** Net R of the whole trade, blending a partial exit with the final one. */
function rMultiple(pos, exitPrice, costs) {
  const r = price => (price * (1 - costs.fee) - pos.fill * (1 + costs.fee)) / (pos.fill - pos.initialStop);
  return pos.partial ? pos.partial.frac * r(pos.partial.price) + (1 - pos.partial.frac) * r(exitPrice) : r(exitPrice);
}

/** The trend (long) strategy v1–v3 use, expressed as a pluggable strategy. */
const TREND_LONG = { kind: "trend", defaults: DEFAULT_PARAMS, entryAction: "BUY", evaluate, open: openPos, step: stepPos, r: rMultiple };

/**
 * Every trade the strategy would take on one coin, one at a time, ignoring
 * capital limits. These are the training examples for the model.
 * eligible(t) → false blocks new entries at time t (coin not in that year's universe).
 */
export function generateCandidates(symbol, f, d, btc, params = DEFAULT_PARAMS, costs = COSTS, eligible = null) {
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
    if (eligible && !eligible(f.candles[j].closeTime)) continue;
    const s = evaluate(j, f, d, btc, p);
    if (s.action === "BUY") pending = { signal: s, t: f.candles[j].closeTime };
  }
  return out;
}

/**
 * Full portfolio simulation across coins with the bot's risk rules.
 * opts: { from, to, model, threshold, riskPct, maxOpen, maxPositionPct, maxDailyLossPct, startingBalance, minOrder,
 *         eligible(symbol, t) → may this coin be ENTERED at time t (point-in-time universe); exits always run,
 *         strategy → see the top of this file (default: trend long),
 *         funding(symbol, fromT, toT) → sum of funding rates charged in [fromT, toT] (shorts only) }
 */
export function simulatePortfolio(data, btc, params = {}, opts = {}, costs = COSTS) {
  const o = { riskPct: 1, maxOpen: 4, maxPositionPct: 25, maxDailyLossPct: 3, startingBalance: 10_000, minOrder: 10, ...opts };
  const strat = o.strategy ?? TREND_LONG;
  const rOf = strat.r ?? rMultiple;
  const p = { ...strat.defaults, ...params };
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

  // What a position is worth at a price. A short holds its cash and gains as price falls.
  const value = (ps, price) => (ps.side < 0 ? ps.qty * (2 * ps.fill - price) : ps.qty * price);
  const equity = () => cash + Object.entries(positions).reduce((s, [sym, ps]) => s + value(ps, lastClose[sym]), 0);
  const close = (sym, exit, t) => {
    const ps = positions[sym];
    const proceeds = ps.side < 0 ? value(ps, exit.price) - ps.qty * exit.price * costs.fee : ps.qty * exit.price * (1 - costs.fee);
    cash += proceeds;
    const pnl = proceeds + (ps.partialProceeds || 0) + (ps.fundingCash || 0) - ps.quoteSpent;
    trades.push({
      symbol: sym, side: ps.side < 0 ? "SHORT" : "LONG", setup: ps.setup, prob: ps.prob, openedAt: ps.t, closedAt: t,
      entryPrice: ps.fill, exitPrice: exit.price, pnl, rMultiple: rOf(ps, exit.price, costs), exitReason: exit.reason,
      ...(ps.side < 0 ? { funding: ps.fundingCash || 0 } : {}),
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
        const ps = strat.open(f, j, sig, p, costs);
        const eq = equity();
        const stopPct = Math.abs(ps.fill - ps.stop) / ps.fill;
        const size = Math.min((eq * o.riskPct) / 100 / stopPct, (eq * o.maxPositionPct) / 100, cash * 0.98);
        if (size >= o.minOrder && stopPct > 0) {
          cash -= size;
          positions[s] = { ...ps, qty: (size * (1 - costs.fee)) / ps.fill, quoteSpent: size, setup: sig.setup, prob: sig.prob, t };
        }
      }
      if (positions[s]) {
        const ps = positions[s];
        if (ps.side < 0 && o.funding && j > ps.entryIdx) {
          // Funding charged during this candle: a short receives it when the rate is positive, pays when negative
          const rate = o.funding(s, f.candles[j].time, f.candles[j].closeTime);
          if (rate) {
            const perUnit = f.candles[j].open * rate;
            ps.fundingPerUnit += perUnit;
            ps.fundingCash = (ps.fundingCash || 0) + ps.qty * perUnit;
            cash += ps.qty * perUnit;
          }
        }
        const exit = strat.step(ps, f, j, data[s].d, p, costs);
        if (ps.partial && ps.partialProceeds === undefined) {
          // Book the partial sale: the rest of the position keeps running
          const soldQty = ps.qty * ps.partial.frac;
          ps.partialProceeds = soldQty * ps.partial.price * (1 - costs.fee);
          cash += ps.partialProceeds;
          ps.qty -= soldQty;
        }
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
      if (o.eligible && !o.eligible(s, t)) continue;
      const sig = strat.evaluate(j, data[s].f, data[s].d, btc, p);
      if (sig.action !== strat.entryAction) continue;
      sig.prob = o.model ? predict(o.model, sig.features) : null;
      if (o.model && sig.prob < o.threshold) continue;
      signals.push([s, sig]);
    }
    const rank = sig => sig.rank ?? sig.prob ?? sig.features[0];
    signals.sort((a, b) => rank(b[1]) - rank(a[1]));
    for (const [s, sig] of signals) {
      if (Object.keys(positions).length + Object.keys(pending).length >= o.maxOpen) break;
      pending[s] = sig;
    }
  }

  // Close anything still open at the end of the window
  const tEnd = timeline.at(-1);
  for (const s of Object.keys(positions)) close(s, { price: lastClose[s] * (1 + (positions[s].side < 0 ? 1 : -1) * costs.slippage), reason: "END_OF_PERIOD" }, tEnd);
  // The last equity point must include the exit costs of those final closes
  if (curve.length) curve[curve.length - 1] = { t: tEnd, equity: cash };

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
  // System Quality Number: mean R / sd R × √trades. Rewards consistency, not just big averages.
  const rs = trades.map(t => t.rMultiple);
  const meanR = rs.reduce((s, r) => s + r, 0) / (rs.length || 1);
  const sdR = Math.sqrt(rs.reduce((s, r) => s + (r - meanR) ** 2, 0) / (rs.length || 1));
  return {
    sqn: rs.length > 1 && sdR ? (meanR / sdR) * Math.sqrt(rs.length) : null,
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
