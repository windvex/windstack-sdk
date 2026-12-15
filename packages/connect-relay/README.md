# @windstack/connect-relay

## Overview

`@windstack/connect-relay` is the relay server for `@windstack/connect`. It forwards encrypted messages between an app and a wallet, holds undelivered messages until the other side returns, and never sees plaintext.

## Installation

```bash
npm install @windstack/connect-relay
```

## Usage

```bash
WSC_PORT=8787 WSC_STATE_FILE=/var/lib/wsc/state.json WSC_WALLETS_FILE=/etc/wsc/wallets.json WSC_TRUST_PROXY=1 \
  npx windstack-connect-relay
```

Or embed it:

```ts
import { createConnectRelay } from "@windstack/connect-relay";

const relay = createConnectRelay({ port: 8787, stateFile: "./relay.json" });
await relay.ready;
```

Run it behind a TLS reverse proxy that forwards WebSocket upgrades. `GET /health` reports status; `GET /wallets` serves the wallet directory used by connect modals. Each entry is `{ id, name, icon, link }`, where `link` contains `{token}` or `{uri}`.

## Security

- Mailboxes are per topic and per side, acknowledged by the receiver, deduplicated by message id, and capped in count and size.
- The first app connection binds a topic to its browser `Origin`; later app connections from another origin are refused, and wallets are told the origin.
- Per-socket rate limits, per-address connection limits, 25-second WebSocket heartbeats, and expiry of unanswered pairings, idle sessions, and old messages.
- Ended topics are remembered for a week so their codes cannot be reused.
- Only set `WSC_TRUST_PROXY=1` behind a proxy that overwrites `X-Forwarded-For`.

## Runtime

Node.js 20.19 or newer. State is a single JSON file written atomically every few seconds and on shutdown.

## License

MIT License.

Created by **Gilang Ramadan**. Copyright © 2026 PT WIND KRIPTOGRAFI TEKNOLOGI.
