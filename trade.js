require("dotenv").config();
const { ethers } = require("ethers");

const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);

const buyer = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);
const seller = new ethers.Wallet(process.env.PRIVATE_KEY_2, provider);
const baseToken = process.env.WETH_ADDRESS;
const quoteToken = process.env.NUSD_ADDRESS;
const contractAddress = process.env.CONTRACT_ADDRESS;

const erc20Abi = [
    "function approve(address spender, uint256 amount) external returns (bool)",
    "function decimals() view returns (uint8)",
    "function balanceOf(address) view returns (uint256)",
    "function transfer(address to, uint256 amount) returns (bool)"
];

const DOMAIN = {
    name: "Nowa_Orderbook",
    version: "1",
    chainId: 262144,
    verifyingContract: contractAddress,
};

const ORDER_TYPES = {
    Order: [
        { name: "userAddress", type: "address" },
        { name: "baseToken", type: "address" },
        { name: "quoteToken", type: "address" },
        { name: "amount", type: "uint64" },
        { name: "isAmountInQuote", type: "bool" },
        { name: "nonce", type: "uint128" },
        { name: "orderType", type: "uint8" },
        { name: "side", type: "uint8" },
        { name: "limitPrice", type: "uint64" },
        { name: "stopPrice", type: "uint8" },
        { name: "timeInForce", type: "uint8" },
        { name: "cancelAfter", type: "uint64" },
        { name: "balanceSnapshot", type: "uint64" },
        { name: "allowanceSnapshot", type: "uint64" },
    ],
};

async function signOrder(order, signer) {
    const orderToSign = {
        userAddress: order.userAddress,
        baseToken: order.baseToken,
        quoteToken: order.quoteToken,
        amount: BigInt(order.amount),
        isAmountInQuote: order.isAmountInQuote,
        nonce: BigInt(order.nonce),
        orderType: order.orderType,
        side: order.side,
        limitPrice: BigInt(order.limitPrice),
        stopPrice: order.stopPrice,
        timeInForce: order.timeInForce,
        cancelAfter: BigInt(order.cancelAfter),
        balanceSnapshot: BigInt(order.balanceSnapshot),
        allowanceSnapshot: BigInt(order.allowanceSnapshot),
    };
    return await signer.signTypedData(DOMAIN, ORDER_TYPES, orderToSign);
}

async function approveToken(tokenAddress, signer) {
    const token = new ethers.Contract(tokenAddress, erc20Abi, signer);
    const tx = await token.approve(contractAddress, ethers.MaxUint256);
    await tx.wait();
    console.log(`Approved ${tokenAddress} for ${signer.address}`);
}

async function authenticateWallet(wallet) {
    console.log(`Authenticating ${wallet.address}...`);
    const nonceRes = await fetch(`https://nowapi-orderbook.tarality.io/api/auth/nonce?address=${wallet.address}`);
    const nonceData = await nonceRes.json();
    if (!nonceData.success) throw new Error("Failed to get nonce");
    const signature = await wallet.signMessage(nonceData.message);
    const loginRes = await fetch("https://nowapi-orderbook.tarality.io/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: wallet.address, message: nonceData.message, signature })
    });
    const loginData = await loginRes.json();
    if (!loginData.success) throw new Error("Login failed: " + loginData.error);
    console.log(`Successfully authenticated ${wallet.address}`);
    return loginData.tokens.accessToken;
}

async function submitOrderToApi(order, token, sideString, quantityString, priceString, pairSymbol, orderTypeString) {
    const payload = {
        orderData: {
            userAddress: order.userAddress,
            baseToken: order.baseToken,
            quoteToken: order.quoteToken,
            amount: order.amount.toString(),
            isAmountInQuote: order.isAmountInQuote,
            nonce: order.nonce.toString(),
            orderType: order.orderType,
            side: order.side,
            limitPrice: order.limitPrice.toString(),
            stopPrice: order.stopPrice.toString(),
            timeInForce: order.timeInForce,
            cancelAfter: order.cancelAfter.toString(),
            walletSignature: order.walletSignature,
            balanceSnapshot: order.balanceSnapshot.toString(),
            allowanceSnapshot: order.allowanceSnapshot.toString()
        },
        side: sideString,
        type: orderTypeString,
        quantity: quantityString,
        price: priceString,
        pairSymbol: pairSymbol
    };

    const response = await fetch("https://nowapi-orderbook.tarality.io/api/orders", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify(payload)
    });
    const data = await response.json();
    console.log(`Order [${sideString} ${orderTypeString} @ ${priceString}]:`, data);
    return data;
}

async function monitorAndTransfer() {
    console.log("\nMonitoring buyer WETH balance...");
    const weth = new ethers.Contract(baseToken, erc20Abi, buyer);
    let lastBalance = await weth.balanceOf(buyer.address);
    console.log("Initial WETH balance:", ethers.formatEther(lastBalance));

    setInterval(async () => {
        const currentBalance = await weth.balanceOf(buyer.address);
        if (currentBalance > lastBalance) {
            const diff = currentBalance - lastBalance;
            console.log("New WETH received:", ethers.formatEther(diff));
            const tx = await weth.transfer(contractAddress, diff);
            await tx.wait();
            console.log("Sent to contract:", contractAddress);
            lastBalance = await weth.balanceOf(buyer.address);
        }
    }, 5000);
}

async function main() {
    console.log("Approving tokens...");
    await approveToken(quoteToken, buyer);   // buyer NUSD approve
    await approveToken(baseToken, seller);   // seller WETH approve

    const buyerToken = await authenticateWallet(buyer);
    const sellerToken = await authenticateWallet(seller);

    const pairSymbol = 'WETH_NUSD';
    const basePrice = 2223;
    let currentNonce = Math.floor(Date.now() / 1000);

     const weth = new ethers.Contract(baseToken, erc20Abi, provider);
    const nusd = new ethers.Contract(quoteToken, erc20Abi, provider);

    const buyerEth  = await provider.getBalance(buyer.address);
    const sellerEth = await provider.getBalance(seller.address);
    const buyerNusd = await nusd.balanceOf(buyer.address);
    const sellerWeth = await weth.balanceOf(seller.address);

    console.log("=== WALLET DIAGNOSTICS ===");
    console.log(`Buyer  (${buyer.address})`);
    console.log(`  Native balance : ${ethers.formatEther(buyerEth)}`);
    console.log(`  NUSD balance   : ${ethers.formatEther(buyerNusd)}`);
    console.log(`Seller (${seller.address})`);
    console.log(`  Native balance : ${ethers.formatEther(sellerEth)}`);
    console.log(`  WETH balance   : ${ethers.formatEther(sellerWeth)}`);
    console.log("==========================\n");

    // STEP 1: Seller limit sell order
    console.log("\n===== SELLER: LIMIT SELL ORDER =====");
    const sellOrder = {
        userAddress: seller.address,
        baseToken,
        quoteToken,
        amount: 100000000, // 1 WETH
        isAmountInQuote: false,
        nonce: currentNonce++,
        orderType: 1,  // Limit
        side: 1,       // Sell
        limitPrice: basePrice * 100000000,
        stopPrice: 0,
        timeInForce: 0, // GTC
        cancelAfter: 0,
        balanceSnapshot: 0,
        allowanceSnapshot: 0,
    };
    sellOrder.walletSignature = await signOrder(sellOrder, seller);
    await submitOrderToApi(sellOrder, sellerToken, 'sell', '1', basePrice.toString(), pairSymbol, 'limit');

    // Thoda wait karo order settle hone do
    await new Promise(r => setTimeout(r, 2000));

    // STEP 2: Buyer market buy order → fill hoga seller ke order se
    console.log("\n===== BUYER: MARKET BUY ORDER =====");
    const marketBuy = {
        userAddress: buyer.address,
        baseToken,
        quoteToken,
        amount: 100000000, // 1 WETH
        isAmountInQuote: false,
        nonce: currentNonce++,
        orderType: 0,  // Market
        side: 0,       // Buy
        limitPrice: 0,
        stopPrice: 0,
        timeInForce: 0, // GTC
        cancelAfter: 0,
        balanceSnapshot: 0,
        allowanceSnapshot: 0,
    };
    marketBuy.walletSignature = await signOrder(marketBuy, buyer);
    await submitOrderToApi(marketBuy, buyerToken, 'buy', '1', '0', pairSymbol, 'market');

    console.log("\nDone!");
    await monitorAndTransfer();
}

main().catch(console.error);