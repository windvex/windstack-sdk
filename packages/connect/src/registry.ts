/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { normalizeRelayUrl } from "./uri.js";

/**
 * One wallet in a relay's directory. `link` is a template: `{token}` becomes
 * the compact connect code and `{uri}` the URL-encoded `wsc:` link.
 */
export type ConnectWalletListing = Readonly<{
  id: string;
  name: string;
  icon: string;
  link: string;
}>;

const MAX_LISTINGS = 24;

function isListing(value: unknown): value is ConnectWalletListing {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== "string" ||
    typeof item.name !== "string" ||
    typeof item.icon !== "string" ||
    typeof item.link !== "string" ||
    !item.name.trim() ||
    item.name.length > 64
  ) {
    return false;
  }
  try {
    return new URL(item.icon).protocol === "https:" && /\{(token|uri)\}/u.test(item.link);
  } catch {
    return false;
  }
}

/** Fills a listing's link template for one pairing. */
export function connectWalletLink(
  listing: ConnectWalletListing,
  pairing: { uri: string; token: string },
) {
  return listing.link
    .replaceAll("{token}", pairing.token)
    .replaceAll("{uri}", encodeURIComponent(pairing.uri));
}

/**
 * Reads the wallet directory a relay publishes at /wallets. A relay that is
 * unreachable or returns junk yields an empty list: the QR code still works.
 */
export async function fetchConnectWallets(
  relayUrl: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ConnectWalletListing[]> {
  const url = new URL(normalizeRelayUrl(relayUrl));
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = `${url.pathname.replace(/\/$/u, "")}/wallets`;
  try {
    const response = await (options.fetch ?? fetch)(url.href, { signal: options.signal });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    return Array.isArray(body) ? body.filter(isListing).slice(0, MAX_LISTINGS) : [];
  } catch {
    return [];
  }
}
