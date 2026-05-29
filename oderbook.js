import { config } from "dotenv";
import { ethers } from "ethers";

config();

const API_BASE   = "https://nowapi-orderbook.tarality.io/api";
const provider   = new ethers.JsonRpcProvider(process.env.RPC_URL);
const buyer      = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);

const erc20Abi = [
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address account) view returns (uint256)"
];

// ===== SIGN ORDER (same as sell script) =====
async function signOrder(order) {
  const encoded = ethers.solidityPacked(
    ["address","address","address","uint64","bool","uint128","uint8","uint8","uint64","uint64","uint8","uint64","uint64","uint64"],
    [
      order.userAddress, order.baseToken, order.quoteToken,
      order.amount, order.isAmountInQuote, order.nonce,
      order.orderType, order.side, order.limitPrice, order.stopPrice,
      order.timeInForce, order.cancelAfter, order.balanceSnapshot, order.allowanceSnapshot
    ]
  );
  const hash = ethers.keccak256(encoded);
  return await buyer.signMessage(ethers.getBytes(hash));
}

// ===== APPROVE TOKEN =====
async function approveToken(tokenAddress, spenderAddress) {
  const token = new ethers.Contract(tokenAddress, erc20Abi, buyer);
  const tx    = await token.approve(spenderAddress, ethers.MaxUint256);
  await tx.wait();
  console.log("✅ Approved:", tokenAddress);
}

// ===== AUTHENTICATE =====
async function authenticate() {
  const nonceRes  = await fetch(`${API_BASE}/auth/nonce?address=${buyer.address}`);
  const nonceData = await nonceRes.json();
  if (!nonceData.success) throw new Error("Nonce failed");

  const sig       = await buyer.signMessage(nonceData.message);
  const loginRes  = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: buyer.address, message: nonceData.message, signature: sig })
  });
  const loginData = await loginRes.json();
  if (!loginData.success) throw new Error("Login failed: " + loginData.error);
  console.log("✅ Auth OK:", buyer.address);
  return loginData.tokens.accessToken;
}

// ===== GET CURRENT BEST ASK FROM ORDERBOOK =====
async function getBestAskPrice(pairSymbol) {
  const res  = await fetch(`${API_BASE}/market/orderbook/${pairSymbol}`);
  const data = await res.json();
  const asks = data?.data?.asks;
  if (!asks || asks.length === 0) {
    console.warn("⚠️  No asks found, using fallback price 1994");
    return 1994;
  }
  const bestAsk = Number(asks[0][0]);
  console.log(`📊 Best ask price: ${bestAsk}`);
  return bestAsk;
}

// ===== PLACE ONE BUY ORDER =====
async function placeBuyOrder(authToken, baseToken, quoteToken, pairSymbol, priceNUSD, qtyWETH, nonce) {
  // Convert to pips (1e8 = 8 decimal places)
  const amountPips    = BigInt(Math.round(qtyWETH * 1e8));
  const limitPricePips = BigInt(Math.round(priceNUSD * 1e8));
  const ZERO          = BigInt(0);

  const order = {
    userAddress:       buyer.address,
    baseToken,
    quoteToken,
    amount:            amountPips,
    isAmountInQuote:   false,
    nonce:             BigInt(nonce),
    orderType:         1,        // Limit
    side:              0,        // Buy
    limitPrice:        limitPricePips,
    stopPrice:         ZERO,
    timeInForce:       0,        // GTC
    cancelAfter:       ZERO,
    balanceSnapshot:   ZERO,
    allowanceSnapshot: ZERO,
  };

  const signature = await signOrder(order);

  // Same payload format as sell script (libOrder style)
  const payload = {
    libOrder: {
      userAddress:       order.userAddress,
      baseToken:         order.baseToken,
      quoteToken:        order.quoteToken,
      amount:            order.amount.toString(),
      isAmountInQuote:   order.isAmountInQuote,
      nonce:             order.nonce.toString(),
      orderType:         order.orderType,
      side:              order.side,
      limitPrice:        order.limitPrice.toString(),
      stopPrice:         order.stopPrice.toString(),
      timeInForce:       order.timeInForce,
      cancelAfter:       order.cancelAfter.toString(),
      balanceSnapshot:   order.balanceSnapshot.toString(),
      allowanceSnapshot: order.allowanceSnapshot.toString(),
    },
    signature,
    side:          "BUY",
    type:          "limit",
    quantity:      qtyWETH.toFixed(8),
    price:         priceNUSD.toFixed(8),
    pairSymbol,
    signingScheme: "personal-v1",
    timeInForce:   "GTC",
    nonce:         nonce.toString(),
  };

  const res  = await fetch(`${API_BASE}/orders`, {
    method:  "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${authToken}` },
    body:    JSON.stringify(payload),
  });
  const data = await res.json();

  if (data?.success) {
    console.log(`✅ BUY placed | price=${priceNUSD.toFixed(2)} | qty=${qtyWETH} | orderId=${data?.data?.id}`);
  } else {
    console.error(`❌ FAILED | price=${priceNUSD.toFixed(2)} | error=`, JSON.stringify(data));
  }
  return data;
}

// ===== MAIN =====
async function main() {
  const baseToken  = process.env.WETH_ADDRESS;   // token0 = WETH
  const quoteToken = process.env.NUSD_ADDRESS;   // token1 = NUSD
  const pairSymbol = "WETH_NUSD";

  // Vault / contract address for approval
  const spenderAddress = process.env.CONTRACT_ADDRESS;

  console.log("=".repeat(60));
  console.log("🚀 BUY ORDER SCRIPT STARTED");
  console.log(`   Buyer    : ${buyer.address}`);
  console.log(`   Pair     : ${pairSymbol}`);
  console.log("=".repeat(60));

  // Approve NUSD so vault can pull funds
  await approveToken(quoteToken, spenderAddress);

  const authToken = await authenticate();

  // Get live best ask price
  const bestAsk = await getBestAskPrice(pairSymbol);

  // ─── ORDER CONFIG ──────────────────────────────────────────
  // Each buy order qty = 0.002 WETH (slightly above best bid qty of 0.0019)
  // so sell script can always fill against us
  const QTY_PER_ORDER = 0.002;   // WETH per order
  const NUM_ORDERS    = 10;       // total orders
  const PRICE_STEP    = 2;        // NUSD gap between orders
  // Start buying just below best ask (0.05% spread)
  const startPrice    = bestAsk * 0.9995;
  // ───────────────────────────────────────────────────────────

  console.log(`\n📋 Placing ${NUM_ORDERS} buy orders`);
  console.log(`   Start price : ${startPrice.toFixed(4)} NUSD`);
  console.log(`   Qty each    : ${QTY_PER_ORDER} WETH`);
  console.log(`   Price step  : -${PRICE_STEP} NUSD per order`);
  console.log(`   Total NUSD  : ~${(QTY_PER_ORDER * NUM_ORDERS * startPrice).toFixed(2)}\n`);

  // Nonce: use random like sell script
  const nonceBytes = new Uint8Array(8);
  crypto.getRandomValues(nonceBytes);
  let currentNonce = nonceBytes.reduce((acc, b) => (acc << BigInt(8)) | BigInt(b), BigInt(0)) >> BigInt(1);

  for (let i = 0; i < NUM_ORDERS; i++) {
    const price = startPrice - (i * PRICE_STEP);
    await placeBuyOrder(authToken, baseToken, quoteToken, pairSymbol, price, QTY_PER_ORDER, currentNonce);
    currentNonce++;
    // Small delay to avoid rate limiting
    await new Promise(r => setTimeout(r, 300));
  }

  console.log("\n" + "=".repeat(60));
  console.log("✅ ALL BUY ORDERS SUBMITTED");
  console.log("=".repeat(60));
}

main().catch(err => {
  console.error("💥 ERROR:", err.message || err);
  process.exit(1);
});