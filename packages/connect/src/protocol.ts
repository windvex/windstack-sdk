/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import type { ConnectRole } from "./crypto.js";

/** Relay wire version, sent as the WebSocket subprotocol. */
export const CONNECT_RELAY_SUBPROTOCOL = "wsc.v1";
export const CONNECT_MAX_FRAME_BYTES = 512 * 1024;
export const CONNECT_TOPIC_RE = /^[0-9a-f]{64}$/u;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/u;
const MAX_SEQ = Number.MAX_SAFE_INTEGER;

export type DappMetadata = Readonly<{ name: string; url: string; icon?: string }>;

/** Public pairing details the dApp publishes beside the QR. Display data only. */
export type PairingProposal = Readonly<{
  metadata: DappMetadata;
  chains: readonly string[];
  expiresAt: number;
}>;

/** One end-to-end encrypted message. The relay routes it by topic and never reads it. */
export type WireMessage = Readonly<{
  id: string;
  from: ConnectRole;
  seq: number;
  n: string;
  c: string;
  /** Wallet's X25519 public key, carried only on the pairing answer. */
  pub?: string;
}>;

export type RelayClientFrame =
  | { op: "join"; topic: string; role: ConnectRole; proposal?: PairingProposal }
  | { op: "send"; topic: string; msg: WireMessage }
  | { op: "ack"; topic: string; id: string }
  | { op: "leave"; topic: string; end?: boolean };

export type RelayServerFrame =
  | {
      op: "joined";
      topic: string;
      peerOnline: boolean;
      proposal?: PairingProposal;
      /** Browser Origin of the dApp socket, attested by the relay; null when none was sent. */
      dappOrigin?: string | null;
    }
  | { op: "msg"; topic: string; msg: WireMessage }
  | { op: "sent"; topic: string; id: string }
  | { op: "presence"; topic: string; role: ConnectRole; online: boolean }
  | { op: "ended"; topic: string }
  | { op: "error"; topic?: string; code: string; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isRole(value: unknown): value is ConnectRole {
  return value === "dapp" || value === "wallet";
}

export function isConnectTopic(value: unknown): value is string {
  return typeof value === "string" && CONNECT_TOPIC_RE.test(value);
}

export function wireMessageId(from: ConnectRole, seq: number) {
  return `${from}:${seq}`;
}

export function isWireMessage(value: unknown): value is WireMessage {
  if (!isRecord(value) || !isRole(value.from)) return false;
  const seq = value.seq;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1 || seq > MAX_SEQ) return false;
  if (value.id !== wireMessageId(value.from, seq)) return false;
  if (typeof value.n !== "string" || !BASE64URL_RE.test(value.n) || value.n.length !== 16) {
    return false;
  }
  if (typeof value.c !== "string" || !BASE64URL_RE.test(value.c) || value.c.length < 22) {
    return false;
  }
  if (value.pub !== undefined) {
    if (value.from !== "wallet" || typeof value.pub !== "string" || value.pub.length !== 43) {
      return false;
    }
    if (!BASE64URL_RE.test(value.pub)) return false;
  }
  return true;
}

function isHttpsUrl(value: unknown, allowEmpty = false) {
  if (allowEmpty && (value === undefined || value === "")) return true;
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

export function isPairingProposal(value: unknown): value is PairingProposal {
  if (!isRecord(value) || !isRecord(value.metadata)) return false;
  const { metadata } = value;
  if (typeof metadata.name !== "string" || !metadata.name.trim() || metadata.name.length > 80) {
    return false;
  }
  if (!isHttpsUrl(metadata.url) || !isHttpsUrl(metadata.icon, true)) return false;
  if (!Array.isArray(value.chains) || value.chains.length < 1 || value.chains.length > 8) {
    return false;
  }
  if (
    !value.chains.every((chain) => typeof chain === "string" && /^[\w:.-]{1,128}$/u.test(chain))
  ) {
    return false;
  }
  return typeof value.expiresAt === "number" && Number.isSafeInteger(value.expiresAt);
}

export function parseRelayClientFrame(raw: string): RelayClientFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isConnectTopic(value.topic)) return null;
  switch (value.op) {
    case "join":
      if (!isRole(value.role)) return null;
      if (
        value.proposal !== undefined &&
        (value.role !== "dapp" || !isPairingProposal(value.proposal))
      ) {
        return null;
      }
      return { op: "join", topic: value.topic, role: value.role, proposal: value.proposal };
    case "send":
      return isWireMessage(value.msg) ? { op: "send", topic: value.topic, msg: value.msg } : null;
    case "ack":
      return typeof value.id === "string" && value.id.length <= 32
        ? { op: "ack", topic: value.topic, id: value.id }
        : null;
    case "leave":
      return { op: "leave", topic: value.topic, end: value.end === true };
    default:
      return null;
  }
}

export function parseRelayServerFrame(raw: string): RelayServerFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (value.op === "error") {
    return typeof value.code === "string" && typeof value.message === "string"
      ? {
          op: "error",
          topic: isConnectTopic(value.topic) ? value.topic : undefined,
          code: value.code,
          message: value.message,
        }
      : null;
  }
  if (!isConnectTopic(value.topic)) return null;
  switch (value.op) {
    case "joined": {
      if (typeof value.peerOnline !== "boolean") return null;
      if (value.proposal !== undefined && !isPairingProposal(value.proposal)) return null;
      const origin = value.dappOrigin;
      if (origin !== undefined && origin !== null && typeof origin !== "string") return null;
      return {
        op: "joined",
        topic: value.topic,
        peerOnline: value.peerOnline,
        proposal: value.proposal,
        dappOrigin: origin,
      };
    }
    case "msg":
      return isWireMessage(value.msg) ? { op: "msg", topic: value.topic, msg: value.msg } : null;
    case "sent":
      return typeof value.id === "string" ? { op: "sent", topic: value.topic, id: value.id } : null;
    case "presence":
      return isRole(value.role) && typeof value.online === "boolean"
        ? { op: "presence", topic: value.topic, role: value.role, online: value.online }
        : null;
    case "ended":
      return { op: "ended", topic: value.topic };
    default:
      return null;
  }
}
