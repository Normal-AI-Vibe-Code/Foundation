/**
 * Which flowform-server the app talks to (the server switch). Two targets, plus any address a
 * developer types:
 *  - **Production**: https://server.formresearch.ai
 *  - **Local**: a flowform-server on this computer (its `FLOWFORM_PORT`, 1234 unless changed),
 *    for development: dev sign-in (`FLOWFORM_DEV_SIGN_IN=1`) picks the account by email.
 *
 * The choice is kept on this device. `VITE_FLOWFORM_SERVER` sets the build's default (production
 * when unset). Josh's Node server is not a target: the app no longer talks to it.
 */

export const PRODUCTION_SERVER = "https://server.formresearch.ai";
export const LOCAL_SERVER_DEFAULT = "http://127.0.0.1:1234";

const KEY = "foundation-flowform-server";
const LOCAL_KEY = "foundation-flowform-local";

export interface ServerTarget {
  id: "production" | "local" | "custom";
  label: string;
  url: string;
  note: string;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** an address as an origin, or null: http(s) only, no credentials */
export function originOf(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `${/^(localhost|127\.|\[::1\])/i.test(raw) ? "http" : "https"}://${raw}`;
  try {
    const u = new URL(withScheme);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** the build's default target */
export const BUILT_SERVER = originOf((import.meta.env?.VITE_FLOWFORM_SERVER as string | undefined) ?? "") ?? PRODUCTION_SERVER;

/** the local target's address (a developer may have moved its port) */
export function localServer(): string {
  return originOf(read(LOCAL_KEY) ?? "") ?? LOCAL_SERVER_DEFAULT;
}

/** the server this device uses now */
export function currentServer(): string {
  return originOf(read(KEY) ?? "") ?? BUILT_SERVER;
}

export function targets(): ServerTarget[] {
  return [
    { id: "production", label: "Production", url: PRODUCTION_SERVER, note: "Form Industries' flowform-server" },
    { id: "local", label: "Local", url: localServer(), note: "a flowform-server on this computer, for development" },
  ];
}

export function targetOf(url: string): ServerTarget {
  const o = originOf(url) ?? url;
  return targets().find((t) => t.url === o) ?? { id: "custom", label: "Custom", url: o, note: "another flowform-server" };
}

/** point this device at another server; the page reloads (the session is per server) */
export function chooseServer(url: string, reload = true) {
  const o = originOf(url);
  if (!o) return;
  try {
    if (o === BUILT_SERVER) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, o);
    if (isLoopback(o)) localStorage.setItem(LOCAL_KEY, o);
  } catch {
    /* private window */
  }
  if (reload && typeof window !== "undefined") window.location.reload();
}
