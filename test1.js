import { ethers , formatUnits,parseUnits } from "ethers";

// ================= CONFIG =================
const RPC_URL = "https://node2.nowa.finance";
const SIGNER_PRIVATE_KEY = "4a11810d3ac4588b5556762d69a3a88db464d865c86139f68b62a194547896d1";
const USER_PRIVATE_KEY = "bbfbca5fe4d3b03d422295aabb5b733a6d59c664a33185314b49ef369326ee8e";
const CONTRACT_ADDRESS = "0x2AFA67385eAf3bdb123e3500b4f5681aC7279326";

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
const user = "0x9566758c71F25870Fe8730157F6eB459e94e5915";
const tradeId = 41n;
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
  tradeId: 41n,
   assetAmount : parseUnits(formatUnits(100000000n, 8), 18),
  nusdAmount: 500000000000n,
  maxPrice: 500000000000n,
  nonce: 1780045649716n,
  side: 0
};

console.log("the thing is",order.assetAmount)

const execution = {
 executionPrice: 500000000000n,
  assetAmount: 100000000n,
  nusdAmount: 500000000000n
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
    chainId: 262144,
    verifyingContract:'0x2AFA67385eAf3bdb123e3500b4f5681aC7279326',
  };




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
    tradeId: 41n,
   executionPrice: 500000000000n,
  assetAmount: 100000000n,
  nusdAmount: 500000000000n,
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