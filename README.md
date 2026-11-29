# DipForge — cbBTC Scalp Race Bot

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/garapan-airdrop/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/garapan-airdrop/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A long-only bot for cbBTC (CBBTC/USDC) on 1-minute bars, built for make.fun's "BTC scalp race on 1-minute bars". One $850 core swing position rides the bigger moves — a washout recovery (240-bar high more than 120 bps above the close, with a bounce of 10+ bps over 30 bars) or a 15-minute dip of 45+ bps — with a +80 bps take-profit, −60 bps stop-loss, −120 bps trailing stop off the peak, and a 240-bar timeout. Beside the core, $120 slices scalp the chop: they exit on a rise of 20+ bps followed by a 10+ bps retrace off the peak, a −15 bps stop, or a 20-bar timeout. A pacer keeps the trade count climbing toward the race's 20-trade bar — at most one slice buy every 9 bars, aiming for 22 fills in any rolling 240 bars. Position value is capped at $990 of the $1,000 start.

Every decision is an exact BigInt cross-multiplied comparison — no floats, no clock, no randomness, no network — so two runs on the same bars give the same orders.

## Run it

```sh
git clone https://github.com/garapan-airdrop/btc-race-4h-20261129-1500
cd btc-race-4h-20261129-1500
# Grade it on the dev window with the make.fun competition kit:
node ../btc-race-4h-20261129-1500-kit/cli/makefun.mjs grade-local --kit ../btc-race-4h-20261129-1500-kit --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=jjqnkn84&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
