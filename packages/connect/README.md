# @windstack/connect

## Overview

`@windstack/connect` connects a web app to a wallet on another device, or in another app on the same phone. The app shows a QR code; the wallet scans it; both sides then talk over an end-to-end encrypted channel carried by a small relay. The relay only ever sees ciphertext.

It is chain-neutral: the app sends any request (`method` + `params`) and the wallet answers. `@windstack/vexanium` builds a full `VexaniumProvider` on top of it.

## Installation

```bash
npm install @windstack/connect
```

## Usage

### App (dApp) side

```ts
import { createPairing, restoreConnectSession } from "@windstack/connect";
import { openConnectModal } from "@windstack/connect/modal";

const session =
  (await restoreConnectSession({})) ??
  (await openConnectModal({
    pairing: createPairing({
      relayUrl: "wss://relay.example",
      metadata: { name: "My App", url: location.origin, icon: `${location.origin}/icon.png` },
      chains: ["antelope:..."],
    }),
    logo: `${location.origin}/icon.png`,
  }).session);

const result = await session.request("vex_getAccounts");
session.on("event", (name, data) => console.log(name, data));
await session.disconnect();
```

The modal is framework-free (Shadow DOM, a few kilobytes of styles), follows light/dark mode, shows a live countdown and status, and lists wallet shortcuts. Closing it cancels the pairing.

### Wallet side

```ts
import { createConnectWallet } from "@windstack/connect";

const connect = createConnectWallet({
  wallet: { name: "My Wallet", icon: "https://wallet.example/icon.png" },
  relayUrls: ["wss://relay.example"],
  storage: secureStorage,
});

const proposal = await connect.inspect(scannedText);
// proposal.metadata, proposal.chains, proposal.origin.status ("verified" | "mismatch" | "unverified")
const session = await proposal.approve(providerInfo);
session.setRequestHandler(async ({ method, params, signal }) => handleProviderRequest(method, params, signal));

for (const restored of await connect.restoreSessions()) restored.setRequestHandler(handler);
```

A handler that throws an error with a `code` property passes that code to the app (for example `4001` for a user rejection).

## Security

- X25519 key agreement, HKDF-SHA256 with a transcript salt, and a separate AES-256-GCM key for each direction.
- Every message authenticates its topic, sender, and sequence number. Replays, reordering, and reflection fail to decrypt or are refused.
- Each request carries an expiry. The wallet refuses expired requests and aborts the handler's `signal` on expiry or cancellation, so an approval can never land after the app stopped waiting.
- Request ids are deduplicated: a resent request gets the stored answer and never runs twice.
- The relay records the app's browser `Origin`. The wallet compares it with the declared URL and refuses to approve a mismatch unless explicitly overridden.
- The wallet only uses relays it was configured with, and relay URLs must use `wss:` (plain `ws:` only on loopback).

The full protocol is in [docs/windstack-connect-v1.md](../../docs/windstack-connect-v1.md).

## Runtime

ESM, Node.js 20.19 or newer, modern browsers, and React Native (pass a `webSocket` factory and a storage adapter when the globals are missing). Pure JavaScript cryptography from `@noble`, so no WebCrypto requirement.

## License

MIT License.

Created by **Gilang Ramadan**. Copyright © 2026 PT WIND KRIPTOGRAFI TEKNOLOGI.
