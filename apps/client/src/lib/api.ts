/**
 * The client's one door to its server, kept for Josh's ~90 callers. The server is now
 * **flowform-server**, and every call goes through the backend seam (src/backend): a route that
 * maps (session, the grid list, sign-in, sign-out) is answered by flowform-server from Rust; any
 * other answers "To be implemented" (`NotImplementedError`, status 501), which the UI draws grayed
 * out. Nothing here talks to a server itself any more: the page holds no session (it's in Rust and
 * the OS keychain) and flowform-server sends no CORS headers.
 *
 * `SERVER` is the flowform-server this device uses (the server switch, src/backend/targets.ts).
 * `serverUrl` and `wsUrl` keep Josh's paths on the page's own origin, where src/backend/guard.ts
 * answers them "To be implemented" instead of letting them leave.
 */

import type { AgentEvent, SearchHit, UserInfo } from "@foundation/protocol";
import * as backend from "../backend";
import { ApiError, NotImplementedError } from "../backend/errors";
import { BUILT_SERVER as BUILT_FLOWFORM, chooseServer as chooseFlowformServer, currentServer } from "../backend/targets";

export { ApiError } from "../backend/errors";

/** the server this build was made for */
export const BUILT_SERVER = BUILT_FLOWFORM;

export const SERVER = currentServer();

/** point this device at another flowform-server; the page reloads */
export function chooseServer(url: string) {
  chooseFlowformServer(url || BUILT_SERVER);
}

/** the server is another origin (always, now): the sign-in page takes the desktop's way */
export const BEARER = true;

/** the page never holds a session: it lives in Rust and the OS keychain */
export function bearerToken(): string | null {
  return null;
}

/** no Authorization header ever leaves the page */
export function authHeaders(): Record<string, string> {
  return {};
}

/** a path of Josh's server, on the page's own origin (the guard answers it "To be implemented") */
export function serverUrl(path: string) {
  return path;
}

export function wsUrl(path: string) {
  return window.location.origin.replace(/^http/, "ws") + path;
}

/** no Foundation socket opens: the board's, a huddle's, a machine's are "To be implemented" */
export async function openSocket(path: string, _query = ""): Promise<WebSocket> {
  throw new NotImplementedError(path);
}

/** where the server is, as a person would say it */
export const SERVER_NAME = SERVER.replace(/^https?:\/\//, "");

/** fetch through the seam's guard (a Foundation path answers 501); status 0 when nothing answers */
export async function reach(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, `Can't reach ${SERVER_NAME}.`);
  }
}

/** a Foundation route, through the backend seam (src/backend/index.ts) */
export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  return backend.request<T>(path, { method: init.method, json: init.json, signal: init.signal });
}

export const me = () => api<{ user: UserInfo | null }>("/api/me");
export const authConfig = () => backend.authConfig();
/** desktop sign-in: a loopback sign-in through flowform-server in the system browser; the page polls Rust */
export const flowformBegin = () => backend.signInBegin();
export const flowformPoll = (poll: string) => backend.signInPoll(poll);
/**
 * email sign-in, on a local flowform-server with dev sign-in on: the loopback sign-in naming the
 * account (`login_hint`). `name` is the server's to say (the account's own), so it isn't sent.
 */
export async function devLogin(email: string, _name: string) {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  const user = await backend.signInAs(email, (url) => openUrl(url));
  return { user };
}
/** invitations were Josh's server's (network.ts): to be implemented on flowform-server */
export async function inviteSignIn(_body: { code: string } | { email: string; short: string }): Promise<{ user: UserInfo }> {
  throw new NotImplementedError("/auth/invite");
}
/** sign out: this device also forgets who you are and the board copies it kept for offline */
export async function logout() {
  try {
    localStorage.removeItem(ME_KEY);
    localStorage.removeItem("foundation-boards");
    for (const k of Object.keys(localStorage)) if (k.startsWith("foundation-pending:")) localStorage.removeItem(k);
  } catch { /* private window */ }
  const { forgetDevice } = await import("../sync/board");
  await forgetDevice();
  const { clearImageCache } = await import("./imageCache");
  await clearImageCache();
  // flowform-server forgets the session (POST /auth/logout) and the keychain entry goes, reachable or not
  return api("/auth/logout", { method: "POST" });
}

const ME_KEY = "foundation-me";

export function rememberMe(user: UserInfo | null) {
  try {
    if (user) localStorage.setItem(ME_KEY, JSON.stringify(user));
    else localStorage.removeItem(ME_KEY);
  } catch { /* private window */ }
}

/**
 * Who's signed in: the session kept in the keychain, checked with flowform-server's /auth/me.
 * Remembered on this device, so that when the server can't be reached the app still opens instead
 * of the sign-in page. A refusal (update required, maintenance) is a state the shell draws
 * (backend/gates.ts), not a sign-out.
 */
export async function whoAmI(): Promise<{ user: UserInfo | null; offline: boolean }> {
  try {
    const { user } = await me();
    rememberMe(user);
    return { user, offline: false };
  } catch (e) {
    // status 0 is a server that couldn't be reached: that's offline, not signed out
    if (e instanceof ApiError && e.status > 0 && e.status < 500 && e.status !== 426) return { user: null, offline: false };
    try {
      const kept = localStorage.getItem(ME_KEY);
      return { user: kept ? (JSON.parse(kept) as UserInfo) : null, offline: true };
    } catch {
      return { user: null, offline: true };
    }
  }
}

export function search(q: string, board: string, remote = true, signal?: AbortSignal) {
  return api<{ hits: SearchHit[]; sources: Record<string, number> }>(
    `/api/search?q=${encodeURIComponent(q)}&board=${encodeURIComponent(board)}&remote=${remote ? 1 : 0}`,
    { signal },
  );
}

export interface UploadedFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

/** uploads were Josh's server's (`/api/files`): to be implemented on flowform-server (its presigned media flow) */
export function uploadFile(file: File, _board: string, _onProgress?: (f: number) => void): Promise<UploadedFile> {
  void guessMime(file.name);
  return Promise.reject(new NotImplementedError("/api/files"));
}

function guessMime(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    step: "model/step", stp: "model/step", iges: "model/iges", igs: "model/iges", stl: "model/stl", obj: "model/obj",
    glb: "model/gltf-binary", gltf: "model/gltf+json", "3mf": "model/3mf", md: "text/markdown", csv: "text/csv", pdf: "application/pdf",
  };
  return map[ext] ?? "application/octet-stream";
}

/** agent runs were Josh's server's (`/api/agent`): to be implemented on flowform-server */
export function streamAgent(
  /** `section`: the section an ask came from (its timeline records the run there) */
  _body: { board: string; prompt: string; runtime?: string; session?: string; persona?: "shiba"; as?: string; section?: string },
  _onEvent: (e: AgentEvent) => void,
  _signal: AbortSignal,
): Promise<void> {
  return Promise.reject(new NotImplementedError("/api/agent"));
}

/** Follow a run that's already going: to be implemented with agent runs */
export function followRun(id: string, _onEvent: (e: AgentEvent) => void, _signal: AbortSignal): Promise<void> {
  return Promise.reject(new NotImplementedError(`/api/agent/runs/${id}/events`));
}

/** a file of Josh's server's (`/files/…`): to be implemented (flowform-server's media proxy, M2); a 501 answer */
export function fetchFile(path: string, init: RequestInit = {}) {
  if (path.startsWith("/")) return Promise.resolve(new Response(JSON.stringify({ error: "To be implemented", notImplemented: true }), { status: 501, headers: { "content-type": "application/json" } }));
  return fetch(path, init);
}

/** server-sent events from Josh's server (`/api/events`, …): to be implemented; nothing is followed */
export function eventStream(_path: string, _onData: (data: string) => void): () => void {
  return () => {};
}
