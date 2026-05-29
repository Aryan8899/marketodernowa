require("dotenv").config();
const { ethers } = require("ethers");

const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);

const buyer  = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);
const seller = new ethers.Wallet(process.env.PRIVATE_KEY_2, provider);

const contractAddress = process.env.CONTRACT_ADDRESS;

const erc20Abi = [
    "function approve(address spender, uint256 amount) external returns (bool)",
    "function decimals() view returns (uint8)",
    "function balanceOf(address) view returns (uint256)"
];

const DOMAIN = {
    name: "Nowa_Orderbook",
    version: "1",
    chainId: 262144,
    verifyingContract: contractAddress,
};

const ORDER_TYPES = {
    Order: [
        { name: "userAddress",       type: "address" },
        { name: "baseToken",         type: "address" },
        { name: "quoteToken",        type: "address" },
        { name: "amount",            type: "uint64"  },
        { name: "isAmountInQuote",   type: "bool"    },
        { name: "nonce",             type: "uint128" },
        { name: "orderType",         type: "uint8"   },
        { name: "side",              type: "uint8"   },
        { name: "limitPrice",        type: "uint64"  },
        { name: "stopPrice",         type: "uint8"   },
        { name: "timeInForce",       type: "uint8"   },
        { name: "cancelAfter",       type: "uint64"  },
        { name: "balanceSnapshot",   type: "uint64"  },
        { name: "allowanceSnapshot", type: "uint64"  },
    ],
};

async function signOrder(order, signer) {
    const orderToSign = {
        userAddress:       order.userAddress,
        baseToken:         order.baseToken,
        quoteToken:        order.quoteToken,
        amount:            BigInt(order.amount),
        isAmountInQuote:   order.isAmountInQuote,
        nonce:             BigInt(order.nonce),
        orderType:         order.orderType,
        side:              order.side,
        limitPrice:        BigInt(order.limitPrice),
        stopPrice:         order.stopPrice,
        timeInForce:       order.timeInForce,
        cancelAfter:       BigInt(order.cancelAfter),
        balanceSnapshot:   BigInt(order.balanceSnapshot),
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
        body: JSON.stringify({
            address: wallet.address,
            message: nonceData.message,
            signature: signature
        })
    });
    const loginData = await loginRes.json();
    if (!loginData.success) throw new Error("Login failed: " + loginData.error);

    console.log(`Successfully authenticated ${wallet.address}`);
    return loginData.tokens.accessToken;
}

async function submitOrderToApi(order, token, sideString, quantityString, priceString, pairSymbol) {
    const payload = {
        orderData: {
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
            walletSignature:   order.walletSignature,
            balanceSnapshot:   order.balanceSnapshot.toString(),
            allowanceSnapshot: order.allowanceSnapshot.toString()
        },
        side:        sideString,
        type:        'limit',
        quantity:    quantityString,
        price:       priceString,
        pairSymbol:  pairSymbol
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
    console.log(`Order [${sideString} @ ${priceString}]:`, data);
}

async function main() {
    const baseToken  = process.env.WETH_ADDRESS;
    const quoteToken = process.env.NUSD_ADDRESS;

    // Approve
    console.log("Approving tokens...");
    await approveToken(quoteToken, buyer);   // buyer approves NUSD
    await approveToken(baseToken, seller);   // seller approves WETH

    // Auth
    const buyerToken  = await authenticateWallet(buyer);
    const sellerToken = await authenticateWallet(seller);

    const amountPips     = 100000000; // 1 WETH in pips
    const displayQty     = '1';
    const pairSymbol     = 'WETH_NUSD';
    const basePrice      = 2222;
    let   currentNonce   = Math.floor(Date.now() / 1000);

    // 5 Buy orders below 2222
    console.log("\n===== BUY ORDERS =====");
    for (let i = 1; i <= 5; i++) {
        const price     = basePrice - i;
        const pricePips = price * 100000000;

        const buyOrder = {
            userAddress:       buyer.address,
            baseToken,
            quoteToken,
            amount:            amountPips,
            isAmountInQuote:   false,
            nonce:             currentNonce++,
            orderType:         1,  // Limit
            side:              0,  // Buy
            limitPrice:        pricePips,
            stopPrice:         0,
            timeInForce:       0,
            cancelAfter:       0,
            balanceSnapshot:   0,
            allowanceSnapshot: 0,
        };

        buyOrder.walletSignature = await signOrder(buyOrder, buyer);
        await submitOrderToApi(buyOrder, buyerToken, 'buy', displayQty, price.toString(), pairSymbol);
    }

    // 5 Sell orders above 2222
    console.log("\n===== SELL ORDERS =====");
    for (let i = 1; i <= 5; i++) {
        const price     = basePrice + i;
        const pricePips = price * 100000000;

        const sellOrder = {
            userAddress:       seller.address,
            baseToken,
            quoteToken,
            amount:            amountPips,
            isAmountInQuote:   false,
            nonce:             currentNonce++,
            orderType:         1,  // Limit
            side:              1,  // Sell
            limitPrice:        pricePips,
            stopPrice:         0,
            timeInForce:       0,
            cancelAfter:       0,
            balanceSnapshot:   0,
            allowanceSnapshot: 0,
        };

        sellOrder.walletSignature = await signOrder(sellOrder, seller);
        await submitOrderToApi(sellOrder, sellerToken, 'sell', displayQty, price.toString(), pairSymbol);
    }

    console.log("\nDone!");
}

main().catch(console.error);