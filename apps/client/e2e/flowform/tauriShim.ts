/**
 * The desktop app, for a test browser: `window.__TAURI_INTERNALS__` as Tauri defines it, with every
 * command forwarded (through Playwright, so no CORS and no token in the page) to the e2e harness,
 * which runs the app's real Rust backend (src-tauri/examples/flowform_harness.rs →
 * flowform::service). The opener plugin's "open this in the system browser" is a plain HTTP client
 * that follows redirects, which is all a dev sign-in needs (the server sends the browser straight
 * to the app's loopback callback).
 *
 * A room (`flowform_open_room`) streams on a Tauri channel: the harness queues the room's binary
 * frames and the shim drains them (`GET /room-frames`) into the page's channel callback, in order,
 * as ArrayBuffers, the way Tauri delivers `InvokeResponseBody::Raw`.
 */
import type { Page } from "@playwright/test";

export interface Invocation {
  cmd: string;
  args: Record<string, unknown>;
  out: { ok?: unknown; err?: unknown };
}

/** room streams the page has open: stream id → the channel's callback id and the next message index */
type Streams = Map<number, { id: number; index: number; stop: boolean }>;

function stream(page: Page, harness: string, streamId: number, channel: number, streams: Streams) {
  const s = { id: channel, index: 0, stop: false };
  streams.set(streamId, s);
  void (async () => {
    while (!s.stop && !page.isClosed()) {
      try {
        const res = await fetch(`${harness}/room-frames?stream=${streamId}`);
        const { frames } = (await res.json()) as { frames: string[] };
        for (const hex of frames) {
          if (s.stop) break;
          const index = s.index++;
          await page.evaluate(
            ({ id, index, hex }) => {
              const bytes = new Uint8Array(hex.length / 2);
              for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
              const cb = (window as unknown as Record<string, ((m: unknown) => void) | undefined>)[`_${id}`];
              cb?.({ index, message: bytes.buffer });
            },
            { id: s.id, index, hex },
          );
        }
      } catch {
        if (page.isClosed()) return;
      }
      await new Promise((ok) => setTimeout(ok, 40));
    }
  })();
}

export async function installDesktop(page: Page, harness: string, log: Invocation[] = []) {
  const streams: Streams = new Map();
  await page.exposeFunction("__ffInvoke", async (cmd: string, args: Record<string, unknown>) => {
    let out: Invocation["out"];
    if (cmd === "plugin:opener|open_url") {
      const res = await fetch(String(args.url), { redirect: "follow" });
      await res.arrayBuffer().catch(() => null);
      out = { ok: null };
    } else if (cmd.startsWith("flowform_")) {
      const res = await fetch(`${harness}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd, args }) });
      out = (await res.json()) as Invocation["out"];
      if (cmd === "flowform_open_room" && !("err" in out)) stream(page, harness, Number(out.ok), Number(String(args.channel).split(":")[1]), streams);
      if (cmd === "flowform_close_room") {
        const id = Number(args.stream);
        const s = streams.get(id);
        if (s) s.stop = true;
        streams.delete(id);
      }
    } else if (cmd === "plugin:app|version") {
      out = { ok: "0.3.0" };
    } else {
      // the updater, windows and events: nothing to do in a test browser
      out = { ok: null };
    }
    log.push({ cmd, args, out });
    return out;
  });
  await page.addInitScript(() => {
    type W = Record<string, unknown> & { __ffInvoke: (cmd: string, args: unknown) => Promise<{ ok?: unknown; err?: unknown }> };
    const w = window as unknown as W;
    let next = 1;
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        // as Tauri sends them: a Channel becomes "__CHANNEL__:<id>" (its toJSON)
        const r = await w.__ffInvoke(cmd, JSON.parse(JSON.stringify(args ?? {})));
        if (r && "err" in r) throw r.err;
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
