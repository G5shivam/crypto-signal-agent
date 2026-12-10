# Trend strategy v1 — training report

Generated 2026-12-08 10:13 UTC by `npm run train`.

**Verdict: does not pass every PRD threshold. Do not trade real money with it.**

- ✓ ≥ 100 trades over train+validation+test
- ✓ Out-of-sample expectancy > 0.15R (validation)
- ✓ Out-of-sample expectancy > 0 (test)
- ✗ Profit factor > 1.4 (test)
- ✓ Max drawdown < 15% (test)

## Test period (2025-01-01 → 2026-12-08), never used for any decision

| Trades | Win rate | Expectancy | Profit factor | Return | CAGR | Max drawdown | Sharpe | Time in market |
|---|---|---|---|---|---|---|---|---|
| 53 | 37.7% | 0.11R | 1.13 | 3.1% | 1.6% | 8.8% | 0.20 | 12.2% |

Without the model filter the strategy made 80 trades at 0.07R per trade (1.4% return).

Buy and hold over the same period: BTC -49.1%, equal-weight basket of the 10 coins -68.1%.

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
| BTCUSDT | 13 | 0.21 | $109.53 |
| ETHUSDT | 6 | 0.52 | $350.46 |
| BNBUSDT | 10 | 0.28 | $91.88 |
| SOLUSDT | 4 | -0.20 | $-74.67 |
| XRPUSDT | 9 | -0.19 | $-131.85 |
| ADAUSDT | 3 | -1.05 | $-309.73 |
| DOGEUSDT | 2 | 0.20 | $41.23 |
| AVAXUSDT | 2 | 0.83 | $159.18 |
| DOTUSDT | 0 | — | $0.00 |
| LINKUSDT | 4 | 0.18 | $69.31 |

Exits: stop loss 23, trailing stop 30.

## How it was built

- **Data:** Binance 4H and daily candles for BTCUSDT, ETHUSDT, BNBUSDT, SOLUSDT, XRPUSDT, ADAUSDT, DOGEUSDT, AVAXUSDT, DOTUSDT, LINKUSDT.
- **Costs:** 0.1% fee per side, 0.05% slippage per fill, entries at the next candle's open, stops checked against the candle low before the high.
- **Portfolio rules:** 1% of equity risked per trade, at most 4 positions, 25% max per position, new trades stop for the day after a 3% loss.
- **Splits:** train 2019-01-01 → 2023-07-01, validation → 2025-01-01, test → today.

### Stage 1: strategy variant (train period only)

| Breakout | Trailing stop | Pullback entries | Trades | Expectancy | Profit factor | Max drawdown | CAGR |
|---|---|---|---|---|---|---|---|
| 20 candles | 2.5 ATR | on | 711 | 0.21R | 1.33 | 33.1% | 32.2% |
| 20 candles | 2.5 ATR | off | 409 | 0.20R | 1.35 | 19.9% | 16.3% |
| 20 candles | 3.5 ATR | on | 516 | 0.31R | 1.33 | 34.1% | 29.5% |
| 20 candles | 3.5 ATR | off | 315 | 0.44R | 1.52 | 20.7% | 24.6% |
| 55 candles | 2.5 ATR | on | 688 | 0.18R | 1.29 | 34.1% | 27.0% |
| 55 candles | 2.5 ATR | off | 336 | 0.18R | 1.31 | 20.8% | 11.8% |
| 55 candles | 3.5 ATR | on | 498 | 0.34R | 1.36 | 34.1% | 31.0% |
| 55 candles | 3.5 ATR | off | 250 | 0.49R | 1.69 | 17.0% | 24.0% |

Chosen: highest train expectancy with at least 150 trades → breakout 55, trailing 3.5 ATR, pullback entries off.

### Stage 2: win-probability model

Logistic regression on 13 features, trained on 283 historical trades (33.9% won). AUC: train 0.64, validation 0.54 (0.50 = no better than chance).

Calibration on validation (does "X% likely" mean X% actually won?):

| Model said | Trades | Model's average | Actually won |
|---|---|---|---|
| 20-30% | 40 | 27.5% | 32.5% |
| 30-40% | 96 | 34.6% | 35.4% |
| 40-50% | 23 | 43.5% | 43.5% |
| 50-60% | 3 | 55.2% | 0.0% |
| 60-100% | 2 | 67.1% | 50.0% |

Threshold choice on validation:

| Filter | Trades | Expectancy | Profit factor | Return |
|---|---|---|---|---|
| none | 139 | 0.42R | 1.48 | 46.9% |
| prob ≥ 0.25 | 135 | 0.44R | 1.52 | 47.9% |
| prob ≥ 0.3 | 121 | 0.50R | 1.63 | 52.0% |
| prob ≥ 0.35 | 94 | 0.67R | 1.95 | 57.5% |
| prob ≥ 0.4 | 62 | 0.70R | 1.85 | 34.5% |
| prob ≥ 0.45 | 46 | 0.50R | 1.63 | 17.5% |

Used: probability ≥ 0.4.

Most influential features (final model, standardised weights; positive = more likely to win):

- `distEma200Pct`: +0.409
- `atrPct`: -0.335
- `logVolRatio`: +0.186
- `btcTrendPct`: -0.124
- `dailyTrendPct`: +0.077
- `adx`: +0.069
- `dailyEma50Slope`: -0.061
- `ret20`: +0.057
- `breakoutAtr`: +0.052
- `distEma50Atr`: +0.041
- `rsi`: -0.037
- `ret120`: -0.036
- `isBreakout`: +0.001

## Limitations

- **Survivorship bias:** the coins are today's large caps. Coins that collapsed (e.g. LUNA, FTT) aren't in the data, which flatters every crypto backtest.
- **One market history:** 2019–2026 includes two bull and two bear markets. That's still a small number of regimes.
- **Fills:** real slippage in fast markets can be worse than 0.05%, especially on stop-outs.
- **Past performance does not guarantee future results.**
