/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */
import { quoteConstantProduct, type ConstantProductQuote } from "@windstack/core";
import { normalizeEvmAddress } from "@windstack/evm";

type Address = `0x${string}`;
type Hex = `0x${string}`;

/** Wispra, the constant-product AMM on VEX EVM (Uniswap V2 compatible, 0.30% LP fee). */
export const wispra = {
  id: "wispra",
  name: "Wispra",
  chainId: 6736,
  appUrl: "https://wispra.windcrypto.com",
  analyticsUrl: "https://api.windcrypto.com/wispra/v1",
  feeBps: 30,
  initCodeHash: "0x735836bcd22b1e9d0de46f6663b0398b160802b312ed7d4251130a16b99e37fe",
  contracts: {
    factory: "0x63b8717cb36644e8df6ccf69067af5b70d5fb33e",
    router: "0xe7acb1389a89134ec8cd42346908434786d49f2d",
    multicall3: "0xff3ff2c9224dfa6541203389a8e4dfc55c0b5be3",
    timelock: "0xc6b8b64446295a44c4ffc4e1d6f85f3750110cef",
  },
  farms: [
    {
      id: "vex-wisp-s1",
      season: 1,
      address: "0x0b2a261c45720a3e69480b9f8b5d726bce01f7ed",
      stakingToken: "0x97017cbaa43cb9dcb4188d57880380665e532583",
      rewardsToken: "0x9307f3a22dcb0d0470b58e8fdf4d30c12f870de2",
    },
  ],
  tokens: {
    WVEX: {
      address: "0x7b798419f963a253bd3e83d7ed8ca33090c3b890",
      name: "Wrapped VEX",
      symbol: "WVEX",
      decimals: 18,
    },
    WISP: {
      address: "0x9307f3a22dcb0d0470b58e8fdf4d30c12f870de2",
      name: "Wisp Token",
      symbol: "WISP",
      decimals: 18,
      logoURI:
        "https://assets.windcrypto.com/token-logos/evm/0x9307f3a22dcb0d0470b58e8fdf4d30c12f870de2.png",
    },
  },
} as const;

/** Use this in place of a token address to mean native VEX; it routes through WVEX. */
export const WISPRA_NATIVE_VEX = "native" as const;
export type WispraToken = Address | typeof WISPRA_NATIVE_VEX;

/** Minimal EIP-1193 style request function, e.g. `EvmRpcClient#request` or a wallet provider. */
export type WispraRequest = (method: string, params: readonly unknown[]) => Promise<unknown>;

export type WispraTransaction = Readonly<{ to: Address; data: Hex; value: bigint }>;

const SELECTOR = {
  getPair: "e6a43905",
  getReserves: "0902f1ac",
  token0: "0dfe1681",
  swapExactETHForTokens: "7ff36ab5",
  swapExactTokensForETH: "18cbafe5",
  swapExactTokensForTokens: "38ed1739",
  approve: "095ea7b3",
  stake: "a694fc3a",
  withdraw: "2e1a7d4d",
  getReward: "3d18b912",
} as const;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const UINT256_MAX = (1n << 256n) - 1n;

function word(value: bigint): string {
  if (value < 0n || value > UINT256_MAX) throw new RangeError("Value does not fit in uint256");
  return value.toString(16).padStart(64, "0");
}

function addressWord(value: string): string {
  return normalizeEvmAddress(value).slice(2).toLowerCase().padStart(64, "0");
}

function erc20Address(token: WispraToken): Address {
  return token === WISPRA_NATIVE_VEX
    ? wispra.tokens.WVEX.address
    : (normalizeEvmAddress(token).toLowerCase() as Address);
}

/** ABI-encodes `(uint256..., address[] path, address to, uint256 deadline)` router calls. */
function encodeSwap(
  selector: string,
  amounts: readonly bigint[],
  path: readonly Address[],
  to: string,
  deadline: bigint,
): Hex {
  if (path.length < 2) throw new RangeError("A Wispra path needs at least two tokens");
  const head = amounts.length + 3;
  const parts = [
    ...amounts.map(word),
    word(BigInt(head * 32)),
    addressWord(to),
    word(deadline),
    word(BigInt(path.length)),
    ...path.map(addressWord),
  ];
  return `0x${selector}${parts.join("")}`;
}

function swapPath(
  tokenIn: WispraToken,
  tokenOut: WispraToken,
  via?: readonly Address[],
): Address[] {
  if (tokenIn === tokenOut) throw new RangeError("tokenIn and tokenOut must differ");
  return [erc20Address(tokenIn), ...(via ?? []).map(erc20Address), erc20Address(tokenOut)];
}

export type WispraSwapInput = {
  tokenIn: WispraToken;
  tokenOut: WispraToken;
  amountIn: bigint;
  amountOutMin: bigint;
  recipient: string;
  /** Unix seconds. */
  deadline: bigint | number;
  /** Optional intermediate hops, e.g. `[wispra.tokens.WVEX.address]`. */
  via?: readonly Address[];
};

/**
 * Builds the router transaction for an exact-input swap. Native VEX in or out uses the
 * router's ETH variants. ERC-20 input needs an allowance for `wispra.contracts.router` first.
 */
export function encodeWispraSwapExactIn(input: WispraSwapInput): WispraTransaction {
  const path = swapPath(input.tokenIn, input.tokenOut, input.via);
  const deadline = BigInt(input.deadline);
  const router = wispra.contracts.router;
  if (input.tokenIn === WISPRA_NATIVE_VEX) {
    return {
      to: router,
      value: input.amountIn,
      data: encodeSwap(
        SELECTOR.swapExactETHForTokens,
        [input.amountOutMin],
        path,
        input.recipient,
        deadline,
      ),
    };
  }
  const selector =
    input.tokenOut === WISPRA_NATIVE_VEX
      ? SELECTOR.swapExactTokensForETH
      : SELECTOR.swapExactTokensForTokens;
  return {
    to: router,
    value: 0n,
    data: encodeSwap(
      selector,
      [input.amountIn, input.amountOutMin],
      path,
      input.recipient,
      deadline,
    ),
  };
}

/** ERC-20 `approve(spender, amount)`; the spender defaults to the Wispra router. */
export function encodeWispraApprove(
  token: Address,
  amount: bigint,
  spender: Address = wispra.contracts.router,
): WispraTransaction {
  return {
    to: normalizeEvmAddress(token),
    value: 0n,
    data: `0x${SELECTOR.approve}${addressWord(spender)}${word(amount)}`,
  };
}

export function encodeWispraFarmStake(farm: Address, amount: bigint): WispraTransaction {
  return { to: normalizeEvmAddress(farm), value: 0n, data: `0x${SELECTOR.stake}${word(amount)}` };
}

export function encodeWispraFarmWithdraw(farm: Address, amount: bigint): WispraTransaction {
  return {
    to: normalizeEvmAddress(farm),
    value: 0n,
    data: `0x${SELECTOR.withdraw}${word(amount)}`,
  };
}

export function encodeWispraFarmClaim(farm: Address): WispraTransaction {
  return { to: normalizeEvmAddress(farm), value: 0n, data: `0x${SELECTOR.getReward}` };
}

async function call(request: WispraRequest, to: string, data: string): Promise<string> {
  const result = await request("eth_call", [{ to, data }, "latest"]);
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]*$/u.test(result))
    throw new Error("Invalid eth_call result");
  return result.slice(2);
}

/** Returns the pair for two tokens, or `null` when Wispra has no such pool. */
export async function getWispraPair(
  request: WispraRequest,
  tokenA: WispraToken,
  tokenB: WispraToken,
): Promise<Address | null> {
  const out = await call(
    request,
    wispra.contracts.factory,
    `0x${SELECTOR.getPair}${addressWord(erc20Address(tokenA))}${addressWord(erc20Address(tokenB))}`,
  );
  const pair = `0x${out.slice(24, 64)}` as Address;
  return pair === ZERO_ADDRESS || out.length < 64 ? null : pair;
}

export type WispraReserves = Readonly<{ pair: Address; reserveIn: bigint; reserveOut: bigint }>;

/** Reads a pool's reserves oriented as (tokenIn, tokenOut). */
export async function getWispraReserves(
  request: WispraRequest,
  tokenIn: WispraToken,
  tokenOut: WispraToken,
): Promise<WispraReserves | null> {
  const pair = await getWispraPair(request, tokenIn, tokenOut);
  if (!pair) return null;
  const [reserves, token0] = await Promise.all([
    call(request, pair, `0x${SELECTOR.getReserves}`),
    call(request, pair, `0x${SELECTOR.token0}`),
  ]);
  const r0 = BigInt(`0x${reserves.slice(0, 64)}`);
  const r1 = BigInt(`0x${reserves.slice(64, 128)}`);
  const inIsToken0 = `0x${token0.slice(24, 64)}`.toLowerCase() === erc20Address(tokenIn);
  return { pair, reserveIn: inIsToken0 ? r0 : r1, reserveOut: inIsToken0 ? r1 : r0 };
}

/** Live single-hop quote against the Wispra pool, using the exact on-chain fee math. */
export async function quoteWispraExactIn(
  request: WispraRequest,
  input: { tokenIn: WispraToken; tokenOut: WispraToken; amountIn: bigint },
): Promise<(ConstantProductQuote & { pair: Address }) | null> {
  const reserves = await getWispraReserves(request, input.tokenIn, input.tokenOut);
  if (!reserves) return null;
  const quote = quoteConstantProduct({
    reserveIn: reserves.reserveIn,
    reserveOut: reserves.reserveOut,
    amountIn: input.amountIn,
    feeBps: wispra.feeBps,
  });
  return { ...quote, pair: reserves.pair };
}

/** Link that opens a Wispra swap with the given tokens preselected. */
export function wispraSwapUrl(tokenIn?: WispraToken, tokenOut?: WispraToken): string {
  const url = new URL("/swap", wispra.appUrl);
  const param = (t: WispraToken) => (t === WISPRA_NATIVE_VEX ? "vex" : erc20Address(t));
  if (tokenIn) url.searchParams.set("in", param(tokenIn));
  if (tokenOut) url.searchParams.set("out", param(tokenOut));
  return url.toString();
}
