#!/usr/bin/env node
/**
 * A throwaway local flowform-server for the M1 e2e (and for running the app against one by hand):
 * its own data folder and messaging key under the OS temp folder, `seed-dev` (the room
 * `dev-every-kind` and the accounts editor@flowform.test and viewer@flowform.test), dev sign-in
 * on, then the server in the foreground. Everything it made is removed when it stops.
 *
 *   FLOWFORM_SERVER_BIN=<flowform-server checkout>/target/debug/flowform-server \
 *     node local-server.mjs [--port 18734] [--min-client 99.0.0] [--live] [--data <dir>]
 *
 * The binary is a debug build of flowform-server's `feat/local-dev-server` (dev sign-in refuses
 * release builds; M2 needs `feat/m2-v6-rooms`, whose seed is migrated to a Foundation board).
 * `--min-client` sets FLOWFORM_MIN_CLIENT_VERSION, to see the 426 gate. `--live` serves every room
 * as a board converted live from its Flowform document. `--data <dir>` keeps the data in that folder
 * across runs (seeding again is idempotent), to restart a server on the same rooms.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const bin = process.env.FLOWFORM_SERVER_BIN;
if (!bin) {
  console.error("Set FLOWFORM_SERVER_BIN to a debug build of flowform-server (feat/local-dev-server).");
  process.exit(2);
}
const port = opt("port", "18734");
const minClient = opt("min-client", null);
// --live: every room is served to v6 clients converted on the fly from its Flowform document, so an
// Electron-protocol edit reaches the app within about 150 ms (flowform-server FLOWFORM_BOARD_V6_SOURCE)
const live = args.includes("--live");
// --data <dir>: keep the data in this folder (not removed on exit), so a restart finds the same rooms
const keep = opt("data", null);
// --seed-media: the seed's media cards name objects the dev object store doesn't have (the server
// answers 404), so put a real picture behind each image card's key, to see media load end to end
const seedMedia = args.includes("--seed-media");

// A run Playwright stopped hard (SIGKILL) can't clean up after itself: sweep the folders of runs
// whose process is gone before making ours.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
for (const name of readdirSync(tmpdir())) {
  if (!/^foundation-ff-(e2e|key)-/.test(name)) continue;
  let pid = 0;
  try {
    pid = Number(readFileSync(join(tmpdir(), name, "owner.pid"), "utf8"));
  } catch {
    /* no owner recorded */
  }
  if (!pid || !alive(pid)) rmSync(join(tmpdir(), name), { recursive: true, force: true });
}

const home = mkdtempSync(join(tmpdir(), "foundation-ff-e2e-"));
const data = keep ?? join(home, "data");
const keyDir = mkdtempSync(join(tmpdir(), "foundation-ff-key-"));
const key = join(keyDir, "messaging.key");
// a kept data folder keeps its messaging key beside it (the data is sealed with it)
const keptKey = keep ? join(keep, "..", `${keep.split("/").pop()}.messaging.key`) : null;
let keyText = randomBytes(32).toString("base64");
if (keptKey) {
  try {
    keyText = readFileSync(keptKey, "utf8");
  } catch {
    writeFileSync(keptKey, keyText, { mode: 0o600 });
  }
}
writeFileSync(key, keyText);
for (const dir of [home, keyDir]) writeFileSync(join(dir, "owner.pid"), String(process.pid));
chmodSync(key, 0o600);

const env = {
  ...process.env,
  FLOWFORM_PORT: port,
  FLOWFORM_BIND_ADDR: `127.0.0.1:${port}`,
  FLOWFORM_PUBLIC_URL: `http://127.0.0.1:${port}`,
  FLOWFORM_DATA_DIR: data,
  FLOWFORM_ENVIRONMENT: "local",
  FLOWFORM_DEV_SIGN_IN: "1",
  FLOWFORM_DEV_LOCAL_MEDIA: "1",
  FLOWFORM_DEPLOYMENT_ID: "foundation-e2e",
  FLOWFORM_MESSAGING_KEY_VERSION: "v1",
  FLOWFORM_MESSAGING_LOCAL_KEY_PATH: key,
  RUST_LOG: process.env.RUST_LOG ?? "warn",
  ...(minClient ? { FLOWFORM_MIN_CLIENT_VERSION: minClient } : {}),
  ...(live ? { FLOWFORM_BOARD_V6_SOURCE: "live" } : {}),
};

const cleanup = () => {
  rmSync(home, { recursive: true, force: true });
  rmSync(keyDir, { recursive: true, force: true });
};

const seed = spawnSync(bin, ["seed-dev"], { env, cwd: home, encoding: "utf8" });
if (seed.status !== 0) {
  console.error(seed.stderr || seed.stdout);
  cleanup();
  process.exit(seed.status ?? 1);
}
console.log(`seeded: ${seed.stdout.trim().split("\n").pop()?.slice(0, 120)}…`);
if (seedMedia) {
  const Y = await import("yjs");
  const boardFile = join(data, "rooms", "dev-every-kind", "foundation-v6", "board.ydoc");
  const doc = new Y.Doc();
  Y.applyUpdateV2(doc, readFileSync(boardFile));
  let n = 0;
  for (const o of doc.getMap("objects").values()) {
    if (o?.kind !== "media" || o.media !== "image" || typeof o.src !== "string" || !o.src.startsWith("flowform-media:")) continue;
    const key = o.src.slice("flowform-media:".length);
    const png = picture(640, 360);
    const bucket = "flowform-local-ingress";
    const object = join(data, "local-media", "objects", bucket, key);
    const meta = join(data, "local-media", "meta", bucket, `${key}.json`);
    for (const f of [object, meta]) mkdirSync(dirname(f), { recursive: true });
    if (!existsSync(object)) {
      writeFileSync(object, png);
      const etag = `"${createHash("sha256").update(png).digest("hex").slice(0, 32)}"`;
      writeFileSync(meta, JSON.stringify({ content_type: "image/png", etag, metadata: {} }));
      n++;
    }
  }
  console.log(`seed media: ${n} picture(s) stored`);
}

/** a PNG: a two-tone gradient, so it's plainly a picture (no image library needed) */
function picture(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type, "ascii"), body]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(tb));
    return Buffer.concat([len, tb, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const t = x / w;
      raw[row + 1 + x * 3] = Math.round(40 + 180 * t);
      raw[row + 2 + x * 3] = Math.round(90 + 60 * (y / h));
      raw[row + 3 + x * 3] = Math.round(200 - 120 * t);
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const server = spawn(bin, [], { env, cwd: home, stdio: "inherit" });
const stop = () => server.kill("SIGTERM");
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 0);
});
