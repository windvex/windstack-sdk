# Changelog

## Overview

Release history for the WindStack package set.

### 2.5.0 — 2026-12-15

- Added `@windstack/connect`: end-to-end encrypted pairing between an app and a wallet on another device, with per-direction keys, authenticated sequence numbers, request expiry, request deduplication, cancellation, relay-attested app origin, and session restore after reloads.
- Added a framework-free QR connect modal (`@windstack/connect/modal`) with light/dark themes, live status, a countdown, and wallet shortcuts from the relay directory.
- Added `@windstack/connect-relay`, a self-hostable relay with acknowledged offline mailboxes, persistence across restarts, origin binding, rate limits, and a wallet directory.
- Added `connectVexaniumWallet()`, which uses an in-page wallet when present, restores a saved connection, or shows the QR modal, and returns a standard `VexaniumProvider`.
- Added the `wispra` preset to `@windstack/vexanium` for the Wispra AMM on VEX EVM: contract, token and farm addresses, live pool reads and exact-input quotes with the on-chain fee math, and calldata builders for swaps, approvals and farm stake, withdraw and claim.

### 2.4.0 — 2026-09-27

- Added framework-neutral Wisp connector APIs for injected, embedded, and Telegram wallet sessions.
- Added canonical Wisp identity, provider metadata, browser navigation, embedded bootstrap, and launch/deep-link helpers.
- Added generic provider-author and lifecycle primitives for Vexanium wallets without requiring Wisp source code.
- Added a non-persisted Telegram connection handoff proof so application backends can verify wallet-authenticated login without reimplementing the client transport.
- Made connector teardown cancel active Telegram handoffs and suppress late state publication after application unmount.
- Made provider account, chain, disconnect, and Telegram session lifecycle events invalidate stale connector snapshots and persisted pointers, including in-flight Telegram writes after invalidation.

### 2.3.4 — 2026-09-21

- Reissued the EVM frame bridge so the public npm package exposes both `createEvmFrameHost` and `createEvmFrameProvider` together with their TypeScript declarations.
- Strengthened the packed-release consumer audit to verify the EVM frame host/provider runtime exports and declaration exports before publication.

### 2.3.3 — 2026-09-21

- Added a cross-origin EIP-1193 frame provider and wallet-host bridge for embedded DApps.
- Added EIP-6963 announcement support for embedded providers with exact wallet-host and DApp-origin binding.
- Added host-to-DApp EVM provider events and structured provider error propagation across the frame boundary.
- Added regression coverage for embedded EVM discovery, requests, events, provider errors, and teardown.

### 2.3.2 — 2026-09-21

- Changed Vexanium resource exhaustion into structured preflight results with CPU, NET, and RAM requirements, deficits, and certainty.
- Added VEX stake estimates for CPU and NET based on current account stake and live resource capacity, including a suggested safety margin.
- Added live RAM-market quotes for required bytes through `quoteRam()`.
- Added native contract-deployment RAM sizing for `setcode` and `setabi`, allowing RAM requirements to remain visible when CPU or NET stops execution first.
- Kept non-resource compute failures as typed `VexaniumProviderError` failures.

### 2.3.1 — 2026-09-21

- Fixed Vexanium resource estimation failures so dry-runs without an execution receipt surface the node exception instead of a receipt parser error.
- Preserved failed compute responses and node exceptions in `VexaniumProviderError.data` for application diagnostics.
- Added regression coverage for failed `compute_transaction` responses with a null receipt.

### 2.3.0 — 2026-09-21

- Added Vexanium transaction resource estimation through `estimateResources()`, using Antelope `compute_transaction` to execute transactions without broadcasting state changes.
- Added typed CPU, NET, and RAM account snapshots through `AccountClient.resources()` and direct sufficiency checks through `checkResources()`.
- Added `RpcClient.computeTransaction()` and normalized transaction resource usage with CPU microseconds, NET words and bytes, and RAM deltas grouped by account.
- Added coverage for resource computation payloads, account resource checks, and structured VEX transfer estimates.

### 2.2.0 — 2026-09-12

- Added wallet-authoritative cold session restore through VexaniumProvider `1.1.0` and the explicit non-interactive `vex_restoreSession` method.
- Persisted opaque wallet session identifiers through `@windstack/session` login, restore, logout, stale-session cleanup, and identity/session mismatch guards.
- Updated `@windstack/wallet-plugin-wisp` so restored signing and disconnect use the authoritative wallet session identifier across recreated application runtimes.
- Added `createWispTelegramTransport()` to `@windstack/wallet-plugin-wisp` for Telegram DApp connection, cold restore, VSR signing, transactions, disconnect, and Telegram return navigation through one reusable transport.
- Made persisted Telegram session data a restore pointer rather than a live connection: `connected()`, `getSessionId()`, accounts, signing, and transactions require a session validated in the current runtime, while startup restore remains non-interactive.
- Added typed `WispTelegramAlreadyConnectedError`, `WispTelegramNotConnectedError`, and `WispTelegramRestoreRequiredError` exports so consumers can handle connection state explicitly without parsing error strings.
- Aligned Telegram disconnect with wallet-connection lifecycle semantics by clearing live local connection state and requesting authoritative wallet-side revocation with the captured opaque session pointer.
- Bound Telegram signing requests to the restored wallet session, exact DApp origin, Vexanium chain, account, and permission while keeping persisted DApp state limited to an opaque session pointer and public account metadata.
- Added optional `telegramReturnUrl` transport policy for Telegram Mini Apps. It accepts only credential-free `https://t.me/` targets and remains separate from DApp identity and session authorization.
- Added multi-action Telegram transaction handling that resolves all actions into one canonical VSR and opens exactly one wallet handoff, preserving one review, one signature flow, and one broadcast.
- Added regression coverage for recreated-client restore, revoked-session cleanup, unrestored pointers, duplicate connect rejection, cold-start signing guards, Telegram return targets, and one-handoff multi-action transactions across the supported Node.js compatibility matrix.

### 2.1.1 — 2026-09-11

- Made signing-request action resolution deterministic in wire order so failures identify the exact contract action and position.
- Added WindSwap liquidity regression coverage for one VSR containing `swapv2.wind::opendepo`, VEX transfer, and WIND transfer actions.
- Added single-action `swapv2.wind::withdraw` regression coverage and deterministic ABI-resolution failure assertions.

### 2.1.0 — 2026-09-10

- Added canonical transaction deserialization with size and count limits plus canonical round-trip verification.
- Preserved structured transactions through Vexanium wallet signing so complete multi-action transactions can be reviewed before approval.
- Added structured transaction and serialized context-free-data fields to exact signing with byte-for-byte consistency checks.
- Added high-level Vexanium transaction APIs for ABI-aware action construction, wallet authorization, TAPOS preparation, signing, and optional broadcast.
- Updated client-bound VSR creation to use the configured Vexanium RPC and ABI cache.
- Added VSR action inspection and ABI-aware decoding for single-action, multi-action, and full-transaction requests.
- Added ABI request deduplication for concurrent action resolution and shared ABI caching.
- Restricted Vexanium-facing signing-request and exact-signing operations to VSR and the configured Vexanium chain.
- Updated signing-request revision selection to use the minimum compatible protocol revision for each request.
- Strengthened provider capability negotiation, chain and session validation, malformed transaction handling, and wallet response validation.

### 2.0.0 — 2026-09-07

- Added application-neutral APIs across the WindStack package set.
- Added exact decimal, basis-point, constant-product, multi-hop, and proportional liquidity math.
- Added exact extended-asset parsing, token identity, and checked precision conversion.
- Corrected asset validation to enforce Antelope's `±(2^62−1)` amount range.
- Added legacy `VEX` public-key parsing/output and required-key equivalence with supported modern and legacy K1 encodings.
- Added public TAPOS extraction and transaction ID calculation.
- Added endpoint chain verification, strict RPC response checks, Spring transaction status, and Hyperion fallback.
- Added keosd HTTP signing and a Node-only Unix-socket transport.
- Added generic EVM address and chain helpers plus a chain-verified JSON-RPC client.
- Added VEX EVM reserved native bridge address and calldata decoding utilities.
- Added `vex.evm::evmtx` v1/v3 and `vex.evm::pushtx` action decoding with exact uint64 fields.
- Removed the lossy `assetToNumber` API. Use `formatDecimal` or bigint units instead.
- Moved the Vexanium Antelope preset to `@windstack/vexanium/antelope`; use `createVexaniumAntelopeClient` for the chain-bound Antelope client.
- Added generic `ProviderRpcError`, `ProviderLike`, `ChainScope`, and `ProviderSession` APIs.
- Moved VEX EVM chain metadata to `@windstack/vexanium`.
- Consolidated Vexanium asset handling around exact primitives from `@windstack/abi` and typed history responses from `@windstack/rpc`.
- Updated EIP-6963 wallet selection so a wallet is preferred only when `preferredRdns` is explicitly supplied.

## License

MIT License.

Created by **Gilang Ramadan**. Copyright © 2026 PT WIND KRIPTOGRAFI TEKNOLOGI.
