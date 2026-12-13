// ═══════════════════════════════════════════════════════════════
// Trader features: signal journal (with automatic grading), price alerts,
// per-user watchlists.
// ═══════════════════════════════════════════════════════════════

import express from "express";
import { evaluateOutcome, summarize, TIMEFRAME_MS } from "./tradePlan.js";
import { requireRole } from "./auth.js";

export const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;
export const DEFAULT_WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "AVAXUSDT", "DOTUSDT", "LINKUSDT"];
const MAX_WATCHLIST = 30;
const MAX_ACTIVE_ALERTS = 50;
const TF_TO_INTERVAL = { "1m": "1m", "5m": "5m", "15m": "15m", "1H": "1h", "4H": "4h", "1D": "1d" };
const MIN_TRACK_RECORD = 30; // below this, results are mostly noise — say so in the UI

// ─── Journal ───
export function logSignal(db, { userId, symbol, plan }) {
  const { lastInsertRowid } = db.prepare(
    `INSERT INTO signals (user_id, created_at, symbol, timeframe, mode, engine, side, confidence, entry, stop, tp1, tp2, expires_at, reason, warning, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId, plan.createdAt, symbol, plan.timeframe, plan.mode, plan.engine, plan.side, plan.confidence,
    plan.entry ?? 0, plan.stop ?? null, plan.tp1 ?? null, plan.tp2 ?? null, plan.expiresAt,
    String(plan.reason || "").slice(0, 2000), String(plan.warning || "").slice(0, 500),
    plan.side === "NONE" || plan.verdict === "SKIP" ? "no_trade" : "open" // AVOID shorts are still graded: it measures the engine's bearish calls
  );
  return lastInsertRowid;
}

export function trackRecord(db, { engine, timeframe, symbol }) {
  const rows = db.prepare(
    `SELECT result_r FROM signals WHERE status = 'closed' AND engine = ? AND timeframe = ? ${symbol ? "AND symbol = ?" : ""}`
  ).all(...[engine, timeframe, symbol].filter(Boolean));
  const s = summarize(rows.map(r => r.result_r));
  return { ...s, enoughData: s.trades >= MIN_TRACK_RECORD, minTrades: MIN_TRACK_RECORD };
}

/** Grades open signals. fetchKlines is injected so tests don't hit Binance. */
export async function gradeOpenSignals(db, fetchKlines, now = Date.now()) {
  const open = db.prepare("SELECT * FROM signals WHERE status = 'open'").all();
  const groups = new Map();
  for (const s of open) {
    const key = `${s.symbol}|${s.timeframe}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  let closed = 0;
  for (const [key, sigs] of groups) {
    const [symbol, tf] = key.split("|");
    const interval = TF_TO_INTERVAL[tf];
    if (!interval) continue;
    const oldest = Math.min(...sigs.map(s => s.created_at));
    const candlesNeeded = Math.ceil((now - oldest) / TIMEFRAME_MS[tf]) + 2;
    let candles;
    try {
      candles = await fetchKlines(symbol, interval, Math.min(1000, Math.max(10, candlesNeeded)));
    } catch (err) {
      console.error(`Journal grading: ${symbol} ${tf}:`, err.message);
      continue;
    }
    for (const s of sigs) {
      const res = evaluateOutcome(s, candles, { now });
      if (!res) continue;
      db.prepare("UPDATE signals SET status = 'closed', outcome = ?, result_r = ?, closed_at = ? WHERE id = ?")
        .run(res.outcome, res.resultR, res.closedAt, s.id);
      closed += 1;
    }
  }
  return closed;
}

// ─── Alerts ───
/** Marks alerts whose price was crossed. fetchPrices is injected for tests. */
export async function checkAlerts(db, fetchPrices, now = Date.now()) {
  const active = db.prepare("SELECT * FROM alerts WHERE triggered_at IS NULL").all();
  if (!active.length) return 0;
  const prices = await fetchPrices();
  let fired = 0;
  for (const a of active) {
    const p = prices[a.symbol];
    if (!Number.isFinite(p)) continue;
    if ((a.direction === "above" && p >= a.price) || (a.direction === "below" && p <= a.price)) {
      db.prepare("UPDATE alerts SET triggered_at = ?, triggered_price = ? WHERE id = ? AND triggered_at IS NULL").run(now, p, a.id);
      fired += 1;
    }
  }
  return fired;
}

const alertView = a => ({
  id: a.id, symbol: a.symbol, direction: a.direction, price: a.price, note: a.note,
  createdAt: a.created_at, triggeredAt: a.triggered_at, triggeredPrice: a.triggered_price, seen: !!a.seen,
});

const signalView = s => ({
  id: s.id, createdAt: s.created_at, symbol: s.symbol, timeframe: s.timeframe, mode: s.mode, engine: s.engine,
  side: s.side, confidence: s.confidence, entry: s.entry, stop: s.stop, tp1: s.tp1, tp2: s.tp2,
  expiresAt: s.expires_at, reason: s.reason, status: s.status, outcome: s.outcome, resultR: s.result_r, closedAt: s.closed_at,
});

export function traderRouter(db) {
  const r = express.Router();

  // ─── Watchlist ───
  r.get("/watchlist", requireRole("viewer"), (req, res) => {
    const rows = db.prepare("SELECT symbol FROM watchlist WHERE user_id = ? ORDER BY position").all(req.user.id);
    res.json({ symbols: rows.length ? rows.map(x => x.symbol) : DEFAULT_WATCHLIST });
  });

  r.put("/watchlist", requireRole("viewer"), (req, res) => {
    const { symbols } = req.body || {};
    if (!Array.isArray(symbols) || symbols.length > MAX_WATCHLIST) return res.status(400).json({ error: `Watchlist must be a list of up to ${MAX_WATCHLIST} symbols` });
    const clean = [...new Set(symbols.map(s => String(s).toUpperCase()))];
    if (!clean.every(s => SYMBOL_RE.test(s))) return res.status(400).json({ error: "Invalid symbol in watchlist" });
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM watchlist WHERE user_id = ?").run(req.user.id);
      const ins = db.prepare("INSERT INTO watchlist (user_id, symbol, position) VALUES (?, ?, ?)");
      clean.forEach((s, i) => ins.run(req.user.id, s, i));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    res.json({ symbols: clean });
  });

  // ─── Alerts ───
  r.get("/alerts", requireRole("viewer"), (req, res) => {
    const rows = db.prepare("SELECT * FROM alerts WHERE user_id = ? ORDER BY triggered_at IS NOT NULL, created_at DESC LIMIT 200").all(req.user.id);
    res.json({ alerts: rows.map(alertView), unseen: rows.filter(a => a.triggered_at && !a.seen).length });
  });

  r.post("/alerts", requireRole("viewer"), (req, res) => {
    const { symbol, direction, price, note = "" } = req.body || {};
    if (typeof symbol !== "string" || !SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "Invalid symbol" });
    if (direction !== "above" && direction !== "below") return res.status(400).json({ error: "Direction must be 'above' or 'below'" });
    if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: "Price must be a positive number" });
    if (typeof note !== "string" || note.length > 140) return res.status(400).json({ error: "Note must be 140 characters or less" });
    const active = db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE user_id = ? AND triggered_at IS NULL").get(req.user.id).n;
    if (active >= MAX_ACTIVE_ALERTS) return res.status(400).json({ error: `You can have up to ${MAX_ACTIVE_ALERTS} active alerts` });
    const { lastInsertRowid } = db.prepare("INSERT INTO alerts (user_id, symbol, direction, price, note, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(req.user.id, symbol, direction, price, note.trim(), Date.now());
    res.status(201).json({ alert: alertView(db.prepare("SELECT * FROM alerts WHERE id = ?").get(lastInsertRowid)) });
  });

  r.delete("/alerts/:id", requireRole("viewer"), (req, res) => {
    const { changes } = db.prepare("DELETE FROM alerts WHERE id = ? AND user_id = ?").run(Number(req.params.id), req.user.id);
    if (!changes) return res.status(404).json({ error: "Alert not found" });
    res.json({ ok: true });
  });

  r.post("/alerts/seen", requireRole("viewer"), (req, res) => {
    db.prepare("UPDATE alerts SET seen = 1 WHERE user_id = ? AND triggered_at IS NOT NULL").run(req.user.id);
    res.json({ ok: true });
  });

  // ─── Journal ───
  r.get("/journal", requireRole("viewer"), (req, res) => {
    const { symbol, scope } = req.query;
    const params = [];
    let where = "1=1";
    if (scope !== "all" || req.user.role === "viewer") { where += " AND user_id = ?"; params.push(req.user.id); }
    if (typeof symbol === "string" && SYMBOL_RE.test(symbol)) { where += " AND symbol = ?"; params.push(symbol); }
    const rows = db.prepare(`SELECT * FROM signals WHERE ${where} ORDER BY created_at DESC LIMIT 200`).all(...params);
    const closed = db.prepare(`SELECT result_r FROM signals WHERE ${where} AND status = 'closed'`).all(...params);
    res.json({ signals: rows.map(signalView), stats: summarize(closed.map(x => x.result_r)) });
  });

  return r;
}

/** Background jobs. Returns a stop() function. */
export function startTraderJobs(db, { fetchKlines, fetchAllPrices, alertEveryMs = 10_000, gradeEveryMs = 5 * 60_000 }) {
  let alertBusy = false;
  let gradeBusy = false;
  const a = setInterval(async () => {
    if (alertBusy) return;
    alertBusy = true;
    try { await checkAlerts(db, fetchAllPrices); } catch (err) { console.error("Alert check failed:", err.message); }
    alertBusy = false;
  }, alertEveryMs);
  const g = setInterval(async () => {
    if (gradeBusy) return;
    gradeBusy = true;
    try { await gradeOpenSignals(db, fetchKlines); } catch (err) { console.error("Journal grading failed:", err.message); }
    gradeBusy = false;
  }, gradeEveryMs);
  a.unref?.();
  g.unref?.();
  return () => { clearInterval(a); clearInterval(g); };
}
