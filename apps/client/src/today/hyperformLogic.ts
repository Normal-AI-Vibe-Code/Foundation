/**
 * HyperForm on Today, the pure part: what a row says about where its app is in HyperForm's deploys, the tone
 * of its dot, and when the person's last read is old enough to read again (server: hyperform.ts).
 */

import { agoWords } from "../chat/pingLogic";

export interface AppDeploy {
  project: string;
  service: string;
  status: string | null;
  lastDeploy: string | null;
  deployedAt: number | null;
  access: string | null;
}

export interface HyperFormState {
  connected: boolean;
  server: string;
  readAt: number | null;
  projects: number;
  error: string | null;
}

/** a read older than this is read again when Today opens */
export const STALE_MS = 5 * 60_000;

const BAD = new Set(["failed", "crashed", "canceled", "error"]);
const BUSY = new Set(["queued", "building", "deploying", "pending", "waiting", "starting"]);
const OFF = new Set(["stopped", "sleeping", "idle"]);

/** the dot: a newest deploy that failed is bad, one under way is warn, a live service is ok */
export function deployTone(d: AppDeploy | undefined): "ok" | "warn" | "bad" | undefined {
  if (!d) return undefined;
  const last = d.lastDeploy ?? d.status;
  if (last && BAD.has(last)) return "bad";
  if (last && BUSY.has(last)) return "warn";
  if (d.status && OFF.has(d.status)) return undefined;
  return d.status === "active" || last === "active" ? "ok" : undefined;
}

/** a few words after the row's role: "deployed 2h ago", "last deploy failed yesterday", "building" */
export function deployWords(d: AppDeploy | undefined, now = Date.now()): string {
  if (!d) return "";
  const last = d.lastDeploy ?? d.status;
  const when = d.deployedAt ? ` ${agoWords(d.deployedAt, now)}` : "";
  if (last && BAD.has(last)) return `last deploy ${last}${when}`;
  if (last && BUSY.has(last)) return last;
  if (d.status && OFF.has(d.status)) return d.status;
  return d.deployedAt ? `deployed${when}` : "";
}

/** the line under Today's apps: whose HyperForm, how old, and what went wrong */
export function hyperformLine(h: HyperFormState | undefined, now = Date.now()): string {
  if (!h) return "";
  if (!h.connected) return "Connect HyperForm to list your projects here, with their deploys.";
  if (!h.readAt) return `Reading your projects on ${h.server}…`;
  const read = `${h.projects} ${h.projects === 1 ? "project" : "projects"} on ${h.server}, read ${agoWords(h.readAt, now)}`;
  return h.error ? `${read}. The last try didn't work: ${h.error}` : read;
}

/** read HyperForm again when Today opens? */
export const shouldRead = (h: HyperFormState | undefined, now = Date.now()) => Boolean(h?.connected && (!h.readAt || now - h.readAt > STALE_MS));
