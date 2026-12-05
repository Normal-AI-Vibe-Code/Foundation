/**
 * A table, full size: the spreadsheet (2026-12-03, Josh: "a table view of the spreadsheets that are in a grid
 * and a section as well, like the notes feature that we have now, and build out a fully fleshed out
 * spreadsheet app, that has formulas and references that are identified to the table but also can reference
 * other tables and objects within the Foundation Grid").
 *
 * The same table as its card, over its grid (as a grid's note opens full size, notes/NotePage.tsx): the same
 * cells in the same workbook, so an edit here is an edit there and for everyone on the grid. What the card has
 * no room for is here:
 *
 *   - a formula bar with the cell's name, the functions that begin with what's typed and how the one being
 *     filled in is called; a press on a cell (or a drag over several) while a formula wants a reference writes it
 *   - a selection of many cells: drag, ⇧ arrows, a column's or a row's head; copy, cut and paste as the text
 *     every spreadsheet reads (formulas move by the distance); ⌘D and ⌘R fill; its count, sum and average below
 *   - what the cell reads, outlined in the sheet and named beside it; what the table reads and feeds across the
 *     grid (the same channels its wires draw); and the names a formula can use: this table's columns by their
 *     headers, the grid's other tables, its notes, its cards' ports, its sections
 *   - the grid's other tables as tabs along the foot, section by section
 *
 * Rows are drawn only where they are looked at, so a pulled list of two thousand rows scrolls as a short one.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toCsv } from "@foundation/protocol";
import { workbook, parseFileRaw, parseImageRaw, isLinkRaw, type Precedent } from "../engine/workbook";
import { colToName, FUNCTIONS } from "../engine/formula";
import { formatValue } from "../lib/cellText";
import { openExternal, linkLabel } from "../utils/media";
import { serverUrl } from "../lib/api";
import { deleteTableCols, deleteTableRows, insertTableCols, insertTableRows, renameTable, requestSnap, resizeTable, useAppState, type AppState, type TableMeta } from "../state/store";
import { floorInsets, getUi, setUi, toast, useUi } from "../state/ui";
import { openContextMenu } from "../components/ContextMenu";
import { channelsOf } from "../components/ChannelNubs";
import { TableFeed } from "../components/TableFeed";
import { CellPicture } from "../components/TableView";
import { a1, bracketName, ERROR_WORDS, fillCells, fromTsv, inRange, isOne, pasteCells, quoteName, rangeA1, rangeOf, statsOf, toTsv, typingAt, type Pos, type Range } from "./sheetOps";
import "../notes/notepage.css";
import "./sheet.css";

const CW = 136;
const RH = 30;
const HEAD = 28;
const NUMW = 52;

const MOD = (e: { metaKey: boolean; ctrlKey: boolean }) => e.metaKey || e.ctrlKey;

export function SheetPage({ board, tableId, gridName }: { board: string; tableId: string; gridName: string }) {
  const ui = useUi();
  const st = useAppState();
  const insets = floorInsets(ui);
  const table = st.tables[tableId];
  const close = () => setUi({ tableOpen: null });
  const section = table ? st.sections[table.sectionId] : undefined;
  const path: { id: string; name: string }[] = [];
  for (let s = section, n = 0; s && n < 16; s = s.parent ? st.sections[s.parent] : undefined, n++) path.unshift({ id: s.id, name: s.name });
  return (
    <div className="sheet-page" style={{ left: insets.left, right: insets.right, top: insets.top, bottom: insets.bottom }} data-sheet={tableId}>
      <header className="note-page-head sheet-head">
        <nav className="note-page-path" aria-label="Where it is">
          <button type="button" className="note-page-crumb is-grid" onClick={close} data-tip="Back to the grid">
            {gridName}
          </button>
          {path.map((s) => (
            <button key={s.id} type="button" className="note-page-crumb" onClick={() => (close(), requestSnap({ kind: "section", id: s.id }))}>
              {s.name}
            </button>
          ))}
        </nav>
        <div className="note-page-acts">
          {table && (
            <button type="button" className="f-pill" onClick={() => (close(), requestSnap({ kind: "object", id: tableId }))} data-sheet-show>
              Show it on the grid
            </button>
          )}
          <button type="button" className="f-pill is-quiet" onClick={close} aria-label="Close">
            Close
          </button>
        </div>
      </header>
      {table ? <Sheet key={tableId} board={board} table={table} st={st} close={close} /> : <div className="note-page-wait sheet-wait">{Object.keys(st.sections).length ? "This table isn't on the grid any more." : "Opening the table…"}</div>}
      <SheetTabs board={board} st={st} current={tableId} />
    </div>
  );
}

/** the grid's tables along the foot, section by section: the one open is marked */
function SheetTabs({ board, st, current }: { board: string; st: AppState; current: string }) {
  const groups = useMemo(() => {
    const by = new Map<string, TableMeta[]>();
    for (const t of Object.values(st.tables).sort((a, b) => a.bornAt - b.bornAt)) {
      if (!st.sections[t.sectionId]) continue;
      if (!by.has(t.sectionId)) by.set(t.sectionId, []);
      by.get(t.sectionId)!.push(t);
    }
    return [...by.entries()].sort((a, b) => (st.sections[a[0]]?.name ?? "").localeCompare(st.sections[b[0]]?.name ?? ""));
  }, [st.tables, st.sections]);
  if (!groups.length) return null;
  return (
    <nav className="sheet-tabs" aria-label="This grid's tables">
      {groups.map(([sec, tables]) => (
        <div key={sec} className="sheet-tab-group" role="group" aria-label={st.sections[sec]?.name}>
          <span className="sheet-tab-section">{st.sections[sec]?.name}</span>
          {tables.map((t) => (
            <button key={t.id} type="button" className={`sheet-tab${t.id === current ? " is-on" : ""}`} aria-current={t.id === current ? "page" : undefined} onClick={() => setUi({ tableOpen: { board, table: t.id } })} data-sheet-tab={t.id}>
              {t.name}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

const nameOfAny = (st: AppState, id: string) => (st.tables[id] ?? st.maps[id] ?? st.notes[id] ?? st.panels[id] ?? st.media[id] ?? st.sections[id])?.name ?? "something that's gone";

function Sheet({ board, table, st, close }: { board: string; table: TableMeta; st: AppState; close(): void }) {
  const id = table.id;
  const canWrite = getUi().role !== "viewer";
  const [, force] = useState(0);
  /** the active cell (where typing goes) and the selection's far corner */
  const [anchor, setAnchor] = useState<Pos>({ c: 0, r: 0 });
  const [far, setFar] = useState<Pos>({ c: 0, r: 0 });
  const [editing, setEditing] = useState<{ c: number; r: number; from: "cell" | "bar" } | null>(null);
  const [text, setText] = useState("");
  const [view, setView] = useState({ top: 0, height: 800 });
  const [find, setFind] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const cellInput = useRef<HTMLInputElement>(null);
  const barInput = useRef<HTMLInputElement>(null);
  /** what was last copied from this sheet, so a paste of the same text moves its formulas */
  const copied = useRef<{ text: string; from: Pos } | null>(null);
  /** a reference being written by pointing: where it starts in the text, and the cell the press began on */
  const pointing = useRef<{ at: number; from: Pos } | null>(null);
  const dragging = useRef(false);
  /** the editor is being left on purpose (Enter, Esc): its blur, as focus goes back to the sheet, writes nothing */
  const leaving = useRef(false);
  const backToSheet = () => {
    leaving.current = true;
    scroller.current?.focus();
    leaving.current = false;
  };

  const sel = rangeOf(anchor, far);
  const clamp = useCallback((p: Pos): Pos => ({ c: Math.max(0, Math.min(table.cols - 1, p.c)), r: Math.max(0, Math.min(table.rows - 1, p.r)) }), [table.cols, table.rows]);

  useEffect(() => workbook.subscribe(id, () => force((n) => n + 1)), [id]);

  // only the rows in view are drawn
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const read = () => setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, []);

  const reveal = useCallback((p: Pos) => {
    const el = scroller.current;
    if (!el) return;
    const x = NUMW + p.c * CW;
    const y = HEAD + p.r * RH;
    if (x - NUMW < el.scrollLeft) el.scrollLeft = x - NUMW;
    else if (x + CW > el.scrollLeft + el.clientWidth) el.scrollLeft = x + CW - el.clientWidth;
    if (y - HEAD < el.scrollTop) el.scrollTop = y - HEAD;
    else if (y + RH > el.scrollTop + el.clientHeight) el.scrollTop = y + RH - el.clientHeight;
  }, []);

  const select = useCallback(
    (p: Pos, extend = false) => {
      const q = clamp(p);
      if (!extend) setAnchor(q);
      setFar(q);
      reveal(q);
    },
    [clamp, reveal],
  );

  const rawAt = useCallback((c: number, r: number) => workbook.getCell(id, c, r)?.raw ?? "", [id]);
  const write = useCallback(
    (cells: Array<{ c: number; r: number; raw: string }>) => {
      if (!canWrite) return;
      for (const x of cells) if (rawAt(x.c, x.r) !== x.raw) workbook.setCell(id, x.c, x.r, x.raw);
    },
    [canWrite, id, rawAt],
  );

  // ----- editing -----
  const begin = useCallback(
    (p: Pos, seed?: string, from: "cell" | "bar" = "cell") => {
      if (!canWrite) return;
      setAnchor(p);
      setFar(p);
      setEditing({ ...p, from });
      setText(seed ?? rawAt(p.c, p.r));
      pointing.current = null;
    },
    [canWrite, rawAt],
  );
  const commit = useCallback(
    (move: "down" | "right" | "left" | "up" | "stay") => {
      if (!editing) return;
      const p = { c: editing.c, r: editing.r };
      write([{ ...p, raw: text }]);
      setEditing(null);
      pointing.current = null;
      // Enter on the last row makes the next one: a list grows as it is typed
      if (move === "down" && p.r === table.rows - 1 && canWrite) resizeTable(id, table.cols, table.rows + 1);
      const next = move === "down" ? { c: p.c, r: p.r + 1 } : move === "up" ? { c: p.c, r: p.r - 1 } : move === "right" ? { c: p.c + 1, r: p.r } : move === "left" ? { c: p.c - 1, r: p.r } : p;
      const q = move === "down" ? { c: next.c, r: Math.max(0, next.r) } : clamp(next);
      setAnchor(q);
      setFar(q);
      reveal(q);
      backToSheet();
    },
    [editing, text, write, table.rows, table.cols, canWrite, id, clamp, reveal],
  );
  const cancel = useCallback(() => {
    setEditing(null);
    pointing.current = null;
    backToSheet();
  }, []);

  useLayoutEffect(() => {
    if (!editing) return;
    const input = editing.from === "bar" ? barInput.current : cellInput.current;
    if (input && document.activeElement !== input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [editing]);

  const typing = useMemo(() => (editing ? typingAt(text) : null), [editing, text]);
  const accept = (name: string) => {
    if (!typing) return;
    setText(text.slice(0, text.length - typing.partial.length) + name + "(");
  };
  /** write a name or a reference into the formula, starting one if nothing is being typed */
  const insert = (ref: string) => {
    if (!canWrite) return;
    if (editing) setText((t) => (t === "" ? "=" : t) + ref);
    else {
      const was = rawAt(anchor.c, anchor.r);
      begin(anchor, (was.startsWith("=") ? was : "=") + ref, "bar");
    }
    requestAnimationFrame(() => {
      const input = barInput.current;
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  };

  const editorKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commit(e.shiftKey ? "up" : "down");
    } else if (e.key === "Tab") {
      e.preventDefault();
      if (typing?.suggest.length && !e.shiftKey) accept(typing.suggest[0]);
      else commit(e.shiftKey ? "left" : "right");
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  };

  // ----- the pointer -----
  const cellAt = (e: { clientX: number; clientY: number }): Pos | null => {
    const el = scroller.current;
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const x = e.clientX - box.left + el.scrollLeft;
    const y = e.clientY - box.top + el.scrollTop;
    if (x < NUMW || y < HEAD) return null;
    const p = { c: Math.floor((x - NUMW) / CW), r: Math.floor((y - HEAD) / RH) };
    return p.c < table.cols && p.r < table.rows ? p : null;
  };
  const onDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("input, button, a")) return;
    const p = cellAt(e);
    if (!p) return;
    // a formula that wants a reference takes the cell pressed (and the cells dragged over)
    if (editing && !(editing.c === p.c && editing.r === p.r) && (typing?.wantsRef || pointing.current)) {
      e.preventDefault();
      const at = pointing.current?.at ?? text.length;
      pointing.current = { at, from: p };
      setText(text.slice(0, at) + a1(p.c, p.r));
      dragging.current = true;
      return;
    }
    if (editing) commit("stay");
    e.preventDefault();
    if (e.shiftKey) setFar(p);
    else {
      setAnchor(p);
      setFar(p);
    }
    dragging.current = true;
    scroller.current?.focus();
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!dragging.current) return;
      const p = cellAt(e);
      if (!p) return;
      const pt = pointing.current;
      if (pt) setText((t) => t.slice(0, pt.at) + rangeA1(rangeOf(pt.from, p)));
      else setFar((was) => (was.c === p.c && was.r === p.r ? was : p));
    };
    const up = () => {
      if (dragging.current && pointing.current) {
        const input = editing?.from === "bar" ? barInput.current : cellInput.current;
        requestAnimationFrame(() => {
          input?.focus();
          input?.setSelectionRange(input.value.length, input.value.length);
        });
        // the next press starts another reference, not a change of this one
        pointing.current = null;
      }
      dragging.current = false;
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, table.cols, table.rows]);

  const onMenu = (e: React.MouseEvent) => {
    const p = cellAt(e);
    if (!p) return;
    e.preventDefault();
    if (!inRange(sel, p.c, p.r)) select(p);
    if (!canWrite) return;
    const g = inRange(sel, p.c, p.r) ? sel : rangeOf(p, p);
    const rows = g.r1 - g.r0 + 1;
    const cols = g.c1 - g.c0 + 1;
    const n = (k: number, one: string) => (k === 1 ? one : `${k} ${one}s`);
    openContextMenu(e.clientX, e.clientY, [
      { icon: "↑", label: `Insert ${n(rows, "row")} above`, action: () => insertTableRows(id, g.r0, rows) },
      { icon: "↓", label: `Insert ${n(rows, "row")} below`, action: () => insertTableRows(id, g.r1 + 1, rows) },
      { icon: "←", label: `Insert ${n(cols, "column")} left`, action: () => insertTableCols(id, g.c0, cols) },
      { icon: "→", label: `Insert ${n(cols, "column")} right`, action: () => insertTableCols(id, g.c1 + 1, cols) },
      { divider: true },
      { icon: "✕", label: rows === 1 ? `Delete row ${g.r0 + 1}` : `Delete rows ${g.r0 + 1} to ${g.r1 + 1}`, disabled: table.rows - rows < 1, action: () => deleteTableRows(id, g.r0, rows) },
      { icon: "✕", label: cols === 1 ? `Delete column ${colToName(g.c0)}` : `Delete columns ${colToName(g.c0)} to ${colToName(g.c1)}`, disabled: table.cols - cols < 1, action: () => deleteTableCols(id, g.c0, cols) },
      { divider: true },
      { icon: "⌫", label: isOne(g) ? "Clear cell" : "Clear cells", action: () => clear(g) },
    ]);
  };

  // ----- the keyboard, the clipboard -----
  const clear = (g: Range) => {
    const cells = [];
    for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) if (rawAt(c, r)) cells.push({ c, r, raw: "" });
    write(cells);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    const step = (dc: number, dr: number) => {
      e.preventDefault();
      if (e.shiftKey) {
        const q = clamp({ c: far.c + dc, r: far.r + dr });
        setFar(q);
        reveal(q);
      } else select({ c: anchor.c + dc, r: anchor.r + dr });
    };
    if (MOD(e)) {
      const k = e.key.toLowerCase();
      if (k === "a") {
        e.preventDefault();
        setAnchor({ c: 0, r: 0 });
        setFar({ c: table.cols - 1, r: table.rows - 1 });
      } else if (k === "d" || k === "r") {
        e.preventDefault();
        write(fillCells(sel, k === "d" ? "down" : "right", rawAt));
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        select({ c: anchor.c, r: e.key === "ArrowDown" ? table.rows - 1 : 0 }, e.shiftKey);
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        select({ c: e.key === "ArrowRight" ? table.cols - 1 : 0, r: anchor.r }, e.shiftKey);
      }
      return; // ⌘C, ⌘X, ⌘V arrive as clipboard events; ⌘Z is the grid's
    }
    switch (e.key) {
      case "ArrowUp":
        return step(0, -1);
      case "ArrowDown":
        return step(0, 1);
      case "ArrowLeft":
        return step(-1, 0);
      case "ArrowRight":
        return step(1, 0);
      case "Tab":
        e.preventDefault();
        return select({ c: anchor.c + (e.shiftKey ? -1 : 1), r: anchor.r });
      case "Enter":
      case "F2":
        e.preventDefault();
        return begin(anchor);
      case "Delete":
      case "Backspace":
        e.preventDefault();
        return clear(sel);
      case "Escape":
        e.preventDefault();
        if (!isOne(sel)) return setFar(anchor);
        return close();
      default:
        if (e.key.length === 1 && !e.altKey) {
          e.preventDefault();
          begin(anchor, e.key);
        }
    }
  };
  const copy = (e: React.ClipboardEvent, cut: boolean) => {
    if (editing) return;
    e.preventDefault();
    const rows: string[][] = [];
    for (let r = sel.r0; r <= sel.r1; r++) {
      const row: string[] = [];
      for (let c = sel.c0; c <= sel.c1; c++) row.push(rawAt(c, r));
      rows.push(row);
    }
    const tsv = toTsv(rows);
    e.clipboardData.setData("text/plain", tsv);
    copied.current = { text: tsv, from: { c: sel.c0, r: sel.r0 } };
    if (cut) clear(sel);
  };
  const paste = (e: React.ClipboardEvent) => {
    if (editing || !canWrite) return;
    const tsv = e.clipboardData.getData("text/plain");
    if (!tsv) return;
    e.preventDefault();
    const rows = fromTsv(tsv);
    const from = copied.current?.text === tsv ? copied.current.from : null;
    // a block larger than the table makes room for itself
    const needRows = sel.r0 + rows.length;
    const needCols = sel.c0 + Math.max(0, ...rows.map((r) => r.length));
    const grow = isOne(sel) || rows.length > 1 || (rows[0]?.length ?? 0) > 1;
    const limit = { cols: grow ? Math.max(table.cols, Math.min(needCols, 200)) : table.cols, rows: grow ? Math.max(table.rows, Math.min(needRows, 5000)) : table.rows };
    if (limit.cols !== table.cols || limit.rows !== table.rows) resizeTable(id, limit.cols, limit.rows);
    const cells = pasteCells(rows, sel, from, limit);
    write(cells);
    if (cells.length) {
      setFar({ c: Math.max(...cells.map((x) => x.c)), r: Math.max(...cells.map((x) => x.r)) });
      setAnchor({ c: sel.c0, r: sel.r0 });
    }
  };

  // ----- what the active cell is, reads, and says -----
  const active = workbook.getCell(id, anchor.c, anchor.r);
  const precedents: Precedent[] = workbook.precedents(id, anchor.c, anchor.r);
  const here = precedents.filter((p): p is Extract<Precedent, { kind: "cells" }> => p.kind === "cells" && p.tableId === id);
  const elsewhere = precedents.filter((p) => !(p.kind === "cells" && p.tableId === id));
  const go = (p: Precedent) => {
    if (p.kind === "cells") {
      if (p.tableId === id) {
        setAnchor({ c: p.c0, r: p.r0 });
        setFar({ c: p.c1, r: p.r1 });
        reveal({ c: p.c0, r: p.r0 });
      } else setUi({ tableOpen: { board, table: p.tableId } });
      return;
    }
    close();
    requestSnap(st.sections[p.id] ? { kind: "section", id: p.id } : { kind: "object", id: p.id });
  };
  const sayPrecedent = (p: Precedent) => (p.kind === "cells" ? `${nameOfAny(st, p.tableId)}!${rangeA1(p)}` : `${nameOfAny(st, p.id)} · ${p.path.join(".")}`);

  const channels = channelsOf(id);
  const stats = useMemo(() => {
    if (isOne(sel)) return null;
    const vals = [];
    for (let r = sel.r0; r <= sel.r1; r++) for (let c = sel.c0; c <= sel.c1; c++) vals.push(workbook.getCell(id, c, r)?.value ?? null);
    return statsOf(vals);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel.c0, sel.r0, sel.c1, sel.r1, id, active?.value, view]);

  /** the names a formula here can use, by kind; filtered by what's typed in the find box */
  const names = useMemo(() => {
    const want = find.trim().toLowerCase();
    const keep = (label: string) => !want || label.toLowerCase().includes(want);
    const cols: Array<{ label: string; ref: string }> = [];
    for (let c = 0; c < table.cols; c++) {
      const h = workbook.getCell(id, c, 0);
      if (h && typeof h.value === "string" && h.value.trim() && !h.raw.startsWith("=")) cols.push({ label: h.value, ref: `[${h.value.replace(/[[\]]/g, "")}]` });
    }
    const tables: Array<{ label: string; ref: string }> = [];
    for (const t of Object.values(st.tables)) {
      if (t.id === id) continue;
      const heads: string[] = [];
      for (let c = 0; c < t.cols && heads.length < 8; c++) {
        const h = workbook.getCell(t.id, c, 0);
        if (h && typeof h.value === "string" && h.value.trim()) heads.push(h.value);
      }
      if (!heads.length) tables.push({ label: t.name, ref: `${quoteName(t.name)}!A1` });
      for (const h of heads) tables.push({ label: `${t.name} · ${h}`, ref: `${quoteName(t.name)}!${bracketName(h)}` });
    }
    const cards: Array<{ label: string; ref: string }> = [];
    for (const n of Object.values(st.notes)) if (n.name) cards.push({ label: `${n.name} · text`, ref: `${quoteName(n.name)}!text` });
    for (const p of Object.values(st.panels)) for (const port of p.ports) cards.push({ label: `${p.name} · ${port.name}`, ref: `${quoteName(p.name)}!${bracketName(port.name)}` });
    const sections = Object.values(st.sections).map((s) => ({ label: `${s.name} · cards`, ref: `${quoteName(s.name)}!cards` }));
    const cut = (list: Array<{ label: string; ref: string }>) => list.filter((x) => keep(x.label)).slice(0, 40);
    return { cols: cut(cols), tables: cut(tables), cards: cut(cards), sections: cut(sections) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find, id, table.cols, st.tables, st.notes, st.panels, st.sections, active?.raw]);

  // ----- draw -----
  const first = Math.max(0, Math.floor((view.top - HEAD) / RH) - 6);
  const last = Math.min(table.rows - 1, Math.ceil((view.top + view.height) / RH) + 6);
  const rows = [];
  for (let r = first; r <= last; r++) {
    const cells = [];
    for (let c = 0; c < table.cols; c++) {
      const cell = workbook.getCell(id, c, r);
      const isEdit = editing?.c === c && editing.r === r;
      let content: React.ReactNode = null;
      if (isEdit) content = editing.from === "bar" ? <span className="sheet-text">{text}</span> : null;
      else if (cell) {
        const image = parseImageRaw(cell.raw);
        const file = image ? null : parseFileRaw(cell.raw);
        if (image) content = <CellPicture src={image.src} name={image.name} />;
        else if (file)
          content = (
            <button type="button" className="link-chip file-chip" title={`${file.name} — ${file.src}`} onClick={() => void openExternal(file.src.startsWith("/files/") ? serverUrl(file.src) : file.src)}>
              <span className="file-chip-ext">{file.ext}</span>
              <span className="link-label">{file.name}</span>
            </button>
          );
        else if (isLinkRaw(cell.raw))
          content = (
            <button type="button" className="link-chip" title={cell.raw} onClick={() => void openExternal(cell.raw)}>
              <span className="link-label">{linkLabel(cell.raw).label}</span>
            </button>
          );
        else content = <span className="sheet-text">{cell.error ?? formatValue(cell.value)}</span>;
      }
      cells.push(
        <div
          key={c}
          role="gridcell"
          aria-selected={inRange(sel, c, r)}
          className={`sheet-cell${r === 0 ? " is-header" : ""}${cell?.error ? " is-err" : ""}${cell && typeof cell.value === "number" && !cell.error ? " is-num" : ""}${cell?.raw.startsWith("=") ? " is-formula" : ""}`}
          data-cell={a1(c, r)}
          title={cell?.error ? ERROR_WORDS[cell.error] : undefined}
        >
          {content}
        </div>,
      );
    }
    rows.push(
      <div key={r} className="sheet-row" role="row" style={{ top: HEAD + r * RH, height: RH }}>
        <button type="button" className={`sheet-num${r >= sel.r0 && r <= sel.r1 ? " is-on" : ""}`} style={{ width: NUMW }} tabIndex={-1} aria-label={`Row ${r + 1}`} onMouseDown={(e) => (e.preventDefault(), setAnchor({ c: 0, r }), setFar({ c: table.cols - 1, r }), scroller.current?.focus())}>
          {r + 1}
        </button>
        {cells}
      </div>,
    );
  }
  const box = (g: Range) => ({ left: NUMW + g.c0 * CW, top: HEAD + g.r0 * RH, width: (g.c1 - g.c0 + 1) * CW, height: (g.r1 - g.r0 + 1) * RH });
  const width = NUMW + table.cols * CW;
  const height = HEAD + table.rows * RH;

  const copyCsv = () => {
    const heads: string[] = [];
    for (let c = 0; c < table.cols; c++) {
      const h = formatValue(workbook.getCell(id, c, 0)?.value ?? null).trim();
      heads.push(h && !heads.includes(h) ? h : colToName(c));
    }
    const recs = [];
    for (let r = 1; r < table.rows; r++) {
      const rec: Record<string, unknown> = {};
      let any = false;
      for (let c = 0; c < table.cols; c++) {
        const v = workbook.getCell(id, c, r)?.value ?? null;
        if (v !== null && v !== "") any = true;
        rec[heads[c]] = v;
      }
      if (any) recs.push(rec);
    }
    void navigator.clipboard.writeText(toCsv(recs, heads)).then(
      () => toast(`${table.name} copied as CSV: ${recs.length} ${recs.length === 1 ? "row" : "rows"}`),
      () => toast("The clipboard isn't available here", "bad"),
    );
  };

  const bar = editing ? text : (active?.raw ?? "");
  return (
    <div className="sheet-body">
      <div className="sheet-main">
        <div className="sheet-title-row">
          <input
            className="note-page-title sheet-title"
            defaultValue={table.name}
            key={table.name}
            readOnly={!canWrite}
            spellCheck={false}
            aria-label="The table's name"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") ((e.target as HTMLInputElement).value = table.name), (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => {
              const next = e.target.value.trim();
              if (!next || next === table.name) return void (e.target.value = table.name);
              if (!renameTable(id, next)) {
                toast(`Another table is already called ${next}: formulas find a table by its name`, "bad");
                e.target.value = table.name;
              }
            }}
          />
          <span className="sheet-size">
            {table.cols} × {table.rows}
          </span>
          {canWrite && (
            <>
              <button type="button" className="f-pill" onClick={() => resizeTable(id, table.cols, table.rows + 1)} data-sheet-add="row">
                Add a row
              </button>
              <button type="button" className="f-pill" onClick={() => resizeTable(id, table.cols + 1, table.rows)} data-sheet-add="col">
                Add a column
              </button>
            </>
          )}
          <button type="button" className="f-pill" onClick={copyCsv}>
            Copy as CSV
          </button>
        </div>
        <TableFeed table={table} />

        {/* the formula bar: the cell's name, its text as typed */}
        <div className="sheet-bar">
          <span className="sheet-name-box" aria-label="The selected cells">
            {rangeA1(sel)}
          </span>
          <span className="sheet-fx" aria-hidden>
            fx
          </span>
          <input
            ref={barInput}
            className="sheet-bar-input"
            value={bar}
            readOnly={!canWrite}
            spellCheck={false}
            aria-label={`What ${a1(anchor.c, anchor.r)} holds, as typed`}
            placeholder={canWrite ? "A value, or = for a formula" : ""}
            onFocus={() => !editing && canWrite && begin(anchor, undefined, "bar")}
            onChange={(e) => {
              if (!editing) begin(anchor, e.target.value, "bar");
              else setText(e.target.value);
              pointing.current = null;
            }}
            onKeyDown={editorKey}
            data-sheet-bar
          />
        </div>
        {typing && (typing.suggest.length > 0 || typing.inside) && (
          <div className="sheet-hint" role="status">
            {typing.suggest.length > 0
              ? typing.suggest.map((n, i) => (
                  <button key={n} type="button" className={`sheet-suggest${i === 0 ? " is-first" : ""}`} onMouseDown={(e) => (e.preventDefault(), accept(n))} data-tip={FUNCTIONS[n].about}>
                    <b>{n}</b>
                    <span>({FUNCTIONS[n].args})</span>
                    {i === 0 && <kbd className="f-kbd">Tab</kbd>}
                  </button>
                ))
              : typing.inside && (
                  <span className="sheet-signature">
                    <b>{typing.inside.name}</b>({typing.inside.args})<i>{typing.inside.about}</i>
                  </span>
                )}
            {typing.wantsRef && <span className="sheet-point">Press a cell, or drag over several, to write it here</span>}
          </div>
        )}

        <div
          ref={scroller}
          className={`sheet-scroll${editing ? " is-editing" : ""}${typing?.wantsRef ? " wants-ref" : ""}`}
          tabIndex={0}
          role="grid"
          aria-label={table.name}
          aria-rowcount={table.rows}
          aria-colcount={table.cols}
          onKeyDown={onKey}
          onMouseDown={onDown}
          onDoubleClick={(e) => {
            const p = cellAt(e);
            if (p && !(e.target as HTMLElement).closest("button, a")) begin(p);
          }}
          onContextMenu={onMenu}
          onCopy={(e) => copy(e, false)}
          onCut={(e) => copy(e, true)}
          onPaste={paste}
          data-sheet-grid
        >
          <div className="sheet-plane" style={{ width, height }}>
            <div className="sheet-heads" style={{ height: HEAD, width }}>
              <button type="button" className="sheet-corner" style={{ width: NUMW }} tabIndex={-1} aria-label="Select every cell" onMouseDown={(e) => (e.preventDefault(), setAnchor({ c: 0, r: 0 }), setFar({ c: table.cols - 1, r: table.rows - 1 }), scroller.current?.focus())} />
              {Array.from({ length: table.cols }, (_, c) => (
                <button key={c} type="button" className={`sheet-colhead${c >= sel.c0 && c <= sel.c1 ? " is-on" : ""}`} style={{ width: CW }} tabIndex={-1} aria-label={`Column ${colToName(c)}`} onMouseDown={(e) => (e.preventDefault(), setAnchor({ c, r: 0 }), setFar({ c, r: table.rows - 1 }), scroller.current?.focus())}>
                  {colToName(c)}
                </button>
              ))}
            </div>
            {rows}
            {/* what the active cell reads in this sheet, then the selection, then the cell itself */}
            {here.map((p, i) => (
              <div key={i} className="sheet-reads" style={box(p)} data-sheet-reads={rangeA1(p)} />
            ))}
            {!isOne(sel) && <div className="sheet-range" style={box(sel)} />}
            <div className="sheet-active" style={box(rangeOf(anchor, anchor))} />
            {editing?.from === "cell" && <input ref={cellInput} className="sheet-editor" style={box(rangeOf(editing, editing))} value={text} onChange={(e) => (setText(e.target.value), (pointing.current = null))} onKeyDown={editorKey} onBlur={() => !leaving.current && !dragging.current && !pointing.current && commit("stay")} spellCheck={false} data-sheet-editor />}
          </div>
        </div>

        <div className="sheet-status" role="status">
          {stats ? (
            <>
              <span>{stats.count} filled</span>
              {stats.numbers > 0 && (
                <>
                  <span>Sum {formatValue(stats.sum)}</span>
                  <span>Average {formatValue(stats.average)}</span>
                  <span>Min {formatValue(stats.min)}</span>
                  <span>Max {formatValue(stats.max)}</span>
                </>
              )}
            </>
          ) : active?.error ? (
            <span className="is-err">
              {active.error}: {ERROR_WORDS[active.error] ?? "The formula can't be worked out"}
            </span>
          ) : (
            <span>{canWrite ? "Enter writes · = starts a formula · drag selects · ⌘D fills down" : "You can read this table; an editor can change it"}</span>
          )}
        </div>
      </div>

      <aside className="sheet-side" aria-label="What flows in and out">
        <section className="sheet-side-part">
          <h3 className="sheet-eyebrow">
            {a1(anchor.c, anchor.r)}
            <i>{active?.raw.startsWith("=") ? "a formula" : active ? "a value" : "empty"}</i>
          </h3>
          {precedents.length > 0 ? (
            <ul className="sheet-list">
              {[...here, ...elsewhere].map((p, i) => (
                <li key={i}>
                  <button type="button" className="sheet-chip is-reads" onClick={() => go(p)} data-tip={p.kind === "cells" && p.tableId === id ? "Select what it reads" : p.kind === "cells" ? "Open that table" : "Show it on the grid"}>
                    {sayPrecedent(p)}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sheet-none">{active?.raw.startsWith("=") ? "Reads no other cell" : "Reads nothing"}</p>
          )}
        </section>
        <section className="sheet-side-part">
          <h3 className="sheet-eyebrow">
            This table reads<i>{channels.in.length}</i>
          </h3>
          <ChannelList st={st} board={board} list={channels.in} close={close} />
          <h3 className="sheet-eyebrow">
            and feeds<i>{channels.out.length}</i>
          </h3>
          <ChannelList st={st} board={board} list={channels.out} close={close} />
        </section>
        {canWrite && (
          <section className="sheet-side-part is-names">
            <h3 className="sheet-eyebrow">Names a formula can use</h3>
            <input className="sheet-find" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="Find a column, a table, a card…" spellCheck={false} aria-label="Find a name" />
            {(
              [
                ["Columns here", names.cols],
                ["Other tables", names.tables],
                ["Notes and cards", names.cards],
                ["Sections", names.sections],
              ] as const
            ).map(([label, list]) =>
              list.length ? (
                <div key={label} className="sheet-names">
                  <span className="sheet-names-label">{label}</span>
                  {list.map((x) => (
                    <button key={x.ref} type="button" className="sheet-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(x.ref)} data-tip={`Writes ${x.ref}`} data-sheet-name={x.ref}>
                      {x.label}
                    </button>
                  ))}
                </div>
              ) : null,
            )}
          </section>
        )}
      </aside>
    </div>
  );
}

const HOW = { formula: "by formula", map: "as pins on a map", wire: "by wire" } as const;

function ChannelList({ st, board, list, close }: { st: AppState; board: string; list: ReturnType<typeof channelsOf>["in"]; close(): void }) {
  if (!list.length) return <p className="sheet-none">Nothing</p>;
  return (
    <ul className="sheet-list">
      {list.map((c, i) => {
        const isTable = !!st.tables[c.other];
        return (
          <li key={`${c.other}:${c.how}:${i}`}>
            <button
              type="button"
              className={`sheet-chip is-${c.how}`}
              onClick={() => (isTable ? setUi({ tableOpen: { board, table: c.other } }) : (close(), requestSnap(st.sections[c.other] ? { kind: "section", id: c.other } : { kind: "object", id: c.other })))}
              data-tip={isTable ? "Open that table" : "Show it on the grid"}
            >
              {nameOfAny(st, c.other)}
              <i>{c.label ? `${HOW[c.how]} · ${c.label}` : HOW[c.how]}</i>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
