/**
 * ChatForm on flowform-server: the adapter behind ChatForm's own seam (chat/server.ts `chatApi` and
 * `openChatSocket`). ChatForm keeps calling the routes of a chat server of its own (`/api/chat/*`, the `/chat`
 * socket); here each one becomes a flowform-server messaging call made from Rust (`flowform_chat_call`, allow-listed
 * in src-tauri/src/flowform/chat.rs, with the session the page never sees), and its answer is mapped back
 * (mapping.ts). The socket is `/ws/me`, opened from Rust; its events become ChatForm's. Routes with no
 * flowform-server operation answer "To be implemented", and the features list (`/auth/config`) tells ChatForm to
 * gray out what they'd offer. The plan and what maps: docs/messages/gap-map.md.
 *
 * What a server has beyond the base comes from `GET /me/messaging/capabilities` (404 on older servers: nothing):
 * `edit` and `delete` (`PATCH` / `DELETE /me/conversations/:c/messages/:m`, author only, a `message_updated` event),
 * `history_after` (an exact `after=<sequence>` cursor for catch-up). Typing has no server side yet.
 */
import type { ChatChannelView, ChatEvent, ChatMessage, ChatPage, ChatParty } from "@foundation/protocol";
import { ApiError, BackendError, NotImplementedError } from "../errors";
import { report } from "../gates";
import { call, openChannel } from "../native";
import { currentServer } from "../targets";
import { directory, handlesToNames, messageIdFor, partyOf, previewText, readContact, readConversation, readMessage, toChannel, toMessage, withReaction, type Directory, type FfContact, type FfConversation, type FfMember, type FfMessage } from "./mapping";
import { reactionName } from "./reactions";
import { BODY_MAX_CHARS, bodyLength, markdownToBody } from "./richText";

/**
 * Writing from this app: sending, reacting, read marks, starting, joining and leaving conversations, members, topics,
 * archiving. A build with `VITE_CHAT_READ_ONLY=1` is the read-only preview (2026-12-03: reading real messages from
 * Tauri first, where nothing this app does may move them, not even an unread count in Electron); the write routes then
 * answer "To be implemented" and ChatForm grays out what would call them.
 */
export const CHAT_WRITES = (import.meta.env?.VITE_CHAT_READ_ONLY as string | undefined) !== "1";

/** what ChatForm may offer on flowform-server today ("exact": anything not listed is grayed out) */
export const READ_FEATURES = ["exact", "channels", "direct", "threads"];
export const WRITE_FEATURES = ["write", "reactions", "members", "topics", "archive"];
/** what a server can add by saying so (its capabilities); edit, delete and typing are writes */
const OPTIONAL = new Set(["edit", "delete", "typing", "search", "files", "unread-from"]);
const OPTIONAL_WRITES = new Set(["edit", "delete", "typing", "files", "unread-from"]);

let writes = CHAT_WRITES;
/** tests: writing on or off */
export function setChatWrites(on: boolean) {
  writes = on;
}

/** the server's limits, said before a send rather than after */
export const FILES_MAX = 10;

// ---------------------------------------------------------------- state

interface Answer {
  status: number;
  body: unknown;
}

const st = {
  me: null as { id: string; name: string; email: string; color: string; role: "admin" | "member" | "viewer" } | null,
  dir: directory("", []) as Directory,
  /** messages this window has seen, by id: for reactions, edits and the conversation a message is in */
  messages: new Map<string, FfMessage>(),
  /** my sends in flight: message id → ChatForm's request id (the socket's echo settles the pending row) */
  sending: new Map<string, string>(),
  /** what the server says it has beyond the base (its capabilities' `features`) */
  extra: new Set<string>(),
  /** conversations, as last read (unread counts, kinds) */
  conversations: new Map<string, FfConversation>(),
};

const MESSAGES_KEPT = 5000;

function keep(m: FfMessage) {
  st.messages.delete(m.message_id);
  st.messages.set(m.message_id, m);
  if (st.messages.size > MESSAGES_KEPT) st.messages.delete(st.messages.keys().next().value!);
}

/** tests: everything forgotten */
export function resetChatAdapter() {
  st.me = null;
  st.dir = directory("", []);
  st.messages.clear();
  st.sending.clear();
  st.extra.clear();
  st.conversations.clear();
  probed = null;
}

export function features(): string[] {
  return [...READ_FEATURES, ...(writes ? WRITE_FEATURES : []), ...[...st.extra].filter((f) => OPTIONAL.has(f) && (writes || !OPTIONAL_WRITES.has(f)))];
}

/** the routes that write; in the read-only preview none leave this page */
function writing(what: string) {
  if (!writes) throw new NotImplementedError(what);
}

const has = (f: string) => st.extra.has(f);

let probed: Promise<string[]> | null = null;
/** the features, once the server has been asked (`/me/messaging/capabilities`; a server without it has none extra) */
export function probeFeatures(): Promise<string[]> {
  probed ??= ff<{ features?: unknown }>("GET", "/me/messaging/capabilities").then(
    (r) => {
      st.extra = new Set(Array.isArray(r.body.features) ? r.body.features.filter((f): f is string => typeof f === "string") : []);
      return features();
    },
    (e) => {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
        st.extra = new Set();
        return features();
      }
      probed = null;
      return features();
    },
  );
  return probed;
}

// ---------------------------------------------------------------- calls

const server = () => currentServer();

async function ff<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  let a: Answer;
  try {
    a = await call<Answer>(server(), "flowform_chat_call", { server: server(), call: { method, path, ...(body !== undefined ? { body } : {}) } });
  } catch (e) {
    throw e instanceof BackendError ? report(e) : e;
  }
  if (a.status >= 200 && a.status < 300) return { status: a.status, body: a.body as T };
  throw new ApiError(a.status, words(a.status, a.body));
}

/** flowform-server's refusal, as a sentence */
function words(status: number, body: unknown): string {
  const said = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error.trim() : typeof body === "string" ? body.trim() : "";
  if (status === 404) return said && !/^not found$/i.test(said) ? said : "That conversation isn't there, or you're not in it.";
  if (status === 403) return said || "You can't do that in this conversation.";
  if (status === 409) return said || "This conversation is archived: it can be read, not written to.";
  return said || `flowform-server refused (${status}).`;
}

const enc = encodeURIComponent;
const conv = (id: string) => `/me/conversations/${enc(id)}`;

/** a line in the app's chat.log (counts and reasons, never content); best effort */
export function diag(line: string) {
  try {
    void call(server(), "flowform_chat_log", { line }).catch(() => undefined);
  } catch {
    /* no desktop backend */
  }
}

/** one of the server's conversations, read as Electron reads it (mapping.ts `readConversation`), or a refusal */
function conversationOf(raw: unknown, where: string): FfConversation {
  const c = readConversation(raw, st.me?.id);
  if (typeof c === "string") {
    diag(`${where}: a conversation couldn't be read (${c})`);
    throw new ApiError(502, `flowform-server sent a conversation this app can't read (${c}).`);
  }
  return c;
}

/** who I am (the shell's session) and who I can talk to (the contact list), once per list load */
async function loadPeople(): Promise<ChatParty[]> {
  const [{ session }, contacts] = await Promise.all([
    import("../index"),
    // the people list is a nicety (names for mentions, new conversations): without it, the conversations still come
    ff<unknown>("GET", "/me/message-contacts").then(
      (r) => (Array.isArray(r.body) ? r.body.map(readContact).filter((c): c is FfContact => !!c) : (diag(`contacts: not a list (${typeof r.body})`), [])),
      (e: Error) => (diag(`contacts: ${e instanceof ApiError ? e.status : "error"} ${e.message.slice(0, 120)}`), [] as FfContact[]),
    ),
  ]);
  const me = await session();
  if (!me) throw new ApiError(401, "You're signed out.");
  st.me = { id: me.id, name: me.name, email: me.email, color: me.color, role: me.role };
  const meParty: ChatParty = { kind: "person", id: me.id, name: me.name, color: me.color };
  const people = [meParty, ...contacts.map(partyOf)];
  st.dir = directory(me.id, people);
  return people;
}

function view(c: FfConversation, members?: FfMember[]): ChatChannelView {
  st.conversations.set(c.conversation_id, c);
  if (c.last_message) keep(c.last_message);
  return toChannel(c, st.dir, members);
}

async function channelView(id: string): Promise<ChatChannelView> {
  const c = conversationOf((await ff<unknown>("GET", conv(id))).body, "conversation");
  // a private channel's members come with it (open channels send a count: chat.ts)
  const members = c.kind === "channel" && c.visibility === "private" && c.joined ? await allMembers(id).catch(() => undefined) : undefined;
  return view(c, members);
}

async function allMembers(id: string): Promise<FfMember[]> {
  const out: FfMember[] = [];
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const r: { members: FfMember[]; next_after: string | null } = (await ff<{ members: FfMember[]; next_after: string | null }>("GET", `${conv(id)}/members?limit=100${after ? `&after=${enc(after)}` : ""}`)).body;
    out.push(...r.members);
    if (!r.next_after) break;
    after = r.next_after;
  }
  return out;
}

const msg = (m: FfMessage): ChatMessage => {
  keep(m);
  return toMessage(m, st.dir);
};

/** a message the server sent, read with Electron's defaults; null (and a log line) when it can't be */
function readMsg(raw: unknown, where: string): FfMessage | null {
  const m = readMessage(raw);
  if (!m) diag(`${where}: a message couldn't be read`);
  return m;
}

type FfPage = { messages: FfMessage[]; next_before?: number | null; next_after?: number | null };

function page(raw: unknown, forward = false): ChatPage {
  const r = (raw && typeof raw === "object" ? raw : {}) as FfPage;
  if (!Array.isArray(r.messages)) {
    diag(`page: no messages list (${raw === null ? "null" : typeof raw})`);
    throw new ApiError(502, "flowform-server sent a page of messages this app can't read.");
  }
  const messages = r.messages.map((m) => readMsg(m, "page")).filter((m): m is FfMessage => !!m);
  // a forward page (after=) is older-first and has older ones behind it
  return { messages: messages.map(msg), before: forward || r.next_before != null, after: r.next_after != null };
}

/** the conversation a message is in (from what this window has seen) */
function messageOf(id: string): FfMessage {
  const m = st.messages.get(id);
  if (!m) throw new ApiError(404, "That message isn't loaded here any more. Open the conversation again.");
  return m;
}

/**
 * The conversation list, asked for as Electron asks (`kind=dm`, then `kind=channel`: every flowform-server with
 * messaging answers those), each conversation read with Electron's defaults; one that can't be read is left out and
 * counted in chat.log, never the whole list.
 */
async function loadList() {
  const people = await loadPeople();
  const seen = new Set<string>();
  const out: ChatChannelView[] = [];
  const counts: string[] = [];
  const skipped: Record<string, number> = {};
  for (const kind of ["dm", "channel"]) {
    const body = (await ff<unknown>("GET", `/me/conversations?kind=${kind}`)).body;
    if (!Array.isArray(body)) {
      diag(`list: kind=${kind} answered ${body === null ? "null" : typeof body}, not a list`);
      throw new ApiError(502, `flowform-server's conversation list (${kind}) isn't a list this app can read.`);
    }
    counts.push(`${kind} ${body.length}`);
    for (const raw of body) {
      const c = readConversation(raw, st.me?.id);
      if (typeof c === "string") {
        skipped[c] = (skipped[c] ?? 0) + 1;
        continue;
      }
      if (seen.has(c.conversation_id)) continue;
      seen.add(c.conversation_id);
      // someone the contact list didn't name (it failed, or they left): named from the conversation
      for (const u of [...c.members.map((m) => m.user), ...(c.other_user ? [c.other_user] : [])]) {
        if (u.display_name && !st.dir.people.has(u.user_id)) {
          const p = partyOf(u);
          st.dir.people.set(p.id, p);
          people.push(p);
        }
      }
      out.push(view(c));
    }
  }
  const left = Object.entries(skipped).map(([why, n]) => `${n} ${why}`);
  const shown = { dm: out.filter((c) => c.kind === "dm").length, group: out.filter((c) => c.kind === "group").length, channels: out.filter((c) => c.kind === "open" || c.kind === "private").length, member: out.filter((c) => c.me).length };
  diag(`list: from server ${counts.join(", ")} -> shown ${out.length} (dm ${shown.dm}, group ${shown.group}, channel ${shown.channels}; member of ${shown.member}), people ${people.length}${left.length ? `, left out: ${left.join(", ")}` : ""}`);
  return { channels: out, people, agents: [], online: [] };
}

// ---------------------------------------------------------------- the routes

type Init = { method?: string; json?: unknown };
type Body = Record<string, unknown>;
type Handler = (p: string[], q: URLSearchParams, json: Body) => Promise<unknown>;

const ROUTES: [method: string, pattern: RegExp, handler: Handler][] = [
  ["GET", /^\/api\/me$/, async () => {
    if (!st.me) await loadPeople();
    return { user: st.me };
  }],
  ["GET", /^\/auth\/config$/, async () => ({ google: false, devLogin: false, app: false, features: features(), server: server() })],

  // the list
  ["GET", /^\/api\/chat$/, async () => {
    try {
      return await loadList();
    } catch (e) {
      diag(`list failed: ${e instanceof ApiError ? e.status : (e as Error)?.name} ${(e as Error)?.message?.slice(0, 160)}`);
      throw e;
    }
  }],

  // channels, dms and groups
  ["GET", /^\/api\/chat\/channels\/([^/]+)$/, async (p) => ({ channel: await channelView(p[1]) })],
  ["POST", /^\/api\/chat\/channels$/, async (_p, _q, j) => {
    writing("starting a conversation");
    const kind = String(j.kind ?? "");
    const ids = Array.isArray(j.members) ? (j.members as unknown[]).map(String).filter((id) => id !== st.me?.id) : [];
    let body: Body;
    if (kind === "dm") {
      if (ids.length !== 1) throw new ApiError(400, "A direct message is with one person.");
      body = { kind: "direct", recipient_user_id: ids[0] };
    } else if (kind === "group") {
      if (ids.length < 2) throw new ApiError(400, "A group needs at least two other people.");
      if (ids.length > 8) throw new ApiError(400, "A group holds at most nine people, you included.");
      body = { kind: "group_dm", member_user_ids: ids, ...(j.name ? { name: String(j.name) } : {}) };
    } else if (kind === "open" || kind === "private") {
      body = { kind: "channel", name: String(j.name ?? ""), description: String(j.topic ?? j.purpose ?? ""), visibility: kind === "private" ? "private" : "public" };
    } else throw new NotImplementedError(`a ${kind || "new"} conversation`);
    const c = conversationOf((await ff<unknown>("POST", "/me/conversations", body)).body, "create");
    // a new channel's invitees (the server makes it with me alone)
    if (kind === "open" || kind === "private") for (const id of ids) await ff("POST", `${conv(c.conversation_id)}/members`, { user_id: id }).catch(() => undefined);
    return { channel: ids.length && (kind === "open" || kind === "private") ? await channelView(c.conversation_id) : view(c) };
  }],
  ["POST", /^\/api\/chat\/channels\/([^/]+)$/, async (p, _q, j) => {
    writing("changing a conversation");
    const patch: Body = {};
    if (typeof j.name === "string") patch.name = j.name;
    if (typeof j.topic === "string") patch.description = j.topic;
    if (!Object.keys(patch).length) throw new NotImplementedError("starring and notification levels");
    return { channel: view(conversationOf((await ff<unknown>("PATCH", conv(p[1]), patch)).body, "update")) };
  }],
  ["POST", /^\/api\/chat\/channels\/([^/]+)\/join$/, async (p) => {
    writing("joining");
    return { channel: view(conversationOf((await ff<unknown>("POST", `${conv(p[1])}/join`)).body, "join")) };
  }],
  ["POST", /^\/api\/chat\/channels\/([^/]+)\/leave$/, async (p) => {
    writing("leaving");
    await ff("POST", `${conv(p[1])}/leave`);
    return { channel: await channelView(p[1]).catch(() => ({ id: p[1] })) };
  }],
  ["POST", /^\/api\/chat\/channels\/([^/]+)\/members$/, async (p, _q, j) => {
    writing("changing members");
    for (const id of (Array.isArray(j.add) ? j.add : []) as string[]) await ff("POST", `${conv(p[1])}/members`, { user_id: String(id) });
    for (const id of (Array.isArray(j.remove) ? j.remove : []) as string[]) await ff("DELETE", `${conv(p[1])}/members/${enc(String(id))}`);
    return { channel: await channelView(p[1]) };
  }],
  ["POST", /^\/api\/chat\/channels\/([^/]+)\/archive$/, async (p) => {
    writing("archiving");
    await ff("POST", `${conv(p[1])}/archive`);
    return { ok: true };
  }],

  // pages of messages
  ["GET", /^\/api\/chat\/channels\/([^/]+)\/messages$/, async (p, q) => {
    const limit = Math.max(1, Math.min(100, Number(q.get("limit")) || 50));
    const root = q.get("root");
    if (root) return page((await ff<unknown>("GET", `${conv(p[1])}/messages/${enc(root)}/thread?limit=100`)).body);
    const before = Number(q.get("before"));
    if (before > 0) return page((await ff<unknown>("GET", `${conv(p[1])}/messages?before=${before}&limit=${limit}`)).body);
    // catch-up (`since`) and reading forward (`after`): exact on a server with the after cursor; otherwise the newest
    // page, which is what catch-up wants unless more than a page was missed. `around` (jump to a message) is newest.
    const from = Math.floor(Number(q.get("since") ?? q.get("after")));
    if (from > 0 && has("history_after")) return page((await ff<unknown>("GET", `${conv(p[1])}/messages?after=${from}&limit=${q.has("since") ? 100 : limit}`)).body, true);
    return page((await ff<unknown>("GET", `${conv(p[1])}/messages?limit=${q.has("since") ? 100 : limit}`)).body);
  }],

  // writing
  ["POST", /^\/api\/chat\/channels\/([^/]+)\/messages$/, async (p, _q, j) => {
    writing("sending");
    if (Array.isArray(j.files) && j.files.length) throw new NotImplementedError("attachments");
    const body = markdownToBody(handlesToNames(String(j.text ?? ""), st.dir));
    if (!body) throw new ApiError(400, "There's nothing to send.");
    if (bodyLength(body) > BODY_MAX_CHARS) throw new ApiError(400, `That's longer than flowform-server takes (${BODY_MAX_CHARS.toLocaleString("en")} characters, formatting included). Split it in two.`);
    const id = messageIdFor(typeof j.request_id === "string" ? j.request_id : undefined);
    if (typeof j.request_id === "string") st.sending.set(id, j.request_id);
    try {
      const m = readMsg((await ff<unknown>("POST", `${conv(p[1])}/messages`, { message_id: id, body, ...(j.root ? { thread_root_message_id: String(j.root) } : {}) })).body, "send");
      if (!m) throw new ApiError(502, "Sent, but flowform-server's answer couldn't be read. It shows when the conversation reloads.");
      return { message: msg(m) };
    } finally {
      // the echo may come after the answer: keep the pairing a little longer
      const t = setTimeout(() => st.sending.delete(id), 30_000);
      (t as { unref?: () => void }).unref?.();
    }
  }],
  ["POST", /^\/api\/chat\/messages\/([^/]+)$/, async (p, _q, j) => {
    writing("editing a message");
    if (!has("edit")) throw new NotImplementedError("editing a message");
    const m = messageOf(p[1]);
    const body = markdownToBody(handlesToNames(String(j.text ?? ""), st.dir));
    if (bodyLength(body) > BODY_MAX_CHARS) throw new ApiError(400, `That's longer than flowform-server takes (${BODY_MAX_CHARS} characters).`);
    const edited = readMsg((await ff<unknown>("PATCH", `${conv(m.conversation_id)}/messages/${enc(m.message_id)}`, { body })).body, "edit");
    if (!edited) throw new ApiError(502, "Edited, but flowform-server's answer couldn't be read. It shows when the conversation reloads.");
    return { message: msg(edited) };
  }],
  ["DELETE", /^\/api\/chat\/messages\/([^/]+)$/, async (p) => {
    writing("removing a message");
    if (!has("delete")) throw new NotImplementedError("removing a message");
    const m = messageOf(p[1]);
    // the server keeps the row as a tombstone and answers with it
    const tomb = readMsg((await ff<unknown>("DELETE", `${conv(m.conversation_id)}/messages/${enc(m.message_id)}`)).body, "delete");
    if (tomb) msg(tomb);
    return { ok: true };
  }],
  ["POST", /^\/api\/chat\/messages\/([^/]+)\/react$/, async (p, _q, j) => {
    writing("reacting");
    const m = messageOf(p[1]);
    const name = reactionName(String(j.emoji ?? ""));
    if (!name) throw new ApiError(400, "flowform-server doesn't take that emoji as a reaction. Pick one from the list.");
    const on = j.on !== false;
    await ff(on ? "PUT" : "DELETE", `${conv(m.conversation_id)}/messages/${enc(m.message_id)}/reactions/${enc(name)}`);
    const next = withReaction(st.messages.get(m.message_id) ?? m, name, st.me?.id ?? "", on);
    return { message: msg(next) };
  }],
  ["POST", /^\/api\/chat\/channels\/([^/]+)\/read$/, async (p, _q, j) => {
    // the preview marks read on this page only: the server's mark (and so Electron's unread counts) doesn't move
    if (!writes) return { ok: true };
    const seq = Math.floor(Number(j.seq));
    if (seq > 0) await ff("POST", `${conv(p[1])}/read`, { through_sequence: seq });
    return { ok: true };
  }],
];

function route(path: string, method: string): { handler: Handler; params: string[]; query: URLSearchParams } | null {
  const [p, qs = ""] = path.split("?");
  for (const [m, re, handler] of ROUTES) {
    if (m !== method) continue;
    const params = re.exec(p);
    if (params) return { handler, params: [...params].map((x) => decodeURIComponent(x ?? "")), query: new URLSearchParams(qs) };
  }
  return null;
}

/** a ChatForm route, answered by flowform-server (or "To be implemented") */
export async function chatRequest<T>(path: string, init: Init = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const r = route(path, method);
  if (!r) throw new NotImplementedError(path);
  return (await r.handler(r.params, r.query, (init.json ?? {}) as Body)) as T;
}

/** whether a ChatForm route maps to flowform-server */
export function chatImplemented(path: string, method = "GET"): boolean {
  return !!route(path, method.toUpperCase());
}

// ---------------------------------------------------------------- the socket

type Frame = { type: string; [k: string]: unknown };

/**
 * `/ws/me` as the WebSocket ChatForm's store expects (`readyState`, `onopen`, `onmessage`, `onclose`, `send`,
 * `close`). The Rust side holds the socket; this turns its frames into ChatForm's events, in order, numbered (`rev`)
 * from a `hello` on each connection. The connection is ChatForm's to keep: when it drops (or the server is in
 * maintenance) this closes, and ChatForm's own backoff opens a new one, whose `hello` makes it catch up (the server
 * keeps no backlog).
 */
export class FlowformChatSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private rev = 0;
  private chain: Promise<void> = Promise.resolve();

  async start() {
    await openChannel(server(), "flowform_chat_open", { server: server() }, (raw) => this.frame(raw));
  }

  private frame(raw: unknown) {
    if (this.readyState === 3) return;
    let f: Frame;
    try {
      f = (typeof raw === "string" ? JSON.parse(raw) : raw) as Frame;
    } catch {
      return;
    }
    if (!f || typeof f.type !== "string") return;
    // in order: an event that needs a fetch (a conversation's new state) holds the ones after it
    this.chain = this.chain.then(() => this.take(f)).catch(() => undefined);
  }

  private emit(ev: Record<string, unknown>) {
    if (this.readyState !== 1) return;
    this.onmessage?.({ data: JSON.stringify({ ...ev, rev: this.rev++ }) });
  }

  private async take(f: Frame) {
    if (f.type === "_status") {
      const status = String(f.status);
      if (status === "live") {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({});
        this.rev = 0;
        this.emit({ t: "hello", you: st.me?.id ?? "", at: Date.now() });
        return;
      }
      if (status === "connecting") return;
      // anything else ends this connection (ChatForm reconnects); a gate goes to the shell
      if (f.gate && typeof f.gate === "object") report(new BackendError(f.gate as never, server()));
      this.end();
      return;
    }
    const cid = String(f.conversation_id ?? "");
    switch (f.type) {
      case "message_created": {
        const m = readMsg(f.message, "socket message_created");
        if (!m) return;
        this.emit({ t: "message", message: msg(m), ...(st.sending.has(m.message_id) ? { requestId: st.sending.get(m.message_id) } : {}) });
        return;
      }
      case "message_updated": {
        const m = readMsg(f.message, "socket message_updated");
        if (m) this.emit({ t: "message-changed", message: msg(m) });
        return;
      }
      case "reaction_changed": {
        const was = st.messages.get(String(f.message_id));
        if (!was) return;
        this.emit({ t: "message-changed", message: msg(withReaction(was, String(f.emoji_name), String(f.user_id), !!f.active)) });
        return;
      }
      case "conversation_created":
      case "conversation_updated":
      case "conversation_archived": {
        if (!cid) return;
        try {
          const { me: _me, unread: _unread, ...channel } = await channelView(cid);
          this.emit({ t: "channel", channel });
        } catch {
          /* not mine to see (any more) */
        }
        return;
      }
      case "conversation_membership_changed": {
        const id = String(f.user_id ?? "");
        const party = st.dir.people.get(id) ?? { kind: "person", id, name: "Someone" };
        this.emit({ t: "member", channel: cid, party, joined: !!f.joined });
        return;
      }
      case "conversation_read":
        this.emit({ t: "read", channel: cid, readSeq: Number(f.through_sequence) || 0, mentions: 0 });
        return;
      case "typing": {
        const id = String(f.user_id ?? "");
        if (id === st.me?.id) return;
        const party = st.dir.people.get(id);
        if (party) this.emit({ t: "typing", channel: cid, root: (f.thread_root_message_id as string | null) ?? null, party });
        return;
      }
    }
  }

  private end() {
    if (this.readyState === 3) return;
    const was = this.readyState;
    this.readyState = 3;
    void call(server(), "flowform_chat_close").catch(() => undefined);
    if (was !== 3) this.onclose?.({});
  }

  send(data: string) {
    if (this.readyState !== 1) return;
    let say: { t?: string; channel?: string; root?: string | null };
    try {
      say = JSON.parse(data) as typeof say;
    } catch {
      return;
    }
    // ChatForm's keepalive is Rust's (a WebSocket ping); typing goes only to a server that has it
    if (say.t === "typing" && writes && has("typing") && say.channel) {
      void call(server(), "flowform_chat_send", { frame: { type: "typing", conversation_id: say.channel, thread_root_message_id: say.root ?? null } }).catch(() => undefined);
    }
  }

  close() {
    this.end();
  }
}

/** ChatForm's `/chat` socket, on flowform-server */
export async function openFlowformChatSocket(): Promise<WebSocket> {
  const sock = new FlowformChatSocket();
  await sock.start();
  return sock as unknown as WebSocket;
}

/** the list row's words for a message (exported for the bell and tests) */
export { previewText };
/** ChatEvent, as this adapter makes them (tests) */
export type { ChatEvent };
