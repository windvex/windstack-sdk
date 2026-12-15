/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  CONNECT_MAX_FRAME_BYTES,
  CONNECT_RELAY_SUBPROTOCOL,
  type ConnectRole,
  type PairingProposal,
  parseRelayClientFrame,
  type RelayServerFrame,
  type WireMessage,
} from "@windstack/connect";
import { type WebSocket, WebSocketServer } from "ws";

export type ConnectRelayOptions = Readonly<{
  port?: number;
  host?: string;
  /** JSON file the relay keeps its state in, so a restart loses nothing. */
  stateFile?: string;
  /** Wallet directory served at GET /wallets for connect modals. */
  wallets?: unknown;
  /** Read the client address from X-Forwarded-For (only behind a trusted proxy). */
  trustProxy?: boolean;
  limits?: Partial<RelayLimits>;
}>;

export type RelayLimits = Readonly<{
  maxTopics: number;
  maxTopicsPerSocket: number;
  maxSocketsPerAddress: number;
  maxQueuedPerRole: number;
  maxQueuedBytesPerTopic: number;
  framesPerWindow: number;
  windowMs: number;
  /** How long an unanswered pairing is kept after it expires. */
  pairingGraceMs: number;
  /** Idle time after which a session topic is forgotten. */
  idleTopicMs: number;
  /** How long an ended topic is remembered, so its code cannot be reused. */
  tombstoneMs: number;
  /** Age after which an undelivered message is dropped. */
  messageTtlMs: number;
}>;

const DEFAULT_LIMITS: RelayLimits = {
  maxTopics: 200_000,
  maxTopicsPerSocket: 64,
  maxSocketsPerAddress: 64,
  maxQueuedPerRole: 128,
  maxQueuedBytesPerTopic: 8 * 1024 * 1024,
  framesPerWindow: 120,
  windowMs: 10_000,
  pairingGraceMs: 60 * 60_000,
  idleTopicMs: 30 * 24 * 60 * 60_000,
  tombstoneMs: 7 * 24 * 60 * 60_000,
  messageTtlMs: 7 * 24 * 60 * 60_000,
};

type Queued = { msg: WireMessage; bytes: number; at: number };

type TopicState = {
  /** undefined until a dApp joins; null when the dApp sent no browser Origin. */
  dappOrigin?: string | null;
  proposal?: PairingProposal;
  paired: boolean;
  /** Messages waiting for each role. */
  queue: Record<ConnectRole, Queued[]>;
  /** Recent message ids, so a resend after a reconnect is stored once. */
  seen: string[];
  ended?: number;
  touched: number;
};

type Client = {
  socket: WebSocket;
  address: string;
  origin: string | null;
  topics: Map<string, ConnectRole>;
  frames: number;
  windowStart: number;
  alive: boolean;
};

function other(role: ConnectRole): ConnectRole {
  return role === "dapp" ? "wallet" : "dapp";
}

function headerValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export type ConnectRelay = Readonly<{
  server: Server;
  /** Resolves with the bound port once listening. */
  ready: Promise<number>;
  stats(): { topics: number; clients: number };
  close(): Promise<void>;
}>;

export function createConnectRelay(options: ConnectRelayOptions = {}): ConnectRelay {
  const limits: RelayLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const topics = new Map<string, TopicState>();
  const members = new Map<string, Record<ConnectRole, Set<Client>>>();
  const clients = new Set<Client>();
  const perAddress = new Map<string, number>();
  let dirty = false;
  let saving: Promise<void> | null = null;

  if (options.stateFile) {
    try {
      const saved = JSON.parse(readFileSync(options.stateFile, "utf8")) as Record<
        string,
        TopicState
      >;
      for (const [topic, state] of Object.entries(saved)) topics.set(topic, state);
    } catch {
      // No saved state yet.
    }
  }

  const walletsBody = JSON.stringify(options.wallets ?? []);

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url || "/", "http://relay").pathname;
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("cache-control", "no-store");
    if (request.method === "GET" && path === "/health") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "ok", topics: topics.size, clients: clients.size }));
      return;
    }
    if (request.method === "GET" && path === "/wallets") {
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "public, max-age=300",
      });
      response.end(walletsBody);
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end('{"error":"not_found"}');
  });

  const wss = new WebSocketServer({
    server,
    maxPayload: CONNECT_MAX_FRAME_BYTES,
    handleProtocols: (protocols) =>
      protocols.has(CONNECT_RELAY_SUBPROTOCOL) ? CONNECT_RELAY_SUBPROTOCOL : false,
  });

  function membersOf(topic: string) {
    let entry = members.get(topic);
    if (!entry) {
      entry = { dapp: new Set(), wallet: new Set() };
      members.set(topic, entry);
    }
    return entry;
  }

  function send(client: Client, frame: RelayServerFrame) {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(frame));
  }

  function broadcast(topic: string, role: ConnectRole, frame: RelayServerFrame) {
    for (const client of members.get(topic)?.[role] ?? []) send(client, frame);
  }

  function fail(client: Client, code: string, message: string, topic?: string) {
    send(client, { op: "error", code, message, ...(topic ? { topic } : {}) });
  }

  function touch(state: TopicState) {
    state.touched = Date.now();
    dirty = true;
  }

  function detach(client: Client, topic: string) {
    const role = client.topics.get(topic);
    if (!role) return;
    client.topics.delete(topic);
    const entry = members.get(topic);
    if (!entry) return;
    entry[role].delete(client);
    if (entry[role].size === 0)
      broadcast(topic, other(role), { op: "presence", topic, role, online: false });
    if (entry.dapp.size === 0 && entry.wallet.size === 0) members.delete(topic);
  }

  function handleJoin(
    client: Client,
    topic: string,
    role: ConnectRole,
    proposal?: PairingProposal,
  ) {
    let state = topics.get(topic);
    if (state?.ended) {
      send(client, { op: "ended", topic });
      return;
    }
    if (!state) {
      if (role !== "dapp" || !proposal) {
        fail(client, "UNKNOWN_TOPIC", "This connection does not exist or has expired.", topic);
        return;
      }
      if (topics.size >= limits.maxTopics) {
        fail(client, "RELAY_FULL", "The relay is at capacity. Try again later.", topic);
        return;
      }
      state = { paired: false, queue: { dapp: [], wallet: [] }, seen: [], touched: Date.now() };
      topics.set(topic, state);
    }
    if (role === "dapp") {
      // The first dApp connection binds the topic to its browser origin.
      if (state.dappOrigin === undefined) {
        state.dappOrigin = client.origin;
        if (proposal) state.proposal = proposal;
      } else if (state.dappOrigin !== client.origin) {
        fail(client, "ORIGIN_MISMATCH", "This connection belongs to another site.", topic);
        return;
      }
    }
    if (!client.topics.has(topic) && client.topics.size >= limits.maxTopicsPerSocket) {
      fail(client, "TOO_MANY_TOPICS", "Too many connections on one socket.", topic);
      return;
    }
    client.topics.set(topic, role);
    const entry = membersOf(topic);
    const wasOffline = entry[role].size === 0;
    entry[role].add(client);
    touch(state);
    send(client, {
      op: "joined",
      topic,
      peerOnline: entry[other(role)].size > 0,
      ...(role === "wallet"
        ? { proposal: state.proposal, dappOrigin: state.dappOrigin ?? null }
        : {}),
    });
    for (const queued of state.queue[role]) send(client, { op: "msg", topic, msg: queued.msg });
    if (wasOffline) broadcast(topic, other(role), { op: "presence", topic, role, online: true });
  }

  function handleSend(client: Client, topic: string, msg: WireMessage, bytes: number) {
    const state = topics.get(topic);
    if (!state || state.ended) {
      send(client, { op: "ended", topic });
      return;
    }
    if (client.topics.get(topic) !== msg.from) {
      fail(client, "NOT_JOINED", "Join this connection before sending.", topic);
      return;
    }
    if (!state.seen.includes(msg.id)) {
      const target = other(msg.from);
      const queue = state.queue[target];
      const queuedBytes =
        state.queue.dapp.reduce((sum, item) => sum + item.bytes, 0) +
        state.queue.wallet.reduce((sum, item) => sum + item.bytes, 0);
      if (
        queue.length >= limits.maxQueuedPerRole ||
        queuedBytes + bytes > limits.maxQueuedBytesPerTopic
      ) {
        fail(client, "QUEUE_FULL", "The other side has too many undelivered messages.", topic);
        return;
      }
      queue.push({ msg, bytes, at: Date.now() });
      state.seen.push(msg.id);
      if (state.seen.length > 512) state.seen.splice(0, state.seen.length - 512);
      if (msg.from === "wallet") state.paired = true;
      touch(state);
      broadcast(topic, target, { op: "msg", topic, msg });
    }
    send(client, { op: "sent", topic, id: msg.id });
  }

  function handleAck(client: Client, topic: string, id: string) {
    const role = client.topics.get(topic);
    const state = topics.get(topic);
    if (!role || !state) return;
    const index = state.queue[role].findIndex((item) => item.msg.id === id);
    if (index >= 0) {
      state.queue[role].splice(index, 1);
      touch(state);
    }
  }

  function handleLeave(client: Client, topic: string, end: boolean) {
    const role = client.topics.get(topic);
    detach(client, topic);
    const state = topics.get(topic);
    if (!end || !role || !state || state.ended) return;
    state.ended = Date.now();
    state.queue = { dapp: [], wallet: [] };
    state.proposal = undefined;
    touch(state);
    broadcast(topic, "dapp", { op: "ended", topic });
    broadcast(topic, "wallet", { op: "ended", topic });
  }

  wss.on("connection", (socket, request) => {
    const forwarded = options.trustProxy
      ? headerValue(request.headers["x-forwarded-for"])?.split(",")[0]?.trim()
      : undefined;
    const address = forwarded || request.socket.remoteAddress || "unknown";
    const count = perAddress.get(address) ?? 0;
    if (count >= limits.maxSocketsPerAddress) {
      socket.close(1013, "too many connections");
      return;
    }
    perAddress.set(address, count + 1);
    const origin = headerValue(request.headers.origin);
    const client: Client = {
      socket,
      address,
      origin: origin && origin !== "null" ? origin : null,
      topics: new Map(),
      frames: 0,
      windowStart: Date.now(),
      alive: true,
    };
    clients.add(client);

    socket.on("pong", () => {
      client.alive = true;
    });
    socket.on("message", (data, isBinary) => {
      const now = Date.now();
      if (now - client.windowStart > limits.windowMs) {
        client.windowStart = now;
        client.frames = 0;
      }
      client.frames += 1;
      if (client.frames > limits.framesPerWindow) {
        fail(client, "RATE_LIMITED", "Too many messages. Slow down.");
        if (client.frames > limits.framesPerWindow * 2) socket.close(1008, "rate limited");
        return;
      }
      if (isBinary) return;
      const raw = data.toString();
      const frame = parseRelayClientFrame(raw);
      if (!frame) {
        fail(client, "BAD_FRAME", "Malformed frame.");
        return;
      }
      if (frame.op === "join") handleJoin(client, frame.topic, frame.role, frame.proposal);
      else if (frame.op === "send") handleSend(client, frame.topic, frame.msg, raw.length);
      else if (frame.op === "ack") handleAck(client, frame.topic, frame.id);
      else handleLeave(client, frame.topic, Boolean(frame.end));
    });
    socket.on("close", () => {
      for (const topic of [...client.topics.keys()]) detach(client, topic);
      clients.delete(client);
      const left = (perAddress.get(address) ?? 1) - 1;
      if (left > 0) perAddress.set(address, left);
      else perAddress.delete(address);
    });
    socket.on("error", () => undefined);
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }, 25_000);

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [topic, state] of topics) {
      const expiredPairing =
        !state.paired && state.proposal && state.proposal.expiresAt + limits.pairingGraceMs < now;
      const idle = state.touched + limits.idleTopicMs < now;
      const oldTombstone = state.ended !== undefined && state.ended + limits.tombstoneMs < now;
      if ((expiredPairing || idle || oldTombstone) && !members.has(topic)) {
        topics.delete(topic);
        dirty = true;
        continue;
      }
      for (const role of ["dapp", "wallet"] as const) {
        const before = state.queue[role].length;
        state.queue[role] = state.queue[role].filter((item) => item.at + limits.messageTtlMs > now);
        if (state.queue[role].length !== before) dirty = true;
      }
    }
  }, 60_000);

  async function persist() {
    if (!options.stateFile || !dirty || saving) return;
    dirty = false;
    const file = options.stateFile;
    const body = JSON.stringify(Object.fromEntries(topics));
    saving = writeFile(`${file}.tmp`, body, { mode: 0o600 })
      .then(() => rename(`${file}.tmp`, file))
      .catch(() => {
        dirty = true;
      })
      .finally(() => {
        saving = null;
      });
    await saving;
  }
  const saver = setInterval(() => void persist(), 5_000);

  const ready = new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });

  return {
    server,
    ready,
    stats: () => ({ topics: topics.size, clients: clients.size }),
    async close() {
      clearInterval(heartbeat);
      clearInterval(sweeper);
      clearInterval(saver);
      for (const client of clients) client.socket.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (saving) await saving;
      dirty = true;
      await persist();
    },
  };
}
