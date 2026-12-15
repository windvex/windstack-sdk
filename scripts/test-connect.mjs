import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CONNECT_ERROR_CODES,
  ConnectError,
  createConnectWallet,
  createPairing,
  formatPairingToken,
  formatPairingUri,
  parsePairingToken,
  parsePairingUri,
  restoreConnectSession,
} from "@windstack/connect";
import { createConnectRelay } from "@windstack/connect-relay";
import { createConnectVexaniumProvider, isVexaniumProviderError } from "@windstack/vexanium";
import WebSocket from "ws";

import { SecureChannel } from "../packages/connect/dist/channel.js";
import { RelayConnection } from "../packages/connect/dist/relay-client.js";
import {
  deriveConnectSessionKeys,
  generateConnectKeyPair,
  openConnectMessage,
  sealConnectMessage,
} from "../packages/connect/dist/crypto.js";

const DAPP = {
  name: "Example DEX",
  url: "https://app.example",
  icon: "https://app.example/icon.png",
};
const WALLET = { name: "Test Wallet", icon: "https://wallet.example/icon.png" };
const CHAIN = "vexanium:f9f432b1851b5c17";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function socketFactory(origin) {
  return (url, protocol) => new WebSocket(url, protocol, origin ? { headers: { origin } } : {});
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 5_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await wait(20);
  }
  throw new Error("Timed out waiting for condition");
}

async function startRelay(stateFile, port = 0) {
  const relay = createConnectRelay({ port, stateFile });
  const bound = await relay.ready;
  return { relay, port: bound, url: `ws://127.0.0.1:${bound}` };
}

async function pairPeers(relayUrl, options = {}) {
  const dappStorage = memoryStorage();
  const walletStorage = memoryStorage();
  const pairing = createPairing({
    relayUrl,
    metadata: options.metadata ?? DAPP,
    chains: [CHAIN],
    storage: dappStorage,
    webSocket: socketFactory(options.origin ?? "https://app.example"),
  });
  const wallet = createConnectWallet({
    wallet: WALLET,
    relayUrls: [relayUrl],
    storage: walletStorage,
    webSocket: socketFactory(),
  });
  await wait(100);
  const proposal = await wallet.inspect(pairing.uri);
  return { pairing, wallet, proposal, dappStorage, walletStorage };
}

/** Raw relay client, to act as an attacker or replay captured frames. */
async function rawClient(url, origin) {
  const socket = new WebSocket(url, "wsc.v1", origin ? { headers: { origin } } : {});
  const frames = [];
  socket.on("message", (data) => frames.push(JSON.parse(String(data))));
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, frames, send: (frame) => socket.send(JSON.stringify(frame)) };
}

test("keys are directional and ciphertexts open only in their exact slot", () => {
  const dapp = generateConnectKeyPair();
  const wallet = generateConnectKeyPair();
  const topic = new Uint8Array(32).fill(7);
  const common = { topic, dappPublicKey: dapp.publicKey, walletPublicKey: wallet.publicKey };
  const dappKeys = deriveConnectSessionKeys({ ...common, role: "dapp", secretKey: dapp.secretKey });
  const walletKeys = deriveConnectSessionKeys({
    ...common,
    role: "wallet",
    secretKey: wallet.secretKey,
  });
  assert.deepEqual(dappKeys.send, walletKeys.receive);
  assert.deepEqual(dappKeys.receive, walletKeys.send);
  assert.notDeepEqual(dappKeys.send, dappKeys.receive);

  const t = "ab".repeat(32);
  const sealed = sealConnectMessage(dappKeys.send, t, "dapp", 3, '{"t":"x"}');
  assert.equal(openConnectMessage(walletKeys.receive, t, "dapp", 3, sealed), '{"t":"x"}');
  assert.equal(
    openConnectMessage(walletKeys.receive, t, "dapp", 4, sealed),
    null,
    "seq is authenticated",
  );
  assert.equal(
    openConnectMessage(walletKeys.receive, "cd".repeat(32), "dapp", 3, sealed),
    null,
    "topic is authenticated",
  );
  assert.equal(
    openConnectMessage(walletKeys.receive, t, "wallet", 3, sealed),
    null,
    "sender is authenticated",
  );
  assert.equal(
    openConnectMessage(dappKeys.receive, t, "dapp", 3, sealed),
    null,
    "no reflection to the sender",
  );
});

test("pairing links and compact codes round-trip and reject unsafe input", () => {
  const pair = generateConnectKeyPair();
  const uri = {
    topic: "0f".repeat(32),
    dappPublicKey: pair.publicKey,
    relayUrl: "wss://relay.example",
  };
  const parsed = parsePairingUri(formatPairingUri(uri));
  assert.equal(parsed.topic, uri.topic);
  assert.deepEqual(parsed.dappPublicKey, uri.dappPublicKey);
  assert.equal(parsed.relayUrl, "wss://relay.example");
  const token = formatPairingToken(uri);
  assert.equal(token.length, 86);
  assert.deepEqual(
    parsePairingToken(token, "wss://relay.example").dappPublicKey,
    uri.dappPublicKey,
  );
  assert.throws(() => parsePairingUri(formatPairingUri(uri).replace("wss%3A", "ws%3A")), /wss/u);
  assert.throws(() => parsePairingUri("wsc:zz?pub=x&relay=wss://r.example"), ConnectError);
  assert.throws(
    () => parsePairingUri(`wsc:${uri.topic}?pub=AAAA&relay=wss://r.example`),
    ConnectError,
  );
});

test("connect, request, verified origin, and wallet-initiated disconnect", async () => {
  const { relay, url } = await startRelay();
  try {
    const { pairing, wallet, proposal } = await pairPeers(url);
    assert.equal(proposal.metadata.name, DAPP.name);
    assert.deepEqual(proposal.chains, [CHAIN]);
    assert.equal(proposal.origin.status, "verified");

    const walletSession = await proposal.approve({ accounts: ["alice@active"] });
    const dappSession = await pairing.approved;
    assert.deepEqual(dappSession.session, { accounts: ["alice@active"] });
    assert.equal(dappSession.wallet.name, WALLET.name);

    walletSession.setRequestHandler(async (request) => {
      if (request.method === "fail")
        throw Object.assign(new Error("User rejected"), { code: 4001 });
      return { echo: request.params };
    });
    assert.deepEqual(await dappSession.request("echo", { n: 1 }), { echo: { n: 1 } });
    await assert.rejects(dappSession.request("fail"), (error) => {
      assert.equal(error.code, CONNECT_ERROR_CODES.REQUEST_FAILED);
      assert.equal(error.remoteCode, "4001");
      return true;
    });

    const ended = new Promise((resolve) => dappSession.on("end", resolve));
    await walletSession.disconnect("bye");
    assert.match(await ended, /bye|ended/u);
    await assert.rejects(dappSession.request("echo"), { code: CONNECT_ERROR_CODES.SESSION_ENDED });
    wallet.close();
  } finally {
    await relay.close();
  }
});

test("a spoofed dApp identity is flagged and cannot be approved by default", async () => {
  const { relay, url } = await startRelay();
  try {
    const { pairing, wallet, proposal } = await pairPeers(url, { origin: "https://evil.example" });
    assert.equal(proposal.origin.status, "mismatch");
    assert.equal(proposal.origin.attested, "https://evil.example");
    await assert.rejects(proposal.approve({}), { code: CONNECT_ERROR_CODES.ORIGIN_MISMATCH });
    pairing.cancel();
    wallet.close();
  } finally {
    await relay.close();
  }
});

test("rejected, cancelled, and untrusted-relay pairings fail cleanly", async () => {
  const { relay, url } = await startRelay();
  try {
    const first = await pairPeers(url);
    await first.proposal.reject("No thanks");
    await assert.rejects(first.pairing.approved, { code: CONNECT_ERROR_CODES.PAIRING_REJECTED });
    first.wallet.close();

    const second = createPairing({
      relayUrl: url,
      metadata: DAPP,
      chains: [CHAIN],
      storage: null,
      webSocket: socketFactory("https://app.example"),
    });
    await wait(100);
    second.cancel();
    await assert.rejects(second.approved, { code: CONNECT_ERROR_CODES.PAIRING_CANCELLED });
    await wait(100);
    const late = createConnectWallet({
      wallet: WALLET,
      relayUrls: [url],
      storage: memoryStorage(),
      webSocket: socketFactory(),
    });
    await assert.rejects(late.inspect(second.uri), { code: CONNECT_ERROR_CODES.PAIRING_EXPIRED });

    const picky = createConnectWallet({
      wallet: WALLET,
      relayUrls: ["wss://trusted.example"],
      storage: memoryStorage(),
      webSocket: socketFactory(),
    });
    await assert.rejects(picky.inspect(second.uri), { code: CONNECT_ERROR_CODES.INVALID_RELAY });
    late.close();
    picky.close();
  } finally {
    await relay.close();
  }
});

test("replayed, duplicated, and expired requests never run twice or late", async () => {
  const { relay, url } = await startRelay();
  try {
    const { pairing, wallet, proposal, dappStorage } = await pairPeers(url);
    const walletSession = await proposal.approve({});
    const dappSession = await pairing.approved;
    let calls = 0;
    walletSession.setRequestHandler(async () => {
      calls += 1;
      return { signed: calls };
    });

    // Capture the real request as the relay delivered it to the wallet.
    const spy = await rawClient(url);
    spy.send({ op: "join", topic: dappSession.topic, role: "wallet" });
    assert.deepEqual(await dappSession.request("sign", { tx: 1 }), { signed: 1 });
    await until(() => spy.frames.some((frame) => frame.op === "msg" && frame.msg.from === "dapp"));
    const captured = spy.frames.find(
      (frame) => frame.op === "msg" && frame.msg.from === "dapp",
    ).msg;

    // 1. Exact replay through the relay: stored once, never redelivered.
    const attacker = await rawClient(url, "https://app.example");
    attacker.send({ op: "join", topic: dappSession.topic, role: "dapp" });
    attacker.send({ op: "send", topic: dappSession.topic, msg: captured });
    // 2. Same ciphertext under a fresh sequence: fails authentication.
    attacker.send({
      op: "send",
      topic: dappSession.topic,
      msg: { ...captured, seq: 99, id: "dapp:99" },
    });
    await wait(300);
    assert.equal(calls, 1, "a replay must not reach the handler");

    // 3. Same request id resent legitimately: the stored answer comes back, the handler does not rerun.
    const stored = JSON.parse(dappStorage.map.get("windstack:connect:session:v1"));
    const channel = SecureChannel.restore(stored.channel);
    const inner = await new Promise((resolve) => {
      const listener = (data) => {
        const frame = JSON.parse(String(data));
        if (frame.op !== "msg" || frame.msg.from !== "wallet") return;
        const body = channel.open(frame.msg);
        if (body?.t === "res") {
          attacker.socket.off("message", listener);
          resolve(body);
        }
      };
      attacker.socket.on("message", listener);
      const id = "dup-request";
      attacker.send({
        op: "send",
        topic: dappSession.topic,
        msg: channel.seal({ t: "req", id, method: "sign", params: {}, exp: Date.now() + 60_000 }),
      });
      setTimeout(() => {
        attacker.send({
          op: "send",
          topic: dappSession.topic,
          msg: channel.seal({ t: "req", id, method: "sign", params: {}, exp: Date.now() + 60_000 }),
        });
      }, 200);
    });
    assert.equal(inner.ok, true);
    await wait(400);
    assert.equal(calls, 2, "the duplicate id ran once and was answered from memory");

    // 4. An expired request is refused without prompting.
    const expired = await new Promise((resolve) => {
      const listener = (data) => {
        const frame = JSON.parse(String(data));
        if (frame.op !== "msg" || frame.msg.from !== "wallet") return;
        const body = channel.open(frame.msg);
        if (body?.t === "res" && body.id === "old") {
          attacker.socket.off("message", listener);
          resolve(body);
        }
      };
      attacker.socket.on("message", listener);
      attacker.send({
        op: "send",
        topic: dappSession.topic,
        msg: channel.seal({ t: "req", id: "old", method: "sign", exp: Date.now() - 1 }),
      });
    });
    assert.equal(expired.ok, false);
    assert.equal(expired.error.code, CONNECT_ERROR_CODES.REQUEST_EXPIRED);
    assert.equal(calls, 2);

    spy.socket.close();
    attacker.socket.close();
    dappSession.close();
    wallet.close();
  } finally {
    await relay.close();
  }
});

test("a request waits for an offline wallet and survives a relay restart", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wsc-"));
  const stateFile = path.join(dir, "relay.json");
  let { relay, url, port } = await startRelay(stateFile);
  try {
    const { pairing, wallet, proposal, walletStorage, dappStorage } = await pairPeers(url);
    await proposal.approve({ ok: true });
    // The page with the first session goes away, and so does the wallet app.
    (await pairing.approved).close();
    wallet.close();

    // The dApp reloads and restores its session from storage.
    const restored = await restoreConnectSession({
      storage: dappStorage,
      webSocket: socketFactory("https://app.example"),
    });
    assert.ok(restored);
    const pending = restored.request("sign", { tx: 2 }, { timeoutMs: 20_000 });
    await wait(300);

    // The relay restarts while the request is undelivered.
    await relay.close();
    ({ relay } = await startRelay(stateFile, port));

    // The wallet comes back later and attaches its UI handler after restoring.
    const back = createConnectWallet({
      wallet: WALLET,
      relayUrls: [url],
      storage: walletStorage,
      webSocket: socketFactory(),
    });
    const [session] = await back.restoreSessions();
    assert.ok(session);
    await wait(300);
    session.setRequestHandler(async (request) => ({ late: request.params }));
    assert.deepEqual(await pending, { late: { tx: 2 } });

    await restored.disconnect();
    back.close();
  } finally {
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a connected wallet works as a VexaniumProvider with standard error codes", async () => {
  const { relay, url } = await startRelay();
  try {
    const { pairing, wallet, proposal } = await pairPeers(url);
    const providerInfo = {
      uuid: "6f1d1c52-6a8e-4b4c-9d55-0c3e7f9a1b20",
      name: "Test Wallet",
      rdns: "com.example.wallet",
      standard: "VexaniumProvider",
      version: "1.1.0",
      chains: ["antelope:f9f432b1851b5c179d2091a96f593aae"],
      capabilities: ["vex.accounts", "vex.signTransaction"],
    };
    const walletSession = await proposal.approve(providerInfo);
    walletSession.setRequestHandler(async (request) => {
      if (request.method === "vex_getAccounts") return ["alice"];
      throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    });
    const provider = createConnectVexaniumProvider(await pairing.approved);
    assert.equal(provider.providerInfo.rdns, "com.example.wallet");
    assert.deepEqual(await provider.request({ method: "vex_getAccounts" }), ["alice"]);
    await assert.rejects(provider.request({ method: "vex_signTransaction" }), (error) => {
      assert.ok(isVexaniumProviderError(error));
      assert.equal(error.code, 4001);
      return true;
    });

    const changed = new Promise((resolve) => provider.on("accountsChanged", resolve));
    await walletSession.emit("accountsChanged", ["bob"]);
    assert.deepEqual(await changed, ["bob"]);

    const disconnected = new Promise((resolve) => provider.on("disconnect", resolve));
    await walletSession.disconnect("Wallet locked");
    assert.equal((await disconnected).code, 4900);
    wallet.close();
  } finally {
    await relay.close();
  }
});

test("closing while the socket is still connecting never throws", async () => {
  // A server that accepts TCP but never answers the WebSocket handshake.
  const sockets = new Set();
  const server = createServer((socket) => sockets.add(socket));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const uncaught = [];
  const onUncaught = (error) => uncaught.push(error);
  process.on("uncaughtException", onUncaught);
  try {
    const relay = new RelayConnection(`ws://127.0.0.1:${server.address().port}`, {
      webSocket: socketFactory(),
    });
    relay.join("ab".repeat(32), "dapp");
    await wait(50);
    relay.close();
    await wait(300);
    assert.equal(relay.currentStatus, "closed");
    assert.deepEqual(uncaught, []);
  } finally {
    process.off("uncaughtException", onUncaught);
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
