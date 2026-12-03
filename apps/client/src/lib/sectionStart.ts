/**
 * What a new section starts as (2026-12-02, Josh: "When I add a section it shouldn't default to a table as the
 * primitive, or if I click and drag I should be able to go through a UI of primitives I can make the default").
 * A press on a section's + adds one as the person's default (empty until they choose); a press dragged out of
 * the + opens the picker (components/SectionStartPicker.tsx), where each primitive is a tile with a picture and
 * a sentence, and any of them can be made the default. The default is this person's, on this computer.
 */

import { useSyncExternalStore } from "react";

export type SectionStart = "empty" | "table" | "note" | "map" | "app";

export interface SectionStartKind {
  id: SectionStart;
  title: string;
  /** the roll-over: what the section becomes */
  desc: string;
}

export const SECTION_STARTS: SectionStartKind[] = [
  { id: "empty", title: "Empty", desc: "A blank section. Drop cards, files or apps into it, or add them from its header." },
  { id: "table", title: "Table", desc: "A sheet pinned to the section, filling it edge to edge: rows and columns you and the agents fill in." },
  { id: "note", title: "Note", desc: "A page of writing in the section: headings, lists, links and pictures, edited by everyone at once." },
  { id: "map", title: "Map", desc: "A live map with places pinned on it, fed from the newest table on the grid." },
  { id: "app", title: "App or link", desc: "Opens the command bar to put an app, a site or a link in the new section." },
];

const KEY = "foundation-section-start";
const listeners = new Set<() => void>();

function read(): SectionStart {
  try {
    const v = localStorage.getItem(KEY);
    if (v && SECTION_STARTS.some((k) => k.id === v)) return v as SectionStart;
  } catch {
    /* storage blocked: the default default */
  }
  return "empty";
}

let current: SectionStart = read();

export function sectionStartDefault(): SectionStart {
  return current;
}

export function setSectionStartDefault(kind: SectionStart) {
  if (kind === current) return;
  current = kind;
  try {
    localStorage.setItem(KEY, kind);
  } catch {
    /* kept for this session only */
  }
  for (const l of listeners) l();
}

export function useSectionStartDefault(): SectionStart {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

export function sectionStartKind(id: SectionStart): SectionStartKind {
  return SECTION_STARTS.find((k) => k.id === id) ?? SECTION_STARTS[0];
}
