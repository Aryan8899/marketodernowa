
import { ethers } from "ethers";
import cron from "node-cron";
import dotenv from "dotenv"


const RPC_URL = "https://node2.nowa.finance";
const PRIVATE_KEY = "4a11810d3ac4588b5556762d69a3a88db464d865c86139f68b62a194547896d1"; // OperatorAddress ka key
const CONTRACT_ADDRESS = "0xFDD627bCb941c13913401bba4dA956E8f673345D";


const ABI = [
  "function updateAPY() external",
  "function lastAPYUpdateTime() view returns (uint256)",
  "function APY_UPDATE_INTERVAL() view returns (uint256)",
  "function totalStakeAmount() view returns (uint256)",
];

const provider = new ethers.JsonRpcProvider(RPC_URL);

const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
const contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, wallet);

async function tryUpdateAPY() {
  try {
    const [lastUpdate, interval, totalStake] = await Promise.all([
      contract.lastAPYUpdateTime(),
      contract.APY_UPDATE_INTERVAL(),
      contract.totalStakeAmount(),
    ]);

    const now = BigInt(Math.floor(Date.now() / 1000));
    const nextUpdateTime = lastUpdate + interval;
    const BUFFER = 10n; // ✅ 10s buffer

    if (now < nextUpdateTime + BUFFER) {
      const remaining = Number(nextUpdateTime - now);
      console.log(`⏳ Too early. ${remaining}s remaining. Skipping.`);
      return;
    }

    if (totalStake === 0n) {
      console.log("⚠️ No stake yet.");
      return;
    }

    console.log("🔄 Calling updateAPY()...");
    const tx = await contract.updateAPY({ gasLimit: 100000n });
    await tx.wait();
    console.log(`✅ APY updated! TX: ${tx.hash}`);

  } catch (err) {
    const reason = err?.revert?.args?.[0] || err.message;
    console.error(`❌ Failed: ${reason}`);
  }
}

cron.schedule("*/5 * * * *", () => {
  console.log(`\n[${new Date().toISOString()}] Cron triggered`);
  tryUpdateAPY();
});

console.log("✅ Cron started — updateAPY every 5 minutes");