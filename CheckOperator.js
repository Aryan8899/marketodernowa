// checkOperator.js
require("dotenv").config();
const { ethers } = require("ethers");
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const mmPool = new ethers.Contract(process.env.MM_POOL_ADDRESS, [  
  "function isOperator(address) view returns (bool)",
  "function operatorActive(address) view returns (bool)",
  "function owner() view returns (address)"
], provider);

async function main() {
  const w1 = process.env.WALLET_ADDRESS_1;
  console.log("owner:", await mmPool.owner());
  console.log("W1 isOperator:", await mmPool.isOperator(w1));
  console.log("W1 active:", await mmPool.operatorActive(w1));
}
main().catch(console.error);