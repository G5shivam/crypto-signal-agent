import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { paperReport, judge, MIN_TRADES } from "../server/bot/paperReport.js";
import { rankUniverse, isExcluded } from "../server/research/universe.js";
import { universeFor } from "../server/strategy/model.js";
import { TradingBot, loadBotConfig } from "../server/bot/tradingBot.js";

const H4 = 4 * 3_600_000, D1 = 86_400_000;
const END = Date.UTC(2026, 0, 1);
const price = t => 100 * Math.exp(((t - Date.UTC(2020, 0, 1)) / H4) * 0.002) * (1 + 0.03 * Math.sin(t / H4 / 6));
async function fakeHistory(symbol, interval, from, to) {
  const step = interval === "4h" ? H4 : D1;
  const out = [];
  for (let t = Math.ceil(from / step) * step; t + step <= to; t += step) {
    const o = price(t), c = price(t + step);
    out.push({ time: t, closeTime: t + step - 1, open: o, high: Math.max(o, c) * 1.003, low: Math.min(o, c) * 0.997, close: c, volume: 80 + ((t / step) % 9) * 10 });
  }
  return out;
}
const dir = mkdtempSync(join(tmpdir(), "paper-"));
const modelFile = (name, extra = {}) => {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify({
    name, trainedAt: new Date(END - 100 * D1).toISOString(), universe: ["BTCUSDT", "ETHUSDT"], splits: { test: ["2025-01-01", "2025-09-01"] },
    params: { breakoutLookback: 20, adxMin: 0, volMin: 0, usePullback: true, stopAtr: 2, trailAtr: 3 }, useModelFilter: false, threshold: 0, ...extra,
  }));
  return file;
};

test("paper report replays every model from the active model's freeze date and reads the live bot", async () => {
  const a = modelFile("trend-a"), b = modelFile("trend-b", { trainedAt: new Date(END - 60 * D1).toISOString() });
  const stateFile = join(dir, "state.json");
  const inside = new Date(END - 10 * D1).toISOString(), before = new Date(END - 90 * D1).toISOString();
  writeFileSync(stateFile, JSON.stringify({
    mode: "paper", running: true, lastScanAt: END - 1000, positions: { ETHUSDT: { symbol: "ETHUSDT", openedAt: inside, entryPrice: 10, stopLoss: 9 } },
    trades: [
      { symbol: "BTCUSDT", openedAt: inside, closedAt: inside, pnl: 50, rMultiple: 1, exitReason: "TRAILING_STOP" },
      { symbol: "BTCUSDT", openedAt: before, closedAt: before, pnl: -50, rMultiple: -1, exitReason: "STOP_LOSS" }, // before the paper period
    ],
  }));
  const r = await paperReport({ env: {}, modelFiles: [a, b], activeFile: b, end: END, loadHistory: fakeHistory, stateFile });
  assert.equal(r.activeModel, "trend-b");
  assert.equal(Math.round(r.days), 60, "the period starts when the active model was frozen");
  assert.deepEqual(r.replays.map(m => [m.model, m.active]), [["trend-a", false], ["trend-b", true]]);
  for (const m of r.replays) {
    assert.ok(m.closedTrades + m.open.length > 0, "an uptrend should trade");
    assert.ok(m.trades.every(t => Date.parse(t.openedAt) >= END - 60 * D1 && t.exitReason !== "END_OF_PERIOD"));
    assert.equal(m.verdict.ready, m.closedTrades >= MIN_TRADES);
  }
  assert.equal(r.live.found, true);
  assert.equal(r.live.closedTrades, 1, "trades from before the paper period don't count");
  assert.equal(r.live.open.length, 1);

  const none = await paperReport({ env: {}, modelFiles: [a], end: END, loadHistory: fakeHistory, stateFile: join(dir, "missing.json") });
  assert.equal(none.live.found, false);
});

test("paper verdict waits for enough trades, then applies the targets", () => {
  assert.equal(judge({ trades: 5, expectancyR: 3, profitFactor: 9 }, 1).ready, false);
  assert.equal(judge({ trades: 40, expectancyR: 0.3, profitFactor: 1.6 }, 8).pass, true);
  const fail = judge({ trades: 40, expectancyR: 0.05, profitFactor: 1.1 }, 20);
  assert.equal(fail.pass, false);
  assert.match(fail.text, /expectancy.*profit factor.*drawdown/);
});

test("universe: ranked on the previous year only, without pegged or leveraged tokens", () => {
  const y = (quoteVolume, high = 10, low = 1, months = 12) => ({ quoteVolume, high, low, months });
  const volumes = {
    BTCUSDT: { base: "BTC", years: { 2020: y(900), 2021: y(100) } },
    ETHUSDT: { base: "ETH", years: { 2020: y(500), 2021: y(800) } },
    NEWUSDT: { base: "NEW", years: { 2021: y(999) } },            // listed in 2021: not tradable until 2022
    USDCUSDT: { base: "USDC", years: { 2020: y(9999, 1.01, 0.99) } },
    FLATUSDT: { base: "FLAT", years: { 2020: y(9999, 1.05, 0.98) } }, // unknown stablecoin caught by its price range
    BTCUPUSDT: { base: "BTCUP", years: { 2020: y(9999) } },
    JUPUSDT: { base: "JUP", years: { 2020: y(1) } },               // a real coin that ends in "UP"
  };
  const u = rankUniverse(volumes, { topN: 2, fromYear: 2021, toYear: 2022 });
  assert.deepEqual(u[2021], ["BTCUSDT", "ETHUSDT"]);
  assert.deepEqual(u[2022], ["NEWUSDT", "ETHUSDT"]);
  assert.deepEqual(rankUniverse(volumes, { topN: 9, fromYear: 2021, toYear: 2021 })[2021], ["BTCUSDT", "ETHUSDT", "JUPUSDT"]);
  assert.ok(isExcluded("ETHBULL") && isExcluded("DAI") && !isExcluded("SUPER"));
});

test("universeFor falls back to the latest earlier year and to the fixed list", () => {
  const m = { universeByYear: { 2025: ["A"], 2026: ["B"] } };
  assert.deepEqual(universeFor(m, Date.UTC(2025, 5, 1)), ["A"]);
  assert.deepEqual(universeFor(m, Date.UTC(2028, 0, 1)), ["B"], "not retrained since: keep the last list");
  assert.deepEqual(universeFor(m, Date.UTC(2020, 0, 1)), []);
  assert.deepEqual(universeFor({ universe: ["X"] }), ["X"]);
});

test("bot: each mode has its own state file, and the model sets the coin list and limits", () => {
  const file = join(dir, "bot-model.json");
  writeFileSync(file, JSON.stringify({ name: "t", riskPct: 0.5, maxOpen: 6, universeByYear: { 2020: ["AAAUSDT", "BBBUSDT", "CCCUSDT"] } }));
  const c = loadBotConfig({ TREND_MODEL_FILE: file, BOT_MODE: "paper" });
  assert.deepEqual(c.symbols, ["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
  assert.equal(c.maxOpenPositions, 6);
  assert.match(c.stateFile, /bot-state(-paper)?\.json$/);
  assert.notEqual(loadBotConfig({ BOT_MODE: "paper" }).stateFile, loadBotConfig({ BOT_MODE: "testnet" }).stateFile);
});

test("bot: a second process cannot run a bot on the same state file; a dead owner's lock is taken over", async () => {
  const { spawnSync } = await import("child_process");
  const { existsSync, readFileSync } = await import("fs");
  const env = { BOT_MODE: "paper", BOT_STATE_FILE: join(dir, "locked-state.json") };
  const lock = `${env.BOT_STATE_FILE}.lock`;
  const bot = new TradingBot(loadBotConfig(env), env);

  // A live process (our parent) holds the lock: refuse
  writeFileSync(lock, JSON.stringify({ pid: process.ppid }));
  assert.throws(() => bot.acquireLock(), /Another bot process .* is already running/);
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, process.ppid, "the owner's lock is left alone");

  // The owner has died: take the lock over
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(lock, JSON.stringify({ pid: dead }));
  bot.acquireLock();
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, process.pid);
  bot.acquireLock(); // asking again while we hold it is fine

  bot.stop();
  assert.equal(existsSync(lock), false, "stopping the bot releases the lock");

  // Garbage in the lock file counts as stale
  writeFileSync(lock, "not json");
  bot.acquireLock();
  bot.releaseLock();
  assert.equal(existsSync(lock), false);
});
