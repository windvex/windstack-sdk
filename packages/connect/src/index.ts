/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

export {
  type ConnectedWalletInfo,
  type ConnectStorage,
  defaultConnectStorage,
} from "./channel.js";
export { type ConnectRole, CONNECT_PROTOCOL } from "./crypto.js";
export {
  type ConnectDappOptions,
  ConnectDappSession,
  type ConnectPairing,
  createPairing,
  type PairingStatus,
  restoreConnectSession,
} from "./dapp.js";
export { CONNECT_ERROR_CODES, ConnectError, type ConnectErrorCode } from "./errors.js";
export {
  CONNECT_MAX_FRAME_BYTES,
  CONNECT_RELAY_SUBPROTOCOL,
  type DappMetadata,
  isConnectTopic,
  isPairingProposal,
  type PairingProposal,
  parseRelayClientFrame,
  parseRelayServerFrame,
  type RelayClientFrame,
  type RelayServerFrame,
  type WireMessage,
} from "./protocol.js";
export type {
  ConnectWebSocket,
  ConnectWebSocketFactory,
  RelayStatus,
} from "./relay-client.js";
export {
  CONNECT_URI_SCHEME,
  formatPairingToken,
  formatPairingUri,
  normalizeRelayUrl,
  type PairingUri,
  parsePairingToken,
  parsePairingUri,
} from "./uri.js";
export {
  checkConnectOrigin,
  type ConnectHandlerError,
  type ConnectIncomingRequest,
  type ConnectOriginCheck,
  type ConnectProposal,
  type ConnectRequestHandler,
  ConnectWallet,
  type ConnectWalletOptions,
  ConnectWalletSession,
  createConnectWallet,
} from "./wallet.js";
export {
  type ConnectWalletListing,
  connectWalletLink,
  fetchConnectWallets,
} from "./registry.js";
