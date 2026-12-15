/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { base64UrlToBytes, bytesToBase64Url } from "./bytes.js";
import {
  type ConnectRole,
  type ConnectSessionKeys,
  openConnectMessage,
  sealConnectMessage,
} from "./crypto.js";
import { type WireMessage, wireMessageId } from "./protocol.js";

/** Async or sync key-value storage: localStorage, AsyncStorage, or a wallet's secure store. */
export type ConnectStorage = {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
};

export function defaultConnectStorage(): ConnectStorage | null {
  try {
    const storage = (globalThis as { localStorage?: ConnectStorage }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

/** Every message body, before encryption. `t` is authenticated inside the ciphertext. */
export type ChannelBody =
  | { t: "approve"; session: unknown; wallet: ConnectedWalletInfo; expiresAt: number }
  | { t: "reject"; reason: string }
  | { t: "req"; id: string; method: string; params?: unknown; exp: number }
  | { t: "res"; id: string; ok: true; result: unknown }
  | { t: "res"; id: string; ok: false; error: { code: string; message: string } }
  | { t: "event"; name: string; data?: unknown }
  | { t: "end"; reason: string };

export type ConnectedWalletInfo = Readonly<{ name: string; icon?: string; url?: string }>;

export type ChannelSnapshot = Readonly<{
  topic: string;
  role: ConnectRole;
  send: string;
  receive: string;
  sendSeq: number;
  receiveSeq: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseBody(text: string): ChannelBody | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.t !== "string") return null;
  switch (value.t) {
    case "approve":
      return isRecord(value.wallet) &&
        typeof value.wallet.name === "string" &&
        typeof value.expiresAt === "number"
        ? (value as ChannelBody)
        : null;
    case "reject":
    case "end":
      return typeof value.reason === "string" ? (value as ChannelBody) : null;
    case "req":
      return typeof value.id === "string" &&
        value.id.length <= 64 &&
        typeof value.method === "string" &&
        value.method.length <= 128 &&
        typeof value.exp === "number"
        ? (value as ChannelBody)
        : null;
    case "res":
      if (typeof value.id !== "string") return null;
      if (value.ok === true) return value as ChannelBody;
      return value.ok === false &&
        isRecord(value.error) &&
        typeof value.error.code === "string" &&
        typeof value.error.message === "string"
        ? (value as ChannelBody)
        : null;
    case "event":
      return typeof value.name === "string" && value.name.length <= 64
        ? (value as ChannelBody)
        : null;
    default:
      return null;
  }
}

/**
 * The encrypted, ordered channel of one session.
 *
 * Each direction has its own key and a strictly increasing sequence number
 * that is authenticated with the ciphertext. A message that is replayed,
 * reordered into the past, reflected back, or moved to another session fails
 * to open and is dropped.
 */
export class SecureChannel {
  readonly topic: string;
  readonly role: ConnectRole;
  private readonly keys: ConnectSessionKeys;
  private sendSeq: number;
  private receiveSeq: number;

  constructor(input: {
    topic: string;
    role: ConnectRole;
    keys: ConnectSessionKeys;
    sendSeq?: number;
    receiveSeq?: number;
  }) {
    this.topic = input.topic;
    this.role = input.role;
    this.keys = input.keys;
    this.sendSeq = input.sendSeq ?? 0;
    this.receiveSeq = input.receiveSeq ?? 0;
  }

  static restore(snapshot: ChannelSnapshot): SecureChannel {
    return new SecureChannel({
      topic: snapshot.topic,
      role: snapshot.role,
      keys: { send: base64UrlToBytes(snapshot.send), receive: base64UrlToBytes(snapshot.receive) },
      sendSeq: snapshot.sendSeq,
      receiveSeq: snapshot.receiveSeq,
    });
  }

  snapshot(): ChannelSnapshot {
    return {
      topic: this.topic,
      role: this.role,
      send: bytesToBase64Url(this.keys.send),
      receive: bytesToBase64Url(this.keys.receive),
      sendSeq: this.sendSeq,
      receiveSeq: this.receiveSeq,
    };
  }

  seal(body: ChannelBody, pub?: string): WireMessage {
    this.sendSeq += 1;
    const seq = this.sendSeq;
    const sealed = sealConnectMessage(
      this.keys.send,
      this.topic,
      this.role,
      seq,
      JSON.stringify(body),
    );
    return {
      id: wireMessageId(this.role, seq),
      from: this.role,
      seq,
      ...sealed,
      ...(pub ? { pub } : {}),
    };
  }

  /** Opens a peer message, or returns null for anything that is not the next valid one. */
  open(msg: WireMessage): ChannelBody | null {
    const peer: ConnectRole = this.role === "dapp" ? "wallet" : "dapp";
    if (msg.from !== peer || msg.seq <= this.receiveSeq) return null;
    const text = openConnectMessage(this.keys.receive, this.topic, peer, msg.seq, msg);
    const body = text === null ? null : parseBody(text);
    if (!body) return null;
    this.receiveSeq = msg.seq;
    return body;
  }
}
