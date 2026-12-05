/**
 * Today — the first thing a person sees: what wants their attention, their
 * goals, and every company app one press away. The Shiba (the agent's face on
 * this page) reads the same thing through the `today` tool, so what it says
 * and what the page shows never disagree.
 *
 * What lands in "Focus" is worked out from what Foundation already knows,
 * never guessed:
 * - asks (Hermes) assigned to the person, overdue first;
 * - `@name` mentions in notes on any board;
 * - design-pipeline stages they own that are active;
 * - files others dropped on boards they work on, and what changed there;
 * - cards and files that match their job (their profile's focus words), from the search index.
 *
 * Company goals are the company's: everyone reads them on Today (and on the
 * Chrome new tab), and anyone who can change the company board sets them. A
 * company goal with an owner is also in that person's focus. They belong to the
 * company board: a change is logged there, and a viewer can't make one.
 *
 * A person's own goals are theirs alone (the goals table). The Airform Data Room will be a
 * second source of goals and projects (SPEC §6 #19: an endpoint there, then
 * `DATAROOM_GOALS_URL` here); until then Today says it isn't connected.
 */

import { randomBytes } from "node:crypto";
import type { UserInfo } from "@foundation/protocol";
import { boardMaps, COMPANY_APPS, noteTextOf, onHyperForm } from "@foundation/protocol";
import { all, db, one, run } from "./db.ts";
import { editBoard, getBoard, listBoards } from "./boards.ts";
import { canWrite } from "./roles.ts";
import { canSeeBoard } from "./members.ts";
import { audit } from "./audit.ts";
import { HttpError } from "./http.ts";
import { logActivity } from "@foundation/protocol";
import { listApps } from "./apps.ts";
import { config } from "./config.ts";
import { chatFocus } from "./chat.ts";
import { hyperformState, lastRead, titleOf, type HyperFormState } from "./hyperform.ts";

db.exec(`
create table if not exists profiles (
  user_id text primary key references users(id) on delete cascade,
  title text not null default '',
  team text not null default '',
  focus text not null default '',
  updated_at integer not null
);
create table if not exists goals (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  title text not null,
  detail text not null default '',
  status text not null default 'active',
  progress real not null default 0,
  due_at integer,
  board_id text,
  object_id text,
  source text not null default 'foundation',
  external_id text,
  created_at integer not null,
  updated_at integer not null
);
create index if not exists goals_user on goals(user_id, status, updated_at);
create table if not exists company_goals (
  id text primary key,
  board_id text not null default 'company',
  title text not null,
  detail text not null default '',
  owner text not null default '',
  status text not null default 'active',
  progress real not null default 0,
  due_at integer,
  object_id text,
  created_by text,
  created_at integer not null,
  updated_at integer not null
);
create index if not exists company_goals_status on company_goals(status, updated_at);
-- super admins (2026-12-03): who sets the company's goals and assigns todos; FOUNDATION_SUPER_ADMIN_EMAILS always are
create table if not exists super_admins (
  email text primary key,
  added_by text,
  added_at integer not null
);
`);
// a person's list holds two kinds (2026-12-03): 'goal' (their own, on their page, maybe linked to a note) and
// 'todo' (one they set themself, or one a super admin assigned them: assigned_by)
for (const col of ["kind text not null default 'goal'", "assigned_by text", "assigned_by_name text"]) {
  try {
    db.exec(`alter table goals add column ${col}`);
  } catch {
    /* there already */
  }
}

// ---------- the company's apps ----------

export interface CompanyApp {
  id: string;
  name: string;
  role: string;
  /** where it opens; null when nobody has told Foundation yet */
  url: string | null;
  repo?: string | null;
  /** a connector Foundation reads live (status on the tile) */
  connector?: string;
  /** a single glyph for the tile */
  glyph: string;
  /** whose sign-in stands in front of it ("hyperform": it opens in Foundation as a page of the server's browser, not a frame) */
  signIn?: "hyperform";
  /** where it is in HyperForm's deploys, from this person's own HyperForm link (hyperform.ts); absent without one */
  deploy?: AppDeploy;
}

export interface AppDeploy {
  project: string;
  service: string;
  status: string | null;
  lastDeploy: string | null;
  deployedAt: number | null;
  access: string | null;
}

/**
 * The vibe-coded apps the company runs (COMPANY_APPS, shared with the Chrome
 * extension), with where each lives on this server: its env variable, else
 * where it is hosted (HyperForm), else the connector's address. An app with
 * none of them shows as "not linked".
 */
export function companyApps(userId?: string): CompanyApp[] {
  const fallback: Record<string, string> = {
    factoryform: config.connectors.factoryform,
    vision: config.connectors.vision,
    dataroom: config.connectors.dataroom,
    creation: "http://localhost:5173",
    foundation: `${config.clientUrl}/#/board`,
  };
  const base: CompanyApp[] = COMPANY_APPS.map((a) => ({
    id: a.id,
    name: a.name,
    role: a.role,
    glyph: a.glyph,
    repo: a.repo ?? null,
    connector: a.connector,
    url: [a.env ?? []].flat().map((k) => process.env[k]).find(Boolean) || a.url || fallback[a.id] || null,
    ...(a.signIn ? { signIn: a.signIn } : {}),
  }));
  // apps people added to the registry (⌘L, the agent) join the shelf after the company's own
  const known = new Set(base.map((a) => a.name.toLowerCase()));
  for (const a of listApps()) {
    if (known.has(a.name.toLowerCase())) {
      const hit = base.find((b) => b.name.toLowerCase() === a.name.toLowerCase())!;
      hit.url ??= a.url;
      hit.repo ??= a.repo;
      continue;
    }
    known.add(a.name.toLowerCase());
    base.push({ id: a.id, name: a.name, role: a.description ?? "", url: a.url, repo: a.repo, glyph: "◳", ...(onHyperForm(a.url) ? { signIn: "hyperform" as const } : {}) });
  }
  return userId ? withHyperForm(base, userId) : base;
}

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).host.toLowerCase() : "";
  } catch {
    return "";
  }
};

/**
 * This person's HyperForm (their own link's last read, hyperform.ts), one row per project: a row whose address
 * one of a project's services serves says where it is in its deploys, and that project adds nothing more (its
 * APIs, dashboards and gateways aren't apps to open: read 2026-11-29, Airform has six services). A project the
 * list doesn't name joins it as one row, after the rows already on HyperForm, by the service that is most likely
 * its page. Without a link, or before a first read, the list is as it was.
 */
function withHyperForm(base: CompanyApp[], userId: string): CompanyApp[] {
  const read = lastRead(userId);
  if (!read) return base;
  const out = [...base];
  let after = out.reduce((n, a, i) => (a.signIn === "hyperform" ? i + 1 : n), 0);
  const deployOf = (h: (typeof read.apps)[number]): AppDeploy => ({ project: h.project, service: h.service, status: h.status, lastDeploy: h.lastDeploy, deployedAt: h.deployedAt, access: h.access });
  const projects = new Map<string, typeof read.apps>();
  for (const h of read.apps) projects.set(h.project, [...(projects.get(h.project) ?? []), h]);
  for (const [project, services] of projects) {
    let matched = false;
    for (const h of services) {
      const hit = out.find((a) => a.url && hostOf(a.url) === hostOf(h.url));
      if (!hit) continue;
      hit.deploy ??= deployOf(h);
      matched = true;
    }
    if (matched) continue;
    const h = pageService(project, services);
    out.splice(after++, 0, {
      id: `hf-${project}`.replace(/[^a-z0-9-]/gi, "-").toLowerCase(),
      name: titleOf(project),
      role: `On HyperForm${h.access === "public" ? " · public" : ""}`,
      glyph: "◇",
      url: h.url,
      repo: null,
      ...(onHyperForm(h.url) ? { signIn: "hyperform" as const } : {}),
      deploy: deployOf(h),
    });
  }
  return out;
}

/** a project's page among its services: one named web, site or app, or after the project, else the first */
function pageService<T extends { project: string; service: string }>(project: string, services: T[]): T {
  const named = (re: RegExp) => services.find((s) => re.test(s.service));
  return named(/^(web|www|site|app|frontend)$/i) ?? services.find((s) => s.service === project) ?? named(/web|site|app|frontend/i) ?? services[0];
}

// ---------- profiles ----------

export interface Profile {
  title: string;
  team: string;
  /** comma-separated words that describe their work: "motors, rim drive, certification" */
  focus: string;
}

export function getProfile(userId: string): Profile {
  return one<Profile>("select title, team, focus from profiles where user_id = ?", userId) ?? { title: "", team: "", focus: "" };
}

export function setProfile(userId: string, p: Partial<Profile>): Profile {
  const cur = getProfile(userId);
  const next = { title: (p.title ?? cur.title).slice(0, 120), team: (p.team ?? cur.team).slice(0, 120), focus: (p.focus ?? cur.focus).slice(0, 400) };
  run(
    "insert into profiles (user_id, title, team, focus, updated_at) values (?, ?, ?, ?, ?) on conflict(user_id) do update set title = excluded.title, team = excluded.team, focus = excluded.focus, updated_at = excluded.updated_at",
    userId, next.title, next.team, next.focus, Date.now(),
  );
  return next;
}

// ---------- goals ----------

export interface Goal {
  id: string;
  title: string;
  detail: string;
  status: "active" | "done" | "dropped";
  progress: number;
  dueAt: number | null;
  board: string | null;
  objectId: string | null;
  source: string;
  /** a goal on their page, or a todo */
  kind: GoalKind;
  /** a todo a super admin gave them: who */
  assignedBy: string | null;
  updatedAt: number;
}
export type GoalKind = "goal" | "todo";

interface GoalRow {
  id: string;
  title: string;
  detail: string;
  status: Goal["status"];
  progress: number;
  due_at: number | null;
  board_id: string | null;
  object_id: string | null;
  source: string;
  kind: GoalKind | null;
  assigned_by_name: string | null;
  updated_at: number;
}
const toGoal = (r: GoalRow): Goal => ({
  id: r.id, title: r.title, detail: r.detail, status: r.status, progress: r.progress, dueAt: r.due_at, board: r.board_id, objectId: r.object_id, source: r.source,
  kind: r.kind === "todo" ? "todo" : "goal", assignedBy: r.assigned_by_name ?? null, updatedAt: r.updated_at,
});

/** a person's goals (kind 'goal', the default) or todos: active ones, and ones finished in the last three days */
export function listGoals(userId: string, includeClosed = false, kind: GoalKind = "goal"): Goal[] {
  return all<GoalRow>(
    `select * from goals where user_id = ? and kind = ? ${includeClosed ? "" : "and (status = 'active' or (status = 'done' and updated_at > ?))"}
      order by case status when 'active' then 0 else 1 end, coalesce(due_at, 9e15), created_at`,
    ...(includeClosed ? [userId, kind] : [userId, kind, Date.now() - 3 * 864e5]),
  ).map(toGoal);
}

export interface GoalInput {
  id?: string;
  title?: string;
  detail?: string;
  status?: Goal["status"];
  progress?: number;
  dueAt?: number | null;
  board?: string | null;
  objectId?: string | null;
  /** for a new one: a goal (the default) or a todo */
  kind?: GoalKind;
}

/** add a goal, or change one of the person's own (an id that isn't theirs is refused) */
export function saveGoal(userId: string, g: GoalInput): Goal {
  const now = Date.now();
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  if (g.id) {
    const cur = one<GoalRow>("select * from goals where id = ? and user_id = ?", g.id, userId);
    if (!cur) throw new Error("no such goal of yours");
    if (cur.source !== "foundation") throw new Error(`that goal comes from ${cur.source}; change it there`);
    const status = g.status ?? (g.progress !== undefined && g.progress >= 1 ? "done" : cur.status);
    run(
      "update goals set title = ?, detail = ?, status = ?, progress = ?, due_at = ?, board_id = ?, object_id = ?, updated_at = ? where id = ?",
      (g.title ?? cur.title).slice(0, 200), (g.detail ?? cur.detail).slice(0, 2000), status,
      clamp(g.progress ?? (status === "done" ? 1 : cur.progress)), g.dueAt === undefined ? cur.due_at : g.dueAt,
      g.board === undefined ? cur.board_id : g.board, g.objectId === undefined ? cur.object_id : g.objectId, now, cur.id,
    );
    return toGoal(one<GoalRow>("select * from goals where id = ?", cur.id)!);
  }
  if (!g.title?.trim()) throw new Error("a goal needs a title");
  const id = `goal_${randomBytes(5).toString("hex")}`;
  run(
    "insert into goals (id, user_id, title, detail, status, progress, due_at, board_id, object_id, source, kind, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'foundation', ?, ?, ?)",
    id, userId, g.title.trim().slice(0, 200), (g.detail ?? "").slice(0, 2000), g.status ?? "active", clamp(g.progress ?? 0),
    g.dueAt ?? null, g.board ?? null, g.objectId ?? null, g.kind === "todo" ? "todo" : "goal", now, now,
  );
  return toGoal(one<GoalRow>("select * from goals where id = ?", id)!);
}

// ---------- super admins ----------

/** the configured ones (FOUNDATION_SUPER_ADMIN_EMAILS) and the ones a super admin added here */
export function superAdmins(): Array<{ email: string; fixed: boolean; addedBy: string | null }> {
  const fixed = config.superAdminEmails.map((email) => ({ email, fixed: true, addedBy: null }));
  const added = all<{ email: string; added_by: string | null }>("select email, added_by from super_admins order by added_at")
    .filter((r) => !config.superAdminEmails.includes(r.email))
    .map((r) => ({ email: r.email, fixed: false, addedBy: r.added_by }));
  return [...fixed, ...added];
}

/** a super admin sets the company's goals and assigns todos to anyone; the person's own session decides it, never a request */
export function isSuperAdmin(user: Pick<UserInfo, "id" | "email">): boolean {
  if (user.id === "agent" || !user.email) return false;
  const email = user.email.trim().toLowerCase();
  return config.superAdminEmails.includes(email) || Boolean(one("select email from super_admins where email = ?", email));
}

function requireSuperAdmin(user: Pick<UserInfo, "id" | "email" | "name">, action: string) {
  if (isSuperAdmin(user)) return;
  audit({ actor_kind: "person", actor_id: user.id, actor_name: user.name, door: "route", action, decision: "refused", reason: "not a super admin" });
  throw new HttpError(403, "Only a super admin can do that. Ask one.");
}

/** add (or with remove, take off) a super admin by email; a configured one is changed in the server's settings only */
export function setSuperAdmin(by: Pick<UserInfo, "id" | "email" | "name">, emailIn: string, remove = false) {
  requireSuperAdmin(by, remove ? "super_admin.remove" : "super_admin.add");
  const email = String(emailIn ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "an email address");
  if (remove) {
    if (config.superAdminEmails.includes(email)) throw new HttpError(400, "That super admin is set in the server's settings (FOUNDATION_SUPER_ADMIN_EMAILS): change it there.");
    if (email === by.email.trim().toLowerCase()) throw new HttpError(400, "Another super admin has to take you off.");
    run("delete from super_admins where email = ?", email);
  } else run("insert into super_admins (email, added_by, added_at) values (?, ?, ?) on conflict(email) do nothing", email, by.name, Date.now());
  // the audit row names the domain only (no email beyond the actor's own)
  audit({ actor_kind: "person", actor_id: by.id, actor_name: by.name, door: "route", action: remove ? "super_admin.remove" : "super_admin.add", target: email.split("@")[1] ?? "", decision: "allowed", approved_by: by.id, result: "ok" });
  return superAdmins();
}

/** who a super admin can give a todo to: everyone who has signed in here */
export function peopleToAssign(): Array<{ id: string; name: string; email: string }> {
  return all<{ id: string; name: string; email: string }>("select id, name, email from users where id != 'agent' order by name collate nocase");
}

/** a super admin gives someone a todo: it's theirs (they tick it off), and it says who gave it */
export function assignTodo(by: Pick<UserInfo, "id" | "email" | "name">, toUserId: string, g: { title?: string; detail?: string; dueAt?: number | null }): Goal {
  requireSuperAdmin(by, "todo.assign");
  if (!one("select id from users where id = ?", toUserId)) throw new HttpError(404, "no such person");
  if (!g.title?.trim()) throw new HttpError(400, "a todo needs a title");
  const now = Date.now();
  const id = `goal_${randomBytes(5).toString("hex")}`;
  run(
    "insert into goals (id, user_id, title, detail, status, progress, due_at, source, kind, assigned_by, assigned_by_name, created_at, updated_at) values (?, ?, ?, ?, 'active', 0, ?, 'foundation', 'todo', ?, ?, ?, ?)",
    id, toUserId, g.title.trim().slice(0, 200), String(g.detail ?? "").slice(0, 2000), typeof g.dueAt === "number" ? g.dueAt : null, by.id, by.name, now, now,
  );
  audit({ actor_kind: "person", actor_id: by.id, actor_name: by.name, door: "route", action: "todo.assign", target: id, decision: "allowed", approved_by: by.id, result: "ok" });
  return toGoal(one<GoalRow>("select * from goals where id = ?", id)!);
}

/** the todos this super admin gave others (open, or done in the last three days), with whose each is */
export function todosAssignedBy(userId: string): Array<Goal & { to: string }> {
  return all<GoalRow & { to_name: string }>(
    `select g.*, u.name as to_name from goals g join users u on u.id = g.user_id
      where g.assigned_by = ? and g.kind = 'todo' and (g.status = 'active' or (g.status = 'done' and g.updated_at > ?))
      order by case g.status when 'active' then 0 else 1 end, g.created_at desc limit 60`,
    userId, Date.now() - 3 * 864e5,
  ).map((r) => ({ ...toGoal(r), to: r.to_name }));
}

/** notes this person can see whose words (or grid's name) match: what a goal can be linked to */
export function notesToLink(user: UserInfo, q: string, limit = 12): Array<{ board: string; boardName: string; objectId: string; title: string }> {
  const want = q.trim().toLowerCase();
  const out: Array<{ board: string; boardName: string; objectId: string; title: string }> = [];
  for (const b of listBoards()) {
    if (b.id === "chat" || !canSeeBoard(user, b.id)) continue;
    const doc = getBoard(b.id).doc;
    for (const o of boardMaps(doc).objects.values()) {
      if (o.kind !== "note") continue;
      const text = noteTextOf(doc, o);
      if (want && !text.toLowerCase().includes(want) && !b.name.toLowerCase().includes(want)) continue;
      const title = (text.split("\n").find((l) => l.trim()) ?? "Untitled note").replace(/^#+\s*/, "").trim().slice(0, 120) || "Untitled note";
      out.push({ board: b.id, boardName: b.name, objectId: o.id, title });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// ---------- the company's goals ----------

/** the board company goals belong to: changing one is a write to it */
export const COMPANY_BOARD = "company";

export interface CompanyGoal {
  id: string;
  title: string;
  detail: string;
  /** who carries it: a name or email, matched like an ask's assignee ("" = everyone) */
  owner: string;
  status: Goal["status"];
  progress: number;
  dueAt: number | null;
  board: string;
  objectId: string | null;
  createdBy: string | null;
  updatedAt: number;
}

interface CompanyGoalRow {
  id: string;
  board_id: string;
  title: string;
  detail: string;
  owner: string;
  status: Goal["status"];
  progress: number;
  due_at: number | null;
  object_id: string | null;
  created_by: string | null;
  updated_at: number;
}
const toCompanyGoal = (r: CompanyGoalRow): CompanyGoal => ({ id: r.id, title: r.title, detail: r.detail, owner: r.owner, status: r.status, progress: r.progress, dueAt: r.due_at, board: r.board_id, objectId: r.object_id, createdBy: r.created_by, updatedAt: r.updated_at });

/** active company goals, and ones finished in the last fortnight (so a win stays in sight a while) */
export function listCompanyGoals(includeClosed = false): CompanyGoal[] {
  return all<CompanyGoalRow>(
    `select * from company_goals ${includeClosed ? "" : "where status = 'active' or (status = 'done' and updated_at > ?)"}
      order by case status when 'active' then 0 else 1 end, coalesce(due_at, 9e15), created_at`,
    ...(includeClosed ? [] : [Date.now() - 14 * 864e5]),
  ).map(toCompanyGoal);
}

export interface CompanyGoalInput extends GoalInput {
  owner?: string;
}

/** whether this person may set the company's goals: a super admin who can change the company board (each change is logged there) */
export const canSetCompanyGoals = (user: Pick<UserInfo, "id" | "email">) => isSuperAdmin(user) && canWrite(user.id, COMPANY_BOARD);

/** add a company goal, or change one; refused for anyone but a super admin */
export function saveCompanyGoal(user: Pick<UserInfo, "id" | "name" | "email">, g: CompanyGoalInput): CompanyGoal {
  if (!canSetCompanyGoals(user)) throw new HttpError(403, "Only a super admin sets the company's goals. Ask one.");
  const now = Date.now();
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  let out: CompanyGoal;
  let said: string;
  if (g.id) {
    const cur = one<CompanyGoalRow>("select * from company_goals where id = ?", g.id);
    if (!cur) throw new HttpError(404, "no such company goal");
    const status = g.status ?? (g.progress !== undefined && g.progress >= 1 ? "done" : cur.status);
    run(
      "update company_goals set title = ?, detail = ?, owner = ?, status = ?, progress = ?, due_at = ?, object_id = ?, updated_at = ? where id = ?",
      (g.title ?? cur.title).trim().slice(0, 200) || cur.title, (g.detail ?? cur.detail).slice(0, 2000), (g.owner ?? cur.owner).trim().slice(0, 200), status,
      clamp(g.progress ?? (status === "done" ? 1 : cur.progress)), g.dueAt === undefined ? cur.due_at : g.dueAt,
      g.objectId === undefined ? cur.object_id : g.objectId, now, cur.id,
    );
    out = toCompanyGoal(one<CompanyGoalRow>("select * from company_goals where id = ?", cur.id)!);
    said = status !== cur.status ? `marked the company goal “${out.title}” ${status}` : `updated the company goal “${out.title}” (${Math.round(out.progress * 100)}%)`;
  } else {
    if (!g.title?.trim()) throw new HttpError(400, "a goal needs a title");
    const id = `cgoal_${randomBytes(5).toString("hex")}`;
    run(
      "insert into company_goals (id, board_id, title, detail, owner, status, progress, due_at, object_id, created_by, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, COMPANY_BOARD, g.title.trim().slice(0, 200), (g.detail ?? "").slice(0, 2000), (g.owner ?? "").trim().slice(0, 200), g.status ?? "active", clamp(g.progress ?? 0),
      g.dueAt ?? null, g.objectId ?? null, user.id, now, now,
    );
    out = toCompanyGoal(one<CompanyGoalRow>("select * from company_goals where id = ?", id)!);
    said = `set a company goal: “${out.title}”${out.owner ? `, carried by ${out.owner}` : ""}`;
  }
  // it's the company board's: the change shows in its activity, like any other write there
  editBoard(COMPANY_BOARD, "today", (doc) => logActivity(doc, { who: user.name, role: "human", text: said, ...(out.objectId ? { objectId: out.objectId } : {}) }));
  return out;
}

// ---------- focus ----------

/** message: ChatForm, a channel with mentions of them, or a DM or group with unread (href `#/chat/chat/<channel>`) */
export type FocusKind = "ask" | "goal" | "mention" | "message" | "stage" | "file" | "changes" | "related";

export interface FocusItem {
  id: string;
  kind: FocusKind;
  title: string;
  /** why it's here, in a few words: "Kai asked you · 2 d overdue" */
  why: string;
  board: string;
  boardName: string;
  objectId?: string;
  /** the section it sits in on the grid (a note's, a stage's): "in Rim drive" */
  sectionId?: string;
  sectionName?: string;
  /** opens the place on the board (or the file); a chat item opens its channel at the message (`#/chat/chat/<channel>[/thread/<root>]/at/<seq>`) */
  href: string;
  at: number;
  tone?: "warn" | "bad" | "agent";
}

const DAY = 864e5;

function ago(at: number, now: number) {
  const s = Math.max(0, (now - at) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < DAY / 1000) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** the ways a person is named in an @mention or an assignee field */
export function handlesOf(user: Pick<UserInfo, "name" | "email">) {
  const first = user.name.trim().split(/\s+/)[0] ?? "";
  const local = user.email.split("@")[0] ?? "";
  return [user.name.trim(), first, user.email, local].map((s) => s.toLowerCase()).filter((s) => s.length >= 2);
}

function names(user: UserInfo, s: string | undefined) {
  if (!s) return false;
  const hs = handlesOf(user);
  return s
    .toLowerCase()
    .split(/[,;&]|\band\b/)
    .map((x) => x.trim())
    .some((x) => hs.includes(x));
}

/** `@Josh`, `@josh.leong`, `@"Josh Leong"`: anywhere a note names the person */
export function mentions(user: UserInfo, text: string) {
  const t = text.toLowerCase();
  return handlesOf(user).some((h) => {
    const i = t.indexOf(`@${h}`);
    if (i < 0) return false;
    const next = t[i + 1 + h.length];
    return next === undefined || !/[a-z0-9_]/.test(next);
  });
}

const link = (board: string, objectId?: string) => `${config.clientUrl}/?board=${encodeURIComponent(board)}${objectId ? `&focus=${encodeURIComponent(objectId)}` : ""}`;

export function focusFor(user: UserInfo, now = Date.now()): FocusItem[] {
  const items: FocusItem[] = [];
  const boards = listBoards();
  const boardName = (id: string) => boards.find((b) => b.id === id)?.name ?? id;

  // asks assigned to them
  const asks = all<{ id: string; board_id: string; panel_id: string | null; assignee: string; kind: string; prompt: string; created_by: string; created_at: number; due_at: number | null }>(
    "select id, board_id, panel_id, assignee, kind, prompt, created_by, created_at, due_at from asks where status = 'open' order by created_at desc limit 400",
  );
  for (const a of asks) {
    if (!names(user, a.assignee)) continue;
    const overdue = a.due_at && a.due_at < now;
    items.push({
      id: `ask:${a.id}`,
      kind: "ask",
      title: a.prompt,
      why: `${a.created_by} asked you${a.kind === "cad_upload" ? " for CAD" : a.kind === "review" ? " to review" : ""} · ${overdue ? `${ago(a.due_at!, now).replace(" ago", "")} overdue` : ago(a.created_at, now)}`,
      board: a.board_id,
      boardName: boardName(a.board_id),
      objectId: a.panel_id ?? undefined,
      href: link(a.board_id, a.panel_id ?? undefined),
      at: a.created_at,
      tone: overdue ? "bad" : "warn",
    });
  }

  // company goals they carry
  for (const g of listCompanyGoals()) {
    if (g.status !== "active" || !names(user, g.owner)) continue;
    const late = g.dueAt !== null && g.dueAt < now;
    items.push({
      id: `goal:${g.id}`,
      kind: "goal",
      title: g.title,
      why: `A company goal you carry · ${Math.round(g.progress * 100)}%${g.dueAt ? ` · ${late ? `${ago(g.dueAt, now).replace(" ago", "")} late` : `due ${new Date(g.dueAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`}` : ""}`,
      board: g.board,
      boardName: boardName(g.board),
      objectId: g.objectId ?? undefined,
      href: link(g.board, g.objectId ?? undefined),
      at: g.updatedAt,
      tone: late ? "bad" : undefined,
    });
  }

  // what's on the boards: mentions, stages they own, what others changed where they work
  for (const b of boards) {
    const doc = getBoard(b.id).doc;
    const m = boardMaps(doc);
    const sectionOf = (id: string | null | undefined) => {
      const sec = id ? m.sections.get(id) : undefined;
      return sec ? { sectionId: sec.id, sectionName: sec.name } : {};
    };
    for (const o of m.objects.values()) {
      if (o.kind === "note") {
        const text = noteTextOf(doc, o);
        if (!mentions(user, text)) continue;
        const line = text.split("\n").find((l) => mentions(user, l)) ?? text;
        items.push({
          id: `mention:${b.id}:${o.id}`,
          kind: "mention",
          title: line.replace(/^#+\s*/, "").trim().slice(0, 160),
          why: `You're tagged in a note on ${b.name}`,
          board: b.id,
          boardName: b.name,
          objectId: o.id,
          ...sectionOf(o.sectionId),
          href: link(b.id, o.id),
          at: o.bornAt ?? b.updated_at,
        });
      } else if (o.kind === "panel" && o.panel === "stage" && o.status === "open" && names(user, o.assignee)) {
        const open = (o.checklist ?? []).filter((c) => !c.done).length;
        items.push({
          id: `stage:${b.id}:${o.id}`,
          kind: "stage",
          title: o.name,
          why: `You own this stage${open ? ` · ${open} to tick` : ""}`,
          board: b.id,
          boardName: b.name,
          objectId: o.id,
          ...sectionOf(o.sectionId),
          href: link(b.id, o.id),
          at: o.bornAt ?? b.updated_at,
          tone: "warn",
        });
      }
    }
    // changes by others since yesterday, on boards the person has worked on in the last fortnight
    const log = m.activity.toArray();
    const me = handlesOf(user);
    const mine = log.some((e) => e.at > now - 14 * DAY && me.includes(e.who.toLowerCase()));
    if (mine) {
      // not what's already listed (Hermes's ask to them is the ask itself)
      const listed = new Set(items.map((i) => i.objectId).filter(Boolean));
      const theirs = log.filter((e) => e.at > now - DAY && !me.includes(e.who.toLowerCase()) && e.role !== "system" && !(e.objectId && listed.has(e.objectId)));
      if (theirs.length) {
        const who = [...new Set(theirs.map((e) => e.who))].slice(0, 3);
        const last = theirs[theirs.length - 1];
        items.push({
          id: `changes:${b.id}`,
          kind: "changes",
          title: `${theirs.length} change${theirs.length === 1 ? "" : "s"} on ${b.name}`,
          why: `${who.join(", ")}${theirs.length > who.length ? " and others" : ""} · latest: ${last.text.slice(0, 80)}`,
          board: b.id,
          boardName: b.name,
          objectId: last.objectId,
          href: link(b.id, last.objectId),
          at: last.at,
          tone: theirs.some((e) => e.role === "agent") ? "agent" : undefined,
        });
      }
      // files others dropped there in the last three days
      const files = all<{ id: string; name: string; uploaded_by: string | null; created_at: number; uname: string | null }>(
        "select f.id, f.name, f.uploaded_by, f.created_at, u.name as uname from files f left join users u on u.id = f.uploaded_by where f.board_id = ? and f.archived_at is null and f.created_at > ? and (f.uploaded_by is null or f.uploaded_by != ?) order by f.created_at desc limit 4",
        b.id, now - 3 * DAY, user.id,
      );
      for (const f of files) {
        const card = [...m.objects.values()].find((o) => o.kind === "panel" && o.fileId === f.id);
        items.push({
          id: `file:${f.id}`,
          kind: "file",
          title: f.name,
          why: `${f.uname ?? "Someone"} added it to ${b.name} · ${ago(f.created_at, now)}`,
          board: b.id,
          boardName: b.name,
          objectId: card?.id,
          href: card ? link(b.id, card.id) : `${config.publicUrl}/files/${f.id}`,
          at: f.created_at,
        });
      }
    }
  }

  // their job: cards and files matching the words on their profile
  const focus = getProfile(user.id)
    .focus.split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);
  const seen = new Set(items.map((i) => i.objectId).filter(Boolean));
  for (const word of focus) {
    const q = word.replace(/["'()*:^]/g, " ").split(/\s+/).filter(Boolean).map((t) => `"${t}"*`).join(" ");
    if (!q) continue;
    const rows = all<{ source: string; ref: string; board_id: string | null; title: string }>(
      "select source, ref, board_id, title from search_fts where search_fts match ? and source in ('board', 'file') order by bm25(search_fts, 0, 0, 0, 4, 1) limit 3",
      q,
    );
    for (const r of rows) {
      if (seen.has(r.ref) || !r.board_id || r.board_id === "chat") continue; // chat uploads are their messages' (chat.ts)
      seen.add(r.ref);
      items.push({
        id: `related:${r.source}:${r.ref}`,
        kind: "related",
        title: r.title || "Untitled",
        why: `Matches “${word}”, from your work`,
        board: r.board_id,
        boardName: boardName(r.board_id),
        objectId: r.source === "board" ? r.ref : undefined,
        href: r.source === "board" ? link(r.board_id, r.ref) : `${config.publicUrl}/files/${r.ref}`,
        at: 0,
      });
      if (items.filter((i) => i.kind === "related").length >= 6) break;
    }
  }

  // ChatForm: mentions of them and unread DMs
  items.push(...chatFocus(user, now));

  const rank: Record<FocusKind, number> = { ask: 0, goal: 1, stage: 2, mention: 3, message: 3, file: 4, changes: 5, related: 6 };
  return items.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.tone === "bad" ? -1 : 0) - (b.tone === "bad" ? -1 : 0) || b.at - a.at).slice(0, 24);
}

// ---------- the whole page ----------

export interface TodayState {
  person: { name: string; email: string; first: string };
  profile: Profile;
  /** the company's goals, the same for everyone */
  company: { goals: CompanyGoal[]; canSet: boolean };
  /** their own goals (their page) */
  goals: Goal[];
  /** their todos: set by them, or assigned by a super admin */
  todos: Goal[];
  /** whether they're a super admin (sets the company's goals, assigns todos) */
  superAdmin: boolean;
  focus: FocusItem[];
  apps: CompanyApp[];
  /** this person's link to HyperForm, and how old its last read is */
  hyperform: HyperFormState;
  sources: { dataroom: { connected: boolean; note: string } };
  at: number;
}

/** a goal linked to a note says which, when the note is still there and on a grid this person can see */
function withLink(user: UserInfo, g: Goal): Goal & { link: { title: string; boardName: string } | null } {
  if (!g.board || !g.objectId || !canSeeBoard(user, g.board)) return { ...g, link: null };
  try {
    const doc = getBoard(g.board).doc;
    const o = boardMaps(doc).objects.get(g.objectId);
    if (!o) return { ...g, link: null };
    const text = o.kind === "note" ? noteTextOf(doc, o) : ((o as { name?: string }).name ?? "");
    const title = (text.split("\n").find((l) => l.trim()) ?? "Untitled note").replace(/^#+\s*/, "").trim().slice(0, 120) || "Untitled note";
    return { ...g, link: { title, boardName: listBoards().find((b) => b.id === g.board)?.name ?? g.board } };
  } catch {
    return { ...g, link: null };
  }
}

export function todayFor(user: UserInfo): TodayState {
  return {
    person: { name: user.name, email: user.email, first: user.name.trim().split(/\s+/)[0] || user.name },
    profile: getProfile(user.id),
    company: { goals: listCompanyGoals(), canSet: canSetCompanyGoals(user) },
    goals: listGoals(user.id).map((g) => withLink(user, g)),
    todos: listGoals(user.id, false, "todo").map((g) => withLink(user, g)),
    superAdmin: isSuperAdmin(user),
    focus: focusFor(user),
    apps: companyApps(user.id),
    hyperform: hyperformState(user.id),
    sources: {
      // not built yet (SPEC §6 #19): say so rather than pretend
      dataroom: { connected: false, note: "The Airform Data Room isn't connected yet: its projects and goals will join yours here" },
    },
    at: Date.now(),
  };
}

/** a short plain-text view of Today for the Shiba's prompt (the tool returns the full JSON) */
export function todayDigest(t: TodayState) {
  const lines = [
    `Person: ${t.person.name} <${t.person.email}>${t.profile.title ? ` · ${t.profile.title}` : ""}${t.profile.team ? ` · ${t.profile.team}` : ""}`,
    t.profile.focus ? `Their work: ${t.profile.focus}` : "Their work: not described yet (they can tell you; save it with set_profile)",
    `Date: ${new Date(t.at).toDateString()}`,
    "",
    `Company goals (${t.company.goals.length}${t.company.canSet ? "; this person is a super admin and can set them" : "; only a super admin sets them"}):`,
    ...t.company.goals.map((g) => `- [${g.id}] ${g.title} · ${g.status} · ${Math.round(g.progress * 100)}%${g.owner ? ` · carried by ${g.owner}` : ""}${g.dueAt ? ` · due ${new Date(g.dueAt).toDateString()}` : ""}${g.detail ? ` — ${g.detail.slice(0, 160)}` : ""}`),
    "",
    `Their own goals (${t.goals.length}):`,
    ...t.goals.map((g) => `- [${g.id}] ${g.title} · ${g.status} · ${Math.round(g.progress * 100)}%${g.dueAt ? ` · due ${new Date(g.dueAt).toDateString()}` : ""}${g.detail ? ` — ${g.detail.slice(0, 160)}` : ""}`),
    "",
    `Their todos (${t.todos.length}):`,
    ...t.todos.map((g) => `- [${g.id}] ${g.title} · ${g.status}${g.assignedBy ? ` · assigned by ${g.assignedBy}` : ""}${g.dueAt ? ` · due ${new Date(g.dueAt).toDateString()}` : ""}`),
    "",
    `Focus today (${t.focus.length}):`,
    ...t.focus.map((f) => `- [${f.id}] (${f.kind}) ${f.title} — ${f.why} · board ${f.boardName}`),
    "",
    `Apps: ${t.apps.map((a) => `${a.name}${a.url ? ` <${a.url}>${a.signIn === "hyperform" ? " (behind HyperForm's sign-in)" : ""}${a.deploy?.lastDeploy ? ` [last deploy ${a.deploy.lastDeploy}]` : ""}` : " (not linked)"}`).join(", ")}`,
    t.sources.dataroom.note,
  ];
  return lines.join("\n");
}
