/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

export const CONNECT_ERROR_CODES = Object.freeze({
  INVALID_URI: "INVALID_URI",
  INVALID_RELAY: "INVALID_RELAY",
  RELAY_REJECTED: "RELAY_REJECTED",
  PAIRING_EXPIRED: "PAIRING_EXPIRED",
  PAIRING_REJECTED: "PAIRING_REJECTED",
  PAIRING_CANCELLED: "PAIRING_CANCELLED",
  ORIGIN_MISMATCH: "ORIGIN_MISMATCH",
  SESSION_ENDED: "SESSION_ENDED",
  REQUEST_EXPIRED: "REQUEST_EXPIRED",
  REQUEST_FAILED: "REQUEST_FAILED",
  REQUEST_ABORTED: "REQUEST_ABORTED",
  PROTOCOL: "PROTOCOL",
} as const);

export type ConnectErrorCode = (typeof CONNECT_ERROR_CODES)[keyof typeof CONNECT_ERROR_CODES];

/**
 * Every failure the Connect API raises. `code` is a stable identifier for
 * program logic; `remoteCode` carries the wallet's own error code when a
 * request was answered with an error.
 */
export class ConnectError extends Error {
  readonly code: ConnectErrorCode;
  readonly remoteCode?: string;

  constructor(
    code: ConnectErrorCode,
    message: string,
    options: { remoteCode?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ConnectError";
    this.code = code;
    this.remoteCode = options.remoteCode;
  }
}
