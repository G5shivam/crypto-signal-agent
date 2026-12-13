import { useEffect, useState } from "react";
import { api, can, fmtPrice, fmtR, fmtTime } from "../api.js";

const OUTCOME = {
  stopped: "Stopped out",
  tp1_then_breakeven: "TP1, then break-even",
  tp2: "Hit TP2",
  expired: "Expired",
};

export default function Journal({ user }) {
  const [scope, setScope] = useState("mine");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    const load = () => api(`/journal?scope=${scope}`).then(d => live && (setData(d), setError(null))).catch(err => live && setError(err.message));
    load();
    const id = setInterval(load, 60_000);
    return () => { live = false; clearInterval(id); };
  }, [scope]);

  const s = data?.stats;
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Signal journal</h2>
        {can(user, "trader") && (
          <div className="seg">
            <button className={scope === "mine" ? "on" : ""} onClick={() => setScope("mine")}>Mine</button>
            <button className={scope === "all" ? "on" : ""} onClick={() => setScope("all")}>Whole team</button>
          </div>
        )}
      </div>
      <p className="muted" style={{ marginBottom: 12, fontSize: 12 }}>
        Every plan is graded against real prices: enter at entry, take half at TP1 and move the stop to break-even, close the rest at TP2 or after 48 candles. Fees and slippage included.
      </p>
      {error && <div className="error">{error}</div>}
      {s && (
        <div className="stats">
          <div><span className="muted">Graded trades</span><b>{s.trades}</b></div>
          <div><span className="muted">Win rate</span><b>{s.winRate === null ? "—" : `${s.winRate.toFixed(0)}%`}</b></div>
          <div><span className="muted">Avg per trade</span><b className={s.avgR >= 0 ? "up" : "down"}>{fmtR(s.avgR)}</b></div>
          <div><span className="muted">Total</span><b className={s.totalR >= 0 ? "up" : "down"}>{s.trades ? fmtR(s.totalR) : "—"}</b></div>
          <div><span className="muted">Profit factor</span><b>{s.profitFactor?.toFixed(2) ?? "—"}</b></div>
        </div>
      )}
      {s && s.trades < 30 && <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>Fewer than 30 graded trades: treat these numbers as noise for now.</p>}
      <div style={{ overflow: "auto" }}>
        <table className="table">
          <thead>
            <tr><th>Time</th><th>Market</th><th>TF</th><th>Side</th><th>Engine</th><th title="Engine score, uncalibrated">Score</th><th>Entry</th><th>Stop</th><th>TP1</th><th>TP2</th><th>Status</th><th>Result</th></tr>
          </thead>
          <tbody>
            {data?.signals.map(x => (
              <tr key={x.id} title={x.reason}>
                <td>{fmtTime(x.createdAt)}</td>
                <td><b>{x.symbol}</b></td>
                <td>{x.timeframe}</td>
                <td className={x.side === "LONG" ? "up" : x.side === "SHORT" ? "down" : "muted"}>{x.side}</td>
                <td className="muted">{x.engine}</td>
                <td className="num">{x.confidence ?? "—"}</td>
                <td className="num">{fmtPrice(x.entry)}</td>
                <td className="num">{fmtPrice(x.stop)}</td>
                <td className="num">{fmtPrice(x.tp1)}</td>
                <td className="num">{fmtPrice(x.tp2)}</td>
                <td>{x.status === "open" ? <span style={{ color: "var(--blue)" }}>Open</span> : x.status === "no_trade" ? <span className="muted">No trade</span> : OUTCOME[x.outcome] || x.outcome}</td>
                <td className={`num ${x.resultR > 0 ? "up" : x.resultR < 0 ? "down" : ""}`}>{x.status === "closed" ? fmtR(x.resultR) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.signals.length && <p className="muted" style={{ padding: 12 }}>No signals yet. Analyse a market on the Trade page.</p>}
      </div>
    </div>
  );
}
