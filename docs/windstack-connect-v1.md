# WindStack Connect v1

## Overview

WindStack Connect (`wsc1`) links an app to a wallet on another device through an untrusted relay. This document is the wire contract implemented by `@windstack/connect` and `@windstack/connect-relay`. Wallets in other languages implement it to interoperate.

## Pairing link

```
wsc:<topic>?pub=<dappPublicKey>&relay=<relayUrl>
```

- `topic`: 32 random bytes, lowercase hex (64 characters).
- `pub`: the app's X25519 public key, base64url without padding (43 characters).
- `relay`: `wss:` URL (`ws:` only for loopback), no credentials or fragment.

The compact code is base64url(`topic` ‖ `pub`), 86 characters, used with a relay the wallet already knows (for example in a Telegram `startapp` parameter).

## Keys

Both sides compute `shared = X25519(own secret, peer public)` and reject an all-zero result.

```
salt = SHA-256("wsc1" ‖ topic ‖ dappPub ‖ walletPub)
kDW  = HKDF-SHA256(shared, salt, "wsc1 dapp->wallet", 32)
kWD  = HKDF-SHA256(shared, salt, "wsc1 wallet->dapp", 32)
```

The app sends with `kDW` and receives with `kWD`; the wallet does the reverse.

## Messages

```json
{ "id": "dapp:7", "from": "dapp", "seq": 7, "n": "<12-byte nonce, b64url>", "c": "<ciphertext, b64url>" }
```

- AES-256-GCM, random 12-byte nonce, additional data `wsc1|<topic>|<from>|<seq>`.
- `seq` starts at 1 and strictly increases per sender. A receiver drops any message whose `seq` is not above the last one it accepted.
- `id` is `<from>:<seq>`. The wallet's first message also carries `pub`, its public key. The app keeps the derived keys only if that message authenticates.

Decrypted bodies (`t` is the type):

| `t` | Fields | Direction |
| --- | --- | --- |
| `approve` | `session`, `wallet {name, icon?, url?}`, `expiresAt` | wallet → app |
| `reject` | `reason` | wallet → app |
| `req` | `id`, `method`, `params?`, `exp` (ms epoch) | app → wallet |
| `res` | `id`, `ok: true`, `result` / `ok: false`, `error {code, message}` | wallet → app |
| `event` | `name`, `data?` (`cancel` with `{id}` aborts a request) | both |
| `end` | `reason` | both |

A wallet must not start a request after `exp`, must abort it when `exp` passes, and must answer a repeated `id` with the stored answer without running it again.

## Relay frames

The WebSocket subprotocol is `wsc.v1`, with JSON text frames of at most 512 KiB.

Client → relay: `join {topic, role, proposal?}`, `send {topic, msg}`, `ack {topic, id}`, `leave {topic, end?}`.

Relay → client: `joined {topic, peerOnline, proposal?, dappOrigin?}`, `msg {topic, msg}`, `sent {topic, id}`, `presence {topic, role, online}`, `ended {topic}`, `error {topic?, code, message}`.

- Only an app can create a topic, by joining with a `proposal` (`metadata {name, url, icon?, description?}`, `chains`, `expiresAt`).
- The relay stores each message until the receiver acknowledges it, redelivers on reconnect, and stores a given `id` only once.
- The first app connection binds the topic to its HTTP `Origin`. The wallet receives it as `dappOrigin` and compares it with `metadata.url`.
- `leave` with `end: true` ends the topic for both sides permanently.

## License

MIT License.

Created by **Gilang Ramadan**. Copyright © 2026 PT WIND KRIPTOGRAFI TEKNOLOGI.
