import React, { useCallback, useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import { api, can, fmtPrice } from "./api.js";
import Login from "./pages/Login.jsx";
import Workspace from "./pages/Workspace.jsx";
import Journal from "./pages/Journal.jsx";
import Alerts from "./pages/Alerts.jsx";
import Settings from "./pages/Settings.jsx";
import Users from "./pages/Users.jsx";
import BotDashboard from "./BotDashboard.jsx";

const PAGES = [
  { path: "trade", label: "Trade", role: "viewer" },
  { path: "journal", label: "Journal", role: "viewer" },
  { path: "alerts", label: "Alerts", role: "viewer" },
  { path: "bot", label: "Bot", role: "admin" },
  { path: "users", label: "Users", role: "admin" },
  { path: "settings", label: "Settings", role: "viewer" },
];

function useHashRoute() {
  const read = () => window.location.hash.replace(/^#\/?/, "").split("?")[0] || "trade";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

// Polls for triggered alerts; shows a toast and (if allowed) a desktop notification
function useAlertWatcher(enabled) {
  const [unseen, setUnseen] = useState(0);
  const [toast, setToast] = useState(null);
  const known = useRef(null);
  const check = useCallback(async () => {
    try {
      const { alerts, unseen: n } = await api("/alerts");
      const fired = alerts.filter(a => a.triggeredAt && !a.seen);
      if (known.current) {
        const fresh = fired.filter(a => !known.current.has(a.id));
        if (fresh.length) {
          const a = fresh[0];
          const text = `${a.symbol} ${a.direction === "above" ? "rose to" : "fell to"} ${fmtPrice(a.triggeredPrice)}${a.note ? ` · ${a.note}` : ""}`;
          setToast(text);
          if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification("Price alert", { body: text });
        }
      }
      known.current = new Set(fired.map(a => a.id));
      setUnseen(n);
    } catch {}
  }, []);
  useEffect(() => {
    if (!enabled) return;
    check();
    const id = setInterval(check, 15_000);
    return () => clearInterval(id);
  }, [enabled, check]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 10_000);
    return () => clearTimeout(id);
  }, [toast]);
  return { unseen, toast, dismiss: () => setToast(null), refresh: check, clear: () => setUnseen(0) };
}

function App() {
  const [user, setUser] = useState(undefined); // undefined = checking, null = logged out
  const route = useHashRoute();
  const alerts = useAlertWatcher(!!user);

  useEffect(() => {
    api("/auth/me").then(d => setUser(d.user)).catch(() => setUser(null));
    const onExpired = () => setUser(null);
    window.addEventListener("auth:expired", onExpired);
    return () => window.removeEventListener("auth:expired", onExpired);
  }, []);

  async function logout() {
    try { await api("/auth/logout", { method: "POST" }); } catch {}
    sessionStorage.clear();
    setUser(null);
  }

  if (user === undefined) return <div className="login muted">Loading…</div>;
  if (!user) return <Login onLogin={setUser} />;

  const page = PAGES.find(p => p.path === route && can(user, p.role)) || PAGES[0];
  let content;
  switch (page.path) {
    case "journal": content = <Journal user={user} />; break;
    case "alerts": content = <Alerts onSeen={alerts.clear} />; break;
    case "bot": content = <BotDashboard />; break;
    case "users": content = <Users user={user} />; break;
    case "settings": content = <Settings user={user} onUser={setUser} />; break;
    default: content = <Workspace user={user} onAlertsCreated={alerts.refresh} />;
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">Crypto<span>Agent</span></div>
        <nav className="nav">
          {PAGES.filter(p => can(user, p.role)).map(p => (
            <a key={p.path} href={`#/${p.path}`} className={p.path === page.path ? "active" : ""}>
              {p.label}
              {p.path === "alerts" && alerts.unseen > 0 && <span className="badge">{alerts.unseen}</span>}
            </a>
          ))}
        </nav>
        <span className="spacer" />
        <span className="muted">{user.name} · {user.role}</span>
        <button className="btn small" onClick={logout}>Log out</button>
      </header>
      <main className={`page ${page.path === "trade" || page.path === "bot" ? "full" : ""}`}>{content}</main>
      {alerts.toast && (
        <div className="toast" role="status">
          <b>Price alert</b>
          <div>{alerts.toast}</div>
          <button className="btn small" style={{ marginTop: 6 }} onClick={alerts.dismiss}>Dismiss</button>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
