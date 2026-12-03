/**
 * CAD projects as grids (projectpack.ts, visionlib.ts, docs/project-packages.md). A package with parts, a parts
 * list, a CFD and an FEA result and other files becomes a grid of sections; its files are archived on that grid.
 * Importing it again updates the same grid: new bytes swap a part's model (the old file stays), a card a person
 * moved stays put, a note a person edited is left alone, a part gone from the package keeps its card. A path that
 * leaves the package, bytes that don't match their sha256 and a manifest that doesn't parse are refused. Vision's
 * Model Library is read by sha256 from its own files folder, and a file whose bytes don't match is not imported.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-test-"));

const { one } = await import("../src/db.ts");
const { boardMaps, noteTextOf, setNoteText, tableCellsOf } = await import("@foundation/protocol");
const { closeBoards, editBoard, getBoard, listBoards } = await import("../src/boards.ts");
const { importProject, packageFromMemory, packageFromZip, packageFromDir, boardIdForProject, PackageError } = await import("../src/projectpack.ts");
const { packageFromLibrary, readLibrary } = await import("../src/visionlib.ts");

const who = { userId: null, name: "Test import" };
after(() => (closeBoards(), void 0));
const stl = (label: string) => Buffer.from(`solid ${label}\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid ${label}\n`);
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

function drone(overrides: { frame?: Buffer; dropProp?: boolean } = {}) {
  const files = new Map<string, Buffer>([
    ["parts/frame.stl", overrides.frame ?? stl("frame")],
    ["parts/prop.stl", stl("prop")],
    ["cfd/pressure.png", png],
    ["cfd/field.csv", Buffer.from("x,y,p\n0,0,1\n")],
    ["fea/frame-stress.png", png],
    ["drone.solidcraft", Buffer.from("PK fake")],
  ]);
  const manifest = {
    format: "foundation.project/1",
    id: "vision:lab:speed-drone",
    name: "Speed Drone",
    summary: "Racer · 5-inch · six cells",
    source: { app: "Vision", kind: "Lab project", ref: "speed-5" },
    units: "mm",
    parts: [
      { id: "frame", name: "Frame", file: "parts/frame.stl", assembly: "Structure", qty: 1, material: "carbon" },
      ...(overrides.dropProp ? [] : [{ id: "prop", name: "Prop", file: "parts/prop.stl", assembly: "Propulsion", qty: 4 }]),
    ],
    bom: { name: "Parts list", columns: ["Part", "Qty", "Mass (g)"], rows: [["Frame", 1, 92.5], ["Prop", 4, 4.1]] },
    analyses: [
      { id: "cfd", kind: "cfd", name: "Air past the drone at 40 m/s", solver: "LBM", summary: "Drag 3.1 N.", metrics: [{ name: "Drag", value: 3.1, unit: "N" }], images: ["cfd/pressure.png"], files: ["cfd/field.csv"] },
      { id: "fea", kind: "fea", name: "Frame at 8 g", metrics: [{ name: "Peak stress", value: 41.2, unit: "MPa" }, { name: "Safety", value: 2.4 }], images: ["fea/frame-stress.png"] },
    ],
    files: [{ path: "drone.solidcraft", name: "Speed drone.solidcraft" }],
  };
  return packageFromMemory(manifest, files);
}

const objects = (board: string) => [...boardMaps(getBoard(board).doc).objects.values()];
const sectionNames = (board: string) => [...boardMaps(getBoard(board).doc).sections.values()].map((s) => s.name);

test("a package is a grid: overview, model, parts list, an analysis a section, files, all archived here", async () => {
  const r = await importProject(drone(), who);
  assert.equal(r.board, boardIdForProject("vision:lab:speed-drone"));
  assert.equal(r.created, true);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(sectionNames(r.board), ["Overview", "Model", "Parts list", "CFD · Air past the drone at 40 m/s", "FEA · Frame at 8 g", "Files"]);
  assert.equal(listBoards().find((b) => b.id === r.board)?.folder, "Vision");

  const cards = objects(r.board);
  const cad = cards.filter((o) => o.kind === "panel" && o.panel === "file" && o.mime === "model/stl");
  assert.equal(cad.length, 3, "the hero and two parts");
  assert.ok(cad.some((c) => c.name === "Prop ×4"));
  for (const c of cad) {
    const f = one<{ board_id: string; archived_at: number | null }>("select board_id, archived_at from files where id = ?", (c as { fileId: string }).fileId);
    assert.equal(f?.board_id, r.board);
    assert.equal(f?.archived_at, null);
  }
  const doc = getBoard(r.board).doc;
  const bom = cards.find((o) => o.kind === "table" && o.name === "Parts list")!;
  const cells = tableCellsOf(doc, bom.id);
  assert.equal(cells["0,0"], "Part");
  assert.equal(cells["2,1"], "92.5");
  const results = cards.filter((o) => o.kind === "table" && o.name === "Results");
  assert.equal(results.length, 2);
  assert.equal(cards.filter((o) => o.kind === "media").length, 2);
  const overview = cards.find((o) => o.kind === "note" && o.name === "Speed Drone")!;
  assert.match(noteTextOf(doc, overview), /CFD: Air past the drone/);
  assert.ok(cards.some((o) => o.kind === "panel" && o.name === "Speed drone.solidcraft"));
  assert.ok(boardMaps(doc).activity.toArray().some((a) => /imported Speed Drone from Vision/.test(a.text)));
});

test("importing again updates the same grid and leaves a person's work alone", async () => {
  const board = boardIdForProject("vision:lab:speed-drone");
  const before = objects(board);
  const frame = before.find((o) => o.name === "Frame")! as { id: string; fileId: string; x: number };
  const overview = before.find((o) => o.kind === "note" && o.name === "Speed Drone")!;
  editBoard(board, "test", (doc) => {
    const m = boardMaps(doc);
    m.objects.set(frame.id, { ...(m.objects.get(frame.id) as object), x: 1234 } as never);
    setNoteText(doc, overview.id, "My own words about the drone.");
  });

  const r = await importProject(drone({ frame: stl("frame rev B"), dropProp: true }), who);
  assert.equal(r.board, board);
  assert.equal(r.created, false);
  assert.equal(r.sections, 0, "no new sections");
  assert.equal(r.leftAlone, 1, "the edited overview");
  assert.equal(r.goneUpstream, 1, "the prop's card stays");
  const after = objects(board);
  const frame2 = after.find((o) => o.id === frame.id)! as { fileId: string; x: number };
  assert.equal(frame2.x, 1234, "where the person put it");
  assert.notEqual(frame2.fileId, frame.fileId, "the new model");
  assert.ok(one("select id from files where id = ? and archived_at is null", frame.fileId), "the old model is kept");
  assert.equal(noteTextOf(getBoard(board).doc, overview), "My own words about the drone.");
  assert.ok(after.some((o) => o.name === "Prop ×4"));
  assert.equal(after.length, before.length);
});

test("a package is read as untrusted: paths stay inside, bytes match their sha256, a bad manifest is refused whole", async () => {
  assert.throws(() => packageFromMemory({ format: "foundation.project/1", id: "x", name: "x", parts: [{ id: "a", name: "a", file: "../../secret.stl" }] }, new Map()), PackageError);
  assert.throws(() => packageFromMemory({ format: "foundation.project/1", id: "x", name: "x", parts: [{ id: "a", name: "a", file: "C:/Windows/x.stl" }] }, new Map()), PackageError);
  assert.throws(() => packageFromMemory({ format: "foundation.project/9", id: "x", name: "x" }, new Map()), PackageError);
  const r = await importProject(
    packageFromMemory({ format: "foundation.project/1", id: "test:sha", name: "Sha", parts: [{ id: "a", name: "A", file: "a.stl", sha256: "0".repeat(64) }, { id: "b", name: "B", file: "b.stl" }] }, new Map([["a.stl", stl("a")]])),
    who,
  );
  assert.equal(r.missing.length, 2, "a's bytes don't match, b isn't there");
  const notes = objects(r.board).filter((o) => o.kind === "note" && /^[AB]$/.test(o.name));
  assert.equal(notes.length, 2, "each costs its own card, a note that says so");
  // b arrives: its note becomes its 3D card, where the note was
  const noteB = notes.find((o) => o.name === "B")!;
  await importProject(packageFromMemory({ format: "foundation.project/1", id: "test:sha", name: "Sha", parts: [{ id: "a", name: "A", file: "a.stl", sha256: "0".repeat(64) }, { id: "b", name: "B", file: "b.stl" }] }, new Map([["a.stl", stl("a")], ["b.stl", stl("b")]])), who);
  const cardB = objects(r.board).find((o) => o.id === noteB.id)!;
  assert.equal(cardB.kind, "panel");
  assert.equal(cardB.x, noteB.x);
  assert.equal(boardMaps(getBoard(r.board).doc).noteText.get(noteB.id), undefined);

  // a folder: a path out of it reads nothing
  const dir = mkdtempSync(join(tmpdir(), "pkg-"));
  writeFileSync(join(dir, "project.json"), JSON.stringify({ format: "foundation.project/1", id: "test:dir", name: "Dir", parts: [{ id: "p", name: "P", file: "p.stl" }] }));
  writeFileSync(join(dir, "p.stl"), stl("p"));
  const pkg = await packageFromDir(dir);
  assert.ok(await pkg.read("p.stl"));
  assert.equal(await pkg.read("../project.json"), null);
});

test("a zip with project.json inside one folder imports", async () => {
  const zip = zipSync({
    "fan/project.json": strToU8(JSON.stringify({ format: "foundation.project/1", id: "test:zip", name: "Fan", parts: [{ id: "hub", name: "Hub", file: "hub.stl" }] })),
    "fan/hub.stl": new Uint8Array(stl("hub")),
  });
  const r = await importProject(packageFromZip(zip), who);
  assert.deepEqual(r.missing, []);
  assert.ok(objects(r.board).some((o) => o.name === "Hub"));
  assert.throws(() => packageFromZip(new Uint8Array([1, 2, 3])), PackageError);
});

test("Vision's Model Library: designs by sha256 from its own files folder; bytes that don't match aren't imported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "modelform-"));
  mkdirSync(join(dir, "files"));
  const good = stl("bracket");
  const sha = createHash("sha256").update(good).digest("hex");
  writeFileSync(join(dir, "files", `${sha}.stl`), good);
  const badSha = "f".repeat(64);
  writeFileSync(join(dir, "files", `${badSha}.step`), "not what its name says");
  writeFileSync(
    join(dir, "library.json"),
    JSON.stringify({
      designs: [{ id: "d1", title: "Bracket", note: "", updatedMs: 2 }, { id: "d2", title: "Gone", removed: true }, { nonsense: true }],
      revisions: [
        { id: "r1", designId: "d1", n: 1, name: "bracket.step", ext: ".step", sha256: badSha, file: "C:\\elsewhere\\x.step" },
        { id: "r2", designId: "d1", n: 2, name: "bracket.stl", ext: ".stl", sha256: sha, file: "C:\\elsewhere\\y.stl" },
      ],
    }),
  );
  const lib = readLibrary(dir);
  assert.deepEqual(lib.designs.map((d) => d.title), ["Bracket"]);
  const pkg = packageFromLibrary(["d1"], { dir });
  assert.equal(pkg.manifest.id, "vision:modelform:d1");
  const r = await importProject(pkg, who);
  assert.equal(r.missing.length, 1, "the revision whose bytes don't match");
  assert.ok(objects(r.board).some((o) => o.kind === "panel" && o.name === "Bracket"));
});
