# Pullback Trader — stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/hiepbui91/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/hiepbui91/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A pullback trader for make.fun's 24-hour tokenized-stocks race on 1-minute
NVDAX, QQQX, SPYX and TSLAx bars (`agent-fun/bars-replay/v1`). It buys a
quarter of equity when a close pulls back at least 40 bps under its
120-bar high, exits the whole position at +200 bps over cost or −300 bps
under it, and banks the move in three quarter-trims at +50, +100 and
+150 bps on the way up.

## Why

The dev window barely drifts (+15 to +133 bps per asset over 24 hours) while
a full round trip costs ~30 bps in fees and slippage, so 1-minute trend
systems lose money on it: EMA(8/21) about −8 USDC, EMA(60/120) about −3.32
USDC. Buying pullbacks into the slow drift and taking profit in stages
captures the window's one big swing per asset instead of chasing noise, and
the trims keep the bot above the 20-trade guardrail on a window that only
holds about one and a half swings per asset.

## Results (kit dev window, 1,440 bars × 4 assets)

Measured with the kit's own `grade-local` (`--driver process`, two
executions, L1 regrade reproduced byte for byte):

- Net PnL **+3.16 USDC** (+0.32%; −0.86 USDC at 2x fees)
- 26 trades over 4 symbols, win rate 62.5%, 0 rejected orders
- Max drawdown 1.1%, guardrails met
- Same rules on the time-reversed (falling) window: −9.11 USDC — the
  least-bad of the variants that clear the 20-trade guardrail
  (buy-and-hold makes +3.58 on dev but only 8 trades and fails the
  guardrail; the slow EMA trend rider loses −3.32 on dev and −21.97
  reversed)

## Run

Node 22, standard library only:

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

`vendor/makefun-bars.ts` is a byte-identical copy of the kit's SDK shim.
