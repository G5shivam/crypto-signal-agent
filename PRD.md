# PRD: CryptoAgent v3 — Evidence-Based Trading Signals

| | |
|---|---|
| **Status** | Draft |
| **Owner** | Shivam Gupta |
| **Last updated** | 2026-12-08 |
| **Current version** | 2.0.0 |

---

## 1. Summary

CryptoAgent currently produces BUY / SELL / HOLD signals by combining technical indicators (RSI, MACD, EMA, Bollinger Bands, volume) from Binance with Claude's analysis. The confidence score it shows is **not measured**: no one knows whether the signals have ever made money.

v3 turns CryptoAgent from a signal *generator* into a signal *validator*. Every strategy must prove a statistical edge on historical and live paper-trading data before it can show a signal to users, and every signal must come with risk management (entry, stop-loss, take-profit, position size).

> **Principle:** "High confidence" must mean "this setup has historically won X% of the time over N trades, after fees", not "the model sounds sure".

## 2. Problem

| # | Problem | Impact |
|---|---|---|
| P1 | No backtesting. Signal quality is unknown. | Users may lose money on signals that have no edge. |
| P2 | Confidence score is self-reported by the LLM or a hand-weighted score. | False sense of certainty. |
| P3 | No stop-loss, take-profit or position sizing. | One bad trade can wipe out many good ones. |
| P4 | Indicators only (lagging). No market regime, order flow, funding or sentiment data. | Signals fire in conditions where indicators don't work (e.g. chop). |
| P5 | No tracking of past signals. | Cannot learn, improve or prove performance. |
| P6 | Ignores fees, slippage and spread. | Backtests (once added) would overstate profits. |
| P7 | Public, unauthenticated, unlimited `/api/signal`. | Cost abuse and Binance rate-limit bans. |

## 3. Goals and non-goals

### Goals
1. Measure every signal's real outcome and show the true historical win rate and expectancy.
2. Only show signals from strategies that pass defined statistical thresholds (section 7).
3. Attach a complete, risk-managed trade plan to every signal.
4. Reduce false signals by detecting the market regime and filtering out bad conditions.
5. Run a 90-day paper-trading period before any real-money features.

### Non-goals (v3)
- Automatic execution of real trades with user funds. This is a later phase, gated on paper-trading results.
- High-frequency trading or sub-minute timeframes. Fees and latency make these unprofitable for this architecture.
- Guaranteeing profits. **No system can.** The goal is a measurable, positive expected value with controlled risk.

## 4. Users

| Persona | Need |
|---|---|
| Retail swing trader | Clear trade plans on 1H–1D timeframes, with honest odds. |
| Learner | Understand *why* a signal fired and how often that setup works. |
| Owner / developer | Data to decide which strategies to keep, tune or remove. |

## 5. Success metrics

Measured on **out-of-sample** data (data the strategy was not tuned on) and live paper trading, **after fees and slippage**:

| Metric | Target | Why |
|---|---|---|
| Expectancy per trade | > 0.15R | Average profit per unit risked. The main measure of edge. |
| Profit factor | > 1.4 | Gross profit ÷ gross loss. |
| Max drawdown | < 15% | Survivability. |
| Sharpe ratio (annualised) | > 1.0 | Return relative to volatility. |
| Win rate | Reported, not targeted | A 40% win rate with 1:2.5 reward-to-risk is profitable; 70% with 1:0.3 is not. |
| Sample size | ≥ 100 trades per strategy | Below this, results are mostly noise. |
| Confidence calibration | Signals labelled "70%" win 65–75% of the time | Confidence must mean something. |

## 6. Features

### F1. Signal journal (P0)
Store every signal with its full context, then record the outcome automatically.

- Store: timestamp, symbol, timeframe, strategy, all indicator values, entry, stop, target, confidence, LLM reasoning, model version.
- A background job checks price after the signal and records: hit target, hit stop, or expired (with the P&L at expiry).
- Database: PostgreSQL (AWS RDS) or SQLite to start.
- **Acceptance:** 100% of signals are stored; outcomes are resolved within 1 candle of the stop/target being hit.

### F2. Backtesting engine (P0)
Replay strategies over historical Binance candles.

- Data: 3+ years of OHLCV for the top 10 pairs, stored locally.
- Realistic costs: 0.1% taker fee per side, plus 0.05% slippage, plus spread.
- No look-ahead bias: a signal can only use candles that had closed at that time.
- **Walk-forward testing:** tune on period A, test on unseen period B, roll forward. Report out-of-sample results only.
- Output per strategy: the metrics in section 5, an equity curve, a trade list, and results split by market regime.
- The LLM is **not** used in backtests (too slow, costly, and non-deterministic). Backtests validate the rule-based layer; the LLM is evaluated separately in live paper trading (F7).
- **Acceptance:** a backtest of 1 pair × 3 years × 1H runs in under 60 seconds; results match a hand-checked sample of 20 trades.

### F3. Risk-managed trade plan (P0)
Every BUY/SELL signal must include:

| Field | Rule |
|---|---|
| Entry | Current price or a limit level. |
| Stop-loss | Based on ATR (e.g. 1.5 × ATR(14)) or the last swing high/low. |
| Take-profit | At least 2× the stop distance (reward-to-risk ≥ 2). Optional TP1/TP2 levels. |
| Position size | `(account size × risk %) ÷ stop distance`. Default risk: 1% per trade. |
| Invalidation | The condition that cancels the idea before entry. |
| Expiry | The signal is void after N candles if not triggered. |

- Signals with a reward-to-risk below 1.5 are automatically turned into HOLD.
- **Acceptance:** no BUY/SELL signal can reach the UI without a stop-loss and a position size.

### F4. Market regime filter (P0)
Indicators behave differently depending on market conditions. Classify the regime first, then use only strategies proven in that regime.

| Regime | Detection | Strategy type |
|---|---|---|
| Strong trend | ADX > 25, EMAs aligned | Trend-following, pullback entries |
| Range / chop | ADX < 20, flat EMAs | Mean reversion at range edges, or no trade |
| High volatility | ATR percentile > 90 | Reduce position size by half, or no trade |
| Low volatility squeeze | Bollinger width at a 6-month low | Breakout setups only |

- **Acceptance:** each strategy's backtest report shows performance per regime; strategies are disabled in regimes where expectancy is negative.

### F5. Calibrated confidence score (P0)
Replace the hand-weighted / LLM-stated confidence with a measured one.

- Confidence = the historical win rate of signals with similar features (same strategy, regime, timeframe, indicator ranges), from the journal and backtests.
- Show the sample size next to it: "62% win rate (148 similar trades)".
- If fewer than 30 similar trades exist, show "Low data" instead of a number.
- Optional later step: train a simple model (logistic regression or gradient boosting) on journal features to predict win probability, validated with walk-forward testing.
- **Acceptance:** a calibration chart (predicted vs actual win rate) is within ±7 percentage points per bucket.

### F6. Signal quality gate (P0)
A signal is shown as BUY/SELL only if **all** of these pass; otherwise it's HOLD with the reason:

1. Strategy passes the section 5 thresholds on out-of-sample data.
2. The current regime is one where the strategy is profitable.
3. The higher timeframe (4H / 1D) trend agrees with the direction.
4. Volume ratio > 1.2.
5. Reward-to-risk ≥ 2.
6. No major scheduled event in the next 4 hours (e.g. US CPI, FOMC), if the event calendar is available.
7. Calibrated confidence ≥ 60% with ≥ 30 similar trades.

Expected effect: far fewer signals, but higher quality. **Fewer, better trades is the intended outcome.**

### F7. LLM as reviewer, not decider (P1)
Claude's role changes from "decide the trade" to "review the trade".

- The rule-based engine proposes a trade plan (F3) that has passed the quality gate (F6).
- Claude reviews it with extra context (news headlines, funding rates, unusual conditions) and can only **approve, reduce size, or veto**. It cannot create trades or raise confidence.
- Use structured outputs (JSON schema) so replies always parse.
- Upgrade from `claude-sonnet-4-20250514` to a current model.
- Track the veto decisions in the journal. Keep the LLM layer only if vetoed trades perform measurably worse than approved ones.
- **Acceptance:** 0 JSON parse failures; an A/B report of "rules only" vs "rules + LLM review" after 60 days.

### F8. Extra data sources (P1)
Add information that isn't just price-derived:

| Data | Source | Use |
|---|---|---|
| Funding rate | Binance Futures API | Extreme positive funding = crowded longs, contrarian warning. |
| Open interest | Binance Futures API | Confirms whether a move has real participation. |
| Order book imbalance | Binance depth API | Short-term pressure. |
| Fear & Greed index | alternative.me | Sentiment extremes. |
| BTC dominance / BTC trend | CoinGecko / Binance | Altcoin signals filtered by BTC direction. |
| Economic calendar | Free calendar API | Avoid trading into major events. |

Each new input is added only if it improves out-of-sample expectancy in the backtest.

### F9. Paper trading mode (P1)
- Virtual account (default $10,000) that automatically takes every signal that passes the gate, with realistic fees.
- Public performance dashboard: equity curve, drawdown, win rate, expectancy, per strategy and per coin.
- **Gate for any real-money feature:** 90 days of paper trading meeting the section 5 targets.

### F10. Performance dashboard (P1)
New UI page showing:
- Live and historical results per strategy, with the real calibrated confidence.
- Equity curve and drawdown chart.
- Recent signals with their outcomes (win / loss / expired).
- A clear disclaimer: "Past performance does not guarantee future results. Not financial advice."

### F11. Alerts (P2)
Telegram, email or push notification when a signal passes the gate, including the full trade plan.

### F12. Live execution (P3, gated)
Optional connection to the Binance API for automatic orders, only after F9 has passed its gate.
- Hard limits: max risk per trade, max daily loss (e.g. 3%), max open positions, kill switch.
- Exchange API keys with **trade-only permissions, never withdrawal**, stored in AWS Secrets Manager.
- Requires legal and compliance review before offering to anyone other than the owner.

## 7. Strategy promotion rules

A strategy goes through these stages, and is demoted automatically if live results fall below the thresholds:

```
Idea → Backtest (in-sample) → Walk-forward (out-of-sample) → Paper trading (≥ 90 days) → Live signals
         fail ↓                    fail ↓                         fail ↓
        Rejected                  Rejected                     Back to research
```

| Stage | Pass criteria |
|---|---|
| Out-of-sample backtest | ≥ 100 trades, expectancy > 0.15R, profit factor > 1.4, max drawdown < 15% |
| Paper trading | ≥ 30 trades, expectancy > 0.1R, results within the backtest's expected range |
| Live (ongoing) | Rolling 50-trade expectancy stays > 0; otherwise disabled and reviewed |

Overfitting guard: limit each strategy to ≤ 5 tuneable parameters, and test on at least 3 coins that weren't used for tuning.

## 8. Platform and security requirements (P0)

These fix issues in the current version and are needed before adding users:

| Requirement | Detail |
|---|---|
| Rate limiting | e.g. 10 signal requests per minute per IP (`express-rate-limit`). |
| CORS | Allow only the app's own domain. |
| Authentication | Required for signal and journal endpoints once user accounts exist. |
| HTTPS | Add an HTTPS listener on the ALB with an ACM certificate; redirect HTTP to HTTPS. |
| Secrets | Anthropic and Binance keys in AWS Secrets Manager, not `.env`. |
| Binance calls | Cache candles/prices for 10–30 s; 5 s timeouts; retry with backoff. |
| Networking | Move ECS tasks to private subnets behind the ALB. |
| Testing | Unit tests for every indicator (checked against a reference library such as TA-Lib), backtest engine tests, CI runs tests before deploying. |
| Observability | CloudWatch metrics: signal count, LLM latency and cost, error rate, Binance rate-limit hits. |

## 9. Architecture changes

```
                 ┌────────────────────────────┐
Binance / data → │ Data collector (scheduled) │ → Candle store (Postgres)
                 └────────────────────────────┘
                              │
             ┌────────────────┴────────────────┐
             ▼                                 ▼
    Backtest engine                   Live signal pipeline
  (walk-forward, costs)       regime → strategy → quality gate
             │                  → trade plan → Claude review
             ▼                                 │
     Strategy registry  ◄──── promotion ───────┤
   (stage, metrics, params)                    ▼
                                    Signal journal → outcome tracker
                                               │
                                               ▼
                               Calibration + performance dashboard
```

New components: database (RDS PostgreSQL), scheduled jobs (ECS scheduled tasks or EventBridge), backtest module, strategy registry, journal and outcome tracker.

## 10. Roadmap

| Phase | Duration | Scope | Exit criteria |
|---|---|---|---|
| 0. Hardening | 1–2 weeks | Section 8 items, model upgrade, structured outputs | Security items done, tests in CI |
| 1. Measure | 2–3 weeks | F1 journal, F3 trade plans, historical data store | Every signal stored with outcome |
| 2. Validate | 3–4 weeks | F2 backtester, F4 regime filter | Current strategies' true performance known |
| 3. Filter | 2–3 weeks | F5 calibration, F6 quality gate, F7 LLM reviewer | Only gate-passing signals shown |
| 4. Prove | 90 days | F9 paper trading, F10 dashboard, F8 data sources | Section 5 targets met live |
| 5. Extend | Later | F11 alerts, F12 execution (only if phase 4 passes) | Compliance review done |

## 11. Risks

| Risk | Mitigation |
|---|---|
| No strategy passes the thresholds | This is a valid, valuable result: it prevents losses. Research new strategies or stay in "education mode". |
| Overfitting to historical data | Walk-forward testing, parameter limits, unseen coins, paper trading gate. |
| Market regime change makes a strategy stop working | Rolling live monitoring with automatic demotion. |
| LLM hallucination or overconfidence | LLM can only veto or reduce size; its value is measured in A/B. |
| Users treat signals as guaranteed | Clear disclaimers, show real stats including losses, no "guaranteed" language. |
| Legal / regulatory exposure | Signals for education only until legal review; no managing other people's funds. |
| Exchange API outage or rate limits | Caching, backoff, stale-data warnings in the UI, no signals on stale data. |

## 12. Open questions

1. Spot only, or also futures (shorting, leverage)? Leverage greatly increases risk of ruin.
2. Which coins are in scope? Proposal: top 10 by liquidity only.
3. Is this for personal use or other users? This determines authentication, legal and compliance needs.
4. Budget for paid data sources (e.g. on-chain or news APIs)?
5. Which timeframes to focus on? Proposal: 1H, 4H and 1D, where fees matter less.

---

*Disclaimer: This document describes software for analysing markets. Nothing in it guarantees profit. Crypto trading carries a high risk of loss.*
