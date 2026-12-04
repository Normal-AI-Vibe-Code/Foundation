/**
 * The backend seam: the one module every call that used to go to Josh's Foundation server goes
 * through (`/api`, `/auth`, `/files`, `/sync`, `/machines`, `/mcp`, ChatForm's server, …).
 *
 * The app talks only to flowform-server, and only from Rust (the server sends no CORS headers,
 * and the session token stays in Rust and the OS keychain). So each call either
 *  - **maps to a flowform-server operation** through a Tauri command (`native.ts` →
 *    src-tauri/src/flowform/commands.rs), or
 *  - **answers "To be implemented"** (`NotImplementedError`, status 501), which the UI draws as a
 *    grayed-out surface (ToBeImplemented.tsx) or says in its toast.
 *
 * `lib/api.ts` keeps its exports (Josh's ~90 callers are unchanged) and sends everything here;
 * `guard.ts` catches the calls that bypass it (a bare `fetch`, `new WebSocket`, XHR, EventSource
 * to a Foundation path). What maps today (M1):
 *
 * | Foundation call       | flowform-server                    | command               |
 * |-----------------------|------------------------------------|-----------------------|
 * | GET /api/me           | GET /auth/me (session restore)     | flowform_session      |
 * | GET /api/boards       | GET /rooms                         | flowform_list_rooms   |
 * | POST /auth/logout     | POST /auth/logout + keychain entry | flowform_sign_out     |
 * | Google sign-in        | loopback /auth/google/start        | flowform_sign_in_*    |
 * | GET /auth/config      | (answered here: how to sign in)    | —                     |
 * | a room (read-only)    | /ws/:room, foundation-v6 (M2)      | flowform_open_room    |
 * | a board's media       | /media/url, /rooms/:r/assets/:f/url | flowform_media_url, flowform_asset_url |
 * | is the server up      | GET /maintenance                   | flowform_ping         |
 *
 * Rooms are drawn by sync/board.ts through `flowform/roomBridge.ts`; media by `flowform/media.ts`.
 */
import type { UserInfo } from "@foundation/protocol";
import type { BoardRow } from "../lib/grids";
import { BackendError, NotImplementedError } from "./errors";
import { clearGate, report, setProfile, setReachable } from "./gates";
import { toBoardRows, toProfile, toUserInfo, type FlowformMe, type FlowformRoom } from "./mapping";
import { call, inDesktopApp } from "./native";
import { currentServer, isLoopback } from "./targets";

export { ApiError, BackendError, NotImplementedError, TO_BE_IMPLEMENTED, isNotImplemented } from "./errors";

/** the flowform-server this page talks to (fixed per load: changing it reloads) */
export const server = () => currentServer();

async function run<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    const out = await call<T>(server(), cmd, { server: server(), ...args });
    clearGate();
    return out;
  } catch (e) {
    throw report(e);
  }
}

// ---------- the shell's operations ----------

/** session restore: who's signed in on this server (the keychain's session, checked with /auth/me) */
export async function session(): Promise<UserInfo | null> {
  const me = await run<FlowformMe | null>("flowform_session");
  setProfile(me ? toProfile(me, server()) : null);
  return me ? toUserInfo(me) : null;
}

/** `GET /rooms`, as the grid list */
export async function rooms(): Promise<BoardRow[]> {
  return toBoardRows(await run<FlowformRoom[]>("flowform_list_rooms"));
}

/** sign out: the server forgets the session and the keychain entry goes (even if the server can't be reached) */
export async function signOut(): Promise<{ serverConfirmed: boolean }> {
  const r = await run<{ serverConfirmed: boolean }>("flowform_sign_out");
  setProfile(null);
  return r;
}

/** whether the server answers (public `GET /maintenance`, from Rust); kept in the shell state */
export async function ping(): Promise<boolean> {
  try {
    const r = await call<{ reachable: boolean; maintenance: boolean }>(server(), "flowform_ping", { server: server() });
    setReachable(r.reachable);
    return r.reachable;
  } catch {
    return false;
  }
}

const PING_MS = 10_000;
let pinging: ReturnType<typeof setInterval> | null = null;
/** ask every 10 s (and when the window comes back), so the server panel says when the server is down */
export function watchReachability() {
  if (pinging || !inDesktopApp()) return;
  void ping();
  pinging = setInterval(() => void ping(), PING_MS);
  window.addEventListener("online", () => void ping());
  window.addEventListener("focus", () => void ping());
}

/** how sign-in works here (Josh's `/auth/config`): Google through flowform; email (dev sign-in) on a local server */
export function authConfig(): Promise<{ google: boolean; devLogin: boolean; flowform?: { url: string }; invite?: boolean; version?: string; minClient?: string | null }> {
  if (!inDesktopApp() && !overridden) return Promise.reject(new BackendError({ kind: "noDesktop" }, server()));
  return Promise.resolve({ google: true, devLogin: isLoopback(server()), flowform: { url: server() }, invite: false, minClient: null });
}
let overridden = false;
/** tests: authConfig answers without the desktop app */
export function setDesktopForTests(on: boolean) {
  overridden = on;
}

export interface SignInStart {
  url: string;
  poll: string;
  /** Josh's sign-in page shows a code the browser shows back; the loopback sign-in has none */
  code: string;
  expiresIn: number;
}

/** start a loopback sign-in: the page opens `url` in the system browser, then polls */
export async function signInBegin(loginHint?: string): Promise<SignInStart> {
  const r = await run<{ url: string; poll: string; expiresIn: number }>("flowform_sign_in_begin", { loginHint: loginHint ?? null });
  return { ...r, code: "" };
}

export async function signInPoll(poll: string): Promise<{ status: "pending" | "ok" | "error"; user?: UserInfo; error?: string }> {
  const r = await run<{ status: "pending" } | { status: "ok"; user: FlowformMe } | { status: "error"; error: import("./errors").ShellError }>("flowform_sign_in_poll", { poll });
  if (r.status === "ok") {
    setProfile(toProfile(r.user, server()));
    return { status: "ok", user: toUserInfo(r.user) };
  }
  if (r.status === "error") {
    report(new BackendError(r.error, server()));
    return { status: "error", error: new BackendError(r.error, server()).message };
  }
  return { status: "pending" };
}

export function signInCancel() {
  void run("flowform_sign_in_cancel").catch(() => {});
}

/**
 * Dev sign-in on a local flowform-server (`FLOWFORM_DEV_SIGN_IN=1`): the same loopback sign-in,
 * naming the account (`login_hint`); the server skips Google. The browser opens and closes on
 * its own.
 */
export async function signInAs(email: string, open: (url: string) => Promise<void>, timeoutMs = 60_000): Promise<UserInfo> {
  const { url, poll } = await signInBegin(email);
  await open(url);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const r = await signInPoll(poll);
    if (r.status === "ok" && r.user) return r.user;
    if (r.status === "error") throw new Error(r.error ?? "Sign-in didn't finish");
    await new Promise((ok) => setTimeout(ok, 300));
  }
  signInCancel();
  throw new Error("Sign-in timed out. Try again.");
}

// ---------- Josh's routes ----------

type Init = { method?: string; json?: unknown; signal?: AbortSignal | null };

/** the Foundation routes that map today, by "METHOD /path" */
const ROUTES: Record<string, (init: Init) => Promise<unknown>> = {
  "GET /api/me": async () => ({ user: await session() }),
  "GET /auth/config": () => authConfig(),
  "GET /api/boards": async () => ({ boards: await rooms() }),
  "POST /auth/logout": () => signOut(),
};

export function routeKey(path: string, method = "GET"): string {
  const p = path.split(/[?#]/)[0];
  return `${method.toUpperCase()} ${p}`;
}

/** whether a Foundation call maps to flowform-server today */
export function implemented(path: string, method = "GET"): boolean {
  return routeKey(path, method) in ROUTES;
}

/** `lib/api.ts`'s `api()`: a Foundation route, answered by flowform-server or "To be implemented" */
export async function request<T>(path: string, init: Init = {}): Promise<T> {
  const route = ROUTES[routeKey(path, init.method)];
  if (!route) throw new NotImplementedError(path);
  return (await route(init)) as T;
}
