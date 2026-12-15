#!/usr/bin/env node
/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { readFileSync } from "node:fs";

import { createConnectRelay } from "./index.js";

const env = process.env;
const walletsFile = env.WSC_WALLETS_FILE;
const relay = createConnectRelay({
  port: Number(env.WSC_PORT || 8787),
  host: env.WSC_HOST || "127.0.0.1",
  stateFile: env.WSC_STATE_FILE || undefined,
  wallets: walletsFile ? JSON.parse(readFileSync(walletsFile, "utf8")) : [],
  trustProxy: env.WSC_TRUST_PROXY === "1",
});

relay.ready.then(
  (port) =>
    console.log(`WindStack Connect relay listening on ${env.WSC_HOST || "127.0.0.1"}:${port}`),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void relay.close().finally(() => process.exit(0));
  });
}
