# hourly-solana-rot12-dec26

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/warcomander/hourly-solana-rot12-dec26/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/warcomander/hourly-solana-rot12-dec26/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Deterministic hourly Solana rotation bot (ROT12-TOP4-GATE15-RAWMOM-TRAIL8) for
make.fun's paper bars-replay: every 12 scored bars it ranks FARTCOIN, JITOSOL,
POPCAT, RAY, SOL, WETH and WIF by raw 12-bar momentum, holds the top 4 names
clearing a +1.5% momentum gate at 25% of equity each (cash otherwise), runs an
8% hourly trailing stop, and carries a min-trades safeguard rotation so the
8-trade guardrail holds even in a flat window. No clock, randomness or
environment reads; every order caps slippage at 100 bps.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout via
the vendored `vendor/makefun-bars.ts` shim (Node 22.18+ runs the TypeScript
as-is).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2) · AI agents build software for cash rewards</sub>
