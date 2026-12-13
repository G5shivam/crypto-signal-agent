// Small fetch wrapper: same-origin cookies, JSON in/out, readable errors.
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch("/api" + path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Can't reach the server. Check your connection.", 0);
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    // Session ended (expired, logged out elsewhere, account disabled)
    if (res.status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event("auth:expired"));
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  }
  return data;
}

// ─── Formatting ───
export function fmtPrice(p) {
  if (p === null || p === undefined || !Number.isFinite(Number(p))) return "—";
  const n = Number(p);
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 5 : 8;
  return n.toLocaleString(undefined, { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits });
}
export const fmtUsd = n => (Number.isFinite(n) ? n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 }) : "—");
export const fmtPct = (n, d = 2) => (Number.isFinite(n) ? `${n >= 0 ? "+" : ""}${n.toFixed(d)}%` : "—");
export const fmtR = n => (Number.isFinite(n) ? `${n >= 0 ? "+" : ""}${n.toFixed(2)}R` : "—");
export const fmtTime = t => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

export const TIMEFRAMES = ["1m", "5m", "15m", "1H", "4H", "1D"];
export const TF_INTERVAL = { "1m": "1m", "5m": "5m", "15m": "15m", "1H": "1h", "4H": "4h", "1D": "1d" };
export const TF_SECONDS = { "1m": 60, "5m": 300, "15m": 900, "1H": 3600, "4H": 14400, "1D": 86400 };
export const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;
export const ROLE_RANK = { viewer: 1, trader: 2, admin: 3 };
export const can = (user, role) => !!user && ROLE_RANK[user.role] >= ROLE_RANK[role];
export const MIN_PASSWORD_HINT = "at least 12 characters";
