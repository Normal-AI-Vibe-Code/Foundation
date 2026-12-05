#!/usr/bin/env node
// Put a computer's Foundation onto a tailnet server before people use it (docs/hosting.md "On the tailnet").
//
//   node scripts/seed-server.mjs --from <data folder> [--env-file deploy/tailnet.env] --confirm
//   node scripts/seed-server.mjs --snapshot <folder made by --snapshot-only> [--env-file …] --confirm
//   node scripts/seed-server.mjs --from <data folder> --snapshot-only <folder>      (to carry to another machine)
//
// <data folder> is the desktop app's built-in server's (`%APPDATA%\co.normallab.foundation\data` on Windows) or
// a checkout's `data/`. It takes one consistent copy of it (scripts/hosted-backup.mjs: `vacuum into`, checked,
// with secret.key and the file archive), stops the server's container, copies that into the server's data
// volume and starts it again. People are matched by email, so the same Google address is the same person.
//
// - Refuses without --confirm, and refuses a volume that already holds a database unless --replace is given
//   too (then that database is kept beside it as foundation.db.before-seed-<time>, never deleted).
// - Files are only added to the server's archive, never removed.
// - The computer's own server keeps its data: nothing is taken from it.
import { mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { backup } from "./hosted-backup.mjs";

const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const has = (n) => args.includes(n);
const from = arg("--from");
const only = arg("--snapshot-only");
let snapDir = arg("--snapshot");
const envFile = resolve(arg("--env-file") ?? "deploy/tailnet.env");
const composeFile = resolve(arg("--compose") ?? "deploy/compose.tailnet.yml");

if (!from && !snapDir) {
  console.error("Say where from: --from <data folder>, or --snapshot <folder>.");
  process.exit(2);
}
if (from) {
  const to = only ? resolve(only) : mkdtempSync(join(tmpdir(), "foundation-seed-"));
  const { snapshot } = backup({ data: from, to, keep: 1, snapshot: "seed", quiet: false });
  snapDir = to;
  if (only) {
    console.log(`snapshot ${snapshot} in ${to}: carry this folder to the server's machine, then run there:\n  node scripts/seed-server.mjs --snapshot <that folder> --env-file deploy/tailnet.env --confirm`);
    process.exit(0);
  }
}
if (!has("--confirm")) {
  console.error("Seeding copies this database into the server's data volume. Pass --confirm to go ahead.");
  process.exit(2);
}

const compose = (...a) => {
  const r = spawnSync("docker", ["compose", "-f", composeFile, "--env-file", envFile, ...a], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`docker compose ${a.join(" ")} failed (${r.status})`);
};
const replace = has("--replace") ? "1" : "0";
const script = [
  "set -e",
  "mkdir -p /foundation/data/files",
  'if [ -f /foundation/data/foundation.db ]; then',
  '  if [ "$REPLACE" != 1 ]; then echo "This server already has a database. Pass --replace to put it aside and seed anyway." >&2; exit 3; fi',
  '  mv /foundation/data/foundation.db "/foundation/data/foundation.db.before-seed-$(date +%Y%m%d%H%M%S)"',
  "fi",
  "rm -f /foundation/data/foundation.db-wal /foundation/data/foundation.db-shm",
  "cp /seed/db/seed/foundation.db /foundation/data/foundation.db",
  "[ ! -f /seed/db/seed/secret.key ] || cp /seed/db/seed/secret.key /foundation/data/secret.key",
  "[ ! -d /seed/files ] || cp -rn /seed/files/. /foundation/data/files/",
  "chown -R node:node /foundation/data",
  'echo "seeded: $(ls /foundation/data/files | wc -l) files in the archive"',
].join("\n");

compose("build", "foundation");
compose("stop", "foundation");
try {
  compose("run", "--rm", "--no-deps", "--user", "root", "-e", `REPLACE=${replace}`, "-v", `${resolve(snapDir)}:/seed:ro`, "--entrypoint", "sh", "foundation", "-c", script);
} finally {
  compose("up", "-d");
}
console.log("Done. Sign in at the server's address with the same Google account as before.");
