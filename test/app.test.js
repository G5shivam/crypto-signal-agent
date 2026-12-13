import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../server/db.js";
import { createApp } from "../server/app.js";
import { createUser } from "../server/auth.js";
import { checkAlerts, gradeOpenSignals } from "../server/trader.js";

const PW = "correct horse battery";
let server, base, db;
const prices = { BTCUSDT: 100 };
const market = {
  fetchAllPrices: async () => prices,
  fetchTickerStats: async () => [],
  fetchKlines: async () => [{ time: Date.now() + 1, closeTime: Date.now() + 2, open: 100, high: 101, low: 94, close: 95, volume: 1 }],
  calculateIndicators: () => ({}),
  analyzeSymbol: async () => ({ signal: { signal: "BUY", confidence: 70, entry: 100, stopLoss: 95, takeProfit: 115, engine: "rule-based" } }),
};

before(async () => {
  db = openDb(":memory:");
  await createUser(db, { email: "admin@test.dev", password: PW, role: "admin" });
  await createUser(db, { email: "trader@test.dev", password: PW, role: "trader" });
  await createUser(db, { email: "viewer@test.dev", password: PW, role: "viewer" });
  await createUser(db, { email: "lock@test.dev", password: PW, role: "viewer" });
  const app = createApp({ db, market, env: { TRUST_PROXY_HOPS: "0", RATE_LIMIT_LOGIN: "100" } });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(path, { method = "GET", body, cookie, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, headers: res.headers };
}

async function login(email) {
  const r = await call("/api/auth/login", { method: "POST", body: { email, password: PW } });
  assert.equal(r.status, 200);
  const set = r.headers.get("set-cookie");
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  return set.split(";")[0];
}

test("market data needs a login", async () => {
  assert.equal((await call("/api/prices")).status, 401);
  assert.equal((await call("/api/health")).status, 200);
});

test("security headers are set", async () => {
  const r = await call("/api/health");
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("x-powered-by"), null);
});

test("wrong password is rejected with a generic message", async () => {
  const a = await call("/api/auth/login", { method: "POST", body: { email: "trader@test.dev", password: "nope nope nope" } });
  const b = await call("/api/auth/login", { method: "POST", body: { email: "nobody@test.dev", password: "nope nope nope" } });
  assert.equal(a.status, 401);
  assert.equal(a.data.error, b.data.error);
});

test("account locks after 5 wrong passwords", async () => {
  for (let i = 0; i < 5; i++) await call("/api/auth/login", { method: "POST", body: { email: "lock@test.dev", password: "wrong password!" } });
  const r = await call("/api/auth/login", { method: "POST", body: { email: "lock@test.dev", password: PW } });
  assert.equal(r.status, 429);
});

test("session works, logout ends it", async () => {
  const cookie = await login("viewer@test.dev");
  assert.equal((await call("/api/auth/me", { cookie })).data.user.role, "viewer");
  assert.equal((await call("/api/prices", { cookie })).status, 200);
  await call("/api/auth/logout", { method: "POST", cookie });
  assert.equal((await call("/api/auth/me", { cookie })).status, 401);
});

test("cross-site POST is blocked", async () => {
  const cookie = await login("trader@test.dev");
  const r = await call("/api/signal", { method: "POST", cookie, body: { symbol: "BTCUSDT" }, headers: { origin: "https://evil.example" } });
  assert.equal(r.status, 403);
});

test("viewer can't request signals; trader gets a plan that is journaled", async () => {
  const v = await login("viewer@test.dev");
  assert.equal((await call("/api/signal", { method: "POST", cookie: v, body: { symbol: "BTCUSDT" } })).status, 403);
  const t = await login("trader@test.dev");
  const r = await call("/api/signal", { method: "POST", cookie: t, body: { symbol: "BTCUSDT", timeframe: "1H" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.plan.verdict, "TAKE");
  assert.equal(r.data.trackRecord.all.enoughData, false);
  const j = await call("/api/journal", { cookie: t });
  assert.equal(j.data.signals.length, 1);
  assert.equal(j.data.signals[0].status, "open");
  // Grading with a candle that hits the stop closes it as a loss
  assert.equal(await gradeOpenSignals(db, market.fetchKlines), 1);
  const j2 = await call("/api/journal", { cookie: t });
  assert.equal(j2.data.signals[0].outcome, "stopped");
});

test("input validation", async () => {
  const t = await login("trader@test.dev");
  assert.equal((await call("/api/signal", { method: "POST", cookie: t, body: { symbol: "../etc" } })).status, 400);
  assert.equal((await call("/api/candles/BTCUSDT?interval=7x", { cookie: t })).status, 400);
  const bad = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
  assert.equal(bad.status, 400);
});

test("only admins manage users; disabling kills sessions", async () => {
  const t = await login("trader@test.dev");
  assert.equal((await call("/api/users", { cookie: t })).status, 403);
  const a = await login("admin@test.dev");
  const created = await call("/api/users", { method: "POST", cookie: a, body: { email: "new@test.dev", password: PW, role: "trader" } });
  assert.equal(created.status, 201);
  assert.equal((await call("/api/users", { method: "POST", cookie: a, body: { email: "short@test.dev", password: "short", role: "trader" } })).status, 400);
  const n = await login("new@test.dev");
  await call(`/api/users/${created.data.user.id}`, { method: "PATCH", cookie: a, body: { disabled: true } });
  assert.equal((await call("/api/auth/me", { cookie: n })).status, 401);
  const self = await call("/api/auth/me", { cookie: a });
  assert.equal((await call(`/api/users/${self.data.user.id}`, { method: "PATCH", cookie: a, body: { role: "viewer" } })).status, 400);
});

test("alerts fire once and only for their owner", async () => {
  const t = await login("trader@test.dev");
  const v = await login("viewer@test.dev");
  const r = await call("/api/alerts", { method: "POST", cookie: t, body: { symbol: "BTCUSDT", direction: "above", price: 110 } });
  assert.equal(r.status, 201);
  assert.equal(await checkAlerts(db, market.fetchAllPrices), 0);
  prices.BTCUSDT = 111;
  assert.equal(await checkAlerts(db, market.fetchAllPrices), 1);
  assert.equal(await checkAlerts(db, market.fetchAllPrices), 0);
  assert.equal((await call("/api/alerts", { cookie: t })).data.unseen, 1);
  assert.equal((await call(`/api/alerts/${r.data.alert.id}`, { method: "DELETE", cookie: v })).status, 404);
});

test("watchlist round-trip and validation", async () => {
  const v = await login("viewer@test.dev");
  assert.equal((await call("/api/watchlist", { cookie: v })).data.symbols[0], "BTCUSDT");
  assert.deepEqual((await call("/api/watchlist", { method: "PUT", cookie: v, body: { symbols: ["ethusdt", "BTCUSDT"] } })).data.symbols, ["ETHUSDT", "BTCUSDT"]);
  assert.equal((await call("/api/watchlist", { method: "PUT", cookie: v, body: { symbols: ["<script>"] } })).status, 400);
});

test("bot routes: admin only", async () => {
  const t = await login("trader@test.dev");
  assert.equal((await call("/api/bot/status", { cookie: t })).status, 403);
  const a = await login("admin@test.dev");
  assert.equal((await call("/api/bot/status", { cookie: a })).status, 503); // no bot in tests
  assert.equal((await call("/api/bot/status", { headers: { authorization: "Bearer guess" } })).status, 503); // token access off
});
