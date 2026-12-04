/**
 * Schema 7 (packages/protocol schema7.ts): the app accepts migrated boards, keeps what it doesn't
 * draw, and checks what flowform-foundation-schema's validate.rs checks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { BOARD, BOARD_SCHEMA, MARKS, boardMaps, keepUnknown, migrate6to7, validateBoardV7, type ArrowDoc, type NoteDoc, type SectionDoc } from "@foundation/protocol";
import { toSectionDoc } from "../src/sync/records";

const codes = (doc: Y.Doc) => validateBoardV7(doc).map((i) => `${i.level}:${i.code}:${i.path}`).sort();

test("schema 7 is the board schema; 6 → 7 only stamps", () => {
  assert.equal(BOARD_SCHEMA, 7);
  assert.equal(BOARD.arrows, "arrows");
  assert.equal(BOARD.legacy, "legacy");
  assert.deepEqual([...MARKS], ["underline", "color", "fontScale"]);
  const doc = new Y.Doc();
  const m = boardMaps(doc);
  m.meta.set("schema", 6);
  m.objects.set("n1", { kind: "note", id: "n1", sectionId: "s1", name: "", x: 0, y: 0, float: false, bornAt: 1, w: 1, h: 1 } as NoteDoc);
  const before = Y.encodeStateAsUpdateV2(doc);
  assert.equal(migrate6to7(doc), true);
  assert.equal(m.meta.get("schema"), 7);
  assert.equal(migrate6to7(doc), false);
  // nothing but meta changed
  const after = new Y.Doc();
  Y.applyUpdateV2(after, before);
  assert.deepEqual(after.getMap("objects").toJSON(), doc.getMap("objects").toJSON());
  // a newer board is left alone
  m.meta.set("schema", 8);
  assert.equal(migrate6to7(doc), false);
  assert.equal(m.meta.get("schema"), 8);
});

test("a migrated board loads whole: the new roots and fields are read as they are", () => {
  const doc = new Y.Doc();
  const m = boardMaps(doc);
  doc.transact(() => {
    m.meta.set("schema", 7);
    m.sections.set("s1", { id: "s1", name: "A", c0: 0, r0: 0, c1: 0, r1: 0, grid: { cols: [1, 1], rows: [1] }, split: { axis: "col", ratio: 0.5 }, frame: { kind: "lattice", folded: true }, legacy: { old: 1 } });
    m.objects.set("n1", { kind: "note", id: "n1", sectionId: "s1", name: "", x: 0, y: 0, float: false, bornAt: 1, w: 1, h: 1, style: { align: "center", fill: "#ffeeaa" }, placeholder: { kind: "floor_plan", reason: "unsupported_kind" }, flowform: { id: "p1", kind: "text" }, legacy: { z: 3 } } as NoteDoc);
    m.objects.set("n2", { kind: "note", id: "n2", sectionId: "s1", name: "", x: 0, y: 0, float: false, bornAt: 1, w: 1, h: 1 } as NoteDoc);
    m.arrows.set("a1", { id: "a1", kind: "connector", from: "n1", to: "n2", head: "end", legacy: { stroke: 2 } } satisfies ArrowDoc);
    m.legacy.set("groups", { g1: { members: ["n1"] } });
  });
  const n1 = m.objects.get("n1") as NoteDoc;
  assert.equal(n1.style?.align, "center");
  assert.equal(n1.placeholder?.reason, "unsupported_kind");
  assert.deepEqual(n1.legacy, { z: 3 });
  assert.equal(m.arrows.get("a1")?.kind, "connector");
  assert.deepEqual(m.legacy.get("groups"), { g1: { members: ["n1"] } });
  assert.deepEqual(codes(doc), []);
});

test("validation mirrors validate.rs: legacy-not-record is the error, the rest warn", () => {
  const doc = new Y.Doc();
  const m = boardMaps(doc);
  doc.transact(() => {
    m.meta.set("schema", 6);
    m.legacy.set("layers", "not a record" as unknown as Record<string, unknown>);
    m.sections.set("cell", { id: "cell", name: "", c0: 0, r0: 0, c1: 0, r1: 0, cell: { id: "c" } } as SectionDoc);
    m.sections.set("split", { id: "split", name: "", c0: 0, r0: 0, c1: 0, r1: 0, grid: { cols: [1, 1, 1], rows: [1] }, split: { axis: "col", ratio: 0.5 } });
    m.sections.set("ratio", { id: "ratio", name: "", c0: 0, r0: 0, c1: 0, r1: 0, grid: { cols: [1, 1], rows: [1] }, split: { axis: "col", ratio: 1 } });
    m.sections.set("frame", { id: "frame", name: "", c0: 0, r0: 0, c1: 0, r1: 0, frame: { kind: "tracks" } });
    const t = new Y.Text();
    m.noteText.set("n1", t);
    t.insert(0, "hello", { underline: true, bold: true });
    m.arrows.set("a1", { id: "a1", kind: "dataflow", from: "gone", to: "gone2" });
  });
  assert.deepEqual(codes(doc), [
    "error:legacy-not-record:legacy/layers",
    "warning:arrow-end-missing:arrows/a1/from",
    "warning:arrow-end-missing:arrows/a1/to",
    "warning:note-mark-unknown:noteText/n1",
    "warning:schema-unstamped:meta/schema",
    "warning:section-frame-without-grid:sections/frame",
    "warning:section-nesting-without-parent:sections/cell",
    "warning:section-split-malformed:sections/ratio",
    "warning:section-split-malformed:sections/split",
  ]);
  m.meta.set("schema", 3);
  assert.ok(codes(doc).includes("error:schema-old:meta/schema"));
  m.meta.set("schema", 9);
  assert.ok(codes(doc).includes("error:schema-newer:meta/schema"));
  m.meta.delete("schema");
  assert.ok(codes(doc).includes("error:schema-missing:meta/schema"));
});

test("legacy survives the client's rewrites of a section; fields it owns follow the store", () => {
  const fromDoc = { id: "s1", name: "A", c0: 0, r0: 0, c1: 1, r1: 1, host: "p1", legacy: { old: true }, frame: { kind: "lattice" as const }, cell: { id: "c1" }, split: { axis: "row" as const, ratio: 0.3 }, stackIndex: 2, flowform: { frame: "f1" } };
  // moved and renamed, host removed, as the store holds it (pullSections spreads the record)
  const moved = { ...fromDoc, name: "B", c1: 3, host: undefined, virtual: true };
  const out = toSectionDoc(moved, { cols: [1], rows: [1] });
  assert.equal(out.name, "B");
  assert.equal(out.c1, 3);
  assert.equal(out.host, undefined);
  assert.ok(!("host" in out));
  assert.ok(!("virtual" in out));
  assert.deepEqual(out.legacy, { old: true });
  assert.deepEqual(out.frame, { kind: "lattice" });
  assert.deepEqual(out.cell, { id: "c1" });
  assert.deepEqual(out.split, { axis: "row", ratio: 0.3 });
  assert.equal(out.stackIndex, 2);
  assert.deepEqual(out.flowform, { frame: "f1" });
  assert.deepEqual(out.grid, { cols: [1], rows: [1] });
  // a plain section is written as before
  assert.deepEqual(toSectionDoc({ id: "s", name: "S", c0: 0, r0: 0, c1: 0, r1: 0 }), { id: "s", name: "S", c0: 0, r0: 0, c1: 0, r1: 0 });
});

test("keepUnknown carries over what the writer doesn't own, drops what it names", () => {
  assert.deepEqual(keepUnknown({ a: 1, b: undefined }, { a: 0, b: 2, legacy: { x: 1 }, gone: 1 }, ["gone"]), { a: 1, legacy: { x: 1 } });
  assert.deepEqual(keepUnknown({ a: 1 }, null), { a: 1 });
  assert.deepEqual(keepUnknown({ a: 1 }, [1, 2]), { a: 1 });
});
