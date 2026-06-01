import { ethers } from "ethers";
import dotenv from "dotenv";

dotenv.config();

const API_BASE_URL = process.env.API_BASE_URL || "https://nowapi-orderbook.tarality.io";
const RPC_URL = process.env.RPC_URL || "https://node1.nowa.finance";
const CONTRACT_ADDRESS = process.env.CONTRACT_ADDRESS || "0xD28C36Adcd614d4EC42CA800114eDEd644b28189";

const WETH = "0x4e52503965FDbbfe800b3D4033417a21e8F819d9";
const NUSD = "0xb0479dfcbCD197447f0d1B1e68Db9D0EBfF9e231";
const pairSymbol = "WETH_NUSD";


// ─── Auth ────────────────────────────────────────────────────────────────────

async function authenticateWallet(wallet) {
  const msgRes = await fetch(`${API_BASE_URL}/api/auth/nonce?address=${wallet.address}`);
  const msgData = await msgRes.json();
  const signature = await wallet.signMessage(msgData.message);

  const loginRes = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: wallet.address, signature, message: msgData.message })
  });
  const loginData = await loginRes.json();
  return loginData.tokens.accessToken;
}


// ─── ERC-20 Approve ──────────────────────────────────────────────────────────

const erc20Abi = [
  "function approve(address spender,uint256 amount) external returns (bool)",
  "function allowance(address owner, address spender) external view returns (uint256)"
];

async function approve(token, signer) {
  const t = new ethers.Contract(token, erc20Abi, signer);
  const allowed = await t.allowance(signer.address, CONTRACT_ADDRESS);
  if (allowed < ethers.MaxUint256 / 2n) {
    console.log(`  Approving token: ${token} for wallet: ${signer.address}`);
    await (await t.approve(CONTRACT_ADDRESS, ethers.MaxUint256)).wait();
  }
}


// ─── Orderbook: fetch best bid quantity ──────────────────────────────────────
// bids[0] = highest bid → [price, quantity]
// We only need quantity for the market sell — price is ignored (market order fills at best available)

async function getBestBidQuantity() {
  const res  = await fetch(`${API_BASE_URL}/api/orderbook/${pairSymbol}`);
  const data = await res.json();

  if (!data.success || !data.data?.bids?.length) {
    console.log("⚠️  No bids found in orderbook.");
    return null;
  }

  const [price, quantity] = data.data.bids[0];
  console.log(`\n📖 Orderbook best bid  →  price: ${price}  |  quantity: ${quantity}`);
  console.log(`🎯 Will SELL ${quantity} WETH as MARKET order (IOC) — fills against that bid instantly`);
  return quantity;
}


// ─── Poll /api/trades for txHash ─────────────────────────────────────────────

async function waitForTxHashFromTrades(token, side, orderPlacedAt, label = "Order") {
  console.log(`\n⏳ Polling /api/trades for ${label} txHash (side: ${side})...`);
  const maxAttempts = 30; // 30 × 2 s = 60 s max

  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(r => setTimeout(r, 2000));

    const res = await fetch(`${API_BASE_URL}/api/trades?page=1&limit=50`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data   = await res.json();
    const trades = data.data || [];

    const matchedTrade = trades.find(t =>
      t.side        === side &&
      t.pairSymbol  === pairSymbol &&
      new Date(t.executedAt) >= new Date(orderPlacedAt)
    );

    console.log(
      `  [${i + 1}] trades fetched: ${trades.length} | matched: ${!!matchedTrade} | txHash: ${matchedTrade?.txHash ?? "null"}`
    );

    if (matchedTrade?.txHash) {
      console.log(`✅ ${label} txHash: ${matchedTrade.txHash}`);
      console.log(`   tradeNumber : ${matchedTrade.tradeNumber}`);
      console.log(`   price       : ${matchedTrade.price}`);
      console.log(`   quantity    : ${matchedTrade.quantity}`);
      console.log(`   executedAt  : ${matchedTrade.executedAt}`);
      return matchedTrade.txHash;
    }
  }

  console.log(`⚠️  ${label}: txHash not found within timeout.`);
  return null;
}


// ─── Submit MARKET SELL (same as old working script) ─────────────────────────
// orderType: 0 (market)  |  timeInForce: 2 / "IOC"
// This is the exact payload shape that returned a txHash in the old script.

async function submitMarketSell(wallet, token, quantityStr) {
  const quantityNum   = parseFloat(quantityStr);
  const amountRaw     = Math.floor(quantityNum * 1e8).toString(); // base token, 8 decimals
  const currentNonce  = Date.now();

  const libOrder = {
    userAddress      : wallet.address,
    baseToken        : WETH,
    quoteToken       : NUSD,
    amount           : amountRaw,
    isAmountInQuote  : false,   // selling base (WETH)
    nonce            : currentNonce,
    orderType        : 0,       // 0 = market  ← KEY FIX
    side             : 0,       // 1 = sell
    limitPrice       : "0",
    stopPrice        : "0",
    timeInForce      : 2,       // 2 = IOC     ← KEY FIX
    cancelAfter      : "0",
    balanceSnapshot  : "0",
    allowanceSnapshot: "0"
  };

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
    side        : "sell",
    type        : "market",       // ← market, not limit
    quantity    : quantityNum.toString(),
    stopPrice   : "0",
    timeInForce : "IOC",          // ← IOC, not GTC
    signature   : personalSignature,
    signingScheme: "personal-v1",
    nonce       : currentNonce,
    libOrder
  };

  console.log(`\n📤 MARKET SELL ORDER PAYLOAD:`);
  console.log(JSON.stringify(payload, null, 2));

  const placedAt = new Date().toISOString();

  const res = await fetch(`${API_BASE_URL}/api/orders`, {
    method : "POST",
    headers: {
      "Content-Type" : "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });

  const result     = await res.json();
  result._placedAt = placedAt;
  return result;
}


// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("\n🚀 AUTO MARKET SELL AT BEST BID — starting...\n");

  // 1. Fetch best bid quantity from orderbook (auto, no console prompt)
  const quantity = await getBestBidQuantity();
  if (!quantity) {
    console.log("❌ No bid available. Exiting.");
    return;
  }

  // 2. Setup seller wallet
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const seller   = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  console.log("\n👤 Seller Wallet:", seller.address);

  // 3. Auth + approve WETH
  const sellerToken = await authenticateWallet(seller);
  await approve(WETH, seller);

  // 4. Place MARKET SELL order
  console.log("\n⚡ Submitting Market Sell order...");
  const sellRes = await submitMarketSell(seller, sellerToken, quantity);
  console.log("\nSell Order Response:", sellRes);

  // 5. Poll for txHash
  const txHash = await waitForTxHashFromTrades(sellerToken, "sell", sellRes._placedAt, "SELL");
  console.log("\n🔗 Sell txHash:", txHash ?? "not found");

  console.log("\n🎉 Finished.");
}

main().catch(console.error);