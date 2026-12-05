/**
 * 2026-12-04, Josh: section lines picked together and moved together (lib/gridLines.ts), and a trackpad's
 * stream of wheel events kept as one gesture (lib/wheel.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clickPick, dragLines, extendPick, grabbableLines } from "../src/lib/gridLines";
import { GESTURE_GAP_MS, gestureAction, newGesture, touchGesture } from "../src/lib/wheel";

const grid = { cols: [500, 600, 700, 800], rows: [400, 400, 400] };
// A1:B1 merged across col line 0; everything else one cell each
const sections = [
  { c0: 0, c1: 1, r0: 0, r1: 0 },
  { c0: 2, c1: 2, r0: 0, r1: 0 },
  { c0: 3, c1: 3, r0: 0, r1: 0 },
  { c0: 0, c1: 0, r0: 1, r1: 2 },
  { c0: 1, c1: 3, r0: 1, r1: 1 },
];

test("the lines of an axis that can be grabbed are the ones dividing sections somewhere", () => {
  assert.deepEqual(grabbableLines(grid, sections, "col"), [0, 1, 2], "col line 0 divides in rows 1 and 2, though not row 0");
  assert.deepEqual(grabbableLines(grid, sections, "row"), [0, 1]);
});

test("a line alone moves its own track by the whole drag", () => {
  const m = dragLines(grid.cols, 1, 120, null, 420);
  assert.deepEqual([...m], [[1, 720]]);
  assert.deepEqual([...dragLines(grid.cols, 1, 120, [1], 420)], [[1, 720]], "a pick of one is the same");
  assert.deepEqual([...dragLines(grid.cols, 1, 120, [0, 2], 420)], [[1, 720]], "a line outside the pick moves alone");
});

test("picked lines grow evenly, and the dragged one stays under the pointer", () => {
  const pick = [0, 1, 2];
  const m = dragLines(grid.cols, 2, 300, pick, 420);
  // three picked lines at or before line 2: each track grows by 100
  assert.deepEqual([...m], [[0, 600], [1, 700], [2, 800]]);
  const before = grid.cols.slice(0, 3).reduce((a, b) => a + b, 0);
  const after = [...m.values()].reduce((a, b) => a + b, 0);
  assert.equal(after - before, 300, "line 2 moved exactly as far as the pointer");
  // dragging the first line: it alone sits at or before itself, so every picked track takes the whole drag
  assert.deepEqual([...dragLines(grid.cols, 0, 50, pick, 420)], [[0, 550], [1, 650], [2, 750]]);
});

test("no track goes under its minimum", () => {
  const m = dragLines(grid.cols, 1, -900, [0, 1], 420);
  assert.deepEqual([...m], [[0, 420], [1, 420]]);
});

test("a click picks a line, a second click lets it go; Shift adds and drops; the zoom key takes the axis", () => {
  const lines = [0, 1, 2];
  let p = clickPick(null, "col", 1, { all: false, add: false }, lines);
  assert.deepEqual(p, { axis: "col", lines: [1] });
  assert.equal(clickPick(p, "col", 1, { all: false, add: false }, lines), null);
  p = clickPick(p, "col", 2, { all: false, add: true }, lines);
  assert.deepEqual(p, { axis: "col", lines: [1, 2] });
  p = clickPick(p, "col", 1, { all: false, add: true }, lines);
  assert.deepEqual(p, { axis: "col", lines: [2] });
  assert.deepEqual(clickPick(p, "row", 0, { all: false, add: true }, [0, 1]), { axis: "row", lines: [0] }, "another axis starts again");
  assert.deepEqual(clickPick(p, "col", 0, { all: true, add: false }, lines), { axis: "col", lines: [0, 1, 2] });
});

test("⌃/⌘+arrow adds the next grabbable line that way, and stops at the end", () => {
  const lines = [0, 2, 3];
  let p = { axis: "col" as const, lines: [2] };
  p = extendPick(p, lines, 1);
  assert.deepEqual(p.lines, [2, 3]);
  assert.deepEqual(extendPick(p, lines, 1).lines, [2, 3], "nothing further right");
  assert.deepEqual(extendPick(p, lines, -1).lines, [0, 2, 3], "line 1 can't be grabbed: skipped");
});

const ev = (dx: number, dy: number, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  deltaX: dx,
  deltaY: dy,
  deltaMode: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

test("a trackpad stream keeps the action its first event chose, however it wanders", () => {
  const g = newGesture();
  assert.equal(touchGesture(g, 0), true);
  assert.equal(gestureAction(g, ev(8, 2), "zoom"), "pan", "sideways first: a pan");
  assert.equal(touchGesture(g, 16), false);
  assert.equal(gestureAction(g, ev(1, 9), "zoom"), "pan", "turning downwards mid-stream doesn't start zooming");
  assert.equal(gestureAction(g, ev(0, 3, { ctrlKey: true }), "zoom"), "zoom", "a pinch zooms whenever it comes");
  assert.equal(touchGesture(g, 16 + GESTURE_GAP_MS + 1), true, "after a pause, a new stream");
  assert.equal(gestureAction(g, ev(1, 9), "zoom"), "zoom");
  assert.equal(gestureAction(g, ev(9, 1), "zoom"), "zoom", "and that one keeps zooming");
  assert.equal(gestureAction(g, ev(0, 9, { shiftKey: true }), "zoom"), "pan", "Shift still slides it");
});

test("a new stream belongs to the grid until the viewport says otherwise", () => {
  const g = newGesture();
  touchGesture(g, 0);
  g.owner = "card";
  touchGesture(g, 50);
  assert.equal(g.owner, "card", "the card keeps its own stream");
  touchGesture(g, 50 + GESTURE_GAP_MS + 1);
  assert.equal(g.owner, "grid");
});
