# CryptoAgent — project context

Crypto trading-signal app + spot trading bot. Node 22 ESM, Express 5 API (`server/`), React 19 + Vite UI. Data comes from Binance public REST. Product spec and roadmap: `PRD.md` (v3 = "signals must prove their edge": backtests, journal, risk-managed plans).

## Commands
- `npm run dev`: API on :3001 + Vite (proxies `/api` → :3001)
- `npm test`: `node --test` (tests in `test/*.test.js`). CI runs it before deploying.
- `npm run backtest -- --symbols BTCUSDT,ETHUSDT --timeframe 1H --days 365`: writes `data/backtests/*.json`
- `npm run train`: trains trend strategy v1 and writes `models/trend-v1.json` and `models/trend-v1-report.md`
- `npm run build`: builds `dist/`, which Express serves in production

## Layout
- `server/index.js`: routes `/api/health`, `/api/prices`, `/api/ticker`, `/api/indicators/:symbol`, `POST /api/signal` (rate-limited), `/api/bot/{status,start,stop,kill}` (require `Authorization: Bearer $BOT_ADMIN_TOKEN`). Non-`/api` requests get the SPA fallback.
- `server/indicators.js`: Binance fetchers (`fetchKlines`, prices, ticker) and the RSI/MACD/EMA/BB/ATR/volume calculations
- `server/analysis.js`: `analyzeSymbol()` collects klines, computes indicators and calls the signal engine
- `server/tradingEngine.js`: `generateSignal()` uses Claude (`@anthropic-ai/sdk` beta `messages.parse` + zod schema; default model `claude-opus-5-5`, set by `ANTHROPIC_MODEL`/`ANTHROPIC_EFFORT`). With no API key it falls back to `generateRuleBasedSignal()`.
- `server/rateLimit.js`: in-memory rate limiter
- `server/bot/tradingBot.js`: `TradingBot` + `loadBotConfig(env)`. It sizes positions by risk, enforces max positions and a daily loss limit, moves the stop to break-even at +1R and runs a cooldown. Spot only: it trades long and never shorts. State lives in `data/bot-state.json`.
- `server/bot/brokers.js`: `PaperBroker` and `BinanceBroker` (testnet/live)
- `server/strategy/`: **trend v1** (the default `BOT_STRATEGY=trend`). It trades long-only on 4H candles with a daily EMA200 regime filter that also requires BTC to be above its EMA200. Entries are breakouts or pullbacks. Exits use an ATR trailing stop with no fixed take-profit. A logistic-regression filter (`model.js`) screens trades. `features.js` builds the series and `live.js` → `analyzeTrend()` serves the bot.
- `server/research/`: `train.js` (train 2019→2023-07, validation →2025-01, test →today, evaluated once) and `simulate.js` (portfolio sim, fee 0.1% + slippage 0.05%)
- `server/backtest/`: `history.js` (paginated klines loader), `backtest.js` (`runBacktest`, `tradeStats`, `verdict`) and `cli.js`
- Frontend: `src/main.jsx` uses hash routing. `#/bot` opens `src/BotDashboard.jsx`; anything else opens `crypto-agent.jsx` (market and signal view, in the repo root).

## Bot modes & safety
- `BOT_MODE=paper|testnet|live`. Live mode also needs `BOT_LIVE_CONFIRM=I_UNDERSTAND_REAL_MONEY_RISK`.
- `BOT_STRATEGY=trend` trades only the 10 coins it was trained on (BTC, ETH, BNB, SOL, XRP, ADA, DOGE, AVAX, DOT, LINK). `legacy` uses the indicator/AI signal engine.
- All env vars are listed in `.env.example`. Never commit `.env`, and never read or print its secrets.
- Current status (models/trend-v1-report.md): trend v1 **fails PRD thresholds** (test PF 1.13 < 1.4, 0.11R expectancy). Not for real money.

## Deploy
- Multi-stage `Dockerfile` (node:22-alpine) copies `dist`, `server` and `models`. Health check: `/api/health`. `docker-compose.yml` is for local runs.
- `.github/workflows/deploy-ecr.yml`: on push to main it runs tests, builds and pushes to ECR (OIDC or access keys + session token), then deploys to ECS if the task definition exists.
- `terraform/` holds the AWS infra (VPC, ALB, ECS, ECR, IAM). Copy `terraform.tfvars.example` to start.
- `data/` and terraform state are gitignored.

## Conventions
- ESM only, no TypeScript, minimal dependencies (no DB yet; JSON files in `data/`).
- Every strategy change must be backtested out-of-sample with fees and slippage. Follow PRD §5 thresholds: expectancy > 0.15R, PF > 1.4, max DD < 15%, Sharpe > 1, ≥ 100 trades.
- Keep this file current: when you add a module, route, script or env var, update the matching line here.
