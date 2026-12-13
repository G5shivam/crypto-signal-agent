import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Chart from "../components/Chart.jsx";
import { api, can, fmtPct, fmtPrice, fmtR, fmtUsd, fmtTime, SYMBOL_RE, TIMEFRAMES } from "../api.js";

const MODES = ["SPOT", "SWING", "SCALP"];

// Live 24h price + change for the watchlist via Binance's public mini-ticker stream
function useLiveTickers(symbols) {
  const [tickers, setTickers] = useState({});
  const key = symbols.join(",");
  useEffect(() => {
    if (!symbols.length) return;
    let disposed = false;
    let ws = null;
    let timer = null;
    let attempt = 0;
    api("/ticker")
      .then(all => {
        if (disposed) return;
        const wanted = new Set(symbols);
        const init = {};
        for (const t of all) if (wanted.has(t.symbol)) init[t.symbol] = { price: t.lastPrice, change: t.priceChangePercent };
        setTickers(prev => ({ ...init, ...prev }));
      })
      .catch(() => {});
    const connect = () => {
      if (disposed) return;
      const streams = symbols.map(s => `${s.toLowerCase()}@miniTicker`).join("/");
      ws = new WebSocket(`wss://stream.binance.com:9443/stream?streams=${streams}`);
      let pending = {};
      let flush = null;
      ws.onopen = () => { attempt = 0; };
      ws.onmessage = ev => {
        let d;
        try { d = JSON.parse(ev.data).data; } catch { return; }
        if (!d?.s) return;
        const price = +d.c;
        const open = +d.o;
        pending[d.s] = { price, change: open ? ((price - open) / open) * 100 : 0 };
        // Batch updates: one render per 500 ms, not one per message
        if (!flush) flush = setTimeout(() => { setTickers(prev => ({ ...prev, ...pending })); pending = {}; flush = null; }, 500);
      };
      ws.onclose = () => { if (!disposed) timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt++)); };
      ws.onerror = () => ws.close();
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (ws) { ws.onclose = null; ws.close(); }
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return tickers;
}

function Watchlist({ symbols, selected, onSelect, onSave, tickers }) {
  const [adding, setAdding] = useState("");
  const [error, setError] = useState(null);

  async function add(e) {
    e.preventDefault();
    let s = adding.trim().toUpperCase();
    if (s && !/USDT$|USDC$|BTC$|ETH$|FDUSD$/.test(s)) s += "USDT";
    if (!SYMBOL_RE.test(s)) return setError("Use a Binance symbol like SOLUSDT");
    if (symbols.includes(s)) return setError("Already in your list");
    try {
      await api(`/candles/${s}?interval=1d&limit=10`); // confirms the market exists
    } catch {
      return setError(`${s} isn't a Binance spot market`);
    }
    setError(null);
    setAdding("");
    onSave([...symbols, s]);
  }

  return (
    <aside className="watch">
      <form onSubmit={add} style={{ padding: 8, borderBottom: "1px solid var(--border)" }}>
        <input className="input" placeholder="Add symbol (e.g. SOL)" value={adding} onChange={e => setAdding(e.target.value)} maxLength={20} aria-label="Add symbol" />
        {error && <div className="down" style={{ fontSize: 11, marginTop: 4 }}>{error}</div>}
      </form>
      <div style={{ overflow: "auto", flex: 1 }}>
        {symbols.map(s => {
          const t = tickers[s];
          return (
            <div key={s} role="button" tabIndex={0} className={`watch-row ${s === selected ? "active" : ""}`} onClick={() => onSelect(s)} onKeyDown={e => e.key === "Enter" && onSelect(s)}>
              <b>{s.replace(/USDT$/, "")}<span className="muted" style={{ fontWeight: 400 }}>{s.endsWith("USDT") ? "/USDT" : ""}</span></b>
              <span className="mono">{fmtPrice(t?.price)}</span>
              <span className={`mono ${t?.change >= 0 ? "up" : "down"}`} style={{ fontSize: 11 }}>{fmtPct(t?.change)}</span>
              {symbols.length > 1 && (
                <button className="rm" style={{ background: "none", border: 0, fontSize: 11, justifySelf: "end" }} aria-label={`Remove ${s}`}
                  onClick={e => { e.stopPropagation(); onSave(symbols.filter(x => x !== s)); }}>remove</button>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function TrackRecord({ title, t }) {
  if (!t) return null;
  if (!t.trades) return <div className="muted" style={{ fontSize: 12 }}>{title}: no graded trades yet.</div>;
  return (
    <div style={{ fontSize: 12 }}>
      <div className="muted">{title}: {t.trades} graded trade{t.trades === 1 ? "" : "s"}{!t.enoughData && ` (need ${t.minTrades} before trusting it)`}</div>
      <div className="mono">
        win {t.winRate?.toFixed(0)}% · avg <span className={t.avgR >= 0 ? "up" : "down"}>{fmtR(t.avgR)}</span> · PF {t.profitFactor?.toFixed(2) ?? "—"}
      </div>
    </div>
  );
}

function PlanPanel({ user, symbol, timeframe, lastPrice, result, setResult, onAlertsCreated }) {
  const [mode, setMode] = useState("SPOT");
  const [useAI, setUseAI] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [alertMsg, setAlertMsg] = useState(null);
  const [, tick] = useState(0);
  const plan = result?.symbol === symbol && result?.plan?.timeframe === timeframe ? result.plan : null;

  // Re-render every 30s so "stale" status updates
  useEffect(() => {
    const id = setInterval(() => tick(x => x + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  async function analyze() {
    setBusy(true);
    setError(null);
    setAlertMsg(null);
    try {
      setResult(await api("/signal", { method: "POST", body: { symbol, timeframe, mode, useAI } }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function createAlerts() {
    const long = plan.side === "LONG";
    const levels = [
      { price: plan.stop, direction: long ? "below" : "above", note: "Stop-loss level" },
      { price: plan.tp1, direction: long ? "above" : "below", note: "Target 1: take half, stop to break-even" },
      { price: plan.tp2, direction: long ? "above" : "below", note: "Target 2" },
    ];
    try {
      for (const l of levels) await api("/alerts", { method: "POST", body: { symbol, ...l } });
      setAlertMsg("Alerts set for stop, TP1 and TP2.");
      onAlertsCreated?.();
    } catch (err) {
      setAlertMsg(err.message);
    }
  }

  const stale = plan && Date.now() > plan.validUntil;
  const tradable = plan && (plan.verdict === "TAKE" || plan.verdict === "WATCH");
  const pctFrom = p => (plan && Number.isFinite(p) ? ((p - plan.entry) / plan.entry) * 100 : null);
  const distance = plan && lastPrice && plan.entry ? ((lastPrice - plan.entry) / plan.entry) * 100 : null;
  const chased = tradable && lastPrice && (plan.side === "LONG" ? lastPrice > plan.chaseLimit : lastPrice < plan.chaseLimit);

  return (
    <aside className="plan">
      <div>
        <div className="muted" style={{ fontSize: 11 }}>TRADE PLAN</div>
        <div style={{ fontSize: 16, fontWeight: 700 }}>{symbol} · {timeframe}</div>
      </div>

      {can(user, "trader") ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div className="seg" role="group" aria-label="Style">
            {MODES.map(m => <button key={m} className={m === mode ? "on" : ""} onClick={() => setMode(m)}>{m}</button>)}
          </div>
          <label style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12 }}>
            <input type="checkbox" checked={useAI} onChange={e => setUseAI(e.target.checked)} /> AI analyst
          </label>
          <button className="btn primary" style={{ width: "100%" }} onClick={analyze} disabled={busy}>
            {busy ? "Analysing…" : plan ? "Re-analyse" : "Analyse this market"}
          </button>
        </div>
      ) : (
        <div className="muted">Your account can view charts only. Ask an admin for trader access to get trade plans.</div>
      )}

      {error && <div className="error">{error}</div>}

      {plan && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className={`verdict ${plan.verdict}`}>{plan.verdict}</span>
            {plan.side !== "NONE" && <b className={plan.side === "LONG" ? "up" : "down"}>{plan.side === "LONG" ? "BUY / LONG" : "SELL / SHORT"}</b>}
            {plan.confidence !== null && <span className="muted" title="The engine's own score, not a measured win rate. The Journal measures the real hit rate.">score {plan.confidence}/100 (uncalibrated)</span>}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            {plan.engine === "rule-based" ? "Rule engine" : "AI analyst"} · {fmtTime(plan.createdAt)}
            {stale ? <b className="down"> · STALE, re-analyse</b> : ` · valid until ${fmtTime(plan.validUntil)}`}
          </div>

          {tradable && (
            <>
              <table className="levels">
                <tbody>
                  <tr><td>Target 2</td><td className="up">{fmtPrice(plan.tp2)}</td><td>{fmtPct(pctFrom(plan.tp2))}</td><td>{fmtR(plan.rrTp2)}</td></tr>
                  <tr><td>Target 1 (take ½)</td><td className="up">{fmtPrice(plan.tp1)}</td><td>{fmtPct(pctFrom(plan.tp1))}</td><td>{fmtR(plan.rrTp1)}</td></tr>
                  <tr><td>Entry</td><td style={{ color: "var(--blue)" }}>{fmtPrice(plan.entry)}</td><td /><td /></tr>
                  <tr><td>Don't chase past</td><td>{fmtPrice(plan.chaseLimit)}</td><td>{fmtPct(pctFrom(plan.chaseLimit))}</td><td /></tr>
                  <tr><td>Stop-loss</td><td className="down">{fmtPrice(plan.stop)}</td><td>{fmtPct(pctFrom(plan.stop))}</td><td>-1.00R</td></tr>
                </tbody>
              </table>
              <div className="kv">
                <span>Price now</span><span>{fmtPrice(lastPrice)} ({fmtPct(distance)} vs entry)</span>
                <span>Position size</span><span>{plan.size.qty} {symbol.replace(/USDT$/, "")}</span>
                <span>Position value</span><span>{fmtUsd(plan.size.notional)}</span>
                <span>Money at risk</span><span className="down">{fmtUsd(plan.size.riskAmount)}</span>
                <span>Fees + slippage</span><span>{plan.costR.toFixed(2)}R</span>
                <span>If both targets hit</span><span className="up">{fmtR(plan.blendedNetR)} net</span>
              </div>
              {chased && <div className="error">Price is already past the don't-chase level. Wait for a pullback or skip.</div>}
              <div className="muted" style={{ fontSize: 11 }}>
                Sized for {fmtUsd(user.accountSize)} account at {user.riskPct}% risk. Change in Settings.
              </div>
              <button className="btn" onClick={createAlerts}>Set alerts at stop &amp; targets</button>
              {alertMsg && <div className="muted" style={{ fontSize: 12 }}>{alertMsg}</div>}
            </>
          )}

          {plan.notes?.length > 0 && <ul className="notes">{plan.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          {plan.reason && <div style={{ fontSize: 12 }}><div className="muted" style={{ fontSize: 11 }}>WHY</div>{plan.reason}</div>}
          {plan.warning && <div style={{ fontSize: 12 }}><div className="muted" style={{ fontSize: 11 }}>MAIN RISK</div>{plan.warning}</div>}

          <div className="card" style={{ padding: 10 }}>
            <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>TRACK RECORD OF THIS ENGINE ({timeframe})</div>
            <TrackRecord title={symbol} t={result.trackRecord?.symbol} />
            <TrackRecord title="All markets" t={result.trackRecord?.all} />
          </div>
        </>
      )}

      <div className="muted" style={{ fontSize: 11, marginTop: "auto" }}>
        Plans are research, not financial advice. Every plan is logged and graded automatically in the Journal.
      </div>
    </aside>
  );
}

export default function Workspace({ user, onAlertsCreated }) {
  const [symbols, setSymbols] = useState([]);
  const [symbol, setSymbol] = useState(() => sessionStorage.getItem("ws.symbol") || "BTCUSDT");
  const [timeframe, setTimeframe] = useState(() => sessionStorage.getItem("ws.tf") || "1H");
  const [result, setResult] = useState(null);
  const [lastPrice, setLastPrice] = useState(null);
  const [status, setStatus] = useState("connecting");
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);
  const tickers = useLiveTickers(symbols);
  const saveSeq = useRef(0);

  useEffect(() => {
    api("/watchlist").then(d => setSymbols(d.symbols)).catch(err => setError(err.message));
  }, []);
  useEffect(() => { sessionStorage.setItem("ws.symbol", symbol); setLastPrice(null); }, [symbol]);
  useEffect(() => { sessionStorage.setItem("ws.tf", timeframe); }, [timeframe]);

  // Past signals for this market, drawn as arrows on the chart
  const loadHistory = useCallback(() => {
    api(`/journal?symbol=${symbol}`).then(d => setHistory(d.signals)).catch(() => {});
  }, [symbol]);
  useEffect(loadHistory, [loadHistory, result]);

  const markers = useMemo(
    () => history.filter(h => h.timeframe === timeframe).map(h => ({ time: h.createdAt, side: h.side, label: h.outcome ? `${h.side === "LONG" ? "BUY" : "SELL"} ${fmtR(h.resultR)}` : undefined })),
    [history, timeframe]
  );

  async function saveWatchlist(next) {
    const seq = ++saveSeq.current;
    const prev = symbols;
    setSymbols(next);
    try {
      const d = await api("/watchlist", { method: "PUT", body: { symbols: next } });
      if (seq === saveSeq.current) setSymbols(d.symbols);
    } catch (err) {
      if (seq === saveSeq.current) { setSymbols(prev); setError(err.message); }
    }
    if (!next.includes(symbol) && next.length) setSymbol(next[0]);
  }

  return (
    <div className="workspace">
      <Watchlist symbols={symbols} selected={symbol} onSelect={setSymbol} onSave={saveWatchlist} tickers={tickers} />
      <section className="chart-col">
        <div className="chart-bar">
          <b style={{ fontSize: 15 }}>{symbol}</b>
          <span className="mono">{fmtPrice(lastPrice ?? tickers[symbol]?.price)}</span>
          <span className={`mono ${tickers[symbol]?.change >= 0 ? "up" : "down"}`}>{fmtPct(tickers[symbol]?.change)} 24h</span>
          <div className="seg" role="group" aria-label="Timeframe">
            {TIMEFRAMES.map(tf => <button key={tf} className={tf === timeframe ? "on" : ""} onClick={() => setTimeframe(tf)}>{tf}</button>)}
          </div>
          <span className="spacer" />
          <span style={{ fontSize: 11, color: status === "live" ? "var(--green)" : "var(--amber)" }}>● {status === "live" ? "LIVE" : status.toUpperCase()}</span>
        </div>
        {error && <div className="error" style={{ margin: 8 }}>{error}</div>}
        <Chart symbol={symbol} timeframe={timeframe} plan={result?.symbol === symbol && result?.plan?.timeframe === timeframe ? result.plan : null}
          markers={markers} onPrice={setLastPrice} onStatus={setStatus} />
      </section>
      <PlanPanel user={user} symbol={symbol} timeframe={timeframe} lastPrice={lastPrice} result={result} setResult={setResult} onAlertsCreated={onAlertsCreated} />
    </div>
  );
}
