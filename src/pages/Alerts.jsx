import { useEffect, useState } from "react";
import { api, fmtPrice, fmtTime, SYMBOL_RE } from "../api.js";

export default function Alerts({ onSeen }) {
  const [alerts, setAlerts] = useState([]);
  const [form, setForm] = useState({ symbol: sessionStorage.getItem("ws.symbol") || "BTCUSDT", direction: "above", price: "", note: "" });
  const [error, setError] = useState(null);
  const [permission, setPermission] = useState(typeof Notification !== "undefined" ? Notification.permission : "unsupported");

  const load = () => api("/alerts").then(d => setAlerts(d.alerts)).catch(err => setError(err.message));
  useEffect(() => {
    load();
    api("/alerts/seen", { method: "POST" }).then(() => onSeen?.()).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function add(e) {
    e.preventDefault();
    const symbol = form.symbol.trim().toUpperCase();
    const price = Number(form.price);
    if (!SYMBOL_RE.test(symbol)) return setError("Invalid symbol");
    if (!(price > 0)) return setError("Enter a price above zero");
    try {
      await api("/alerts", { method: "POST", body: { symbol, direction: form.direction, price, note: form.note } });
      setForm(f => ({ ...f, price: "", note: "" }));
      setError(null);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove(id) {
    try { await api(`/alerts/${id}`, { method: "DELETE" }); load(); } catch (err) { setError(err.message); }
  }

  const active = alerts.filter(a => !a.triggeredAt);
  const fired = alerts.filter(a => a.triggeredAt);
  return (
    <div className="grid2">
      <form className="card" onSubmit={add}>
        <h2>New price alert</h2>
        {error && <div className="error">{error}</div>}
        <div className="field"><label>Symbol</label><input className="input" value={form.symbol} maxLength={20} onChange={e => setForm({ ...form, symbol: e.target.value })} /></div>
        <div className="field">
          <label>When price goes</label>
          <select className="input" value={form.direction} onChange={e => setForm({ ...form, direction: e.target.value })}>
            <option value="above">At or above</option>
            <option value="below">At or below</option>
          </select>
        </div>
        <div className="field"><label>Price</label><input className="input" inputMode="decimal" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /></div>
        <div className="field"><label>Note (optional)</label><input className="input" maxLength={140} value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} /></div>
        <button className="btn primary">Create alert</button>
        {permission === "default" && (
          <button type="button" className="btn" style={{ marginLeft: 8 }} onClick={() => Notification.requestPermission().then(setPermission)}>Enable desktop notifications</button>
        )}
        <p className="muted" style={{ fontSize: 11, marginTop: 10 }}>Checked every 10 seconds on the server, so alerts fire even when this tab is closed. You see them next time you open the app.</p>
      </form>
      <div className="card">
        <h2>Active ({active.length})</h2>
        <AlertTable rows={active} onRemove={remove} />
        <h2 style={{ marginTop: 20 }}>Triggered</h2>
        <AlertTable rows={fired} onRemove={remove} fired />
      </div>
    </div>
  );
}

function AlertTable({ rows, onRemove, fired }) {
  if (!rows.length) return <p className="muted">None.</p>;
  return (
    <table className="table">
      <tbody>
        {rows.map(a => (
          <tr key={a.id}>
            <td><b>{a.symbol}</b></td>
            <td>{a.direction === "above" ? "≥" : "≤"} <span className="mono">{fmtPrice(a.price)}</span></td>
            <td className="muted">{fired ? `${fmtTime(a.triggeredAt)} @ ${fmtPrice(a.triggeredPrice)}` : a.note}</td>
            <td style={{ textAlign: "right" }}><button className="btn small" onClick={() => onRemove(a.id)}>Delete</button></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
