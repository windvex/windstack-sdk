/**
 * WindStack SDK
 * Created by Gilang Ramadan
 * Copyright (c) 2026 PT WIND KRIPTOGRAFI TEKNOLOGI
 * SPDX-License-Identifier: MIT
 */

import { encode } from "uqr";

import type { ConnectDappSession, ConnectPairing, PairingStatus } from "./dapp.js";
import { CONNECT_ERROR_CODES, ConnectError } from "./errors.js";

export type ConnectModalWallet = Readonly<{
  name: string;
  /** https image URL. */
  icon: string;
  /** Builds the link that opens this wallet with the pairing. */
  link: (pairing: { uri: string; token: string }) => string;
}>;

export type ConnectModalOptions = Readonly<{
  pairing: ConnectPairing;
  title?: string;
  subtitle?: string;
  /** https image shown in the middle of the QR code. */
  logo?: string;
  wallets?: readonly ConnectModalWallet[];
  theme?: "light" | "dark" | "auto";
  /** CSS color for buttons and highlights. */
  accent?: string;
  container?: HTMLElement;
}>;

export type ConnectModal = Readonly<{
  /** Resolves with the approved session; rejects when the user closes the modal or the code expires. */
  session: Promise<ConnectDappSession>;
  close(): void;
}>;

const SVG_NS = "http://www.w3.org/2000/svg";
const SAFE_COLOR_RE =
  /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab)\([\d\s.,%/a-z-]+\)|[a-z]{3,20})$/iu;

function safeImage(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value, globalThis.location?.href);
    return url.protocol === "https:" || url.origin === globalThis.location?.origin
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function safeLink(value: string) {
  const match = /^([a-z][a-z0-9+.-]*):/iu.exec(value);
  if (!match || /^(javascript|data|vbscript|file|blob):$/iu.test(match[0])) return undefined;
  return /[\s<>"'`]/u.test(value) ? undefined : value;
}

/** Corner radius of a module run, in modules. Runs stay joined so scanners see solid timing patterns. */
const MODULE_RADIUS = 0.25;

function roundedRun(x: number, y: number, width: number) {
  const r = MODULE_RADIUS;
  const inner = width - 2 * r;
  const side = 1 - 2 * r;
  return `M${x + r} ${y}h${inner}a${r} ${r} 0 0 1 ${r} ${r}v${side}a${r} ${r} 0 0 1 ${-r} ${r}h${-inner}a${r} ${r} 0 0 1 ${-r} ${-r}v${-side}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

/**
 * QR code as SVG: horizontal runs of modules drawn as joined, softly rounded
 * bars, with styled finder eyes. Always dark on white: scanners need the
 * contrast. Error correction M keeps the code sparse; the logo covers well
 * under its 15% recovery budget.
 */
function renderQr(text: string, withLogo: boolean): SVGSVGElement {
  const qr = encode(text, { ecc: "M", border: 0 });
  const size = qr.size;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("shape-rendering", "geometricPrecision");
  svg.setAttribute("aria-hidden", "true");
  const logoSpan = withLogo ? Math.max(5, Math.round(size * 0.2) | 1) : 0;
  const logoStart = (size - logoSpan) / 2;
  const inLogo = (x: number, y: number) =>
    withLogo &&
    x >= logoStart &&
    x < logoStart + logoSpan &&
    y >= logoStart &&
    y < logoStart + logoSpan;
  const isFinder = (x: number, y: number) =>
    (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
  const dark = (x: number, y: number) => qr.data[y][x] && !isFinder(x, y) && !inLogo(x, y);

  let runs = "";
  for (let y = 0; y < size; y += 1) {
    let x = 0;
    while (x < size) {
      if (!dark(x, y)) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < size && dark(x, y)) x += 1;
      runs += roundedRun(start, y, x - start);
    }
  }
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", runs);
  path.setAttribute("fill", "#0b1020");
  svg.append(path);

  for (const [fx, fy] of [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ]) {
    const outer = document.createElementNS(SVG_NS, "rect");
    outer.setAttribute("x", String(fx + 0.5));
    outer.setAttribute("y", String(fy + 0.5));
    outer.setAttribute("width", "6");
    outer.setAttribute("height", "6");
    outer.setAttribute("rx", "1.9");
    outer.setAttribute("fill", "none");
    outer.setAttribute("stroke", "#0b1020");
    outer.setAttribute("stroke-width", "1");
    const inner = document.createElementNS(SVG_NS, "rect");
    inner.setAttribute("x", String(fx + 2));
    inner.setAttribute("y", String(fy + 2));
    inner.setAttribute("width", "3");
    inner.setAttribute("height", "3");
    inner.setAttribute("rx", "1");
    inner.setAttribute("fill", "var(--wsc-accent)");
    svg.append(outer, inner);
  }
  return svg;
}

const STYLE = `
:host{all:initial}
*{box-sizing:border-box;margin:0;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
.backdrop{position:fixed;inset:0;z-index:2147483646;display:grid;place-items:center;padding:16px;background:rgba(8,12,24,.46);backdrop-filter:blur(10px) saturate(140%);-webkit-backdrop-filter:blur(10px) saturate(140%);animation:fade .18s ease-out}
.card{--bg:#ffffff;--fg:#0b1020;--muted:#667085;--line:rgba(15,23,42,.08);--soft:#f4f6fb;width:min(380px,100%);max-height:calc(100vh - 32px);overflow:auto;border-radius:28px;background:var(--bg);color:var(--fg);box-shadow:0 30px 80px -20px rgba(8,12,24,.45),0 0 0 1px var(--line);padding:20px 20px 18px;animation:rise .22s cubic-bezier(.2,.9,.3,1.2)}
.card.dark{--bg:#12151f;--fg:#f3f5fa;--muted:#98a2b3;--line:rgba(255,255,255,.08);--soft:#1b1f2c}
@media (prefers-color-scheme:dark){.card.auto{--bg:#12151f;--fg:#f3f5fa;--muted:#98a2b3;--line:rgba(255,255,255,.08);--soft:#1b1f2c}}
.head{display:flex;align-items:center;justify-content:space-between;gap:12px}
h2{font-size:17px;font-weight:650;letter-spacing:-.01em}
.sub{margin-top:4px;font-size:13px;line-height:1.45;color:var(--muted)}
.x{flex:none;display:grid;place-items:center;width:34px;height:34px;border:0;border-radius:12px;background:var(--soft);color:var(--muted);cursor:pointer;transition:background .15s,color .15s}
.x:hover{color:var(--fg)}
.qr{position:relative;margin:16px auto 0;width:100%;aspect-ratio:1;max-width:300px;padding:16px;border-radius:22px;background:#fff;box-shadow:0 0 0 1px rgba(15,23,42,.06),0 12px 32px -16px rgba(8,12,24,.25)}
.qr svg{display:block;width:100%;height:100%;transition:filter .25s,opacity .25s}
.qr.dim svg{filter:blur(4px);opacity:.35}
.logo{position:absolute;left:50%;top:50%;width:17%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:24%;background:#fff;padding:5%;box-shadow:0 2px 10px rgba(8,12,24,.12)}
.logo img{display:block;width:100%;height:100%;object-fit:contain;border-radius:18%}
.state{position:absolute;inset:0;display:none;place-items:center;text-align:center;padding:24px;color:#0b1020;font-size:14px;font-weight:600}
.qr.dim .state{display:grid}
.status{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:14px;font-size:13px;font-weight:550}
.dot{width:8px;height:8px;border-radius:50%;color:var(--wsc-accent);background:currentColor;box-shadow:0 0 0 0 currentColor;animation:pulse 1.6s infinite}
.status.ok .dot{color:#12b76a;animation:none}
.status.err .dot{color:#f04438;animation:none}
.status.wait .dot{color:#f79009}
.timer{margin-top:4px;text-align:center;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.wallets{display:grid;gap:8px;margin-top:16px}
.wallet{display:flex;align-items:center;gap:12px;width:100%;padding:10px 12px;border:0;border-radius:16px;background:var(--soft);color:var(--fg);font-size:14px;font-weight:600;text-decoration:none;cursor:pointer;transition:transform .12s,background .15s}
.wallet:active{transform:scale(.98)}
.wallet img{width:32px;height:32px;border-radius:10px;object-fit:cover}
.wallet span{flex:1;text-align:left}
.wallet i{font-style:normal;color:var(--wsc-accent);font-size:13px}
.actions{display:flex;gap:8px;margin-top:12px}
.btn{flex:1;height:44px;border:0;border-radius:14px;font-size:14px;font-weight:600;cursor:pointer;transition:transform .12s,opacity .15s}
.btn:active{transform:scale(.98)}
.btn.primary{background:var(--wsc-accent);color:#fff}
.btn.ghost{background:var(--soft);color:var(--fg)}
.foot{margin-top:14px;display:flex;align-items:center;justify-content:center;gap:6px;font-size:11px;color:var(--muted)}
.card:focus{outline:none}
button:focus-visible,a:focus-visible{outline:2px solid var(--wsc-accent);outline-offset:2px}
@keyframes fade{from{opacity:0}}
@keyframes rise{from{opacity:0;transform:translateY(10px) scale(.98)}}
@keyframes pulse{70%{box-shadow:0 0 0 7px transparent}100%{box-shadow:0 0 0 0 transparent}}
@media (prefers-reduced-motion:reduce){.backdrop,.card,.dot{animation:none}}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Shows the pairing as a QR code with wallet shortcuts, and resolves when the
 * wallet approves. Closing the modal cancels the pairing.
 */
export function openConnectModal(options: ConnectModalOptions): ConnectModal {
  const { pairing } = options;
  const host = el("div");
  host.setAttribute("data-windstack-connect", "");
  const root = host.attachShadow({ mode: "open" });
  const style = el("style");
  style.textContent = STYLE;

  const backdrop = el("div", "backdrop");
  const card = el("div", `card ${options.theme ?? "auto"}`);
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "wsc-title");
  const accent = options.accent && SAFE_COLOR_RE.test(options.accent) ? options.accent : "#3b5bfd";
  card.style.setProperty("--wsc-accent", accent);

  const head = el("div", "head");
  const titles = el("div");
  const title = el("h2", undefined, options.title ?? "Connect wallet");
  title.id = "wsc-title";
  titles.append(title, el("p", "sub", options.subtitle ?? "Scan with your wallet app to connect."));
  const closeButton = el("button", "x");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  head.append(titles, closeButton);

  const logo = safeImage(options.logo);
  const qrBox = el("div", "qr");
  qrBox.setAttribute("role", "img");
  qrBox.setAttribute("aria-label", "Connection QR code");
  qrBox.append(renderQr(pairing.uri, Boolean(logo)));
  if (logo) {
    const badge = el("div", "logo");
    const image = el("img");
    image.src = logo;
    image.alt = "";
    badge.append(image);
    qrBox.append(badge);
  }
  const stateText = el("div", "state");
  qrBox.append(stateText);

  const status = el("div", "status");
  const statusText = el("span", undefined, "Waiting for your wallet…");
  status.append(el("span", "dot"), statusText);
  const timer = el("div", "timer");

  const wallets = el("div", "wallets");
  for (const wallet of options.wallets ?? []) {
    const href = safeLink(wallet.link({ uri: pairing.uri, token: pairing.token }));
    const icon = safeImage(wallet.icon);
    if (!href || !icon) continue;
    const link = el("a", "wallet");
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const image = el("img");
    image.src = icon;
    image.alt = "";
    link.append(image, el("span", undefined, wallet.name), el("i", undefined, "Open"));
    wallets.append(link);
  }

  const actions = el("div", "actions");
  const copy = el("button", "btn ghost", "Copy link");
  copy.type = "button";
  actions.append(copy);

  const foot = el("div", "foot", "End-to-end encrypted · WindStack Connect");
  card.append(head, qrBox, status, timer);
  if (wallets.childElementCount) card.append(wallets);
  card.append(actions, foot);
  backdrop.append(card);
  root.append(style, backdrop);
  (options.container ?? document.body).append(host);
  // Focus the dialog itself: screen readers announce it, and no focus ring shows until the user tabs.
  card.tabIndex = -1;
  card.focus({ preventScroll: true });

  let finished = false;
  const setStatus = (kind: "" | "ok" | "err" | "wait", text: string) => {
    status.className = `status ${kind}`;
    statusText.textContent = text;
  };
  const showState = (text: string) => {
    qrBox.classList.add("dim");
    stateText.textContent = text;
  };
  const statusText0: Record<PairingStatus, [kind: "" | "wait", text: string]> = {
    waiting: ["", "Waiting for your wallet…"],
    "wallet-opened": ["wait", "Approve the connection in your wallet"],
    "relay-offline": ["wait", "Reconnecting…"],
  };
  const detachStatus = pairing.onStatus((value) => {
    if (!finished) setStatus(...statusText0[value]);
  });

  const tick = () => {
    const left = Math.max(0, pairing.expiresAt - Date.now());
    const minutes = Math.floor(left / 60_000);
    const seconds = Math.floor((left % 60_000) / 1000);
    timer.textContent =
      left > 0 ? `Code expires in ${minutes}:${String(seconds).padStart(2, "0")}` : "";
  };
  tick();
  const interval = setInterval(tick, 1000);

  const teardown = (delay = 0) => {
    finished = true;
    clearInterval(interval);
    detachStatus();
    document.removeEventListener("keydown", onKey, true);
    setTimeout(() => host.remove(), delay);
  };
  const close = () => {
    if (finished) return;
    teardown();
    pairing.cancel();
  };
  function onKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (finished) teardown();
      else close();
    }
  }
  document.addEventListener("keydown", onKey, true);
  closeButton.addEventListener("click", close);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
  });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(pairing.uri);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Copy failed";
    }
    setTimeout(() => {
      copy.textContent = "Copy link";
    }, 1600);
  });

  const session = pairing.approved.then(
    (approved) => {
      setStatus("ok", `Connected to ${approved.wallet.name}`);
      showState("Connected");
      teardown(650);
      return approved;
    },
    (error: unknown) => {
      if (!finished) {
        const expired =
          error instanceof ConnectError && error.code === CONNECT_ERROR_CODES.PAIRING_EXPIRED;
        const message = expired
          ? "This code expired"
          : error instanceof Error
            ? error.message
            : "Connection failed";
        setStatus("err", message);
        showState(expired ? "Code expired" : "Not connected");
        timer.textContent = "";
        finished = true;
        clearInterval(interval);
        detachStatus();
        copy.textContent = "Close";
        copy.className = "btn primary";
        copy.onclick = () => teardown();
        closeButton.onclick = () => teardown();
      }
      throw error;
    },
  );
  session.catch(() => undefined);

  return { session, close };
}
