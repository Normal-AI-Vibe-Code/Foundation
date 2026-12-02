/**
 * Which of a toolbar's tools stay on the bar when it runs out of room, and which
 * fold into its "More" sheet (components/SectionTools.tsx). Pure, so the rule is
 * tested without a browser: the bar is groups of 26 px buttons, 1 px apart, each
 * group padded 2 px a side and ruled off from the one before by a 1 px hairline.
 */

export const TOOL_W = 26;
export const TOOL_GAP = 1;
export const GROUP_PAD = 4;
export const GROUP_RULE = 1;

/** the width of a group holding `n` buttons (an empty group isn't drawn) */
export function groupWidth(n: number): number {
  return n > 0 ? GROUP_PAD + n * TOOL_W + (n - 1) * TOOL_GAP : 0;
}

export interface Foldable {
  group: string;
  /** higher stays on the bar longer */
  keep: number;
}

/** the width the shown tools take, plus the More button when anything is folded */
export function foldedWidth<T extends Foldable>(shown: T[], folded: number): number {
  const counts = new Map<string, number>();
  for (const t of shown) counts.set(t.group, (counts.get(t.group) ?? 0) + 1);
  let w = 0;
  for (const n of counts.values()) w += groupWidth(n) + GROUP_RULE;
  if (folded > 0) w += groupWidth(1) + GROUP_RULE;
  return w;
}

/**
 * Fold the fewest tools that make the bar fit `room` px. The ones that stay keep
 * their order on the bar; the folded ones come back in the same order too.
 */
export function foldTools<T extends Foldable>(tools: T[], room: number): { shown: T[]; folded: T[] } {
  if (foldedWidth(tools, 0) <= room) return { shown: tools, folded: [] };
  // drop the lowest keep first; ties drop from the end of the bar
  const byKeep = tools.map((t, i) => ({ t, i })).sort((a, b) => b.t.keep - a.t.keep || a.i - b.i);
  for (let k = tools.length - 1; k >= 0; k--) {
    const stay = new Set(byKeep.slice(0, k).map((x) => x.t));
    const shown = tools.filter((t) => stay.has(t));
    if (foldedWidth(shown, tools.length - k) <= room || k === 0) {
      return { shown, folded: tools.filter((t) => !stay.has(t)) };
    }
  }
  return { shown: [], folded: tools };
}
