import { ethers } from "ethers";
import { createInterface } from "readline";
import dotenv from "dotenv";

dotenv.config();

const API_BASE_URL = process.env.API_BASE_URL || "https://nowapi-orderbook.tarality.io";
const RPC_URL = process.env.RPC_URL || "https://node1.nowa.finance";
const CONTRACT_ADDRESS = process.env.CONTRACT_ADDRESS || "0xD28C36Adcd614d4EC42CA800114eDEd644b28189";

const WETH = "0x4e52503965FDbbfe800b3D4033417a21e8F819d9";
const NUSD = "0xb0479dfcbCD197447f0d1B1e68Db9D0EBfF9e231";
const pairSymbol = "WETH_NUSD";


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


// ✅ /api/trades se txHash fetch karo — orderPlacedAt ke baad ki latest trade
async function waitForTxHashFromTrades(token, side, orderPlacedAt, label = "Order") {
  console.log(`\n⏳ Polling /api/trades for ${label} txHash (side: ${side})...`);
  const maxAttempts = 30; // 30 * 2s = 60 sec max

  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(r => setTimeout(r, 2000));

    const res = await fetch(`${API_BASE_URL}/api/trades?page=1&limit=50`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json();
    const trades = data.data || [];

    // orderPlacedAt ke baad ki matching side trade dhundo
    const matchedTrade = trades.find(t =>
      t.side === side &&
      t.pairSymbol === pairSymbol &&
      new Date(t.executedAt) >= new Date(orderPlacedAt)
    );

    console.log(`  [${i + 1}] trades fetched: ${trades.length} | matched: ${!!matchedTrade} | txHash: ${matchedTrade?.txHash ?? "null"}`);

    if (matchedTrade?.txHash) {
      console.log(`✅ ${label} txHash: ${matchedTrade.txHash}`);
      console.log(`   tradeNumber: ${matchedTrade.tradeNumber}`);
      console.log(`   price: ${matchedTrade.price}`);
      console.log(`   quantity: ${matchedTrade.quantity}`);
      console.log(`   executedAt: ${matchedTrade.executedAt}`);
      return matchedTrade.txHash;
    }
  }

  console.log(`⚠️  ${label}: txHash not found within timeout.`);
  return null;
}


async function submitMarketOrder(wallet, token, sideString, quantityStr) {
  const isBuy = sideString === "buy";
  const quantityNum = parseFloat(quantityStr) || (isBuy ? 10 : 0.01);
  const amountToSpend = Math.floor(quantityNum * 1e8).toString();
  const isAmountInQuote = isBuy;
  const sideNum = isBuy ? 0 : 1;
  const quantityString = quantityNum.toString();

  const currentNonce = Date.now();

  const libOrder = {
    userAddress: wallet.address,
    baseToken: WETH,
    quoteToken: NUSD,
    amount: amountToSpend,
    isAmountInQuote,
    nonce: currentNonce,
    orderType: 0,
    side: sideNum,
    limitPrice: "0",
    stopPrice: "0",
    timeInForce: 2,
    cancelAfter: "0",
    balanceSnapshot: "0",
    allowanceSnapshot: "0"
  };

  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const contract = new ethers.Contract(
    CONTRACT_ADDRESS,
    ["function getOrderHash(tuple(address userAddress,address baseToken,address quoteToken,uint64 amount,bool isAmountInQuote,uint128 nonce,uint8 orderType,uint8 side,uint64 limitPrice,uint64 stopPrice,uint8 timeInForce,uint64 cancelAfter,bytes walletSignature,uint64 balanceSnapshot,uint64 allowanceSnapshot) order) view returns (bytes32)"],
    provider
  );

  const orderForHash = { ...libOrder, walletSignature: "0x" };
  const orderHash = await contract.getOrderHash(orderForHash);
  const personalSignature = await wallet.signMessage(ethers.getBytes(orderHash));
  libOrder.walletSignature = personalSignature;

  const payload = {
    pairSymbol,
    side: sideString,
    type: "market",
    quantity: quantityString,
    stopPrice: "0",
    timeInForce: "IOC",
    signature: personalSignature,
    signingScheme: "personal-v1",
    nonce: currentNonce,
    libOrder
  };

  console.log(`\n📤 MARKET ${sideString.toUpperCase()} ORDER PAYLOAD:`);
  console.log(JSON.stringify(payload, null, 2));

  const placedAt = new Date().toISOString();

  const res = await fetch(`${API_BASE_URL}/api/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });

  const result = await res.json();
  result._placedAt = placedAt; // inject timestamp for polling
  return result;
}


function askQuestion(query) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(query, ans => {
    rl.close();
    resolve(ans.trim().toLowerCase());
  }));
}


async function main() {
  console.log("\n🚀 STARTING API MARKET TRADE EXECUTION\n");

  const choice = await askQuestion("Do you want to place a 'buy', 'sell', or 'both' order? ");
  if (!['buy', 'sell', 'both'].includes(choice)) {
    console.log("Invalid choice. Exiting.");
    return;
  }

  const quantityStr = await askQuestion("Enter quantity (e.g. 100 for buy NUSD, or 0.01 for sell WETH): ");

  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const buyer  = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);
  const seller = new ethers.Wallet(process.env.PRIVATE_KEY_2, provider);

  let buyerToken, sellerToken;

  if (choice === 'buy' || choice === 'both') {
    console.log("👤 Buyer Wallet:", buyer.address);
    buyerToken = await authenticateWallet(buyer);
    await approve(NUSD, buyer);
  }

  if (choice === 'sell' || choice === 'both') {
    console.log("👤 Seller Wallet:", seller.address);
    sellerToken = await authenticateWallet(seller);
    await approve(WETH, seller);
  }

  console.log("\n⚡ Submitting Market Orders...");

  if (choice === 'buy') {
    const buyRes = await submitMarketOrder(buyer, buyerToken, "buy", quantityStr);
    console.log("\nBuy Order Response:", buyRes);
    const txHash = await waitForTxHashFromTrades(buyerToken, "buy", buyRes._placedAt, "BUY");
    console.log("\n🔗 Buy txHash:", txHash);
  }

  else if (choice === 'sell') {
    const sellRes = await submitMarketOrder(seller, sellerToken, "sell", quantityStr);
    console.log("\nSell Order Response:", sellRes);
    const txHash = await waitForTxHashFromTrades(sellerToken, "sell", sellRes._placedAt, "SELL");
    console.log("\n🔗 Sell txHash:", txHash);
  }

  else if (choice === 'both') {
    // Submit simultaneously for best match
    const [buyRes, sellRes] = await Promise.all([
      submitMarketOrder(buyer,  buyerToken,  "buy",  quantityStr),
      submitMarketOrder(seller, sellerToken, "sell", quantityStr)
    ]);

    console.log("\nBuy Order Response:",  buyRes);
    console.log("\nSell Order Response:", sellRes);

    // Poll both in parallel
    const [buyTxHash, sellTxHash] = await Promise.all([
      waitForTxHashFromTrades(buyerToken,  "buy",  buyRes._placedAt,  "BUY"),
      waitForTxHashFromTrades(sellerToken, "sell", sellRes._placedAt, "SELL")
    ]);

    console.log("\n🔗 Buy  txHash:", buyTxHash);
    console.log("🔗 Sell txHash:", sellTxHash);
  }

  console.log("\n🎉 Finished.");
}

main().catch(console.error);