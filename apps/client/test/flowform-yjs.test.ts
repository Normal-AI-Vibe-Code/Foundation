// yjs ↔ yrs interop for the flowform-server transport (M0-D spike).
//
// The unit cases always run. The interop case reads what the Rust headless
// check dumped (`cargo run --example flowform_headless -- --dump <dir>` in
// src-tauri) and runs only when FLOWFORM_INTEROP_DIR names that directory:
//   FLOWFORM_INTEROP_DIR=<dir> npx tsx --test test/flowform-yjs.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { clientIdsInUpdateV2, summariseRoots } from "../src/flowform/yjsSummary.ts";

test("summarises roots by live entries and length", () => {
  const a = new Y.Doc();
  const boards = a.getMap("boards");
  boards.set("a", 1);
  boards.set("b", 2);
  boards.delete("b");
  a.getArray("order").push([7]);
  a.getText("t").insert(0, "hey");
  const update = Y.encodeStateAsUpdateV2(a);
  const b = new Y.Doc();
  Y.applyUpdateV2(b, update);
  assert.deepEqual(summariseRoots(b), [
    { name: "boards", entries: 1, length: 0 },
    { name: "order", entries: 0, length: 1 },
    { name: "t", entries: 0, length: 3 },
  ]);
  assert.deepEqual(clientIdsInUpdateV2(update), { clients: 1, widest: a.clientID });
  assert.ok(a.clientID <= 0xffff_ffff, "yjs client ids are 32-bit");
});

const dir = process.env.FLOWFORM_INTEROP_DIR;
const ready = dir !== undefined && existsSync(join(dir, "sync.v2.bin"));

test("yjs reads flowform-server's sync exactly as yrs did", { skip: !ready && "set FLOWFORM_INTEROP_DIR" }, () => {
  const bytes = new Uint8Array(readFileSync(join(dir!, "sync.v2.bin")));
  const rust: { name: string; entries: number; length: number }[] = JSON.parse(
    readFileSync(join(dir!, "summary.json"), "utf8"),
  );
  const doc = new Y.Doc();
  Y.applyUpdateV2(doc, bytes);
  const js = summariseRoots(doc);
  assert.deepEqual(
    js,
    rust.map(({ name, entries, length }) => ({ name, entries, length })),
  );
  const ids = clientIdsInUpdateV2(bytes);
  assert.ok(ids.widest <= 0xffff_ffff, "every client id fits 32 bits");
  // The same bytes are not a v1 update: Y.applyUpdate either throws or yields a different doc.
  let v1Matches = false;
  try {
    const v1 = new Y.Doc();
    Y.applyUpdate(v1, bytes);
    v1Matches = JSON.stringify(summariseRoots(v1)) === JSON.stringify(js);
  } catch {
    v1Matches = false;
  }
  assert.equal(v1Matches, false, "the wire is v2, not v1");
  // yjs re-encodes the state as v2 and a second yjs doc agrees (round trip).
  const again = new Y.Doc();
  Y.applyUpdateV2(again, Y.encodeStateAsUpdateV2(doc));
  assert.deepEqual(summariseRoots(again), js);
  console.log(
    `yjs: ${js.map((r) => `${r.name}(entries=${r.entries} length=${r.length})`).join(", ")}; ` +
      `${ids.clients} clients, widest id ${ids.widest}; v1 decode of the same bytes matches: ${v1Matches}`,
  );
});
