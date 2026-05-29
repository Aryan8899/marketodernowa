import { ethers } from "ethers";

// ================= CONFIG =================
const RPC_URL = "https://node2.nowa.finance";
const SIGNER_PRIVATE_KEY = "4a11810d3ac4588b5556762d69a3a88db464d865c86139f68b62a194547896d1";
const USER_PRIVATE_KEY = "4a11810d3ac4588b5556762d69a3a88db464d865c86139f68b62a194547896d1";
const CONTRACT_ADDRESS = "0xa1726c3AC1bF743d61F0CFf317e5e175779423d1";

// ================= SETUP =================
const provider = new ethers.JsonRpcProvider(RPC_URL);
const signerWallet = new ethers.Wallet(SIGNER_PRIVATE_KEY, provider);
const userWallet = new ethers.Wallet(USER_PRIVATE_KEY, provider);

// ================= ABIs =================
const BNPL_ABI = [
  "function withdrawForExecution(uint256 tradeId, uint256 salt, bytes signerSig) external",
"function trades(uint256) external view returns (tuple(uint256 tradeId, uint256 multiplier, uint256 margin, uint256 borrowed, uint256 position, uint256 assetAmount, uint256 tradeFee, uint256 borrowFee, address baseAsset, uint256 entryPrice, uint256 liquidatePrice, uint64 openTimestamp, uint64 closeTimestamp, bool isTradeActive, bool isTradeLiquidate, bool isAssetDelivered, bool isExecutionWithdrawn))",  "function executeTrade((address user,address baseAsset,uint256 tradeId,uint256 assetAmount,uint256 nusdAmount,uint256 maxPrice,uint256 nonce,uint8 side),(uint256 executionPrice,uint256 assetAmount,uint256 nusdAmount),bytes signerSig)"
];

const ERC20_ABI = [
  "function approve(address spender,uint256 amount) external returns (bool)",
  "function balanceOf(address account) view returns (uint256)"
];

// ================= INPUT (trade data se filled) =================
const user = "0xBa2dF2424b6AC806C16Ebba254fc93b468102274";
const tradeId = 4n;
// Trade contract se values:
// position = 19800000000000000000 (19.8 nUSD)
// baseAsset = WETH token
// Current ETH price ~2108.38 USDT
// assetAmount = 19.8 / 2108.38 = ~0.009392 ETH

// High fake price taaki liquidatePrice current se upar aaye
const CURRENT_ETH_PRICE = "4257";     // fake high price
const NUSD_AMOUNT = "19.8";     // same
const ASSET_AMOUNT = "0.004652"; // 19.8 / 4257
const MAX_PRICE = "4500";     // buffer

const order = {
  user: userWallet.address,
  baseAsset: "0x4e52503965FDbbfe800b3D4033417a21e8F819d9", // WETH from trade
  tradeId: 4,
  assetAmount: ethers.parseUnits(ASSET_AMOUNT, 18),
  nusdAmount: ethers.parseUnits(NUSD_AMOUNT, 18),
  maxPrice: ethers.parseUnits(MAX_PRICE, 18),
  nonce: 3,
  side: 0  // 0 = BUY
};

const execution = {
  executionPrice: ethers.parseUnits(CURRENT_ETH_PRICE, 18),
  assetAmount: ethers.parseUnits(ASSET_AMOUNT, 18),
  nusdAmount: ethers.parseUnits(NUSD_AMOUNT, 18),
};

// ================= MAIN =================
async function main() {
  const contract = new ethers.Contract(CONTRACT_ADDRESS, BNPL_ABI, userWallet);

  const network = await provider.getNetwork();
  const chainId = network.chainId;
  console.log("Chain ID:", chainId.toString());

  const domain = {
    name: "BNPL",
    version: "1",
    chainId: chainId,
    verifyingContract: CONTRACT_ADDRESS,
  };

  // ================================================
  // PART 1 — withdrawForExecution
  // ================================================
  console.log("\n========== PART 1: withdrawForExecution ==========");

  const trade = await contract.trades(tradeId);
  const amount = trade.position;
  const salt = BigInt(Date.now());

  console.log("Position from contract :", amount.toString());
  console.log("baseAsset from contract:", trade.baseAsset);
  console.log("isExecutionWithdrawn   :", trade.isExecutionWithdrawn);

  const withdrawTypes = {
    Withdraw: [
      { name: "user", type: "address" },
      { name: "tradeId", type: "uint256" },
      { name: "amount", type: "uint256" },
      { name: "salt", type: "uint256" },
    ],
  };

  const withdrawValue = { user, tradeId, amount, salt };

  const withdrawSig = await signerWallet.signTypedData(domain, withdrawTypes, withdrawValue);
  console.log("Withdraw Signature:", withdrawSig);

  console.log("Sending withdrawForExecution tx...");
  const withdrawTx = await contract.withdrawForExecution(tradeId, salt, withdrawSig);
  console.log("TX Hash:", withdrawTx.hash);

  const withdrawReceipt = await withdrawTx.wait();
  console.log("✅ withdrawForExecution Done! Block:", withdrawReceipt.blockNumber);

  // ================================================
  // PART 2 — executeTrade
  // ================================================
  console.log("\n========== PART 2: executeTrade ==========");
  console.log("Execution Price :", CURRENT_ETH_PRICE, "USDT");
  console.log("Asset Amount    :", ASSET_AMOUNT, "WETH");
  console.log("nUSD Amount     :", NUSD_AMOUNT, "nUSD");

  const executionTypes = {
    Execution: [
      { name: "user", type: "address" },
      { name: "tradeId", type: "uint256" },
      { name: "executionPrice", type: "uint256" },
      { name: "assetAmount", type: "uint256" },
      { name: "nusdAmount", type: "uint256" },
    ],
  };

  const executionValue = {
    user: order.user,
    tradeId: order.tradeId,
    executionPrice: execution.executionPrice,
    assetAmount: execution.assetAmount,
    nusdAmount: execution.nusdAmount,
  };

  const signerSig = await signerWallet.signTypedData(domain, executionTypes, executionValue);
  console.log("Execution Signature:", signerSig);

  // Approve WETH
  const token = new ethers.Contract(order.baseAsset, ERC20_ABI, userWallet);
  const balance = await token.balanceOf(userWallet.address);
  console.log("WETH Balance:", ethers.formatUnits(balance, 18));

  if (balance < execution.assetAmount) {
    throw new Error(`Insufficient WETH! Have: ${ethers.formatUnits(balance, 18)}, Need: ${ASSET_AMOUNT}`);
  }

  const approveTx = await token.approve(CONTRACT_ADDRESS, execution.assetAmount);
  await approveTx.wait();
  console.log("✅ WETH approved");

  // executeTrade
  console.log("Sending executeTrade tx...");
  const executeTx = await contract.executeTrade(order, execution, signerSig);
  console.log("TX Sent:", executeTx.hash);

  const executeReceipt = await executeTx.wait();
  console.log("✅ executeTrade Done! TX:", executeReceipt.hash);
}

main().catch(console.error);