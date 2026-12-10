import { existsSync, readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import crypto from "crypto";
import { calculateIndicators, fetchKlines, fetchAllPrices, fetchTickerStats } from "./indicators.js";
import { analyzeSymbol } from "./analysis.js";
import { TradingBot, loadBotConfig } from "./bot/tradingBot.js";
import { rateLimit } from "./rateLimit.js";
import { TIMEFRAME_TO_INTERVAL } from "./analysis.js";

// Load .env manually (no dotenv dependency)
const __dirname = dirname(fileURLToPath(import.meta.url));
try {
  const envFile = readFileSync(resolve(__dirname, "../.env"), "utf8");
  for (const line of envFile.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    // Strip trailing " # comment" and optional surrounding quotes
    const val = trimmed.slice(eqIdx + 1).replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
    if (!process.env[key]) process.env[key] = val;
  }
} catch {}

const app = express();
app.disable("x-powered-by");
// Behind the AWS load balancer: trust its X-Forwarded-For so rate limits see the real client IP
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS ?? 1));

// The UI is served from this same server, so cross-origin access is off by default.
// To allow other sites, list them: ALLOWED_ORIGINS=https://a.com,https://b.com
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
if (allowedOrigins.length) app.use("/api", cors({ origin: allowedOrigins }));

app.use(express.json({ limit: "10kb" }));

// Rate limits (per IP). /api/signal can call Claude, which costs money per request.
app.use("/api", rateLimit({ windowMs: 60_000, max: Number(process.env.RATE_LIMIT_API ?? 120) }));
const signalLimiter = rateLimit({
  windowMs: 60_000,
  max: Number(process.env.RATE_LIMIT_SIGNAL ?? 10),
  message: "Signal limit reached (it uses paid AI calls). Try again in a minute.",
});
const botLimiter = rateLimit({ windowMs: 60_000, max: 60, message: "Too many bot API requests." });

// ─── Input validation ───
const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;
const BINANCE_INTERVALS = new Set(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d", "3d", "1w"]);
const SIGNAL_MODES = new Set(["SPOT", "FUTURES", "SCALP", "SWING"]);

const PORT = process.env.PORT || 3001;
const distDir = resolve(__dirname, "../dist");

// ─── Health check ───
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: Date.now() });
});

// ─── Current prices for all pairs via Binance REST ───
app.get("/api/prices", async (req, res) => {
  try {
    const prices = await fetchAllPrices();
    res.json(prices);
  } catch (err) {
    console.error("Price fetch error:", err.message);
    res.status(502).json({ error: "Failed to fetch prices from Binance" });
  }
});

// ─── 24hr ticker stats for all pairs ───
app.get("/api/ticker", async (req, res) => {
  try {
    const stats = await fetchTickerStats();
    res.json(stats);
  } catch (err) {
    console.error("Ticker fetch error:", err.message);
    res.status(502).json({ error: "Failed to fetch ticker stats" });
  }
});

// ─── Real technical indicators ───
app.get("/api/indicators/:symbol", async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const interval = req.query.interval || "1m";
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 200, 1), 1000);
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "Invalid symbol" });
    if (!BINANCE_INTERVALS.has(interval)) return res.status(400).json({ error: "Invalid interval" });

    const klines = await fetchKlines(symbol, interval, limit);
    const indicators = calculateIndicators(klines);

    res.json({
      symbol,
      interval,
      candles: klines.length,
      lastPrice: klines[klines.length - 1]?.close,
      timestamp: Date.now(),
      ...indicators,
    });
  } catch (err) {
    console.error("Indicator error:", err.message);
    res.status(502).json({ error: "Failed to compute indicators: " + err.message });
  }
});

// ─── AI Signal Generation ───
app.post("/api/signal", signalLimiter, async (req, res) => {
  try {
    const { symbol, name, full, mode = "SPOT", timeframe = "1H" } = req.body || {};
    if (typeof symbol !== "string" || !SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "Invalid symbol" });
    if (typeof name !== "string" || name.length > 30) return res.status(400).json({ error: "Invalid name" });
    if (full !== undefined && (typeof full !== "string" || full.length > 50)) return res.status(400).json({ error: "Invalid full name" });
    if (!SIGNAL_MODES.has(mode)) return res.status(400).json({ error: "Invalid mode" });
    if (!TIMEFRAME_TO_INTERVAL[timeframe]) return res.status(400).json({ error: "Invalid timeframe" });

    const { signal } = await analyzeSymbol({ symbol, name, full, mode, timeframe, useAI: true });
    res.json(signal);
  } catch (err) {
    console.error("Signal generation error:", err);
    res.status(502).json({ error: "Signal generation failed. Please try again." });
  }
});

// ─── Trading Bot ───
// Control routes need "Authorization: Bearer <BOT_ADMIN_TOKEN>".
// Without BOT_ADMIN_TOKEN set, the bot API is disabled entirely.

let bot = null;
let botError = null;
try {
  bot = new TradingBot(loadBotConfig());
} catch (err) {
  botError = err.message;
  console.error("Trading bot disabled:", err.message);
}

app.use("/api/bot", botLimiter);

function requireBotAdmin(req, res, next) {
  const token = process.env.BOT_ADMIN_TOKEN;
  if (!token) return res.status(503).json({ error: "Bot API disabled: set BOT_ADMIN_TOKEN" });
  const given = Buffer.from((req.get("authorization") || "").replace(/^Bearer /, ""));
  const expected = Buffer.from(token);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  if (!bot) return res.status(503).json({ error: "Bot not configured: " + botError });
  next();
}

app.get("/api/bot/status", requireBotAdmin, async (req, res) => {
  await bot.refreshEquity();
  res.json(bot.status());
});

app.post("/api/bot/start", requireBotAdmin, async (req, res) => {
  try {
    await bot.start();
    res.json(bot.status());
  } catch (err) {
    res.status(500).json({ error: "Bot failed to start: " + err.message });
  }
});

app.post("/api/bot/stop", requireBotAdmin, (req, res) => {
  bot.stop();
  res.json(bot.status());
});

app.post("/api/bot/kill", requireBotAdmin, async (req, res) => {
  const results = await bot.kill();
  await bot.refreshEquity();
  res.json({ results, status: bot.status() });
});

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

if (existsSync(distDir)) {
  app.use(express.static(distDir));

  app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(resolve(distDir, "index.html"));
  });
}

app.listen(PORT, () => {
  console.log(`\n  🚀 CryptoAgent API Server running on http://localhost:${PORT}`);
  console.log(`  📊 Endpoints:`);
  console.log(`     GET  /api/health`);
  console.log(`     GET  /api/prices`);
  console.log(`     GET  /api/ticker`);
  console.log(`     GET  /api/indicators/:symbol?interval=1m`);
  console.log(`     POST /api/signal`);
  console.log(`     GET  /api/bot/status   POST /api/bot/start|stop|kill  (admin token)\n`);

  if (bot && (bot.config.autostart || bot.state.running) && process.env.BOT_ADMIN_TOKEN) {
    bot.start().catch(err => console.error("Bot autostart failed:", err.message));
  }
});
