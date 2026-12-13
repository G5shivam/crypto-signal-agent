# Trend strategy v3 — training report

Generated 2026-12-13 09:27 UTC by `npm run train`.

**Verdict: does not pass every PRD threshold. Do not trade real money with it.**

- ✓ ≥ 100 trades over train+validation+test
- ✓ Out-of-sample expectancy > 0.15R (validation)
- ✗ Out-of-sample expectancy > 0.15R (test)
- ✗ Profit factor > 1.4 (test)
- ✓ Max drawdown < 15% (test)
- ✗ Sharpe > 1 (test)

## Test period (2025-01-01 → 2026-12-13), never used for any decision

| Trades | Win rate | Expectancy | Profit factor | Return | CAGR | Max drawdown | Sharpe | Time in market |
|---|---|---|---|---|---|---|---|---|
| 64 | 23.4% | 0.11R | 1.11 | 2.5% | 1.3% | 9.6% | 0.17 | 33.2% |

Buy and hold over the same period: BTC -48.0%, equal-weight basket of the 20 coins in the universe at the start -76.2%.

### Do the rules work on coins they were never tuned on?

The first two versions were designed on 10 hand-picked coins. This table separates those from every other coin in the universe.

| Period | Original 10: trades | Avg R | PF (in R) | Other coins: trades | Avg R | PF (in R) |
|---|---|---|---|---|---|---|
| train | 82 | 2.60R | 5.87 | 73 | 0.11R | 1.15 |
| validation | 64 | 0.52R | 1.89 | 25 | 0.52R | 1.73 |
| test | 51 | 0.01R | 1.01 | 13 | 0.49R | 1.62 |

### Test period by coin

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
| ZECUSDT | 2 | 6.47 | $631.03 |
| BNBUSDT | 8 | 0.64 | $198.00 |
| LINKUSDT | 4 | 0.38 | $72.96 |
| DOGEUSDT | 2 | 0.70 | $69.76 |
| BTCUSDT | 11 | 0.09 | $43.82 |
| SUIUSDT | 4 | -0.09 | $-25.97 |
| ADAUSDT | 3 | -0.29 | $-44.68 |
| AVAXUSDT | 1 | -0.90 | $-47.58 |
| PEPEUSDT | 2 | -0.54 | $-52.60 |
| ETHUSDT | 3 | -0.40 | $-63.16 |
| TRXUSDT | 2 | -1.14 | $-96.32 |
| SOLUSDT | 5 | -0.38 | $-97.51 |
| ENAUSDT | 3 | -0.93 | $-141.18 |
| XRPUSDT | 14 | -0.26 | $-194.46 |

Exits: stop loss 39, trailing stop 25.

## How it was built

)}.", ")}.
- **Costs:** 0.1% fee per side, 0.05% slippage per fill, entries at the next candle's open, stops checked against the candle low before the high.
- **Portfolio rules:** 0.5% of equity risked per trade and at most 4 positions (both chosen on train, see below), 25% max per position, new trades stop for the day after a 3% loss.
- **Splits:** train 2019-01-01 → 2023-07-01, validation → 2025-01-01, test → today.

### Stage 1: strategy variant (train period only)

All variants were run at 1% risk per trade.

| Breakout | Initial stop | Trailing stop | Pullback entries | Trades | Expectancy | Profit factor | SQN | Max drawdown | CAGR |
|---|---|---|---|---|---|---|---|---|---|
| 20 candles | 2 ATR | 3.5 ATR | on | 626 | 0.22R | 1.24 | 2.48 | 36.9% | 24.6% |
| 20 candles | 2 ATR | 3.5 ATR | off | 422 | 0.25R | 1.25 | 2.04 | 35.8% | 16.8% |
| 20 candles | 2.5 ATR | 3.5 ATR | on | 594 | 0.18R | 1.25 | 2.36 | 33.5% | 19.5% |
| 20 candles | 2.5 ATR | 3.5 ATR | off | 396 | 0.23R | 1.31 | 2.21 | 32.0% | 16.7% |
| 20 candles | 3 ATR | 3.5 ATR | on | 574 | 0.16R | 1.30 | 2.49 | 29.0% | 18.3% |
| 20 candles | 3 ATR | 3.5 ATR | off | 389 | 0.20R | 1.33 | 2.21 | 28.7% | 14.8% |
| 20 candles | 2 ATR | 4.5 ATR | on | 465 | 0.63R | 1.57 | 2.63 | 31.0% | 57.2% |
| 20 candles | 2 ATR | 4.5 ATR | off | 336 | 0.71R | 1.63 | 2.45 | 23.7% | 44.4% |
| 20 candles | 2.5 ATR | 4.5 ATR | on | 434 | 0.52R | 1.57 | 2.54 | 28.7% | 45.2% |
| 20 candles | 2.5 ATR | 4.5 ATR | off | 306 | 0.66R | 1.72 | 2.59 | 23.5% | 40.5% |
| 20 candles | 3 ATR | 4.5 ATR | on | 417 | 0.41R | 1.53 | 2.31 | 26.6% | 33.9% |
| 20 candles | 3 ATR | 4.5 ATR | off | 299 | 0.52R | 1.69 | 2.39 | 24.4% | 31.9% |
| 20 candles | 2 ATR | 5.5 ATR | on | 373 | 0.82R | 1.67 | 2.87 | 33.2% | 57.6% |
| 20 candles | 2 ATR | 5.5 ATR | off | 292 | 0.86R | 1.66 | 2.65 | 27.2% | 43.6% |
| 20 candles | 2.5 ATR | 5.5 ATR | on | 340 | 0.55R | 1.57 | 3.22 | 31.4% | 36.2% |
| 20 candles | 2.5 ATR | 5.5 ATR | off | 268 | 0.73R | 1.72 | 2.58 | 25.5% | 37.0% |
| 20 candles | 3 ATR | 5.5 ATR | on | 322 | 0.46R | 1.58 | 3.06 | 31.5% | 29.2% |
| 20 candles | 3 ATR | 5.5 ATR | off | 257 | 0.62R | 1.71 | 2.52 | 25.9% | 31.4% |
| 20 candles | 2 ATR | 6.5 ATR | on | 312 | 0.94R | 1.82 | 2.98 | 32.4% | 58.1% |
| 20 candles | 2 ATR | 6.5 ATR | off | 250 | 1.21R | 1.98 | 3.20 | 31.5% | 57.4% |
| 20 candles | 2.5 ATR | 6.5 ATR | on | 284 | 0.82R | 1.83 | 2.96 | 28.7% | 47.4% |
| 20 candles | 2.5 ATR | 6.5 ATR | off | 229 | 1.04R | 2.00 | 3.11 | 28.5% | 47.7% |
| 20 candles | 3 ATR | 6.5 ATR | on | 265 | 0.73R | 1.83 | 2.92 | 28.6% | 40.6% |
| 20 candles | 3 ATR | 6.5 ATR | off | 219 | 0.82R | 1.91 | 3.04 | 28.2% | 36.8% |
| 20 candles | 2 ATR | 8 ATR | on | 270 | 1.03R | 1.80 | 2.91 | 36.9% | 52.0% |
| 20 candles | 2 ATR | 8 ATR | off | 215 | 2.06R | 2.26 | 2.14 | 35.8% | 73.1% |
| 20 candles | 2.5 ATR | 8 ATR | on | 239 | 0.94R | 1.82 | 2.93 | 30.9% | 43.8% |
| 20 candles | 2.5 ATR | 8 ATR | off | 194 | 1.99R | 2.29 | 2.25 | 31.7% | 70.3% |
| 20 candles | 3 ATR | 8 ATR | on | 226 | 0.67R | 1.70 | 2.45 | 28.0% | 29.0% |
| 20 candles | 3 ATR | 8 ATR | off | 182 | 1.71R | 2.35 | 2.17 | 27.5% | 57.5% |
| 55 candles | 2 ATR | 3.5 ATR | on | 599 | 0.23R | 1.26 | 2.47 | 35.7% | 24.3% |
| 55 candles | 2 ATR | 3.5 ATR | off | 340 | 0.23R | 1.27 | 1.79 | 24.6% | 12.9% |
| 55 candles | 2.5 ATR | 3.5 ATR | on | 571 | 0.18R | 1.26 | 2.27 | 31.1% | 18.1% |
| 55 candles | 2.5 ATR | 3.5 ATR | off | 319 | 0.22R | 1.38 | 2.09 | 21.1% | 14.3% |
| 55 candles | 3 ATR | 3.5 ATR | on | 551 | 0.16R | 1.32 | 2.43 | 26.3% | 17.5% |
| 55 candles | 3 ATR | 3.5 ATR | off | 312 | 0.19R | 1.40 | 2.10 | 18.4% | 12.5% |
| 55 candles | 2 ATR | 4.5 ATR | on | 444 | 0.60R | 1.57 | 2.50 | 32.1% | 51.1% |
| 55 candles | 2 ATR | 4.5 ATR | off | 266 | 0.72R | 1.72 | 2.15 | 23.5% | 35.1% |
| 55 candles | 2.5 ATR | 4.5 ATR | on | 412 | 0.48R | 1.56 | 2.32 | 27.7% | 37.7% |
| 55 candles | 2.5 ATR | 4.5 ATR | off | 235 | 0.79R | 2.07 | 2.57 | 19.0% | 38.8% |
| 55 candles | 3 ATR | 4.5 ATR | on | 393 | 0.45R | 1.60 | 2.39 | 25.0% | 35.8% |
| 55 candles | 3 ATR | 4.5 ATR | off | 221 | 0.71R | 2.23 | 2.62 | 15.2% | 34.0% |
| 55 candles | 2 ATR | 5.5 ATR | on | 355 | 0.82R | 1.69 | 2.78 | 34.6% | 54.5% |
| 55 candles | 2 ATR | 5.5 ATR | off | 228 | 1.07R | 2.05 | 2.68 | 25.6% | 45.9% |
| 55 candles | 2.5 ATR | 5.5 ATR | on | 319 | 0.57R | 1.62 | 3.18 | 30.5% | 35.2% |
| 55 candles | 2.5 ATR | 5.5 ATR | off | 200 | 1.01R | 2.29 | 2.87 | 20.4% | 42.5% |
| 55 candles | 3 ATR | 5.5 ATR | on | 302 | 0.47R | 1.63 | 3.03 | 30.2% | 28.3% |
| 55 candles | 3 ATR | 5.5 ATR | off | 192 | 0.85R | 2.35 | 2.82 | 18.1% | 35.5% |
| 55 candles | 2 ATR | 6.5 ATR | on | 304 | 0.90R | 1.80 | 2.82 | 32.6% | 51.7% |
| 55 candles | 2 ATR | 6.5 ATR | off | 201 | 1.36R | 2.34 | 3.03 | 27.9% | 52.1% |
| 55 candles | 2.5 ATR | 6.5 ATR | on | 268 | 0.84R | 1.93 | 2.90 | 27.4% | 45.7% |
| 55 candles | 2.5 ATR | 6.5 ATR | off | 176 | 1.20R | 2.55 | 3.31 | 22.7% | 45.3% |
| 55 candles | 3 ATR | 6.5 ATR | on | 253 | 0.67R | 1.82 | 2.64 | 27.0% | 34.4% |
| 55 candles | 3 ATR | 6.5 ATR | off | 166 | 0.87R | 2.31 | 3.22 | 18.5% | 31.6% |
| 55 candles | 2 ATR | 8 ATR | on | 262 | 0.94R | 1.73 | 2.62 | 35.6% | 41.9% |
| 55 candles | 2 ATR | 8 ATR | off | 183 | 1.49R | 2.25 | 3.05 | 31.9% | 50.6% |
| 55 candles | 2.5 ATR | 8 ATR | on | 227 | 0.90R | 1.85 | 2.73 | 29.8% | 38.0% |
| 55 candles | 2.5 ATR | 8 ATR | off | 155 | 1.43R | 2.53 | 3.38 | 25.6% | 46.9% |
| 55 candles | 3 ATR | 8 ATR | on | 211 | 0.69R | 1.75 | 2.36 | 28.6% | 27.3% |
| 55 candles | 3 ATR | 8 ATR | off | 144 | 1.22R | 2.57 | 3.30 | 22.1% | 38.2% |

Chosen: highest train SQN with at least 150 trades → **breakout 55, stop 2.5 ATR, trail 8 ATR, pullback off**.

Portfolio settings (train period, chosen variant):

| Risk per trade | Max positions | Train CAGR | Train max drawdown |
|---|---|---|---|
| 1% | 4 | 46.9% | 25.6% |
| 0.75% | 4 | 37.0% | 20.5% |
| 0.5% | 4 | 25.2% | 15.1% |
| 1% | 6 | 41.0% | 36.1% |
| 0.75% | 6 | 47.7% | 30.8% |
| 0.5% | 6 | 33.9% | 24.8% |
| 1% | 8 | 47.4% | 30.9% |
| 0.75% | 8 | 51.6% | 31.5% |
| 0.5% | 8 | 38.0% | 25.8% |

Chosen: **0.5% risk, max 4 positions**. No combination stayed under 15% on train, so this is the one with the lowest drawdown.

### Other ideas tested (train and validation only, not adopted unless noted)

| Change to the chosen variant | Train expectancy | Train PF | Validation expectancy | Validation PF |
|---|---|---|---|---|
| chosen variant as is | 1.43R | 2.91 | 0.52R | 1.73 |
| partial take-profit: half at +1R, rest to break-even | 0.50R | 2.15 | 0.26R | 1.51 |
| partial take-profit: half at +2R | 0.74R | 2.23 | 0.39R | 1.61 |
| time stop: exit if < +0.5R after 30 candles (5 days) | 0.82R | 2.45 | 0.46R | 1.72 |
| BTC must be in a full daily uptrend (EMA50 > EMA200) | 1.37R | 2.80 | 0.52R | 1.73 |
| stronger trend required (ADX ≥ 25) | 1.18R | 2.54 | 0.58R | 1.91 |
| more volume required (≥ 1.5× average) | 1.63R | 3.15 | 0.43R | 1.62 |

### Stage 2: win-probability model

Logistic regression on 13 features, trained on 342 historical trades (27.2% won). AUC: train 0.64, validation 0.42 (0.50 = no better than chance).

Calibration on validation (does "X% likely" mean X% actually won?):

| Model said | Trades | Model's average | Actually won |
|---|---|---|---|
| 0-20% | 18 | 16.4% | 50.0% |
| 20-30% | 86 | 25.0% | 29.1% |
| 30-40% | 45 | 33.5% | 28.9% |
| 40-50% | 7 | 43.5% | 14.3% |
| 60-100% | 1 | 66.1% | 100.0% |

Threshold choice on validation:

| Filter | Trades | Expectancy | Profit factor | Return |
|---|---|---|---|---|
| none | 89 | 0.52R | 1.73 | 23.5% |
| prob ≥ 0.25 | 71 | 1.13R | 2.40 | 41.2% |
| prob ≥ 0.3 | 50 | 1.40R | 2.78 | 36.1% |
| prob ≥ 0.35 | 30 | 0.47R | 1.51 | 6.6% |
| prob ≥ 0.4 | 14 | 0.73R | 2.04 | 5.0% |
| prob ≥ 0.45 | 7 | 1.84R | 5.06 | 6.5% |

The model filter did not clearly help on validation, so the bot trades every valid setup and only reports the probability as its confidence.

Most influential features (final model, standardised weights; positive = more likely to win):

- `ret20`: -0.225
- `distEma50Atr`: -0.197
- `breakoutAtr`: +0.189
- `logVolRatio`: -0.188
- `rsi`: +0.137
- `distEma200Pct`: +0.127
- `btcTrendPct`: +0.101
- `dailyTrendPct`: -0.096
- `atrPct`: -0.073
- `dailyEma50Slope`: +0.058
- `adx`: +0.034
- `ret120`: +0.007
- `isBreakout`: +0.003

## Limitations

- **Survivorship bias is reduced, not gone:** the universe is rebuilt each year from the previous year's volume and includes coins that were later delisted. Coins Binance has removed from its API entirely would still be missing.
- **One market history:** 2019–2026 includes two bull and two bear markets. That's still a small number of regimes.
- **Fills:** real slippage in fast markets can be worse than 0.05%, especially on stop-outs.
- **Past performance does not guarantee future results.**
