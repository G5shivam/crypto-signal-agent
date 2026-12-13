# Range strategy v1 — training report

Generated 2026-12-13 10:45 UTC by `npm run train:candidates`.

**Verdict: does not pass every PRD threshold. Do not trade real money with it.**

- ✓ ≥ 100 trades over train+validation+test
- ✗ Out-of-sample expectancy > 0.15R (validation)
- ✗ Out-of-sample expectancy > 0.15R (test)
- ✗ Profit factor > 1.4 (test)
- ✗ Max drawdown < 15% (test)
- ✗ Sharpe > 1 (test)

## Results

The test period was never used for any decision. Train chose the settings; validation is a check only.

| Period | Trades | Win rate | Expectancy | Profit factor | Return | Max drawdown | Sharpe | Time in market |
|---|---|---|---|---|---|---|---|---|
| Train 2019-01-01 → 2023-07-01 | 262 | 55.0% | -0.09R | 0.77 | -11.2% | 15.7% | -0.53 | 12.7% |
| Validation → 2025-01-01 | 67 | 40.3% | -0.35R | 0.36 | -11.3% | 11.5% | -1.67 | 10.8% |
| **Test → 2026-12-13** | 141 | 50.4% | -0.18R | 0.61 | -12.0% | 15.1% | -1.18 | 15.6% |

BTC buy and hold over the test period: -48.0%.

### Test period by coin

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
| BTCUSDT | 7 | 0.20 | $76.03 |
| NEARUSDT | 5 | 0.29 | $68.26 |
| SUIUSDT | 4 | 0.24 | $49.32 |
| ARBUSDT | 2 | 0.43 | $39.60 |
| AVAXUSDT | 12 | 0.07 | $36.39 |
| XRPUSDT | 5 | 0.12 | $28.15 |
| ZECUSDT | 4 | 0.18 | $28.02 |
| TRXUSDT | 1 | 0.55 | $10.56 |
| HBARUSDT | 3 | -0.01 | $-3.90 |
| ETHUSDT | 4 | -0.09 | $-19.46 |
| XPLUSDT | 2 | -0.30 | $-27.75 |
| SHIBUSDT | 4 | -0.14 | $-31.20 |
| WLDUSDT | 4 | -0.22 | $-44.03 |
| PENGUUSDT | 1 | -1.03 | $-44.77 |
| PEPEUSDT | 8 | -0.14 | $-46.98 |
| ADAUSDT | 4 | -0.23 | $-49.47 |
| LINKUSDT | 4 | -0.25 | $-52.16 |
| FLOKIUSDT | 7 | -0.22 | $-72.88 |
| DOGEUSDT | 9 | -0.19 | $-78.38 |
| BOMEUSDT | 2 | -1.03 | $-100.16 |
| ENAUSDT | 8 | -0.30 | $-108.48 |
| BNBUSDT | 4 | -0.63 | $-121.76 |
| TRUMPUSDT | 9 | -0.40 | $-155.19 |
| SOLUSDT | 8 | -0.44 | $-172.37 |
| WIFUSDT | 11 | -0.37 | $-192.13 |
| BONKUSDT | 9 | -0.50 | $-217.71 |

Exits: target 77, stop loss 63, time stop 1.

## The rules

- **Regime:** only when the 4H market is not trending (ADX at or below the limit). The daily filter, when on, also requires the coin's daily close above its daily EMA200.
- **Entry:** 4H close below the lower Bollinger band (20 candles) with a low RSI. Filled at the next candle's open.
- **Exit:** take profit when price returns to the 20-candle average; stop below the entry; give up after 30 candles (5 days).
- **Instrument:** spot, long only.

## How it was built

- **Universe (no hindsight):** each calendar year, the top 20 coins by the previous year's Binance USDT volume, delisted coins included (the same list trend v3 uses).
- **Costs:** 0.1% fee per side, 0.05% slippage per fill, entries at the next candle's open, the worst order of events assumed inside each candle.
- **Portfolio rules:** 0.5% of equity risked per trade and at most 4 positions (both chosen on train), 25% max per position, new trades stop for the day after a 3% loss.

### Variants (train period only, 1% risk, max 4 positions)

| Band | RSI ≤ | ADX ≤ | Stop | Daily filter | Trades | Expectancy | Profit factor | SQN | Max drawdown |
|---|---|---|---|---|---|---|---|---|---|
| 2 sd | 30 | 20 | 1.5 ATR | above EMA200 | 86 | -0.27R | 0.53 | -2.32 | 26.6% |
| 2 sd | 30 | 20 | 1.5 ATR | none | 264 | -0.14R | 0.70 | -2.13 | 39.9% |
| 2 sd | 30 | 20 | 2.5 ATR | above EMA200 | 82 | -0.07R | 0.78 | -0.78 | 13.8% |
| 2 sd | 30 | 20 | 2.5 ATR | none | 254 | -0.08R | 0.77 | -1.61 | 27.1% |
| 2 sd | 30 | 25 | 1.5 ATR | above EMA200 | 181 | -0.21R | 0.62 | -2.68 | 36.5% |
| 2 sd | 30 | 25 | 1.5 ATR | none | 495 | -0.15R | 0.72 | -3.06 | 51.3% |
| 2 sd | 30 | 25 | 2.5 ATR | above EMA200 | 168 | -0.11R | 0.71 | -1.82 | 23.5% |
| 2 sd | 30 | 25 | 2.5 ATR | none | 452 | -0.10R | 0.74 | -2.69 | 40.4% |
| 2 sd | 30 | off | 1.5 ATR | above EMA200 | 409 | -0.12R | 0.76 | -2.30 | 42.9% |
| 2 sd | 30 | off | 1.5 ATR | none | 957 | -0.09R | 0.84 | -2.47 | 60.2% |
| 2 sd | 30 | off | 2.5 ATR | above EMA200 | 362 | -0.08R | 0.77 | -1.96 | 31.0% |
| 2 sd | 30 | off | 2.5 ATR | none | 837 | -0.07R | 0.82 | -2.45 | 51.0% |
| 2 sd | 35 | 20 | 1.5 ATR | above EMA200 | 276 | -0.20R | 0.64 | -3.36 | 46.7% |
| 2 sd | 35 | 20 | 1.5 ATR | none | 726 | -0.18R | 0.66 | -4.83 | 69.3% |
| 2 sd | 35 | 20 | 2.5 ATR | above EMA200 | 255 | -0.10R | 0.69 | -2.27 | 33.0% |
| 2 sd | 35 | 20 | 2.5 ATR | none | 647 | -0.12R | 0.66 | -4.23 | 58.1% |
| 2 sd | 35 | 25 | 1.5 ATR | above EMA200 | 450 | -0.21R | 0.65 | -4.45 | 61.4% |
| 2 sd | 35 | 25 | 1.5 ATR | none | 1002 | -0.20R | 0.66 | -6.18 | 82.0% |
| 2 sd | 35 | 25 | 2.5 ATR | above EMA200 | 388 | -0.11R | 0.69 | -3.07 | 42.3% |
| 2 sd | 35 | 25 | 2.5 ATR | none | 877 | -0.13R | 0.66 | -5.28 | 71.2% |
| 2 sd | 35 | off | 1.5 ATR | above EMA200 | 715 | -0.13R | 0.78 | -3.30 | 62.9% |
| 2 sd | 35 | off | 1.5 ATR | none | 1473 | -0.14R | 0.79 | -5.27 | 83.3% |
| 2 sd | 35 | off | 2.5 ATR | above EMA200 | 607 | -0.05R | 0.84 | -1.70 | 38.6% |
| 2 sd | 35 | off | 2.5 ATR | none | 1262 | -0.09R | 0.78 | -4.33 | 71.7% |
| 2.5 sd | 30 | 20 | 1.5 ATR | above EMA200 | 77 | -0.31R | 0.48 | -2.51 | 26.3% |
| 2.5 sd | 30 | 20 | 1.5 ATR | none | 226 | -0.12R | 0.72 | -1.66 | 34.1% |
| 2.5 sd | 30 | 20 | 2.5 ATR | above EMA200 | 72 | -0.12R | 0.67 | -1.25 | 14.9% |
| 2.5 sd | 30 | 20 | 2.5 ATR | none | 218 | -0.09R | 0.74 | -1.77 | 27.6% |
| 2.5 sd | 30 | 25 | 1.5 ATR | above EMA200 | 151 | -0.26R | 0.56 | -3.04 | 35.3% |
| 2.5 sd | 30 | 25 | 1.5 ATR | none | 387 | -0.13R | 0.74 | -2.43 | 41.3% |
| 2.5 sd | 30 | 25 | 2.5 ATR | above EMA200 | 144 | -0.15R | 0.64 | -2.28 | 24.6% |
| 2.5 sd | 30 | 25 | 2.5 ATR | none | 361 | -0.09R | 0.76 | -2.17 | 32.7% |
| 2.5 sd | 30 | off | 1.5 ATR | above EMA200 | 284 | -0.19R | 0.66 | -2.93 | 44.6% |
| 2.5 sd | 30 | off | 1.5 ATR | none | 664 | -0.16R | 0.73 | -3.76 | 65.0% |
| 2.5 sd | 30 | off | 2.5 ATR | above EMA200 | 260 | -0.11R | 0.70 | -2.36 | 31.4% |
| 2.5 sd | 30 | off | 2.5 ATR | none | 609 | -0.11R | 0.73 | -3.25 | 51.2% |
| 2.5 sd | 35 | 20 | 1.5 ATR | above EMA200 | 217 | -0.23R | 0.61 | -3.38 | 42.5% |
| 2.5 sd | 35 | 20 | 1.5 ATR | none | 547 | -0.19R | 0.66 | -4.40 | 62.8% |
| 2.5 sd | 35 | 20 | 2.5 ATR | above EMA200 | 200 | -0.14R | 0.63 | -2.71 | 31.9% |
| 2.5 sd | 35 | 20 | 2.5 ATR | none | 497 | -0.14R | 0.64 | -4.13 | 52.3% |
| 2.5 sd | 35 | 25 | 1.5 ATR | above EMA200 | 332 | -0.21R | 0.65 | -3.77 | 50.5% |
| 2.5 sd | 35 | 25 | 1.5 ATR | none | 741 | -0.18R | 0.69 | -4.85 | 70.4% |
| 2.5 sd | 35 | 25 | 2.5 ATR | above EMA200 | 299 | -0.16R | 0.61 | -3.73 | 42.9% |
| 2.5 sd | 35 | 25 | 2.5 ATR | none | 666 | -0.14R | 0.65 | -4.91 | 65.3% |
| 2.5 sd | 35 | off | 1.5 ATR | above EMA200 | 476 | -0.21R | 0.64 | -4.58 | 65.1% |
| 2.5 sd | 35 | off | 1.5 ATR | none | 1006 | -0.17R | 0.70 | -5.30 | 79.1% |
| 2.5 sd | 35 | off | 2.5 ATR | above EMA200 | 419 | -0.14R | 0.65 | -3.75 | 50.0% |
| 2.5 sd | 35 | off | 2.5 ATR | none | 884 | -0.13R | 0.68 | -5.04 | 71.5% |

Chosen: highest train SQN with at least 100 trades → **band 2 sd, rsi ≤ 30, adx ≤ 20, stop 2.5 ATR, daily filter none**.

### Portfolio settings (train period, chosen variant)

| Risk per trade | Max positions | Train CAGR | Train max drawdown |
|---|---|---|---|
| 1% | 4 | -4.8% | 27.1% |
| 0.75% | 4 | -3.3% | 20.0% |
| 0.5% | 4 | -2.6% | 15.7% |
| 1% | 6 | -5.3% | 31.4% |
| 0.75% | 6 | -4.3% | 25.0% |
| 0.5% | 6 | -3.3% | 20.0% |
| 1% | 8 | -6.3% | 35.0% |
| 0.75% | 8 | -4.7% | 27.9% |
| 0.5% | 8 | -4.1% | 22.7% |

Chosen: **0.5% risk, max 4 positions**. Nothing stayed under 15% on train, so this is the setting with the lowest drawdown.

## Limitations

- **Target fills:** the take-profit is assumed to fill at the 20-candle average with normal slippage whenever the candle's high reaches it.
- **Small wins, larger losses:** this kind of strategy wins often but each stop costs several wins, so results depend heavily on the win rate holding up.
- **The test period has been seen before.** Earlier versions of the trend strategy were tested on 2025–26, so it was already known to be a falling market when this strategy was designed. Settings were still chosen on train data only.
- **Past performance does not guarantee future results.**
