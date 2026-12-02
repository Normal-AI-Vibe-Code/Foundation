import { test } from "node:test";
import assert from "node:assert/strict";
import { foldTools, foldedWidth, groupWidth } from "../src/lib/toolFold";

const tools = [
  { id: "app", group: "add", keep: 9 },
  { id: "table", group: "add", keep: 7 },
  { id: "map", group: "add", keep: 4 },
  { id: "note", group: "add", keep: 8 },
  { id: "machine", group: "machines", keep: 2 },
  { id: "os", group: "machines", keep: 1 },
];
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

test("everything stays when it fits", () => {
  const { shown, folded } = foldTools(tools, 1000);
  assert.deepEqual(ids(shown), ids(tools));
  assert.deepEqual(folded, []);
});

test("the lowest keep folds first, and the bar keeps its order", () => {
  const all = foldedWidth(tools, 0);
  const { shown, folded } = foldTools(tools, all - 1);
  // dropping one tool adds the More button, so the whole machines group goes
  assert.deepEqual(ids(folded), ["machine", "os"]);
  assert.deepEqual(ids(shown), ["app", "table", "map", "note"]);
});

test("the result always fits the room it was given, More included", () => {
  for (let room = 0; room < 260; room += 7) {
    const { shown, folded } = foldTools(tools, room);
    assert.equal(shown.length + folded.length, tools.length);
    if (shown.length) assert.ok(foldedWidth(shown, folded.length) <= room, `room ${room}`);
  }
});

test("no room folds everything into More", () => {
  const { shown, folded } = foldTools(tools, 0);
  assert.deepEqual(shown, []);
  assert.deepEqual(ids(folded), ids(tools));
});

test("a group is its buttons, their gaps and its padding", () => {
  assert.equal(groupWidth(0), 0);
  assert.equal(groupWidth(1), 30);
  assert.equal(groupWidth(3), 4 + 78 + 2);
});
