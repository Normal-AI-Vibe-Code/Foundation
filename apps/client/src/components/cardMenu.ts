/**
 * A card's right-click menu (2026-11-18, Josh: "You should be able to right click on primitives and get some
 * contextual menus, such as removing an item, minimizing it, showing its inputs and outputs in greater
 * detail"). One menu for every kind of card, built from what the card is: a plain list (ContextMenu.tsx).
 *
 *   the card's name
 *   Frame it · Full screen · Minimize / Restore
 *   Pin to the section / Unpin (a table) · Let it fill the section / Show as a card (an app) · Float / Dock
 *   Inputs and outputs… (anything wired, or with ports: opens them in the right pane)
 *   Open as a tab (an app or a page) · Copy a link to it
 *   Remove
 *
 * A viewer gets the ones that change nothing: frame, full screen, inputs and outputs, copy the link.
 * A table's cells keep their own menu (rows, columns); this one is its header's and every other card's.
 */

import { openNeuron } from "../neuron/open";
import { isHostable, pageInBrowser } from "@foundation/protocol";
import { toggleFullscreen } from "../lib/cardUse";
import { openDetail } from "../lib/detail";
import { openAppTab, openGrid } from "../lib/grids";
import { makeNotePage } from "../notes/noteSync";
import { IS_MAC, keys } from "../lib/keys";
import { canPin, getObject, getState, hostOf, isPanel, objectsInSection, removeObject, requestSnap, setObjectFloat, setObjectFolded, setObjectPinned, setObjectSide, setSectionHost, updatePanel, type AnyObject } from "../state/store";
import { getUi, toast } from "../state/ui";
import { activeBoard } from "../sync/board";
import type { MenuItem } from "./menuLayout";
import { pingAboutCard } from "../chat/ping";

/**
 * Copy, cut and paste of cards, for the menus (lib/cardClipboard.ts fills these in when it binds the keys; it reads
 * this file, so the menus reach it this way round).
 */
export const clipActs: { copy?(id: string, cut: boolean): void; paste?(at?: { x: number; y: number }): void; canPaste?(): boolean } = {};

/** what a card is called in a sentence */
export function kindWord(o: AnyObject): string {
  if (isPanel(o)) return o.panel === "app" ? "app" : o.panel === "link" ? "page" : o.panel === "file" ? "file" : o.panel === "machine" ? "machine" : o.panel;
  if ("cols" in o) return "table";
  if ("sourceTableId" in o) return "map";
  if ("text" in o) return o.line ? "text" : "note";
  if (o.note) return o.media === "audio" ? "voice note" : "video note";
  return o.media === "audio" ? "sound" : o.media === "video" ? "video" : "image";
}

/** a word at the head of a label: "note" → "Note" */
export const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** does this card have anything coming in or going out: ports of its own, or a wire to it */
export function hasWiring(o: AnyObject): boolean {
  if (isPanel(o) && o.ports.length > 0) return true;
  if ("sourceTableId" in o) return true; // a map reads a table
  const st = getState();
  if ("cols" in o) return Object.values(st.maps).some((m) => m.sourceTableId === o.id);
  return Object.values(st.links).some((l) => l.from.panel === o.id || l.to.panel === o.id);
}

/** ask the card's own frame to remove it (it asks first when that would lose something); cards without one go at once */
export const CARD_REMOVE = "foundation:card-remove";
/** remove a card the way its frame does (the menu's Remove, the Delete key); true when it's gone now, false when it asks first */
export function removeCard(id: string): boolean {
  const ev = new CustomEvent(CARD_REMOVE, { detail: { id, handled: false } });
  window.dispatchEvent(ev);
  if (!ev.detail.handled) removeObject(id);
  return !getObject(id);
}

/** the items for one card; `null` when it's gone */
export function cardMenuItems(id: string, at?: { x: number; y: number }): MenuItem[] | null {
  const o = getObject(id);
  if (!o) return null;
  const viewer = getUi().role === "viewer";
  const sec = getState().sections[o.sectionId];
  const hosted = hostOf(o.sectionId)?.id === o.id;
  const word = kindWord(o);
  const items: MenuItem[] = [{ heading: o.name || word }];

  // someone, in ChatForm, about this card (chat/ping.ts): whom I pinged lately, who made it, who's here, who worked here
  items.push({ icon: "@", label: "Ping someone about this…", action: () => pingAboutCard(id, at?.x ?? window.innerWidth / 2 - 150, at?.y ?? 120) });
  items.push({ icon: "◎", label: "Frame it", action: () => requestSnap({ kind: "object", id }) });
  items.push({ icon: "⌬", label: "Neuron view: what flows in and out", action: () => openNeuron({ kind: "card", id }) });
  items.push({ icon: "⤢", label: `Full screen  ${keys("mod+enter")}`, action: () => void toggleFullscreen(id) });
  if (!viewer && !hosted && !o.pinned && !("media" in o))
    items.push(o.folded ? { icon: "▢", label: "Restore", action: () => setObjectFolded(id, false) } : { icon: "▁", label: "Minimize", action: () => setObjectFolded(id, true) });

  if (!viewer) {
    const place: MenuItem[] = [];
    if (canPin(o)) place.push(o.pinned ? { icon: "◱", label: "Unpin: back to a card", action: () => setObjectPinned(id, false) } : { icon: "⊟", label: "Pin to the section: span it", action: () => setObjectPinned(id, true) });
    if (isPanel(o) && isHostable(o.panel) && sec) {
      if (hosted) place.push({ icon: "◱", label: "Show as a card", action: () => setSectionHost(o.sectionId, null) });
      else if (objectsInSection(o.sectionId).length === 1) place.push({ icon: "◳", label: "Let it fill the section", action: () => setSectionHost(o.sectionId, id) });
    }
    if (!hosted && !o.pinned) {
      const side = o.float ? undefined : o.side;
      // docked: in the flow, or at a side of the section, the section's height (store.setObjectSide)
      if (o.float || side) place.push({ icon: "⌗", label: side ? "Dock into the flow" : "Dock into the section", action: () => setObjectSide(id, null) });
      if (side !== "left") place.push({ icon: "◧", label: "Dock to the section's left side", action: () => setObjectSide(id, "left") });
      if (side !== "right") place.push({ icon: "◨", label: "Dock to the section's right side", action: () => setObjectSide(id, "right") });
      if (!o.float) place.push({ icon: "✥", label: "Float freely", action: () => setObjectFloat(id, true) });
    }
    if (place.length) items.push({ divider: true }, ...place);
  }

  // copy, cut and paste: the keys' own (lib/cardClipboard.ts); a viewer copies
  if (clipActs.copy) {
    const clip: MenuItem[] = [{ icon: "⧉", label: `Copy this ${word}  ${keys("mod+C")}`, action: () => clipActs.copy?.(id, false) }];
    if (!viewer) {
      clip.push({ icon: "✂", label: `Cut this ${word}  ${keys("mod+X")}`, action: () => clipActs.copy?.(id, true) });
      clip.push({ icon: "⎘", label: `Paste a copied card here  ${keys("mod+V")}`, disabled: !clipActs.canPaste?.(), action: () => clipActs.paste?.(at) });
    }
    items.push({ divider: true }, ...clip);
  }

  const more: MenuItem[] = [];
  // a note as a page of its own (docs/notes.md): a grid's note becomes one, a card showing one opens it
  if ("text" in o && !("media" in o)) {
    const ref = (o as { ref?: string }).ref;
    if (ref) more.push({ icon: "▤", label: "Open the page", action: () => openGrid(ref) });
    else if (!viewer)
      more.push({
        icon: "▤",
        label: "Make it a page (in Notes)",
        action: () => {
          const board = activeBoard()?.boardId;
          if (!board) return;
          void makeNotePage(board, id).then((r) => (typeof r === "string" ? toast(r, "bad") : toast(`“${o.name}” is a page in Notes now: the card shows it, and an edit in either place shows in both`, "ok")));
        },
      });
  }
  if (hasWiring(o)) more.push({ icon: "⇄", label: "Inputs and outputs…", action: () => openDetail({ kind: "ports", title: `${o.name}: inputs and outputs`, id }) });
  if (isPanel(o) && o.url && (o.panel === "app" || o.panel === "link") && !viewer)
    more.push({
      icon: "◈",
      label: "Open as a tab",
      action: () => void openAppTab({ url: o.url, name: o.name }).then((err) => err && toast(err, "bad")),
    });
  // a site that shows blank in a frame (it refuses framing, or its sign-in doesn't reach a frame) runs in the built-in browser instead
  if (isPanel(o) && o.url && (o.panel === "app" || o.panel === "link") && !o.fromMachine && !viewer)
    more.push(
      pageInBrowser(o)
        ? { icon: "▭", label: "Show it in a frame", action: () => updatePanel(id, { via: "frame" }) }
        : { icon: "◉", label: "Show it in the real browser", action: () => updatePanel(id, { via: "browser", panel: "app" }) },
    );
  more.push({
    icon: "⌁",
    label: "Copy a link to it",
    action: () => {
      const url = new URL(window.location.href);
      url.hash = "";
      url.search = "";
      url.searchParams.set("board", activeBoard()?.boardId ?? "company");
      url.searchParams.set("focus", id);
      void navigator.clipboard.writeText(url.toString()).then(
        () => toast("Link copied", "ok"),
        () => toast("The browser wouldn't copy it", "warn"),
      );
    },
  });
  items.push({ divider: true }, ...more);

  if (!viewer) items.push({ divider: true }, { icon: "🗑", label: `Remove this ${word}  ${keys(IS_MAC ? "⌫" : "Del")}`, danger: true, action: () => void removeCard(id) });
  return items;
}
