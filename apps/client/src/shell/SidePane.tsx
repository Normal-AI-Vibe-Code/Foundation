/**
 * The side menu, drawn on the floor (the paper and its dots run underneath; the cards stop at its
 * hairline). Folded by the top bar's first button or ⌘\, resized by its right edge. It is open the
 * first time Foundation runs: it is how you get to a grid.
 *
 * Top to bottom: **Grids** (Today lives in the top bar's right end since 2026-11-17), listed two
 * ways, in an outlined pill whose left edge the rows start at: **All Grids** first (2026-12-04; the
 * tree: a grid can hold grids, and its row unfolds to them and to its own notes and sheets, by
 * section: GridContents.tsx) and **Recent** (every grid by when this device last opened it, a grid
 * inside another saying which). Drag a grid onto another and it becomes its child, here and on the parent grid
 * itself, where a section stands for it (the server keeps that link: boards.ts). Drag it onto
 * "All Grids" to bring it back to the top. The third segment, **Chats**, lists the ChatForm conversations
 * kept here (chat/SideChats.tsx; pulled out of ChatForm's list, 2026-11-20). Then **Settings**, and you.
 *
 * What belongs to the open grid (its people, its activity) is the other pane (SpaceInfo.tsx),
 * opened from the grid's tab.
 */

import { SunGlyph, PlusGlyph } from "./glyphs";
import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { UserInfo } from "@foundation/protocol";
import { RAIL_W, WIDTHS, isRail, setUi, spaceOpenedAt, toast, useUi, type UiState } from "../state/ui";
import { PageGlyph } from "../components/NoteView";
import { SheetGlyph } from "../sheets/GridTablesTree";
import { IconHash } from "../chat/Icons";
import { TimeGlyph } from "./glyphs";
import { logout } from "../lib/api";
import { KIND_NAME, childrenOf, isNoteKind, isPageKind, fileGrid, parentOf, wouldLoop, type BoardRow, type SpaceKind } from "../lib/grids";
import { NOTE_PAGE_MIME } from "../notes/noteSync";
import { GridNotesTree } from "../notes/GridNotesTree";
import { GridTablesTree, useOpenGridTables } from "../sheets/GridTablesTree";
import { useGridNotes } from "../notes/gridNotes";
import { useGridTables } from "../sheets/gridTables";
import { GridContents } from "./GridContents";
import { goSettings, type Place } from "../lib/place";
import { initials } from "./Presence";
import { FloorEdge } from "./FloorEdge";
import { ServerSwitch } from "../server/ServerSwitch";
import { NightOrb } from "./NightOrb";
import { SpaceGlyph } from "./SpaceGlyph";
import { LOCAL_GRID_ID } from "@foundation/protocol";
import { LocalRowDot } from "../panels/LocalView";
import { isNight, setNight } from "@foundation/ui";
import { SideChats } from "../chat/SideChats";
import { usePins } from "../chat/pins";
import { HereStack } from "./HereStack";
import { PaneRename } from "./PaneRename";

interface Props {
  user: UserInfo;
  boards: BoardRow[];
  current: string;
  place: Place;
  onSwitch(id: string): void;
  onNew(kind?: SpaceKind, parent?: string | null): void;
  onRename(id: string, name: string): void;
}

export const paneSpring = { type: "spring", stiffness: 340, damping: 34 } as const;

/** grids Foundation keeps for itself (the plan, the design language): reached from Settings, not listed */
export const isSystemGrid = (id: string) => id.startsWith("foundation-");

const DRAG = "application/x-foundation-grid";

/** the menu's five lists, in the order they stand: All Grids first (2026-12-04) */
const VIEWS = ["all", "recent", "notes", "tables", "chats"] as const;
const VIEW_NAME: Record<UiState["spacesView"], string> = { all: "All Grids", recent: "Recent", notes: "Notes", tables: "Tables", chats: "Chats" };

/** All Grids, as a mark: four cells */
function GridsGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden>
      <rect x="2.5" y="2.5" width="4.4" height="4.4" rx="1" />
      <rect x="9.1" y="2.5" width="4.4" height="4.4" rx="1" />
      <rect x="2.5" y="9.1" width="4.4" height="4.4" rx="1" />
      <rect x="9.1" y="9.1" width="4.4" height="4.4" rx="1" />
    </svg>
  );
}
/** the menu, opened out from its rail (a panel and an arrow out of it) or folded back to it */
function RailGlyph({ out }: { out: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M5.6 3v10" />
      <path d={out ? "M8.6 6.2 10.4 8l-1.8 1.8" : "M10.4 6.2 8.6 8l1.8 1.8"} />
    </svg>
  );
}
const viewGlyph = (v: UiState["spacesView"]) => (v === "all" ? <GridsGlyph /> : v === "recent" ? <TimeGlyph /> : v === "notes" ? <PageGlyph /> : v === "tables" ? <SheetGlyph /> : <IconHash size={16} />);

export function SidePane({ user, boards, current, place, onSwitch, onNew, onRename }: Props) {
  const ui = useUi();
  /** a ChatForm conversation in the hand (chat/carryChat.ts): this menu can keep it, under Chats */
  const held = usePins().held;
  const viewer = user.role === "viewer";
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  /** rows unfolded by hand: a grid holding grids starts unfolded, and so does the open grid; the rest start folded */
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  /** what is on each grid (its notes and its sheets), under its row in All Grids; read while All Grids shows */
  const rail = isRail(ui);
  const allLive = ui.pane && !rail && ui.spacesView === "all";
  const onGridNow = place.kind === "grid" ? current : "";
  const notesOn = useGridNotes(allLive);
  const tablesKept = useGridTables(allLive);
  const tablesHere = useOpenGridTables(allLive ? onGridNow : "");
  const tablesOn = useMemo(() => (tablesHere && onGridNow ? { ...tablesKept, [onGridNow]: tablesHere } : tablesKept), [tablesKept, tablesHere, onGridNow]);
  /** where the server switch draws its panel: above the Settings band */
  const [serverSlot, setServerSlot] = useState<HTMLDivElement | null>(null);
  /** the grid being dragged, and the row (or "top") it's over */
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** the row whose name is being changed in place (a double-click on it) */
  const [renaming, setRenaming] = useState<string | null>(null);

  // grids, and note pages: notes are their own tree (Notes), never in Recent or All Grids (docs/notes.md)
  const listed = useMemo(() => boards.filter((b) => !isSystemGrid(b.id) && !isNoteKind(b.kind)), [boards]);
  const notes = useMemo(() => boards.filter((b) => isNoteKind(b.kind)), [boards]);
  /** the tree a row (or the one being dragged) belongs to */
  const poolOf = (id: string | null) => (id && notes.some((b) => b.id === id) ? notes : listed);
  const recent = useMemo(() => {
    const at = spaceOpenedAt();
    return [...listed].sort((a, b) => (at[b.id] ?? b.updated_at ?? 0) - (at[a.id] ?? a.updated_at ?? 0));
    // re-sorted when the open grid changes (it just became the most recent)
  }, [listed, current]); // eslint-disable-line react-hooks/exhaustive-deps

  const canTake = (into: string | null) => {
    if (!drag) return false;
    const pool = poolOf(drag);
    if (into === null) return !!parentOf(boards.find((b) => b.id === drag)!, pool);
    const target = pool.find((b) => b.id === into);
    // a note goes into a note, a grid into a grid (not a page or an app)
    if (!target || (pool === notes ? !isNoteKind(target.kind) : isPageKind(target.kind))) return false;
    return !wouldLoop(drag, into, pool) && boards.find((b) => b.id === drag)?.parent !== into;
  };
  const drop = async (into: string | null) => {
    const id = drag;
    setDrag(null);
    setOver(null);
    if (!id || !canTake(into)) return;
    const pool = poolOf(id);
    const me = pool.find((b) => b.id === id);
    if (pool === notes) {
      const err = await fileGrid(id, into);
      if (err) return toast(err, "bad");
      return toast(into ? `${me?.name ?? "The note"} is inside ${pool.find((b) => b.id === into)?.name ?? "it"} now` : `${me?.name ?? "The note"} is back at the top of Notes`, "ok");
    }
    const err = await fileGrid(id, into);
    if (err) return toast(err, "bad");
    if (into) {
      setShut((s) => {
        const n = new Set(s);
        n.delete(into);
        return n;
      });
      setUi({ spacesView: "all" });
      toast(`${me?.name ?? "The grid"} is inside ${listed.find((b) => b.id === into)?.name ?? "it"} now`, "ok");
    } else toast(`${me?.name ?? "The grid"} is back at the top of All Grids`, "ok");
  };

  const dragProps = (b: BoardRow) =>
    viewer || b.role === "viewer" || renaming === b.id
      ? {}
      : {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            e.dataTransfer.setData(DRAG, b.id);
            // a note can also be dropped on a section of the open grid: it goes there as a card (the same note)
            if (isNoteKind(b.kind)) e.dataTransfer.setData(NOTE_PAGE_MIME, b.id);
            e.dataTransfer.effectAllowed = isNoteKind(b.kind) ? "copyMove" : "move";
            setDrag(b.id);
          },
          onDragEnd: () => {
            setDrag(null);
            setOver(null);
          },
        };
  const dropProps = (into: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!canTake(into)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (over !== (into ?? "top")) setOver(into ?? "top");
    },
    onDragLeave: () => over === (into ?? "top") && setOver(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      void drop(into);
    },
  });

  const row = (b: BoardRow, depth: number, tree: boolean): React.ReactNode => {
    const pool = poolOf(b.id);
    const kids = tree ? childrenOf(b.id, pool) : [];
    const parent = parentOf(b, pool);
    const kind = b.kind ?? "grid";
    const note = isNoteKind(kind);
    // a grid's own notes and sheets, under it with the grids inside it (All Grids only)
    const itsNotes = tree && !note ? (notesOn[b.id] ?? []) : [];
    const itsTables = tree && !note ? (tablesOn[b.id] ?? []) : [];
    const inside = kids.length + itsNotes.length + itsTables.length;
    const open = !shut.has(b.id) && (opened.has(b.id) || kids.length > 0 || (b.id === onGridNow && inside > 0));
    const flip = () => {
      const fold = open;
      setShut((s) => {
        const n = new Set(s);
        if (fold) n.add(b.id);
        else n.delete(b.id);
        return n;
      });
      setOpened((s) => {
        const n = new Set(s);
        if (fold) n.delete(b.id);
        else n.add(b.id);
        return n;
      });
    };
    const mine = !viewer && b.role !== "viewer";
    return (
      <div key={b.id} className="grid-node">
        <div
          className={`space-row${b.id === current && place.kind === "grid" ? " is-current" : ""}${drag === b.id ? " is-dragging" : ""}${over === b.id ? " is-over" : ""}`}
          style={{ ["--depth" as string]: depth } as React.CSSProperties}
          data-space-drop={b.id}
          data-space-name={b.name}
          data-space-kind={kind}
          data-grid-row={b.id}
          {...dragProps(b)}
          {...dropProps(b.id)}
        >
          {tree && inside > 0 ? (
            <button type="button" className={`grid-caret${open ? " is-open" : ""}`} aria-expanded={open} aria-label={open ? `Fold ${b.name}` : `Unfold ${b.name}`} onClick={flip}>
              ›
            </button>
          ) : (
            tree && <span className="grid-caret is-none" aria-hidden />
          )}
          {renaming === b.id ? (
            <PaneRename
              name={b.name}
              glyph={<SpaceGlyph space={b} />}
              onDone={(name) => {
                setRenaming(null);
                if (name) onRename(b.id, name);
              }}
            />
          ) : (
          <button
            type="button"
            className="pane-row space-open"
            onClick={() => onSwitch(b.id)}
            onDoubleClick={() => mine && setRenaming(b.id)}
            data-tip={`${b.name} · ${KIND_NAME[kind]}${parent ? ` · inside ${parent.name}` : ""}${mine ? " · double-click to rename" : ""}${viewer ? "" : note ? " · drag onto a note to put it inside, or onto a section to put it on the grid" : " · drag onto a grid to put it inside"}`}
          >
            <span className="pane-glyph" aria-hidden>
              <SpaceGlyph space={b} />
            </span>
            <span className="pane-label" title={b.name}>
              {b.name}
            </span>
            {/* who else is on it, people and agents (2026-11-21) */}
            <HereStack boardId={b.id} me={user.id} />
            {b.id === LOCAL_GRID_ID && <LocalRowDot />}
            {!tree && parent && <span className="pane-when" title={parent.name}>{parent.name}</span>}
            {tree && inside > 0 && (
              <span className="pane-when" title={[kids.length ? `${kids.length} ${note ? (kids.length === 1 ? "note" : "notes") : kids.length === 1 ? "grid" : "grids"}` : "", itsNotes.length ? `${itsNotes.length} ${itsNotes.length === 1 ? "note" : "notes"}` : "", itsTables.length ? `${itsTables.length} ${itsTables.length === 1 ? "sheet" : "sheets"}` : ""].filter(Boolean).join(", ")}>
                {inside}
              </span>
            )}
          </button>
          )}
          {tree && mine && renaming !== b.id && (note || !isPageKind(kind)) && (
            <button type="button" className="space-move" onClick={() => onNew(note ? "note" : "grid", b.id)} aria-label={`Create new ${note ? "note" : "grid"} inside ${b.name}`} data-tip={note ? "New note inside" : "New grid inside"}>
              ＋
            </button>
          )}
        </div>
        {tree && open && kids.map((k) => row(k, depth + 1, true))}
        {tree && open && itsNotes.length + itsTables.length > 0 && <GridContents grid={b} depth={depth + 1} current={b.id === onGridNow} notes={itsNotes} tables={itsTables} pages={notes} canWrite={!viewer} onRename={onRename} />}
      </div>
    );
  };

  return (
    <AnimatePresence initial={false}>
      {/* in ChatForm the menu stands as a rail of icons (2026-12-04, Josh: "collapse the left panel to a single icon
          pane on the left that can be un-collapsed"): un-collapse at its top, then each list (pressing one opens the
          menu on it), Settings and you at its foot */}
      {rail && (
        <motion.aside key="rail" className="side-pane side-rail floor-pane" style={{ width: RAIL_W }} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={paneSpring} aria-label="Foundation menu, as icons" data-side-rail>
          <button type="button" className="rail-btn" onClick={() => setUi({ chatRail: false, pane: true, paneView: "spaces" })} aria-label="Open the side menu" aria-expanded={false} data-tip="Open the side menu" data-rail-open>
            <RailGlyph out />
          </button>
          <span className="rail-rule" aria-hidden />
          {VIEWS.map((v) => (
            <button key={v} type="button" className={`rail-btn${v === "chats" && held ? " is-over" : ""}`} onClick={() => setUi({ chatRail: false, pane: true, paneView: "spaces", spacesView: v })} aria-label={VIEW_NAME[v]} data-tip={VIEW_NAME[v]} data-rail-view={v}>
              {viewGlyph(v)}
            </button>
          ))}
          <span className="rail-gap" />
          <button type="button" className="rail-btn" onClick={() => goSettings()} aria-label="Settings" data-tip="Settings" data-place="settings">
            <SunGlyph />
          </button>
          <span className="me-avatar rail-me" style={{ background: user.color }} title={user.name} data-tip={user.name}>
            {initials(user.name)}
          </span>
        </motion.aside>
      )}
      {ui.pane && !rail && (
        <motion.aside key="pane" className="side-pane floor-pane" style={{ width: ui.paneW }} initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={paneSpring} aria-label="Foundation menu">
          {/* how the grids are listed, at the top of them; the rows start at the selector's own left edge */}
          <div className="pane-pick">
            <div className="pane-seg" role="tablist" aria-label="How grids are listed">
              {VIEWS.map((v) => (
                <button key={v} type="button" role="tab" aria-selected={ui.spacesView === v} className={`pane-seg-btn${ui.spacesView === v ? " is-on" : ""}${((v === "all" || v === "notes") && over === "top" && (v === "notes") === (poolOf(drag) === notes)) || (v === "chats" && held) ? " is-over" : ""}`} onClick={() => setUi({ spacesView: v })} data-pane-seg={v} {...(v === "all" || v === "notes" ? dropProps(null) : {})}>
                  {VIEW_NAME[v]}
                </button>
              ))}
            </div>
            {!viewer && (
              <button type="button" className="pane-new" onClick={() => onNew(ui.spacesView === "notes" ? "note" : "grid")} aria-label={ui.spacesView === "notes" ? "Create new note" : "Create new grid"} data-tip={ui.spacesView === "notes" ? "New note" : "New grid"} data-pane-new={ui.spacesView === "notes" ? "note" : "grid"}>
                <PlusGlyph />
              </button>
            )}
          </div>

          <div className={`pane-scroll${held ? " is-chat-target" : ""}${held?.over ? " is-chat-over" : ""}`}>
            {ui.spacesView === "chats" ? (
              <section className="pane-group">
                <SideChats place={place} />
              </section>
            ) : ui.spacesView === "tables" ? (
              <section className="pane-group is-notes is-tables" aria-label="Tables">
                <GridTablesTree grids={listed} current={place.kind === "grid" ? current : ""} live={ui.pane && ui.spacesView === "tables"} canWrite={!viewer} />
              </section>
            ) : ui.spacesView === "notes" ? (
              <section className="pane-group is-notes" aria-label="Notes">
                <div className="pane-eyebrow">Pages</div>
                {childrenOf(null, notes).map((b) => row(b, 0, true))}
                {notes.length === 0 && (
                  <div className="pane-empty is-create">
                    <span>No pages yet. A page opens here full size, and can go on any grid.</span>
                    {!viewer && (
                      <button className="f-pill is-accent" onClick={() => onNew("note")}>
                        New note
                      </button>
                    )}
                  </div>
                )}
                {drag && poolOf(drag) === notes && parentOf(boards.find((b) => b.id === drag)!, notes) && (
                  <div className={`grid-top-drop${over === "top" ? " is-over" : ""}`} {...dropProps(null)}>
                    Drop here to bring it to the top
                  </div>
                )}
                <GridNotesTree grids={listed} pages={notes} current={place.kind === "grid" ? current : ""} live={ui.pane && ui.spacesView === "notes"} onRename={viewer ? undefined : onRename} />
              </section>
            ) : (
            <section className="pane-group">
              {ui.spacesView === "recent" ? recent.map((b) => row(b, 0, false)) : childrenOf(null, listed).map((b) => row(b, 0, true))}
              {listed.length === 0 && (
                <div className="pane-empty is-create">
                  <span>No grids yet.</span>
                  {!viewer && (
                    <button className="f-pill is-accent" onClick={() => onNew("grid")}>
                      New grid
                    </button>
                  )}
                </div>
              )}
              {drag && parentOf(boards.find((b) => b.id === drag)!, listed) && (
                <div className={`grid-top-drop${over === "top" ? " is-over" : ""}`} {...dropProps(null)}>
                  Drop here to bring it to the top
                </div>
              )}
            </section>
            )}
          </div>

          {/* the server pill's panel opens here, in the menu's flow right above the Settings band (2026-11-18) */}
          <div className="pane-server-slot" ref={setServerSlot} />
          {/* Settings, and the server this app talks to as a small pill to its right in the same band (2026-11-17) */}
          <section className="pane-band pane-low pane-low-row">
            <button type="button" className={`pane-row pane-place${place.kind === "settings" ? " is-current" : ""}`} onClick={() => goSettings()} data-place="settings">
              <span className="pane-glyph" aria-hidden>
                <SunGlyph />
              </span>
              <span className="pane-label">Settings</span>
            </button>
            <ServerSwitch where="pane" host={serverSlot} />
          </section>
          <footer className="pane-foot">
            <span className="me-avatar" style={{ background: user.color }} title={user.email}>
              {initials(user.name)}
            </span>
            <span className="pane-me">
              <b title={user.name}>{user.name}</b>
              <button
                type="button"
                className="pane-signout"
                onClick={async () => {
                  await logout();
                  window.location.reload();
                }}
              >
                Sign out
              </button>
            </span>
            {/* in ChatForm: back to the rail of icons */}
            {ui.inChat && (
              <button type="button" className="pane-new pane-to-rail" onClick={() => setUi({ chatRail: true })} aria-label="Fold the side menu to icons" data-tip="Fold to icons" data-rail-fold>
                <RailGlyph out={false} />
              </button>
            )}
            {/* day and night, right of you, at the foot's other end (2026-11-18, Josh: "to the right of the profile button … on the other side") */}
            <NightOrb onToggle={() => setNight(!isNight())} />
          </footer>

          <FloorEdge side="right" value={ui.paneW} {...WIDTHS.pane} onChange={(w) => setUi({ paneW: w })} label="Foundation menu" />
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

/**
 * The floorplan is a map of Foundation's own code (every part, file and connection, in plain words),
 * made with the floorplan plugin and exported to `public/floorplan.html` — a static page the client
 * serves. Rebuild it after a release: see docs/floorplan.md. Linked from Settings → Plan.
 */
export const FLOORPLAN_URL = "/floorplan.html";

export function ago(at: number) {
  const s = Math.max(1, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
