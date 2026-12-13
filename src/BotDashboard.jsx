import { useState, useEffect, useCallback } from "react";

const API = "/api/bot";
const TOKEN_KEY = "cryptoagent.botToken";
const SESSION = "session";
const POLL_MS = 5000;

const C = {
  bg: "#080c14", panel: "#0d1320", card: "#0f1c2e", border: "#1e2d42",
  text: "#e8f0f8", muted: "#4a6080", soft: "#7a9abf",
  green: "#00f5a0", red: "#ff3d6b", yellow: "#ffd166", blue: "#00d4ff",
};
const mono = "monospace";

function money(n, signed = false) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  const s = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!signed) return "$" + s;
  return (n >= 0 ? "+$" : "−$") + s;
}

function price(n) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  return "$" + Number(n).toLocaleString(undefined, { maximumSignificantDigits: 6 });
}

function pnlColor(n) {
  if (n === null || n === undefined || isNaN(n) || n === 0) return C.text;
  return n > 0 ? C.green : C.red;
}

function timeAgo(iso) {
  if (!iso) return "—";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

async function api(path, token, method = "GET") {
  // "session" = use the admin's login cookie; anything else is a pasted BOT_ADMIN_TOKEN
  const headers = token === SESSION ? {} : { Authorization: `Bearer ${token}` };
  const res = await fetch(API + path, { method, headers, credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// ─── Small building blocks ───

function Panel({ title, right, children, style }) {
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, overflow: "hidden", display: "flex", flexDirection: "column", ...style }}>
      <div style={{ padding: "10px 14px", fontSize: 10, color: C.muted, fontFamily: mono, letterSpacing: 2, borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span>{title}</span>{right}
      </div>
      <div style={{ overflow: "auto", flex: 1 }}>{children}</div>
    </div>
  );
}

function Stat({ label, value, sub, color = C.text }) {
  return (
    <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 6, padding: "10px 12px" }}>
      <div style={{ fontFamily: mono, fontSize: 9, color: C.muted, letterSpacing: 1 }}>{label}</div>
      <div style={{ fontFamily: mono, fontSize: 18, fontWeight: 700, color, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontFamily: mono, fontSize: 9, color: C.muted, marginTop: 3 }}>{sub}</div>}
    </div>
  );
}

function Button({ children, onClick, color, disabled, filled }) {
  return (
    <button onClick={onClick} disabled={disabled}
      style={{
        padding: "8px 16px", borderRadius: 5, fontFamily: mono, fontSize: 11, fontWeight: 700, letterSpacing: 1.5,
        cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.4 : 1,
        border: `1px solid ${color}`, background: filled ? color : "transparent", color: filled ? "#050a10" : color,
      }}>
      {children}
    </button>
  );
}

const th = { textAlign: "left", padding: "8px 12px", fontFamily: mono, fontSize: 9, color: C.muted, letterSpacing: 1, fontWeight: 400, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" };
const td = { padding: "9px 12px", fontFamily: mono, fontSize: 11, borderBottom: `1px solid rgba(30,45,66,0.4)`, whiteSpace: "nowrap" };

function Empty({ children }) {
  return <div style={{ padding: "28px 16px", textAlign: "center", fontFamily: mono, fontSize: 11, color: C.muted }}>{children}</div>;
}

/** Where the current price sits between stop-loss (left) and take-profit (right). */
function RangeBar({ stop, entry, target, current }) {
  if (!current) return <span style={{ color: C.muted }}>—</span>;
  const pct = v => Math.min(100, Math.max(0, ((v - stop) / (target - stop)) * 100));
  return (
    <div style={{ position: "relative", width: 120, height: 6, background: `linear-gradient(90deg, rgba(255,61,107,0.35), rgba(30,45,66,0.6) ${pct(entry)}%, rgba(0,245,160,0.35))`, borderRadius: 3 }}>
      <div title="Entry" style={{ position: "absolute", left: `${pct(entry)}%`, top: -3, width: 1, height: 12, background: C.soft }} />
      <div title="Current price" style={{ position: "absolute", left: `calc(${pct(current)}% - 4px)`, top: -2, width: 8, height: 10, borderRadius: 2, background: current >= entry ? C.green : C.red }} />
    </div>
  );
}

// ─── Token screen ───

function Login({ onSubmit, error, checking }) {
  const [value, setValue] = useState("");
  return (
    <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <form onSubmit={e => { e.preventDefault(); if (value.trim()) onSubmit(value.trim()); }}
        style={{ width: 380, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 24 }}>
        <div style={{ fontFamily: mono, fontSize: 14, fontWeight: 700, letterSpacing: 1, marginBottom: 6 }}>Bot access</div>
        <div style={{ fontFamily: mono, fontSize: 10, color: C.muted, lineHeight: 1.7, marginBottom: 16 }}>
          Enter the <span style={{ color: C.soft }}>BOT_ADMIN_TOKEN</span> from the server's .env file.
          It's kept only for this browser tab.
        </div>
        <input type="password" autoFocus value={value} onChange={e => setValue(e.target.value)} placeholder="Admin token"
          style={{ width: "100%", padding: "10px 12px", background: C.bg, border: `1px solid ${error ? C.red : C.border}`, borderRadius: 5, color: C.text, fontFamily: mono, fontSize: 12, outline: "none", marginBottom: 12 }} />
        {error && <div style={{ fontFamily: mono, fontSize: 10, color: C.red, marginBottom: 12, lineHeight: 1.6 }}>{error}</div>}
        <button type="submit" disabled={checking || !value.trim()}
          style={{ width: "100%", padding: 11, border: "none", borderRadius: 5, background: `linear-gradient(135deg,${C.green},${C.blue})`, color: "#050a10", fontFamily: mono, fontSize: 11, fontWeight: 700, letterSpacing: 2, cursor: "pointer", opacity: checking || !value.trim() ? 0.5 : 1 }}>
          {checking ? "CHECKING..." : "UNLOCK"}
        </button>
      </form>
    </div>
  );
}

// ─── Kill switch confirmation ───

function KillDialog({ mode, positions, onCancel, onConfirm, busy }) {
  const [typed, setTyped] = useState("");
  const needsTyping = mode === "live";
  const ok = !needsTyping || typed === "SELL ALL";
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10 }}>
      <div style={{ width: 420, background: C.panel, border: `1px solid ${C.red}`, borderRadius: 8, padding: 22 }}>
        <div style={{ fontFamily: mono, fontSize: 14, fontWeight: 700, color: C.red, marginBottom: 10 }}>Kill switch</div>
        <div style={{ fontFamily: mono, fontSize: 11, color: C.soft, lineHeight: 1.8, marginBottom: 14 }}>
          This stops the bot and immediately market-sells {positions === 0 ? "nothing (no open positions)" : <><b style={{ color: C.text }}>{positions} open position{positions > 1 ? "s" : ""}</b> at the current price</>}.
          {mode === "live" && <><br /><span style={{ color: C.red }}>This is LIVE mode — real orders with real money.</span></>}
        </div>
        {needsTyping && (
          <input value={typed} onChange={e => setTyped(e.target.value)} placeholder='Type "SELL ALL" to confirm' autoFocus
            style={{ width: "100%", padding: "9px 12px", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 5, color: C.text, fontFamily: mono, fontSize: 12, outline: "none", marginBottom: 14 }} />
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <Button color={C.muted} onClick={onCancel} disabled={busy}>CANCEL</Button>
          <Button color={C.red} filled onClick={onConfirm} disabled={!ok || busy}>{busy ? "SELLING..." : "STOP & SELL ALL"}</Button>
        </div>
      </div>
    </div>
  );
}

// ─── Main dashboard ───

export default function BotDashboard() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || SESSION);
  const [status, setStatus] = useState(null);
  const [paper, setPaper] = useState(null);
  const [error, setError] = useState(null);
  const [loginError, setLoginError] = useState(null);
  const [checking, setChecking] = useState(false);
  const [action, setAction] = useState(null); // "start" | "stop" | "kill" while a request is in flight
  const [showKill, setShowKill] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);

  const logout = useCallback((message) => {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken("");
    setStatus(null);
    setLoginError(message || null);
  }, []);

  const refresh = useCallback(async (t = token) => {
    if (!t) return;
    try {
      const s = await api("/status", t);
      setStatus(s);
      setError(null);
      setLastRefresh(new Date());
    } catch (err) {
      if (err.status === 401) logout("That token was rejected by the server.");
      else setError(err.message);
    }
  }, [token, logout]);

  // Poll while unlocked
  useEffect(() => {
    if (!token) return;
    refresh();
    const id = setInterval(() => refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [token, refresh]);

  // Paper-trading scoreboard: slow to build (the server caches it), so refresh it rarely
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const load = () => api("/paper", token).then(r => { if (alive) setPaper(r); }).catch(() => {});
    load();
    const id = setInterval(load, 10 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [token]);

  async function login(t) {
    setChecking(true);
    setLoginError(null);
    try {
      const s = await api("/status", t);
      sessionStorage.setItem(TOKEN_KEY, t);
      setToken(t);
      setStatus(s);
    } catch (err) {
      setLoginError(err.status === 401 ? "That token was rejected by the server." : err.message);
    }
    setChecking(false);
  }

  async function control(kind) {
    setAction(kind);
    try {
      const result = await api(`/${kind}`, token, "POST");
      setStatus(kind === "kill" ? result.status : result);
      setError(null);
      if (kind === "kill") {
        const failed = (result.results || []).filter(r => !r.closed);
        if (failed.length) setError(`Kill switch could not close: ${failed.map(f => `${f.symbol} (${f.error})`).join(", ")}`);
      }
    } catch (err) {
      setError(err.message);
    }
    setAction(null);
    setShowKill(false);
  }

  const header = (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 20px", borderBottom: `1px solid ${C.border}`, background: "rgba(8,12,20,0.98)", flexShrink: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <a href="#/" style={{ fontFamily: mono, fontWeight: 700, fontSize: 16, letterSpacing: 1, color: C.text, textDecoration: "none" }}>
          CRYPTO<span style={{ color: C.green }}>AGENT</span>
        </a>
        <span style={{ fontFamily: mono, fontSize: 10, color: C.muted, letterSpacing: 2 }}>/ TRADING BOT</span>
      </div>
      <div style={{ display: "flex", gap: 14, alignItems: "center", fontFamily: mono, fontSize: 10, color: C.muted }}>
        {lastRefresh && <span>Updated {lastRefresh.toLocaleTimeString()}</span>}
        <a href="#/" style={{ color: C.blue, textDecoration: "none" }}>← MARKETS</a>
        {token && <button onClick={() => logout()} style={{ background: "none", border: "none", color: C.muted, fontFamily: mono, fontSize: 10, cursor: "pointer" }}>LOCK</button>}
      </div>
    </div>
  );

  const shell = children => (
    <div style={{ background: C.bg, color: C.text, fontFamily: "'Segoe UI', sans-serif", height: "100%", display: "flex", flexDirection: "column", overflow: "hidden", fontSize: 13 }}>
      {header}
      {children}
      <style>{`::-webkit-scrollbar{width:4px;height:4px} ::-webkit-scrollbar-thumb{background:${C.border};border-radius:2px}`}</style>
    </div>
  );

  if (!token) return shell(<Login onSubmit={login} error={loginError} checking={checking} />);
  if (!status) {
    return shell(<Empty>{error ? <span style={{ color: C.red }}>{error}</span> : "Loading bot status..."}</Empty>);
  }

  const { config, stats, daily, halt, running } = status;
  const positions = Object.values(status.positions || {});
  const mode = config.mode;
  const modeColor = mode === "live" ? C.red : mode === "testnet" ? C.yellow : C.blue;
  const todayPnl = daily ? daily.equity - daily.startEquity : null;
  const todayPct = daily?.startEquity ? (todayPnl / daily.startEquity) * 100 : null;
  const unrealized = positions.reduce((s, p) => s + (p.lastPrice ? p.qty * p.lastPrice - p.quoteSpent : 0), 0);
  const cash = mode === "paper" ? status.paperBalances?.USDT : null;

  return shell(
    <div style={{ flex: 1, overflow: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>

      {/* Control bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px 16px", flexWrap: "wrap" }}>
        <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 700, letterSpacing: 2, padding: "4px 10px", borderRadius: 4, color: modeColor, border: `1px solid ${modeColor}`, background: mode === "live" ? "rgba(255,61,107,0.12)" : "transparent" }}>
          {mode.toUpperCase()}{mode === "live" && " · REAL MONEY"}
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 7, fontFamily: mono, fontSize: 12, fontWeight: 700, color: running ? C.green : C.muted }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: running ? C.green : C.muted, boxShadow: running ? `0 0 8px ${C.green}` : "none" }} />
          {running ? "RUNNING" : "STOPPED"}
        </span>
        <span style={{ fontFamily: mono, fontSize: 10, color: C.muted }}>
          {config.strategy === "trend"
            ? `${status.model?.name || "trend"} · ${config.symbols.length} coins @ 4H · trailing stops`
            : `${config.symbols.join(" · ")} @ ${config.timeframe} · ${config.strategyMode} · ${config.useAI ? "AI + TA" : "TA rules"}`}
        </span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {running
            ? <Button color={C.yellow} onClick={() => control("stop")} disabled={!!action}>{action === "stop" ? "STOPPING..." : "■ STOP"}</Button>
            : <Button color={C.green} filled onClick={() => control("start")} disabled={!!action}>{action === "start" ? "STARTING..." : "▶ START"}</Button>}
          <Button color={C.red} onClick={() => setShowKill(true)} disabled={!!action}>⛔ KILL SWITCH</Button>
        </div>
      </div>

      {error && (
        <div style={{ fontFamily: mono, fontSize: 11, color: C.red, background: "rgba(255,61,107,0.08)", border: `1px solid rgba(255,61,107,0.3)`, borderRadius: 6, padding: "10px 14px" }}>⚠ {error}</div>
      )}
      {halt && (
        <div style={{ fontFamily: mono, fontSize: 11, color: C.yellow, background: "rgba(255,209,102,0.08)", border: `1px solid rgba(255,209,102,0.3)`, borderRadius: 6, padding: "10px 14px" }}>⏸ New entries halted: {halt.reason}</div>
      )}

      {/* Stats */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        <Stat label="EQUITY" value={money(daily?.equity)} sub={cash != null ? `Cash ${money(cash)}` : "Updated each check"} />
        <Stat label="TODAY (UTC)" value={money(todayPnl, true)} color={pnlColor(todayPnl)}
          sub={todayPct != null ? `${todayPct >= 0 ? "+" : ""}${todayPct.toFixed(2)}% · limit −${config.maxDailyLossPct}%` : null} />
        <Stat label="OPEN P&L" value={money(unrealized, true)} color={pnlColor(unrealized)} sub={`${positions.length} / ${config.maxOpenPositions} positions`} />
        <Stat label="CLOSED P&L" value={money(stats.totalPnl, true)} color={pnlColor(stats.totalPnl)} sub={`${stats.trades} trades`} />
        <Stat label="WIN RATE" value={stats.winRate != null ? stats.winRate.toFixed(0) + "%" : "—"}
          sub={stats.profitFactor != null ? `Profit factor ${stats.profitFactor.toFixed(2)}` : null} />
        <Stat label="AVG R / TRADE" value={stats.avgR != null ? (stats.avgR >= 0 ? "+" : "") + stats.avgR.toFixed(2) + "R" : "—"}
          color={pnlColor(stats.avgR)} sub="Profit per unit risked" />
      </div>
      {stats.note && <div style={{ fontFamily: mono, fontSize: 10, color: C.muted, marginTop: -6 }}>ⓘ {stats.note}</div>}

      {status.model && !status.model.missing && status.model.test && (
        <div style={{ fontFamily: mono, fontSize: 10, color: C.soft, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: "10px 14px", lineHeight: 1.8 }}>
          <span style={{ color: status.model.pass ? C.green : C.yellow, fontWeight: 700 }}>
            {status.model.pass ? "✓ MODEL PASSED BACKTEST THRESHOLDS" : "⚠ MODEL DID NOT PASS EVERY BACKTEST THRESHOLD — PAPER TRADE ONLY"}
          </span>
          {"  "}Unseen test period {status.model.testPeriod?.[0]} → {status.model.testPeriod?.[1]}: {status.model.test.trades} trades,
          win rate {status.model.test.winRatePct?.toFixed(0)}%, {status.model.test.expectancyR?.toFixed(2)}R/trade,
          return {status.model.test.returnPct?.toFixed(1)}% (BTC buy & hold {status.model.btcBuyHoldPct?.toFixed(1)}%),
          max drawdown {status.model.test.maxDrawdownPct?.toFixed(1)}%. Full report: models/{status.model.name}-report.md
        </div>
      )}

      {/* Paper-trading scoreboard: replay of each model since it was frozen, next to the live bot */}
      {paper && (
        <Panel title="▣ PAPER TRADING SCOREBOARD" right={<span>since {paper.since.slice(0, 10)} · {paper.days.toFixed(0)} days</span>} style={{ flexShrink: 0 }}>
          <div style={{ fontFamily: mono, fontSize: 10, color: C.soft, padding: "10px 14px", lineHeight: 1.8 }}>
            <div style={{ color: C.muted, marginBottom: 6 }}>
              What each model would have done with the bot online for every candle (replayed from price history), against what the running bot did.
              A verdict needs {paper.minTrades} closed trades.
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ color: C.muted, textAlign: "right" }}>
                  <th style={{ textAlign: "left", fontWeight: 400 }}>MODEL</th>
                  <th style={{ fontWeight: 400 }}>CLOSED</th><th style={{ fontWeight: 400 }}>OPEN</th><th style={{ fontWeight: 400 }}>AVG R</th>
                  <th style={{ fontWeight: 400 }}>PROFIT FACTOR</th><th style={{ fontWeight: 400 }}>RETURN</th><th style={{ fontWeight: 400 }}>MAX DD</th>
                </tr>
              </thead>
              <tbody>
                {paper.replays.map(m => (
                  <tr key={m.model} style={{ textAlign: "right", color: m.active ? C.text : C.soft }}>
                    <td style={{ textAlign: "left" }}>{m.model}{m.active ? " (active)" : ""}</td>
                    <td>{m.closedTrades}</td><td>{m.open.length}</td>
                    <td style={{ color: pnlColor(m.expectancyR) }}>{m.expectancyR != null ? m.expectancyR.toFixed(2) + "R" : "—"}</td>
                    <td>{m.profitFactor != null && Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : "—"}</td>
                    <td style={{ color: pnlColor(m.returnPct) }}>{m.returnPct.toFixed(2)}%</td>
                    <td>{m.maxDrawdownPct.toFixed(1)}%</td>
                  </tr>
                ))}
                <tr style={{ textAlign: "right", borderTop: `1px solid ${C.border}` }}>
                  <td style={{ textAlign: "left" }}>live paper bot</td>
                  {paper.live.found ? (
                    <>
                      <td>{paper.live.closedTrades}</td><td>{paper.live.open.length}</td>
                      <td style={{ color: pnlColor(paper.live.expectancyR) }}>{paper.live.expectancyR != null ? paper.live.expectancyR.toFixed(2) + "R" : "—"}</td>
                      <td>{paper.live.profitFactor != null && Number.isFinite(paper.live.profitFactor) ? paper.live.profitFactor.toFixed(2) : "—"}</td>
                      <td colSpan={2} style={{ color: C.muted }}>{paper.live.running ? "running" : "stopped"}</td>
                    </>
                  ) : <td colSpan={6} style={{ color: C.muted }}>not started in paper mode yet</td>}
                </tr>
              </tbody>
            </table>
            {(() => {
              const act = paper.replays.find(m => m.active);
              return act ? (
                <div style={{ marginTop: 8, color: act.verdict.pass ? C.green : act.verdict.ready ? C.red : C.yellow }}>
                  {act.verdict.pass ? "✓ " : act.verdict.ready ? "✗ " : "… "}{act.verdict.text}
                </div>
              ) : null;
            })()}
          </div>
        </Panel>
      )}

      {/* Open positions */}
      <Panel title="◉ OPEN POSITIONS" right={<span>{positions.length}</span>}>
        {positions.length === 0 ? <Empty>{running ? "No open positions — waiting for a signal that passes every rule." : "No open positions."}</Empty> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>
              {["PAIR", "SIZE", "ENTRY", "PRICE", "STOP", "TARGET", "STOP → TARGET", "P&L", "OPENED"].map(h => <th key={h} style={th}>{h}</th>)}
            </tr></thead>
            <tbody>
              {positions.map(p => {
                const pnl = p.lastPrice ? p.qty * p.lastPrice - p.quoteSpent : null;
                return (
                  <tr key={p.symbol}>
                    <td style={{ ...td, fontWeight: 700 }}>{p.symbol.replace("USDT", "/USDT")}</td>
                    <td style={td}>{money(p.quoteSpent)}<div style={{ fontSize: 9, color: C.muted }}>{Number(p.qty.toPrecision(6))} {p.symbol.replace("USDT", "")}</div></td>
                    <td style={td}>{price(p.entryPrice)}</td>
                    <td style={{ ...td, color: C.blue }}>{price(p.lastPrice)}</td>
                    <td style={{ ...td, color: C.red }}>{price(p.stopLoss)}{p.breakEven && <div style={{ fontSize: 9, color: C.green }}>BREAK-EVEN</div>}</td>
                    <td style={{ ...td, color: C.green }}>{p.takeProfit != null ? price(p.takeProfit) : <span title="No fixed target: the stop follows the price up">TRAILING</span>}</td>
                    <td style={td}>{p.takeProfit != null
                      ? <RangeBar stop={p.stopLoss} entry={p.entryPrice} target={p.takeProfit} current={p.lastPrice} />
                      : <span style={{ fontSize: 10, color: C.muted }}>{p.lastPrice ? `${(((p.lastPrice - p.entryPrice) / p.initialRisk) >= 0 ? "+" : "")}${((p.lastPrice - p.entryPrice) / p.initialRisk).toFixed(2)}R · ${p.setup || ""}` : "—"}</span>}</td>
                    <td style={{ ...td, fontWeight: 700, color: pnlColor(pnl) }}>{money(pnl, true)}</td>
                    <td style={{ ...td, color: C.muted }}>{timeAgo(p.openedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)", gap: 14, minHeight: 320 }}>
        {/* Trade history */}
        <Panel title="⇄ TRADE HISTORY" right={<span>last {Math.min(50, stats.trades)}</span>}>
          {status.trades.length === 0 ? <Empty>No closed trades yet.</Empty> : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>{["PAIR", "ENTRY", "EXIT", "P&L", "R", "REASON", "CLOSED"].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {status.trades.map((t, i) => (
                  <tr key={t.closedAt + i}>
                    <td style={{ ...td, fontWeight: 700 }}>{t.symbol.replace("USDT", "")}</td>
                    <td style={td}>{price(t.entryPrice)}</td>
                    <td style={td}>{price(t.exitPrice)}</td>
                    <td style={{ ...td, fontWeight: 700, color: pnlColor(t.pnl) }}>{money(t.pnl, true)}</td>
                    <td style={{ ...td, color: pnlColor(t.rMultiple) }}>{t.rMultiple >= 0 ? "+" : ""}{t.rMultiple.toFixed(2)}</td>
                    <td style={{ ...td, color: C.soft, fontSize: 10 }}>{t.exitReason.replace(/_/g, " ")}</td>
                    <td style={{ ...td, color: C.muted }}>{timeAgo(t.closedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        {/* Activity log */}
        <Panel title="≡ ACTIVITY">
          {status.events.length === 0 ? <Empty>No activity yet.</Empty> : status.events.map((e, i) => {
            const color = { BUY: C.green, SELL: C.blue, ERROR: C.red, HALT: C.yellow, WARN: C.yellow, START: C.green, STOP: C.muted }[e.type] || C.soft;
            return (
              <div key={e.time + i} style={{ padding: "8px 14px", borderBottom: `1px solid rgba(30,45,66,0.4)`, fontFamily: mono, fontSize: 10, lineHeight: 1.6 }}>
                <span style={{ color, fontWeight: 700, marginRight: 8 }}>{e.type}</span>
                <span style={{ color: C.muted }}>{new Date(e.time).toLocaleTimeString()}</span>
                <div style={{ color: C.soft }}>{e.message}</div>
              </div>
            );
          })}
        </Panel>
      </div>

      {/* Risk settings */}
      <Panel title="⚙ RISK SETTINGS" right={<span>set in server .env</span>} style={{ flexShrink: 0 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", overflow: "hidden" }}>
          {[
            ["Risk per trade", `${config.riskPerTradePct}% of equity`],
            ["Max position", `${config.maxPositionPct}% of equity`],
            ["Max open positions", config.maxOpenPositions],
            ["Daily loss limit", `${config.maxDailyLossPct}%`],
            ...(config.strategy === "trend" ? [
              ["Strategy", status.model?.name || "trend (no model file)"],
              ["Model threshold", status.model?.threshold != null ? `${status.model.threshold}% win probability` : "off"],
              ["Stops", status.model?.params ? `${status.model.params.stopAtr}×ATR, trail ${status.model.params.trailAtr}×ATR` : "—"],
            ] : [
              ["Min confidence", `${config.minConfidence}%`],
              ["Min reward:risk", `1:${config.minRiskReward}`],
              ["Break-even at", `+${config.breakEvenAtR}R`],
            ]),
            ["Cooldown", `${config.cooldownMinutes} min`],
            ["Scan / check", `${config.scanSeconds}s / ${config.monitorSeconds}s`],
          ].map(([k, v]) => (
            <div key={k} style={{ padding: "9px 14px", borderRight: `1px solid ${C.border}`, borderBottom: `1px solid ${C.border}`, marginRight: -1, marginBottom: -1 }}>
              <div style={{ fontFamily: mono, fontSize: 9, color: C.muted, letterSpacing: 1 }}>{k.toUpperCase()}</div>
              <div style={{ fontFamily: mono, fontSize: 12, marginTop: 3 }}>{v}</div>
            </div>
          ))}
        </div>
      </Panel>

      <div style={{ fontFamily: mono, fontSize: 9, color: C.muted, textAlign: "center", padding: "4px 0 8px" }}>
        Past results don't guarantee future returns. Not financial advice.
      </div>

      {showKill && (
        <KillDialog mode={mode} positions={positions.length} busy={action === "kill"}
          onCancel={() => setShowKill(false)} onConfirm={() => control("kill")} />
      )}
    </div>
  );
}
