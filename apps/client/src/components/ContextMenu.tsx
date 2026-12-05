import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { NAV_KEYS, layoutMenu, nextLine, nextSpot, type Counts, type LineSpot, type MenuItem, type NavKey, type Spot, type Zone } from "./menuLayout";

/**
 * App-wide right-click menu. Anyone can call openContextMenu(x, y, items);
 * a single ContextMenuView at the app root renders it.
 *
 * A plain list of items is a list. Items that name a `group` make the
 * section's menu (menuLayout.ts): rows across the top, **Add** and **Live** as
 * two columns side by side, and the grid's own actions as a row of icon
 * buttons across the bottom, each naming itself on roll-over (`data-tip`).
 *
 * Keys: the arrows move through it (within a column, across to the other,
 * down to the icon row and along it), Home and End jump, Enter or Space does
 * what has the keyboard, Esc closes.
 */

export type { MenuItem } from "./menuLayout";

/**
 * What a menu is for (2026-12-04, Josh: "There should be another visual indicator below the cursor that you are
 * opening another type of context menu … comes up to the note to telegraph the different context menu, please do
 * that in other places of the interface as well"). The menu says it in a tab across its top, just under the
 * pointer ("Text · Meeting notes", "Section · B2", "Empty cell · C3"); the thing it's for takes a ring that closes
 * in on it while the menu is open; and a ring blooms under the pointer as it opens. Every menu names its scope.
 */
export interface MenuScope {
  /** what kind of thing: "Text", "Note", "Section", "Cell"… */
  kind: string;
  /** which one: its name or its place. A card menu's first heading, when it's the same, moves up into the tab */
  name?: string;
  /** the thing itself, ringed while its menu is open (by default: what was right-clicked) */
  el?: Element | null;
  /** the menu closed and nothing in it was chosen (Esc, a press outside it): put things back as they were */
  onDismiss?: () => void;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  scope?: MenuScope;
  /** counts opens, so the bloom plays again when one menu replaces another */
  n: number;
}

let current: MenuState | null = null;
let opened = 0;
/** an item ran: the close that follows isn't a dismissal */
let acted = false;
const listeners = new Set<() => void>();
const openers = new Set<() => void>();

/** what had the focus when the last press began (window, capture: before the press itself moves it) */
let pressFocus: { el: Element | null; t: number } | null = null;
/**
 * What had the focus before the menu was asked for: a right press on words can put the caret in them on its way to
 * the menu, and a menu closed with nothing chosen puts that back as it was.
 */
export function focusBeforeMenu(): Element | null {
  return pressFocus && performance.now() - pressFocus.t < 1500 ? pressFocus.el : document.activeElement;
}
if (typeof window !== "undefined")
  window.addEventListener("pointerdown", () => void (pressFocus = { el: document.activeElement, t: performance.now() }), true);

/** what was last right-clicked, while its menu is being opened (the scope's ring when it names no element) */
let lastTarget: { el: Element; t: number } | null = null;
if (typeof window !== "undefined")
  window.addEventListener("contextmenu", (e) => {
    if (e.target instanceof Element) lastTarget = { el: e.target, t: performance.now() };
  }, true);

export function openContextMenu(x: number, y: number, items: MenuItem[], scope?: MenuScope) {
  // one menu replacing another: the first is dismissed
  if (current && !acted) current.scope?.onDismiss?.();
  acted = false;
  // named (or named as none: a canvas draws what it's for itself), or else what was just right-clicked
  const el = scope && "el" in scope ? scope.el : lastTarget && performance.now() - lastTarget.t < 100 ? lastTarget.el : null;
  current = { x, y, items, scope: scope ? { ...scope, el } : undefined, n: ++opened };
  for (const fn of openers) fn();
  for (const fn of listeners) fn();
}

export function closeContextMenu() {
  if (!current) return;
  const was = current;
  current = null;
  // the keyboard leaves the menu with it: a button fading out can't still be pressed by the next Enter
  const f = document.activeElement as HTMLElement | null;
  if (f?.closest?.(".context-menu")) f.blur();
  if (!acted) was.scope?.onDismiss?.();
  acted = false;
  for (const fn of listeners) fn();
}

/** told when a menu opens (the grid ends a press that hadn't become a pan: what follows is the menu's) */
export function onContextMenuOpen(fn: () => void): () => void {
  openers.add(fn);
  return () => void openers.delete(fn);
}

/** glyphs the row draws itself (a string icon that tints with the text; an emoji wouldn't take the bad colour) */
function Glyph({ icon }: { icon?: string }) {
  if (icon === "🗑")
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M2.8 4.4h10.4M6.4 4.4V2.9h3.2v1.5M4.2 4.4l.6 8.7h6.4l.6-8.7M6.8 7v3.6M9.2 7v3.6" />
      </svg>
    );
  return <>{icon ?? ""}</>;
}

/** what's inside the menu: the list, or the zones of a grouped one. `onRun` is called before an item acts (the menu closes). */
export function MenuBody({ items, onRun }: { items: MenuItem[]; onRun?: () => void }) {
  const lay = layoutMenu(items);
  const run = (item: MenuItem) => () => {
    acted = true;
    onRun?.();
    item.action?.();
  };
  const cls = (item: MenuItem, base: string) => base + (item.danger ? " danger" : "") + (item.agent ? " is-agent" : "") + (item.disabled ? " disabled" : "") + (item.on ? " is-on" : "");
  const row = (item: MenuItem, i: number, zone: Zone, line?: number) => (
    <button key={i} className={cls(item, "menu-item")} data-zone={zone} data-line={line} data-at={0} disabled={item.disabled} onClick={run(item)}>
      <span className="menu-icon">
        <Glyph icon={item.icon} />
      </span>
      {item.label}
    </button>
  );
  // no words on an icon button: it names itself on roll-over (shell/Tip.tsx), and to a screen reader
  // (one that can't be used stays a live element, so it can still say what it is)
  const iconBtn = (item: MenuItem, i: number, zone: Zone, line?: number, at?: number) => (
    <button
      key={i}
      className={cls(item, "menu-iconbtn") + (item.short ? " is-word" : "") + (item.gap ? " is-gap" : "")}
      data-zone={zone}
      data-line={line}
      data-at={at}
      data-tip={item.label}
      aria-label={item.label}
      aria-pressed={item.on === undefined ? undefined : item.on}
      aria-disabled={item.disabled || undefined}
      onClick={item.disabled ? undefined : run(item)}
    >
      {item.short ?? item.glyph ?? <Glyph icon={item.icon} />}
    </button>
  );

  // a plain list, its rows gathered into lines of buttons; each thing that takes the keyboard knows its line
  const plain = () => {
    const out: React.ReactNode[] = [];
    let line = -1;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.divider) out.push(<div key={i} className="menu-divider" />);
      else if (item.heading)
        out.push(
          <div key={i} className="menu-heading">
            {item.heading}
          </div>,
        );
      else if (item.row) {
        const start = i;
        const strip: MenuItem[] = [];
        while (i < items.length && items[i].row === item.row && !items[i].divider && !items[i].heading) strip.push(items[i++]);
        i--;
        line++;
        const l = line;
        out.push(
          <div key={start} className="menu-strip" role="group">
            {strip.map((it, k) => iconBtn(it, start + k, "top", l, k))}
          </div>,
        );
      } else out.push(row(item, i, "top", ++line));
    }
    return out;
  };

  return (
    <>
        {!lay.grouped ? (
          plain()
        ) : (
          <>
            {lay.top.map((item, i) => row(item, i, "top"))}
            {(lay.add.length > 0 || lay.live.length > 0) && (
              <div className="menu-cols">
                {(["add", "live"] as const).map((g) =>
                  lay[g].length ? (
                    <div key={g} className="menu-col" data-menu-col={g} role="group" aria-label={lay.captions[g]}>
                      <div className="menu-heading">{lay.captions[g]}</div>
                      {lay[g].map((item, i) => row(item, i, g))}
                    </div>
                  ) : null,
                )}
              </div>
            )}
            {lay.grid.length > 0 && (
              <div className="menu-iconrow" role="group" aria-label="This section on the grid">
                {lay.grid.map((item, i) => iconBtn(item, i, "grid"))}
              </div>
            )}
          </>
        )}
    </>
  );
}

/** the tab across a menu's top: what it's for, and which one */
export function MenuScopeTab({ kind, name }: { kind: string; name?: string }) {
  return (
    <div className="menu-scope" aria-label={`${kind}${name ? `: ${name}` : ""}`}>
      <span className="menu-scope-kind">{kind}</span>
      {name && <span className="menu-scope-name">{name}</span>}
    </div>
  );
}

const MARGIN = 12;

export function ContextMenuView() {
  const [menu, setMenu] = useState<MenuState | null>(current);
  const el = useRef<HTMLDivElement>(null);
  /** the column the keyboard was last in: coming back up from the icon row returns to it */
  const lastCol = useRef<"add" | "live">("add");

  useEffect(() => {
    const fn = () => setMenu(current);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    lastCol.current = "add";
    const close = () => closeContextMenu();
    const targets = (zone: Zone) => [...(el.current?.querySelectorAll<HTMLButtonElement>(`button[data-zone="${zone}"]:not(:disabled):not([aria-disabled="true"])`) ?? [])];
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeContextMenu();
        return;
      }
      if (!NAV_KEYS.includes(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
      // the menu has the arrows while it's open (the grid would pan with them)
      e.preventDefault();
      e.stopPropagation();
      const focused0 = document.activeElement as HTMLButtonElement | null;
      if (!layoutMenu(menu.items).grouped) {
        // a plain menu: lines of one (a row) or of several (a line of buttons)
        const usable = targets("top");
        const lines: HTMLButtonElement[][] = [];
        for (const b of usable) (lines[Number(b.dataset.line)] ??= []).push(b);
        const lens = Array.from({ length: lines.length }, (_, r) => lines[r]?.length ?? 0);
        const inMenu = focused0 && el.current?.contains(focused0) && focused0.dataset.line !== undefined;
        const at: LineSpot | null = inMenu ? { r: Number(focused0!.dataset.line), c: Math.max(0, lines[Number(focused0!.dataset.line)]?.indexOf(focused0!) ?? 0) } : null;
        const to = nextLine(lens, at, e.key as NavKey);
        if (to) lines[to.r]?.[to.c]?.focus({ preventScroll: false });
        return;
      }
      const zones: Record<Zone, HTMLButtonElement[]> = { top: targets("top"), add: targets("add"), live: targets("live"), grid: targets("grid") };
      const counts: Counts = { top: zones.top.length, add: zones.add.length, live: zones.live.length, grid: zones.grid.length };
      const focused = document.activeElement as HTMLButtonElement | null;
      const zone = focused && el.current?.contains(focused) ? (focused.dataset.zone as Zone | undefined) : undefined;
      const at: Spot | null = zone ? { zone, i: zones[zone].indexOf(focused!) } : null;
      const to = nextSpot(counts, at && at.i >= 0 ? at : null, e.key as NavKey, lastCol.current);
      if (!to) return;
      if (to.zone === "add" || to.zone === "live") lastCol.current = to.zone;
      zones[to.zone][to.i]?.focus({ preventScroll: false });
    };
    window.addEventListener("wheel", close, { passive: true });
    window.addEventListener("keydown", key, { capture: true });
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("wheel", close);
      window.removeEventListener("keydown", key, { capture: true });
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  // keep the menu inside the window: measured once it's laid out (its size depends on its labels and its columns),
  // before it's painted. offsetWidth/Height are the laid-out size, whatever its entrance is doing to its scale.
  useLayoutEffect(() => {
    const m = el.current;
    if (!menu || !m) return;
    const x = Math.max(MARGIN, Math.min(menu.x, window.innerWidth - m.offsetWidth - MARGIN));
    const y = Math.max(MARGIN, Math.min(menu.y, window.innerHeight - m.offsetHeight - MARGIN));
    m.style.left = `${x}px`;
    m.style.top = `${y}px`;
  }, [menu]);

  // the thing the menu is for wears a ring while it's open
  const scopeEl = menu?.scope?.el;
  useEffect(() => {
    if (!scopeEl) return;
    // an attribute, not a class: the thing re-rendering (words losing the focus to the menu) would drop a class
    scopeEl.setAttribute("data-menu-for", "");
    return () => scopeEl.removeAttribute("data-menu-for");
  }, [scopeEl, menu?.n]);

  const lay = menu ? layoutMenu(menu.items) : null;
  const scope = menu?.scope;
  // a card menu's first heading is its name: with the name in the tab, it isn't said twice
  const items = menu && scope?.name && menu.items[0]?.heading === scope.name ? menu.items.slice(menu.items[1]?.divider ? 2 : 1) : menu?.items;

  return (
    <AnimatePresence>
      {menu && lay && (
        <>
          {/* a press outside closes it and does nothing else: it doesn't take the focus from where it was (the words
              being written stay written in) and it doesn't reach the grid (no pan, no click) */}
          <div
            key="backdrop"
            className="menu-backdrop"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              closeContextMenu();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              closeContextMenu();
            }}
          />
          {/* under the pointer, as it opens: a ring blooms, so a menu is seen to come from this spot */}
          <motion.div
            key={`bloom${menu.n}`}
            className="menu-bloom"
            aria-hidden
            style={{ left: menu.x, top: menu.y }}
            initial={{ scale: 0.35, opacity: 0.9 }}
            animate={{ scale: 1, opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.42, ease: [0.2, 0.8, 0.2, 1] }}
          />
          <motion.div
            key="menu"
            ref={el}
            className={"context-menu" + (lay.grouped ? " is-grouped" : "")}
            role="menu"
            style={{ left: menu.x, top: menu.y }}
            initial={{ opacity: 0, scale: 0.86, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: -4 }}
            transition={{ type: "spring", stiffness: 550, damping: 32 }}
          >
            {scope && <MenuScopeTab kind={scope.kind} name={scope.name} />}
            <MenuBody items={items ?? []} onRun={closeContextMenu} />
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
