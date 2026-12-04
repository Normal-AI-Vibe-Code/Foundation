/**
 * Updates are off until after the flowform-server migration (src/update/updater.ts `UPDATES_ON`, the TODO
 * in src-tauri/src/lib.rs). The feed this app used is joshleong/Foundation's, the Node-sidecar line, so
 * "Update and restart" would replace this app with it. These tests hold that nothing can ask a feed:
 * the page never calls the updater (checked against the real module, in a stand-in desktop window), and
 * the app has no updater to call (no plugin, no feed address, no permission).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";

// the module reads Vite's `import.meta.env`; give it an installed (not `tauri dev`) build's
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function load(url, ctx, next) {
      const r = await next(url, ctx);
      if (!url.includes("/src/update/updater.ts") || r.source == null) return r;
      return { ...r, source: String(r.source).replaceAll("import.meta.env.DEV", "false") };
    }`),
  import.meta.url,
);

const calls: string[] = [];
const g = globalThis as Record<string, unknown>;
g.window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string) => {
      calls.push(cmd);
      return cmd === "plugin:app|version" ? "0.3.0" : null;
    },
    transformCallback: () => 0,
  },
  addEventListener() {},
};
g.navigator ??= { onLine: true };

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("in the desktop app, nothing asks the update feed and no card goes up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const u = await import("../src/update/updater.ts");
  assert.equal(u.UPDATES_ON, false);
  assert.equal(u.inDesktop, true);

  u.startUpdates();
  // well past the launch check's delay and a re-check
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(7 * 60 * 60 * 1000);
    await new Promise((ok) => setImmediate(ok));
  }
  await u.checkForUpdate(false); // a quiet check
  await u.checkForUpdate(true); // Settings → Check for updates
  await u.installUpdate(); // Update and restart

  assert.deepEqual(calls.filter((c) => c.startsWith("plugin:updater") || c.startsWith("plugin:process")), []);
  const s = u.getUpdate();
  assert.equal(s.shown, false, "no update card");
  assert.equal(s.phase, "off");
  assert.match(s.message ?? "", /Updates are off/);
});

test("the app has no updater: no plugin, no feed address, no permission", () => {
  const conf = JSON.parse(src("../src-tauri/tauri.conf.json"));
  assert.equal(conf.plugins?.updater, undefined);
  assert.doesNotMatch(JSON.stringify(conf), /latest\.json|joshleong/);
  const caps = JSON.parse(src("../src-tauri/capabilities/default.json")).permissions as string[];
  assert.deepEqual(caps.filter((p) => /^(updater|process):/.test(p)), []);
  assert.doesNotMatch(src("../src-tauri/Cargo.toml").replace(/#.*$/gm, ""), /tauri-plugin-(updater|process)/);
  assert.doesNotMatch(src("../src-tauri/src/lib.rs").replace(/\/\/.*$/gm, ""), /tauri_plugin_(updater|process)/);
});
