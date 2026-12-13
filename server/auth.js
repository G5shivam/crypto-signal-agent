// ═══════════════════════════════════════════════════════════════
// Accounts and sessions.
//   • Passwords: scrypt (N=2^15) with a random 16-byte salt per user.
//   • Sessions: 32 random bytes in an HttpOnly, SameSite=Strict cookie.
//     Only the SHA-256 of the token is stored, so a leaked DB cannot log anyone in.
//   • Lockout: 5 wrong passwords lock the account for 15 minutes.
//   • No public sign-up: admins create accounts.
// ═══════════════════════════════════════════════════════════════

import crypto from "crypto";
import { promisify } from "util";
import express from "express";
import { audit } from "./db.js";

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;

export const ROLES = ["admin", "trader", "viewer"];
const ROLE_RANK = { viewer: 1, trader: 2, admin: 3 };
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000;
export const MIN_PASSWORD = 12;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password, stored) {
  const [alg, n, saltB64, keyB64] = String(stored).split("$");
  if (alg !== "scrypt") return false;
  const expected = Buffer.from(keyB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, { ...SCRYPT, N: Number(n) });
  return crypto.timingSafeEqual(key, expected);
}

// Used when the email is unknown, so response time doesn't reveal which emails exist
let dummyHash = null;
async function getDummyHash() {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(16).toString("hex"));
  return dummyHash;
}

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters`;
  if (password.length > 200) return "Password is too long";
  return null;
}

export function validateEmail(email) {
  return typeof email === "string" && email.length <= 254 && EMAIL_RE.test(email);
}

const sha256 = s => crypto.createHash("sha256").update(s).digest("hex");

export function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, disabled: !!u.disabled, accountSize: u.account_size, riskPct: u.risk_pct, createdAt: u.created_at };
}

export async function createUser(db, { email, name, password, role }) {
  if (!validateEmail(email)) throw new Error("Invalid email");
  if (!ROLES.includes(role)) throw new Error("Invalid role");
  const pwErr = validatePassword(password);
  if (pwErr) throw new Error(pwErr);
  const cleanName = String(name || email.split("@")[0]).trim().slice(0, 60) || "User";
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) throw new Error("A user with that email already exists");
  const hash = await hashPassword(password);
  const { lastInsertRowid } = db.prepare(
    "INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)"
  ).run(email.trim(), cleanName, hash, role, Date.now());
  return db.prepare("SELECT * FROM users WHERE id = ?").get(lastInsertRowid);
}

// ─── Cookies ───
export function cookieName(env = process.env) {
  // __Host- prefix forces Secure + Path=/ + no Domain; only possible over HTTPS
  return env.NODE_ENV === "production" ? "__Host-sid" : "sid";
}

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(value, maxAgeSec, env) {
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  return `${cookieName(env)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

export function createSession(db, userId, req) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(sha256(token), userId, now, now + SESSION_TTL_MS, now, req.ip || null, String(req.get?.("user-agent") || "").slice(0, 200));
  return token;
}

// ─── Middleware ───
// Attaches req.user when a valid session cookie is present. Never rejects.
export function sessionMiddleware(db, env = process.env) {
  const name = cookieName(env);
  return (req, res, next) => {
    req.user = null;
    const token = parseCookies(req.headers.cookie)[name];
    if (!token || token.length > 100) return next();
    const now = Date.now();
    const row = db.prepare(
      `SELECT s.token_hash, s.expires_at, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
    ).get(sha256(token));
    if (!row || row.expires_at < now || row.disabled) {
      if (row) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(row.token_hash);
      return next();
    }
    if (now - row.last_seen > 60_000) db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(now, row.token_hash);
    req.user = row;
    req.sessionHash = row.token_hash;
    next();
  };
}

export function requireRole(minRole) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Please log in" });
    if (ROLE_RANK[req.user.role] < ROLE_RANK[minRole]) return res.status(403).json({ error: "You don't have permission to do that" });
    next();
  };
}

// ─── Routes: /api/auth/* and /api/users/* ───
export function authRouter(db, { env = process.env, loginLimiter } = {}) {
  const r = express.Router();

  r.post("/auth/login", loginLimiter || ((q, s, n) => n()), async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== "string" || typeof password !== "string" || password.length > 200 || email.length > 254) {
      return res.status(400).json({ error: "Email and password are required" });
    }
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email.trim());
    const now = Date.now();
    if (!user) {
      await verifyPassword(password, await getDummyHash());
      audit(db, { action: "login_failed", detail: "unknown email", ip: req.ip });
      return res.status(401).json({ error: "Wrong email or password" });
    }
    if (user.locked_until > now) {
      return res.status(429).json({ error: "Too many failed attempts. Try again in 15 minutes." });
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok || user.disabled) {
      if (!ok) {
        const failed = user.failed_logins + 1;
        const lock = failed >= MAX_FAILED ? now + LOCK_MS : 0;
        db.prepare("UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?").run(lock ? 0 : failed, lock, user.id);
        audit(db, { userId: user.id, action: lock ? "account_locked" : "login_failed", ip: req.ip });
      }
      return res.status(401).json({ error: user.disabled && ok ? "This account is disabled" : "Wrong email or password" });
    }
    db.prepare("UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?").run(user.id);
    // Clean up this user's expired sessions while we're here
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").run(user.id, now);
    const token = createSession(db, user.id, req);
    audit(db, { userId: user.id, action: "login", ip: req.ip });
    res.setHeader("Set-Cookie", sessionCookie(token, SESSION_TTL_MS / 1000, env));
    res.json({ user: publicUser(user) });
  });

  r.post("/auth/logout", (req, res) => {
    if (req.sessionHash) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.sessionHash);
    res.setHeader("Set-Cookie", sessionCookie("", 0, env));
    res.json({ ok: true });
  });

  r.get("/auth/me", (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not logged in" });
    res.json({ user: publicUser(req.user) });
  });

  // Own profile: trading settings
  r.patch("/auth/me", requireRole("viewer"), (req, res) => {
    const { name, accountSize, riskPct } = req.body || {};
    const u = req.user;
    const next = { name: u.name, account_size: u.account_size, risk_pct: u.risk_pct };
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim() || name.length > 60) return res.status(400).json({ error: "Invalid name" });
      next.name = name.trim();
    }
    if (accountSize !== undefined) {
      if (!Number.isFinite(accountSize) || accountSize <= 0 || accountSize > 1e10) return res.status(400).json({ error: "Account size must be a positive number" });
      next.account_size = accountSize;
    }
    if (riskPct !== undefined) {
      if (!Number.isFinite(riskPct) || riskPct <= 0 || riskPct > 5) return res.status(400).json({ error: "Risk per trade must be between 0 and 5%" });
      next.risk_pct = riskPct;
    }
    db.prepare("UPDATE users SET name = ?, account_size = ?, risk_pct = ? WHERE id = ?").run(next.name, next.account_size, next.risk_pct, u.id);
    res.json({ user: publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(u.id)) });
  });

  r.post("/auth/password", requireRole("viewer"), async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== "string" || !(await verifyPassword(currentPassword, req.user.password_hash))) {
      return res.status(400).json({ error: "Current password is wrong" });
    }
    const err = validatePassword(newPassword);
    if (err) return res.status(400).json({ error: err });
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(newPassword), req.user.id);
    // Log out every other device
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(req.user.id, req.sessionHash);
    audit(db, { userId: req.user.id, action: "password_changed", ip: req.ip });
    res.json({ ok: true });
  });

  // ─── Admin: user management ───
  r.get("/users", requireRole("admin"), (req, res) => {
    res.json({ users: db.prepare("SELECT * FROM users ORDER BY created_at").all().map(publicUser) });
  });

  r.post("/users", requireRole("admin"), async (req, res) => {
    const { email, name, password, role } = req.body || {};
    try {
      const user = await createUser(db, { email, name, password, role });
      audit(db, { userId: req.user.id, action: "user_created", detail: `${user.email} as ${role}`, ip: req.ip });
      res.status(201).json({ user: publicUser(user) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  r.patch("/users/:id", requireRole("admin"), async (req, res) => {
    const id = Number(req.params.id);
    const target = Number.isInteger(id) && db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    if (!target) return res.status(404).json({ error: "User not found" });
    const { role, disabled, password } = req.body || {};
    if (target.id === req.user.id && (role !== undefined || disabled !== undefined)) {
      return res.status(400).json({ error: "You can't change your own role or disable yourself" });
    }
    if (role !== undefined && !ROLES.includes(role)) return res.status(400).json({ error: "Invalid role" });
    if (disabled !== undefined && typeof disabled !== "boolean") return res.status(400).json({ error: "Invalid disabled flag" });
    if (password !== undefined) {
      const err = validatePassword(password);
      if (err) return res.status(400).json({ error: err });
      db.prepare("UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?").run(await hashPassword(password), id);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    }
    if (role !== undefined) db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id);
    if (disabled !== undefined) {
      db.prepare("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, id);
      if (disabled) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    }
    audit(db, { userId: req.user.id, action: "user_updated", detail: `${target.email}: ${JSON.stringify({ role, disabled, passwordReset: password !== undefined })}`, ip: req.ip });
    res.json({ user: publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id)) });
  });

  return r;
}

// First admin: created from ADMIN_EMAIL + ADMIN_PASSWORD only when no users exist yet
export async function bootstrapAdmin(db, env = process.env) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  if (count > 0 || !env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) return null;
  const user = await createUser(db, { email: env.ADMIN_EMAIL, name: "Admin", password: env.ADMIN_PASSWORD, role: "admin" });
  audit(db, { userId: user.id, action: "admin_bootstrapped" });
  return user;
}
