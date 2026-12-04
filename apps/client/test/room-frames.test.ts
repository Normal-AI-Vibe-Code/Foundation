/**
 * M2's read-only board bridge, page side: the room channel's frames (flowform/roomBridge.ts ↔
 * src-tauri service.rs `frame`), the link that carries them, a new doc for every whole board
 * (sync/board.ts), the room's states (backend/RoomState.tsx) and media sources (flowform/media.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { FRAME_EVENT, FRAME_SYNCED, FRAME_UPDATE, FlowformRoomLink, boardDoc, parseFrame, type OpenRoom, type RoomState } from "../src/flowform/roomBridge";
import { assetSrc, isFlowformSrc, parseFlowformSrc } from "../src/flowform/media";
import { roomView } from "../src/backend/roomView";

const tagged = (tag: number, body: Uint8Array) => {
  const out = new Uint8Array(body.length + 1);
  out[0] = tag;
  out.set(body, 1);
  return out.buffer;
};
const event = (json: unknown) => tagged(FRAME_EVENT, new TextEncoder().encode(JSON.stringify(json)));
const status = (s: string, extra: Record<string, unknown> = {}) => event({ type: "status", status: s, detail: null, reason: null, gate: null, retryInMs: null, ...extra });

/** a schema-7 board with one card, as a whole-board update (v2) */
function board(cardId: string, name: string) {
  const d = new Y.Doc();
  d.transact(() => {
    d.getMap("meta").set("schema", 7);
    d.getMap("objects").set(cardId, { id: cardId, kind: "note", name });
  });
  return { doc: d, update: Y.encodeStateAsUpdateV2(d) };
}

/** a stand-in for the Rust side: the test pushes frames; records what was opened and closed */
function fakeRust() {
  const calls: { open: { server: string; room: string; name: string | null }[]; closed: number } = { open: [], closed: 0 };
  let push: (m: ArrayBuffer) => void = () => {};
  const open: OpenRoom = async (server, room, name, onMessage) => {
    calls.open.push({ server, room, name });
    push = onMessage;
    return () => void calls.closed++;
  };
  return { open, calls, push: (m: ArrayBuffer) => push(m) };
}

const tick = () => new Promise((ok) => setTimeout(ok, 0));

test("frames: a whole board, a live update (Yjs v2), JSON events; junk is ignored", () => {
  const a = board("c1", "one");
  const ev = parseFrame(tagged(FRAME_SYNCED, a.update));
  assert.equal(ev?.type, "synced");
  const doc = boardDoc((ev as { update: Uint8Array }).update);
  assert.equal(doc.getMap("meta").get("schema"), 7);
  const sv = Y.encodeStateVector(doc);
  a.doc.getMap("objects").set("c2", { id: "c2" });
  const up = parseFrame(tagged(FRAME_UPDATE, Y.encodeStateAsUpdateV2(a.doc, sv)));
  assert.equal(up?.type, "update");
  Y.applyUpdateV2(doc, (up as { update: Uint8Array }).update);
  assert.ok(doc.getMap("objects").has("c2"));
  assert.deepEqual(parseFrame(status("ended", { reason: "notMigrated" })), { type: "status", status: "ended", detail: null, reason: "notMigrated", gate: null, retryInMs: null });
  assert.equal(parseFrame(new Uint8Array([])), null);
  assert.equal(parseFrame(new Uint8Array([9, 1, 2])), null);
  assert.equal(parseFrame(new Uint8Array([FRAME_EVENT, 0xff])), null);
});

test("the link: a board before anyone holds it waits; peers come and go; close closes the Rust side", async () => {
  const rust = fakeRust();
  const link = new FlowformRoomLink("http://127.0.0.1:1234", "dev-every-kind", "Tess", rust.open);
  await tick();
  assert.deepEqual(rust.calls.open, [{ server: "http://127.0.0.1:1234", room: "dev-every-kind", name: "Tess" }]);
  rust.push(status("syncing"));
  const a = board("c1", "one");
  rust.push(tagged(FRAME_SYNCED, a.update));
  const boards: Uint8Array[] = [];
  let changed = 0;
  link.hold({ board: (u) => boards.push(u), update: () => {}, changed: () => changed++ });
  assert.equal(boards.length, 1, "the waiting board is handed over at once");
  assert.equal(link.state.hadBoard, true);
  const peer = { clientId: "p1", displayName: "Electron Ed", userId: "u2", viewedBoardId: "b1", cursor: null, selected: 0 };
  rust.push(event({ type: "welcome", clientId: "me", peers: [peer] }));
  assert.equal(link.peers.get("p1")?.displayName, "Electron Ed");
  rust.push(event({ type: "peer", change: "joined", peer: { ...peer, clientId: "p2", displayName: "Second" } }));
  assert.equal(link.peers.size, 2);
  rust.push(event({ type: "peerLeft", clientId: "p1" }));
  assert.deepEqual([...link.peers.keys()], ["p2"]);
  // a new connection starts with nobody until its Welcome
  rust.push(status("connecting"));
  assert.equal(link.peers.size, 0);
  assert.ok(changed >= 4);
  link.close();
  assert.equal(rust.calls.closed, 1);
  // nothing after close reaches anyone
  rust.push(tagged(FRAME_SYNCED, a.update));
  assert.equal(boards.length, 1);
});

test("every whole board is a new BoardSync on a new doc: the old history is thrown away, not merged", async (t) => {
  let board_: typeof import("../src/sync/board");
  try {
    board_ = await import("../src/sync/board");
  } catch (e) {
    return t.skip(`sync/board.ts doesn't load outside a browser here: ${(e as Error).message}`);
  }
  const rust = fakeRust();
  board_.setFlowformRoomsForTests(rust.open);
  const user = { id: "u1", name: "Tess", email: "t@x", color: "#000", role: "member" } as never;
  const first = board_.joinBoard("dev-every-kind", user);
  await tick();
  assert.equal(rust.calls.open.length, 1);
  assert.equal(first.isReadOnly, true, "a flowform board is read-only");
  first.setReadOnly(false);
  assert.equal(first.isReadOnly, true, "whatever the role");

  const a = board("old-card", "from the first migration");
  rust.push(status("live"));
  rust.push(tagged(FRAME_SYNCED, a.update));
  assert.equal(board_.activeBoard(), first);
  assert.ok(first.doc.getMap("objects").has("old-card"));
  assert.equal(first.status, "live");

  // a live update lands on the same doc
  const sv = Y.encodeStateVector(a.doc);
  a.doc.getMap("objects").set("live-card", { id: "live-card", kind: "note" });
  rust.push(tagged(FRAME_UPDATE, Y.encodeStateAsUpdateV2(a.doc, sv)));
  assert.ok(first.doc.getMap("objects").has("live-card"));

  // the server restarts with the room migrated again: another history, without old-card
  rust.push(status("reconnecting", { retryInMs: 1000 }));
  assert.equal(first.status, "offline");
  rust.push(status("connecting"));
  const b = board("new-card", "from the second migration");
  rust.push(status("live"));
  rust.push(tagged(FRAME_SYNCED, b.update));
  const second = board_.activeBoard()!;
  assert.notEqual(second, first, "a new BoardSync");
  assert.notEqual(second.doc, first.doc, "on a new doc");
  assert.ok(second.doc.getMap("objects").has("new-card"));
  assert.equal(second.doc.getMap("objects").has("old-card"), false);
  assert.equal(second.doc.getMap("objects").has("live-card"), false);
  assert.equal(rust.calls.open.length, 1, "the same room stream: no second open");
  assert.equal(rust.calls.closed, 0, "the link passed to the new board, still open");
  assert.equal(second.isReadOnly, true);

  // nothing a board does is sent: there is no write path to send it on
  second.doc.getMap("objects").set("local", { id: "local" });
  assert.equal(rust.calls.open.length, 1);

  board_.joinBoard("another-room", user);
  assert.equal(rust.calls.closed, 1, "leaving the room closes its stream");
  board_.setFlowformRoomsForTests(null);
  // the last board goes too (its awareness keeps a timer)
  await board_.forgetDevice();
});

test("room states: what the room's place shows", () => {
  const base: RoomState = { status: "connecting", reason: null, retryInMs: null, detail: null, at: Date.now(), hadBoard: false };
  const name = "Dev: every primitive kind";
  assert.deepEqual(roomView(base, name), { kind: "card", tone: "wait", title: `Opening ${name}…`, detail: "Fetching the board from flowform-server." });
  const notMigrated = roomView({ ...base, status: "ended", reason: "notMigrated" }, name);
  assert.equal(notMigrated?.kind === "card" && notMigrated.title, "Not available yet");
  for (const reason of ["notMember", "unknownRoom", "notABoard"] as const) assert.equal(roomView({ ...base, status: "ended", reason }, name)?.kind, "card");
  // the shell's own gates (update required, signed out) are drawn by the shell, not here
  assert.equal(roomView({ ...base, status: "ended", reason: "gate" }, name), null);
  assert.deepEqual(roomView({ ...base, status: "live", hadBoard: true }, name), { kind: "pill", tone: "ok", word: "Live" });
  const away = roomView({ ...base, status: "reconnecting", retryInMs: 4000, at: Date.now(), hadBoard: true }, name);
  assert.ok(away?.kind === "pill" && /^Reconnecting in [34] s$/.test(away.word), JSON.stringify(away));
  assert.equal(roomView({ ...base, status: "reconnecting", hadBoard: false }, name)?.kind, "card");
});

test("media sources: flowform-media keys and file panels' assets", () => {
  assert.ok(isFlowformSrc("flowform-media:dev-every-kind/x/seed.bin"));
  assert.ok(!isFlowformSrc("/files/abc"));
  assert.ok(!isFlowformSrc(null));
  assert.deepEqual(parseFlowformSrc("flowform-media:dev-every-kind/x/seed.bin"), { cmd: "flowform_media_url", args: { key: "dev-every-kind/x/seed.bin" } });
  const src = assetSrc("dev-every-kind", "seed-file");
  assert.equal(src, "flowform-asset:dev-every-kind/seed-file?role=source");
  assert.deepEqual(parseFlowformSrc(src), { cmd: "flowform_asset_url", args: { room: "dev-every-kind", fileId: "seed-file", role: "source" } });
  assert.deepEqual(parseFlowformSrc(assetSrc("r", "f", "thumbnail")), { cmd: "flowform_asset_url", args: { room: "r", fileId: "f", role: "thumbnail" } });
  assert.equal(parseFlowformSrc("flowform-asset:r/f?role=delete"), null);
  assert.equal(parseFlowformSrc("flowform-media:"), null);
});
