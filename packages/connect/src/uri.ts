/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  concatBytes,
  hexToBytes,
} from "./bytes.js";
import { CONNECT_ERROR_CODES, ConnectError } from "./errors.js";
import { isConnectTopic } from "./protocol.js";

export const CONNECT_URI_SCHEME = "wsc:";
const TOKEN_RE = /^[A-Za-z0-9_-]{86}$/u;

export type PairingUri = Readonly<{
  topic: string;
  /** The dApp's X25519 public key. It reaches the wallet only through the QR or link. */
  dappPublicKey: Uint8Array;
  relayUrl: string;
}>;

function invalid(message: string): never {
  throw new ConnectError(CONNECT_ERROR_CODES.INVALID_URI, message);
}

/** Relay URLs must be wss://. Plain ws:// is accepted only for a loopback relay. */
export function normalizeRelayUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConnectError(CONNECT_ERROR_CODES.INVALID_RELAY, "Relay URL is not a valid URL");
  }
  const loopback =
    url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "wss:" && !(url.protocol === "ws:" && loopback)) {
    throw new ConnectError(CONNECT_ERROR_CODES.INVALID_RELAY, "Relay URL must use wss://");
  }
  if (url.username || url.password || url.hash) {
    throw new ConnectError(
      CONNECT_ERROR_CODES.INVALID_RELAY,
      "Relay URL must not carry credentials or a fragment",
    );
  }
  return url.href.replace(/\/$/u, "");
}

export function formatPairingUri(uri: PairingUri): string {
  const query = new URLSearchParams({
    pub: bytesToBase64Url(uri.dappPublicKey),
    relay: normalizeRelayUrl(uri.relayUrl),
  });
  return `${CONNECT_URI_SCHEME}${uri.topic}?${query}`;
}

export function parsePairingUri(raw: string): PairingUri {
  const value = String(raw || "").trim();
  if (!value.toLowerCase().startsWith(CONNECT_URI_SCHEME)) invalid("Not a WindStack Connect link");
  const body = value.slice(CONNECT_URI_SCHEME.length);
  const [topic, query = ""] = body.split("?", 2);
  if (!isConnectTopic(topic)) invalid("Connect link has an invalid topic");
  const params = new URLSearchParams(query);
  const pub = params.get("pub") || "";
  const relay = params.get("relay") || "";
  let dappPublicKey: Uint8Array;
  try {
    dappPublicKey = base64UrlToBytes(pub);
  } catch {
    invalid("Connect link has an invalid key");
  }
  if (dappPublicKey.length !== 32) invalid("Connect link has an invalid key");
  return { topic, dappPublicKey, relayUrl: normalizeRelayUrl(relay) };
}

/**
 * Compact 86-character form for deep links with tight length or charset
 * limits. It omits the relay: the wallet uses its own configured relay.
 */
export function formatPairingToken(uri: Pick<PairingUri, "topic" | "dappPublicKey">): string {
  return bytesToBase64Url(concatBytes(hexToBytes(uri.topic), uri.dappPublicKey));
}

export function parsePairingToken(token: string, relayUrl: string): PairingUri {
  if (!TOKEN_RE.test(token)) invalid("Connect code is invalid");
  const bytes = base64UrlToBytes(token);
  if (bytes.length !== 64) invalid("Connect code is invalid");
  return {
    topic: bytesToHex(bytes.subarray(0, 32)),
    dappPublicKey: bytes.slice(32),
    relayUrl: normalizeRelayUrl(relayUrl),
  };
}
