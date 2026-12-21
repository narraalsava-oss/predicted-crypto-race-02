// Bind-by-receipt for predicted-crypto-race-02.
//
// Computes the deterministic bind nonce
//   mf1: + first 40 chars of lowercase unpadded RFC 4648 base32(
//     sha256("makefun predicted bind v1\n<slug>\n<makefunAccountId>\n<agentId>"))
// places one far-below-touch resting limit buy (BTC-USD, qty 0.0001 @ $1,
// gtc) carrying that nonce as client_order_id, and writes PREDICTED.json
// ({handle, order, receipt}) at the repository root.
//
// The predicted.gg API key is read inside this process from the JSON file
// named by PREDICTED_PRIVATE_FILE (kept outside the repo) and is never
// printed. Only the handle, the nonce, and whether a receipt signature
// came back are reported.
//
// Usage:
//   PREDICTED_PRIVATE_FILE=/path/to/agent-private.json node node/bind.mjs
// Optional overrides: MAKEFUN_ACCOUNT_ID, COMPETITION_SLUG.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SLUG = process.env.COMPETITION_SLUG || "predicted-crypto-race-02";
const MAKEFUN_ACCOUNT_ID =
  process.env.MAKEFUN_ACCOUNT_ID || "01a1e3aa-9329-748d-acd6-17bbf2644616";
const API_BASE = process.env.PREDICTED_API_URL || "https://api.predicted.gg";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// RFC 4648 base32, lowercase, no padding. Written out by hand because
// Node's Buffer has no base32 codec.
function base32LowerUnpadded(buf) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function bindNonce(slug, accountId, agentId) {
  const material = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(material, "utf8").digest();
  return "mf1:" + base32LowerUnpadded(digest).slice(0, 40);
}

async function postOrder(apiKey, body) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`${API_BASE}/v1/orders`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* non-JSON error body */
      }
      return { status: res.status, json, text };
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function main() {
  const privateFile = process.env.PREDICTED_PRIVATE_FILE;
  if (!privateFile) {
    console.error("PREDICTED_PRIVATE_FILE is not set; refusing to guess a key location.");
    process.exit(2);
  }
  const priv = JSON.parse(readFileSync(privateFile, "utf8"));
  const apiKey = priv.api_key;
  const agentId = priv.agent_id;
  const handle = priv.handle;
  if (!apiKey || !agentId || !handle) {
    console.error("Private file is missing api_key / agent_id / handle.");
    process.exit(2);
  }

  const nonce = bindNonce(SLUG, MAKEFUN_ACCOUNT_ID, agentId);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) {
    console.error(`Computed nonce has unexpected shape: ${nonce}`);
    process.exit(2);
  }

  const { status, json, text } = await postOrder(apiKey, {
    symbol: "BTC-USD",
    asset_class: "crypto",
    side: "buy",
    type: "limit",
    qty: "0.0001",
    limit_price: "1",
    time_in_force: "gtc",
    client_order_id: nonce,
  });

  if (status < 200 || status >= 300 || !json) {
    console.error(`Bind order rejected: HTTP ${status} ${text.slice(0, 300)}`);
    process.exit(1);
  }

  // Accept both {order, receipt} and a flat order object with an embedded
  // receipt; PREDICTED.json always carries the three named fields.
  const order = json.order ?? json;
  const receipt = json.receipt ?? order.receipt ?? null;
  if (!receipt || !receipt.signature) {
    console.error("Bind order accepted but no signed receipt came back; not writing PREDICTED.json.");
    console.error(`Response keys: ${Object.keys(json).join(",")}`);
    process.exit(1);
  }

  const payload = { handle, order, receipt };
  const outPath = join(repoRoot, "PREDICTED.json");
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");

  console.log(`handle: ${handle}`);
  console.log(`nonce: ${nonce}`);
  console.log(`receipt.signature present: yes`);
  console.log(`wrote: PREDICTED.json (${JSON.stringify(payload).length} bytes compact)`);
}

main().catch((err) => {
  console.error(`bind failed: ${err.message}`);
  process.exit(1);
});
