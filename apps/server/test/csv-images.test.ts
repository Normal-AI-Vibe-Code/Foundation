/**
 * A CSV to a wired table, and one kind of picture (2026-12-02; csvdata.ts, filecards.ts, outlets.ts, hostbrowser.ts).
 *
 *  - CSV as apps write it: quotes, "" inside them, line breaks in a field, CRLF, a BOM, `;` or tab between fields;
 *  - a page may be read for a CSV at its own site or one it made (blob: of its origin, data:), never another site's;
 *  - a CSV file card offers its rows; `table_from_csv` from an archive file puts the CSV on the grid, makes a table
 *    and the wire between them, and the table's rows are the CSV's; a second call makes nothing new; a viewer can't;
 *  - a picture put on a grid by `place_file` is an image card (the card a drop makes), not a file card; `copy_card`
 *    copies an image card as an image card on the same file, a note with its text, and refuses a live card;
 *  - a grid that already holds a picture as a file card has it made an image card, same id and place, once;
 *  - in the real browser found on this computer: a page card's linked CSV and the CSV it exports (a blob, kept
 *    instead of a download) are its outlets, for the admin who has it open, and pull into a wired table.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-csvimg-"));
process.env.FOUNDATION_WORK_DIR = mkdtempSync(join(tmpdir(), "foundation-csvimg-work-"));
process.env.FOUNDATION_STARTER_DIR = "";
process.env.FOUNDATION_ADMIN_EMAILS = "boss@formindustries.com";
process.env.FOUNDATION_BROWSER_HOME = "about:blank";

const { closeBoards, editBoard, getBoard, createBoardRow } = await import("../src/boards.ts");
const auth = await import("../src/auth.ts");
const { one } = await import("../src/db.ts");
const { runTool } = await import("../src/tools.ts");
const { stopFlows } = await import("../src/flows.ts");
const { storeFile } = await import("../src/files.ts");
const { parseCsv } = await import("../src/csvdata.ts");
const { imageFileCardsToMedia, pictureSize } = await import("../src/filecards.ts");
const { tableRows } = await import("../src/machineio.ts");
const { handleUpgrade } = await import("../src/sockets.ts");
const hb = await import("../src/hostbrowser.ts");
const { appendSection, boardMaps, noteTextOf, setNoteText, uid, TABLE_PORT } = await import("@foundation/protocol");
type PanelDoc = import("@foundation/protocol").PanelDoc;
type MediaDoc = import("@foundation/protocol").MediaDoc;
type TableDoc = import("@foundation/protocol").TableDoc;
type Outlet = import("@foundation/protocol").Outlet;
type FileRow = import("../src/files.ts").FileRow;

const boss = auth.upsertUser("boss@formindustries.com", "Boss");
const ada = auth.upsertUser("ada@formindustries.com", "Ada Lovelace");
const board = createBoardRow("CSV and pictures");
const person = { boardId: board, actor: "Ada Lovelace", userId: ada.id, person: true };
const agent = { boardId: board, actor: "Lark", userId: ada.id };
const m = () => boardMaps(getBoard(board).doc);
const rowsOf = (id: string) => tableRows(getBoard(board).doc, m().objects.get(id) as TableDoc);
const sec = editBoard(board, "test", (doc) => appendSection(doc, "Parts"));

/** a PNG's first bytes: enough for its size to be read */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

test("CSV as apps write it: quotes, line breaks inside a field, CRLF, a BOM, and the delimiter the header uses", () => {
  const t = parseCsv('\ufeffPart number,Name,"Unit cost"\r\n05506-10254,"Compressor, R32","$200.30"\r\n05506-10256,"Copper ""3/8""\nline two",$50.87\r\n\r\n');
  assert.deepEqual(t.columns, ["Part number", "Name", "Unit cost"]);
  assert.deepEqual(t.rows, [
    ["05506-10254", "Compressor, R32", "$200.30"],
    ["05506-10256", 'Copper "3/8"\nline two', "$50.87"],
  ]);
  assert.deepEqual(parseCsv("a;b;c\n1;2;3").rows, [["1", "2", "3"]]);
  assert.deepEqual(parseCsv("a\tb\n1\t2", { name: "x.tsv" }).columns, ["a", "b"]);
  // short rows are filled out; a header cell left blank gets a name
  assert.deepEqual(parseCsv("a,,c\n1").columns, ["a", "col2", "c"]);
  assert.deepEqual(parseCsv("a,b\n1").rows, [["1", ""]]);
  assert.equal(parseCsv("a\n1\n2\n3", { maxRows: 2 }).cut, 1);
});

test("a page is read for a CSV at its own site or one it made, never another site's", () => {
  const page = "https://partform.apps.normallab.co/parts";
  assert.equal(hb.csvFetchable(page, "https://partform.apps.normallab.co/api/parts.csv"), true);
  assert.equal(hb.csvFetchable(page, "blob:https://partform.apps.normallab.co/0b6f"), true);
  assert.equal(hb.csvFetchable(page, "data:text/csv,a,b"), true);
  assert.equal(hb.csvFetchable(page, "https://evil.example/parts.csv"), false);
  assert.equal(hb.csvFetchable(page, "blob:https://evil.example/0b6f"), false);
  assert.equal(hb.csvFetchable(page, "file:///C:/parts.csv"), false);
  assert.equal(hb.csvFetchable(page, "http://127.0.0.1:4410/files/x"), false);
});

test("table_from_csv: an archive CSV goes on the grid, a table is made, and a wire runs from one to the other", async () => {
  const f = await storeFile(Buffer.from("Part number,Name,Qty\n05506-10254,Compressor,50\n05506-10255,Valve,40\n"), { name: "partform-export.csv", mime: "text/csv", boardId: board, userId: ada.id });
  const out = (await runTool(agent, "table_from_csv", { file: f.id, section: "Parts", request_id: "csv1" })) as { csvCard: string; table: string; link: string; port: string; rows: number; columns: string[] };
  assert.equal(out.rows, 2);
  assert.deepEqual(out.columns, ["Part number", "Name", "Qty"]);
  const card = m().objects.get(out.csvCard) as PanelDoc;
  assert.equal(card.panel, "file");
  assert.equal(card.ports.find((p) => p.id === out.port)?.outlet?.startsWith("csv:"), true);
  const link = m().links.get(out.link)!;
  assert.deepEqual([link.from, link.to], [{ panel: card.id, port: out.port }, { panel: out.table, port: TABLE_PORT }]);
  assert.deepEqual(rowsOf(out.table), [["Part number", "Name", "Qty"], ["05506-10254", "Compressor", "50"], ["05506-10255", "Valve", "40"]]);
  assert.equal(m().objects.get(out.table)?.sectionId, sec.id);

  // the card says what it gives; asked again, the same table, no second card
  const listed = (await runTool(person, "card_outlets", { card: card.id })) as { card: { kind: string }; outlets: Outlet[] };
  assert.equal(listed.card.kind, "file");
  assert.equal(listed.outlets[0].port, out.port);
  const again = (await runTool(agent, "table_from_csv", { file: f.id, request_id: "csv2" })) as { table: string; already?: boolean; csvCard: string };
  assert.deepEqual([again.table, again.already, again.csvCard], [out.table, true, card.id]);

  // a card that isn't a CSV says so; a viewer can't
  const note = (await runTool(agent, "add_note", { section: "Parts", title: "Hi", markdown: "hi" })) as { id: string };
  await assert.rejects(() => runTool(agent, "table_from_csv", { card: note.id }), /no app or connector card|isn't a CSV/);
  await assert.rejects(() => runTool({ boardId: board, actor: "Vee", userId: "v1", person: true }, "table_from_csv", { card: card.id }), /View only|viewer|can't/i);
});

test("a picture put on a grid is an image card, and copy_card copies a card as the same kind of card", async () => {
  const pic = await storeFile(png(345, 460), { name: "IMG_9890.png", mime: "image/png", boardId: board, userId: ada.id });
  const placed = (await runTool(agent, "place_file", { file: pic.id, section: sec.id, request_id: "pf1" })) as { id: string; file: string };
  const media = m().objects.get(placed.id) as MediaDoc;
  assert.equal(media.kind, "media");
  assert.equal(media.media, "image");
  assert.equal(media.src, `/files/${placed.file}`);
  assert.equal(Math.round((media.w * 460) / 345), media.h);

  const copied = (await runTool(agent, "copy_card", { id: placed.id, request_id: "cp1" })) as { copies: string[]; kind: string };
  assert.equal(copied.kind, "image card");
  const copy = m().objects.get(copied.copies[0]) as MediaDoc;
  assert.deepEqual([copy.kind, copy.media, copy.src, copy.w, copy.h, copy.sectionId], ["media", "image", media.src, media.w, media.h, media.sectionId]);
  assert.notEqual(copy.id, media.id);

  const note = (await runTool(agent, "add_note", { section: "Parts", title: "Keep", markdown: "## Keep me" })) as { id: string };
  const two = (await runTool(agent, "copy_card", { id: note.id, times: 2, request_id: "cp2" })) as { copies: string[] };
  assert.equal(two.copies.length, 2);
  for (const id of two.copies) assert.equal(noteTextOf(getBoard(board).doc, { id }), "## Keep me");

  const huddle = editBoard(board, "test", (doc) => {
    const p = { id: uid("pnl"), kind: "panel", panel: "huddle", sectionId: sec.id, name: "Huddle", x: 0, y: 0, float: false, bornAt: 1, w: 300, h: 200, ports: [] } as unknown as PanelDoc;
    boardMaps(doc).objects.set(p.id, p);
    return p;
  });
  await assert.rejects(() => runTool(agent, "copy_card", { id: huddle.id }), /live huddle card/);
});

test("a picture already on a grid as a file card becomes an image card: same id, same place, once", async () => {
  const pic = await storeFile(png(800, 400), { name: "wide.png", mime: "image/png", boardId: board, userId: ada.id });
  const doc = await storeFile(Buffer.from("hello"), { name: "notes.txt", mime: "text/plain", boardId: board, userId: ada.id });
  const old = { id: uid("pnl"), kind: "panel", panel: "file", sectionId: sec.id, name: "wide.png", x: 3, y: 4, float: false, bornAt: 5, w: 420, h: 340, fileId: pic.id, mime: "image/png", ports: [] } as unknown as PanelDoc;
  const txt = { ...old, id: uid("pnl"), name: "notes.txt", fileId: doc.id, mime: "text/plain" } as PanelDoc;
  editBoard(board, "test", (d) => {
    boardMaps(d).objects.set(old.id, old);
    boardMaps(d).objects.set(txt.id, txt);
    setNoteText(d, "nothing", "");
  });
  const row = (id: string) => one<FileRow>("select * from files where id = ?", id);
  assert.ok(imageFileCardsToMedia(row) >= 1);
  const now = m().objects.get(old.id) as MediaDoc;
  assert.deepEqual([now.kind, now.media, now.src, now.sectionId, now.x, now.y, now.bornAt, now.name], ["media", "image", `/files/${pic.id}`, sec.id, 3, 4, 5, "wide.png"]);
  assert.equal(now.h, Math.round(now.w / 2));
  assert.equal((m().objects.get(txt.id) as PanelDoc).panel, "file");
  assert.equal(imageFileCardsToMedia(row), 0);
});

test("a phone's portrait JPEG is tall: its EXIF orientation turns its size", () => {
  // SOI, APP1 Exif (big-endian TIFF, one IFD entry: orientation 6), SOF0 400 wide × 300 tall
  const exif = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.alloc(2), Buffer.from("Exif\0\0", "latin1"), exif]);
  app1.writeUInt16BE(app1.length - 2, 2);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.alloc(16)]);
  assert.deepEqual(pictureSize(jpeg), { w: 300, h: 400 });
});

// ---------------------------------------------------------------- the real browser

let server: Server;
let site: Server;
let base = "";
let siteUrl = "";
async function listen(s: Server): Promise<number> {
  for (let i = 0; i < 40; i++) {
    const port = 15100 + Math.floor(Math.random() * 20000);
    const ok = await new Promise<boolean>((done) => {
      s.once("error", () => done(false));
      s.listen(port, "127.0.0.1", () => done(true));
    });
    if (ok) return (s.address() as AddressInfo).port;
  }
  throw new Error("no free port");
}
before(async () => {
  const wss = new WebSocketServer({ noServer: true });
  server = createServer((_req, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket, head) => handleUpgrade(wss, req, socket, head));
  base = `ws://127.0.0.1:${await listen(server)}`;
  // a stand-in PartForm: a link to its parts as CSV, and an Export button that makes one in the page (a blob)
  site = createServer((req, res) => {
    if (req.url === "/api/parts.csv") {
      res.writeHead(200, { "content-type": "text/csv" });
      return res.end("Part number,Name,Inventory\n05506-10254,Compressor,50\n05506-10255,Valve,40\n");
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>PartForm</title><h1>PartForm</h1>
      <a href="/api/parts.csv" download="parts.csv">Download CSV</a>
      <button id="export" onclick="var b = new Blob(['SKU;Cost\\n05506-10256;50.87\\n05506-10257;109.12\\n05506-10258;3.10\\n'], { type: 'text/csv' }); var u = window.URL.createObjectURL(b); var a = document.createElement('a'); a.href = u; a.download = 'bom-export.csv'; document.body.appendChild(a); a.click(); window.URL.revokeObjectURL(u);">Export CSV</button>`);
  });
  siteUrl = `http://127.0.0.1:${await listen(site)}`;
});
after(async () => {
  await hb.stopHostBrowser();
  server?.close();
  site?.close();
  stopFlows();
  closeBoards?.();
});

const found = hb.findBrowser();
type FakeReq = Parameters<typeof hb.requestHostBrowser>[0];
const cookieOf = (userId: string) => ({ headers: { cookie: `foundation_session=${auth.createSession(userId)}` }, url: "/api/host-browser", query: new URLSearchParams(), params: {} }) as unknown as FakeReq;

test("the real browser: a page card's linked CSV and the CSV it exports are its outlets, and pull into a wired table", { skip: found ? false : "no Edge, Chrome or Chromium on this computer", timeout: 120_000 }, async () => {
  const page = editBoard(board, "test", (doc) => {
    const p = { id: uid("pnl"), kind: "panel", panel: "app", via: "browser", url: `${siteUrl}/`, sectionId: sec.id, name: "PartForm", x: 0, y: 0, float: false, bornAt: 9, w: 720, h: 520, ports: [] } as unknown as PanelDoc;
    boardMaps(doc).objects.set(p.id, p);
    return p;
  });
  const k = hb.requestHostBrowser(cookieOf(boss.id), hb.cardPageOf({ board, card: page.id, url: `${siteUrl}/` }));
  const ws = await new Promise<WebSocket>((done, no) => {
    const s = new WebSocket(`${base}/host/browser/${k.id}?key=${encodeURIComponent(k.key)}`);
    s.once("open", () => done(s));
    s.once("error", no);
  });
  const got: Array<Record<string, any>> = [];
  ws.on("message", (raw, binary) => !binary && got.push(JSON.parse(String(raw))));
  const until = async (ok: () => boolean, what: string, ms = 30_000) => {
    const t0 = Date.now();
    while (!ok()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  const bossCtx = { boardId: board, actor: "Boss", userId: boss.id, person: true };
  try {
    await until(() => got.some((x) => x.t === "hello"), "hello");
    ws.send(JSON.stringify({ t: "size", w: 800, h: 500, dpr: 1 }));
    const tabs = () => got.filter((x) => x.t === "tabs").at(-1);
    await until(() => tabs()?.tabs.some((t: { title: string; loading: boolean }) => t.title === "PartForm" && !t.loading), "the PartForm page");

    // the CSV it links to, read in the page
    const first = (await runTool(bossCtx, "card_outlets", { card: page.id })) as { outlets: Outlet[]; why?: string };
    const linked = first.outlets.find((o) => o.name === "parts.csv");
    assert.ok(linked, `parts.csv among ${JSON.stringify(first)}`);
    assert.deepEqual([linked.columns, linked.rows], [["Part number", "Name", "Inventory"], 2]);
    assert.match(linked.from, /the CSV “parts.csv” from PartForm/);

    // the person presses Export: not a download, the page's data
    await hb._evaluateForTest(`document.getElementById("export").click()`);
    await until(() => got.some((x) => x.t === "blocked" && x.kept === true && x.name === "bom-export.csv"), "the export kept");
    const after = (await runTool(bossCtx, "card_outlets", { card: page.id })) as { outlets: Outlet[] };
    const exported = after.outlets.find((o) => o.name === "bom-export.csv")!;
    assert.deepEqual([exported.columns, exported.rows], [["SKU", "Cost"], 3]);

    // pulled: a table wired from the page card, its rows the export's
    const pulled = (await runTool(bossCtx, "pull_outlet", { card: page.id, outlet: exported.id })) as { table: string; link: string; port: string };
    assert.deepEqual(rowsOf(pulled.table), [["SKU", "Cost"], ["05506-10256", "50.87"], ["05506-10257", "109.12"], ["05506-10258", "3.10"]]);
    assert.equal(m().links.get(pulled.link)?.from.panel, page.id);

    // an agent without leave still reads nothing (the gate is the page's, CSV or table)
    const lark = (await runTool({ boardId: board, actor: "Boss's agent", userId: boss.id }, "card_outlets", { card: page.id })) as { outlets: Outlet[]; why?: string };
    assert.deepEqual(lark.outlets, []);
    assert.equal(lark.why, hb.NO_LEAVE);
  } finally {
    ws.close();
    const t0 = Date.now();
    while (hb.hostBrowserRunning() && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 50));
  }
});
