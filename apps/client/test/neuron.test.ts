/**
 * The neuron view's model (neuron/model.ts): what crosses a subject's edge, what is open on it, where its cards
 * reach, for a section, a card and the grid.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNeuron, mcpAddress, sectionTree, subjectKey, type NeuronSnapshot } from "../src/neuron/model.ts";

const port = (id: string, name: string, dir: "in" | "out", type?: string) => ({ id, name, dir, ...(type ? { type } : {}) });
const snap: NeuronSnapshot = {
  board: "company",
  sections: {
    supply: { id: "supply", name: "Supply" },
    inner: { id: "inner", name: "Supply · data", parent: "supply" },
    design: { id: "design", name: "Design" },
    part: { id: "part", name: "partform.apps.normallab.co", host: "pf" },
  },
  objects: [
    { id: "bom", sectionId: "supply", name: "BomForm", kind: "panel", panel: "connector", connector: "bomform", ports: [port("b_in", "in", "in", "json"), port("b_out", "out", "out", "json"), port("b_spare", "spare", "out", "text")], outputs: { b_out: { rows: [{ code: "UL" }] } } },
    { id: "certs", sectionId: "inner", name: "Cert programs", kind: "table" },
    { id: "vision", sectionId: "design", name: "Vision", kind: "panel", panel: "connector", connector: "vision", ports: [port("v_out", "out", "out", "cad")] },
    { id: "brief", sectionId: "design", name: "Brief", kind: "note" },
    { id: "plan", sectionId: "design", name: "Plan", kind: "table" },
    { id: "pf", sectionId: "part", name: "Airform BOM", kind: "panel", panel: "app", url: "https://partform.apps.normallab.co/", ports: [] },
    { id: "docs", sectionId: "design", name: "Docs", kind: "panel", panel: "app", url: "https://example.com/docs", via: "frame", mcp: "https://example.com/mcp", ports: [] },
    { id: "box", sectionId: "design", name: "Build box", kind: "panel", panel: "machine", ports: [] },
  ],
  links: [
    { id: "l1", from: { panel: "vision", port: "v_out" }, to: { panel: "bom", port: "b_in" }, label: "designs" },
    { id: "l2", from: { panel: "brief", port: "text" }, to: { panel: "bom", port: "b_in" } },
    { id: "l3", from: { panel: "bom", port: "b_out" }, to: { panel: "certs", port: "rows" }, label: "cert programs" },
    { id: "l4", from: { panel: "certs", port: "rows" }, to: { panel: "plan", port: "rows" } },
    { id: "l5", from: { panel: "supply", port: "section" }, to: { panel: "plan", port: "B2" } },
  ],
};

test("a section: wires across its edge are lanes, typed by the port they leave; wires within it are counted, not drawn", () => {
  const m = buildNeuron(snap, { kind: "section", id: "supply" });
  assert.equal(m.title, "Supply");
  assert.deepEqual(m.cards.map((c) => c.id), ["bom", "certs"], "cards in its own sections are its cards");
  assert.deepEqual(m.inputs.map((l) => [l.id, l.type, l.port, l.outer.name, l.inner.name, l.outer.section]), [
    ["l1", "cad", "in", "Vision", "BomForm", "Design"],
    ["l2", "text", "in", "Brief", "BomForm", "Design"],
  ]);
  // out of a table by its rows, and out of the section itself (a section standing as a wire's end)
  assert.deepEqual(m.outputs.map((l) => [l.id, l.type, l.port, l.outer.name, l.feeds]), [
    ["l4", "data", "rows", "Plan", "plan"],
    ["l5", "data", "section", "Plan", "plan"],
  ]);
  assert.equal(m.inside, 1, "BomForm → Cert programs runs inside it");
  // nothing on a note's wire is known here; a panel's output is
  assert.equal(m.inputs[0].value, undefined);
  assert.equal(m.inputs[1].value, undefined);
  // open ports: wired ones are left out
  assert.deepEqual(m.openIn, []);
  assert.deepEqual(m.openOut.map((p) => p.port.name), ["spare"]);
  assert.deepEqual(m.systems.map((s) => [s.card.id, s.how, s.where, s.outlets]), [["bom", "connector", "bomform", true]]);
  assert.match(m.what, /A section of 2 cards in 1 section of its own/);
});

test("a card: its own wires only; a fed table's lane says what it feeds and carries the value on it", () => {
  const m = buildNeuron(snap, { kind: "card", id: "certs" });
  assert.deepEqual(m.inputs.map((l) => [l.id, l.type, l.feeds, JSON.stringify(l.value)]), [["l3", "json", "certs", '{"rows":[{"code":"UL"}]}']]);
  assert.deepEqual(m.outputs.map((l) => l.id), ["l4"]);
  assert.equal(m.inside, 0);
  assert.equal(m.what, "A table card in Supply · data");
  const c = buildNeuron(snap, { kind: "card", id: "bom" });
  assert.deepEqual([c.inputs.length, c.outputs.length], [2, 1]);
  assert.equal(c.what, "A connector card in Supply");
});

test("where cards reach: a HyperForm page is the browser's (it has tables to give), a framed page and a machine have none", () => {
  const hosted = buildNeuron(snap, { kind: "section", id: "part" });
  assert.equal(hosted.what, "A section filled by Airform BOM");
  assert.deepEqual(hosted.systems.map((s) => [s.how, s.where, s.outlets]), [["page", "partform.apps.normallab.co", true]]);
  assert.deepEqual([hosted.inputs.length, hosted.outputs.length, hosted.openIn.length, hosted.openOut.length], [0, 0, 0, 0]);
  const design = buildNeuron(snap, { kind: "section", id: "design" });
  assert.deepEqual(design.systems.map((s) => [s.card.id, s.how, s.outlets, s.mcp ?? null]), [
    ["vision", "connector", true, null],
    ["docs", "frame", false, "https://example.com/mcp"],
    ["box", "machine", false, null],
  ]);
});

test("the grid: every wire is inside it, and its systems are what reaches it from outside", () => {
  const m = buildNeuron(snap, { kind: "grid" });
  assert.deepEqual([m.inputs.length, m.outputs.length, m.inside], [0, 0, 5]);
  assert.equal(m.systems.length, 5);
  assert.equal(m.what, "The grid: 3 sections, 8 cards");
});

test("a subject that's gone says so; nested sections; keys and the address for other programs", () => {
  assert.equal(buildNeuron(snap, { kind: "section", id: "nope" }).missing, true);
  assert.equal(buildNeuron(snap, { kind: "card", id: "nope" }).missing, true);
  assert.deepEqual([...sectionTree(snap.sections, "supply")], ["supply", "inner"]);
  assert.deepEqual([subjectKey({ kind: "grid" }), subjectKey({ kind: "card", id: "x" })], ["grid", "card:x"]);
  assert.equal(mcpAddress("http://localhost:4410/", "a b"), "http://localhost:4410/mcp?board=a%20b");
  assert.equal(mcpAddress("http://localhost:4410", "company", "code"), "http://localhost:4410/mcp?board=company&mode=code");
});
