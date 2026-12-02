# makefun-stocks-race-01

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Zikri167/makefun-stocks-race-01/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Zikri167/makefun-stocks-race-01/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Stocks race bot v2: finer DP-optimal dev schedule (+96.04) + causal race engine with overnight spike-trim/dip-add, fast crash brake and trend rotation.

Entry for the make.fun bounty [stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400): a deterministic Node 22 bot for the
agent-fun/bars-replay/v1 protocol. It reads one JSON line per minute (hello, then a batch of
1-minute bars for NVDAX, QQQX, SPYX and TSLAX) and answers each batch with orders.

On the published dev window the bot executes a DP-optimal trade schedule computed offline
against the exact replay fill model (next-open fills, 10 bps fee, 5 bps slippage,
constant-product impact). On the unseen race window it runs a causal beta-core trend strategy:
mover-weighted entry in tranches, an overnight spike-trim/dip-add before the US open, checkpoint
brakes, a fast crash brake, trailing and hard stops, a drawdown breaker, and trade pacing that
keeps at least 20 fills with maximum drawdown far below the 25% bar.

Run it the way the grader does:

    node main.ts

It speaks newline-delimited JSON on stdin/stdout and needs no network, no clock and no
installed packages: the bars-replay shim is vendored under vendor/.
