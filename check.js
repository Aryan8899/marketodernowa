require("dotenv").config();
const { ethers } = require("ethers");

// ── Provider & Wallet ─────────────────────────────────────────────────────────
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const operator = new ethers.Wallet(process.env.PRIVATE_KEY_1, provider);

// ── Addresses ─────────────────────────────────────────────────────────────────
const ORDERBOOK_CONTRACT = process.env.CONTRACT_ADDRESS;
const MM_POOL_ADDRESS    = process.env.MM_POOL_ADDRESS;
const WETH_ADDRESS       = process.env.WETH_ADDRESS;
const NUSD_ADDRESS       = process.env.NUSD_ADDRESS;

// ── ABIs ──────────────────────────────────────────────────────────────────────
const erc20Abi = [
    "function approve(address spender, uint256 amount) external returns (bool)",
    "function balanceOf(address account) view returns (uint256)"
];

const mmPoolAbi = [
    "function operatorWithdraw(address token, uint256 amount, address to) external",
    "function operatorDeposit(address token, uint256 amount) external",
    "function syncPoolBalance(address token) external",
    "function poolBalance(address token) view returns (uint256)",
    "function operatorActive(address) view returns (bool)"
];

// ── EIP-712 ───────────────────────────────────────────────────────────────────
const DOMAIN = {
    name: "Nowa_Orderbook",
    version: "1",
    chainId: 262144,
    verifyingContract: ORDERBOOK_CONTRACT,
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

// ── Config ────────────────────────────────────────────────────────────────────
const PAIR_SYMBOL   = "WETH_NUSD";
const BASE_PRICE    = 2222;       // mid price
const ORDER_LEVELS  = 5;          // kitne levels
const AMOUNT_PIPS   = 100000000;  // 1 WETH = 1e8 pips
const POLL_INTERVAL = 15_000;     // 15 sec
const POLL_ATTEMPTS = 20;         // max ~5 min

// ── Helpers ───────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function signOrder(order) {
    return await operator.signTypedData(DOMAIN, ORDER_TYPES, {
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
    });
}

async function authenticate() {
    console.log(`  Authenticating ${operator.address}...`);
    const nonceRes  = await fetch(`https://nowapi-orderbook.tarality.io/api/auth/nonce?address=${operator.address}`);
    const nonceData = await nonceRes.json();
    if (!nonceData.success) throw new Error("Nonce fetch failed");

    const signature = await operator.signMessage(nonceData.message);
    const loginRes  = await fetch("https://nowapi-orderbook.tarality.io/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: operator.address, message: nonceData.message, signature })
    });
    const loginData = await loginRes.json();
    if (!loginData.success) throw new Error("Login failed: " + loginData.error);
    console.log(`  ✅ Authenticated`);
    return loginData.tokens.accessToken;
}

async function submitOrder(order, authToken, sideString, qty, price) {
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
        side: sideString,
        type: "limit",
        quantity: qty,
        price: price,
        pairSymbol: PAIR_SYMBOL
    };

    const res  = await fetch("https://nowapi-orderbook.tarality.io/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${authToken}` },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!data.success) throw new Error(`Order failed: ${JSON.stringify(data)}`);
    return data.data;
}

async function pollOrderFill(orderId, authToken) {
    for (let i = 0; i < POLL_ATTEMPTS; i++) {
        await sleep(POLL_INTERVAL);
        try {
            const res  = await fetch(`https://nowapi-orderbook.tarality.io/api/orders/${orderId}`, {
                headers: { "Authorization": `Bearer ${authToken}` }
            });
            const data = await res.json();
            if (!data.success) continue;

            const { status, filledQuantity } = data.data;
            console.log(`    [${orderId.slice(0,8)}...] status=${status}  filled=${filledQuantity}`);

            if (["filled", "partially_filled", "cancelled", "expired"].includes(status)) {
                return data.data;
            }
        } catch (e) {
            console.warn(`    Poll error: ${e.message}`);
        }
    }
    console.log(`    [${orderId.slice(0,8)}...] Timed out`);
    return null;
}

// ── MMPool helpers ────────────────────────────────────────────────────────────
async function poolWithdraw(token, amount) {
    const mmPool  = new ethers.Contract(MM_POOL_ADDRESS, mmPoolAbi, operator);
    const poolBal = await mmPool.poolBalance(token);
    console.log(`  Pool balance : ${ethers.formatEther(poolBal)}`);
    if (poolBal < amount) throw new Error(`Pool mein kam funds hain. Available: ${ethers.formatEther(poolBal)}`);

    const tx = await mmPool.operatorWithdraw(token, amount, operator.address);
    await tx.wait();
    console.log(`  ✅ Withdrawn ${ethers.formatEther(amount)} from MMPool`);
}

async function poolDeposit(token, amount) {
    if (amount === 0n) { console.log("  Deposit skip (amount=0)"); return; }
    const erc20  = new ethers.Contract(token, erc20Abi, operator);
    const mmPool = new ethers.Contract(MM_POOL_ADDRESS, mmPoolAbi, operator);

    const approveTx = await erc20.approve(MM_POOL_ADDRESS, amount);
    await approveTx.wait();
    const tx = await mmPool.operatorDeposit(token, amount);
    await tx.wait();
    console.log(`  ✅ Deposited ${ethers.formatEther(amount)} to MMPool`);
}

async function poolSync(token) {
    const mmPool = new ethers.Contract(MM_POOL_ADDRESS, mmPoolAbi, operator);
    const tx = await mmPool.syncPoolBalance(token);
    await tx.wait();
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
async function main() {
    console.log("\n╔══════════════════════════════════════╗");
    console.log("║     MM BOT — OPERATOR + MMPOOL       ║");
    console.log("╚══════════════════════════════════════╝\n");
    console.log(`  Operator : ${operator.address}`);
    console.log(`  MMPool   : ${MM_POOL_ADDRESS}\n`);

    const nusd = new ethers.Contract(NUSD_ADDRESS, erc20Abi, operator);
    const weth = new ethers.Contract(WETH_ADDRESS, erc20Abi, operator);

    // ── STEP 1: MMPool se NUSD withdraw ───────────────────────────────────────
    const nusdNeeded = ethers.parseEther((BASE_PRICE * ORDER_LEVELS * 1.01).toFixed(0));
    console.log("── [1] MMPool se NUSD withdraw ──");
    try {
        await poolWithdraw(NUSD_ADDRESS, nusdNeeded);
    } catch (e) {
        console.warn(`  ⚠️  ${e.message}`);
        console.warn("  Wallet ke existing balance se chalaunga...\n");
    }

    // ── STEP 2: Balance check ─────────────────────────────────────────────────
    console.log("\n── [2] Balance check ──");
    const nusdBefore = await nusd.balanceOf(operator.address);
    const wethBefore = await weth.balanceOf(operator.address);
    console.log(`  NUSD : ${ethers.formatEther(nusdBefore)}`);
    console.log(`  WETH : ${ethers.formatEther(wethBefore)}`);
    if (nusdBefore === 0n) throw new Error("NUSD zero hai! Pool mein funds daalo pehle.");

    // ── STEP 3: Approve ───────────────────────────────────────────────────────
    console.log("\n── [3] Approve orderbook contract ──");
    const approveTx = await nusd.approve(ORDERBOOK_CONTRACT, ethers.MaxUint256);
    await approveTx.wait();
    console.log("  ✅ NUSD approved");

    // ── STEP 4: Authenticate ──────────────────────────────────────────────────
    console.log("\n── [4] Authenticate ──");
    const authToken = await authenticate();

    // ── STEP 5: Place BUY orders ──────────────────────────────────────────────
    console.log("\n── [5] Place BUY orders ──");
    let nonce = Math.floor(Date.now() / 1000);
    const placedOrders = [];

    for (let i = 1; i <= ORDER_LEVELS; i++) {
        const price     = BASE_PRICE - i;
        const pricePips = price * 100_000_000;

        const order = {
            userAddress:       operator.address,
            baseToken:         WETH_ADDRESS,
            quoteToken:        NUSD_ADDRESS,
            amount:            AMOUNT_PIPS,
            isAmountInQuote:   false,
            nonce:             nonce++,
            orderType:         1,  // Limit
            side:              0,  // Buy
            limitPrice:        pricePips,
            stopPrice:         0,
            timeInForce:       0,
            cancelAfter:       0,
            balanceSnapshot:   0,
            allowanceSnapshot: 0,
        };

        order.walletSignature = await signOrder(order);
        const result = await submitOrder(order, authToken, "buy", "1", price.toString());
        console.log(`  ✅ Buy @ ${price} NUSD  →  id: ${result.id}`);
        placedOrders.push(result);
    }

    // ── STEP 6: Poll for fills ────────────────────────────────────────────────
    console.log(`\n── [6] Fills poll kar raha hoon ──`);
    const fillResults = await Promise.all(
        placedOrders.map(o => pollOrderFill(o.id, authToken))
    );

    let totalWETHReceived = 0n;
    for (const result of fillResults) {
        if (!result || !parseFloat(result.filledQuantity)) continue;
        const filled = parseFloat(result.filledQuantity);
        const price  = parseFloat(result.avgFillPrice || result.price);
        totalWETHReceived += ethers.parseEther(filled.toString());
        console.log(`  Filled: ${filled} WETH @ ${price}`);
    }
    console.log(`  Total WETH received: ${ethers.formatEther(totalWETHReceived)}`);

    // ── STEP 7: Funds wapas MMPool mein ───────────────────────────────────────
    console.log("\n── [7] Funds wapas MMPool mein ──");

    const nusdAfter = await nusd.balanceOf(operator.address);
    const wethAfter = await weth.balanceOf(operator.address);
    console.log(`  Remaining NUSD : ${ethers.formatEther(nusdAfter)}`);
    console.log(`  Received  WETH : ${ethers.formatEther(wethAfter)}`);

    // Bacha hua NUSD wapas pool mein
    if (nusdAfter > 0n) {
        console.log("  NUSD deposit karna...");
        await poolDeposit(NUSD_ADDRESS, nusdAfter);
    }

    // Mila hua WETH pool mein
    if (wethAfter > 0n) {
        console.log("  WETH deposit karna...");
        await poolDeposit(WETH_ADDRESS, wethAfter);
    }

    // Pool sync
    console.log("  Pool sync karna...");
    await poolSync(NUSD_ADDRESS);
    await poolSync(WETH_ADDRESS);

    // ── Final summary ─────────────────────────────────────────────────────────
    const mmPool   = new ethers.Contract(MM_POOL_ADDRESS, mmPoolAbi, operator);
    const poolNUSD = await mmPool.poolBalance(NUSD_ADDRESS);
    const poolWETH = await mmPool.poolBalance(WETH_ADDRESS);

    console.log("\n╔══════════════════════════════════════╗");
    console.log("║          CYCLE COMPLETE ✅            ║");
    console.log("╠══════════════════════════════════════╣");
    console.log(`║  Pool NUSD : ${ethers.formatEther(poolNUSD).padEnd(22)} ║`);
    console.log(`║  Pool WETH : ${ethers.formatEther(poolWETH).padEnd(22)} ║`);
    console.log("╚══════════════════════════════════════╝\n");
}

main().catch(console.error);