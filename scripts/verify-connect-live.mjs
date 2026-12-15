// Live diagnostic for the production WindStack Connect relay. Manual only: npm run verify:connect
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createPairing, createConnectWallet, restoreConnectSession } from "@windstack/connect";
import {
  createConnectVexaniumProvider,
  VEXANIUM_CONNECT_RELAY,
  VEXANIUM_MAINNET_SCOPE,
  isVexaniumProviderError,
} from "@windstack/vexanium";

const relayUrl = VEXANIUM_CONNECT_RELAY;
const mem = () => {
  const m = new Map();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
};
const ws = (origin) => (url, p) => new WebSocket(url, p, origin ? { headers: { origin } } : {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const lap = (s) => console.log(`${String(Date.now() - t0).padStart(5)}ms ${s}`);
const info = {
  uuid: "6f1d1c52-6a8e-4b4c-9d55-0c3e7f9a1b20",
  name: "Live Test Wallet",
  rdns: "com.example.wallet",
  standard: "VexaniumProvider",
  version: "1.1.0",
  chains: [VEXANIUM_MAINNET_SCOPE],
  capabilities: ["vex.accounts", "vex.signTransaction"],
};

// 1. Pair + approve through the live relay, origin verified via Cloudflare + nginx.
const dappStorage = mem(),
  walletStorage = mem();
const pairing = createPairing({
  relayUrl,
  metadata: { name: "Live Test", url: "https://app.example" },
  chains: [VEXANIUM_MAINNET_SCOPE],
  storage: dappStorage,
  webSocket: ws("https://app.example"),
});
assert.match(pairing.uri, /^wsc:[0-9a-f]{64}\?pub=/);
await wait(800);
let wallet = createConnectWallet({
  wallet: { name: "Live Test Wallet" },
  relayUrls: [relayUrl],
  storage: walletStorage,
  webSocket: ws(),
});
const proposal = await wallet.inspect(pairing.uri);
assert.equal(proposal.origin.status, "verified", `origin ${JSON.stringify(proposal.origin)}`);
lap("inspect ok, origin verified");
const walletSession = await proposal.approve(info);
const handler = async (r) => {
  if (r.method === "vex_getAccounts") return ["alice"];
  throw Object.assign(new Error("User rejected"), { code: 4001 });
};
walletSession.setRequestHandler(handler);
const provider = createConnectVexaniumProvider(await pairing.approved);
lap("approved");

// 2. Requests round-trip, error code mapping.
assert.deepEqual(await provider.request({ method: "vex_getAccounts" }), ["alice"]);
lap("request round-trip");
await assert.rejects(
  provider.request({ method: "vex_signTransaction" }),
  (e) => isVexaniumProviderError(e) && e.code === 4001,
);
lap("4001 mapped");

// 3. Wallet goes offline; request is held by the relay and answered after the wallet restores.
wallet.close();
await wait(500);
const pending = provider.request({ method: "vex_getAccounts" });
await wait(1500);
wallet = createConnectWallet({
  wallet: { name: "Live Test Wallet" },
  relayUrls: [relayUrl],
  storage: walletStorage,
  webSocket: ws(),
});
const [restored] = await wallet.restoreSessions();
restored.setRequestHandler(handler);
assert.deepEqual(await pending, ["alice"]);
lap("offline mailbox delivered after wallet restore");

// 4. dApp reload: restore from storage and keep working.
provider.session.close();
const back = await restoreConnectSession({
  storage: dappStorage,
  webSocket: ws("https://app.example"),
});
assert.ok(back);
const p2 = createConnectVexaniumProvider(back);
assert.deepEqual(await p2.request({ method: "vex_getAccounts" }), ["alice"]);
lap("dApp reload restore");

// 5. A spoofing site cannot reuse the topic.
const evil = new WebSocket(relayUrl, "wsc.v1", { headers: { origin: "https://evil.example" } });
const evilFrame = await new Promise((res) => {
  evil.on("open", () => evil.send(JSON.stringify({ op: "join", topic: back.topic, role: "dapp" })));
  evil.on("message", (d) => res(JSON.parse(String(d))));
});
assert.equal(evilFrame.code, "ORIGIN_MISMATCH");
evil.close();
lap("origin hijack refused");

// 6. Disconnect ends both sides.
const ended = new Promise((r) => p2.on("disconnect", r));
await restored.disconnect("done");
assert.equal((await ended).code, 4900);
await assert.rejects(p2.request({ method: "vex_getAccounts" }), (e) => e.code === 4900);
lap("disconnect propagated");
wallet.close();
console.log("LIVE_E2E_PASS");
