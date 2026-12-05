/**
 * What a formula's names mean beyond the tables (2026-12-03, Josh: formulas "can reference other tables and
 * objects within the Foundation Grid"). A table knows its own cells and the other tables; this says the rest,
 * from the board as it stands:
 *
 *   'Meeting notes'!text      a note's words (also !lines, a list, and !words, a count)
 *   BomForm!out               what is on a card's port now, by the port's name (an input reads its wire)
 *   BomForm!out.lines.qty     a path into it; a step into a list is taken for every item, so SUM(...) adds them
 *   BomForm!status            a card's status; !name and !url of any card
 *   Apps!cards                a section's counts: !cards, !tables, !notes
 *
 * A table's name wins over a card's (the workbook asks here only for names that aren't tables). Reading is all
 * this does: nothing here writes the board, and a value that isn't there is #REF in the cell, never a guess.
 */

import { gridField, gridNameIndex, type GridThing, type NameValue } from "@foundation/protocol";
import { workbook, normalizeName, type NameResolver } from "./workbook";
import { getState, inputValue, subscribe, type AppState } from "../state/store";

export { walk } from "@foundation/protocol";

/** every card and section a name could mean, by its normalized name: the first of each name, cards before sections */
const nameIndex = (st: AppState) => gridNameIndex([Object.values(st.panels), Object.values(st.notes), Object.values(st.maps), Object.values(st.media)], Object.values(st.sections));

/** a card or a section as a formula reads it, from the store (the server says the same from the document) */
function thingOf(st: AppState, id: string): GridThing | undefined {
  const note = st.notes[id];
  if (note) return { kind: "note", name: note.name, text: note.text ?? "" };
  const panel = st.panels[id];
  if (panel) {
    return {
      kind: "card",
      name: panel.name,
      status: panel.status,
      url: panel.url,
      ports: panel.ports,
      valueOn: (port) => (port.dir === "out" ? panel.outputs?.[port.id] : inputValue(panel.id, port.id)),
    };
  }
  const other = st.maps[id] ?? st.media[id];
  if (other) return { kind: "other", name: other.name };
  const section = st.sections[id];
  if (section) {
    const within = (group: Record<string, { sectionId: string }>) => Object.values(group).filter((o) => o.sectionId === id).length;
    const tables = within(st.tables);
    const notes = within(st.notes);
    return { kind: "section", name: section.name, tables, notes, cards: tables + notes + within(st.panels) + within(st.maps) + within(st.media) };
  }
  return undefined;
}

function valueOf(st: AppState, id: string, path: string[]): NameValue | undefined {
  const thing = thingOf(st, id);
  return thing ? gridField(thing, path) : undefined;
}

export const gridResolver: NameResolver = {
  lookup(name) {
    const id = nameIndex(getState()).get(normalizeName(name));
    return id ? { id } : null;
  },
  value: (id, path) => valueOf(getState(), id, path),
};

/** what could change a formula that reads beyond the tables, as a signature: names, and what each thing read holds */
function signature(st: AppState): string {
  let out = "";
  for (const [k, id] of nameIndex(st)) out += `${k}=${id};`;
  for (const { source } of workbook.objectDependencies()) {
    const note = st.notes[source];
    const panel = st.panels[source];
    if (note) out += `|${source}:${note.text}`;
    else if (panel) {
      out += `|${source}:${panel.status ?? ""}:${panel.url ?? ""}:`;
      for (const p of panel.ports) out += `${p.name}=${JSON.stringify(p.dir === "out" ? panel.outputs?.[p.id] : inputValue(panel.id, p.id)) ?? ""},`;
    } else if (st.sections[source]) {
      let n = 0;
      for (const g of [st.tables, st.notes, st.panels, st.maps, st.media]) for (const o of Object.values(g)) if (o.sectionId === source) n += g === st.tables ? 1000 : g === st.notes ? 1_000_000 : 1;
      out += `|${source}:${n}`;
    }
  }
  return out;
}

let installed = false;

/**
 * Give the workbook the grid, and keep its outside-reading formulas in step: when the board changes and any
 * formula reads beyond the tables, what they read is compared (at most eight times a second) and they are
 * recomputed only if it differs. A board with no such formula costs one check of a flag per change.
 */
export function installGridRefs() {
  if (installed) return;
  installed = true;
  workbook.setResolver(gridResolver);
  let last = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    timer = null;
    if (!workbook.readsOutside()) {
      last = "";
      return;
    }
    const sig = signature(getState());
    if (sig === last) return;
    last = sig;
    workbook.externalChanged();
    // what the formulas resolved to may have changed what they read: remember the signature as it stands now
    last = signature(getState());
  };
  const schedule = () => {
    if (timer === null && workbook.readsOutside()) timer = setTimeout(check, 120);
  };
  subscribe(schedule);
  // a formula typed that reads outside for the first time: resolve it against the board as it is
  workbook.subscribeAll(schedule);
}
