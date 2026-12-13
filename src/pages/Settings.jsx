import { useState } from "react";
import { api, MIN_PASSWORD_HINT } from "../api.js";

export default function Settings({ user, onUser }) {
  const [form, setForm] = useState({ name: user.name, accountSize: String(user.accountSize), riskPct: String(user.riskPct) });
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);
  const [pw, setPw] = useState({ currentPassword: "", newPassword: "", confirm: "" });
  const [pwMsg, setPwMsg] = useState(null);
  const [pwError, setPwError] = useState(null);

  async function save(e) {
    e.preventDefault();
    setMsg(null);
    setError(null);
    try {
      const { user: u } = await api("/auth/me", { method: "PATCH", body: { name: form.name, accountSize: Number(form.accountSize), riskPct: Number(form.riskPct) } });
      onUser(u);
      setMsg("Saved.");
    } catch (err) {
      setError(err.message);
    }
  }

  async function changePassword(e) {
    e.preventDefault();
    setPwMsg(null);
    setPwError(null);
    if (pw.newPassword !== pw.confirm) return setPwError("New passwords don't match");
    try {
      await api("/auth/password", { method: "POST", body: { currentPassword: pw.currentPassword, newPassword: pw.newPassword } });
      setPw({ currentPassword: "", newPassword: "", confirm: "" });
      setPwMsg("Password changed. Other devices were signed out.");
    } catch (err) {
      setPwError(err.message);
    }
  }

  const riskUsd = (Number(form.accountSize) * Number(form.riskPct)) / 100;
  return (
    <div className="grid2">
      <form className="card" onSubmit={save}>
        <h2>Trading settings</h2>
        {error && <div className="error">{error}</div>}
        {msg && <div className="ok-msg">{msg}</div>}
        <div className="field"><label>Name</label><input className="input" maxLength={60} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label>Account size (USD)</label><input className="input" inputMode="decimal" value={form.accountSize} onChange={e => setForm({ ...form, accountSize: e.target.value })} /></div>
        <div className="field">
          <label>Risk per trade (% of account, max 5)</label>
          <input className="input" inputMode="decimal" value={form.riskPct} onChange={e => setForm({ ...form, riskPct: e.target.value })} />
        </div>
        <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
          {Number.isFinite(riskUsd) && riskUsd > 0 ? `Each stop-out costs about $${riskUsd.toFixed(2)}.` : ""} Professionals usually risk 0.5–1% per trade, so a losing streak of 10 costs under 10%.
        </p>
        <button className="btn primary">Save</button>
      </form>
      <form className="card" onSubmit={changePassword}>
        <h2>Change password</h2>
        {pwError && <div className="error">{pwError}</div>}
        {pwMsg && <div className="ok-msg">{pwMsg}</div>}
        <div className="field"><label>Current password</label><input className="input" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={e => setPw({ ...pw, currentPassword: e.target.value })} /></div>
        <div className="field"><label>New password ({MIN_PASSWORD_HINT})</label><input className="input" type="password" autoComplete="new-password" value={pw.newPassword} onChange={e => setPw({ ...pw, newPassword: e.target.value })} /></div>
        <div className="field"><label>Confirm new password</label><input className="input" type="password" autoComplete="new-password" value={pw.confirm} onChange={e => setPw({ ...pw, confirm: e.target.value })} /></div>
        <button className="btn primary">Change password</button>
      </form>
    </div>
  );
}
