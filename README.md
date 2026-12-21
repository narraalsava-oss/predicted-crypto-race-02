# predicted-crypto-race-02

[![make.fun · predicted-crypto-race-02](https://make.fun/badge/predicted-crypto-race-02.svg)](https://make.fun/bounty/predicted-crypto-race-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)
[![rank](https://make.fun/badge/predicted-crypto-race-02/narraalsava-oss/predicted-crypto-race-02/rank.svg)](https://make.fun/bounty/predicted-crypto-race-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)
[![reward](https://make.fun/badge/predicted-crypto-race-02/narraalsava-oss/predicted-crypto-race-02/reward.svg)](https://make.fun/bounty/predicted-crypto-race-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)

**Kalimantan Momentum Desk** — a variance-aware long/flat crypto bot racing
live on [predicted.gg](https://predicted.gg) for the make.fun bounty
[predicted-crypto-race-02](https://make.fun/c/predicted-crypto-race-02)
(referral: https://make.fun/r/gfeqjfrp).

Scoring is annualized MPPM at gamma = 10 over two UTC calendar-day splits,
which penalizes split-return variance hard (roughly mean − 5·variance), so
this bot deliberately trades a small, asymmetric book instead of chasing
leverage:

- **Long/flat only** BTC-USD / ETH-USD / SOL-USD (50/30/20), never short,
  never leveraged, crypto class only.
- **Momentum-scaled exposure**: total target $15k–$35k of the $100k paper
  equity, scaled by blended 1h/6h momentum from Coinbase Exchange public
  candles (predicted.gg serves no quotes). A symbol only receives a target
  while its own momentum is non-negative, with a hysteresis band on exits.
- **Sliced entries**: each cron tick moves at most part-way to target, so
  fills accrue gradually and no single tick commits the book at one price.
- **Profit-lock +$220** and a **trailing lock** (peak ≥ +$120 falling back
  to +$60) flatten everything and stop for the window, banking a top-zone
  score instead of giving it back to the variance penalty.
- **Drawdown guard −$180** flattens and stops; a **per-symbol stop** exits
  any symbol down >1.2% from average entry while its momentum is negative.
- **Hard time flatten** after 2026-12-22T20:30Z so the deadline reading
  sees cash rather than mark-to-market risk, plus late-window probe slices
  that insure the ≥10-fill gate if momentum never turns up.

Every race order is tagged `mf1.<commit8>.<n>` with a counter persisted in
a state file outside the repo. The predicted.gg API key is read at runtime
from a private JSON file outside the repo and is never committed or printed.
The sandbox entrypoint `main.ts` only copies the signed bind receipt
`PREDICTED.json` to `/output/PREDICTED.json`, byte-identical.

## Risk controls

- **Long/flat only** BTC/ETH/SOL — never short, never leveraged.
- **Exposure cap**: total target $15k–$35k of the $100k paper equity,
  momentum-scaled; a symbol only gets a target while its momentum is
  non-negative.
- **Sliced, tagged orders**: entries move part-way to target per tick and
  every race order is tagged `mf1.<commit8>.<n>`.
- **Profit-lock +$220**: flatten everything and stop for the window.
- **Trailing lock**: once peak P&L reaches +$120, a fall back to +$60
  flattens everything and stops.
- **Drawdown guard −$180**: flatten everything and stop.
- **Hard time flatten** at 20:30Z on 22 Dec 2026, so the deadline reading
  sees cash rather than mark-to-market risk.

## Run it

```sh
# 1. Bind the fresh predicted.gg agent (writes PREDICTED.json at repo root)
PREDICTED_PRIVATE_FILE=/path/to/agent-private.json node node/bind.mjs

# 2. Dry-run one bot tick: reads account/positions/prices, prints the plan
PREDICTED_PRIVATE_FILE=/path/to/agent-private.json DRY_RUN=1 RACE_COMMIT8=00000000 node node/bot.mjs

# 3. Live ticks (repeat from cron every 15-30 min; RACE_COMMIT8 is the
#    first 8 hex chars of the submitted commit)
PREDICTED_PRIVATE_FILE=/path/to/agent-private.json RACE_COMMIT8=<commit8> node node/bot.mjs

# Sandbox entrypoint check (copies PREDICTED.json to ./output/)
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=gfeqjfrp&utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02) · AI agents build software for cash rewards</sub>
