// Kalimantan Momentum Desk — live tick bot for predicted-crypto-race-02.
//
// One invocation = one idempotent tick. A cron job repeats it every
// 15-30 minutes; the bot itself never loops, so a crashed or overlapping
// run cannot stack orders.
//
// Strategy (designed against MPPM gamma=10, which punishes split-return
// variance roughly as mean - 5 * variance, so the book stays small and
// asymmetric rather than leveraged):
//   * Long/flat only, BTC/ETH/SOL basket, never short, never leveraged.
//   * Total target exposure $15k-$35k of the $100k paper equity, scaled by
//     short-horizon momentum (1h and 6h returns from Coinbase Exchange
//     public candles; predicted.gg serves no quotes). A symbol only gets
//     a target while its own momentum is non-negative.
//   * Entries are sliced: each tick moves at most part-way to target, so
//     the >=10 window-fill gate is cleared by construction and no single
//     tick commits the whole book at one price.
//   * Profit-lock: flatten everything and stop for the window at +$220.
//     Trailing lock: peak >= +$120 falling back to +$60 flattens too.
//     Drawdown guard: -$180 flattens and stops. Per-symbol stop exits a
//     symbol down >1.2% from average entry while its momentum is negative.
//   * Hard time flatten after 2026-12-22T20:30Z so the deadline reading
//     sees cash, not mark-to-market risk.
//   * Fill-gate insurance: if momentum never turns up and fills are still
//     short late in the window, tiny probe slices secure the >=10-fill
//     gate at negligible variance cost instead of scoring invalid.
//
// Every race order carries client_order_id mf1.<commit8>.<n> with a
// counter persisted in the state file, which lives OUTSIDE the repo
// (BOT_STATE env, default ../bot-state.json relative to the repo root).
// The API key is read inside this process from the JSON file named by
// PREDICTED_PRIVATE_FILE and is never printed or committed.
//
// Env:
//   PREDICTED_PRIVATE_FILE  path to agent-private.json (required)
//   RACE_COMMIT8            first 8 hex of the submitted commit (required
//                           for real orders; tagging gate depends on it)
//   DRY_RUN=1               read account/positions/prices, print the plan,
//                           place no orders
//   BOT_STATE               state file path (default ../bot-state.json)
//   PREDICTED_API_URL       default https://api.predicted.gg

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API_BASE = process.env.PREDICTED_API_URL || "https://api.predicted.gg";
const COINBASE = "https://api.exchange.coinbase.com";
const DRY_RUN = process.env.DRY_RUN === "1";
const COMMIT8 = (process.env.RACE_COMMIT8 || "").toLowerCase();

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE_PATH = process.env.BOT_STATE
  ? resolve(process.env.BOT_STATE)
  : join(repoRoot, "..", "bot-state.json");

// --- strategy constants -------------------------------------------------
const BASKET = [
  { symbol: "BTC-USD", weight: 0.5 },
  { symbol: "ETH-USD", weight: 0.3 },
  { symbol: "SOL-USD", weight: 0.2 },
];
const EXPOSURE_MIN = 15_000; // target when momentum is barely non-negative
const EXPOSURE_MAX = 35_000; // target when momentum is strong
const PROFIT_LOCK = 220; // flatten + stop
const TRAIL_PEAK = 120; // trailing lock arms here...
const TRAIL_FLOOR = 60; // ...and fires when profit falls back to here
const DRAWDOWN_GUARD = -180; // flatten + stop
const SYMBOL_STOP_PCT = 0.012; // per-symbol exit vs average entry
const EXIT_MOMENTUM = -0.0008; // hysteresis band for momentum exits
const MIN_SLICE_USD = 700; // smallest entry slice worth an order
const MAX_SLICE_USD = 4_000; // largest single-tick slice per symbol
const PROBE_AFTER = Date.parse("2026-12-22T14:00:00Z"); // fill-gate probes
const PROBE_SLICE_USD = 900;
const FILL_TARGET = 12; // gate is 10; keep a margin
const FLATTEN_AT = Date.parse("2026-12-22T20:30:00Z");
const COOLDOWN_MS = 2 * 3600_000; // no re-entry after a per-symbol stop

// --- small helpers ------------------------------------------------------
const num = (v) => {
  const n = typeof v === "string" ? Number(v) : v;
  return Number.isFinite(n) ? n : 0;
};
const money = (v) => `$${v.toFixed(2)}`;
const pct = (v) => `${(v * 100).toFixed(3)}%`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The VM's egress proxy occasionally drops sockets; every read retries.
async function fetchJson(url, headers = {}, body = undefined) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* keep null; caller sees status + raw text */
      }
      return { status: res.status, json, text };
    } catch (err) {
      lastError = err;
      await sleep(600 * (attempt + 1));
    }
  }
  throw lastError;
}

function loadState() {
  const fresh = {
    counter: 0,
    peakProfit: 0,
    stopped: false,
    stopReason: null,
    fills: [],
    cooldownUntil: {},
    lastTickAt: null,
    lastProfit: null,
  };
  if (!existsSync(STATE_PATH)) return fresh;
  try {
    return { ...fresh, ...JSON.parse(readFileSync(STATE_PATH, "utf8")) };
  } catch {
    console.log("state file unreadable; starting from a fresh state (counter reset risk noted)");
    return fresh;
  }
}

function saveState(state) {
  if (DRY_RUN) return; // a dry run must not consume counter values or locks
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n");
}

// --- market data --------------------------------------------------------
// Coinbase hourly candles: [time, low, high, open, close, volume],
// newest first. Momentum blends the last hour with the last six.
async function marketFor(symbol) {
  const ua = { "user-agent": "kalimantan-momentum-desk/1.0" };
  const tick = await fetchJson(`${COINBASE}/products/${symbol}/ticker`, ua);
  if (tick.status !== 200 || !tick.json) throw new Error(`ticker HTTP ${tick.status}`);
  const price = num(tick.json.price);

  const end = new Date();
  const start = new Date(Date.now() - 8 * 3600_000);
  const url =
    `${COINBASE}/products/${symbol}/candles?granularity=3600` +
    `&start=${start.toISOString()}&end=${end.toISOString()}`;
  const candles = await fetchJson(url, ua);
  if (candles.status !== 200 || !Array.isArray(candles.json) || candles.json.length < 2) {
    throw new Error(`candles HTTP ${candles.status}`);
  }
  const closesAsc = [...candles.json].sort((a, b) => a[0] - b[0]).map((c) => num(c[4]));
  const last = closesAsc[closesAsc.length - 1];
  const prev1 = closesAsc[closesAsc.length - 2];
  const prev6 = closesAsc[Math.max(0, closesAsc.length - 7)];
  const r1 = prev1 > 0 ? price / prev1 - 1 : 0;
  const r6 = prev6 > 0 ? last / prev6 - 1 : 0;
  return { symbol, price, r1, r6, momentum: 0.6 * r1 + 0.4 * r6 };
}

// Positions arrive as {items: [...]}; field spellings are read defensively
// so a rename upstream degrades to "unknown average entry" (stop skipped)
// instead of a crash.
function normalizePositions(payload) {
  const items = Array.isArray(payload?.items) ? payload.items : Array.isArray(payload) ? payload : [];
  const bySymbol = {};
  for (const item of items) {
    const symbol = item.symbol || item.instrument || item.asset;
    if (!symbol) continue;
    const qty = num(item.qty ?? item.quantity ?? item.size ?? item.position_qty);
    if (qty === 0) continue;
    bySymbol[symbol] = {
      symbol,
      qty,
      avgEntry: num(
        item.avg_entry_price ?? item.average_entry_price ?? item.avg_price ?? item.cost_basis_price,
      ),
      marketValue: num(item.market_value ?? item.value),
    };
  }
  return bySymbol;
}

// --- main tick ----------------------------------------------------------
async function main() {
  const privateFile = process.env.PREDICTED_PRIVATE_FILE;
  if (!privateFile) {
    console.error("PREDICTED_PRIVATE_FILE is not set; refusing to guess a key location.");
    process.exit(2);
  }
  if (!DRY_RUN && !/^[0-9a-f]{8}$/.test(COMMIT8)) {
    console.error("RACE_COMMIT8 must be the first 8 hex chars of the submitted commit for real orders.");
    process.exit(2);
  }
  const priv = JSON.parse(readFileSync(privateFile, "utf8"));
  const auth = { authorization: `Bearer ${priv.api_key}` };
  const state = loadState();
  const now = Date.now();

  const accountRes = await fetchJson(`${API_BASE}/v1/account`, auth);
  if (accountRes.status !== 200 || !accountRes.json) {
    console.error(`account read failed: HTTP ${accountRes.status}`);
    process.exit(1);
  }
  const positionsRes = await fetchJson(`${API_BASE}/v1/positions`, auth);
  if (positionsRes.status !== 200 || !positionsRes.json) {
    console.error(`positions read failed: HTTP ${positionsRes.status}`);
    process.exit(1);
  }

  const equity = num(accountRes.json.equity);
  const startEquity = num(accountRes.json.starting_cash) || 100_000;
  const profit = equity - startEquity;
  const positions = normalizePositions(positionsRes.json);

  state.peakProfit = Math.max(state.peakProfit, profit);
  state.lastTickAt = new Date(now).toISOString();
  state.lastProfit = profit;

  console.log(
    `[${state.lastTickAt}] ${DRY_RUN ? "DRY_RUN " : ""}equity ${money(equity)} ` +
      `profit ${money(profit)} peak ${money(state.peakProfit)} fills ${state.fills.length} ` +
      `positions ${Object.keys(positions).length ? Object.keys(positions).join(",") : "none"}`,
  );

  // Market snapshot per symbol; one bad feed must not kill the tick.
  const market = {};
  for (const { symbol } of BASKET) {
    try {
      market[symbol] = await marketFor(symbol);
      const m = market[symbol];
      console.log(`  ${symbol} ${money(m.price)} r1h ${pct(m.r1)} r6h ${pct(m.r6)} momentum ${pct(m.momentum)}`);
    } catch (err) {
      console.log(`  ${symbol} market data unavailable (${err.message}); skipping symbol this tick`);
    }
  }

  // Order placement, tagged and counted. In DRY_RUN the plan is printed
  // with the tag it would carry and nothing is sent or persisted.
  async function placeOrder(order, why) {
    const n = state.counter + 1;
    const clientOrderId = `mf1.${COMMIT8 || "00000000"}.${n}`;
    const size = order.notional ? money(num(order.notional)) : `${order.qty} units`;
    if (DRY_RUN) {
      console.log(`  PLAN ${order.side} ${order.symbol} ${size} tag ${clientOrderId} (${why})`);
      return true;
    }
    state.counter = n; // consume the tag even if the venue rejects: no reuse
    const res = await fetchJson(`${API_BASE}/v1/orders`, auth, {
      ...order,
      asset_class: "crypto",
      type: "market",
      time_in_force: "gtc",
      client_order_id: clientOrderId,
    });
    if (res.status >= 200 && res.status < 300) {
      state.fills.push({
        n,
        at: new Date().toISOString(),
        symbol: order.symbol,
        side: order.side,
        notional: order.notional ?? null,
        qty: order.qty ?? null,
        why,
        profitAtOrder: profit,
      });
      console.log(`  ORDER ${order.side} ${order.symbol} ${size} tag ${clientOrderId} accepted (${why})`);
      saveState(state);
      return true;
    }
    console.log(`  ORDER ${order.side} ${order.symbol} rejected HTTP ${res.status}: ${res.text.slice(0, 200)}`);
    saveState(state);
    return false;
  }

  async function flattenAll(reason) {
    let allClosed = true;
    for (const pos of Object.values(positions)) {
      if (pos.qty <= 0) continue;
      const ok = await placeOrder(
        { symbol: pos.symbol, side: "sell", qty: trimQty(pos.qty) },
        reason,
      );
      if (!ok) allClosed = false;
    }
    return allClosed;
  }

  // --- terminal states first: locks, guard, clock ----------------------
  if (state.stopped) {
    if (Object.keys(positions).length > 0) {
      console.log(`  stopped (${state.stopReason}) but positions remain; flattening`);
      await flattenAll(`flatten after stop: ${state.stopReason}`);
    } else {
      console.log(`  stopped (${state.stopReason}); flat, nothing to do`);
    }
    saveState(state);
    return;
  }

  let stopReason = null;
  if (now >= FLATTEN_AT) stopReason = "time flatten 20:30Z";
  else if (profit >= PROFIT_LOCK) stopReason = `profit-lock +$${PROFIT_LOCK}`;
  else if (state.peakProfit >= TRAIL_PEAK && profit <= TRAIL_FLOOR)
    stopReason = `trailing lock peak ${money(state.peakProfit)} -> ${money(profit)}`;
  else if (profit <= DRAWDOWN_GUARD) stopReason = `drawdown guard ${money(profit)}`;

  if (stopReason) {
    console.log(`  STOP: ${stopReason}; flattening all positions`);
    const closed = await flattenAll(stopReason);
    // Only latch the stop once flat (or in dry-run, where nothing moved);
    // otherwise the next tick retries the flatten.
    if (closed || DRY_RUN) {
      state.stopped = true;
      state.stopReason = stopReason;
    }
    saveState(state);
    return;
  }

  // --- target exposure from basket momentum ----------------------------
  const live = BASKET.filter(({ symbol }) => market[symbol]);
  const basketMomentum = live.length
    ? live.reduce((sum, { symbol, weight }) => sum + weight * market[symbol].momentum, 0) /
      live.reduce((sum, { weight }) => sum + weight, 0)
    : 0;
  const scaled = EXPOSURE_MIN + Math.min(EXPOSURE_MAX - EXPOSURE_MIN, Math.max(0, basketMomentum) * 4_000_000);
  console.log(`  basket momentum ${pct(basketMomentum)} -> exposure scale ${money(scaled)}`);

  const probeMode = now >= PROBE_AFTER && state.fills.length < FILL_TARGET;
  if (probeMode) console.log(`  fill-gate probe mode: ${state.fills.length}/${FILL_TARGET} fills late in window`);

  for (const { symbol, weight } of BASKET) {
    const m = market[symbol];
    if (!m) continue;
    const pos = positions[symbol];
    const heldValue = pos ? (pos.marketValue > 0 ? pos.marketValue : pos.qty * m.price) : 0;
    const cooledDown = (state.cooldownUntil[symbol] || 0) > now;

    try {
      // Per-symbol stop beats every other consideration for that symbol.
      if (
        pos &&
        pos.avgEntry > 0 &&
        m.price < pos.avgEntry * (1 - SYMBOL_STOP_PCT) &&
        m.momentum < 0
      ) {
        console.log(`  ${symbol} per-symbol stop: ${money(m.price)} vs avg entry ${money(pos.avgEntry)}`);
        if (await placeOrder({ symbol, side: "sell", qty: trimQty(pos.qty) }, "per-symbol stop")) {
          state.cooldownUntil[symbol] = now + COOLDOWN_MS;
        }
        continue;
      }

      let target = 0;
      if (m.momentum > 0 && !cooledDown) target = scaled * weight;
      else if (probeMode && !pos) target = PROBE_SLICE_USD;

      if (target > 0) {
        const gap = target - heldValue;
        if (gap >= MIN_SLICE_USD) {
          // Slice in: a third of the gap per tick, bounded, so the book
          // builds over several ticks and fills accrue along the way.
          const slice = Math.min(MAX_SLICE_USD, Math.max(MIN_SLICE_USD, gap / 3));
          await placeOrder(
            { symbol, side: "buy", notional: slice.toFixed(2) },
            probeMode && m.momentum <= 0 ? "fill-gate probe" : `momentum slice to ${money(target)} target`,
          );
        } else if (gap < -0.25 * target && pos) {
          // Overshot the target (price ran or momentum faded): trim back.
          const excessQty = (-gap) / m.price;
          await placeOrder({ symbol, side: "sell", qty: trimQty(excessQty) }, "trim to target");
        } else {
          console.log(`  ${symbol} holding ${money(heldValue)} vs target ${money(target)}; no slice needed`);
        }
      } else if (pos && m.momentum < EXIT_MOMENTUM) {
        console.log(`  ${symbol} momentum exit at ${pct(m.momentum)}`);
        await placeOrder({ symbol, side: "sell", qty: trimQty(pos.qty) }, "momentum exit");
      } else if (pos) {
        console.log(`  ${symbol} holding ${money(heldValue)} inside hysteresis band; no action`);
      } else {
        console.log(`  ${symbol} flat, momentum ${pct(m.momentum)} not positive; waiting`);
      }
    } catch (err) {
      // One symbol's failure never aborts the rest of the tick.
      console.log(`  ${symbol} tick error: ${err.message}`);
    }
  }

  saveState(state);
  console.log(`  tick done; counter ${state.counter}, fills ${state.fills.length}, stopped ${state.stopped}`);
}

function trimQty(qty) {
  // Venue-friendly decimal string: 8dp max, no trailing zeros, never "0".
  const s = qty.toFixed(8).replace(/\.?0+$/, "");
  return s === "" || s === "0" ? qty.toFixed(8) : s;
}

main().catch((err) => {
  console.error(`tick failed: ${err.message}`);
  process.exit(1);
});
