# Trend strategy v2 — training report

Generated 2026-12-11 12:29 UTC by `npm run train`.

**Verdict: does not pass every PRD threshold. Do not trade real money with it.**

- ✓ ≥ 100 trades over train+validation+test
- ✓ Out-of-sample expectancy > 0.15R (validation)
- ✓ Out-of-sample expectancy > 0.15R (test)
- ✗ Profit factor > 1.4 (test)
- ✓ Max drawdown < 15% (test)
- ✗ Sharpe > 1 (test)

## Test period (2025-01-01 → 2026-12-11), never used for any decision

| Trades | Win rate | Expectancy | Profit factor | Return | CAGR | Max drawdown | Sharpe | Time in market |
|---|---|---|---|---|---|---|---|---|
| 72 | 27.8% | 0.22R | 1.26 | 6.8% | 3.5% | 10.6% | 0.36 | 30.1% |

Buy and hold over the same period: BTC -49.8%, equal-weight basket of the 10 coins -68.6%.

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
| BTCUSDT | 18 | -0.04 | $-82.34 |
| ETHUSDT | 5 | 0.90 | $222.26 |
| BNBUSDT | 10 | 0.55 | $246.67 |
| SOLUSDT | 7 | 0.37 | $127.18 |
| XRPUSDT | 16 | -0.06 | $-75.09 |
| ADAUSDT | 6 | -0.08 | $-21.44 |
| DOGEUSDT | 4 | 0.13 | $35.20 |
| AVAXUSDT | 1 | -1.03 | $-57.99 |
| DOTUSDT | 0 | — | $0.00 |
| LINKUSDT | 5 | 1.11 | $288.77 |

Exits: stop loss 42, trailing stop 30.

## How it was built

- **Data:** Binance 4H and daily candles for BTCUSDT, ETHUSDT, BNBUSDT, SOLUSDT, XRPUSDT, ADAUSDT, DOGEUSDT, AVAXUSDT, DOTUSDT, LINKUSDT.
- **Costs:** 0.1% fee per side, 0.05% slippage per fill, entries at the next candle's open, stops checked against the candle low before the high.
- **Portfolio rules:** 0.5% of equity risked per trade (chosen on train, see below), at most 4 positions, 25% max per position, new trades stop for the day after a 3% loss.
- **Splits:** train 2019-01-01 → 2023-07-01, validation → 2025-01-01, test → today.

### Stage 1: strategy variant (train period only)

All variants were run at 1% risk per trade.

| Breakout | Initial stop | Trailing stop | Pullback entries | Trades | Expectancy | Profit factor | SQN | Max drawdown | CAGR |
|---|---|---|---|---|---|---|---|---|---|
| 20 candles | 2 ATR | 3.5 ATR | on | 516 | 0.31R | 1.33 | 2.90 | 34.1% | 29.5% |
| 20 candles | 2 ATR | 3.5 ATR | off | 315 | 0.44R | 1.52 | 2.71 | 20.7% | 24.6% |
| 20 candles | 2.5 ATR | 3.5 ATR | on | 495 | 0.25R | 1.34 | 2.78 | 31.8% | 23.8% |
| 20 candles | 2.5 ATR | 3.5 ATR | off | 298 | 0.40R | 1.63 | 2.87 | 16.3% | 24.0% |
| 20 candles | 3 ATR | 3.5 ATR | on | 481 | 0.21R | 1.36 | 2.68 | 28.2% | 19.5% |
| 20 candles | 3 ATR | 3.5 ATR | off | 294 | 0.34R | 1.66 | 2.87 | 14.0% | 20.7% |
| 20 candles | 2 ATR | 4.5 ATR | on | 390 | 0.90R | 1.72 | 2.97 | 31.6% | 72.0% |
| 20 candles | 2 ATR | 4.5 ATR | off | 255 | 1.05R | 2.07 | 2.75 | 23.8% | 52.4% |
| 20 candles | 2.5 ATR | 4.5 ATR | on | 362 | 0.77R | 1.78 | 2.93 | 29.2% | 58.8% |
| 20 candles | 2.5 ATR | 4.5 ATR | off | 230 | 1.15R | 2.70 | 3.11 | 18.1% | 60.2% |
| 20 candles | 3 ATR | 4.5 ATR | on | 349 | 0.64R | 1.83 | 2.84 | 25.0% | 47.5% |
| 20 candles | 3 ATR | 4.5 ATR | off | 222 | 0.96R | 2.70 | 3.03 | 15.8% | 48.5% |
| 20 candles | 2 ATR | 5.5 ATR | on | 315 | 1.09R | 1.88 | 3.03 | 31.6% | 65.7% |
| 20 candles | 2 ATR | 5.5 ATR | off | 223 | 1.41R | 2.51 | 3.09 | 28.8% | 62.0% |
| 20 candles | 2.5 ATR | 5.5 ATR | on | 282 | 0.98R | 2.00 | 3.00 | 29.0% | 56.7% |
| 20 candles | 2.5 ATR | 5.5 ATR | off | 202 | 1.28R | 2.82 | 3.10 | 23.1% | 54.9% |
| 20 candles | 3 ATR | 5.5 ATR | on | 270 | 0.62R | 1.80 | 2.95 | 28.2% | 33.4% |
| 20 candles | 3 ATR | 5.5 ATR | off | 193 | 1.08R | 2.76 | 3.01 | 20.4% | 45.2% |
| 20 candles | 2 ATR | 6.5 ATR | on | 263 | 1.35R | 2.03 | 3.31 | 33.8% | 71.2% |
| 20 candles | 2 ATR | 6.5 ATR | off | 197 | 1.85R | 3.07 | 3.61 | 31.2% | 77.6% |
| 20 candles | 2.5 ATR | 6.5 ATR | on | 233 | 1.26R | 2.23 | 3.37 | 28.1% | 62.5% |
| 20 candles | 2.5 ATR | 6.5 ATR | off | 174 | 1.72R | 3.51 | 3.64 | 25.3% | 67.5% |
| 20 candles | 3 ATR | 6.5 ATR | on | 224 | 0.93R | 2.07 | 2.94 | 26.3% | 43.8% |
| 20 candles | 3 ATR | 6.5 ATR | off | 166 | 1.49R | 3.38 | 3.61 | 22.8% | 56.4% |
| 20 candles | 2 ATR | 8 ATR | on | 214 | 2.51R | 2.26 | 2.46 | 36.9% | 89.2% |
| 20 candles | 2 ATR | 8 ATR | off | 169 | 3.28R | 3.58 | 2.60 | 30.2% | 95.6% |
| 20 candles | 2.5 ATR | 8 ATR | on | 191 | 2.22R | 2.48 | 2.42 | 32.2% | 76.9% |
| 20 candles | 2.5 ATR | 8 ATR | off | 152 | 3.04R | 4.00 | 2.62 | 27.3% | 86.7% |
| 20 candles | 3 ATR | 8 ATR | on | 179 | 1.90R | 2.57 | 2.33 | 29.5% | 62.7% |
| 20 candles | 3 ATR | 8 ATR | off | 144 | 2.65R | 4.13 | 2.60 | 25.9% | 73.5% |
| 55 candles | 2 ATR | 3.5 ATR | on | 498 | 0.34R | 1.36 | 3.01 | 34.1% | 31.0% |
| 55 candles | 2 ATR | 3.5 ATR | off | 250 | 0.49R | 1.69 | 2.87 | 17.0% | 24.0% |
| 55 candles | 2.5 ATR | 3.5 ATR | on | 478 | 0.27R | 1.36 | 2.84 | 31.3% | 24.5% |
| 55 candles | 2.5 ATR | 3.5 ATR | off | 233 | 0.45R | 1.85 | 3.08 | 13.3% | 23.1% |
| 55 candles | 3 ATR | 3.5 ATR | on | 465 | 0.22R | 1.37 | 2.72 | 27.5% | 19.9% |
| 55 candles | 3 ATR | 3.5 ATR | off | 231 | 0.38R | 1.86 | 3.04 | 13.3% | 19.3% |
| 55 candles | 2 ATR | 4.5 ATR | on | 370 | 0.94R | 1.75 | 3.02 | 31.7% | 71.8% |
| 55 candles | 2 ATR | 4.5 ATR | off | 196 | 1.29R | 2.55 | 2.81 | 21.8% | 52.7% |
| 55 candles | 2.5 ATR | 4.5 ATR | on | 340 | 0.81R | 1.84 | 3.00 | 28.6% | 59.0% |
| 55 candles | 2.5 ATR | 4.5 ATR | off | 174 | 1.26R | 3.13 | 3.01 | 18.1% | 50.0% |
| 55 candles | 3 ATR | 4.5 ATR | on | 329 | 0.68R | 1.89 | 2.90 | 24.2% | 47.4% |
| 55 candles | 3 ATR | 4.5 ATR | off | 169 | 1.07R | 3.14 | 2.99 | 16.4% | 41.8% |
| 55 candles | 2 ATR | 5.5 ATR | on | 296 | 1.17R | 1.97 | 3.11 | 31.2% | 67.3% |
| 55 candles | 2 ATR | 5.5 ATR | off | 174 | 1.69R | 3.02 | 3.08 | 26.3% | 60.4% |
| 55 candles | 2.5 ATR | 5.5 ATR | on | 263 | 1.05R | 2.06 | 3.05 | 27.8% | 56.6% |
| 55 candles | 2.5 ATR | 5.5 ATR | off | 154 | 1.60R | 3.44 | 3.14 | 22.0% | 54.9% |
| 55 candles | 3 ATR | 5.5 ATR | on | 250 | 0.70R | 1.94 | 3.19 | 26.6% | 35.9% |
| 55 candles | 3 ATR | 5.5 ATR | off | 151 | 1.31R | 3.22 | 3.02 | 20.1% | 44.4% |
| 55 candles | 2 ATR | 6.5 ATR | on | 249 | 1.43R | 2.09 | 3.35 | 31.0% | 70.8% |
| 55 candles | 2 ATR | 6.5 ATR | off | 159 | 1.99R | 3.27 | 3.41 | 29.8% | 65.1% |
| 55 candles | 2.5 ATR | 6.5 ATR | on | 219 | 1.34R | 2.27 | 3.38 | 26.8% | 60.9% |
| 55 candles | 2.5 ATR | 6.5 ATR | off | 141 | 1.87R | 3.67 | 3.46 | 26.6% | 59.1% |
| 55 candles | 3 ATR | 6.5 ATR | on | 206 | 1.08R | 2.28 | 3.13 | 25.3% | 47.0% |
| 55 candles | 3 ATR | 6.5 ATR | off | 136 | 1.58R | 3.56 | 3.40 | 24.4% | 49.2% |
| 55 candles | 2 ATR | 8 ATR | on | 200 | 2.25R | 2.37 | 3.38 | 33.5% | 85.8% |
| 55 candles | 2 ATR | 8 ATR | off | 140 | 2.66R | 4.03 | 3.57 | 26.8% | 76.3% |
| 55 candles | 2.5 ATR | 8 ATR | on | 170 | 2.15R | 2.75 | 3.42 | 27.9% | 75.1% |
| 55 candles | 2.5 ATR | 8 ATR | off | 125 | 3.15R | 4.60 | 2.43 | 29.0% | 74.3% |
| 55 candles | 3 ATR | 8 ATR | on | 162 | 1.59R | 2.64 | 3.32 | 25.2% | 52.8% |
| 55 candles | 3 ATR | 8 ATR | off | 119 | 2.79R | 4.69 | 2.45 | 28.3% | 65.3% |

Chosen: highest train SQN with at least 150 trades → **breakout 20, stop 2.5 ATR, trail 6.5 ATR, pullback off**.

Risk per trade (train period, chosen variant): 1% → 25.3% max drawdown, 0.75% → 21.5% max drawdown, 0.5% → 16.4% max drawdown. Chosen: **0.5%**, the largest that kept drawdown under 15%.

### Other ideas tested (train and validation only, not adopted unless noted)

| Change to the chosen variant | Train expectancy | Train PF | Validation expectancy | Validation PF |
|---|---|---|---|---|
| chosen variant as is | 1.70R | 3.69 | 0.91R | 2.18 |
| partial take-profit: half at +1R, rest to break-even | 0.68R | 2.39 | 0.29R | 1.47 |
| partial take-profit: half at +2R | 0.88R | 2.50 | 0.53R | 1.77 |
| time stop: exit if < +0.5R after 30 candles (5 days) | 1.40R | 3.66 | 0.67R | 2.03 |
| BTC must be in a full daily uptrend (EMA50 > EMA200) | 1.59R | 3.53 | 0.91R | 2.18 |
| stronger trend required (ADX ≥ 25) | 1.23R | 2.73 | 0.63R | 1.79 |
| more volume required (≥ 1.5× average) | 1.52R | 3.08 | 0.76R | 1.89 |

### Stage 2: win-probability model

Logistic regression on 13 features, trained on 232 historical trades (31.9% won). AUC: train 0.59, validation 0.48 (0.50 = no better than chance).

Calibration on validation (does "X% likely" mean X% actually won?):

| Model said | Trades | Model's average | Actually won |
|---|---|---|---|
| 20-30% | 42 | 27.1% | 31.0% |
| 30-40% | 100 | 34.3% | 34.0% |
| 40-50% | 10 | 42.1% | 20.0% |

Threshold choice on validation:

| Filter | Trades | Expectancy | Profit factor | Return |
|---|---|---|---|---|
| none | 103 | 0.91R | 2.18 | 49.4% |
| prob ≥ 0.25 | 108 | 0.77R | 1.94 | 42.1% |
| prob ≥ 0.3 | 99 | 0.84R | 2.13 | 45.0% |
| prob ≥ 0.35 | 75 | 0.87R | 2.13 | 34.7% |
| prob ≥ 0.4 | 22 | 1.13R | 2.43 | 12.3% |
| prob ≥ 0.45 | 3 | 1.43R | 5.15 | 2.1% |

The model filter did not clearly help on validation, so the bot trades every valid setup and only reports the probability as its confidence.

Most influential features (final model, standardised weights; positive = more likely to win):

- `ret20`: -0.273
- `distEma50Atr`: +0.218
- `ret120`: +0.154
- `atrPct`: +0.093
- `btcTrendPct`: -0.076
- `dailyEma50Slope`: -0.057
- `logVolRatio`: -0.039
- `distEma200Pct`: +0.030
- `adx`: -0.030
- `dailyTrendPct`: -0.023
- `rsi`: +0.022
- `breakoutAtr`: +0.009
- `isBreakout`: -0.001

## Limitations

- **Survivorship bias:** the coins are today's large caps. Coins that collapsed (e.g. LUNA, FTT) aren't in the data, which flatters every crypto backtest.
- **One market history:** 2019–2026 includes two bull and two bear markets. That's still a small number of regimes.
- **Fills:** real slippage in fast markets can be worse than 0.05%, especially on stop-outs.
- **Past performance does not guarantee future results.**
