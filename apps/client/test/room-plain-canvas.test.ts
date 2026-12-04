/**
 * A room whose cards all sit on one plain Flowform canvas (Form Industries on prod, 2026-12-03): one
 * top-level section with no frame, cell or grid of its own, spanning the board's single 15,732 × 5,239
 * cell, holding floating panels (from iframes), tables, media and notes at section-local x/y. The
 * shape comes from the room's content-free skeleton; every name and value here is made up.
 * Loaded as the room's whole board, every card must land in that section, at its own x/y, at a
 * finite fit (12% on prod fits the board, so the fit and positions are what the camera framed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { FRAME_EVENT, FRAME_SYNCED, type OpenRoom } from "../src/flowform/roomBridge";

const tagged = (tag: number, body: Uint8Array) => {
  const out = new Uint8Array(body.length + 1);
  out[0] = tag;
  out.set(body, 1);
  return out.buffer;
};
const live = () => tagged(FRAME_EVENT, new TextEncoder().encode(JSON.stringify({ type: "status", status: "live", detail: null, reason: null, gate: null, retryInMs: null })));
const tick = () => new Promise((ok) => setTimeout(ok, 0));

const SECTION = "ffs_board-plane-v1-canvas-plain";
/** the skeleton's spread: x 160..15,293, y 160..4,895, each kind somewhere in it */
const CARDS: Array<{ id: string; kind: string; x: number; y: number; w?: number; h?: number; extra?: Record<string, unknown> }> = [
  { id: "p1", kind: "panel", x: 1609, y: 2217, w: 1525, h: 773, extra: { panel: "app", url: "https://example.com/app", ports: [] } },
  { id: "p2", kind: "panel", x: 11196, y: 160, w: 1094, h: 648, extra: { panel: "app", url: "https://example.com/other", ports: [] } },
  { id: "t1", kind: "table", x: 215, y: 218, extra: { cols: 4, rows: 6, colWidths: [120, null, 80, null], lineIds: { rows: ["a", "b"], cols: ["c"] } } },
  { id: "t2", kind: "table", x: 11299, y: 975, extra: { cols: 3, rows: 3 } },
  { id: "m1", kind: "media", x: 9079, y: 466, w: 417, h: 234, extra: { media: "image", src: "flowform-media:rooms/x/picture.png", autoplay: false, muted: true, naturalW: 1920, naturalH: 1080 } },
  { id: "m2", kind: "media", x: 9012, y: 2217, w: 1312, h: 773, extra: { media: "video", src: "flowform-media:rooms/x/clip.mp4", autoplay: false, muted: true, durationMs: 12000 } },
  { id: "m3", kind: "media", x: 9527, y: 230, w: 360, h: 202.5, extra: { media: "video", src: "flowform-media:rooms/x/note.mp4", autoplay: false, muted: true, videoNote: true } },
  { id: "n1", kind: "note", x: 13886, y: 4790, w: 400, h: 260 },
  { id: "n2", kind: "note", x: 1756, y: 3232, w: 280, h: 300 },
];

function formIndustriesShape() {
  const d = new Y.Doc();
  d.transact(() => {
    const meta = d.getMap("meta");
    meta.set("schema", 7);
    meta.set("name", "A plain canvas");
    meta.set("createdAt", 1);
    meta.set("flowformCanvases", [{ section: SECTION, dx: 144, dy: 144 }]);
    d.getMap("grid").set("tracks", { cols: [15732], rows: [5239] });
    // no parent, frame, cell or grid: a plain canvas
    d.getMap("sections").set(SECTION, { id: SECTION, name: "Canvas", c0: 0, r0: 0, c1: 0, r1: 0, flowform: { board: "b", canvas: "c" } });
    for (const c of CARDS) {
      d.getMap("objects").set(c.id, {
        id: c.id,
        kind: c.kind,
        sectionId: SECTION,
        name: `card ${c.id}`,
        x: c.x,
        y: c.y,
        float: true,
        bornAt: 1,
        legacy: { kept: true },
        flowform: { kind: "k" },
        ...(c.w != null ? { w: c.w, h: c.h } : {}),
        ...c.extra,
      });
    }
    const text = new Y.Text();
    text.insert(0, "words");
    d.getMap("noteText").set("n1", text);
    const cells = new Y.Map<string>();
    cells.set("0,0", "1");
    d.getMap("cells").set("t1", cells);
  });
  return Y.encodeStateAsUpdateV2(d);
}

test("a room on one plain canvas: every card is in its section, at its own place, at a finite fit", async (t) => {
  let board_: typeof import("../src/sync/board");
  let store: typeof import("../src/state/store");
  try {
    board_ = await import("../src/sync/board");
    store = await import("../src/state/store");
  } catch (e) {
    return t.skip(`sync/board.ts doesn't load outside a browser here: ${(e as Error).message}`);
  }
  let push: (m: ArrayBuffer) => void = () => {};
  const open: OpenRoom = async (_server, _room, _name, onMessage) => {
    push = onMessage;
    return () => {};
  };
  board_.setFlowformRoomsForTests(open);
  board_.joinBoard("plain-canvas", { id: "u1", name: "Tess", email: "t@x", color: "#000", role: "member" } as never);
  await tick();
  push(live());
  push(tagged(FRAME_SYNCED, formIndustriesShape()));

  const st = store.getState();
  assert.deepEqual(Object.keys(st.sections), [SECTION], "the canvas is the board's one section, in view");
  assert.deepEqual(st.grid, { cols: [15732], rows: [5239] });
  const inSection = store.objectsInSection(SECTION);
  assert.deepEqual(inSection.map((o) => o.id).sort(), CARDS.map((c) => c.id).sort(), "every kind lands in the section");
  const flow = store.sectionFlow(SECTION);
  assert.ok(Number.isFinite(flow.fit) && flow.fit > 0 && flow.fit <= 1, `fit ${flow.fit}`);
  assert.equal(flow.clipped, false, "nothing is cut off: the section is as large as the canvas");
  for (const c of CARDS) {
    const o = inSection.find((x) => x.id === c.id)!;
    assert.deepEqual(store.effectivePos(o), { x: c.x, y: c.y }, `${c.id} keeps its own place`);
    const size = store.objectPixelSize(o);
    assert.ok(Number.isFinite(size.w) && Number.isFinite(size.h) && size.w > 0 && size.h > 0, `${c.id} has a size`);
  }
  // the section's body holds the farthest card
  const rect = store.sectionBaseRect(st.grid, st.sections[SECTION]);
  assert.ok(flow.extent.w * flow.fit <= rect.w && flow.extent.h * flow.fit <= rect.h, JSON.stringify({ extent: flow.extent, rect }));
  assert.equal(board_.activeBoard()?.isReadOnly, true);

  board_.setFlowformRoomsForTests(null);
  await board_.forgetDevice();
});
