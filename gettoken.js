import { ethers } from "ethers";
import dotenv from "dotenv";
dotenv.config();

const API_BASE_URL = "https://nowapi-orderbook.tarality.io";
const RPC_URL = "https://node1.nowa.finance";

const provider = new ethers.JsonRpcProvider(RPC_URL);
const wallet = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);

const msgRes = await fetch(`${API_BASE_URL}/api/auth/nonce?address=${wallet.address}`);
const msgData = await msgRes.json();
const signature = await wallet.signMessage(msgData.message);

const loginRes = await fetch(`${API_BASE_URL}/api/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ address: wallet.address, signature, message: msgData.message })
});
const loginData = await loginRes.json();
console.log("🔑 Token:", loginData.tokens.accessToken);