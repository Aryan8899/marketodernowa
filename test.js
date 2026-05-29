const { ethers } = require("ethers");

const RPC_URL = "https://node2.nowa.finance";
const CONTRACT_ADDRESS = "0x9AED7C071501cDf5BEDd168bB16f334312f3EFB0";
const USER_ADDRESS = "0xBa2dF2424b6AC806C16Ebba254fc93b468102274";

const ABI = [
  "function userInfo(address) view returns (uint256, uint256, uint256, uint256, uint256, uint256)",
  "function CLAIM_INTERVAL() view returns (uint256)",
];

const provider = new ethers.JsonRpcProvider(RPC_URL);
const contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, provider);

async function checkCountdown() {
  const [amount,,, , lastClaimTime] = await contract.userInfo(USER_ADDRESS);
  const CLAIM_INTERVAL = await contract.CLAIM_INTERVAL();

  const lastClaim = Number(lastClaimTime);
  const interval = Number(CLAIM_INTERVAL);
  const now = Math.floor(Date.now() / 1000);

  const nextClaimTime = lastClaim + interval;
  const remaining = nextClaimTime - now;

  console.log(`lastClaimTime  : ${lastClaim}`);
  console.log(`CLAIM_INTERVAL : ${interval}`);
  console.log(`nextClaimTime  : ${nextClaimTime}`);
  console.log(`now            : ${now}`);
  console.log(`remaining      : ${remaining}s`);
  console.log(`canClaim       : ${remaining <= 0}`);
}

checkCountdown();