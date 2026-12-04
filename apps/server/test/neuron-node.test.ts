/**
 * The neuron view's node, 2026-12-03 (Josh: richer tables, a pulled table placed beside its section, the agent in a
 * node's terminal knowing the node, FactoryForm under PartForm):
 *
 *  - a page table's pictures are fetched in the page and archived, its file links are file cells, a picture from
 *    another site is never fetched, and one fetched once isn't archived twice (richcells.ts);
 *  - a section goes in beside or below another, moving what's after it and growing what's across it (sectionBy);
 *  - `pull_outlet` with `beside` makes the table in a new section right beside the one named;
 *  - the node an agent is asked from is described from the board: its ports, the wires in and out and what's on
 *    them; anything that isn't a card or section of this grid isn't a node (focus.ts);
 *  - FactoryForm's twin section goes under the section named (`lay_factoryform_twin` `below`).
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-neuron-node-"));
process.env.FOUNDATION_STARTER_DIR = "";
process.env.FOUNDATION_ADMIN_EMAILS = "boss@formindustries.com";

const { closeBoards, editBoard, getBoard, createBoardRow } = await import("../src/boards.ts");
const auth = await import("../src/auth.ts");
const { runTool } = await import("../src/tools.ts");
const { setConnectorReader, stopFlows } = await import("../src/flows.ts");
const { richRows, cellKind } = await import("../src/richcells.ts");
const { focusBlock, isFocus } = await import("../src/focus.ts");
const { appendSection, boardMaps, readTracks, sectionBy, uid } = await import("@foundation/protocol");
type PanelDoc = import("@foundation/protocol").PanelDoc;
type ConnectorState = import("../src/connectors.ts").ConnectorState;
after(() => {
  stopFlows();
  closeBoards();
});

const ada = auth.upsertUser("ada@formindustries.com", "Ada Lovelace");
const board = createBoardRow("Neuron node");
const person = { boardId: board, actor: "Ada Lovelace", userId: ada.id, person: true };
const m = () => boardMaps(getBoard(board).doc);

setConnectorReader(async (id) => ({ id, name: "BomForm", ok: true, url: "", summary: "1 list", metrics: [], detail: { critical: { total: 2, undocumented: [{ part: "valve", qty: 2 }, { part: "fan", qty: 1 }] } }, checkedAt: Date.now() }) as ConnectorState);

test("a page table's pictures are archived and its files are file cells; another site's picture is never fetched", async () => {
  const asked: string[] = [];
  const kept: string[] = [];
  const grab = async (url: string) => {
    asked.push(url);
    if (url.includes("huge")) return { mime: "image/png", body: Buffer.alloc(5_000_000) };
    return { mime: "image/png", body: Buffer.from([137, 80, 78, 71]) };
  };
  const keep = async (_g: unknown, name: string) => {
    kept.push(name);
    return `/files/f${kept.length}`;
  };
  const known = new Map<string, string>();
  const page = "https://partform.example.com/parts";
  const rows = [
    { part: "img::valve photo::https://partform.example.com/img/valve.png", drawing: "file::Valve drawing::https://partform.example.com/d/valve.pdf", site: "https://partform.example.com/p/1", qty: 2 },
    { part: "img::tracker::https://ads.example.net/pixel.png", drawing: "https://partform.example.com/d/fan.step", site: "words", qty: 1 },
    { part: "https://partform.example.com/img/fan.jpg", drawing: "", site: "img::too big::https://partform.example.com/img/huge.png", qty: 3 },
  ];
  const out = await richRows(rows, page, grab, keep, known);
  assert.equal(out.rows[0].part, "img::valve photo::/files/f1");
  assert.equal(out.rows[0].drawing, "file::Valve drawing::https://partform.example.com/d/valve.pdf");
  assert.equal(out.rows[0].site, "https://partform.example.com/p/1", "a link stays a link");
  assert.equal(out.rows[0].qty, 2);
  assert.equal(out.rows[1].part, "tracker", "another site's picture: its words, never fetched");
  assert.equal(out.rows[1].drawing, "file::fan.step::https://partform.example.com/d/fan.step", "a bare file address is a file cell");
  assert.equal(out.rows[2].part, "img::fan.jpg::/files/f2", "a bare picture address in a CSV is fetched too");
  assert.equal(out.rows[2].site, "too big", "a picture over the limit isn't archived");
  assert.ok(!asked.some((u) => u.includes("ads.example.net")), asked.join(" "));
  // read again: what was archived is used, not fetched and kept twice
  asked.length = 0;
  const again = await richRows(rows.slice(0, 1), page, grab, keep, known);
  assert.equal(again.rows[0].part, "img::valve photo::/files/f1");
  assert.deepEqual(asked, []);
  assert.equal(cellKind("https://x.test/a.STL"), "file");
  assert.equal(cellKind("https://x.test/a"), "link");
  assert.equal(cellKind("bolt M6"), "text");
});

test("a section beside or below another: what's after it moves along, what's across it grows", () => {
  const ids = editBoard(board, "test", (doc) => {
    const a = appendSection(doc, "PartForm");
    const b = appendSection(doc, "Floor");
    return { a: a.id, b: b.id };
  });
  const before = { a: m().sections.get(ids.a)!, b: m().sections.get(ids.b)!, cols: readTracks(getBoard(board).doc).cols.length, rows: readTracks(getBoard(board).doc).rows.length };
  const beside = editBoard(board, "test", (doc) => sectionBy(doc, boardMaps(doc).sections.get(ids.a)!, "PartForm · data", "right"));
  assert.equal(beside.c0, before.a.c1 + 1);
  assert.equal(m().sections.get(ids.b)!.c0, before.b.c0 + 1, "the section after it moved along");
  assert.equal(readTracks(getBoard(board).doc).cols.length, before.cols + 1);
  const below = editBoard(board, "test", (doc) => sectionBy(doc, boardMaps(doc).sections.get(ids.a)!, "FactoryForm", "below"));
  assert.deepEqual([below.c0, below.c1, below.r0], [m().sections.get(ids.a)!.c0, m().sections.get(ids.a)!.c1, m().sections.get(ids.a)!.r1 + 1]);
  assert.equal(readTracks(getBoard(board).doc).rows.length, before.rows + 1);
  // a section beside it, not across the new row, keeps its rows
  assert.equal(m().sections.get(ids.b)!.r1, before.b.r1);
});

test("pull_outlet beside a section: the table goes in a new section right beside it, named for its card", async () => {
  const sec = editBoard(board, "test", (doc) => appendSection(doc, "Supply"));
  const bom = { id: uid("pnl"), kind: "panel", panel: "connector", connector: "bomform", sectionId: sec.id, name: "BomForm", x: 0, y: 0, float: false, bornAt: 1, w: 440, h: 300, ports: [{ id: "p_out", name: "out", dir: "out", type: "json" }] } as unknown as PanelDoc;
  editBoard(board, "test", (doc) => boardMaps(doc).objects.set(bom.id, bom));
  const out = (await runTool(person, "pull_outlet", { card: bom.id, outlet: "critical.undocumented", beside: "Supply", request_id: "b1" })) as { table: string; section: string };
  const made = m().sections.get(out.section)!;
  assert.equal(made.name, "BomForm · data");
  assert.equal(made.c0, m().sections.get(sec.id)!.c1 + 1);
  assert.equal(m().objects.get(out.table)?.sectionId, made.id);
  await assert.rejects(runTool(person, "pull_outlet", { card: bom.id, outlet: "costs", beside: "Nowhere", request_id: "b2" }));
});

test("the node an agent is asked from: its ports and the wires in and out, from the board; nothing else is a node", () => {
  const ids = editBoard(board, "test", (doc) => {
    const s = appendSection(doc, "Parts");
    const mm = boardMaps(doc);
    const feed = { id: uid("pnl"), kind: "panel", panel: "app", sectionId: s.id, name: "PartForm", url: "https://partform.example.com", repo: "form/partform", x: 0, y: 0, float: false, bornAt: 1, w: 400, h: 300, ports: [{ id: "o1", name: "parts", dir: "out", type: "bom" }, { id: "i1", name: "brief", dir: "in", type: "text" }, { id: "o2", name: "spare", dir: "out", type: "json" }], outputs: { o1: { summary: "Parts · 2 rows", rows: [{ part: "valve" }, { part: "fan" }] } } } as unknown as PanelDoc;
    const note = { id: uid("pnl"), kind: "panel", panel: "app", sectionId: s.id, name: "Brief", x: 0, y: 0, float: false, bornAt: 2, w: 300, h: 200, ports: [{ id: "bo", name: "text", dir: "out", type: "text" }], outputs: { bo: "make it quiet" } } as unknown as PanelDoc;
    const table = { id: uid("tbl"), kind: "table", sectionId: s.id, name: "Parts table", x: 0, y: 0, float: false, bornAt: 3, cols: 4, rows: 8 };
    mm.objects.set(feed.id, feed);
    mm.objects.set(note.id, note);
    mm.objects.set(table.id, table as never);
    mm.links.set("w_in", { id: "w_in", from: { panel: note.id, port: "bo" }, to: { panel: feed.id, port: "i1" }, label: "the brief" });
    mm.links.set("w_out", { id: "w_out", from: { panel: feed.id, port: "o1" }, to: { panel: table.id, port: "rows" } });
    return { feed: feed.id, section: s.id };
  });
  const card = focusBlock(board, ids.feed);
  assert.match(card, /<focus node="PartForm"/);
  assert.match(card, /its page: https:\/\/partform\.example\.com/);
  assert.match(card, /its code: form\/partform/);
  assert.match(card, /Inputs \(1\):\n- \[text\] “the brief” from Brief \(in Parts\) · text, into PartForm \(in Parts\) · brief: "make it quiet"/);
  assert.match(card, /Outputs \(1\):\n- \[bom\] to Parts table \(in Parts\) · rows, out of PartForm \(in Parts\) · parts: Parts · 2 rows · 2 rows \(part\)/);
  assert.match(card, /open ports \(nothing wired\): out “spare” \[json\]/);
  // a section: what's in it, and only the wires that cross its edge (here, none)
  const sec = focusBlock(board, ids.section);
  assert.match(sec, /the section “Parts”, holding 3 cards/);
  assert.match(sec, /Inputs \(0\):\n- none wired/);
  assert.equal(isFocus(board, ids.feed), true);
  assert.equal(isFocus(board, ids.section), true);
  assert.equal(isFocus(board, "nope"), false);
  assert.equal(focusBlock(board, "nope"), "");
});

test("FactoryForm's twin section goes under the section named", async () => {
  const fresh = createBoardRow("Twin under");
  const ctx = { ...person, boardId: fresh };
  const pf = editBoard(fresh, "test", (doc) => {
    appendSection(doc, "Brief");
    return appendSection(doc, "PartForm");
  });
  const r = (await runTool(ctx, "lay_factoryform_twin", { below: "PartForm", request_id: "t1" })) as { section: string };
  const mm = boardMaps(getBoard(fresh).doc);
  const tw = mm.sections.get(r.section)!;
  const p = mm.sections.get(pf.id)!;
  assert.equal(tw.name, "FactoryForm twin");
  assert.deepEqual([tw.c0, tw.c1, tw.r0], [p.c0, p.c1, p.r1 + 1]);
  await assert.rejects(runTool({ ...ctx, boardId: createBoardRow("Twin none") }, "lay_factoryform_twin", { below: "Nowhere", request_id: "t2" }));
});
