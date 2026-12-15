/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";

import { base64UrlToBytes, bytesToBase64Url, concatBytes, fromUtf8, utf8 } from "./bytes.js";
import { CONNECT_ERROR_CODES, ConnectError } from "./errors.js";

/** Protocol label bound into every derived key and every ciphertext. */
export const CONNECT_PROTOCOL = "wsc1";

export type ConnectRole = "dapp" | "wallet";

export type ConnectKeyPair = Readonly<{ secretKey: Uint8Array; publicKey: Uint8Array }>;

/** One key per direction: a ciphertext can never be reflected back to its sender. */
export type ConnectSessionKeys = Readonly<{ send: Uint8Array; receive: Uint8Array }>;

export type SealedMessage = Readonly<{ n: string; c: string }>;

export function generateConnectKeyPair(): ConnectKeyPair {
  const secretKey = x25519.utils.randomSecretKey();
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

export function randomTopic(): Uint8Array {
  return randomBytes(32);
}

export function randomId(): string {
  return bytesToBase64Url(randomBytes(16));
}

/**
 * X25519 ECDH, then HKDF-SHA256 with the whole pairing transcript (topic and
 * both public keys) as salt, and the direction as info.
 */
export function deriveConnectSessionKeys(input: {
  role: ConnectRole;
  secretKey: Uint8Array;
  topic: Uint8Array;
  dappPublicKey: Uint8Array;
  walletPublicKey: Uint8Array;
}): ConnectSessionKeys {
  const peer = input.role === "dapp" ? input.walletPublicKey : input.dappPublicKey;
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(input.secretKey, peer);
  } catch (cause) {
    throw new ConnectError(CONNECT_ERROR_CODES.PROTOCOL, "Invalid peer public key", { cause });
  }
  if (shared.every((byte) => byte === 0)) {
    throw new ConnectError(CONNECT_ERROR_CODES.PROTOCOL, "Invalid peer public key");
  }
  const salt = sha256(
    concatBytes(utf8(CONNECT_PROTOCOL), input.topic, input.dappPublicKey, input.walletPublicKey),
  );
  const dappToWallet = hkdf(sha256, shared, salt, utf8(`${CONNECT_PROTOCOL} dapp->wallet`), 32);
  const walletToDapp = hkdf(sha256, shared, salt, utf8(`${CONNECT_PROTOCOL} wallet->dapp`), 32);
  return input.role === "dapp"
    ? { send: dappToWallet, receive: walletToDapp }
    : { send: walletToDapp, receive: dappToWallet };
}

/** Topic, sender, and sequence are authenticated, so a ciphertext only opens in its exact slot. */
function associatedData(topic: string, from: ConnectRole, seq: number) {
  return utf8(`${CONNECT_PROTOCOL}|${topic}|${from}|${seq}`);
}

export function sealConnectMessage(
  key: Uint8Array,
  topic: string,
  from: ConnectRole,
  seq: number,
  plaintext: string,
): SealedMessage {
  const nonce = randomBytes(12);
  const ciphertext = gcm(key, nonce, associatedData(topic, from, seq)).encrypt(utf8(plaintext));
  return { n: bytesToBase64Url(nonce), c: bytesToBase64Url(ciphertext) };
}

/** Returns null for anything that does not authenticate; callers drop it silently. */
export function openConnectMessage(
  key: Uint8Array,
  topic: string,
  from: ConnectRole,
  seq: number,
  sealed: SealedMessage,
): string | null {
  try {
    const nonce = base64UrlToBytes(sealed.n);
    if (nonce.length !== 12) return null;
    const plaintext = gcm(key, nonce, associatedData(topic, from, seq)).decrypt(
      base64UrlToBytes(sealed.c),
    );
    return fromUtf8(plaintext);
  } catch {
    return null;
  }
}
