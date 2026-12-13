# CryptoAgent — project context

Crypto trading-signal app + spot trading bot. Node 22 ESM, Express 5 API (`server/`), React 19 + Vite UI. Data comes from Binance public REST. Product spec and roadmap: `PRD.md` (v3 = "signals must prove their edge": backtests, journal, risk-managed plans).

## Commands
- `npm run dev`: API on :3001 + Vite (proxies `/api` → :3001)
- `npm test`: `node --test` (tests in `test/*.test.js`). CI runs it before deploying.
- `npm run backtest -- [--strategy trend|legacy] [--days 365] [--symbols ...] [--timeframe 1H]`: writes `data/backtests/*-<strategy>.json`. `--strategy` defaults to `BOT_STRATEGY` (trend).
  - trend uses `server/backtest/trendBacktest.js`, which wraps `research/simulate.js` and the saved model, on 4H across the model's universe for each year. It flags windows that start before the model's test split as in-sample.
  - legacy uses `backtest.js`, which drives the real `TradingBot`.
  - Over the full out-of-sample period (`--days` reaching back to 2025-01-01) trend reproduces the training report exactly.
- `npm run train`: trains trend **v3** and writes `models/trend-v3.json` and `models/trend-v3-report.md`. The v1 and v2 files are kept for comparison.
  - Universe: each year, the top 20 coins by the previous year's Binance USDT volume, delisted coins included (`server/research/universe.js`). Rerun training each January so the new year's list exists; until then the bot keeps the last list.
  - Train data (2019-01 → 2023-07) chooses the variant (60-variant grid, highest SQN with ≥ 150 trades), the risk per trade and the max positions.
  - Validation (2023-07 → 2025-01) chooses the model threshold.
  - The test (2025-01 → today) runs once.
  - Never tune anything against the test results.
- `npm run paper [-- --since 2026-12-13]`: paper-trading scoreboard (`server/bot/paperReport.js`). It replays every `models/trend-v*.json` from the active model's `trainedAt` date and shows the live paper bot's trades next to it. A verdict needs 30 closed trades. Also served at `GET /api/bot/paper` (cached 10 min) and shown on the Bot page.
- `npm run build`: builds `dist/`, which Express serves in production
- `npm run user:add -- --email x@y.z --role admin|trader|viewer [--reset]`: create or reset a user (prompts for the password)

## Layout (v3.0 trader app)
- `server/index.js`: entry point only. It loads `.env` (`env.js`), opens the DB, bootstraps the first admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD`, starts the bot and the background jobs, and calls `createApp`.
- `server/app.js`: `createApp({db, market, bot, env, distDir})` holds every route; tests inject fakes. Everything except `/api/health` and `/api/auth/*` requires a login.
  - Routes: `/api/prices`, `/api/ticker`, `/api/candles/:symbol`, `/api/indicators/:symbol` (viewer); `POST /api/signal` (trader) builds analysis, then a plan, then journals it and returns `{plan, trackRecord}`; `/api/bot/*` (admin session or `Bearer BOT_ADMIN_TOKEN`).
- `server/db.js`: `node:sqlite` at `DATA_DIR/app.db` with append-only `MIGRATIONS` and `audit()`. Tables: users, sessions, watchlist, alerts, signals, audit_log.
- `server/auth.js`: scrypt passwords and sessions. Cookie is `sid` in dev and `__Host-sid` in prod, HttpOnly, SameSite=Strict; only the token's SHA-256 is stored. An account locks for 15 min after 5 failed logins. Roles rank viewer < trader < admin (`requireRole`). There is no public signup; admins manage users at `/api/users`.
- `server/security.js`: CSP and other headers, plus `sameOriginGuard` (CSRF: Origin must match Host on state-changing requests).
- `server/tradePlan.js`: `buildPlan`. TP1 = max(1R, half the distance to TP2); take half there and move the stop to break-even. Verdict is SKIP if TP2 nets < 1.5R after costs, AVOID for spot shorts, TAKE if score ≥ 60 and net ≥ 2R, otherwise WATCH. Sizing is risk-based and capped at account size. `evaluateOutcome` grades trades (if one candle touches both stop and target, the stop counts first) and `summarize` computes stats. Costs: 0.1% fee + 0.05% slippage per side.
- `server/trader.js`: watchlist, alerts and journal routes. `gradeOpenSignals` runs every 5 min and `checkAlerts` every 10 s, both via `startTraderJobs`. `trackRecord` needs ≥ 30 trades before results count as meaningful.
- `server/indicators.js`, `analysis.js` and `tradingEngine.js` (Claude or rule-based signal) are unchanged in role. The engine's `confidence` is uncalibrated, and the UI labels it "score".
- `server/bot/`, `server/strategy/`, `server/research/` and `server/backtest/` hold the bot, the trend strategy, training and backtests.
  - `loadTrendModel` defaults to `models/trend-v3.json`; `TREND_MODEL_FILE` overrides it. `universeFor(model, t)` gives the coins tradable at time t.
  - With trend, the coin list, `BOT_RISK_PER_TRADE` and `BOT_MAX_OPEN_POSITIONS` default to the model's values (v3: 20 coins, 0.5%, 4).
  - The bot skips a trend entry if the signal candle closed more than `BOT_ENTRY_MAX_DELAY_MIN` (30) minutes ago, because the backtest assumes a fill right after the close.
  - Each mode has its own state file: `data/bot-state-<mode>.json`, unless `BOT_STATE_FILE` is set.
  - `simulate.js` supports optional exits: `partialAtR`, `timeStopBars`, `btcStrict`. All are off; they were tested and rejected for v2 and v3.
- Frontend:
  - `src/main.jsx` is the shell: auth state, hash routes `#/trade|journal|alerts|bot|users|settings`, and alert polling with toasts.
  - `src/api.js` holds the fetch wrapper and formatters.
  - `src/components/Chart.jsx` uses lightweight-charts v5: candles, volume, EMA 20/50/200, a Binance kline websocket, plan price lines, and journal markers.
  - Pages live in `src/pages/`. `src/BotDashboard.jsx` uses the admin session.
- Dev proxy uses `changeOrigin: false` (needed for the same-origin guard).

## Bot modes & safety
- `BOT_MODE=paper|testnet|live`. Live mode also needs `BOT_LIVE_CONFIRM=I_UNDERSTAND_REAL_MONEY_RISK`.
- `BOT_STRATEGY=trend` trades only the model's universe for the current year (v3: top 20 by last year's volume). `legacy` uses the indicator/AI signal engine.
- All env vars are listed in `.env.example`. Never commit `.env`, and never read or print its secrets.
- Current status (`models/trend-v3-report.md`): **no version passes PRD. Paper only.**
  - v3 test (no-hindsight universe): 64 trades, 0.11R, PF 1.11, Sharpe 0.17, max DD 9.6%, at 0.5% risk.
  - v2 test: 0.22R, PF 1.26. v1 test: 0.11R, PF 1.13. Both are flattered by their 10 hand-picked coins: in training those coins made 2.60R per trade, and all other coins made 0.11R.
  - The win-probability model has no skill (validation AUC 0.42–0.48), so the model filter is off.
  - Paper trading of v3 started 2026-12-13 (`.env` has `BOT_MODE=paper`). Judge it with `npm run paper`, not with more backtests.

## Deploy
- Multi-stage `Dockerfile` (node:22-alpine) copies `dist`, `server` and `models` and runs as the `node` user. The DB lives at `/app/data`, which must be a persistent volume. **ECS has no EFS volume yet, so a redeploy wipes users and the journal.** Health check: `/api/health`. `docker-compose.yml` is for local runs.
- `.github/workflows/deploy-ecr.yml`: on push to main it runs tests, builds and pushes to ECR (OIDC or access keys + session token), then deploys to ECS if the task definition exists.
- `terraform/` holds the AWS infra (VPC, ALB, ECS, ECR, IAM). Copy `terraform.tfvars.example` to start.
- `data/` and terraform state are gitignored.

## Conventions
- ESM only, no TypeScript, minimal dependencies (built-in `node:sqlite`, no ORM). Bot state is still JSON in `data/`.
- `BOT_AUTOSTART=false` always keeps the bot stopped. Otherwise it resumes if it was running. Use this for local tests.
- Every strategy change must be backtested out-of-sample with fees and slippage. Follow PRD §5 thresholds: expectancy > 0.15R, PF > 1.4, max DD < 15%, Sharpe > 1, ≥ 100 trades.
- Keep this file current: when you add a module, route, script or env var, update the matching line here.
