#!/usr/bin/env node
/**
 * A throwaway local flowform-server for the M1 e2e (and for running the app against one by hand):
 * its own data folder and messaging key under the OS temp folder, `seed-dev` (the room
 * `dev-every-kind` and the accounts editor@flowform.test and viewer@flowform.test), dev sign-in
 * on, then the server in the foreground. Everything it made is removed when it stops.
 *
 *   FLOWFORM_SERVER_BIN=<flowform-server checkout>/target/debug/flowform-server \
 *     node local-server.mjs [--port 18734] [--min-client 99.0.0] [--keep <folder>]
 *
 * The binary is a debug build of flowform-server's `feat/local-dev-server` (dev sign-in refuses
 * release builds). `--min-client` sets FLOWFORM_MIN_CLIENT_VERSION, to see the 426 gate.
 * `--keep <folder>` keeps the data and the messaging key in that folder instead, across stops:
 * stop and start it again and the accounts, sessions and messages are still there (seeded once).
 * `FLOWFORM_ALLOWLIST_SEED=@flowform.test` lets dev sign-in in for any address there (a second person).
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
const keep = opt("keep", null);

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

const home = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), "foundation-ff-e2e-"));
if (keep) mkdirSync(home, { recursive: true });
const data = join(home, "data");
const keyDir = keep ? home : mkdtempSync(join(tmpdir(), "foundation-ff-key-"));
const key = join(keyDir, "messaging.key");
const fresh = !existsSync(key);
if (fresh) writeFileSync(key, randomBytes(32).toString("base64"));
if (!keep) for (const dir of [home, keyDir]) writeFileSync(join(dir, "owner.pid"), String(process.pid));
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
};

const cleanup = () => {
  if (keep) return;
  rmSync(home, { recursive: true, force: true });
  rmSync(keyDir, { recursive: true, force: true });
};

if (fresh) {
  const seed = spawnSync(bin, ["seed-dev"], { env, cwd: home, encoding: "utf8" });
  if (seed.status !== 0) {
    console.error(seed.stderr || seed.stdout);
    cleanup();
    process.exit(seed.status ?? 1);
  }
  console.log(`seeded: ${seed.stdout.trim().split("\n").pop()?.slice(0, 120)}…`);
} else console.log(`kept: ${home}`);

const server = spawn(bin, [], { env, cwd: home, stdio: "inherit" });
const stop = () => server.kill("SIGTERM");
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 0);
});
