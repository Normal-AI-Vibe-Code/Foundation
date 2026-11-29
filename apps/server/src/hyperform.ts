/**
 * HyperForm's projects in Foundation (plan: hyperform-projects): a person links their HyperForm account,
 * read only, and Today's apps come from what HyperForm hosts for them, with where each is in its deploys.
 *
 * How (learned from HyperForm's own docs, 2026-11-29: llms.txt, /docs/mcp.md and the published tool source):
 * the hosted MCP server at `<dock>/mcp` takes the standard MCP authorization, with scopes `read` and `write`.
 * Foundation asks for `read` (mcplink.ts), and calls only:
 *  - `list_projects`: the projects the person can see (`{ name, id, kind, environment, orgId }`);
 *  - `list_environments` { project }: production's services, each with `status`, `access`, `url`, `urls`;
 *  - `list_deployments` { project, service }: the newest deployment first, for when it was deployed.
 * The last two answer inside an "untrusted" envelope: the text is written by repositories' owners and
 * projects' managers. It is read as data: only short strings and https addresses are taken from it.
 *
 * Per person: a token acts as its account and sees what that person can see, so each person's Today shows
 * their own HyperForm, and nobody's link reads for anyone else. A person without a link sees the hand-kept
 * list (packages/protocol/src/apps.ts), as before.
 *
 * Reading happens when a person's Today asks (POST /api/hyperform/refresh), never on a timer and never from
 * an agent's run: the last read is kept, so Today answers at once and says how old it is.
 *
 * Not here yet: a machine certificate so the server can read an app's page without a person's browser
 * session (the card's second half).
 */

import { HYPERFORM_URL } from "@foundation/protocol";
import { db, one, run } from "./db.ts";
import { HttpError } from "./http.ts";
import { makeMcpLink } from "./mcplink.ts";

export const SCOPE = "read";
export const READ_TOOLS = new Set(["list_projects", "list_environments", "list_deployments"]);

export const hyperformBase = () => (process.env.HYPERFORM_URL?.trim() || HYPERFORM_URL).replace(/\/$/, "");

export const link = makeMcpLink({
  id: "hyperform",
  name: "HyperForm",
  base: hyperformBase,
  scope: SCOPE,
  readTools: READ_TOOLS,
  where: "Settings → Services",
});

db.exec(`create table if not exists hyperform_reads (
  user_id text primary key, apps text not null, projects integer not null, read_at integer not null, error text
)`);

/** one address HyperForm serves for a person, and where it is in its deploys */
export interface HyperFormApp {
  project: string;
  service: string;
  url: string;
  /** the service's state as HyperForm says it ("active", "failed", "stopped" …), or null */
  status: string | null;
  /** who may reach it: public, members, project */
  access: string | null;
  /** when its newest deployment was made, or null when HyperForm didn't say */
  deployedAt: number | null;
  /** that deployment's own state ("active", "failed", "building" …) */
  lastDeploy: string | null;
}

export interface HyperFormRead {
  apps: HyperFormApp[];
  projects: number;
  readAt: number;
  error: string | null;
}

// ---------- reading HyperForm's answers as data ----------

/** the JSON in a tool's answer: plain, or inside HyperForm's untrusted envelope (`<untrusted-…>` … `</untrusted-…>`) */
export function answerJson(text: string): unknown {
  const fenced = /<(untrusted-[0-9a-f]+)>\n?([\s\S]*?)\n?<\/\1>/.exec(text);
  const body = (fenced ? fenced[2] : text).trim();
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

const str = (v: unknown, max = 80): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const word = (v: unknown): string | null => {
  const s = str(v, 24);
  return s && /^[a-z][a-z_-]*$/i.test(s) ? s.toLowerCase() : null;
};
const httpsUrl = (v: unknown): string | null => {
  const s = str(v, 300);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
};
const when = (v: unknown): number | null => {
  if (typeof v === "number" && v > 1e12 && v < 1e14) return v;
  if (typeof v === "number" && v > 1e9 && v < 1e11) return v * 1000;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
};

/** the projects to look at: production ones (an environment is a fork of one), by name */
export function projectsOf(answer: unknown): string[] {
  if (!Array.isArray(answer)) return [];
  const out: string[] = [];
  for (const p of answer) {
    if (!p || typeof p !== "object") continue;
    const r = p as Record<string, unknown>;
    const name = str(r.name);
    const env = str(r.environment) ?? "production";
    if (name && env === "production" && !out.includes(name)) out.push(name);
  }
  return out;
}

/** production's services that have a public address */
export function servicesOf(project: string, answer: unknown): HyperFormApp[] {
  const prod = answer && typeof answer === "object" ? (answer as Record<string, unknown>).production : null;
  const services = prod && typeof prod === "object" ? (prod as Record<string, unknown>).services : null;
  if (!Array.isArray(services)) return [];
  const out: HyperFormApp[] = [];
  for (const s of services) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const name = str(r.name);
    const url = httpsUrl(r.url) ?? (Array.isArray(r.urls) ? r.urls.map(httpsUrl).find(Boolean) ?? null : null);
    if (!name || !url) continue;
    out.push({ project, service: name, url, status: word(r.status), access: word(r.access), deployedAt: null, lastDeploy: null });
  }
  return out;
}

/** the newest deployment's time and state (newest first, as HyperForm lists them) */
export function newestDeploy(answer: unknown): { at: number | null; status: string | null } {
  const list = Array.isArray(answer) ? answer : answer && typeof answer === "object" ? (answer as Record<string, unknown>).deployments : null;
  const d = Array.isArray(list) ? list[0] : null;
  if (!d || typeof d !== "object") return { at: null, status: null };
  const r = d as Record<string, unknown>;
  return { at: when(r.finishedAt) ?? when(r.createdAt) ?? when(r.updatedAt) ?? when(r.startedAt), status: word(r.status) };
}

// ---------- reading, as a person ----------

const MAX_PROJECTS = 40;

async function tool(userId: string, name: string, args: Record<string, unknown> = {}) {
  const r = await link.call(userId, name, args);
  if (r.isError) throw new HttpError(502, `HyperForm's ${name} failed: ${r.text.slice(0, 160)}`);
  return r.structured ?? answerJson(r.text);
}

/** a few at a time, so twenty projects don't open twenty sessions at once */
async function eachLimited<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (i < xs.length) await fn(xs[i++]);
  }));
}

const inFlight = new Map<string, Promise<HyperFormRead>>();

/** read this person's HyperForm now (one read at a time per person) and keep it */
export function readHyperForm(userId: string): Promise<HyperFormRead> {
  let p = inFlight.get(userId);
  if (p) return p;
  p = (async () => {
    try {
      const projects = projectsOf(await tool(userId, "list_projects")).slice(0, MAX_PROJECTS);
      const apps: HyperFormApp[] = [];
      await eachLimited(projects, 4, async (project) => {
        const services = servicesOf(project, await tool(userId, "list_environments", { project }).catch(() => null));
        for (const s of services) {
          const d = newestDeploy(await tool(userId, "list_deployments", { project, service: s.service }).catch(() => null));
          s.deployedAt = d.at;
          s.lastDeploy = d.status;
        }
        apps.push(...services);
      });
      apps.sort((a, b) => a.project.localeCompare(b.project) || a.service.localeCompare(b.service));
      const read: HyperFormRead = { apps, projects: projects.length, readAt: Date.now(), error: null };
      run(
        "insert or replace into hyperform_reads (user_id, apps, projects, read_at, error) values (?, ?, ?, ?, null)",
        userId, JSON.stringify(apps), read.projects, read.readAt,
      );
      return read;
    } catch (e) {
      const message = e instanceof HttpError ? e.message : "HyperForm couldn't be read just now";
      if (!(e instanceof HttpError)) console.error("hyperform read:", (e as Error).message);
      // the last good read stays; the error is told beside it
      if (link.linkStatus(userId).connected) run("update hyperform_reads set error = ? where user_id = ?", message, userId);
      throw e;
    } finally {
      inFlight.delete(userId);
    }
  })();
  inFlight.set(userId, p);
  return p;
}

/** the last read kept for this person, or null (never read, or not linked) */
export function lastRead(userId: string): HyperFormRead | null {
  if (!link.linkStatus(userId).connected) return null;
  const row = one<{ apps: string; projects: number; read_at: number; error: string | null }>("select apps, projects, read_at, error from hyperform_reads where user_id = ?", userId);
  if (!row) return null;
  let apps: HyperFormApp[] = [];
  try {
    apps = JSON.parse(row.apps) as HyperFormApp[];
  } catch { /* a row from another version: as good as unread */ }
  return { apps, projects: row.projects, readAt: row.read_at, error: row.error };
}

/** what Today says about the link: connected, when it was read, and what went wrong */
export interface HyperFormState {
  connected: boolean;
  server: string;
  readAt: number | null;
  projects: number;
  error: string | null;
}

export function hyperformState(userId: string): HyperFormState {
  const s = link.linkStatus(userId);
  const r = s.connected ? lastRead(userId) : null;
  return { connected: s.connected, server: s.server, readAt: r?.readAt ?? null, projects: r?.projects ?? 0, error: r?.error ?? null };
}

/** disconnect: revoke at HyperForm, forget the tokens and the last read */
export async function unlinkHyperForm(userId: string) {
  await link.unlink(userId);
  run("delete from hyperform_reads where user_id = ?", userId);
}

/** "gnatt-chart" → "Gnatt Chart": a project's name as a row's title */
export function titleOf(project: string) {
  return project.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || project;
}
