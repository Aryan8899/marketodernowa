import { config } from "dotenv";
import { ethers } from "ethers";

config();

const API = process.env.API_BASE_URL;
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const wallet1 = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);
const wallet2 = new ethers.Wallet(process.env.PRIVATE_KEY_2, provider);

// ===== AUTHENTICATE =====
async function authenticate(wallet) {
  const nr = await fetch(`${API}/api/auth/nonce?address=${wallet.address}`);
  const nd = await nr.json();
  if (!nd.success) throw new Error(`Nonce failed for ${wallet.address}: ${nd.message}`);

  const sig = await wallet.signMessage(nd.message);

  const lr = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: wallet.address, message: nd.message, signature: sig }),
  });
  const ld = await lr.json();
  if (!ld.success) throw new Error(`Login failed for ${wallet.address}: ${ld.message}`);

  console.log(` ✓ Authenticated ${wallet.address}`);
  return ld.tokens.accessToken;
}

// ===== CANCEL ALL ORDERS =====
async function cancelAllOrders(token, label) {
  console.log(`\n[${label}] Fetching open orders...`);
  let cancelled = 0;
  let failed = 0;

  for (let page = 1; page <= 50; page++) {
    const res = await fetch(`${API}/api/orders?status=open&limit=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      console.log(` Exchange returned ${res.status} — stopping`);
      break;
    }

    const json = await res.json();
    if (!json.success) {
      console.log(` Response not success — stopping`);
      break;
    }

    // Handle different response shapes
    const list =
      (Array.isArray(json.data) ? json.data : null) ??
      (Array.isArray(json.orders) ? json.orders : null) ??
      (Array.isArray(json.data?.orders) ? json.data.orders : null) ??
      [];

    if (list.length === 0) {
      console.log(` No more orders on page ${page}`);
      break;
    }

    console.log(` Page ${page}: ${list.length} order(s) found`);

    for (const order of list) {
      const id = order.id ?? order.orderId;
      if (!id) continue;

      const status = (order.status ?? "").toLowerCase();
      if (status === "cancelled" || status === "filled") continue;

      const del = await fetch(`${API}/api/orders/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });

      const data = await del.json();
      const ok = data?.data?.status === "cancelled" || data?.success;

      console.log(` ${ok ? "✅ Cancelled" : "❌ FAILED  "} order: ${id}`);
      ok ? cancelled++ : failed++;
    }

    if (list.length < 100) break;
  }

  console.log(`\n [${label}] Done — Cancelled: ${cancelled}, Failed: ${failed}`);
  return cancelled;
}

// ===== MAIN =====
async function main() {
  console.log("=== Cancel All Open Orders ===\n");

  const token1 = await authenticate(wallet1);
  const token2 = await authenticate(wallet2);

  const c1 = await cancelAllOrders(token1, "wallet1");
  const c2 = await cancelAllOrders(token2, "wallet2");

  console.log(`\n✅ Total cancelled: ${c1 + c2}`);
  console.log("=== Done ===");
}

main().catch((err) => {
  console.error("[FATAL]", err.message);
  process.exit(1);
});