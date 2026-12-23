/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */
import assert from "node:assert/strict";
import {
  encodeWispraApprove,
  encodeWispraFarmClaim,
  encodeWispraFarmStake,
  encodeWispraSwapExactIn,
  getWispraPair,
  quoteWispraExactIn,
  wispra,
  wispraSwapUrl,
  WISPRA_NATIVE_VEX,
} from "../packages/vexanium/dist/index.js";

const WVEX = wispra.tokens.WVEX.address;
const WISP = wispra.tokens.WISP.address;
const PAIR = wispra.farms[0].stakingToken;
const ME = "0x45E78140F0Fc591f8EFa83247E45Df388c1cde6F";

// Reference calldata produced by `cast calldata` for the same arguments.
const swapVexForWisp = encodeWispraSwapExactIn({
  tokenIn: WISPRA_NATIVE_VEX,
  tokenOut: WISP,
  amountIn: 10n ** 18n,
  amountOutMin: 5n,
  recipient: ME,
  deadline: 1800000000,
});
assert.equal(swapVexForWisp.to, wispra.contracts.router);
assert.equal(swapVexForWisp.value, 10n ** 18n);
assert.equal(
  swapVexForWisp.data,
  "0x7ff36ab50000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000008000000000000000000000000045e78140f0fc591f8efa83247e45df388c1cde6f000000000000000000000000000000000000000000000000000000006b49d20000000000000000000000000000000000000000000000000000000000000000020000000000000000000000007b798419f963a253bd3e83d7ed8ca33090c3b8900000000000000000000000009307f3a22dcb0d0470b58e8fdf4d30c12f870de2",
);

const swapWispForVex = encodeWispraSwapExactIn({
  tokenIn: WISP,
  tokenOut: WISPRA_NATIVE_VEX,
  amountIn: 7n,
  amountOutMin: 3n,
  recipient: ME,
  deadline: 1n,
});
assert.equal(swapWispForVex.value, 0n);
assert.ok(swapWispForVex.data.startsWith("0x18cbafe5"));
// head = 5 words, so the path offset is 0xa0
assert.equal(swapWispForVex.data.slice(10 + 64 * 2, 10 + 64 * 3), "a0".padStart(64, "0"));
assert.ok(
  encodeWispraSwapExactIn({
    tokenIn: WISP,
    tokenOut: WVEX,
    amountIn: 1n,
    amountOutMin: 0n,
    recipient: ME,
    deadline: 1n,
  }).data.startsWith("0x38ed1739"),
);
assert.throws(() =>
  encodeWispraSwapExactIn({
    tokenIn: WISP,
    tokenOut: WISP,
    amountIn: 1n,
    amountOutMin: 0n,
    recipient: ME,
    deadline: 1n,
  }),
);
assert.throws(() => encodeWispraApprove(WISP, -1n));

assert.equal(
  encodeWispraApprove(WISP, 2n ** 256n - 1n).data,
  `0x095ea7b3${wispra.contracts.router.slice(2).padStart(64, "0")}${"f".repeat(64)}`,
);
assert.equal(
  encodeWispraFarmStake(wispra.farms[0].address, 1n).data,
  `0xa694fc3a${"1".padStart(64, "0")}`,
);
assert.equal(encodeWispraFarmClaim(wispra.farms[0].address).data, "0x3d18b912");
assert.equal(
  wispraSwapUrl(WISPRA_NATIVE_VEX, WISP),
  `https://wispra.windcrypto.com/swap?in=vex&out=${WISP}`,
);

// Mock RPC: WVEX is token0, reserves 210 VEX / 210,000 WISP.
const word = (v) => BigInt(v).toString(16).padStart(64, "0");
const calls = [];
const request = async (method, params) => {
  assert.equal(method, "eth_call");
  const { to, data } = params[0];
  calls.push(data.slice(0, 10));
  if (to === wispra.contracts.factory) {
    const unknown = data.includes("1".repeat(40));
    return `0x${unknown ? word(0) : PAIR.slice(2).padStart(64, "0")}`;
  }
  if (data === "0x0902f1ac")
    return `0x${word(210n * 10n ** 18n)}${word(210000n * 10n ** 18n)}${word(0)}`;
  if (data === "0x0dfe1681") return `0x${WVEX.slice(2).padStart(64, "0")}`;
  throw new Error(`unexpected call ${data}`);
};
assert.equal(await getWispraPair(request, WISPRA_NATIVE_VEX, WISP), PAIR);
assert.equal(await getWispraPair(request, WISP, `0x${"1".repeat(40)}`), null);

const buy = await quoteWispraExactIn(request, {
  tokenIn: WISPRA_NATIVE_VEX,
  tokenOut: WISP,
  amountIn: 10n ** 18n,
});
// Uniswap V2 getAmountOut: 997 * 1e18 * 210000e18 / (210e18 * 1000 + 997e18)
const expected =
  (997n * 10n ** 18n * 210000n * 10n ** 18n) / (210n * 10n ** 18n * 1000n + 997n * 10n ** 18n);
assert.equal(buy.amountOut, expected);
assert.equal(buy.pair, PAIR);
const sell = await quoteWispraExactIn(request, {
  tokenIn: WISP,
  tokenOut: WISPRA_NATIVE_VEX,
  amountIn: 1000n * 10n ** 18n,
});
assert.ok(sell.amountOut < 10n ** 18n && sell.amountOut > 9n * 10n ** 17n);

// Live check against VEX EVM when WISPRA_LIVE_RPC is set.
if (process.env.WISPRA_LIVE_RPC) {
  const live = async (method, params) => {
    const res = await fetch(process.env.WISPRA_LIVE_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await res.json()).result;
  };
  assert.equal(await getWispraPair(live, WISPRA_NATIVE_VEX, WISP), PAIR);
  const q = await quoteWispraExactIn(live, {
    tokenIn: WISPRA_NATIVE_VEX,
    tokenOut: WISP,
    amountIn: 10n ** 18n,
  });
  assert.ok(q.amountOut > 0n);
  console.log(
    `live quote: 1 VEX -> ${Number(q.amountOut) / 1e18} WISP (impact ${q.priceImpactBps} bps)`,
  );
}

console.log("Wispra preset, calldata and quote tests passed.");
