/**
 * The neuron view, live (2026-11-30): NeuronFrame drawn from the board in this window.
 *
 *   - the model is built from the store (sections, cards, wires) each time they change;
 *   - the council is the place's own (the grid's, or the section's), in the view's flow;
 *   - what a card could give is asked of the server (the board tool `card_outlets`), and pulling one is
 *     `pull_outlet`: the same tools an agent has, through the same door, so a viewer is refused there too;
 *   - the console is the place's timeline, read (never written) every few seconds while the view is open;
 *   - the address for other programs is this server's own MCP endpoint.
 *
 * Nothing here starts a browser, spends money or reads a page by itself: a page card's tables are read only
 * while its live page is open (hostbrowser.ts), and "Go live" is the person's press on the card.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { boardMaps, TABLE_PORT, tableCellsOf, toCsv, type FlowRecord, type Outlet, type TimelineEvent, type TimelineSlice } from "@foundation/protocol";
import { api, SERVER } from "../lib/api";
import { useFileSrc } from "../lib/fileSrc";
import { closeCouncil, placeOf, answersBySeat, useCouncilLines, selectSeat, type CouncilScope } from "../lib/councilOpen";
import { CouncilView, ghostsFor, peekAt, sayToCouncil, useCouncilSeats } from "../characters/Council";
import { useRoster, type RosterCharacter } from "../characters/roster";
import { allowPagesLive } from "../panels/HostPage";
import { mcpCommand, mintAgentToken } from "../lib/claudeAgents";
import { flowWork } from "../shell/flowWork";
import { addLink, addSectionAdjacent, createTable, getState, putLink, removeLink, renameTable, requestSnap, setActiveObject, subscribe, type AnyObject } from "../state/store";
import { useCapabilities } from "../lib/capabilities";
import { toneOf } from "../shell/ports";
import { floorInsets, setUi, toast, toggleTool, useUi } from "../state/ui";
import { activeBoard } from "../sync/board";
import { revertTo, wireHistory, type WireEntry, type WireStep } from "./history";
import { buildNeuron, mcpAddress, sectionTree, subjectKey, type NeuronLane, type NeuronObject, type NeuronSnapshot, type NeuronSubject } from "./model";
import { NeuronFrame, type ConsoleLine, type NeuronCrumb, type NeuronTap, type OutletsState, type SourceState, type SourceView } from "./NeuronFrame";
import { NeuronTerminal } from "./NeuronTerminal";
import { sheetChannelLinks } from "../shell/channels";
import { workbook } from "../engine/workbook";
import { Place, type PlaceWhere } from "./Place";
import { NodePreview, previewCard } from "./NodePreview";
import { closeNeuron, finishClose, openNeuron, useNeuronState } from "./open";
import { useNeuronZoom } from "./zoom";

const CONSOLE_MS = 6_000;
const CONSOLE_BACK_MS = 24 * 3600_000;
/** how far back the connections' history reads */
const WIRES_BACK_MS = 90 * 24 * 3600_000;

/** the board in this window as the model reads it */
function snapshot(): NeuronSnapshot {
  const st = getState();
  const as = (kind: NeuronObject["kind"]) => (o: AnyObject) => ({ ...(o as unknown as NeuronObject), kind });
  return {
    board: activeBoard()?.boardId ?? "",
    sections: st.allSections,
    objects: [...Object.values(st.tables).map(as("table")), ...Object.values(st.maps).map(as("map")), ...Object.values(st.notes).map(as("note")), ...Object.values(st.media).map(as("media")), ...Object.values(st.panels).map(as("panel"))],
    // wires, and the channels that aren't wires (a formula's, a map's rows): one list of what flows (shell/channels.ts)
    links: [...Object.values(st.links), ...sheetChannelLinks()],
  };
}

/** changes when the board's sections, cards or wires do (the store keeps each map's identity until it changes) */
function useBoardTick(): unknown {
  return useSyncExternalStore(subscribe, getState);
}

/** changes when a formula starts or stops reading another table, a note, a card or a section (cells aren't in the store) */
function useChannelsTick(): string {
  return useSyncExternalStore(
    (fn) => workbook.subscribeAll(fn),
    () =>
      sheetChannelLinks()
        .map((l) => l.id)
        .join(","),
  );
}

const tool = <T,>(board: string, name: string, input: Record<string, unknown>) => api<{ result: T }>(`/api/boards/${encodeURIComponent(board)}/tools/${name}`, { method: "POST", json: input }).then((r) => r.result);

async function giveCsv(csv: string, name: string, how: "copy" | "download") {
  if (how === "copy") {
    await navigator.clipboard.writeText(csv);
    toast(`${name}: copied as CSV`, "ok");
    return;
  }
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "table"}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function NeuronLayer() {
  const open = useNeuronState();
  const ui = useUi();
  if (!open || ui.presenting) return null;
  return <NeuronLive key={subjectKey(open.subject)} subject={open.subject} from={open.from} leaving={open.leaving} />;
}

function NeuronLive({ subject, from, leaving }: { subject: NeuronSubject; from: "grid" | "view"; leaving: boolean }) {
  const ui = useUi();
  const tick = useBoardTick();
  const channels = useChannelsTick();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const snap = useMemo(snapshot, [tick, channels]);
  const model = useMemo(() => buildNeuron(snap, subject), [snap, subject]);
  const board = snap.board;
  const canWrite = ui.role !== "viewer";
  const caps = useCapabilities();

  // the grid's own council steps aside: this view shows the place's council itself
  useEffect(() => closeCouncil(), []);

  // Esc closes it (a line being typed clears first, as everywhere)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest(".council-say")) return;
      e.stopPropagation();
      closeNeuron();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // ---- where it is: the grid, its section, the card
  const crumbs = useMemo<NeuronCrumb[]>(() => {
    const out: NeuronCrumb[] = [{ label: "Grid", subject: { kind: "grid" } }];
    const secId = subject.kind === "section" ? subject.id : subject.kind === "card" ? snap.objects.find((o) => o.id === subject.id)?.sectionId : undefined;
    const sec = secId ? snap.sections[secId] : undefined;
    if (sec) out.push({ label: sec.name, subject: { kind: "section", id: sec.id } });
    if (subject.kind === "card") out.push({ label: model.title, subject });
    return out;
  }, [subject, snap, model.title]);
  const sectionId = crumbs.find((c) => c.subject.kind === "section")?.subject as { id: string } | undefined;

  // ---- its council
  const scope = useMemo<CouncilScope>(() => (sectionId ? { kind: "section", id: sectionId.id } : { kind: "board" }), [sectionId?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { seats, title } = useCouncilSeats(scope);
  const kept = useCouncilLines(board || null, placeOf(scope));
  const answers = useMemo(() => answersBySeat(kept.lines), [kept.lines]);
  const roster = useRoster();
  const ghostKey = seats.map((s) => s.character?.id ?? "").join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ghost = useMemo(() => ghostsFor(roster, seats, 8).find((c): c is RosterCharacter => !!c), [roster, ghostKey]);
  const sec = sectionId ? { id: sectionId.id, name: snap.sections[sectionId.id]?.name ?? "" } : null;

  // ---- what its cards could give
  const [outlets, setOutlets] = useState<Record<string, OutletsState>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const asking = model.systems.filter((s) => s.outlets).map((s) => s.card.id);
  const askKey = asking.join("|");
  const look = useCallback(
    async (card: string) => {
      if (!board) return;
      setOutlets((o) => ({ ...o, [card]: { state: "loading", outlets: o[card]?.outlets ?? [] } }));
      try {
        const r = await tool<{ outlets: Outlet[]; why?: string }>(board, "card_outlets", { card });
        setOutlets((o) => ({ ...o, [card]: { state: "ok", outlets: r.outlets, why: r.why } }));
      } catch (e) {
        setOutlets((o) => ({ ...o, [card]: { state: "ok", outlets: [], why: (e as Error).message } }));
      }
    },
    [board],
  );
  useEffect(() => {
    for (const id of asking) void look(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, look]);

  const go = useCallback((id: string) => {
    closeNeuron();
    setActiveObject(id);
    requestSnap({ kind: "object", id });
  }, []);

  const pull = async (card: string, outlet: Outlet, where?: PlaceWhere) => {
    const key = `${card}:${outlet.id}`;
    setBusy(key);
    try {
      const at = where && "section" in where ? { section: where.section } : where && "beside" in where ? { beside: where.beside } : {};
      const r = await tool<{ table: string; rows: number; already?: boolean }>(board, "pull_outlet", { card, outlet: outlet.id, ...at, request_id: `pull_${Date.now().toString(36)}` });
      if (r.already) return go(r.table);
      toast(`${outlet.name}: ${r.rows} row${r.rows === 1 ? "" : "s"} pulled into a table, wired from ${model.systems.find((s) => s.card.id === card)?.card.name ?? "its card"}`, "ok");
      void look(card);
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setBusy(null);
    }
  };
  const csv = async (card: string, outlet: Outlet, how: "copy" | "download") => {
    const key = `${card}:${outlet.id}`;
    setBusy(key);
    try {
      const r = await tool<{ rows?: FlowRecord[]; why?: string }>(board, "card_outlets", { card, outlet: outlet.id });
      if (!r.rows) throw new Error(r.why ?? `${outlet.name} isn't there now.`);
      await giveCsv(toCsv(r.rows, outlet.columns), outlet.name, how);
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setBusy(null);
    }
  };
  const refresh = async (card: string) => {
    try {
      const r = await tool<{ refreshed: Array<{ outlet: string; rows: number }>; missing: string[]; why?: string }>(board, "refresh_outlets", { card, request_id: `refresh_${Date.now().toString(36)}` });
      if (r.why) toast(r.why, "warn");
      else toast(`${r.refreshed.map((x) => `${x.outlet}: ${x.rows} rows`).join(" · ") || "Nothing read"}${r.missing.length ? ` · not on the page now: ${r.missing.join(", ")}` : ""}`, r.missing.length ? "warn" : "ok");
      void look(card);
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  };
  const tableCsv = async (id: string, how: "copy" | "download") => {
    const doc = activeBoard()?.doc;
    const t = getState().tables[id];
    if (!doc || !t) return;
    const cells = tableCellsOf(doc, id);
    let rows = 0;
    let cols = 0;
    for (const k of Object.keys(cells)) {
      const [c, r] = k.split(",").map(Number);
      if (cells[k] !== "") {
        cols = Math.max(cols, c + 1);
        rows = Math.max(rows, r + 1);
      }
    }
    if (!rows) return toast(`${t.name} is empty`, "warn");
    const head = Array.from({ length: cols }, (_, c) => cells[`${c},0`] || `col${c + 1}`);
    const recs = Array.from({ length: rows - 1 }, (_, r) => Object.fromEntries(head.map((h, c) => [h, cells[`${c},${r + 1}`] ?? ""])));
    try {
      await giveCsv(toCsv(recs, head), t.name, how);
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  };

  // ---- a tap pulled out of the node: a list (pulled into a table) or an open port (a table wired from it), placed first
  const [placing, setPlacing] = useState<NeuronTap | null>(null);
  const [placingBusy, setPlacingBusy] = useState(false);
  const onTap = (t: NeuronTap) => {
    if (!canWrite) return;
    // pulled before: its table is there already, and pulling it again goes to it
    if (t.kind === "outlet" && t.card && t.outlet?.port) return void pull(t.card, t.outlet);
    if (t.kind === "outlet" || t.kind === "port") setPlacing(t);
  };
  const place = async (where: PlaceWhere) => {
    const t = placing;
    if (!t?.card) return;
    setPlacingBusy(true);
    try {
      if (t.kind === "outlet" && t.outlet) await pull(t.card, t.outlet, where);
      else if (t.kind === "port" && t.port) {
        // a live table wired from the open port, made here as a person's own change
        const own = getState().allSections[snap.objects.find((o) => o.id === t.card)?.sectionId ?? ""];
        let sec = "section" in where ? where.section : own?.id;
        if ("beside" in where || ("auto" in where && own)) {
          const by = "beside" in where ? where.beside : own!.id;
          addSectionAdjacent(getState().sections[by] ? by : (Object.values(getState().sections)[0]?.id ?? by), "right");
          sec = getState().activeSectionId ?? sec;
        }
        if (!sec) throw new Error("There's no section to put it in.");
        const table = createTable(sec);
        renameTable(table.id, t.name.slice(0, 120));
        addLink({ from: { panel: t.card, port: t.port.id }, to: { panel: table.id, port: TABLE_PORT }, label: t.port.name.slice(0, 80) });
        toast(`${t.name}: a live table, wired from it`, "ok");
        reread();
      }
      setPlacing(null);
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setPlacingBusy(false);
    }
  };

  // ---- a lane's far end: the server's word on a fed table
  const flowsTick = useSyncExternalStore(
    (fn) => {
      const doc = activeBoard()?.doc;
      if (!doc) return () => {};
      const m = boardMaps(doc).flows;
      m.observe(fn);
      return () => m.unobserve(fn);
    },
    () => {
      const doc = activeBoard()?.doc;
      return doc ? JSON.stringify(boardMaps(doc).flows.toJSON()) : "";
    },
  );
  const work = useCallback(
    (lane: NeuronLane) => {
      const l = getState().links[lane.id];
      return l ? flowWork(l, lane.value, flowsTick) : undefined;
    },
    [flowsTick],
  );

  // ---- its console: the place's timeline, read every few seconds
  const [events, setEvents] = useState<{ state: "loading" | "ok" | "error"; lines: ConsoleLine[]; why?: string }>({ state: "loading", lines: [] });
  const cardId = subject.kind === "card" ? subject.id : null;
  useEffect(() => {
    if (!board) return;
    let live = true;
    const read = async () => {
      try {
        const s = await api<TimelineSlice>(`/api/boards/${encodeURIComponent(board)}/timeline?from=${Date.now() - CONSOLE_BACK_MS}&limit=400${sectionId ? `&section=${encodeURIComponent(sectionId.id)}` : ""}`);
        if (!live) return;
        const lines = s.events
          .filter((e) => !cardId || e.object === cardId)
          .slice(-120)
          .map((e): ConsoleLine => ({ id: e.id, at: e.at, who: e.actor.name, by: e.actor.kind, text: e.text, bad: e.data?.ok === false }));
        setEvents({ state: "ok", lines });
      } catch (e) {
        if (live) setEvents((was) => ({ state: "error", lines: was.lines, why: (e as Error).message }));
      }
    };
    void read();
    const t = setInterval(() => document.visibilityState === "visible" && void read(), CONSOLE_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [board, sectionId?.id, cardId]); // eslint-disable-line react-hooks/exhaustive-deps
  // ---- its connections over time: the grid's wire events, read with the console, the ones touching it kept
  const [wireEvents, setWireEvents] = useState<{ state: "loading" | "ok" | "error"; events: TimelineEvent[]; why?: string }>({ state: "loading", events: [] });
  const consoleTick = events.lines.length ? events.lines[events.lines.length - 1].id : "";
  const [wireTick, setWireTick] = useState(0);
  useEffect(() => {
    if (!board) return;
    let live = true;
    api<{ events: TimelineEvent[] }>(`/api/boards/${encodeURIComponent(board)}/timeline?kind=wire&from=${Date.now() - WIRES_BACK_MS}&limit=600`)
      .then((s) => live && setWireEvents({ state: "ok", events: s.events }))
      .catch((e) => live && setWireEvents((was) => ({ state: "error", events: was.events, why: (e as Error).message })));
    return () => {
      live = false;
    };
  }, [board, consoleTick, wireTick]);
  const boardSync = activeBoard();
  const undoTick = useSyncExternalStore(
    (fn) => boardSync?.subscribe(fn) ?? (() => {}),
    () => `${boardSync?.canUndoWire ? 1 : 0}${boardSync?.canRedoWire ? 1 : 0}`,
  );
  const inside = useMemo(() => {
    if (subject.kind === "grid") return null;
    const ids = new Set(model.cards.map((c) => c.id));
    if (subject.kind === "section") for (const id of sectionTree(snap.sections, subject.id)) ids.add(id);
    return ids;
  }, [subject, model.cards, snap.sections]);
  const history = useMemo(() => {
    const names = (id: string) => snap.objects.find((o) => o.id === id)?.name ?? snap.sections[id]?.name;
    const links = Object.fromEntries(snap.links.map((l) => [l.id, l]));
    return wireHistory(wireEvents.events, links, inside, names);
  }, [wireEvents.events, snap, inside]);
  const later = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => () => later.current.forEach(clearTimeout), []);
  /** after a change to the wires, read the history again as the server keeps it (it keeps changes in bursts) */
  const reread = () => {
    later.current.forEach(clearTimeout);
    later.current = [1200, 3500, 8000].map((ms) => setTimeout(() => setWireTick((n) => n + 1), ms));
  };
  const apply = (steps: WireStep[]) => {
    activeBoard()?.gridStep();
    for (const st of steps) {
      if (st.kind === "remove") removeLink(st.id);
      else putLink(st.link);
    }
    activeBoard()?.gridStep();
    reread();
  };
  const revert = (e: WireEntry) => {
    if (!e.undo) return;
    apply([e.undo]);
    toast(e.undo.kind === "remove" ? `Disconnected ${e.text}` : `Reconnected ${e.text}`, "ok");
  };
  const revertBack = (e: WireEntry) => {
    const links = Object.fromEntries(Object.values(getState().links).map((l) => [l.id, l]));
    const steps = revertTo(history, e.id, links);
    if (!steps.length) return toast("The wires are already as they were then", "ok");
    apply(steps);
    toast(`${steps.length} wire${steps.length === 1 ? "" : "s"} put back as they were just after ${e.did === "connected" ? "connecting" : "disconnecting"} ${e.text}`, "ok");
  };

  // ---- where the code of each app in it lives: GitHub, Gitea, or a folder This computer's grid watches
  const repoCards = useMemo(
    () => (subject.kind === "grid" ? [] : snap.objects.filter((o) => o.kind === "panel" && (o as { repo?: string }).repo && model.cards.some((c) => c.id === o.id)).slice(0, 4)),
    [snap.objects, model.cards, subject.kind],
  );
  const repoKey = repoCards.map((o) => `${o.id}=${(o as { repo?: string }).repo}`).join("|");
  const [sources, setSources] = useState<Record<string, { state: "loading" | "ok"; source?: SourceView; why?: string }>>({});
  useEffect(() => {
    if (!board) return;
    let live = true;
    for (const o of repoCards) {
      setSources((was) => ({ ...was, [o.id]: { state: "loading", source: was[o.id]?.source } }));
      api<{ source?: SourceView; why?: string }>(`/api/boards/${encodeURIComponent(board)}/source?card=${encodeURIComponent(o.id)}`)
        .then((r) => live && setSources((was) => ({ ...was, [o.id]: { state: "ok", source: r.source, why: r.why } })))
        .catch((e) => live && setSources((was) => ({ ...was, [o.id]: { state: "ok", why: (e as Error).message } })));
    }
    return () => {
      live = false;
    };
  }, [board, repoKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const sourceList: SourceState[] = repoCards.map((o) => ({ card: o.id, name: o.name, state: sources[o.id]?.state ?? "loading", source: sources[o.id]?.source, why: sources[o.id]?.why }));

  // newest last, and in view
  const root = useRef<HTMLDivElement>(null);
  // it opens out of the grid and folds back into it (zoom.ts)
  useNeuronZoom({ root, subject, from, leaving, done: finishClose });
  useEffect(() => {
    const el = root.current?.querySelector(".neuron-console-lines");
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.lines.length]);

  // ---- its picture: a page card's kept picture (the subject's, or the one filling the section)
  const pageCard = useMemo(() => {
    const sys = model.systems.filter((s) => s.how === "page");
    if (subject.kind === "card") return sys[0]?.card.id;
    if (subject.kind === "section" && snap.sections[subject.id]?.host) return sys.find((s) => s.card.id === snap.sections[subject.id]?.host)?.card.id;
    return undefined;
  }, [model.systems, subject, snap.sections]);
  const seenAt = pageCard ? (getState().panels[pageCard]?.seenAt ?? 0) : 0;
  // else its live view: an app's page in a frame, or FactoryForm's twin (NodePreview.tsx)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const live = useMemo(() => previewCard(subject), [subject, tick]);
  const picture = useFileSrc(pageCard && seenAt ? `/api/boards/${encodeURIComponent(board)}/pages/${encodeURIComponent(pageCard)}/picture?at=${seenAt}` : null, true);

  const f = floorInsets(ui);
  const origin = SERVER || (typeof window !== "undefined" ? window.location.origin : "");
  return (
    <div ref={root} style={{ display: "contents" }}>
      <NeuronFrame
        style={{ left: f.left, right: f.right }}
        model={model}
        crumbs={crumbs}
        council={
          <CouncilView
            inline
            title={title}
            kind={scope.kind}
            seats={seats}
            ghost={ghost}
            canAsk={canWrite}
            answers={answers}
            onSay={(text, to, all) => sayToCouncil(scope, text, to, all, sec)}
            onAdd={() => setUi({ agents: true, agentsTab: "add" })}
            onAbout={(s) => {
              peekAt(null);
              selectSeat(s.id, true);
              setUi({ agentInfo: true });
            }}
            onPanel={() => setUi(ui.agents && ui.agentsTab === "council" ? { agents: false } : { agents: true, agentsTab: "council" })}
            panelOpen={ui.agents && ui.agentsTab === "council"}
          />
        }
        portrait={picture ? <img src={picture} alt={`${model.title}, as last seen`} draggable={false} /> : live ? <NodePreview panel={live} /> : undefined}
        outlets={outlets}
        work={work}
        console={events}
        mcp={canWrite && origin && board ? { all: mcpAddress(origin, board), code: mcpAddress(origin, board, "code") } : null}
        canWrite={canWrite}
        busy={busy}
        onClose={closeNeuron}
        onSubject={openNeuron}
        onGo={go}
        onPull={pull}
        onCsv={csv}
        onRefresh={refresh}
        onGoLive={(id) => {
          allowPagesLive();
          go(id);
        }}
        onTableCsv={tableCsv}
        onCopy={(text, what) => void navigator.clipboard.writeText(text).then(() => toast(`${what} is on the clipboard`, "ok"))}
        onConnect={(codeMode) =>
          void mintAgentToken()
            .then(({ token, mcp }) => navigator.clipboard.writeText(mcpCommand(mcp, board, token, codeMode)))
            .then(() => toast("The command is on the clipboard: paste it in a terminal, then start Claude Code", "ok"))
            .catch((e) => toast(`Couldn't make the command: ${(e as Error).message}`, "bad"))
        }
        onTerminal={ui.role === "admin" ? () => ui.tool !== "terminal" && toggleTool("terminal") : undefined}
        sources={sourceList}
        history={{ state: wireEvents.state, entries: history, why: wireEvents.why, canUndo: undoTick[0] === "1", canRedo: undoTick[1] === "1" }}
        onRevert={revert}
        onRevertTo={revertBack}
        onUndoWire={() => {
          if (activeBoard()?.undoWire()) reread();
        }}
        onRedoWire={() => {
          if (activeBoard()?.redoWire()) reread();
        }}
        onTap={onTap}
        terminal={
          <NeuronTerminal
            node={model.title}
            seats={seats.map((s) => ({ id: s.id, name: s.name }))}
            canAsk={canWrite}
            canShell={ui.role === "admin" && caps.local.terminal}
            onSay={(text, seat) => {
              const to = seat ? seats.filter((s) => s.id === seat.id) : [];
              return sayToCouncil(scope, text, to, false, sec, subject.kind === "grid" ? undefined : subject.id)[0];
            }}
          />
        }
        placing={
          placing ? (
            <Place
              name={placing.name}
              tone={toneOf(placing.type)}
              sections={Object.values(getState().sections).map((x) => ({ id: x.id, name: x.name, c0: x.c0, r0: x.r0, c1: x.c1, r1: x.r1 }))}
              tracks={getState().grid}
              here={sec ?? undefined}
              busy={placingBusy}
              also={
                placing.kind === "outlet" && placing.card && placing.outlet ? (
                  <>
                    <button type="button" className="f-pill" onClick={() => void csv(placing.card!, placing.outlet!, "copy")} data-neuron-csv="copy" data-tip="Every row, as CSV, on the clipboard: no table">
                      Copy CSV
                    </button>
                    <button type="button" className="f-pill" onClick={() => void csv(placing.card!, placing.outlet!, "download")} data-neuron-csv="download" data-tip="Every row, as a .csv file: no table">
                      Download CSV
                    </button>
                  </>
                ) : undefined
              }
              onPlace={(w) => void place(w)}
              onCancel={() => setPlacing(null)}
            />
          ) : undefined
        }
      />
    </div>
  );
}
