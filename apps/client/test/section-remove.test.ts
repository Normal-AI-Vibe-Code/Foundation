/**
 * Removing a section puts the grid back as it was before the section was added (2026-12-02, Josh: "When I deleted
 * the table it merged the top and bottom, it should have returned to its previous state"): its rows or columns come
 * out and a section spanning across them shrinks back, instead of a neighbour growing into the hole.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { addSectionAdjacent, applyRemote, getState, removeSection } from "../src/state/store";

function board(sections: Record<string, { c0: number; r0: number; c1: number; r1: number }>, cols: number[], rows: number[]) {
  applyRemote({
    grid: { cols, rows },
    sections: Object.fromEntries(Object.entries(sections).map(([id, s]) => [id, { id, name: id, ...s }])),
    notes: {},
    tables: {},
    maps: {},
    media: {},
    panels: {},
    links: {},
  });
}
const spans = () => Object.fromEntries(Object.values(getState().sections).map((s) => [s.id, [s.c0, s.r0, s.c1, s.r1]]));
const grid = () => ({ cols: getState().grid.cols, rows: getState().grid.rows });

for (const side of ["below", "above", "right", "left"] as const)
  test(`a section added ${side} and removed leaves the grid as it was`, () => {
    board({ A: { c0: 0, r0: 0, c1: 0, r1: 0 }, B: { c0: 1, r0: 0, c1: 1, r1: 0 } }, [1200, 900], [800]);
    const before = { spans: spans(), grid: grid() };
    const id = addSectionAdjacent("A", side)!;
    assert.ok(id);
    removeSection(id);
    assert.deepEqual(spans(), before.spans);
    assert.deepEqual(grid(), before.grid);
  });

test("removing the bottom of two stacked sections doesn't stretch the top over both", () => {
  board({ Top: { c0: 0, r0: 0, c1: 0, r1: 0 }, Bottom: { c0: 0, r0: 1, c1: 0, r1: 1 } }, [1200], [700, 500]);
  removeSection("Bottom");
  assert.deepEqual(spans(), { Top: [0, 0, 0, 0] });
  assert.deepEqual(grid(), { cols: [1200], rows: [700] });
});

test("a section whose column another spans across: the column comes out and that one shrinks back", () => {
  // A B over C (C spans both columns): B was added right of A
  board({ A: { c0: 0, r0: 0, c1: 0, r1: 0 }, B: { c0: 1, r0: 0, c1: 1, r1: 0 }, C: { c0: 0, r0: 1, c1: 1, r1: 1 } }, [600, 400], [500, 500]);
  removeSection("B");
  assert.deepEqual(spans(), { A: [0, 0, 0, 0], C: [0, 1, 0, 1] });
  assert.deepEqual(grid(), { cols: [600], rows: [500, 500] });
});

test("when its row and its column are both shared, a neighbour still grows into the hole", () => {
  // A B / C D: B shares its row with A and its column with D; D, below it, grows up into its cell (as before)
  board({ A: { c0: 0, r0: 0, c1: 0, r1: 0 }, B: { c0: 1, r0: 0, c1: 1, r1: 0 }, C: { c0: 0, r0: 1, c1: 0, r1: 1 }, D: { c0: 1, r0: 1, c1: 1, r1: 1 } }, [600, 600], [500, 500]);
  removeSection("B");
  assert.deepEqual(spans(), { A: [0, 0, 0, 0], C: [0, 1, 0, 1], D: [1, 0, 1, 1] });
  assert.deepEqual(grid(), { cols: [600, 600], rows: [500, 500] });
});
