import { useEffect, useState } from "react";
import { api, fmtTime, MIN_PASSWORD_HINT } from "../api.js";

const ROLE_HELP = { admin: "everything, incl. users and bot", trader: "charts, trade plans, alerts", viewer: "charts and alerts only" };

export default function Users({ user: me }) {
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({ email: "", name: "", password: "", role: "trader" });
  const [error, setError] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = () => api("/users").then(d => setUsers(d.users)).catch(err => setError(err.message));
  useEffect(() => { load(); }, []);

  async function create(e) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await api("/users", { method: "POST", body: form });
      setMsg(`Created ${form.email}. Share the password with them privately; they can change it in Settings.`);
      setForm({ email: "", name: "", password: "", role: "trader" });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function update(id, body, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return false;
    setError(null);
    setMsg(null);
    try {
      await api(`/users/${id}`, { method: "PATCH", body });
      load();
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    }
  }

  function resetPassword(u) {
    const password = window.prompt(`New password for ${u.email} (${MIN_PASSWORD_HINT}):`);
    if (password) update(u.id, { password }).then(ok => ok && setMsg(`Password reset for ${u.email}. They were signed out everywhere.`));
  }

  return (
    <div className="grid2">
      <form className="card" onSubmit={create}>
        <h2>Add a user</h2>
        {error && <div className="error">{error}</div>}
        {msg && <div className="ok-msg">{msg}</div>}
        <div className="field"><label>Email</label><input className="input" type="email" required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
        <div className="field"><label>Name</label><input className="input" maxLength={60} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label>Temporary password ({MIN_PASSWORD_HINT})</label><input className="input" type="password" autoComplete="new-password" required value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></div>
        <div className="field">
          <label>Role</label>
          <select className="input" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
            {Object.entries(ROLE_HELP).map(([r, h]) => <option key={r} value={r}>{r}: {h}</option>)}
          </select>
        </div>
        <button className="btn primary">Create user</button>
      </form>
      <div className="card" style={{ overflow: "auto" }}>
        <h2>Users ({users.length})</h2>
        <table className="table">
          <thead><tr><th>Email</th><th>Role</th><th>Created</th><th /></tr></thead>
          <tbody>
            {users.map(u => (
              <tr key={u.id} style={{ opacity: u.disabled ? 0.5 : 1 }}>
                <td>{u.email}<div className="muted" style={{ fontSize: 11 }}>{u.name}{u.disabled ? " · disabled" : ""}</div></td>
                <td>
                  {u.id === me.id ? u.role : (
                    <select className="input" style={{ padding: "2px 6px" }} value={u.role} onChange={e => update(u.id, { role: e.target.value })}>
                      {Object.keys(ROLE_HELP).map(r => <option key={r}>{r}</option>)}
                    </select>
                  )}
                </td>
                <td className="muted">{fmtTime(u.createdAt)}</td>
                <td style={{ textAlign: "right", display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  <button className="btn small" onClick={() => resetPassword(u)}>Reset password</button>
                  {u.id !== me.id && (
                    <button className={`btn small ${u.disabled ? "" : "danger"}`}
                      onClick={() => update(u.id, { disabled: !u.disabled }, u.disabled ? null : `Disable ${u.email}? They are signed out immediately.`)}>
                      {u.disabled ? "Enable" : "Disable"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
