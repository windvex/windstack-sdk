/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { bytesToBase64Url, hexToBytes } from "./bytes.js";
import {
  type ChannelBody,
  type ChannelSnapshot,
  type ConnectedWalletInfo,
  type ConnectStorage,
  SecureChannel,
} from "./channel.js";
import { deriveConnectSessionKeys, generateConnectKeyPair } from "./crypto.js";
import { Emitter, WriteQueue } from "./emitter.js";
import { CONNECT_ERROR_CODES, ConnectError } from "./errors.js";
import type { DappMetadata, PairingProposal, RelayServerFrame, WireMessage } from "./protocol.js";
import { type ConnectWebSocketFactory, RelayConnection, type RelayStatus } from "./relay-client.js";
import { normalizeRelayUrl, type PairingUri, parsePairingToken, parsePairingUri } from "./uri.js";

const DEFAULT_STORAGE_KEY = "windstack:connect:wallet:v1";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
const INSPECT_TIMEOUT_MS = 12_000;
/** Answers kept for resend if the same request id arrives again. */
const MAX_REMEMBERED_ANSWERS = 200;

export type ConnectWalletOptions = Readonly<{
  wallet: ConnectedWalletInfo;
  /** Relays this wallet accepts. The first one is used for compact connect codes. */
  relayUrls: readonly string[];
  storage: ConnectStorage;
  storageKey?: string;
  webSocket?: ConnectWebSocketFactory;
}>;

/** How far the dApp's identity can be trusted. */
export type ConnectOriginCheck = Readonly<{
  /** Origin of the URL the dApp claims. */
  declared: string;
  /** Browser Origin the relay saw on the dApp's connection, if any. */
  attested: string | null;
  /** verified: both agree. mismatch: they differ (likely phishing). unverified: no browser origin. */
  status: "verified" | "mismatch" | "unverified";
}>;

export type ConnectIncomingRequest = Readonly<{
  id: string;
  method: string;
  params: unknown;
  expiresAt: number;
  /** Aborts when the request expires, the dApp cancels it, or the session ends. */
  signal: AbortSignal;
}>;

export type ConnectRequestHandler = (request: ConnectIncomingRequest) => Promise<unknown>;

/** Error shape a handler can throw to give the dApp a stable code. */
export type ConnectHandlerError = Error & { code?: string | number };

type StoredWalletSession = Readonly<{
  v: 1;
  relayUrl: string;
  channel: ChannelSnapshot;
  metadata: DappMetadata;
  chains: readonly string[];
  origin: ConnectOriginCheck;
  session: unknown;
  expiresAt: number;
  answers: ReadonlyArray<readonly [id: string, body: ChannelBody]>;
}>;

type WalletSessionEvents = {
  end: [reason: string];
  dappOnline: [online: boolean];
  status: [status: RelayStatus];
};

function originOf(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

export function checkConnectOrigin(
  metadata: DappMetadata,
  attested: string | null | undefined,
): ConnectOriginCheck {
  const declared = originOf(metadata.url);
  const browserOrigin = attested && attested !== "null" ? originOf(attested) || null : null;
  return {
    declared,
    attested: browserOrigin,
    status: !browserOrigin ? "unverified" : browserOrigin === declared ? "verified" : "mismatch",
  };
}

function handlerError(error: unknown): { code: string; message: string } {
  const value = error as ConnectHandlerError | undefined;
  const code = value?.code;
  return {
    code: code === undefined || code === null ? "REQUEST_FAILED" : String(code),
    message:
      (value instanceof Error && value.message) || "The wallet could not complete the request.",
  };
}

/** A pairing the wallet is looking at, before the user decides. */
export type ConnectProposal = Readonly<{
  topic: string;
  metadata: DappMetadata;
  chains: readonly string[];
  expiresAt: number;
  origin: ConnectOriginCheck;
  approve(
    session: unknown,
    options?: { expiresAt?: number; allowOriginMismatch?: boolean },
  ): Promise<ConnectWalletSession>;
  reject(reason?: string): Promise<void>;
}>;

/** One approved dApp connection, seen from the wallet. */
export class ConnectWalletSession {
  readonly topic: string;
  readonly metadata: DappMetadata;
  readonly chains: readonly string[];
  readonly origin: ConnectOriginCheck;
  readonly session: unknown;
  readonly expiresAt: number;
  private readonly relay: RelayConnection;
  private readonly channel: SecureChannel;
  private readonly owner: ConnectWallet;
  private readonly emitter = new Emitter<WalletSessionEvents>();
  private readonly answers: Map<string, ChannelBody>;
  private readonly inFlight = new Map<string, AbortController>();
  private readonly backlog: ConnectIncomingRequest[] = [];
  private readonly detach: Array<() => void> = [];
  private handler: ConnectRequestHandler | null = null;
  private dappIsOnline = false;
  private ended = false;

  /** @internal Created by ConnectWallet. */
  constructor(input: {
    owner: ConnectWallet;
    relay: RelayConnection;
    channel: SecureChannel;
    metadata: DappMetadata;
    chains: readonly string[];
    origin: ConnectOriginCheck;
    session: unknown;
    expiresAt: number;
    answers?: ReadonlyArray<readonly [string, ChannelBody]>;
  }) {
    this.owner = input.owner;
    this.relay = input.relay;
    this.channel = input.channel;
    this.topic = input.channel.topic;
    this.metadata = input.metadata;
    this.chains = input.chains;
    this.origin = input.origin;
    this.session = input.session;
    this.expiresAt = input.expiresAt;
    this.answers = new Map(input.answers ?? []);
    this.detach.push(this.relay.onFrame((frame) => this.handleFrame(frame)));
    this.detach.push(this.relay.onStatus((status) => this.emitter.emit("status", status)));
  }

  get active() {
    return !this.ended;
  }

  get dappOnline() {
    return this.dappIsOnline;
  }

  on<K extends keyof WalletSessionEvents>(
    event: K,
    listener: (...args: WalletSessionEvents[K]) => void,
  ) {
    return this.emitter.on(event, listener);
  }

  /**
   * Handles the dApp's requests. Requests that arrived before a handler was
   * set wait for it, so nothing is lost while the wallet UI starts.
   */
  setRequestHandler(handler: ConnectRequestHandler) {
    this.handler = handler;
    for (const request of this.backlog.splice(0)) void this.run(request);
  }

  /** Tells the dApp about a change, for example `accountsChanged`. */
  async emit(name: string, data?: unknown) {
    if (this.ended) return;
    await this.sendBody({ t: "event", name, data });
  }

  async disconnect(reason = "Disconnected by the wallet.") {
    if (this.ended) return;
    await this.sendBody({ t: "end", reason });
    await this.finish(reason, true);
  }

  /** @internal */
  toRecord(): StoredWalletSession {
    return {
      v: 1,
      relayUrl: this.relay.url,
      channel: this.channel.snapshot(),
      metadata: this.metadata,
      chains: this.chains,
      origin: this.origin,
      session: this.session,
      expiresAt: this.expiresAt,
      answers: [...this.answers.entries()],
    };
  }

  /** @internal */
  async finish(reason: string, leaveRelay: boolean) {
    if (this.ended) return;
    this.ended = true;
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
    this.backlog.length = 0;
    if (leaveRelay) this.relay.leave(this.topic, true);
    for (const detach of this.detach.splice(0)) detach();
    await this.owner.forget(this);
    this.emitter.emit("end", reason);
    this.emitter.clear();
  }

  private async sendBody(body: ChannelBody) {
    const msg = this.channel.seal(body);
    await this.owner.save();
    this.relay.send(this.topic, msg);
  }

  private handleFrame(frame: RelayServerFrame) {
    if (this.ended || !("topic" in frame) || frame.topic !== this.topic) return;
    if (frame.op === "presence" && frame.role === "dapp") {
      this.dappIsOnline = frame.online;
      this.emitter.emit("dappOnline", frame.online);
    } else if (frame.op === "joined") {
      this.dappIsOnline = frame.peerOnline;
      this.emitter.emit("dappOnline", frame.peerOnline);
    } else if (frame.op === "ended") {
      void this.finish("The app ended the session.", false);
    } else if (frame.op === "msg") {
      void this.handleMessage(frame.msg);
    }
  }

  private async handleMessage(msg: WireMessage) {
    const body = this.channel.open(msg);
    if (body) await this.owner.save();
    this.relay.ack(this.topic, msg.id);
    if (!body || this.ended) return;
    if (body.t === "end") {
      await this.finish(body.reason || "The app ended the session.", false);
    } else if (body.t === "event" && body.name === "cancel") {
      const id = (body.data as { id?: unknown } | undefined)?.id;
      if (typeof id === "string") this.inFlight.get(id)?.abort();
    } else if (body.t === "req") {
      await this.receive(body);
    }
  }

  private async receive(body: Extract<ChannelBody, { t: "req" }>) {
    const remembered = this.answers.get(body.id);
    if (remembered) {
      // Same request again: resend the same answer, never run it twice.
      await this.sendBody(remembered);
      return;
    }
    if (this.inFlight.has(body.id)) return;
    if (body.exp <= Date.now()) {
      await this.answer(body.id, {
        t: "res",
        id: body.id,
        ok: false,
        error: {
          code: CONNECT_ERROR_CODES.REQUEST_EXPIRED,
          message: "The request expired before the wallet opened it.",
        },
      });
      return;
    }
    const controller = new AbortController();
    this.inFlight.set(body.id, controller);
    const expiry = setTimeout(() => controller.abort(), Math.max(0, body.exp - Date.now()));
    controller.signal.addEventListener("abort", () => clearTimeout(expiry), { once: true });
    const request: ConnectIncomingRequest = {
      id: body.id,
      method: body.method,
      params: body.params,
      expiresAt: body.exp,
      signal: controller.signal,
    };
    if (this.handler) await this.run(request);
    else this.backlog.push(request);
  }

  private async run(request: ConnectIncomingRequest) {
    const handler = this.handler;
    if (!handler) return;
    let answer: ChannelBody;
    try {
      if (request.signal.aborted || request.expiresAt <= Date.now()) {
        throw Object.assign(new Error("The request expired before it was approved."), {
          code: CONNECT_ERROR_CODES.REQUEST_EXPIRED,
        });
      }
      const result = await handler(request);
      answer = { t: "res", id: request.id, ok: true, result: result === undefined ? null : result };
    } catch (error) {
      answer = { t: "res", id: request.id, ok: false, error: handlerError(error) };
    } finally {
      this.inFlight.get(request.id)?.abort();
      this.inFlight.delete(request.id);
    }
    await this.answer(request.id, answer);
  }

  private async answer(id: string, body: ChannelBody) {
    if (this.ended) return;
    this.answers.set(id, body);
    while (this.answers.size > MAX_REMEMBERED_ANSWERS) {
      const oldest = this.answers.keys().next().value;
      if (oldest === undefined) break;
      this.answers.delete(oldest);
    }
    await this.sendBody(body);
  }
}

/**
 * Wallet side of WindStack Connect: inspect a scanned code, approve or
 * reject it, and serve approved sessions. One relay socket per relay URL is
 * shared by every session.
 */
export class ConnectWallet {
  private readonly options: ConnectWalletOptions;
  private readonly relayUrls: readonly string[];
  private readonly relays = new Map<string, RelayConnection>();
  private readonly active = new Map<string, ConnectWalletSession>();
  private readonly writes = new WriteQueue();
  private readonly storageKey: string;

  constructor(options: ConnectWalletOptions) {
    if (!options.relayUrls.length)
      throw new ConnectError(CONNECT_ERROR_CODES.INVALID_RELAY, "At least one relay is required");
    this.options = options;
    this.relayUrls = options.relayUrls.map(normalizeRelayUrl);
    this.storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  }

  /** Approved sessions that are still active. */
  get sessions(): ConnectWalletSession[] {
    return [...this.active.values()];
  }

  /** Accepts a `wsc:` link or a compact connect code and fetches what the dApp published. */
  async inspect(input: string): Promise<ConnectProposal> {
    const value = String(input || "").trim();
    const uri: PairingUri = value.toLowerCase().startsWith("wsc:")
      ? parsePairingUri(value)
      : parsePairingToken(value, this.relayUrls[0]);
    if (!this.relayUrls.includes(uri.relayUrl)) {
      throw new ConnectError(
        CONNECT_ERROR_CODES.INVALID_RELAY,
        "This connect code uses a relay this wallet does not trust.",
      );
    }
    if (this.active.has(uri.topic)) {
      throw new ConnectError(CONNECT_ERROR_CODES.PROTOCOL, "This app is already connected.");
    }
    const relay = this.relay(uri.relayUrl);
    const joined = await new Promise<Extract<RelayServerFrame, { op: "joined" }>>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          detach();
          reject(
            new ConnectError(
              CONNECT_ERROR_CODES.PAIRING_EXPIRED,
              "The app is no longer waiting for this code.",
            ),
          );
        }, INSPECT_TIMEOUT_MS);
        const detach = relay.onFrame((frame) => {
          if (!("topic" in frame) || frame.topic !== uri.topic) return;
          if (frame.op === "ended" || frame.op === "error") {
            clearTimeout(timer);
            detach();
            reject(
              new ConnectError(
                CONNECT_ERROR_CODES.PAIRING_EXPIRED,
                "This connect code was cancelled or has expired.",
              ),
            );
          } else if (frame.op === "joined") {
            clearTimeout(timer);
            detach();
            resolve(frame);
          }
        });
        relay.join(uri.topic, "wallet");
      },
    );
    const proposal: PairingProposal | undefined = joined.proposal;
    if (!proposal || proposal.expiresAt <= Date.now()) {
      relay.leave(uri.topic);
      throw new ConnectError(CONNECT_ERROR_CODES.PAIRING_EXPIRED, "This connect code has expired.");
    }
    const origin = checkConnectOrigin(proposal.metadata, joined.dappOrigin);
    let decided = false;
    const decide = () => {
      if (decided)
        throw new ConnectError(
          CONNECT_ERROR_CODES.PROTOCOL,
          "This connection was already answered.",
        );
      if (proposal.expiresAt <= Date.now()) {
        throw new ConnectError(
          CONNECT_ERROR_CODES.PAIRING_EXPIRED,
          "This connect code has expired.",
        );
      }
      decided = true;
    };
    const keyPair = generateConnectKeyPair();
    const channel = new SecureChannel({
      topic: uri.topic,
      role: "wallet",
      keys: deriveConnectSessionKeys({
        role: "wallet",
        secretKey: keyPair.secretKey,
        topic: hexToBytes(uri.topic),
        dappPublicKey: uri.dappPublicKey,
        walletPublicKey: keyPair.publicKey,
      }),
    });
    const pub = bytesToBase64Url(keyPair.publicKey);

    return {
      topic: uri.topic,
      metadata: proposal.metadata,
      chains: proposal.chains,
      expiresAt: proposal.expiresAt,
      origin,
      approve: async (session, approveOptions = {}) => {
        if (origin.status === "mismatch" && !approveOptions.allowOriginMismatch) {
          throw new ConnectError(
            CONNECT_ERROR_CODES.ORIGIN_MISMATCH,
            `This app claims to be ${origin.declared} but is running on ${origin.attested}.`,
          );
        }
        decide();
        const expiresAt = approveOptions.expiresAt ?? Date.now() + DEFAULT_SESSION_TTL_MS;
        const walletSession = new ConnectWalletSession({
          owner: this,
          relay,
          channel,
          metadata: proposal.metadata,
          chains: proposal.chains,
          origin,
          session,
          expiresAt,
        });
        const msg = channel.seal(
          { t: "approve", session, wallet: this.options.wallet, expiresAt },
          pub,
        );
        this.active.set(uri.topic, walletSession);
        await this.save();
        relay.send(uri.topic, msg);
        return walletSession;
      },
      reject: async (reason = "The wallet declined the connection.") => {
        decide();
        relay.send(uri.topic, channel.seal({ t: "reject", reason }, pub));
        relay.leave(uri.topic);
      },
    };
  }

  /** Reconnects every saved, unexpired session. Call once at wallet start-up. */
  async restoreSessions(): Promise<ConnectWalletSession[]> {
    let records: unknown;
    try {
      records = JSON.parse((await this.options.storage.getItem(this.storageKey)) || "[]");
    } catch {
      records = [];
    }
    const restored: ConnectWalletSession[] = [];
    for (const record of Array.isArray(records) ? (records as StoredWalletSession[]) : []) {
      if (
        record?.v !== 1 ||
        record.expiresAt <= Date.now() ||
        this.active.has(record.channel?.topic)
      )
        continue;
      try {
        if (!this.relayUrls.includes(normalizeRelayUrl(record.relayUrl))) continue;
        const relay = this.relay(record.relayUrl);
        const session = new ConnectWalletSession({
          owner: this,
          relay,
          channel: SecureChannel.restore(record.channel),
          metadata: record.metadata,
          chains: record.chains,
          origin: record.origin,
          session: record.session,
          expiresAt: record.expiresAt,
          answers: record.answers,
        });
        this.active.set(session.topic, session);
        relay.join(session.topic, "wallet");
        restored.push(session);
      } catch {
        // A corrupt record is dropped on the next save.
      }
    }
    await this.save();
    return restored;
  }

  /** Closes the relay sockets. Sessions stay saved and can be restored later. */
  close() {
    for (const relay of this.relays.values()) relay.close();
    this.relays.clear();
    this.active.clear();
  }

  /** @internal */
  save() {
    const records = [...this.active.values()]
      .filter((session) => session.active)
      .map((session) => session.toRecord());
    return this.writes.run(() =>
      this.options.storage.setItem(this.storageKey, JSON.stringify(records)),
    );
  }

  /** @internal */
  async forget(session: ConnectWalletSession) {
    if (this.active.get(session.topic) === session) this.active.delete(session.topic);
    await this.save();
  }

  private relay(url: string) {
    const key = normalizeRelayUrl(url);
    let relay = this.relays.get(key);
    if (!relay) {
      relay = new RelayConnection(key, { webSocket: this.options.webSocket });
      this.relays.set(key, relay);
    }
    return relay;
  }
}

export function createConnectWallet(options: ConnectWalletOptions) {
  return new ConnectWallet(options);
}
