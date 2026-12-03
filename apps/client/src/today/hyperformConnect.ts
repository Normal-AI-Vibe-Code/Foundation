/**
 * Connecting a person's HyperForm, read only: the server makes the approval address (HyperForm's own page,
 * where the person picks Read only), the browser goes there (the system browser in the desktop app), and
 * this waits until the server has the link. Today and Settings → Services both use it.
 */

import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../lib/api";
import type { HyperFormState } from "./hyperformLogic";

const inDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** resolves true once connected, false when the wait ran out (ten minutes, as the server allows) or `alive()` turned false */
export async function connectHyperForm(alive: () => boolean = () => true): Promise<boolean> {
  // open the tab inside the press (a tab opened after an await is a blocked pop-up)
  const tab = inDesktop ? null : window.open("", "_blank");
  if (!inDesktop && !tab) throw new Error("Your browser blocked HyperForm's page. Allow pop-ups for Foundation and press Connect again.");
  try {
    const { url } = await api<{ url: string }>("/api/hyperform/link", { method: "POST" });
    if (tab) tab.location.href = url;
    else await openUrl(url);
  } catch (e) {
    tab?.close();
    throw e;
  }
  const until = Date.now() + 10 * 60_000;
  while (alive() && Date.now() < until) {
    await new Promise((ok) => setTimeout(ok, 1500));
    const s = await api<HyperFormState>("/api/hyperform").catch(() => null);
    if (s?.connected) return true;
  }
  return false;
}

export const disconnectHyperForm = () => api("/api/hyperform/unlink", { method: "POST" });
