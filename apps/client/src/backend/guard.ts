/**
 * The seam's net: Josh's UI also reaches his servers without `lib/api.ts` (a bare `fetch(serverUrl(…))`,
 * `new WebSocket`, an upload's XHR, an EventSource, ChatForm's own server). Installed once at boot,
 * this answers each of those with "To be implemented" instead of letting it leave the page, so
 * nothing talks to a Foundation or ChatForm server and every such call goes through the seam:
 *  - fetch → a 501 response, `{ "error": "To be implemented", "notImplemented": true }`
 *  - WebSocket / EventSource → a socket that fails at once (close code 4501)
 *  - XMLHttpRequest → a network error (status 0)
 *
 * What counts as a Foundation call (`foundationTarget`): a path of Josh's server on the page's own
 * origin (`/api/…`, `/auth/…`, `/files/…`, `/sync/…`, …: the page has no server of its own any more),
 * or anything at a Foundation or ChatForm server's origin. Everything else (the page's own assets,
 * map tiles, images on the web) is untouched; flowform-server is never called from the page at all.
 */
import { KNOWN_CHAT_SERVERS } from "../chat/serverLogic";
import { TO_BE_IMPLEMENTED } from "./errors";

/** Josh's server's routes (vite.config.ts proxied exactly these to it) */
const PREFIXES = ["/api/", "/auth/", "/files/", "/sync/", "/huddle/", "/machines/", "/vms/", "/host/", "/m/", "/mcp/"];
const EXACT = ["/api", "/auth", "/files", "/mcp", "/chat", "/host", "/huddle", "/machines", "/sync", "/vms"];

export function foundationPath(pathname: string): boolean {
  return EXACT.includes(pathname) || PREFIXES.some((p) => pathname.startsWith(p));
}

/** whether `url` (absolute or relative to `pageOrigin`) is a call to a Foundation or ChatForm server */
export function foundationTarget(url: string | URL, pageOrigin: string, serverOrigins: readonly string[]): boolean {
  let u: URL;
  let page: URL;
  try {
    page = new URL(pageOrigin);
    u = new URL(String(url), page);
  } catch {
    return false;
  }
  if (serverOrigins.includes(u.origin)) return true;
  // by scheme and host, not `origin`: the app's page is tauri://localhost, whose URL origin is "null"
  if (u.protocol !== page.protocol || u.host !== page.host) return false;
  return foundationPath(u.pathname);
}

const NOT_IMPLEMENTED_BODY = JSON.stringify({ error: TO_BE_IMPLEMENTED, notImplemented: true });

/** a socket-shaped object that fails at once, like a server that refused */
function deadSocket(url: string): EventTarget {
  const t = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(t, {
    url,
    readyState: 3,
    bufferedAmount: 0,
    protocol: "",
    extensions: "",
    binaryType: "blob",
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    send() {},
    close() {},
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  });
  setTimeout(() => {
    const err = new Event("error");
    (t.onerror as ((e: Event) => void) | null)?.(err);
    t.dispatchEvent(err);
    const close = Object.assign(new Event("close"), { code: 4501, reason: TO_BE_IMPLEMENTED, wasClean: false });
    (t.onclose as ((e: Event) => void) | null)?.(close);
    t.dispatchEvent(close);
  }, 0);
  return t;
}

let installed = false;

/** the origins of Josh's servers this build or device knew (the old Foundation server, ChatForm's) */
export function legacyServerOrigins(env: Record<string, string | undefined>, stored: (key: string) => string | null): string[] {
  const out = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    try {
      out.add(new URL(raw).origin);
    } catch {
      /* not an address */
    }
  };
  add(env.VITE_FOUNDATION_SERVER);
  add(env.VITE_CHATFORM_SERVER);
  add(stored("foundation-server"));
  add(stored("chatform-server"));
  for (const raw of JSON.parse(stored("chatform-servers") ?? "[]") as unknown[]) if (typeof raw === "string") add(raw);
  // the team's ChatForm server (chat/serverLogic.ts) and Foundation's own default port (server/model.ts)
  for (const s of KNOWN_CHAT_SERVERS) add(s.origin);
  add("http://localhost:4410");
  add("http://127.0.0.1:4410");
  add("http://localhost:4420");
  return [...out];
}

export function installGuard(serverOrigins: readonly string[]) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const page = `${window.location.protocol}//${window.location.host}`;
  const blocked = (url: string | URL) => foundationTarget(url, page, serverOrigins);

  const realFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? input : input.url;
    if (blocked(url)) return Promise.resolve(new Response(NOT_IMPLEMENTED_BODY, { status: 501, headers: { "content-type": "application/json" } }));
    return realFetch(input, init);
  };

  const RealWebSocket = window.WebSocket;
  const GuardedWebSocket = function (this: unknown, url: string | URL, protocols?: string | string[]) {
    if (blocked(String(url).replace(/^ws/, "http"))) return deadSocket(String(url));
    return new RealWebSocket(url, protocols);
  } as unknown as typeof WebSocket;
  Object.assign(GuardedWebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, prototype: RealWebSocket.prototype });
  window.WebSocket = GuardedWebSocket;

  if (typeof window.EventSource === "function") {
    const RealEventSource = window.EventSource;
    const GuardedEventSource = function (this: unknown, url: string | URL, init?: EventSourceInit) {
      if (blocked(url)) return deadSocket(String(url));
      return new RealEventSource(url, init);
    } as unknown as typeof EventSource;
    Object.assign(GuardedEventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2, prototype: RealEventSource.prototype });
    window.EventSource = GuardedEventSource;
  }

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const marked = new WeakSet<XMLHttpRequest>();
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    if (blocked(url)) marked.add(this);
    return (open as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: XMLHttpRequestBodyInit | null) {
    if (marked.has(this)) {
      setTimeout(() => {
        this.dispatchEvent(new ProgressEvent("error"));
        this.dispatchEvent(new ProgressEvent("loadend"));
      }, 0);
      return;
    }
    return send.call(this, body);
  };
}
