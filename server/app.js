// ═══════════════════════════════════════════════════════════════
// Express app factory. Everything external (DB, Binance, bot) is passed in,
// so tests can run the real routes against fakes.
// ═══════════════════════════════════════════════════════════════

import crypto from "crypto";
import { existsSync } from "fs";
import { resolve } from "path";
import express from "express";
import cors from "cors";
import { rateLimit } from "./rateLimit.js";
import { securityHeaders, sameOriginGuard } from "./security.js";
import { sessionMiddleware, authRouter, requireRole } from "./auth.js";
import { traderRouter, logSignal, trackRecord, SYMBOL_RE } from "./trader.js";
import { buildPlan } from "./tradePlan.js";
import { audit } from "./db.js";
import { paperReport as defaultPaperReport } from "./bot/paperReport.js";

const BINANCE_INTERVALS = new Set(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d", "3d", "1w"]);
const SIGNAL_MODES = new Set(["SPOT", "FUTURES", "SCALP", "SWING"]);
const TIMEFRAMES = new Set(["1m", "5m", "15m", "1H", "4H", "1D"]);

/**
 * @param {object} deps
 * @param {import("node:sqlite").DatabaseSync} deps.db
 * @param {object} deps.market  { fetchAllPrices, fetchTickerStats, fetchKlines, calculateIndicators, analyzeSymbol }
 * @param {object|null} deps.bot
 * @param {string|null} deps.botError
 * @param {string|null} deps.distDir  built frontend to serve, if any
 * @param {Function} [deps.paperReport]  builds the paper-trading scoreboard (injectable for tests)
 */
export function createApp({ db, market, bot = null, botError = null, env = process.env, distDir = null, paperReport = defaultPaperReport }) {
  const app = express();
  app.disable("x-powered-by");
  // Behind the AWS load balancer: trust its X-Forwarded-For so rate limits see the real client IP
  app.set("trust proxy", Number(env.TRUST_PROXY_HOPS ?? 1));

  const allowedOrigins = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  app.use(securityHeaders(env));
  if (allowedOrigins.length) app.use("/api", cors({ origin: allowedOrigins, credentials: true }));
  app.use(express.json({ limit: "10kb" }));
  app.use("/api", sameOriginGuard(allowedOrigins));
  app.use("/api", rateLimit({ windowMs: 60_000, max: Number(env.RATE_LIMIT_API ?? 300) }));
  app.use("/api", sessionMiddleware(db, env));

  const loginLimiter = rateLimit({ windowMs: 60_000, max: Number(env.RATE_LIMIT_LOGIN ?? 10), message: "Too many login attempts. Wait a minute." });
  const signalLimiter = rateLimit({
    windowMs: 60_000,
    max: Number(env.RATE_LIMIT_SIGNAL ?? 10),
    message: "Signal limit reached (it uses paid AI calls). Try again in a minute.",
  });

  // ─── Public ───
  app.get("/api/health", (req, res) => res.json({ status: "ok", timestamp: Date.now() }));
  app.use("/api", authRouter(db, { env, loginLimiter }));

  // ─── Market data (any logged-in user) ───
  const viewer = requireRole("viewer");

  app.get("/api/prices", viewer, async (req, res) => {
    try {
      res.json(await market.fetchAllPrices());
    } catch (err) {
      console.error("Price fetch error:", err.message);
      res.status(502).json({ error: "Failed to fetch prices from Binance" });
    }
  });

  app.get("/api/ticker", viewer, async (req, res) => {
    try {
      res.json(await market.fetchTickerStats());
    } catch (err) {
      console.error("Ticker fetch error:", err.message);
      res.status(502).json({ error: "Failed to fetch ticker stats" });
    }
  });

  app.get("/api/candles/:symbol", viewer, async (req, res) => {
    const symbol = req.params.symbol.toUpperCase();
    const interval = String(req.query.interval || "1h");
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 10), 1000);
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "Invalid symbol" });
    if (!BINANCE_INTERVALS.has(interval)) return res.status(400).json({ error: "Invalid interval" });
    try {
      const candles = await market.fetchKlines(symbol, interval, limit);
      res.json({ symbol, interval, candles: candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })) });
    } catch (err) {
      console.error("Candles error:", err.message);
      res.status(502).json({ error: "Failed to load candles" });
    }
  });

  app.get("/api/indicators/:symbol", viewer, async (req, res) => {
    const symbol = req.params.symbol.toUpperCase();
    const interval = String(req.query.interval || "1h");
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 50), 1000);
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "Invalid symbol" });
    if (!BINANCE_INTERVALS.has(interval)) return res.status(400).json({ error: "Invalid interval" });
    try {
      const klines = await market.fetchKlines(symbol, interval, limit);
      res.json({ symbol, interval, candles: klines.length, lastPrice: klines.at(-1)?.close, timestamp: Date.now(), ...market.calculateIndicators(klines) });
    } catch (err) {
      console.error("Indicator error:", err.message);
      res.status(502).json({ error: "Failed to compute indicators" });
    }
  });

  // ─── Signal → trade plan → journal (traders and admins; it can cost AI money) ───
  app.post("/api/signal", requireRole("trader"), signalLimiter, async (req, res) => {
    const { symbol, mode = "SPOT", timeframe = "1H", useAI = true } = req.body || {};
    if (typeof symbol !== "string" || !SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "Invalid symbol" });
    if (!SIGNAL_MODES.has(mode)) return res.status(400).json({ error: "Invalid mode" });
    if (!TIMEFRAMES.has(timeframe)) return res.status(400).json({ error: "Invalid timeframe" });
    try {
      const analysis = await market.analyzeSymbol({ symbol, name: symbol, full: symbol, mode, timeframe, useAI: useAI !== false });
      const plan = buildPlan({ signal: analysis.signal, timeframe, mode, accountSize: req.user.account_size, riskPct: req.user.risk_pct });
      const id = logSignal(db, { userId: req.user.id, symbol, plan });
      res.json({
        id,
        symbol,
        plan,
        trackRecord: {
          symbol: trackRecord(db, { engine: plan.engine, timeframe, symbol }),
          all: trackRecord(db, { engine: plan.engine, timeframe }),
        },
      });
    } catch (err) {
      console.error("Signal generation error:", err);
      res.status(502).json({ error: "Signal generation failed. Please try again." });
    }
  });

  // ─── Watchlist, alerts, journal ───
  app.use("/api", traderRouter(db));

  // ─── Trading bot: admin session, or Bearer BOT_ADMIN_TOKEN for scripts ───
  const botLimiter = rateLimit({ windowMs: 60_000, max: 60, message: "Too many bot API requests." });
  function requireBotAdmin(req, res, next) {
    const header = req.get("authorization");
    if (header) {
      const token = env.BOT_ADMIN_TOKEN;
      if (!token) return res.status(503).json({ error: "Token access disabled: set BOT_ADMIN_TOKEN" });
      const given = crypto.createHash("sha256").update(header.replace(/^Bearer /, "")).digest();
      const expected = crypto.createHash("sha256").update(token).digest();
      if (!crypto.timingSafeEqual(given, expected)) return res.status(401).json({ error: "Unauthorized" });
    } else {
      if (!req.user) return res.status(401).json({ error: "Please log in" });
      if (req.user.role !== "admin") return res.status(403).json({ error: "Only admins can control the bot" });
    }
    if (!bot) return res.status(503).json({ error: "Bot not configured: " + botError });
    next();
  }
  app.use("/api/bot", botLimiter, requireBotAdmin);

  app.get("/api/bot/status", async (req, res) => {
    await bot.refreshEquity();
    res.json(bot.status());
  });
  app.post("/api/bot/start", async (req, res) => {
    try {
      await bot.start();
      audit(db, { userId: req.user?.id, action: "bot_start", ip: req.ip });
      res.json(bot.status());
    } catch (err) {
      res.status(500).json({ error: "Bot failed to start: " + err.message });
    }
  });
  app.post("/api/bot/stop", (req, res) => {
    bot.stop();
    audit(db, { userId: req.user?.id, action: "bot_stop", ip: req.ip });
    res.json(bot.status());
  });
  app.post("/api/bot/kill", async (req, res) => {
    const results = await bot.kill();
    audit(db, { userId: req.user?.id, action: "bot_kill", ip: req.ip });
    await bot.refreshEquity();
    res.json({ results, status: bot.status() });
  });

  // Paper-trading scoreboard. Rebuilding it downloads candles, so one result is
  // shared by everyone for 10 minutes and concurrent requests wait on the same run.
  let paperCache = null;
  app.get("/api/bot/paper", async (req, res) => {
    if (!paperCache || Date.now() - paperCache.at > 10 * 60_000) {
      const run = paperReport({ env }).catch(err => { paperCache = null; throw err; });
      paperCache = { at: Date.now(), run };
    }
    try {
      res.json(await paperCache.run);
    } catch (err) {
      console.error("Paper report failed:", err.message);
      res.status(502).json({ error: "Could not build the paper-trading report right now" });
    }
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

  // ─── Frontend ───
  if (distDir && existsSync(distDir)) {
    app.use(express.static(distDir, { index: false, maxAge: "1h" }));
    app.get(/^(?!\/api).*/, (req, res) => res.sendFile(resolve(distDir, "index.html")));
  }

  // ─── Errors: never leak stack traces ───
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "Request too large" });
    console.error("Unhandled error:", err);
    res.status(500).json({ error: "Something went wrong" });
  });

  return app;
}

