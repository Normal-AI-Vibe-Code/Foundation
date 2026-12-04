/**
 * The desktop app, for a test browser: `window.__TAURI_INTERNALS__` as Tauri defines it, with every
 * command forwarded (through Playwright, so no CORS and no token in the page) to the e2e harness,
 * which runs the app's real Rust backend (src-tauri/examples/flowform_harness.rs →
 * flowform::service). The opener plugin's "open this in the system browser" is a plain HTTP client
 * that follows redirects, which is all a dev sign-in needs (the server sends the browser straight
 * to the app's loopback callback).
 *
 * Channels (Tauri's `Channel`, which the messages socket streams on) are passed to the harness the way
 * Tauri serializes them (`"__CHANNEL__:<id>"`); the page then long-polls the harness for what the Rust
 * side sent that channel and hands each frame to the channel's callback, in order, as Tauri does.
 */
import type { Page } from "@playwright/test";

export interface Invocation {
  cmd: string;
  args: Record<string, unknown>;
  out: { ok?: unknown; err?: unknown };
}

export async function installDesktop(page: Page, harness: string, log: Invocation[] = []) {
  await page.exposeFunction("__ffInvoke", async (cmd: string, args: Record<string, unknown>) => {
    let out: Invocation["out"];
    if (cmd === "plugin:opener|open_url") {
      const res = await fetch(String(args.url), { redirect: "follow" });
      await res.arrayBuffer().catch(() => null);
      out = { ok: null };
    } else if (cmd.startsWith("flowform_")) {
      const res = await fetch(`${harness}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd, args }) });
      out = (await res.json()) as Invocation["out"];
    } else if (cmd === "plugin:app|version") {
      out = { ok: "0.3.0" };
    } else {
      // the updater, windows and events: nothing to do in a test browser
      out = { ok: null };
    }
    log.push({ cmd, args, out });
    return out;
  });
  await page.exposeFunction("__ffPoll", async (id: string) => {
    try {
      const res = await fetch(`${harness}/channel?id=${encodeURIComponent(id)}`);
      return ((await res.json()) as { frames: string[] }).frames;
    } catch {
      return null;
    }
  });
  await page.addInitScript(() => {
    type W = Record<string, unknown> & {
      __ffInvoke: (cmd: string, args: unknown) => Promise<{ ok?: unknown; err?: unknown }>;
      __ffPoll: (id: string) => Promise<string[] | null>;
    };
    const w = window as unknown as W;
    let next = 1;
    /** a channel's frames, from the harness, to its callback in order */
    const follow = async (id: string) => {
      let index = 0;
      for (;;) {
        const frames = await w.__ffPoll(id);
        const cb = w[`_${id}`] as ((x: unknown) => void) | undefined;
        if (!cb) return;
        if (frames === null) {
          await new Promise((ok) => setTimeout(ok, 500));
          continue;
        }
        for (const message of frames) cb({ index: index++, message });
      }
    };
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        // as Tauri does: a Channel goes over as "__CHANNEL__:<id>"
        const wire = JSON.parse(JSON.stringify(args ?? {})) as Record<string, unknown>;
        const r = await w.__ffInvoke(cmd, wire);
        if (r && "err" in r) throw r.err;
        for (const v of Object.values(wire)) if (typeof v === "string" && v.startsWith("__CHANNEL__:")) void follow(v.slice("__CHANNEL__:".length));
        return r?.ok ?? null;
      },
      transformCallback: (cb?: (x: unknown) => void, once?: boolean) => {
        const id = next++;
        w[`_${id}`] = (x: unknown) => {
          if (once) delete w[`_${id}`];
          cb?.(x);
        };
        return id;
      },
      unregisterCallback: (id: number) => void delete w[`_${id}`],
      convertFileSrc: (p: string) => p,
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      plugins: {},
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  });
}
