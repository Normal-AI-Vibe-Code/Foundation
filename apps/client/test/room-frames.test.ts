/** The room channel's frames (flowform/roomBridge.ts ↔ src-tauri service.rs `frame`): raw bytes, Yjs v2. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { FRAME_EVENT, FRAME_SYNCED, FRAME_UPDATE, applyFrame, parseFrame } from "../src/flowform/roomBridge";

const tagged = (tag: number, body: Uint8Array) => {
  const out = new Uint8Array(body.length + 1);
  out[0] = tag;
  out.set(body, 1);
  return out.buffer;
};

test("synced and update frames apply as Yjs v2 to the doc", () => {
  const a = new Y.Doc();
  a.getMap("boards").set("k", 1);
  const doc = new Y.Doc();
  const ev = applyFrame(doc, tagged(FRAME_SYNCED, Y.encodeStateAsUpdateV2(a)));
  assert.equal(ev?.type, "synced");
  assert.equal(doc.getMap("boards").get("k"), 1);
  const sv = Y.encodeStateVector(doc);
  a.getMap("boards").set("k", 2);
  const ev2 = applyFrame(doc, tagged(FRAME_UPDATE, Y.encodeStateAsUpdateV2(a, sv)));
  assert.equal(ev2?.type, "update");
  assert.equal(doc.getMap("boards").get("k"), 2);
});

test("event frames are JSON; unknown and empty frames are ignored", () => {
  const json = new TextEncoder().encode(JSON.stringify({ type: "status", status: "ended", detail: "x", gate: { kind: "updateRequired", min: null } }));
  const ev = parseFrame(tagged(FRAME_EVENT, json));
  assert.deepEqual(ev, { type: "status", status: "ended", detail: "x", gate: { kind: "updateRequired", min: null } });
  assert.equal(parseFrame(new Uint8Array([])), null);
  assert.equal(parseFrame(new Uint8Array([9, 1, 2])), null);
  assert.equal(parseFrame(new Uint8Array([FRAME_EVENT, 0xff])), null);
});
