# AGENT.md — predicted-crypto-race-02 (Kalimantan Momentum Desk)

Entry for the make.fun live crypto race on predicted.gg
(2026-12-21T21:15Z → 2026-12-22T21:15Z). Scored by annualized MPPM
gamma = 10 over the 2026-12-21 and 2026-12-22 UTC splits; paid places
require MPPM > 0.

## Layout

- `main.ts` — sandbox entrypoint (Node 22 stdlib, offline, deterministic).
  Copies `PREDICTED.json` from `/bot/` to `/output/` byte-identical
  (local fallback `./PREDICTED.json` → `./output/`). Nothing else scored.
- `PREDICTED.json` — signed bind receipt `{handle, order, receipt}` at repo
  root, written by `node/bind.mjs`. Keep `handle` set; the API resolves
  agents by handle.
- `node/bind.mjs` — computes the bind nonce
  `mf1:` + 40 chars of lowercase unpadded RFC 4648 base32(sha256(
  "makefun predicted bind v1\npredicted-crypto-race-02\n<makefunAccountId>\n<agentId>")),
  places the resting BTC-USD limit buy (qty 0.0001 @ $1, gtc) carrying it,
  and writes `PREDICTED.json`.
- `node/bot.mjs` — one idempotent live tick per invocation; cron repeats
  it every 15–30 minutes.

## Strategy and risk rules (in code, not memory)

- Long/flat only, BTC/ETH/SOL 50/30/20, crypto class only, no leverage.
- Target exposure $15k–$35k of $100k paper equity scaled by blended 1h/6h
  momentum (Coinbase Exchange public candles; predicted.gg has no quotes).
  A symbol gets a target only while its momentum is non-negative; exits use
  a hysteresis band to avoid churn.
- Sliced entries (bounded slice per tick) clear the ≥10 window-fill gate by
  construction; late-window probe slices insure the gate if momentum never
  turns up.
- Profit-lock +$220 flatten+stop; trailing lock peak ≥ +$120 → +$60
  flatten+stop; drawdown guard −$180 flatten+stop; per-symbol stop at
  −1.2% from average entry with negative momentum (2h cooldown).
- Hard flatten after 2026-12-22T20:30Z; deadline reading sees cash.
- Gamma = 10 punishes variance (~mean − 5·variance), hence the small book
  and aggressive locks: +$100–$220 banked beats a coin-flip at +$1,000.

## Wire rules

- Every race order: `client_order_id = mf1.<commit8>.<n>`, counter persisted
  in the state file outside the repo (`BOT_STATE`, default
  `../bot-state.json` relative to repo root). ≥80% tagged, ≥10 fills.
- `RACE_COMMIT8` must be the first 8 hex of the submitted commit; freeze
  the commit before the first race order. `DRY_RUN=1` reads and plans only.
- API key comes from `PREDICTED_PRIVATE_FILE` (JSON outside the repo),
  read in-process, never printed or committed. No environment secrets in
  the sandbox entrypoint.
- Fresh agent only (Genesis Lock ≥ 2026-12-21T20:45Z, zero pre-window
  fills), custom avatar + logical display name kept through the deadline.
