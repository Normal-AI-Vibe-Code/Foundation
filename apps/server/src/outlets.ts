/**
 * What a card could give, and pulling one of those lists out into a table (2026-11-30, Josh: "pull out the parts
 * list information into a CSV like data-table"; the shape is packages/protocol/src/outlets.ts).
 *
 *   - A connector card's outlets are the lists its system answers now (BomForm: cert programs, undocumented
 *     critical parts, costs, submissions). The first is what its `out` port already carries.
 *   - A page card shown by the built-in browser (PartForm) has the tables on its live page as outlets. They are
 *     read from the page as the person who has it open sees it, so only for that person (an admin), or for an
 *     agent of the person who let agents use the browser. Nothing here starts the browser, signs in, or presses
 *     anything on the page.
 *   - A CSV the page exported (a press on its Export, kept as data instead of a download: hostbrowser.ts) or links
 *     to is an outlet of that page too, read the same way (2026-12-02).
 *   - A CSV file card (a CSV dropped on a grid, or one in the archive put there) has its rows as an outlet: anyone
 *     who can see the grid can pull it, since its bytes are already the grid's (2026-12-02).
 *   - Pulling an outlet makes a port for it on the card (`Port.outlet`), a table, and the wire between them. From
 *     then on it is an ordinary flow (flows.ts): the table's lens applies, and taking the wire off stops it. A
 *     connector's port is read again every minute while wired; a page's port is read again on Refresh (a press,
 *     or the tool), since a page changes when a person moves in it.
 *
 * A page's rows are a signed-in person's view of another system. Pulling them puts them on the grid, for everyone
 * who can see the grid: so it takes that person's own press (or their agent, with the leave they gave).
 */

import type * as Y from "yjs";
import { appendSection, boardMaps, OUTLET_MAX_ROWS, outletOf, outletWords, pageInBrowser, pageOutletId, recordLists, setTableCells, TABLE_PORT, uid, type FlowRecord, type LinkDoc, type Outlet, type PanelDoc, type Port, type SectionDoc, type TableDoc } from "@foundation/protocol";
import { editBoard, getBoard } from "./boards.ts";
import { feedConnectors, fill, readConnectorForFlows } from "./flows.ts";
import { readCardTables, type PageTable } from "./hostbrowser.ts";
import { isCsvName, parseCsv } from "./csvdata.ts";
import { fileBytesSync, storeFile } from "./files.ts";
import { richRows, sampleOf, type Grabbed } from "./richcells.ts";

/** who is asking: a page is read only for the person who has it open, or their agent */
export interface OutletAsker {
  userId: string;
  person: boolean;
}

interface Read {
  card: PanelDoc;
  kind: "connector" | "page" | "file" | "other";
  /** each outlet with all of its rows */
  lists: Array<{ outlet: Outlet; rows: FlowRecord[] }>;
  /** when there are none: why, and what would change that */
  why?: string;
  /** a page's: its address, and a picture fetched in it as the person sees it (richcells.ts) */
  page?: { url: string; grab: (url: string) => Promise<Grabbed | null> };
}

/** pictures already archived, by the page address they came from (per card), so reading again keeps one copy */
const archived = new Map<string, Map<string, string>>();

/** a pulled list's rows with their pictures archived and their files as files (richcells.ts) */
async function richen(boardId: string, r: Read, rows: FlowRecord[], userId: string): Promise<FlowRecord[]> {
  const known = archived.get(r.card.id) ?? new Map<string, string>();
  archived.set(r.card.id, known);
  const got = await richRows(
    rows,
    r.page?.url ?? "",
    r.page?.grab ?? (async () => null),
    async (g, name) => {
      const ext = g.mime.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") ?? "png";
      const row = await storeFile(g.body, { name: /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name.replace(/[^\w .-]+/g, "_").slice(0, 60) || "picture"}.${ext}`, mime: g.mime, boardId, userId, about: `a picture in ${r.card.name}'s table` });
      return `/files/${row.id}`;
    },
    known,
  );
  return got.rows;
}

/** an outlet's first rows as a sample shows them: a picture by its name, before it's archived */
const sampled = (o: Outlet): Outlet => ({ ...o, sample: o.sample.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "string" ? sampleOf(v) : v]))) });

const isConnector = (p: PanelDoc): p is PanelDoc & { connector: string } => p.panel === "connector" && typeof (p as { connector?: unknown }).connector === "string";

/** a page table's rows as records, its columns made distinct ("Qty", "Qty 2") */
export function pageRecords(t: PageTable): { columns: string[]; rows: FlowRecord[] } {
  const seen = new Map<string, number>();
  const columns = t.columns.map((c, i) => {
    const base = c.trim() || `col${i + 1}`;
    const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), n);
    return n === 1 ? base : `${base} ${n}`;
  });
  return { columns, rows: t.rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""]))) };
}

function cardOf(boardId: string, panelId: string): PanelDoc {
  const o = boardMaps(getBoard(boardId).doc).objects.get(panelId);
  if (!o || o.kind !== "panel") throw new Error(`There's no app or connector card ${panelId} on this grid. read_board lists its cards.`);
  return o as PanelDoc;
}

async function read(boardId: string, panelId: string, who: OutletAsker): Promise<Read> {
  const card = cardOf(boardId, panelId);
  const portFor = (id: string, main: boolean) => (main ? card.ports.find((p) => p.dir === "out" && !p.outlet)?.id : card.ports.find((p) => p.dir === "out" && p.outlet === id)?.id);
  if (isConnector(card)) {
    const state = await readConnectorForFlows(card.connector).catch((e: Error) => ({ ok: false, summary: `offline — ${e.message}`, name: card.name, detail: undefined }));
    if (!state.ok) return { card, kind: "connector", lists: [], why: `${card.name} is ${state.summary}` };
    const lists = recordLists(state.detail).map((l, i) => {
      const port = portFor(l.id, i === 0);
      return { outlet: { ...outletOf(l.id, outletWords(l.id), state.name || card.name, l.rows), ...(port ? { port } : {}) }, rows: l.rows };
    });
    return { card, kind: "connector", lists, ...(lists.length ? {} : { why: `${card.name} answered, with no lists of records.` }) };
  }
  if (pageInBrowser(card)) {
    const page = await readCardTables({ board: boardId, card: card.id }, who);
    if ("why" in page) return { card, kind: "page", lists: [], why: page.why };
    const used = new Set<string>();
    const lists = page.tables.flatMap((t, i) => {
      const { columns, rows } = pageRecords(t);
      let id = pageOutletId(columns);
      if (used.has(id)) id = `${id}~${i + 1}`;
      used.add(id);
      const port = portFor(id, false);
      const name = t.title || `Table ${i + 1}`;
      const from = t.csv
        ? `the CSV “${name}” from ${card.name}${t.total && t.total > rows.length ? ` (the first ${rows.length} of ${t.total} rows)` : ""}`
        : `${card.name}'s page${page.title ? ` “${page.title.slice(0, 80)}”` : ""}${t.total && t.total > rows.length ? ` (it shows ${rows.length} of ${t.total} rows)` : ""}`;
      return [{ outlet: sampled({ ...outletOf(id, name, from, rows), columns, ...(port ? { port } : {}) }), rows }];
    });
    return { card, kind: "page", lists, page: { url: page.url, grab: page.grab }, ...(lists.length ? {} : { why: `No table on the page ${card.name} is showing now, and it hasn't exported a CSV. Open the page in it that lists what you want (a table with a header row), or press its Export CSV, then look again.` }) };
  }
  if (card.panel === "file" && card.fileId && isCsvName(card.name, card.mime)) {
    const got = fileBytesSync(card.fileId);
    if (!got) return { card, kind: "file", lists: [], why: `${card.name}'s file couldn't be read from the archive.` };
    const t = parseCsv(got.body.toString("utf8"), { name: card.name, maxRows: OUTLET_MAX_ROWS });
    const { columns, rows } = pageRecords({ title: card.name, columns: t.columns, rows: t.rows });
    if (!rows.length) return { card, kind: "file", lists: [], why: `${card.name} has a header and no rows.` };
    const id = `csv:${pageOutletId(columns).slice(5)}`;
    const port = portFor(id, false);
    return { card, kind: "file", lists: [{ outlet: { ...outletOf(id, card.name.replace(/\.(csv|tsv)$/i, ""), `the CSV file ${card.name}${t.cut ? ` (the first ${rows.length} rows)` : ""}`, rows), columns, ...(port ? { port } : {}) }, rows }] };
  }
  return {
    card,
    kind: "other",
    lists: [],
    why: card.mcp ? `${card.name} answers through its own tools (app_tools lists them).` : `${card.name} has no lists to pull: a connector gives its system's lists, a page shown by the built-in browser gives the tables and CSVs on it, and a CSV file card gives its rows.`,
  };
}

/** what a card could give now (`card_outlets`) */
export async function cardOutlets(boardId: string, panelId: string, who: OutletAsker, outletId?: string): Promise<{ card: { id: string; name: string; kind: Read["kind"] }; outlets: Outlet[]; rows?: FlowRecord[]; why?: string }> {
  const r = await read(boardId, panelId, who);
  const base = { card: { id: r.card.id, name: r.card.name, kind: r.kind }, outlets: r.lists.map((l) => l.outlet) };
  if (r.why) return { ...base, why: r.why };
  if (outletId === undefined) return base;
  // one list in full (for CSV): at most OUTLET_MAX_ROWS
  const one = r.lists.find((l) => l.outlet.id === outletId);
  if (!one) return { ...base, why: `${r.card.name} has no list “${outletId}” now.` };
  return { ...base, rows: one.rows.slice(0, OUTLET_MAX_ROWS) };
}

/** the value a pulled page list puts on its port: the same shape a connector's port carries */
const pageValue = (card: PanelDoc, outlet: Outlet, rows: FlowRecord[]) => ({ from: card.name, summary: `${outlet.name} · ${rows.length} row${rows.length === 1 ? "" : "s"}`, at: Date.now(), rows });

export interface Pulled {
  table: string;
  link: string;
  port: string;
  section: string;
  /** how many rows the list has */
  rows: number;
  /** it was already pulled: this is the table it feeds */
  already?: boolean;
}

/**
 * Pull one of a card's lists out into a table beside it (`pull_outlet`): the port, the table and the wire in one
 * change, then the rows through the flow. `pick` chooses the section when the caller names one; otherwise the
 * card's own section, or, for an app that fills its section, a section of its own beside it.
 */
export async function pullOutlet(boardId: string, panelId: string, outletId: string, who: OutletAsker, by: { origin: string; createdBy?: string }, pick?: (doc: Y.Doc) => SectionDoc): Promise<Pulled> {
  const r = await read(boardId, panelId, who);
  const found = r.lists.find((l) => l.outlet.id === outletId);
  if (!found) throw new Error(r.why ?? `${r.card.name} has no list “${outletId}” now. It has: ${r.lists.map((l) => l.outlet.id).join(", ")}.`);
  const { outlet } = found;
  // its pictures archived, its files as files: in the table they're drawn, not their addresses
  const rows = r.kind === "connector" ? found.rows : await richen(boardId, r, found.rows, who.userId);
  const made = editBoard(boardId, by.origin, (doc): Pulled => {
    const m = boardMaps(doc);
    const card = m.objects.get(panelId) as PanelDoc | undefined;
    if (!card || card.kind !== "panel") throw new Error("The card was removed meanwhile.");
    const main = r.kind === "connector" && r.lists[0]?.outlet.id === outletId;
    let port: Port | undefined = main ? card.ports.find((p) => p.dir === "out" && !p.outlet) : card.ports.find((p) => p.dir === "out" && p.outlet === outletId);
    // pulled before, and still wired: that table is the answer
    if (port) {
      const was = [...m.links.values()].find((l) => l.from.panel === card.id && l.from.port === port!.id && l.to.port === TABLE_PORT && m.objects.get(l.to.panel)?.kind === "table");
      if (was) return { table: was.to.panel, link: was.id, port: port.id, section: m.objects.get(was.to.panel)!.sectionId, rows: rows.length, already: true };
    }
    let next = card;
    if (!port) {
      port = main ? { id: uid("port"), name: "out", dir: "out", type: "json" } : { id: uid("port"), name: outlet.name.slice(0, 60), dir: "out", type: "data", outlet: outletId };
      next = { ...next, ports: [...next.ports, port] };
    }
    // a page's rows go on its port now (nothing else reads a page); a connector's are read by the flow
    if (r.kind === "page" || r.kind === "file") next = { ...next, outputs: { ...(next.outputs ?? {}), [port.id]: pageValue(card, outlet, rows) } };
    if (next !== card) m.objects.set(card.id, next);

    const own = m.sections.get(card.sectionId);
    const name = `${card.name} · data`;
    const sec = pick ? pick(doc) : own && own.host !== card.id ? own : ([...m.sections.values()].find((s) => s.name === name && !s.host) ?? appendSection(doc, name));
    const t: TableDoc = {
      id: uid("tbl"),
      kind: "table",
      sectionId: sec.id,
      name: `${outlet.name} · from ${card.name}`.slice(0, 120),
      x: 0,
      y: 0,
      float: false,
      bornAt: Date.now(),
      cols: Math.max(4, Math.min(26, outlet.columns.length)),
      rows: Math.max(8, Math.min(500, rows.length) + 1),
      feed: { limit: 500 },
      ...(by.createdBy ? { createdBy: by.createdBy } : {}),
    };
    m.objects.set(t.id, t);
    setTableCells(doc, t.id, {}); // its cell map is made with the table, in the same change (schema 5)
    const l: LinkDoc = { id: uid("lnk"), from: { panel: card.id, port: port.id }, to: { panel: t.id, port: TABLE_PORT }, label: outlet.name.slice(0, 80), ...(by.createdBy ? { createdBy: by.createdBy } : {}) };
    m.links.set(l.id, l);
    return { table: t.id, link: l.id, port: port.id, section: sec.id, rows: rows.length };
  });
  if (!made.already) {
    if (r.kind === "connector") await feedConnectors(boardId);
    else fill(boardId);
  }
  return made;
}

/**
 * Read a card's pulled lists again (`refresh_outlets`): a page's tables as the page shows them now, onto the
 * ports made for them; a connector past its cache. A list the page no longer shows keeps its last rows and is
 * named in `missing`.
 */
export async function refreshOutlets(boardId: string, panelId: string, who: OutletAsker): Promise<{ refreshed: Array<{ outlet: string; rows: number }>; missing: string[]; why?: string }> {
  const card = cardOf(boardId, panelId);
  if (isConnector(card)) {
    await feedConnectors(boardId, true);
    const now = cardOf(boardId, panelId);
    return { refreshed: now.ports.filter((p) => p.dir === "out" && now.outputs?.[p.id] !== undefined).map((p) => ({ outlet: p.outlet ?? "out", rows: ((now.outputs?.[p.id] as { rows?: unknown[] } | undefined)?.rows ?? []).length })), missing: [] };
  }
  const ports = card.ports.filter((p) => p.dir === "out" && p.outlet);
  if (!ports.length) return { refreshed: [], missing: [], why: `Nothing has been pulled out of ${card.name} yet.` };
  const r = await read(boardId, panelId, who);
  if (!r.lists.length) return { refreshed: [], missing: ports.map((p) => p.name), why: r.why };
  const refreshed: Array<{ outlet: string; rows: number }> = [];
  const missing: string[] = [];
  const rich = new Map<string, FlowRecord[]>();
  for (const p of ports) {
    const l = r.lists.find((x) => x.outlet.id === p.outlet);
    if (l) rich.set(l.outlet.id, await richen(boardId, r, l.rows, who.userId));
  }
  editBoard(boardId, "flows", (doc) => {
    const m = boardMaps(doc);
    const c = m.objects.get(panelId) as PanelDoc | undefined;
    if (!c) return;
    const outputs = { ...(c.outputs ?? {}) };
    for (const p of ports) {
      const l = r.lists.find((x) => x.outlet.id === p.outlet);
      if (!l) {
        missing.push(p.name);
        continue;
      }
      outputs[p.id] = pageValue(c, l.outlet, rich.get(l.outlet.id) ?? l.rows);
      refreshed.push({ outlet: p.name, rows: l.rows.length });
    }
    if (refreshed.length) m.objects.set(c.id, { ...c, outputs });
  });
  fill(boardId);
  return { refreshed, missing };
}
