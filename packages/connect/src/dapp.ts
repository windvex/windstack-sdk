/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { base64UrlToBytes, bytesToHex } from "./bytes.js";
import {
  type ChannelBody,
  type ChannelSnapshot,
  type ConnectedWalletInfo,
  type ConnectStorage,
  defaultConnectStorage,
  SecureChannel,
} from "./channel.js";
import {
  deriveConnectSessionKeys,
  generateConnectKeyPair,
  randomId,
  randomTopic,
} from "./crypto.js";
import { Emitter, WriteQueue } from "./emitter.js";
import { CONNECT_ERROR_CODES, ConnectError } from "./errors.js";
import type { DappMetadata, PairingProposal, RelayServerFrame, WireMessage } from "./protocol.js";
import { type ConnectWebSocketFactory, RelayConnection, type RelayStatus } from "./relay-client.js";
import { formatPairingToken, formatPairingUri } from "./uri.js";

const DEFAULT_STORAGE_KEY = "windstack:connect:session:v1";
const DEFAULT_PAIRING_TTL_MS = 10 * 60_000;
const DEFAULT_REQUEST_TTL_MS = 5 * 60_000;
/** Extra wait after a request expires, for an answer the wallet produced just in time. */
const EXPIRY_GRACE_MS = 30_000;

export type ConnectDappOptions = Readonly<{
  /** Relay WebSocket URL, for example wss://connect.example. */
  relayUrl: string;
  metadata: DappMetadata;
  /** Chains the app works with, shown to the wallet. The wallet's answer is authoritative. */
  chains: readonly string[];
  /** Where the session is kept across reloads. Defaults to localStorage; null disables it. */
  storage?: ConnectStorage | null;
  storageKey?: string;
  webSocket?: ConnectWebSocketFactory;
  pairingTtlMs?: number;
}>;

export type PairingStatus = "waiting" | "wallet-opened" | "relay-offline";

export type ConnectPairing = Readonly<{
  /** `wsc:` link to show as a QR code or open on the same device. */
  uri: string;
  /** Compact form of the same link for wallet deep links. */
  token: string;
  expiresAt: number;
  approved: Promise<ConnectDappSession>;
  onStatus(listener: (status: PairingStatus) => void): () => void;
  cancel(): void;
}>;

type StoredDappSession = Readonly<{
  v: 1;
  relayUrl: string;
  channel: ChannelSnapshot;
  wallet: ConnectedWalletInfo;
  session: unknown;
  expiresAt: number;
}>;

type DappSessionEvents = {
  event: [name: string, data: unknown];
  end: [reason: string];
  walletOnline: [online: boolean];
  status: [status: RelayStatus];
};

type PendingRequest = {
  resolve(value: unknown): void;
  reject(error: ConnectError): void;
  timer: ReturnType<typeof setTimeout>;
  detachSignal?: () => void;
};

function resolveStorage(options: ConnectDappOptions) {
  return options.storage === undefined ? defaultConnectStorage() : options.storage;
}

function isStoredSession(value: unknown): value is StoredDappSession {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const channel = record.channel as Record<string, unknown> | undefined;
  return (
    record.v === 1 &&
    typeof record.relayUrl === "string" &&
    typeof record.expiresAt === "number" &&
    Boolean(record.wallet) &&
    Boolean(channel) &&
    channel?.role === "dapp" &&
    typeof channel?.topic === "string"
  );
}

/**
 * An approved connection, seen from the app. Requests survive reloads and
 * wallet downtime: the relay keeps undelivered messages until the other side
 * returns, so an app never has to resend.
 */
export class ConnectDappSession {
  readonly topic: string;
  readonly wallet: ConnectedWalletInfo;
  /** The wallet's opaque answer to the pairing, for example its accounts. */
  readonly session: unknown;
  readonly expiresAt: number;
  private readonly relay: RelayConnection;
  private readonly channel: SecureChannel;
  private readonly storage: ConnectStorage | null;
  private readonly storageKey: string;
  private readonly writes = new WriteQueue();
  private readonly emitter = new Emitter<DappSessionEvents>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly detach: Array<() => void> = [];
  private walletIsOnline = false;
  private ended = false;
  private readonly expiryTimer: ReturnType<typeof setTimeout>;

  /** @internal Use createPairing() or restoreConnectSession(). */
  constructor(input: {
    relay: RelayConnection;
    channel: SecureChannel;
    wallet: ConnectedWalletInfo;
    session: unknown;
    expiresAt: number;
    storage: ConnectStorage | null;
    storageKey: string;
    walletOnline?: boolean;
  }) {
    this.relay = input.relay;
    this.channel = input.channel;
    this.topic = input.channel.topic;
    this.wallet = input.wallet;
    this.session = input.session;
    this.expiresAt = input.expiresAt;
    this.storage = input.storage;
    this.storageKey = input.storageKey;
    this.walletIsOnline = input.walletOnline ?? false;
    this.detach.push(this.relay.onFrame((frame) => this.handleFrame(frame)));
    this.detach.push(this.relay.onStatus((status) => this.emitter.emit("status", status)));
    // setTimeout overflows past ~24.8 days; sessions are shorter, and the check also runs on restore.
    this.expiryTimer = setTimeout(
      () => this.finish("The wallet session expired.", false),
      Math.min(Math.max(0, input.expiresAt - Date.now()), 2_147_000_000),
    );
  }

  get walletOnline(): boolean {
    return this.walletIsOnline;
  }

  get relayStatus(): RelayStatus {
    return this.relay.currentStatus;
  }

  get active(): boolean {
    return !this.ended;
  }

  on<K extends keyof DappSessionEvents>(
    event: K,
    listener: (...args: DappSessionEvents[K]) => void,
  ) {
    return this.emitter.on(event, listener);
  }

  /**
   * Sends one request to the wallet and resolves with its result. The
   * request carries its own expiry: the wallet will not start it after that
   * moment, so a late approval cannot surprise the app.
   */
  async request<T = unknown>(
    method: string,
    params?: unknown,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (this.ended)
      throw new ConnectError(CONNECT_ERROR_CODES.SESSION_ENDED, "The wallet session has ended.");
    options.signal?.throwIfAborted();
    const ttl = Math.max(5_000, options.timeoutMs ?? DEFAULT_REQUEST_TTL_MS);
    const id = randomId();
    const exp = Date.now() + ttl;
    const msg = this.channel.seal({ t: "req", id, method, params, exp });
    // Persist the advanced sequence before sending: a reload must never reuse it.
    await this.persist();
    if (this.ended)
      throw new ConnectError(CONNECT_ERROR_CODES.SESSION_ENDED, "The wallet session has ended.");

    return new Promise<T>((resolve, reject) => {
      const entry: PendingRequest = {
        resolve: (value) => resolve(value as T),
        reject,
        timer: setTimeout(() => {
          this.settle(id)?.reject(
            new ConnectError(
              CONNECT_ERROR_CODES.REQUEST_EXPIRED,
              "The wallet did not answer before the request expired. Nothing was approved after that time.",
            ),
          );
        }, ttl + EXPIRY_GRACE_MS),
      };
      const signal = options.signal;
      if (signal) {
        const onAbort = () => {
          this.settle(id)?.reject(
            new ConnectError(CONNECT_ERROR_CODES.REQUEST_ABORTED, "The request was cancelled."),
          );
          void this.sendBody({ t: "event", name: "cancel", data: { id } });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.detachSignal = () => signal.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, entry);
      this.relay.send(this.topic, msg);
    });
  }

  /**
   * Closes the connection without ending the session, for example when the
   * page unmounts. restoreConnectSession() picks it up again.
   */
  close() {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.expiryTimer);
    for (const id of [...this.pending.keys()]) {
      this.settle(id)?.reject(
        new ConnectError(CONNECT_ERROR_CODES.SESSION_ENDED, "The connection was closed."),
      );
    }
    for (const detach of this.detach.splice(0)) detach();
    this.emitter.clear();
    this.relay.close();
  }

  /** Ends the session for both sides and forgets it. */
  async disconnect(reason = "Disconnected by the app.") {
    if (this.ended) return;
    const msg = this.channel.seal({ t: "end", reason });
    this.relay.send(this.topic, msg);
    await this.finish(reason, true);
  }

  private settle(id: string) {
    const entry = this.pending.get(id);
    if (!entry) return null;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.detachSignal?.();
    return entry;
  }

  private async sendBody(body: ChannelBody) {
    if (this.ended) return;
    const msg = this.channel.seal(body);
    await this.persist();
    this.relay.send(this.topic, msg);
  }

  private handleFrame(frame: RelayServerFrame) {
    if (this.ended || ("topic" in frame && frame.topic !== this.topic)) return;
    if (frame.op === "presence" && frame.role === "wallet") {
      this.walletIsOnline = frame.online;
      this.emitter.emit("walletOnline", frame.online);
    } else if (frame.op === "joined") {
      this.walletIsOnline = frame.peerOnline;
      this.emitter.emit("walletOnline", frame.peerOnline);
    } else if (frame.op === "ended") {
      void this.finish("The wallet ended the session.", false);
    } else if (frame.op === "msg") {
      void this.handleMessage(frame.msg);
    }
  }

  private async handleMessage(msg: WireMessage) {
    const body = this.channel.open(msg);
    if (body) await this.persist();
    // Acknowledge even what fails to open, so the relay stops redelivering it.
    this.relay.ack(this.topic, msg.id);
    if (!body) return;
    if (body.t === "res") {
      const entry = this.settle(body.id);
      if (!entry) return;
      if (body.ok) entry.resolve(body.result);
      else
        entry.reject(
          new ConnectError(CONNECT_ERROR_CODES.REQUEST_FAILED, body.error.message, {
            remoteCode: body.error.code,
          }),
        );
    } else if (body.t === "event") {
      this.emitter.emit("event", body.name, body.data);
    } else if (body.t === "end") {
      await this.finish(body.reason || "The wallet ended the session.", false);
    }
  }

  private persist() {
    const storage = this.storage;
    if (!storage || this.ended) return Promise.resolve();
    const record: StoredDappSession = {
      v: 1,
      relayUrl: this.relay.url,
      channel: this.channel.snapshot(),
      wallet: this.wallet,
      session: this.session,
      expiresAt: this.expiresAt,
    };
    return this.writes.run(() => storage.setItem(this.storageKey, JSON.stringify(record)));
  }

  private async finish(reason: string, leaveRelay: boolean) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.expiryTimer);
    for (const id of [...this.pending.keys()]) {
      this.settle(id)?.reject(new ConnectError(CONNECT_ERROR_CODES.SESSION_ENDED, reason));
    }
    if (this.storage) {
      const storage = this.storage;
      await this.writes.run(() => storage.removeItem(this.storageKey));
    }
    if (leaveRelay) this.relay.leave(this.topic, true);
    for (const detach of this.detach.splice(0)) detach();
    this.emitter.emit("end", reason);
    this.emitter.clear();
    // Give the final frames a moment to flush before closing the socket.
    setTimeout(() => this.relay.close(), leaveRelay ? 1_000 : 0);
  }
}

/**
 * Starts a new pairing: show `uri` as a QR code (or open it on the same
 * device) and await `approved`.
 */
export function createPairing(options: ConnectDappOptions): ConnectPairing {
  const storage = resolveStorage(options);
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  const keyPair = generateConnectKeyPair();
  const topicBytes = randomTopic();
  const topic = bytesToHex(topicBytes);
  const expiresAt = Date.now() + (options.pairingTtlMs ?? DEFAULT_PAIRING_TTL_MS);
  const relay = new RelayConnection(options.relayUrl, { webSocket: options.webSocket });
  const proposal: PairingProposal = {
    metadata: options.metadata,
    chains: [...options.chains],
    expiresAt,
  };
  const statusListeners = new Emitter<{ status: [PairingStatus] }>();
  let settled = false;
  let resolveApproved!: (session: ConnectDappSession) => void;
  let rejectApproved!: (error: ConnectError) => void;
  const approved = new Promise<ConnectDappSession>((resolve, reject) => {
    resolveApproved = resolve;
    rejectApproved = reject;
  });
  // Avoid an unhandled rejection when the caller only listens for status.
  approved.catch(() => undefined);

  const stop = (error: ConnectError) => {
    if (settled) return;
    settled = true;
    cleanup();
    relay.leave(topic, true);
    setTimeout(() => relay.close(), 500);
    rejectApproved(error);
  };

  const timer = setTimeout(
    () =>
      stop(
        new ConnectError(
          CONNECT_ERROR_CODES.PAIRING_EXPIRED,
          "The connection code expired. Start again.",
        ),
      ),
    Math.max(0, expiresAt - Date.now()),
  );

  const handle = async (frame: RelayServerFrame) => {
    if (settled) return;
    if (frame.op === "error" && (frame.topic === undefined || frame.topic === topic)) {
      stop(
        new ConnectError(CONNECT_ERROR_CODES.RELAY_REJECTED, frame.message, {
          remoteCode: frame.code,
        }),
      );
      return;
    }
    if (!("topic" in frame) || frame.topic !== topic) return;
    if (frame.op === "presence" && frame.role === "wallet" && frame.online) {
      statusListeners.emit("status", "wallet-opened");
      return;
    }
    if (frame.op !== "msg") return;
    const msg = frame.msg;
    if (msg.from !== "wallet" || !msg.pub) {
      relay.ack(topic, msg.id);
      return;
    }
    // Anyone who saw the QR can post here: keep the derived keys only if the
    // answer authenticates under them.
    let channel: SecureChannel;
    try {
      const walletPublicKey = base64UrlToBytes(msg.pub);
      const keys = deriveConnectSessionKeys({
        role: "dapp",
        secretKey: keyPair.secretKey,
        topic: topicBytes,
        dappPublicKey: keyPair.publicKey,
        walletPublicKey,
      });
      channel = new SecureChannel({ topic, role: "dapp", keys });
    } catch {
      relay.ack(topic, msg.id);
      return;
    }
    const body = channel.open(msg);
    relay.ack(topic, msg.id);
    if (!body || settled) return;
    if (body.t === "reject") {
      stop(
        new ConnectError(
          CONNECT_ERROR_CODES.PAIRING_REJECTED,
          body.reason || "The wallet declined the connection.",
        ),
      );
      return;
    }
    if (body.t !== "approve") return;
    settled = true;
    cleanup();
    const session = new ConnectDappSession({
      relay,
      channel,
      wallet: body.wallet,
      session: body.session,
      expiresAt: body.expiresAt,
      storage,
      storageKey,
      walletOnline: true,
    });
    if (storage) {
      const record: StoredDappSession = {
        v: 1,
        relayUrl: relay.url,
        channel: channel.snapshot(),
        wallet: body.wallet,
        session: body.session,
        expiresAt: body.expiresAt,
      };
      await storage.setItem(storageKey, JSON.stringify(record));
    }
    resolveApproved(session);
  };

  const detachFrame = relay.onFrame((frame) => void handle(frame));
  const detachStatus = relay.onStatus((status) => {
    if (status === "offline") statusListeners.emit("status", "relay-offline");
    if (status === "open") statusListeners.emit("status", "waiting");
  });
  function cleanup() {
    clearTimeout(timer);
    detachFrame();
    detachStatus();
    statusListeners.clear();
  }

  relay.join(topic, "dapp", proposal);
  const pairingUri = { topic, dappPublicKey: keyPair.publicKey, relayUrl: relay.url };
  return {
    uri: formatPairingUri(pairingUri),
    token: formatPairingToken(pairingUri),
    expiresAt,
    approved,
    onStatus: (listener) => statusListeners.on("status", listener),
    cancel: () =>
      stop(
        new ConnectError(
          CONNECT_ERROR_CODES.PAIRING_CANCELLED,
          "The connection request was cancelled.",
        ),
      ),
  };
}

/** Restores the session saved by a previous page load, or returns null. */
export async function restoreConnectSession(
  options: Pick<ConnectDappOptions, "storage" | "storageKey" | "webSocket">,
): Promise<ConnectDappSession | null> {
  const storage = options.storage === undefined ? defaultConnectStorage() : options.storage;
  if (!storage) return null;
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  let record: unknown;
  try {
    record = JSON.parse((await storage.getItem(storageKey)) || "null");
  } catch {
    record = null;
  }
  if (!isStoredSession(record) || record.expiresAt <= Date.now()) {
    if (record !== null) await storage.removeItem(storageKey);
    return null;
  }
  let channel: SecureChannel;
  let relay: RelayConnection;
  try {
    channel = SecureChannel.restore(record.channel);
    relay = new RelayConnection(record.relayUrl, { webSocket: options.webSocket });
  } catch {
    await storage.removeItem(storageKey);
    return null;
  }
  const session = new ConnectDappSession({
    relay,
    channel,
    wallet: record.wallet,
    session: record.session,
    expiresAt: record.expiresAt,
    storage,
    storageKey,
  });
  relay.join(channel.topic, "dapp");
  return session;
}
