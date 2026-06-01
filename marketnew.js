import { ethers } from "ethers";
import dotenv from "dotenv";

dotenv.config();

const API_BASE_URL   = process.env.API_BASE_URL    || "https://nowapi-orderbook.tarality.io";
const RPC_URL        = process.env.RPC_URL         || "https://node1.nowa.finance";
const CONTRACT_ADDRESS = process.env.CONTRACT_ADDRESS || "0xD28C36Adcd614d4EC42CA800114eDEd644b28189";

const WETH       = "0x4e52503965FDbbfe800b3D4033417a21e8F819d9";
const NUSD       = "0xb0479dfcbCD197447f0d1B1e68Db9D0EBfF9e231";
const pairSymbol = "WETH_NUSD";

// ─── ERC-20 ABI ──────────────────────────────────────────────────────────────

const erc20Abi = [
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)"
];


// ─── Auth ─────────────────────────────────────────────────────────────────────

async function authenticateWallet(wallet) {
  const msgRes  = await fetch(`${API_BASE_URL}/api/auth/nonce?address=${wallet.address}`);
  const msgData = await msgRes.json();
  const signature = await wallet.signMessage(msgData.message);

  const loginRes  = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method : "POST",
    headers: { "Content-Type": "application/json" },
    body   : JSON.stringify({ address: wallet.address, signature, message: msgData.message })
  });
  const loginData = await loginRes.json();
  if (!loginData.success) throw new Error("Login failed: " + JSON.stringify(loginData));
  return loginData.tokens.accessToken;
}


// ─── Approve ──────────────────────────────────────────────────────────────────

async function approve(tokenAddress, signer) {
  const token   = new ethers.Contract(tokenAddress, erc20Abi, signer);
  const allowed = await token.allowance(signer.address, CONTRACT_ADDRESS);
  if (allowed < ethers.MaxUint256 / 2n) {
    console.log(`  Approving ${tokenAddress} for ${signer.address}...`);
    await (await token.approve(CONTRACT_ADDRESS, ethers.MaxUint256)).wait();
    console.log("  ✅ Approved.");
  } else {
    console.log("  ✅ Already approved.");
  }
}


// ─── Step 1: Get wallet WETH balance → compute 25% trade amount ──────────────
//
// Backend logic:
//   vaultBalance  = full token0 balance
//   withdrawAmount = vaultBalance / 2          (50% withdrawn from vault)
//   tradeAmount    = withdrawAmount             (same 50% used to trade)
//   → net effect   = 50% of 50% = 25% of total
//
// Here (no vault): wallet holds WETH directly, so:
//   walletBalance  = full WETH balance
//   halfBalance    = walletBalance / 2          (simulate "withdrew 50%")
//   tradeAmount    = halfBalance / 2            (trade 50% of that)
//   → net effect   = 25% of walletBalance
//
// We also cap tradeAmount against the best-bid quantity so we never
// try to sell more than what the market can absorb right now.

async function computeTradeQuantity(wallet, provider) {
  const wethContract = new ethers.Contract(WETH, erc20Abi, provider);
  const decimals     = await wethContract.decimals();        // 18 for WETH
  const rawBalance   = await wethContract.balanceOf(wallet.address);

  console.log(`\n💰 Wallet WETH balance : ${ethers.formatUnits(rawBalance, decimals)} WETH`);

  if (rawBalance === 0n) throw new Error("Wallet has zero WETH — nothing to sell");

  // Simulate vault logic: 50% withdraw → trade 50% of that = 25% total
  const halfBalance  = rawBalance / 2n;          // simulated "withdrawn" amount
  const tradeRaw     = halfBalance / 2n;          // 50% of withdrawn = 25% of total
  const tradeFormatted = Number(ethers.formatUnits(tradeRaw, decimals));

  console.log(`   50% (simulate withdraw) : ${ethers.formatUnits(halfBalance, decimals)} WETH`);
  console.log(`   25% (trade amount)      : ${tradeFormatted} WETH`);

  // Fetch best bid from orderbook to cap quantity
  const obRes  = await fetch(`${API_BASE_URL}/api/orderbook/${pairSymbol}`);
  const obData = await obRes.json();

  if (!obData.success || !obData.data?.bids?.length) {
    throw new Error("No bids in orderbook — cannot sell");
  }

  const [bestBidPrice, bestBidQty] = obData.data.bids[0];
  const availableQty = Number(bestBidQty);

  console.log(`\n📖 Best bid → price: ${bestBidPrice}  |  qty: ${bestBidQty}`);

  // Final qty = min(25% of wallet, available bid qty) — same as backend
  const finalQty = Math.min(tradeFormatted, availableQty);
  console.log(`🎯 Final sell qty (min of 25% vs bid qty): ${finalQty} WETH`);

  if (finalQty <= 0) throw new Error("Final trade quantity is 0 — no liquidity");

  return finalQty;
}


// ─── Step 2: Submit market sell ───────────────────────────────────────────────

async function submitMarketSell(wallet, authToken, quantityNum) {
  // amount in pips (8 decimals) — same as backend amountPips
  const amountRaw    = Math.floor(quantityNum * 1e8).toString();
  const currentNonce = Date.now();
  const quantityStr  = quantityNum.toString();

  const libOrder = {
    userAddress      : wallet.address,
    baseToken        : WETH,
    quoteToken       : NUSD,
    amount           : amountRaw,
    isAmountInQuote  : false,   // selling base token (WETH)
    nonce            : currentNonce,
    orderType        : 0,       // 0 = market
    side             : 1,       // 1 = sell
    limitPrice       : "0",
    stopPrice        : "0",
    timeInForce      : 2,       // 2 = IOC
    cancelAfter      : "0",
    balanceSnapshot  : "0",
    allowanceSnapshot: "0"
  };

  // Get order hash from contract
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const contract  = new ethers.Contract(
    CONTRACT_ADDRESS,
    ["function getOrderHash(tuple(address userAddress,address baseToken,address quoteToken,uint64 amount,bool isAmountInQuote,uint128 nonce,uint8 orderType,uint8 side,uint64 limitPrice,uint64 stopPrice,uint8 timeInForce,uint64 cancelAfter,bytes walletSignature,uint64 balanceSnapshot,uint64 allowanceSnapshot) order) view returns (bytes32)"],
    provider
  );

  const orderForHash       = { ...libOrder, walletSignature: "0x" };
  const orderHash          = await contract.getOrderHash(orderForHash);
  const personalSignature  = await wallet.signMessage(ethers.getBytes(orderHash));
  libOrder.walletSignature = personalSignature;

  const payload = {
    pairSymbol,
    side         : "sell",
    type         : "market",     // market order — fills immediately against bids
    quantity     : quantityStr,
    stopPrice    : "0",
    timeInForce  : "IOC",        // Immediate Or Cancel — same as backend working script
    signature    : personalSignature,
    signingScheme: "personal-v1",
    nonce        : currentNonce,
    libOrder
  };

  console.log(`\n📤 MARKET SELL PAYLOAD:`);
  console.log(JSON.stringify(payload, null, 2));

  const placedAt = new Date().toISOString();

  const res = await fetch(`${API_BASE_URL}/api/orders`, {
    method : "POST",
    headers: {
      "Content-Type" : "application/json",
      "Authorization": `Bearer ${authToken}`
    },
    body: JSON.stringify(payload)
  });

  const result     = await res.json();
  result._placedAt = placedAt;
  return result;
}


// ─── Step 3: Poll /api/trades for txHash by orderId ──────────────────────────
// Matches backend's fetchTxHashFromOrderbook — uses orderId for precise matching

async function waitForTxHash(authToken, orderId, orderPlacedAt, retries = 20, delayMs = 3000) {
  console.log(`\n⏳ Polling /api/trades for txHash (orderId: ${orderId})...`);

  for (let i = 0; i < retries; i++) {
    await new Promise(r => setTimeout(r, delayMs));

    try {
      const res  = await fetch(`${API_BASE_URL}/api/trades?page=1&limit=50`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data   = await res.json();
      const trades = data.data || [];

      // Primary match: by orderId (exact, like backend)
      let matched = trades.find(t => t.orderId === orderId && t.txHash);

      // Fallback: by side + pairSymbol + executedAt >= placedAt (like original script)
      if (!matched) {
        matched = trades.find(t =>
          t.side       === "sell" &&
          t.pairSymbol === pairSymbol &&
          new Date(t.executedAt) >= new Date(orderPlacedAt) &&
          t.txHash
        );
      }

      console.log(`  [${i + 1}] trades: ${trades.length} | matched: ${!!matched} | txHash: ${matched?.txHash ?? "null"}`);

      if (matched?.txHash) {
        console.log(`\n✅ txHash     : ${matched.txHash}`);
        console.log(`   orderId    : ${matched.orderId}`);
        console.log(`   tradeNumber: ${matched.tradeNumber}`);
        console.log(`   price      : ${matched.price}`);
        console.log(`   quantity   : ${matched.quantity}`);
        console.log(`   executedAt : ${matched.executedAt}`);
        return matched;
      }
    } catch (err) {
      console.log(`  [${i + 1}] fetch error: ${err.message}`);
    }
  }

  console.log(`⚠️  txHash not found within timeout.`);
  return null;
}


// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("\n🚀 25% WALLET BALANCE MARKET SELL — starting...\n");

  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const seller   = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  console.log("👤 Seller Wallet:", seller.address);

  // Step 1 — Compute 25% trade quantity (capped by best bid qty)
  const finalQty = await computeTradeQuantity(seller, provider);

  // Step 2 — Auth
  const authToken = await authenticateWallet(seller);

  // Step 3 — Approve WETH spend
  await approve(WETH, seller);

  // Step 4 — Submit market sell
  console.log("\n⚡ Submitting Market Sell order...");
  const sellRes = await submitMarketSell(seller, authToken, finalQty);
  console.log("\n📨 Order Response:", sellRes);

  if (!sellRes.success) {
    console.log("❌ Order submission failed. Exiting.");
    return;
  }

  const orderId = sellRes?.data?.id ?? null;
  console.log(`\n🆔 Order ID: ${orderId}`);

  // Step 5 — Wait for txHash
  const trade = await waitForTxHash(authToken, orderId, sellRes._placedAt);

  if (!trade) {
    console.log("\n❌ txHash not received — order may be open/unfilled.");
    return;
  }

  // Step 6 — Summary
  console.log("\n═══════════════════════════════════════");
  console.log("✅  TRADE COMPLETE");
  console.log(`   txHash   : ${trade.txHash}`);
  console.log(`   quantity : ${trade.quantity} WETH sold`);
  console.log(`   price    : ${trade.price} NUSD`);
  console.log(`   orderId  : ${orderId}`);
  console.log("═══════════════════════════════════════");

  console.log("\n🎉 Done.");
}

main().catch(console.error);