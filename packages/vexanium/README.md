# @windstack/vexanium

## Overview

`@windstack/vexanium` is the high-level WindStack package for Vexanium applications. It provides wallet connection, account and contract access, ABI-aware transactions, Vexanium Signing Requests (VSR), explorer routes, chain metadata, and VEX EVM utilities.

VEX Native defaults:

- Chain ID: `f9f432b1851b5c179d2091a96f593aaed50ec7466b74f89301f957a83e56ce1f`
- RPC/API: `https://api.windcrypto.com`
- System contract: `vexcore`
- Native token contract: `vex.token`
- Native symbol: `VEX`
- Precision: `4`

VEX EVM metadata is included for chain ID `6736` (`0x1a50`).

## Installation

```bash
npm install @windstack/vexanium
```

## Usage

### Configure and connect

```ts
import { createVexaniumClient } from "@windstack/vexanium";

const vex = await createVexaniumClient({
  dapp: {
    name: "Example App",
    url: "https://app.example",
    icon: "https://app.example/icon.png",
  },
});

const account = await vex.connectOne();
console.log(account.permissionLevel);
```

A trusted alternate Vexanium RPC endpoint can be supplied when needed:

```ts
const vex = await createVexaniumClient({
  rpcUrl: "https://my-vexanium-rpc.example",
});
```

The configured RPC is shared by account access, contract ABI loading, transaction preparation, VSR creation, and broadcasting.

## Third-party wallet provider

Wallet developers can implement the Vexanium provider contract using only public `@windstack/vexanium` APIs. Wisp source code is not required.

```ts
import {
  VEXANIUM_CAPABILITIES,
  VEXANIUM_MAINNET_CHAIN_ID,
  VEXANIUM_METHODS,
  createVexaniumAccountsChangedEvent,
  createVexaniumCapabilitiesResponse,
  createVexaniumConnectResponse,
  createVexaniumDisconnectEvent,
  createVexaniumProviderInfo,
  type VexaniumProvider,
} from "@windstack/vexanium";

const capabilities = Object.values(VEXANIUM_CAPABILITIES);
const sessionId = "wallet-issued-session-id";

const provider: VexaniumProvider = {
  providerInfo: createVexaniumProviderInfo({
    uuid: crypto.randomUUID(),
    name: "Example Wallet",
    rdns: "org.example.wallet",
    chains: [VEXANIUM_MAINNET_CHAIN_ID],
    capabilities,
  }),

  async request({ method }) {
    if (method === VEXANIUM_METHODS.GET_CAPABILITIES) {
      return createVexaniumCapabilitiesResponse({
        capabilities,
        chains: [VEXANIUM_MAINNET_CHAIN_ID],
        methods: Object.values(VEXANIUM_METHODS),
      });
    }

    if (method === VEXANIUM_METHODS.REQUEST_ACCOUNTS) {
      return createVexaniumConnectResponse({
        sessionId,
        chainId: VEXANIUM_MAINNET_CHAIN_ID,
        accounts: ["alice@active"],
        capabilities,
      });
    }

    if (method === VEXANIUM_METHODS.DISCONNECT) {
      return null;
    }

    throw new Error(`Unsupported provider method: ${method}`);
  },
};
```

Wallet runtimes should emit account changes with `createVexaniumAccountsChangedEvent()`, chain changes with `createVexaniumChainChangedEvent()`, and disconnect payloads with `createVexaniumDisconnectEvent()`. Session IDs are opaque wallet-issued identifiers; restoring a session validates an existing wallet session and must not silently create a new authorization.

Example event payloads:

```ts
const accountsChanged = createVexaniumAccountsChangedEvent({
  sessionId,
  chainId: VEXANIUM_MAINNET_CHAIN_ID,
  accounts: ["alice@active"],
});

const disconnected = createVexaniumDisconnectEvent({
  code: 4900,
  message: "Wallet disconnected",
});
```

## Wallet on another device

`connectVexaniumWallet()` covers every case behind one call. It uses an in-page wallet when one is present, restores a saved connection, and otherwise shows a QR code that any WindStack Connect wallet can scan.

```ts
import { connectVexaniumWallet, createVexaniumClient } from "@windstack/vexanium";

const provider = await connectVexaniumWallet({
  metadata: { name: "My App", url: location.origin, icon: `${location.origin}/icon.png` },
});
const vex = await createVexaniumClient({ provider });
const account = await vex.connectOne();
```

On later visits, `restoreVexaniumConnect()` reconnects without any UI. The connection is end-to-end encrypted, and the default relay is `VEXANIUM_CONNECT_RELAY`. Pass `relayUrl` to use your own `@windstack/connect-relay`.

## Transactions

Structured action data is ABI-encoded automatically. When `authorization` is omitted, transaction actions use the connected wallet permission.

```ts
const result = await vex.transact({
  actions: [
    {
      account: "vex.token",
      name: "transfer",
      data: {
        from: account.actor,
        to: "bob",
        quantity: "1.0000 VEX",
        memo: "Example transfer",
      },
    },
  ],
});

console.log(result.response);
```

`transact()` handles ABI loading, action encoding, authorization, TAPOS, canonical transaction serialization, wallet signing, and optional broadcast.

### Multi-action transactions

Pass multiple actions in the same transaction:

```ts
await vex.transact({
  actions: [
    {
      account: "vex.token",
      name: "transfer",
      data: {
        from: account.actor,
        to: "bob",
        quantity: "1.0000 VEX",
        memo: "First action",
      },
    },
    {
      account: "vex.token",
      name: "transfer",
      data: {
        from: account.actor,
        to: "bob",
        quantity: "0.5000 VEX",
        memo: "Second action",
      },
    },
  ],
});
```

The canonical serialized transaction and its matching structured representation are preserved through wallet signing so each action can be reviewed before approval.

## Contract and account access

```ts
const token = vex.contract("vex.token");
const rows = await token.tableRows("accounts", account.actor);

const currentAccount = vex.account();
const balance = await currentAccount.getTokenBalance();
```

Contract and account APIs use the same RPC and ABI cache as `transact()`.

## Resource estimation

Use `estimateResources()` before broadcast to evaluate the same structured actions used by `transact()`. The result is designed for transaction preflight: it reports what the account has, what the transaction requires, the deficit, and an estimated VEX funding amount.

```ts
const estimate = await vex.estimateResources({
  actions: [
    {
      account: "vex.token",
      name: "transfer",
      data: {
        from: account.actor,
        to: "bob",
        quantity: "1.0000 VEX",
        memo: "",
      },
    },
  ],
});

if (estimate.status === "insufficient_resources") {
  console.log(estimate.requirements.cpu);
  console.log(estimate.requirements.net);
  console.log(estimate.requirements.ram);

  console.log(estimate.funding.cpu.minimumAdditionalStakeVex);
  console.log(estimate.funding.cpu.suggestedAdditionalStakeVex);
  console.log(estimate.funding.net.minimumAdditionalStakeVex);
  console.log(estimate.funding.net.suggestedAdditionalStakeVex);
  console.log(estimate.funding.ram.estimatedPurchaseVex);
}
```

The transaction is computed by the configured Vexanium RPC without being broadcast. `tx_cpu_usage_exceeded`, `tx_net_usage_exceeded`, and `ram_usage_exceeded` are returned as structured resource results instead of generic failures. Other execution failures still reject with `VexaniumProviderError`.

CPU and NET stake estimates use the account's current VEX stake and current resource limits rather than a fixed VEX-to-resource ratio. The suggested amount includes a safety margin because CPU and NET capacity can change with network conditions. RAM quotes use the live `vexcore::rammarket` reserves and include the RAM purchase fee.

Each requirement includes `certainty`:

- `exact` — the resource was measured from a completed compute result.
- `minimum` — execution reached the resource limit and established at least this requirement.
- `estimate` — the requirement is derived from deterministic native action sizing, including Vexanium `setcode` and `setabi` RAM billing.
- `unknown` — the transaction stopped before that resource could be measured.

A RAM-only quote is also available when an application already knows the required byte count:

```ts
const quote = await vex.quoteRam(32 * 1024);
console.log(quote.estimatedCostVex);
```

## Vexanium Signing Request (VSR)

Portable wallet requests use the `vsr:` scheme.

```ts
const uri = await vex.createSigningRequest({
  broadcast: true,
  actions: [
    {
      account: "vex.token",
      name: "transfer",
      authorization: [{ actor: account.actor, permission: account.permission }],
      data: {
        from: account.actor,
        to: "bob",
        quantity: "1.0000 VEX",
        memo: "VSR example",
      },
    },
  ],
});

const request = vex.parseSigningRequest(uri);
```

Client-bound VSR uses the configured Vexanium chain, RPC, and ABI cache. Vexanium-facing VSR operations are restricted to the configured Vexanium chain.

A VSR can also be sent to the connected wallet:

```ts
const signed = await vex.signSigningRequest({
  request: uri,
  broadcast: false,
});

console.log(signed.signatures);
```

## Session access

```ts
const accounts = await vex.getAccounts();

const unsubscribe = vex.subscribeSession(({ session, reason }) => {
  console.log(session, reason);
});

unsubscribe();
```

## Exact transaction signing

`signTransaction()` is available for applications that already have a canonical packed Vexanium transaction. For ordinary structured transactions, prefer `transact()`.

When both packed bytes and a structured transaction are supplied, WindStack verifies that the structured form serializes to exactly the same bytes before signing.

## Network metadata

```ts
import { vexEvm, vexNative } from "@windstack/vexanium";

console.log(vexNative.chainId);
console.log(vexNative.contracts.system); // vexcore
console.log(vexNative.contracts.token); // vex.token
console.log(vexNative.token.symbol); // VEX
console.log(vexEvm.chainId); // 6736
```

## Explorer routes

```ts
import { buildExplorerAccountUrl, buildExplorerTxUrl } from "@windstack/vexanium";

const accountUrl = buildExplorerAccountUrl("alice");
const transactionUrl = buildExplorerTxUrl("transaction-id");
```

## VEX EVM bridge utilities

```ts
import {
  decodeVexEvmBridgeTransferCalldata,
  nativeAccountToReservedEvmAddress,
  reservedEvmAddressToNativeAccount,
} from "@windstack/vexanium";

const address = nativeAccountToReservedEvmAddress("alice");
const nativeAccount = reservedEvmAddressToNativeAccount(address);
const transfer = decodeVexEvmBridgeTransferCalldata(calldata);
```

Reserved bridge addresses are accepted only when their payload decodes to a canonical Vexanium account.

## VEX EVM contract actions

```ts
import { decodeVexEvmContractAction } from "@windstack/vexanium";

const action = decodeVexEvmContractAction(hyperionAction);
if (action.name === "evmtx") {
  console.log(action.event.rlpTransaction, action.event.protocolVersion);
}
```

Both `evmtx_v1` and `evmtx_v3` variants are supported.

## Wispra AMM on VEX EVM

`wispra` describes [Wispra](https://wispra.windcrypto.com), the constant-product AMM on VEX EVM: contract addresses, the WISP and WVEX tokens, farms and the 0.30% LP fee. The helpers return plain `{ to, data, value }` transactions for any EIP-1193 wallet, and read pools through any `request(method, params)` function.

```ts
import { quoteConstantProductMinimum } from "@windstack/core";
import { EvmRpcClient } from "@windstack/evm";
import {
  encodeWispraSwapExactIn,
  quoteWispraExactIn,
  wispra,
  WISPRA_NATIVE_VEX,
} from "@windstack/vexanium";

const rpc = new EvmRpcClient({ endpoints: "https://api.windcrypto.com/rpc", expectedChainId: 6736 });
const request = (method: string, params: readonly unknown[]) => rpc.request(method, params);

const quote = await quoteWispraExactIn(request, {
  tokenIn: WISPRA_NATIVE_VEX,
  tokenOut: wispra.tokens.WISP.address,
  amountIn: 10n ** 18n, // 1 VEX
});

if (quote) {
  const tx = encodeWispraSwapExactIn({
    tokenIn: WISPRA_NATIVE_VEX,
    tokenOut: wispra.tokens.WISP.address,
    amountIn: 10n ** 18n,
    amountOutMin: quoteConstantProductMinimum(quote, 50), // 0.5% slippage
    recipient: account,
    deadline: Math.floor(Date.now() / 1000) + 1200,
  });
  await provider.request({
    method: "eth_sendTransaction",
    params: [{ from: account, to: tx.to, data: tx.data, value: `0x${tx.value.toString(16)}` }],
  });
}
```

Selling an ERC-20 needs an allowance for the router first (`encodeWispraApprove`). Farm actions use `encodeWispraFarmStake`, `encodeWispraFarmWithdraw` and `encodeWispraFarmClaim` with an address from `wispra.farms`. `wispraSwapUrl(tokenIn, tokenOut)` links to the Wispra app with a pair preselected.

## Runtime

Wallet connection targets browser environments with a compatible Vexanium provider. RPC, metadata, VSR, decoding, and other utility APIs can be used wherever their runtime requirements are available.

## Security

Wallet permissions are bound to the provider session. Application metadata is display information and is not an authorization boundary.

Packed transactions and VSR payloads are treated as untrusted input and validated for chain identity, encoding, size, ABI data, and wallet capabilities before signing.

## License

MIT License.

Created by **Gilang Ramadan**. Copyright © 2026 PT WIND KRIPTOGRAFI TEKNOLOGI.
