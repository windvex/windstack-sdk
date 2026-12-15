/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import type { ConnectRole } from "./crypto.js";
import {
  CONNECT_RELAY_SUBPROTOCOL,
  type PairingProposal,
  parseRelayServerFrame,
  type RelayClientFrame,
  type RelayServerFrame,
  type WireMessage,
} from "./protocol.js";
import { normalizeRelayUrl } from "./uri.js";

/** Minimal WebSocket surface, so browsers, React Native, and Node 22+ all work unchanged. */
export type ConnectWebSocket = {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

export type ConnectWebSocketFactory = (url: string, protocol: string) => ConnectWebSocket;

export type RelayStatus = "connecting" | "open" | "offline" | "closed";

const OPEN = 1;
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const;

function defaultWebSocketFactory(): ConnectWebSocketFactory {
  const Ctor = (
    globalThis as { WebSocket?: new (url: string, protocol: string) => ConnectWebSocket }
  ).WebSocket;
  if (!Ctor) {
    throw new TypeError("No WebSocket implementation is available; pass `webSocket` explicitly.");
  }
  return (url, protocol) => new Ctor(url, protocol);
}

type JoinedTopic = { role: ConnectRole; proposal?: PairingProposal };

/**
 * One relay connection shared by every topic of a client.
 *
 * - Reconnects for as long as it is open, with capped backoff, and at once
 *   when the network returns or the page becomes visible again.
 * - Rejoins every topic after a reconnect; the relay then redelivers any
 *   message that was not acknowledged.
 * - Keeps each outbound message until the relay confirms it stored it, and
 *   resends unconfirmed messages after a reconnect. The relay drops
 *   duplicates by message id, so a resend is never delivered twice.
 */
export class RelayConnection {
  readonly url: string;
  private readonly factory: ConnectWebSocketFactory;
  private socket: ConnectWebSocket | null = null;
  private status: RelayStatus = "offline";
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly topics = new Map<string, JoinedTopic>();
  private readonly unconfirmed = new Map<string, { topic: string; msg: WireMessage }>();
  private readonly listeners = new Set<(frame: RelayServerFrame) => void>();
  private readonly statusListeners = new Set<(status: RelayStatus) => void>();
  private readonly detachEnvironment: () => void;

  constructor(url: string, options: { webSocket?: ConnectWebSocketFactory } = {}) {
    this.url = normalizeRelayUrl(url);
    this.factory = options.webSocket ?? defaultWebSocketFactory();
    this.detachEnvironment = this.attachEnvironment();
    this.open();
  }

  get currentStatus(): RelayStatus {
    return this.status;
  }

  onFrame(listener: (frame: RelayServerFrame) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatus(listener: (status: RelayStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  join(topic: string, role: ConnectRole, proposal?: PairingProposal) {
    this.topics.set(topic, { role, proposal });
    this.write({ op: "join", topic, role, proposal });
  }

  leave(topic: string, end = false) {
    this.topics.delete(topic);
    for (const [key, entry] of this.unconfirmed)
      if (entry.topic === topic) this.unconfirmed.delete(key);
    this.write({ op: "leave", topic, end });
  }

  send(topic: string, msg: WireMessage) {
    this.unconfirmed.set(`${topic}/${msg.id}`, { topic, msg });
    this.write({ op: "send", topic, msg });
  }

  ack(topic: string, id: string) {
    this.write({ op: "ack", topic, id });
  }

  /** Skip the remaining backoff, for example when the app returns to the foreground. */
  reconnectNow() {
    if (this.closed || this.status === "open" || this.status === "connecting") return;
    this.attempt = 0;
    this.clearTimer();
    this.open();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.detachEnvironment();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = null;
      // Keep no-op handlers: closing a socket that is still connecting reports an
      // error afterwards, and Node's ws throws an unhandled one.
      socket.onerror = socket.onclose = () => undefined;
      try {
        socket.close(1000, "closed");
      } catch {
        // Already closing.
      }
    }
    this.setStatus("closed");
    this.listeners.clear();
    this.statusListeners.clear();
  }

  private open() {
    if (this.closed) return;
    this.setStatus("connecting");
    let socket: ConnectWebSocket;
    try {
      socket = this.factory(this.url, CONNECT_RELAY_SUBPROTOCOL);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.attempt = 0;
      this.setStatus("open");
      for (const [topic, joined] of this.topics) {
        this.write({ op: "join", topic, role: joined.role, proposal: joined.proposal });
      }
      for (const { topic, msg } of this.unconfirmed.values())
        this.write({ op: "send", topic, msg });
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== "string") return;
      const frame = parseRelayServerFrame(event.data);
      if (!frame) return;
      if (frame.op === "sent") this.unconfirmed.delete(`${frame.topic}/${frame.id}`);
      for (const listener of this.listeners) listener(frame);
    };
    socket.onerror = () => undefined;
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.closed) return;
    this.setStatus("offline");
    this.clearTimer();
    const base = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt += 1;
    // ±20% jitter so many clients do not reconnect in lockstep after a relay restart.
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open();
    }, delay);
  }

  private write(frame: RelayClientFrame) {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return;
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      // The close handler reconnects and replays joins and unconfirmed sends.
    }
  }

  private setStatus(status: RelayStatus) {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private attachEnvironment(): () => void {
    const target = globalThis as {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
      document?: { visibilityState?: string };
    };
    if (typeof target.addEventListener !== "function") return () => undefined;
    const wake = () => {
      if (target.document?.visibilityState === "hidden") return;
      this.reconnectNow();
    };
    target.addEventListener("online", wake);
    target.addEventListener("visibilitychange", wake);
    target.addEventListener("pageshow", wake);
    return () => {
      target.removeEventListener?.("online", wake);
      target.removeEventListener?.("visibilitychange", wake);
      target.removeEventListener?.("pageshow", wake);
    };
  }
}
