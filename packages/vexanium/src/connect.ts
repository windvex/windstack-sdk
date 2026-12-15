/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import type { RequestArguments } from "@windstack/core";
import {
  CONNECT_ERROR_CODES,
  type ConnectDappSession,
  ConnectError,
  type ConnectStorage,
  type ConnectWebSocketFactory,
  connectWalletLink,
  createPairing,
  type DappMetadata,
  fetchConnectWallets,
  restoreConnectSession,
} from "@windstack/connect";
import { type ConnectModalOptions, openConnectModal } from "@windstack/connect/modal";
import { VEXANIUM_MAINNET_SCOPE } from "./constants.js";
import { getVexaniumProvider } from "./discovery.js";
import { VEXANIUM_ERROR_CODES, VexaniumProviderError } from "./errors.js";
import { isVexaniumProviderInfo } from "./standard.js";
import type { VexaniumProvider, VexaniumProviderEventMap, VexaniumProviderInfo } from "./types.js";

/** Relay operated for the Vexanium network. Any compatible relay can be used instead. */
export const VEXANIUM_CONNECT_RELAY = "wss://connect.windcrypto.com" as const;

const PROVIDER_EVENTS = new Set<keyof VexaniumProviderEventMap>([
  "connect",
  "disconnect",
  "accountsChanged",
  "chainChanged",
  "message",
]);

/** A VexaniumProvider whose wallet is on another device, reached through WindStack Connect. */
export type VexaniumConnectProvider = VexaniumProvider & {
  readonly session: ConnectDappSession;
  /** Ends the connection on both sides. */
  disconnect(): Promise<void>;
};

export type ConnectVexaniumWalletOptions = {
  /** Shown to the user in their wallet. `url` must be this site's https origin. */
  metadata: DappMetadata;
  relayUrl?: string;
  /** Session persistence. Defaults to localStorage; null keeps it in memory. */
  storage?: ConnectStorage | null;
  webSocket?: ConnectWebSocketFactory;
  /** Look for an in-page wallet first (wallet browsers, extensions). Defaults to true. */
  preferInjected?: boolean;
  /** Modal look. The pairing and the wallet list are filled in automatically. */
  modal?: Omit<ConnectModalOptions, "pairing" | "wallets">;
};

function providerErrorFrom(error: unknown): Error {
  if (!(error instanceof ConnectError))
    return error instanceof Error ? error : new Error(String(error));
  if (error.code === CONNECT_ERROR_CODES.REQUEST_FAILED) {
    const remote = Number(error.remoteCode);
    return new VexaniumProviderError(
      Number.isInteger(remote) ? remote : VEXANIUM_ERROR_CODES.INTERNAL_ERROR,
      error.message,
    );
  }
  if (error.code === CONNECT_ERROR_CODES.SESSION_ENDED) {
    return new VexaniumProviderError(VEXANIUM_ERROR_CODES.DISCONNECTED, error.message);
  }
  if (error.code === CONNECT_ERROR_CODES.REQUEST_ABORTED) {
    return new VexaniumProviderError(VEXANIUM_ERROR_CODES.USER_REJECTED, error.message);
  }
  return new VexaniumProviderError(VEXANIUM_ERROR_CODES.INTERNAL_ERROR, error.message, {
    code: error.code,
  });
}

/**
 * Wraps an approved WindStack Connect session as a VexaniumProvider. The
 * wallet's approval must carry its VexaniumProviderInfo.
 */
export function createConnectVexaniumProvider(
  session: ConnectDappSession,
): VexaniumConnectProvider {
  const info: unknown = session.session;
  if (!isVexaniumProviderInfo(info)) {
    throw new VexaniumProviderError(
      VEXANIUM_ERROR_CODES.INVALID_REQUEST,
      "The connected wallet did not identify itself as a VexaniumProvider",
    );
  }
  const providerInfo: VexaniumProviderInfo = Object.freeze({
    ...info,
    chains: Object.freeze([...info.chains]),
    capabilities: Object.freeze([...info.capabilities]),
  });
  const listeners = new Map<keyof VexaniumProviderEventMap, Set<(payload: unknown) => void>>();
  const emit = (event: keyof VexaniumProviderEventMap, payload: unknown) => {
    for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
  };
  session.on("event", (name, data) => {
    if (PROVIDER_EVENTS.has(name as keyof VexaniumProviderEventMap)) {
      emit(name as keyof VexaniumProviderEventMap, data);
    }
  });
  session.on("end", (reason) => {
    emit("disconnect", { code: VEXANIUM_ERROR_CODES.DISCONNECTED, message: reason });
  });

  const off: VexaniumProvider["off"] = (event, handler) => {
    listeners.get(event)?.delete(handler as (payload: unknown) => void);
  };
  return {
    providerInfo,
    session,
    async request<TResult = unknown, TParams = unknown>(
      args: RequestArguments<TParams>,
    ): Promise<TResult> {
      try {
        return await session.request<TResult>(args.method, args.params);
      } catch (error) {
        throw providerErrorFrom(error);
      }
    },
    on(event, handler) {
      const set = listeners.get(event) ?? new Set();
      set.add(handler as (payload: unknown) => void);
      listeners.set(event, set);
    },
    off,
    removeListener: off,
    disconnect: () => session.disconnect(),
  };
}

/** Restores the connection saved by an earlier visit, without any UI. */
export async function restoreVexaniumConnect(
  options: Pick<ConnectVexaniumWalletOptions, "storage" | "webSocket"> = {},
): Promise<VexaniumConnectProvider | null> {
  const session = await restoreConnectSession(options);
  if (!session) return null;
  try {
    return createConnectVexaniumProvider(session);
  } catch {
    await session.disconnect();
    return null;
  }
}

/**
 * One call for "Connect wallet": uses an in-page wallet when there is one,
 * then a saved connection, and otherwise shows a QR code for a wallet on
 * another device. Pass the result to createVexaniumClient({ provider }).
 */
export async function connectVexaniumWallet(
  options: ConnectVexaniumWalletOptions,
): Promise<VexaniumProvider> {
  if (options.preferInjected !== false) {
    const injected = await getVexaniumProvider();
    if (injected) return injected;
  }
  const restored = await restoreVexaniumConnect(options);
  if (restored) return restored;

  const relayUrl = options.relayUrl ?? VEXANIUM_CONNECT_RELAY;
  const pairing = createPairing({
    relayUrl,
    metadata: options.metadata,
    chains: [VEXANIUM_MAINNET_SCOPE],
    storage: options.storage,
    webSocket: options.webSocket,
  });
  const listings = await fetchConnectWallets(relayUrl);
  const modal = openConnectModal({
    ...options.modal,
    pairing,
    wallets: listings.map((listing) => ({
      name: listing.name,
      icon: listing.icon,
      link: (value) => connectWalletLink(listing, value),
    })),
  });
  let session: ConnectDappSession;
  try {
    session = await modal.session;
  } catch (error) {
    throw error instanceof ConnectError &&
      (error.code === CONNECT_ERROR_CODES.PAIRING_CANCELLED ||
        error.code === CONNECT_ERROR_CODES.PAIRING_REJECTED)
      ? new VexaniumProviderError(VEXANIUM_ERROR_CODES.USER_REJECTED, error.message)
      : providerErrorFrom(error);
  }
  try {
    return createConnectVexaniumProvider(session);
  } catch (error) {
    await session.disconnect("This wallet does not support Vexanium.");
    throw error;
  }
}
