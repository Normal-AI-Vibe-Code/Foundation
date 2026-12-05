/**
 * A card's input and output, where its data channels meet it (2026-12-03, Josh: channels "shown more clearly if
 * you roll over one of the outputs or inputs, to show the data flowing through the grid").
 *
 * A table, a map and a note have no port pills, and their channels now rest under the sections. So where a
 * channel meets the card (level with its header: the left edge takes, the right edge gives) there is a nub,
 * only when something is connected on that side. The pointer on it (or keyboard focus) lights that side's
 * channels on both wire layers, wherever on the grid they run, and says what flows: each card it reads or feeds
 * and how (a formula, a map's rows, a wire).
 */

import { memo, useSyncExternalStore } from "react";
import { workbook } from "../engine/workbook";
import { dataChannels } from "../shell/channels";
import { getState, subscribe } from "../state/store";
import { cardHover, holdWhileInside, setCardHover } from "../shell/portHover";

export interface Channel {
  /** the card at the other end (or a section, for a formula that reads one) */
  other: string;
  how: "formula" | "map" | "wire";
  label?: string;
}

/** every channel into and out of a card, from the one list (shell/channels.ts): formulas, map bindings and wires */
export function channelsOf(id: string): { in: Channel[]; out: Channel[] } {
  const into: Channel[] = [];
  const out: Channel[] = [];
  for (const c of dataChannels()) {
    const label = c.how === "wire" ? c.label : undefined;
    if (c.to === id) into.push({ other: c.from, how: c.how, label });
    if (c.from === id) out.push({ other: c.to, how: c.how, label });
  }
  return { in: into, out };
}

const nameOf = (id: string) => {
  const st = getState();
  return (st.tables[id] ?? st.maps[id] ?? st.notes[id] ?? st.panels[id] ?? st.media[id] ?? st.sections[id] ?? st.allSections[id])?.name ?? "a card that's gone";
};

const HOW = { formula: "by formula", map: "as pins", wire: "by wire" } as const;

/** "Reads Parts, Target by formula · Feed by wire": short enough for a tip, grouped by how it flows */
export function sayChannels(dir: "in" | "out", list: Channel[]): string {
  const groups: string[] = [];
  for (const how of ["formula", "map", "wire"] as const) {
    const names = [...new Set(list.filter((c) => c.how === how).map((c) => nameOf(c.other)))];
    if (names.length) groups.push(`${names.join(", ")} ${HOW[how]}`);
  }
  return `${dir === "in" ? "Reads" : "Feeds"} ${groups.join(" · ")}`;
}

const subscribeBoth = (fn: () => void) => {
  const a = subscribe(fn);
  const b = workbook.subscribeAll(fn);
  return () => {
    a();
    b();
  };
};

/** tone by what flows there: a formula's green unless only wires or a map's rows meet that side */
const toneOf = (list: Channel[]) => (list.some((c) => c.how === "formula") ? "var(--color-wire-formula)" : list.some((c) => c.how === "map") ? "var(--color-wire)" : "var(--viz-3)");

export const ChannelNubs = memo(function ChannelNubs({ id }: { id: string }) {
  // which sides have something, and what, as a string: a drag, a keystroke or a recalculation renders nothing
  const sig = useSyncExternalStore(subscribeBoth, () => {
    const c = channelsOf(id);
    const say = (l: Channel[]) => l.map((x) => `${x.other}:${x.how}:${x.label ?? ""}:${nameOf(x.other)}`).join(",");
    return `${say(c.in)}|${say(c.out)}`;
  });
  if (sig === "|") return null;
  const c = channelsOf(id);
  return (
    <>
      {(["in", "out"] as const).map((dir) => {
        const list = c[dir];
        if (!list.length) return null;
        const say = sayChannels(dir, list);
        return (
          <button
            key={dir}
            type="button"
            className={`nub nub-${dir}`}
            data-nub={dir}
            data-card={id}
            style={{ ["--wire-tone" as string]: toneOf(list) }}
            aria-label={say}
            data-tip={say}
            // held while the pointer is inside the nub: its lifted wire's end comes over it (portHover.tsx)
            onPointerEnter={(e) => {
              const mine = () => cardHover()?.id === id && cardHover()?.dir === dir;
              if (mine()) return;
              setCardHover({ id, dir });
              holdWhileInside(e.currentTarget, mine, () => setCardHover(null));
            }}
            onFocus={() => setCardHover({ id, dir })}
            onBlur={() => cardHover()?.id === id && setCardHover(null)}
            // a nub is looked at, not pressed: a press on it must not pick the card up
            onPointerDown={(e) => e.stopPropagation()}
          />
        );
      })}
    </>
  );
});
