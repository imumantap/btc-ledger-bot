# btc-ledger-bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/imumantap/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/imumantap/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A deterministic trend-following trading bot for make.fun's "BTC Ledger" bounty: it reads
15-minute ETH/SOL/RAY candles quoted in BTC on stdin, answers one JSON decision per candle,
holds an alt only while it is in a confirmed uptrend against BTC (close above the 64-candle
EMA and 32-candle momentum above +1.5%), exits on trend break, and protects the score's
drawdown term with an equity circuit breaker. Scored on final BTC × (1 − worst drawdown).
See [STRATEGY.md](STRATEGY.md) for the full rules and practice-window backtest.

## Run it

```sh
node main.ts
```

Reads candle lines on stdin, writes decision lines on stdout. Node 22+, no dependencies.
---
Entered on [make.fun](https://make.fun/?ref=8ed6mjnx&utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards
