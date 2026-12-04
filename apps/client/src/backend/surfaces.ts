/**
 * The surfaces that have no flowform-server backend yet. Each is drawn grayed out with the label
 * "To be implemented" (ToBeImplemented.tsx), never deleted: Josh's code for it stays, unrendered,
 * until its backend lands. `milestone` says when it is planned, where that is known (epic #465).
 */

export interface Surface {
  name: string;
  detail: string;
  milestone?: string;
}

export const SURFACES = {
  room: { name: "Editing a room", detail: "Rooms open read-only from flowform-server (M2). Moving, writing and adding cards together arrive with the server's write path.", milestone: "M4" },
  today: { name: "Today", detail: "The Shiba, todos and the company's apps were Josh's server's." },
  chat: { name: "ChatForm", detail: "Channels, direct messages, threads and huddles were Josh's servers'." },
  search: { name: "Search", detail: "Search across grids and connectors was Josh's server's." },
  session: { name: "Agent sessions", detail: "Asking an agent on a grid ran on Josh's server." },
  agents: { name: "Agents and the council", detail: "Agents posted to grids and sections ran on Josh's server." },
  tools: { name: "Tools", detail: "The built-in browser, terminal and machines ran on Josh's server." },
  "settings.agents": { name: "Agent settings", detail: "Agent keys and runtimes were Josh's server's." },
  "settings.avatars": { name: "Avatars", detail: "The avatar studio ran on Josh's server." },
  "settings.plan": { name: "The plan", detail: "The plan grid was one of Josh's server's own grids." },
  "settings.design": { name: "Design language grid", detail: "The design-language grid was one of Josh's server's own grids. The page itself is at #/design." },
  "settings.services": { name: "Services", detail: "Connected services were Josh's server's." },
  "settings.places": { name: "Places", detail: "Places and machines were Josh's server's." },
  "settings.renderer": { name: "Renderer", detail: "Rune's renderer settings were kept by Josh's server." },
} satisfies Record<string, Surface>;

export type SurfaceId = keyof typeof SURFACES;

/** Settings tabs that still work without a server: General (account, appearance) and Releases */
const SETTINGS_LIVE = new Set(["general", "releases"]);

export function settingsSurface(tab: string): SurfaceId | null {
  if (SETTINGS_LIVE.has(tab)) return null;
  const id = `settings.${tab}`;
  return id in SURFACES ? (id as SurfaceId) : "settings.services";
}

/**
 * Making a grid, deck, page or note: flowform-server has no create-room route for the app yet.
 * The buttons stay where Josh put them, grayed out, and say so (`tbiAction`).
 */
export const CREATE_LIVE = false;

/** props for a button whose action has no backend yet: dimmed, labelled, and it does nothing */
export function tbiAction(live: boolean, tip: string) {
  return live ? { "data-tip": tip } : { "aria-disabled": true as const, "data-tbi-off": true, "data-tip": `${tip} · To be implemented` };
}
