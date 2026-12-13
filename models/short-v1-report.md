# Short strategy v1 — training report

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
| Train 2019-01-01 → 2023-07-01 | 221 | 43.4% | 0.09R | 1.25 | 18.5% | 12.2% | 0.36 | 15.4% |
| Validation → 2025-01-01 | 50 | 28.0% | -0.18R | 0.54 | -8.1% | 10.7% | -0.78 | 10.8% |
| **Test → 2026-12-13** | 193 | 35.8% | 0.02R | 1.01 | 0.4% | 18.5% | 0.09 | 35.1% |

BTC buy and hold over the test period: -48.0%. Funding over the test: paid $100.53 in total on a $10000 account.

### Test period by coin

| Coin | Trades | Avg R | P&L |
|---|---|---|---|
| SUIUSDT | 9 | 0.55 | $461.87 |
| HBARUSDT | 6 | 0.43 | $241.17 |
| PENGUUSDT | 7 | 0.36 | $239.18 |
| ARBUSDT | 3 | 0.70 | $200.52 |
| BTCUSDT | 11 | 0.25 | $176.85 |
| TRXUSDT | 4 | 0.43 | $108.17 |
| BOMEUSDT | 1 | 1.06 | $101.70 |
| ADAUSDT | 7 | 0.15 | $100.06 |
| XPLUSDT | 8 | 0.11 | $74.02 |
| NEARUSDT | 3 | 0.14 | $39.03 |
| LTCUSDT | 10 | 0.04 | $37.42 |
| XRPUSDT | 14 | -0.01 | $-3.43 |
| TRUMPUSDT | 11 | 0.02 | $-4.10 |
| BNBUSDT | 5 | -0.02 | $-10.49 |
| PEPEUSDT | 9 | -0.02 | $-22.96 |
| SOLUSDT | 13 | -0.03 | $-39.03 |
| LINKUSDT | 5 | -0.11 | $-44.91 |
| WLDUSDT | 2 | -0.34 | $-66.76 |
| ZECUSDT | 1 | -0.71 | $-73.21 |
| BONKUSDT | 2 | -0.44 | $-84.88 |
| FLOKIUSDT | 2 | -0.56 | $-112.77 |
| ENAUSDT | 17 | -0.09 | $-158.56 |
| WIFUSDT | 10 | -0.18 | $-179.49 |
| AVAXUSDT | 12 | -0.16 | $-205.89 |
| DOGEUSDT | 13 | -0.26 | $-364.20 |
| ETHUSDT | 8 | -0.49 | $-373.57 |

Exits: trailing stop 186, stop gap 1, stop loss 4, end of period 2.

## The rules

- **Regime:** only short when the coin's daily close is below its daily EMA200 with EMA50 < EMA200, and Bitcoin is below its daily EMA200.
- **Entry:** 4H close below the lowest low of the last N candles, ADX ≥ 20, −DI > +DI, volume at least average. Filled at the next candle's open.
- **Exit:** stop above the entry, then a trailing stop above the lowest low since entry. Also exits if the coin's daily close moves back above its EMA200.
- **Instrument:** perpetual futures at 1×, so a position never exceeds the cash behind it. A coin can only be shorted once its contract existed.
- **Funding:** the real historical funding rate is paid or received every 8 hours while a short is open.

## How it was built

- **Universe (no hindsight):** each calendar year, the top 20 coins by the previous year's Binance USDT volume, delisted coins included (the same list trend v3 uses).
- **Costs:** 0.1% fee per side, 0.05% slippage per fill, entries at the next candle's open, the worst order of events assumed inside each candle.
- **Portfolio rules:** 1% of equity risked per trade and at most 4 positions (both chosen on train), 25% max per position, new trades stop for the day after a 3% loss.

### Variants (train period only, 1% risk, max 4 positions)

| Breakdown | Initial stop | Trailing stop | Trades | Expectancy | Profit factor | SQN | Max drawdown |
|---|---|---|---|---|---|---|---|
| 20 candles | 2 ATR | 3 ATR | 224 | 0.13R | 1.25 | 1.38 | 15.9% |
| 20 candles | 2 ATR | 4.5 ATR | 185 | 0.06R | 1.07 | 0.54 | 20.1% |
| 20 candles | 2 ATR | 6.5 ATR | 153 | 0.14R | 1.14 | 0.83 | 25.5% |
| 20 candles | 3 ATR | 3 ATR | 221 | 0.09R | 1.25 | 1.39 | 12.2% |
| 20 candles | 3 ATR | 4.5 ATR | 173 | 0.03R | 1.03 | 0.32 | 17.1% |
| 20 candles | 3 ATR | 6.5 ATR | 135 | 0.11R | 1.15 | 0.85 | 20.7% |
| 55 candles | 2 ATR | 3 ATR | 172 | 0.14R | 1.29 | 1.29 | 20.0% |
| 55 candles | 2 ATR | 4.5 ATR | 144 | 0.09R | 1.15 | 0.67 | 22.5% |
| 55 candles | 2 ATR | 6.5 ATR | 124 | 0.14R | 1.19 | 0.75 | 24.8% |
| 55 candles | 3 ATR | 3 ATR | 169 | 0.09R | 1.22 | 1.14 | 15.3% |
| 55 candles | 3 ATR | 4.5 ATR | 137 | 0.05R | 1.07 | 0.50 | 18.3% |
| 55 candles | 3 ATR | 6.5 ATR | 114 | 0.06R | 1.07 | 0.44 | 22.3% |

Chosen: highest train SQN with at least 100 trades → **breakdown 20 candles, initial stop 3 ATR, trailing stop 3 ATR**.

### Portfolio settings (train period, chosen variant)

| Risk per trade | Max positions | Train CAGR | Train max drawdown |
|---|---|---|---|
| 1% | 4 | 3.8% | 12.2% |
| 0.75% | 4 | 3.0% | 9.3% |
| 0.5% | 4 | 2.0% | 6.3% |
| 1% | 6 | 3.2% | 17.6% |
| 0.75% | 6 | 2.7% | 13.0% |
| 0.5% | 6 | 1.9% | 8.8% |
| 1% | 8 | 3.0% | 22.9% |
| 0.75% | 8 | 2.9% | 17.6% |
| 0.5% | 8 | 2.3% | 11.8% |

Chosen: **1% risk, max 4 positions**, the highest train CAGR with drawdown under 15%.

## Limitations

- **Prices are spot candles**, used as a stand-in for the futures price. The two track closely, but futures wicks can differ and hit a stop that spot did not.
- **Short squeezes:** price can jump far past a stop. The simulation fills gaps at the next open; inside a candle it assumes the stop price plus normal slippage, which can be optimistic in a squeeze.
- **Exchange risk:** futures add liquidation and counterparty risk that spot does not have. At 1× liquidation needs price to roughly double before the stop acts.
- **The test period has been seen before.** Earlier versions of the trend strategy were tested on 2025–26, so it was already known to be a falling market when this strategy was designed. Settings were still chosen on train data only.
- **Past performance does not guarantee future results.**
