/**
 * The neuron view's history of connections (neuron/history.ts) and its vehicles (neuron/vehicles.ts): which wires
 * touch a subject, what putting each back would take now, going back to a moment, and a shape for each kind of data.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LinkDoc, TimelineEvent } from "@foundation/protocol";
import { revertTo, wireHistory } from "../src/neuron/history.ts";
import { vehicleOf, VEHICLE_SHAPES } from "../src/neuron/vehicles.ts";

let n = 0;
const ev = (kind: "wire.add" | "wire.remove", wire: string, from: string, to: string, extra: Record<string, unknown> = { fromPort: "o", toPort: "i" }): TimelineEvent => ({
  id: `e${++n}`,
  board: "b",
  section: null,
  at: 1000 + n,
  kind,
  actor: { kind: "person", id: "u1", name: "Ada" },
  object: wire,
  text: `${kind === "wire.add" ? "wired" : "unwired"} x`,
  data: { from, to, ...extra },
});
const link = (id: string, from: string, to: string): LinkDoc => ({ id, from: { panel: from, port: "o" }, to: { panel: to, port: "i" } });
const NAMES: Record<string, string> = { a: "Vision", b: "BOM", c: "Plan", d: "Elsewhere" };
const names = (id: string) => NAMES[id];

test("the wires touching a subject, with what putting each back would take now", () => {
  const events = [
    ev("wire.add", "w1", "a", "b"),
    ev("wire.add", "w2", "c", "d"),
    ev("wire.remove", "w1", "a", "b"),
    ev("wire.add", "w3", "a", "b"),
    ev("wire.remove", "w4", "a", "b", {}), // kept before wires kept their ports
    ev("wire.remove", "w5", "a", "gone"),
  ];
  const links = { w2: link("w2", "c", "d"), w3: link("w3", "a", "b") };
  const h = wireHistory(events, links, new Set(["b"]), names);
  assert.deepEqual(
    h.map((e) => e.wire),
    ["w1", "w1", "w3", "w4"],
    "only wires with an end inside; w5's ends aren't the subject's",
  );
  assert.equal(h[0].text, "Vision → BOM");
  assert.equal(h[0].undo, undefined, "w1 is already off");
  assert.deepEqual(h[1].undo, { kind: "put", link: { id: "w1", from: { panel: "a", port: "o" }, to: { panel: "b", port: "i" } } });
  assert.deepEqual(h[2].undo, { kind: "remove", id: "w3" });
  assert.match(h[3].why ?? "", /by hand/);
  // the grid: every wire; an end that's gone can't be put back
  const all = wireHistory(events, links, null, names);
  assert.equal(all.length, 6);
  assert.match(all[5].why ?? "", /isn't on the grid/);
});

test("back to a moment: each wire changed since is put as it was then, newest first; no-ops left out", () => {
  const events = [ev("wire.add", "w1", "a", "b"), ev("wire.add", "w2", "a", "c"), ev("wire.remove", "w1", "a", "b"), ev("wire.add", "w3", "c", "b"), ev("wire.remove", "w2", "a", "c"), ev("wire.add", "w2b", "a", "c")];
  const links = { w3: link("w3", "c", "b"), w2b: link("w2b", "a", "c") };
  const h = wireHistory(events, links, null, names);
  // just after w2 was made: w1 and w2 on, w3 and w2b not yet
  const steps = revertTo(h, h[1].id, links);
  assert.deepEqual(steps, [
    { kind: "remove", id: "w2b" },
    { kind: "put", link: { id: "w2", from: { panel: "a", port: "o" }, to: { panel: "c", port: "i" } } },
    { kind: "remove", id: "w3" },
    { kind: "put", link: { id: "w1", from: { panel: "a", port: "o" }, to: { panel: "b", port: "i" } } },
  ]);
  // the newest: nothing to do
  assert.deepEqual(revertTo(h, h[h.length - 1].id, links), []);
  assert.deepEqual(revertTo(h, "nope", links), []);
});

test("a vehicle for each kind of data, every shape drawn", () => {
  assert.equal(vehicleOf("data"), "container");
  assert.equal(vehicleOf("csv"), "container");
  assert.equal(vehicleOf("text"), "capsule");
  assert.equal(vehicleOf("image"), "disc");
  assert.equal(vehicleOf("cad"), "disc");
  assert.equal(vehicleOf("number"), "dart");
  assert.equal(vehicleOf("bom"), "hex");
  assert.equal(vehicleOf("json"), "diamond");
  assert.equal(vehicleOf(undefined), "diamond");
  for (const d of Object.values(VEHICLE_SHAPES)) assert.match(d, /^M[-\d. ]+/);
});
