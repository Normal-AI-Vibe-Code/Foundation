/**
 * The grid's data channels as one list (shell/channelModel.ts): wires, a map's rows and formula references,
 * and the neuron view counting a formula that crosses a section's edge as a flow, like any wire.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { channelsFrom, isSheetChannel, sheetChannelLinks } from "../src/shell/channelModel.ts";
import { buildNeuron, type NeuronSnapshot } from "../src/neuron/model.ts";

const kinds: Record<string, "table" | "note" | "section" | "panel" | "map"> = { parts: "table", summary: "table", target: "note", feed: "panel", pins: "map", inv: "section", rep: "section" };
const channels = channelsFrom({
  links: [{ id: "w1", from: { panel: "feed", port: "orders" }, to: { panel: "parts", port: "rows" }, label: "orders" }],
  maps: [{ id: "pins", sourceTableId: "parts" }, { id: "nomap", sourceTableId: null }],
  tableDeps: [{ source: "parts", dependent: "summary" }],
  objectDeps: [
    { source: "target", dependent: "summary" },
    { source: "feed", dependent: "summary" },
    { source: "inv", dependent: "summary" },
    { source: "gone", dependent: "summary" },
  ],
  kindOf: (id) => kinds[id],
});

test("wires, a map's rows and formulas are one list, each saying what leaves what and how", () => {
  assert.deepEqual(
    channels.map((c) => `${c.how}:${c.from}.${c.fromPort}>${c.to}.${c.toPort}`),
    ["wire:feed.orders>parts.rows", "map:parts.rows>pins.pins", "formula:parts.rows>summary.rows", "formula:target.text>summary.rows", "formula:feed.value>summary.rows", "formula:inv.cards>summary.rows"],
  );
  assert.ok(!channels.some((c) => c.from === "gone"), "something that isn't on the board is no channel");
  assert.deepEqual(channels.map((c) => isSheetChannel(c.id)), [false, true, true, true, true, true]);
});

test("the neuron view counts a formula across a section's edge as a flow in and out, and one inside as inside", () => {
  const snap: NeuronSnapshot = {
    board: "b",
    sections: { inv: { id: "inv", name: "Inventory" }, rep: { id: "rep", name: "Report" } },
    objects: [
      { id: "parts", sectionId: "inv", name: "Parts", kind: "table" },
      { id: "target", sectionId: "inv", name: "Target", kind: "note" },
      { id: "feed", sectionId: "inv", name: "Feed", kind: "panel", panel: "app", ports: [{ id: "orders", name: "orders", dir: "out", type: "json" }], outputs: { orders: [1] } },
      { id: "pins", sectionId: "inv", name: "Where", kind: "map" },
      { id: "summary", sectionId: "rep", name: "Summary", kind: "table" },
    ],
    links: [{ id: "w1", from: { panel: "feed", port: "orders" }, to: { panel: "parts", port: "rows" }, label: "orders" }, ...sheetChannelLinks(channels)],
  };
  const report = buildNeuron(snap, { kind: "section", id: "rep" });
  assert.deepEqual(report.inputs.map((l) => `${l.outer.name}>${l.inner.name}:${l.type}:${l.label}`).sort(), ["Feed>Summary:data:formula", "Inventory>Summary:data:formula", "Parts>Summary:data:formula", "Target>Summary:text:formula"]);
  assert.equal(report.outputs.length, 0);
  const inventory = buildNeuron(snap, { kind: "section", id: "inv" });
  assert.equal(inventory.outputs.length, 4, "what Summary reads leaves Inventory");
  assert.equal(inventory.inside, 2, "the wire into Parts and Parts' rows on the map stay inside");
  // the table itself: everything it reads, nothing it feeds
  const summary = buildNeuron(snap, { kind: "card", id: "summary" });
  assert.equal(summary.inputs.length, 4);
  // an open port that a formula reads is still open to a wire
  assert.equal(inventory.openOut.length, 0, "Feed's one port is wired");
});
