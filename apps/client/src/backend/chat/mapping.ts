/**
 * flowform-server's messaging answers in the shapes ChatForm draws (packages/protocol `chat.ts`), and back. Pure,
 * so it's tested on its own (test/chat-flowform.test.ts). What maps and what doesn't: docs/messages/gap-map.md §1.
 *
 *  - Conversations: `direct` → a dm, `group_dm` → a group, `channel` → an open or a private channel.
 *  - Sequences: flowform-server numbers every message on the server once (not per conversation). They still
 *    order a conversation and mark how far it was read, so ChatForm's `seq` is the server's `sequence`; the unread
 *    count is the server's `unread_count`, not a difference of sequences (chat/model.ts counts on from it).
 *  - Times: seconds there, milliseconds here.
 *  - Bodies: rich JSON from Electron becomes markdown (richText.ts); `@Display Name` mentions become ChatForm's
 *    `@handle` (and back on the way out), so a mention made in either app is one in the other.
 *  - Reactions: the server's 100 names (reactions.ts), by user id; ChatForm keeps the emoji, by name.
 */
import { chatHandle, chatMentionHandles, type ChatChannelKind, type ChatChannelView, type ChatFile, type ChatMessage, type ChatParty } from "@foundation/protocol";
import { colorOf } from "../mapping";
import { reactionGlyph } from "./reactions";
import { bodyPlainText, bodyToMarkdown } from "./richText";

// ---------------------------------------------------------------- flowform-server's shapes

/** `ContactResp` */
export interface FfContact {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  /** "person", or a system account's kind ("foundation") */
  kind: string;
}

export interface FfMember {
  user: FfContact;
  role: "owner" | "manager" | "member" | string;
  joined_at: number;
}

export interface FfReaction {
  emoji_name: string;
  user_ids: string[];
}

/** `MessageFileResp` */
export interface FfAttachment {
  file_id: string;
  revision_id: string;
  display_name: string;
  kind: string;
  mime_type: string | null;
  size_bytes: number;
  deleted: boolean;
}

/** `MessageResp` (`edited_at` / `deleted_at` once the server has edit and delete) */
export interface FfMessage {
  message_id: string;
  conversation_id: string;
  sender_user_id: string;
  body: string;
  sequence: number;
  created_at: number;
  thread_root_message_id: string | null;
  thread_reply_count: number;
  reactions: FfReaction[];
  attachments: FfAttachment[];
  foundation?: { state?: string; interaction?: { kind: string; question?: string; options?: unknown[] } } | null;
  edited_at?: number | null;
  deleted_at?: number | null;
}

/** `ConversationResp` (version 2) */
export interface FfConversation {
  conversation_id: string;
  kind: "direct" | "group_dm" | "channel" | string;
  name: string | null;
  description: string | null;
  visibility: "public" | "private" | null;
  members: FfMember[];
  member_count: number;
  my_role: string | null;
  other_user?: FfContact;
  joined: boolean;
  archived_at: number | null;
  last_message: FfMessage | null;
  unread_count: number;
  created_at: number;
}

// ---------------------------------------------------------------- what the server sent, read as Electron reads it

/*
 * Servers differ in what they send (an older one leaves out `kind`, `members`, `joined`, `reactions`, …). These read
 * an answer with flowform-desktop's own defaults (`main/workspace/messages.ts`, its zod wire schemas): a missing
 * field takes Electron's default, never "not a member" or "no kind". What can't be read at all (no id, an unknown
 * kind) is left out and counted, one conversation at a time, never the whole list.
 */

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown): string | null => (typeof x === "string" ? x : null);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const SERVER_ID = /^[A-Za-z0-9_:-]{1,128}$/;
const id = (x: unknown): string | null => (typeof x === "string" && SERVER_ID.test(x) ? x : null);

export const CONVERSATION_KINDS = ["direct", "group_dm", "channel"] as const;

export function readContact(x: unknown): FfContact | null {
  if (!isObj(x)) return null;
  const user_id = str(x.user_id);
  if (!user_id) return null;
  return { user_id, display_name: str(x.display_name) ?? "", avatar_url: str(x.avatar_url), kind: str(x.kind) ?? "person" };
}

function readMember(x: unknown): FfMember | null {
  if (!isObj(x)) return null;
  const user = readContact(x.user);
  if (!user) return null;
  return { user, role: str(x.role) ?? "member", joined_at: num(x.joined_at) ?? 0 };
}

export function readMessage(x: unknown): FfMessage | null {
  if (!isObj(x)) return null;
  const message_id = id(x.message_id);
  const conversation_id = id(x.conversation_id);
  const sequence = num(x.sequence);
  if (!message_id || !conversation_id || sequence == null) return null;
  const reactions = Array.isArray(x.reactions)
    ? x.reactions.flatMap((r) => (isObj(r) && typeof r.emoji_name === "string" && Array.isArray(r.user_ids) ? [{ emoji_name: r.emoji_name, user_ids: r.user_ids.filter((u): u is string => typeof u === "string") }] : []))
    : [];
  const attachments = Array.isArray(x.attachments)
    ? x.attachments.flatMap((a) =>
        isObj(a) && typeof a.file_id === "string"
          ? [{ file_id: a.file_id, revision_id: str(a.revision_id) ?? "", display_name: str(a.display_name) ?? "a file", kind: str(a.kind) ?? "file", mime_type: str(a.mime_type), size_bytes: num(a.size_bytes) ?? 0, deleted: a.deleted === true }]
          : [],
      )
    : [];
  return {
    message_id,
    conversation_id,
    sender_user_id: str(x.sender_user_id) ?? "",
    body: str(x.body) ?? "",
    sequence,
    created_at: num(x.created_at) ?? 0,
    thread_root_message_id: id(x.thread_root_message_id),
    thread_reply_count: num(x.thread_reply_count) ?? 0,
    reactions,
    attachments,
    foundation: isObj(x.foundation) ? (x.foundation as FfMessage["foundation"]) : null,
    edited_at: num(x.edited_at),
    deleted_at: num(x.deleted_at),
  };
}

/** why a conversation was left out, for the diagnostic log (never its content) */
export type Unread = "not an object" | "no id" | `unknown kind ${string}`;

export function readConversation(x: unknown, meId = ""): FfConversation | Unread {
  if (!isObj(x)) return "not an object";
  const conversation_id = id(x.conversation_id);
  if (!conversation_id) return "no id";
  const kind = x.kind == null ? "direct" : str(x.kind);
  if (!kind || !(CONVERSATION_KINDS as readonly string[]).includes(kind)) return `unknown kind ${String(x.kind).slice(0, 24)}`;
  const other = readContact(x.other_user);
  let members = Array.isArray(x.members) ? x.members.map(readMember).filter((m): m is FfMember => !!m) : [];
  // an older server sends a direct conversation's other person only
  if (!members.length && kind === "direct" && other) {
    members = [...(meId && meId !== other.user_id ? [{ user: { user_id: meId, display_name: "", avatar_url: null, kind: "person" }, role: "member", joined_at: 0 }] : []), { user: other, role: "member", joined_at: 0 }];
  }
  const visibility = x.visibility === "public" || x.visibility === "private" ? x.visibility : null;
  return {
    conversation_id,
    kind,
    name: str(x.name),
    description: str(x.description),
    visibility,
    members,
    member_count: num(x.member_count) ?? members.length,
    my_role: str(x.my_role),
    ...(other ? { other_user: other } : {}),
    joined: x.joined !== false,
    archived_at: num(x.archived_at),
    last_message: readMessage(x.last_message),
    unread_count: Math.max(0, num(x.unread_count) ?? 0),
    created_at: num(x.created_at) ?? 0,
  };
}

// ---------------------------------------------------------------- who's who

/** the people this window knows (the contact list and me), for names, handles and mentions */
export interface Directory {
  meId: string;
  people: Map<string, ChatParty>;
}

export function partyOf(c: FfContact): ChatParty {
  // Flowform's own assistant ("foundation") is drawn as a person: a plain dm (its answer buttons are Flowform's for now)
  return { kind: "person", id: c.user_id, name: c.display_name || "Someone", color: colorOf(c.user_id), ...(c.avatar_url ? { avatar: c.avatar_url } : {}) };
}

export function directory(meId: string, people: Iterable<ChatParty>): Directory {
  const map = new Map<string, ChatParty>();
  for (const p of people) map.set(p.id, p);
  return { meId, people: map };
}

function whoIs(dir: Directory, id: string): ChatParty {
  return dir.people.get(id) ?? { kind: "person", id, name: "Someone", color: colorOf(id) };
}

/**
 * The names a message may mention someone by, longest first (Electron's `mentionNames`): each full display name,
 * and a first name when only one person in view has it.
 */
function mentionNames(dir: Directory): { name: string; party: ChatParty }[] {
  const people = [...dir.people.values()];
  const out = people.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), party: p }));
  const first = (n: string) => n.split(/\s+/).find(Boolean) ?? "";
  for (const p of people) {
    const f = first(p.name.trim());
    if (f && f.length < p.name.trim().length && people.filter((o) => first(o.name.trim()) === f).length === 1) out.push({ name: f, party: p });
  }
  return out.sort((a, b) => b.name.length - a.name.length);
}

const ALNUM = /[\p{L}\p{N}]/u;
const foldAscii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** `@Display Name` (as Electron writes a mention) → `@handle` (as ChatForm draws one), outside code */
export function namesToHandles(md: string, dir: Directory): string {
  const names = mentionNames(dir);
  if (!names.length || !md.includes("@")) return md;
  return outsideCode(md, (part) => {
    let out = "";
    let i = 0;
    while (i < part.length) {
      const at = part.indexOf("@", i);
      if (at < 0) break;
      out += part.slice(i, at);
      const prev = at > 0 ? part[at - 1] : "";
      const hit = prev && ALNUM.test(prev) ? undefined : names.find((n) => foldAscii(part.slice(at + 1, at + 1 + n.name.length)) === foldAscii(n.name) && !ALNUM.test(part[at + 1 + n.name.length] ?? ""));
      if (hit) {
        out += `@${chatHandle(hit.party.name)}`;
        i = at + 1 + hit.name.length;
      } else {
        out += "@";
        i = at + 1;
      }
    }
    return out + part.slice(i);
  });
}

/** `@handle` (ChatForm's composer) → `@Display Name` (what Electron and the server's notifications read), outside code */
export function handlesToNames(md: string, dir: Directory): string {
  const byHandle = new Map([...dir.people.values()].map((p) => [chatHandle(p.name), p]));
  return outsideCode(md, (part) =>
    part.replace(/(^|[^\p{L}\p{N}_@./])@([\p{L}\p{N}][\p{L}\p{N}._-]{0,63})/gu, (m, pre: string, h: string) => {
      const handle = h.replace(/[.]+$/, "");
      const p = byHandle.get(handle.toLowerCase());
      return p ? `${pre}@${p.name}${h.slice(handle.length)}` : m;
    }),
  );
}

/** apply `fn` to the text outside ``` fences and `code` spans */
function outsideCode(md: string, fn: (s: string) => string): string {
  return md
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join("");
}

/** the people a message mentions (ids), from ChatForm's handles in its markdown */
export function mentionIds(md: string, dir: Directory): string[] {
  const handles = new Set(chatMentionHandles(md));
  if (!handles.size) return [];
  return [...dir.people.values()].filter((p) => handles.has(chatHandle(p.name))).map((p) => p.id);
}

// ---------------------------------------------------------------- conversations

export function kindOf(c: Pick<FfConversation, "kind" | "visibility">): ChatChannelKind {
  if (c.kind === "direct") return "dm";
  if (c.kind === "group_dm") return "group";
  return c.visibility === "private" ? "private" : "open";
}

const ms = (s: number | null | undefined) => (s == null ? null : s * 1000);

/** a message's words for the list row and a notification: its text, else what it attaches */
export function previewText(m: Pick<FfMessage, "body" | "attachments" | "deleted_at">): string {
  if (m.deleted_at) return "This message was removed.";
  const text = bodyPlainText(m.body).replace(/\s+/g, " ").trim();
  if (text) return text.slice(0, 120);
  const files = (m.attachments ?? []).filter((a) => !a.deleted);
  if (!files.length) return "";
  return files.length === 1 ? `Attachment: ${files[0].display_name}` : `${files.length} attachments`;
}

export function toChannel(c: FfConversation, dir: Directory, members?: FfMember[]): ChatChannelView {
  const kind = kindOf(c);
  const lastSeq = c.last_message?.sequence ?? 0;
  const unread = c.joined ? Math.max(0, c.unread_count) : 0;
  const list = members ?? (c.members.length ? c.members : null);
  const mine = c.members.find((m) => m.user.user_id === dir.meId);
  return {
    id: c.conversation_id,
    kind,
    name: kind === "dm" ? "" : (c.name ?? ""),
    topic: c.description ?? "",
    purpose: "",
    createdBy: "",
    createdAt: c.created_at * 1000,
    archivedAt: ms(c.archived_at),
    lastSeq,
    lastPostAt: (c.last_message?.created_at ?? c.created_at) * 1000,
    ...(c.last_message ? { lastText: previewText(c.last_message) } : {}),
    ...(list ? { members: list.map((m) => dir.people.get(m.user.user_id) ?? partyOf(m.user)) } : {}),
    memberCount: c.member_count,
    // The server says how many are unread, not where my mark is: with some unread, the mark is put just before
    // the newest (the "new" rule then sits above the last message; reading moves it to the end, as anywhere).
    me: c.joined
      ? { channel: c.conversation_id, readSeq: unread > 0 ? Math.max(0, lastSeq - 1) : lastSeq, mentions: 0, notify: "all", starred: false, joinedAt: (mine?.joined_at ?? c.created_at) * 1000 }
      : null,
    unread,
  };
}

// ---------------------------------------------------------------- messages

/** a ChatForm file id for an attachment (the file and the exact revision the message pins) */
export const attachmentId = (a: Pick<FfAttachment, "file_id" | "revision_id">) => `ff:${a.file_id}:${a.revision_id}`;

export function toMessage(m: FfMessage, dir: Directory, opts: { files?: boolean } = {}): ChatMessage {
  const removed = !!m.deleted_at;
  const attached = removed ? [] : (m.attachments ?? []).filter((a) => !a.deleted);
  let text = removed ? "" : namesToHandles(bodyToMarkdown(m.body), dir);
  const files: ChatFile[] = [];
  if (opts.files) for (const a of attached) files.push({ id: attachmentId(a), name: a.display_name, mime: a.mime_type ?? "application/octet-stream", size: a.size_bytes });
  else if (attached.length) {
    // files open in this app once attachments are built (gap map, phase C); until then, said, not hidden
    const list = attached.map((a) => `📎 ${a.display_name}`).join("\n");
    text = [text, `${list}\n\n*Attachments: to be implemented in this app. Open them in Flowform.*`].filter(Boolean).join("\n\n");
  }
  if (!removed && m.foundation?.interaction) text = [text, "*This asks for an answer: answering is to be implemented in this app. Answer in Flowform.*"].filter(Boolean).join("\n\n");
  return {
    id: m.message_id,
    channel: m.conversation_id,
    seq: m.sequence,
    author: whoIs(dir, m.sender_user_id),
    type: "text",
    text,
    root: m.thread_root_message_id,
    createdAt: m.created_at * 1000,
    editedAt: ms(m.edited_at),
    deletedAt: ms(m.deleted_at),
    files,
    reactions: (m.reactions ?? []).filter((r) => r.user_ids.length).map((r) => ({ emoji: reactionGlyph(r.emoji_name), by: r.user_ids.map((id) => whoIs(dir, id).name) })),
    replyCount: m.thread_reply_count ?? 0,
    lastReplyAt: null,
    repliers: [],
    pinned: false,
    mentions: removed ? [] : mentionIds(text, dir),
  };
}

/** a reaction changed (`reaction_changed`): the stored message with it applied */
export function withReaction(m: FfMessage, name: string, userId: string, on: boolean): FfMessage {
  const reactions = (m.reactions ?? []).map((r) => ({ ...r, user_ids: [...r.user_ids] }));
  let r = reactions.find((x) => x.emoji_name === name);
  if (!r && on) reactions.push((r = { emoji_name: name, user_ids: [] }));
  if (r) {
    r.user_ids = r.user_ids.filter((id) => id !== userId);
    if (on) r.user_ids.push(userId);
  }
  return { ...m, reactions: reactions.filter((x) => x.user_ids.length) };
}

// ---------------------------------------------------------------- ids

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

/**
 * The message id a send uses: ChatForm's request id (`rq_<uuid>`) is a uuid already, so a retry of the same pending
 * message is the same message on the server (flowform-server answers a repeat with the first result). Anything else
 * gets a fresh uuid.
 */
export function messageIdFor(requestId: string | undefined, fresh: () => string = () => crypto.randomUUID()): string {
  const raw = (requestId ?? "").replace(/^rq_/, "");
  return UUID.test(raw) ? raw.replace(/-/g, "").toLowerCase() : fresh().replace(/-/g, "").toLowerCase();
}
