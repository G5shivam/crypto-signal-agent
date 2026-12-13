// ═══════════════════════════════════════════════════════════════
// Server entry point: wires real dependencies into the app and starts it.
// ═══════════════════════════════════════════════════════════════

import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadEnv } from "./env.js";
loadEnv();

const { openDb } = await import("./db.js");
const { bootstrapAdmin } = await import("./auth.js");
const { createApp } = await import("./app.js");
const { startTraderJobs } = await import("./trader.js");
const { calculateIndicators, fetchKlines, fetchAllPrices, fetchTickerStats } = await import("./indicators.js");
const { analyzeSymbol } = await import("./analysis.js");
const { TradingBot, loadBotConfig } = await import("./bot/tradingBot.js");

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;

const db = openDb();
const admin = await bootstrapAdmin(db);
if (admin) console.log(`  👤 Created first admin account: ${admin.email}`);
if (db.prepare("SELECT COUNT(*) AS n FROM users").get().n === 0) {
  console.warn("  ⚠️  No users yet. Create one with: npm run user:add -- --email you@example.com --role admin");
}

let bot = null;
let botError = null;
try {
  bot = new TradingBot(loadBotConfig());
} catch (err) {
  botError = err.message;
  console.error("Trading bot disabled:", err.message);
}

const market = { fetchAllPrices, fetchTickerStats, fetchKlines, calculateIndicators, analyzeSymbol };
const app = createApp({ db, market, bot, botError, distDir: resolve(__dirname, "../dist") });
startTraderJobs(db, { fetchKlines, fetchAllPrices });

app.listen(PORT, () => {
  console.log(`\n  🚀 CryptoAgent server running on http://localhost:${PORT}`);
  // Resumes a bot that was running before a restart. BOT_AUTOSTART=false always keeps it stopped.
  if (bot && process.env.BOT_AUTOSTART !== "false" && (bot.config.autostart || bot.state.running)) {
    bot.start().catch(err => console.error("Bot autostart failed:", err.message));
  }
});
