# Strategy — BTC Ledger trend follower

## Goal

The score is `final BTC × (1 − worst drawdown)`, so this bot is built to keep BTC first and
earn second: stay in BTC by default, hold an alt only while it is in a confirmed uptrend
against BTC, trade rarely (0.3% fee per fill), and cut exposure fast when the trend breaks.

## Rules (per asset: ETH, SOL, RAY; 15-minute candles quoted in BTC)

- **Trend filter:** the close must be above the 64-candle EMA (16 h).
- **Momentum gate:** the 32-candle (8 h) return must be above **+1.5%** to enter. This single
  threshold is what separates the bot from the kit's candle-momentum baseline: on 15-minute
  DEX pool prices, reacting to every up/down candle whipsaws (the baseline made 440 trades
  and scored 0.621 on the practice window); demanding a sustained +1.5% move first cuts
  entries to the moves that persist.
- **Entry size:** one chunk per asset — 30% of total holdings (20% for RAY, the most
  volatile of the three). No pyramiding.
- **Exit:** sell the whole position (`pct: 100`) as soon as the close falls back under the
  EMA **or** 32-candle momentum turns negative. Entry and exit thresholds differ
  (hysteresis), so a position is not flipped by one noisy candle.
- **Circuit breaker:** if mark-to-market equity falls more than 3% from its running peak,
  exit everything and pause new entries for 32 steps.
- **Minimum-trades fallback:** if no order has filled by step 240 of 288, buy 20% of the
  first asset offered and sell it 8 candles later — one filled trade keeps the entry
  prize-eligible even in a dead-flat window, at a cost of roughly two fees on 20% (~0.1%).
- **Warmup:** no entries before 64 candles of history per asset.
- **Accounting:** the bot mirrors the replay exactly — orders fill at the next candle's
  open of the same asset, a missing next candle means the order was rejected, all money
  math is integer pBTC with the 0.3% fee floored the same way. Buys are only placed when
  the tracked free BTC covers the spend, so orders are not rejected for funds.

Everything is deterministic: no clocks, no randomness, no network, no imports.

## Practice-window backtest (1–4 Dec 2026, 288 steps, kit dataset)

Locally replayed with an exact port of the house engine (verified byte-identical answers
against the kit's momentum baseline bot):

| Strategy | Score (BTC) | Final BTC | Worst DD | Trades |
|---|---|---|---|---|
| **This bot** | **1.0325** | 1.0496 | 1.62% | 9 |
| Buy & hold ETH 100% | 1.0689 | 1.0886 | 1.81% | 1 |
| Buy & hold mix 33/33/33 | 1.0544 | 1.0809 | 2.45% | 3 |
| Kit momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |
| Hold (no trades) | 1.0000 | 1.0000 | 0% | 0 — ineligible |

Robustness checks (same parameters, no retuning):

- First half of practice window: score 0.9914, max DD 0.53%.
- Second half: score 1.0350, max DD 1.62%.
- Inverted-price window (synthetic downtrend, returns flipped): score 0.9724, max DD 1.39%
  — the bot mostly sits in BTC instead of riding alts down, which is where buy-and-hold
  would score ≈0.90 and the momentum baseline far worse.
- Flat synthetic market: score 0.9976 (fallback round trip only).
- Crashing synthetic market (−0.5%/candle): score 0.9963.

The practice window trended up (alts +7–10% vs BTC, mostly in the last third), so
buy-and-hold is hard to beat there; this bot trades a slice of that upside for a shallow
drawdown and for staying near 1.0 in down or flat windows, which is what the
`final × (1 − drawdown)` score rewards across regimes.

## Parameters

| Parameter | Value |
|---|---|
| EMA length | 64 candles |
| Momentum lookback | 32 candles |
| Entry momentum threshold | > +1.5% |
| Exit momentum threshold | < 0% |
| Chunk size | 30% of equity (RAY 20%) |
| Circuit breaker | 3% equity drawdown, 32-step pause |
| Warmup | 64 candles |
| Fallback trade | step 240, 20%, held 8 candles |
