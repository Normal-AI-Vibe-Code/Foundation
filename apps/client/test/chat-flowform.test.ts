/**
 * ChatForm on flowform-server (src/backend/chat; docs/messages/gap-map.md): the shapes, the bodies between ChatForm's
 * markdown and Electron's rich text, mentions, reactions, the routes over the Rust call, the `/ws/me` events as
 * ChatForm's, and the read-only preview (nothing written, not even a read mark).
 *
 * The JSON below is what a local flowform-server (feat/local-dev-server) answered, trimmed.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { ChatChannelView, ChatMessage } from "@foundation/protocol";
import { chatCan } from "../src/chat/serverLogic.ts";
import { FlowformChatSocket, chatImplemented, chatRequest, features, probeFeatures, resetChatAdapter, setChatWrites } from "../src/backend/chat/index.ts";
import { directory, handlesToNames, kindOf, messageIdFor, namesToHandles, partyOf, toChannel, toMessage, withReaction, type FfConversation, type FfMessage } from "../src/backend/chat/mapping.ts";
import { REACTIONS, REACTION_GLYPHS, reactionGlyph, reactionName } from "../src/backend/chat/reactions.ts";
import { RICH_PREFIX, bodyPlainText, bodyToMarkdown, markdownToBody, parseRich } from "../src/backend/chat/richText.ts";
import { isNotImplemented } from "../src/backend/errors.ts";
import { setChannelOpener, setInvoke } from "../src/backend/native.ts";

const ME = "01a23e71aecc7d638721f8e470446d35";
const ED2 = "01a23e71c3397ad08e2fd156b9e606f5";
const FOUNDATION = "466c6f77666f726d466f756e6461746e";
const contact = (user_id: string, display_name: string, kind = "person") => ({ user_id, display_name, avatar_url: null, kind });
const DIR = directory(ME, [partyOf(contact(ME, "Ed Itor")), partyOf(contact(ED2, "Maya Vega")), partyOf(contact(FOUNDATION, "Flowform Foundation", "foundation"))]);

const MSG: FfMessage = {
  message_id: "522146072f884a179236eb1d3e37a1dd",
  conversation_id: "fa136ba86dac4378a128ac6c497389d2",
  sender_user_id: ED2,
  body: "hello @Ed Itor",
  sequence: 7,
  created_at: 1796343985,
  thread_root_message_id: null,
  thread_reply_count: 1,
  reactions: [{ emoji_name: "thumbs-up", user_ids: [ME, ED2] }],
  attachments: [],
};
const DM: FfConversation = {
  conversation_id: "fa136ba86dac4378a128ac6c497389d2",
  kind: "direct",
  name: null,
  description: null,
  visibility: null,
  members: [
    { user: contact(ME, "Ed Itor"), role: "member", joined_at: 1796343985 },
    { user: contact(ED2, "Maya Vega"), role: "member", joined_at: 1796343985 },
  ],
  member_count: 2,
  my_role: "member",
  other_user: contact(ED2, "Maya Vega"),
  joined: true,
  archived_at: null,
  last_message: { ...MSG, sequence: 9, thread_root_message_id: "x", body: "reply in thread" },
  unread_count: 2,
  created_at: 1796343900,
};
const GENERAL: FfConversation = { ...DM, conversation_id: "1f1473334c770eefcec9bc9ce9a29455", kind: "channel", name: "general", description: "Everyone", visibility: "public", members: [], member_count: 3, other_user: undefined, last_message: null, unread_count: 0 };

// ---------------------------------------------------------------- shapes

test("conversations: kinds, names, members, unread from the server's count, times in ms", () => {
  assert.equal(kindOf({ kind: "direct", visibility: null }), "dm");
  assert.equal(kindOf({ kind: "group_dm", visibility: null }), "group");
  assert.equal(kindOf({ kind: "channel", visibility: "public" }), "open");
  assert.equal(kindOf({ kind: "channel", visibility: "private" }), "private");
  const dm = toChannel(DM, DIR);
  assert.equal(dm.kind, "dm");
  assert.equal(dm.name, "", "a dm is named from its members");
  assert.deepEqual(dm.members?.map((m) => m.name), ["Ed Itor", "Maya Vega"]);
  assert.equal(dm.lastSeq, 9);
  assert.equal(dm.unread, 2);
  assert.equal(dm.lastText, "reply in thread");
  assert.equal(dm.createdAt, 1796343900_000);
  assert.ok(dm.me && dm.me.readSeq < dm.lastSeq, "some unread: the mark is before the newest");
  const general = toChannel(GENERAL, DIR);
  assert.equal(general.kind, "open");
  assert.equal(general.name, "general");
  assert.equal(general.topic, "Everyone");
  assert.equal(general.members, undefined, "an open channel sends a count");
  assert.equal(general.memberCount, 3);
  assert.equal(general.me?.readSeq, 0);
  assert.equal(general.unread, 0);
  assert.equal(toChannel({ ...GENERAL, joined: false, unread_count: 4 }, DIR).me, null);
  assert.equal(toChannel({ ...GENERAL, joined: false, unread_count: 4 }, DIR).unread, 0);
});

test("messages: author, markdown, mentions as ChatForm's handles, reactions by name, thread counts", () => {
  const m = toMessage(MSG, DIR);
  assert.equal(m.author.name, "Maya Vega");
  assert.equal(m.seq, 7);
  assert.equal(m.createdAt, 1796343985_000);
  assert.equal(m.text, "hello @ed.itor");
  assert.deepEqual(m.mentions, [ME]);
  assert.deepEqual(m.reactions, [{ emoji: "👍", by: ["Ed Itor", "Maya Vega"] }]);
  assert.equal(m.replyCount, 1);
  assert.equal(m.root, null);
  assert.equal(m.editedAt, null);
  // someone the window doesn't know yet
  assert.equal(toMessage({ ...MSG, sender_user_id: "ffff" }, DIR).author.name, "Someone");
  // removed: the row stays, the words go
  const gone = toMessage({ ...MSG, deleted_at: 1796344000 }, DIR);
  assert.equal(gone.text, "");
  assert.equal(gone.deletedAt, 1796344000_000);
  assert.equal(toMessage({ ...MSG, edited_at: 1796344000 }, DIR).editedAt, 1796344000_000);
});

test("attachments and Foundation's questions are said, not hidden, until they're built", () => {
  const m = toMessage({ ...MSG, body: "see this", attachments: [{ file_id: "f", revision_id: "r", display_name: "plan.pdf", kind: "file", mime_type: "application/pdf", size_bytes: 10, deleted: false }] }, DIR);
  assert.match(m.text, /📎 plan\.pdf/);
  assert.match(m.text, /to be implemented/i);
  assert.deepEqual(m.files, []);
  const q = toMessage({ ...MSG, foundation: { interaction: { kind: "choice", question: "Ship it?" } } }, DIR);
  assert.match(q.text, /Answer in Flowform/);
});

test("mentions: Electron's @Display Name ⇄ ChatForm's @handle, first names when unambiguous, not in code", () => {
  assert.equal(namesToHandles("hi @Maya Vega and @maya and @Ed", DIR), "hi @maya.vega and @maya.vega and @ed.itor");
  assert.equal(namesToHandles("mail me@Maya Vega", DIR), "mail me@Maya Vega", "an @ inside a word is no mention");
  assert.equal(namesToHandles("`@Maya Vega` stays", DIR), "`@Maya Vega` stays");
  assert.equal(handlesToNames("thanks @maya.vega!", DIR), "thanks @Maya Vega!");
  assert.equal(handlesToNames("@nobody.here", DIR), "@nobody.here");
  assert.equal(handlesToNames("```\n@maya.vega\n```", DIR), "```\n@maya.vega\n```");
});

test("reactions: the server's 100 names, each with its emoji; others aren't offered", () => {
  assert.equal(REACTIONS.length, 100);
  assert.equal(new Set(REACTIONS.map((r) => r.name)).size, 100);
  assert.equal(reactionName("👍"), "thumbs-up");
  assert.equal(reactionName("❤"), "heart", "with or without the variation selector");
  assert.equal(reactionName("❤️"), "heart");
  assert.ok(reactionName("✅") && reactionName("👀"), "ChatForm's quick reactions are all takeable");
  assert.equal(reactionName("🦖"), null);
  assert.equal(reactionGlyph("thumbs-up"), "👍");
  assert.equal(reactionGlyph("not-a-name"), ":not-a-name:");
  assert.equal(REACTION_GLYPHS.length, 100);
  const m = withReaction(MSG, "thumbs-up", ME, false);
  assert.deepEqual(m.reactions, [{ emoji_name: "thumbs-up", user_ids: [ED2] }]);
  assert.deepEqual(withReaction(m, "fire", ME, true).reactions.map((r) => r.emoji_name), ["thumbs-up", "fire"]);
  assert.deepEqual(withReaction(withReaction(MSG, "thumbs-up", ME, false), "thumbs-up", ED2, false).reactions, []);
});

test("a send's message id is its request id, so a retry is the same message", () => {
  assert.equal(messageIdFor("rq_52214607-2f88-4a17-9236-eb1d3e37a1dd"), "522146072f884a179236eb1d3e37a1dd");
  assert.equal(messageIdFor("rq_lq3x-abc", () => "11111111-2222-3333-4444-555555555555"), "11111111222233334444555555555555");
});

// ---------------------------------------------------------------- bodies

const rich = (blocks: unknown[]) => `${RICH_PREFIX}${JSON.stringify({ blocks, align: "left", font_scale: 1, line_height: 1.4, color: 2236962 })}`;

test("Electron's rich text reads as markdown; plain stays plain; junk stays as sent", () => {
  assert.equal(bodyToMarkdown("just words"), "just words");
  const body = rich([
    { type: "p", inlines: [{ text: "Hi " }, { text: "bold", bold: true }, { text: " and " }, { text: "it ", italic: true }, { text: "u", underline: true }, { text: "s", strike: true }, { text: "c", code: true }] },
    { type: "quote", inlines: [{ text: "said\nonce" }] },
    { type: "ul", items: [[{ text: "one" }], [{ text: "two", link: "https://example.com" }]] },
    { type: "ol", items: [[{ text: "a" }], [{ text: "b" }]] },
    { type: "code", text: "let x = 1;" },
    { type: "p", inlines: [{ text: "@Maya Vega", link: "flowform-mention:01a2" }] },
  ]);
  assert.equal(
    bodyToMarkdown(body),
    "Hi **bold** and *it* <u>u</u>~~s~~`c`\n\n> said\n> once\n\n- one\n- [two](https://example.com)\n\n1. a\n2. b\n\n```\nlet x = 1;\n```\n\n@Maya Vega",
  );
  assert.equal(bodyPlainText(body).startsWith("Hi bold and it us"), true);
  assert.equal(bodyToMarkdown(`${RICH_PREFIX}{nope`), `${RICH_PREFIX}{nope`);
  assert.equal(parseRich(`${RICH_PREFIX}{"blocks":[{"type":"p","inlines":[{"x":1}]}]}`), null);
  // a javascript: link is words, never a link
  assert.equal(bodyToMarkdown(rich([{ type: "p", inlines: [{ text: "x", link: "javascript:alert(1)" }] }])), "x");
});

test("ChatForm's markdown goes as Electron's rich text when it has formatting, else as plain text", () => {
  assert.equal(markdownToBody("  hello there  "), "hello there");
  assert.equal(markdownToBody("two\nlines"), "two\nlines");
  assert.equal(markdownToBody("snake_case_word stays plain"), "snake_case_word stays plain");
  const doc = (md: string) => JSON.parse(markdownToBody(md).slice(RICH_PREFIX.length)) as { blocks: unknown[]; align: string; font_scale: number; color: number };
  const d = doc("a **b** *c* _d_ ~~e~~ <u>f</u> `g` [h](https://x.test)");
  assert.equal(d.align, "left");
  assert.equal(d.color, 0x222222);
  assert.deepEqual(d.blocks, [
    {
      type: "p",
      inlines: [
        { text: "a " },
        { text: "b", bold: true },
        { text: " " },
        { text: "c", italic: true },
        { text: " " },
        { text: "d", italic: true },
        { text: " " },
        { text: "e", strike: true },
        { text: " " },
        { text: "f", underline: true },
        { text: " " },
        { text: "g", code: true },
        { text: " " },
        { text: "h", link: "https://x.test" },
      ],
    },
  ]);
  assert.deepEqual(doc("> q1\n> q2\n\n- x\n- y\n\n1. one\n2. two\n\n```\ncode\n```").blocks, [
    { type: "quote", inlines: [{ text: "q1\nq2" }] },
    { type: "ul", items: [[{ text: "x" }], [{ text: "y" }]] },
    { type: "ol", items: [[{ text: "one" }], [{ text: "two" }]] },
    { type: "code", text: "code" },
  ]);
  assert.deepEqual(doc("para one\n\npara two").blocks, [
    { type: "p", inlines: [{ text: "para one" }] },
    { type: "p", inlines: [{ text: "para two" }] },
  ]);
  // a bold, italic run (Electron's toolbar can make one) comes back as one run, not "*" + bold + "*"
  assert.deepEqual(doc("***both*** x").blocks, [{ type: "p", inlines: [{ text: "both", bold: true, italic: true }, { text: " x" }] }]);
  // **bold** at a line's start is a paragraph, not a list
  assert.deepEqual(doc("**hey** you").blocks, [{ type: "p", inlines: [{ text: "hey", bold: true }, { text: " you" }] }]);
});

test("markdown → rich → markdown keeps what ChatForm's toolbar makes", () => {
  for (const md of ["***both*** then **b**", "**b** and *i*", "<u>u</u> ~~s~~ `c`", "[link](https://example.com)", "> quoted", "- a\n- b", "1. a\n2. b", "```\nx\n```", "one\n\ntwo"]) {
    assert.equal(bodyToMarkdown(markdownToBody(md)), md, md);
  }
});

// ---------------------------------------------------------------- features

test("flowform-server's features: exactly what's listed; Josh's chat servers keep what they had", () => {
  setChatWrites(false);
  const ro = features();
  assert.ok(ro.includes("exact") && ro.includes("threads"));
  for (const off of ["write", "reactions", "edit", "delete", "search", "typing", "unread-from", "pins", "files", "mentions"]) assert.equal(chatCan(true, ro, off as never), false, off);
  setChatWrites(true);
  const rw = features();
  for (const on of ["write", "reactions", "members", "topics", "archive"]) assert.ok(rw.includes(on), on);
  assert.equal(chatCan(true, rw, "edit"), false, "edit waits for the server to say so");
  // apps/chatserver lists its features without "exact": it keeps edit, delete, search, typing and writing
  const josh = ["channels", "direct", "threads", "reactions", "search", "files", "pins", "previews", "mentions", "where"];
  for (const on of ["edit", "delete", "search", "typing", "write", "unread-from"]) assert.equal(chatCan(true, josh, on as never), true, on);
  assert.equal(chatCan(false, ro, "write"), true, "Foundation's own server: everything");
});

// ---------------------------------------------------------------- routes over the Rust call

type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [];
/** the lines the adapter wrote to chat.log */
let logs: string[] = [];
/** what `/me/messaging/capabilities` lists; null: an older server (404) */
let caps: string[] | null = null;
function serve(table: (c: Call) => { status: number; body: unknown }) {
  calls = [];
  logs = [];
  setInvoke(async <T,>(cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "flowform_session") return { user_id: ME, display_name: "Ed Itor", email: "ed@flowform.test", avatar_url: null, role: "user" } as T;
    if (cmd === "flowform_chat_close") return null as T;
    if (cmd === "flowform_chat_log") {
      logs.push(String(args.line));
      return null as T;
    }
    if (cmd !== "flowform_chat_call") throw { kind: "invalid", message: `no ${cmd}` };
    const c = args.call as Call;
    calls.push(c);
    const a = table(c);
    return a as T;
  });
}
const contacts = [contact(ED2, "Maya Vega"), contact(FOUNDATION, "Flowform Foundation", "foundation")];
function flowform(c: Call): { status: number; body: unknown } {
  if (c.path === "/me/messaging/capabilities") return caps ? { status: 200, body: { version: 1, features: caps, limits: { body_max_chars: 4000 }, reaction_names: [] } } : { status: 404, body: { error: "not found" } };
  if (c.path.startsWith(`/me/conversations/${DM.conversation_id}/messages?after=`)) return { status: 200, body: { messages: [{ ...MSG, message_id: "n1", sequence: 8 }], next_before: 7, next_after: null } };
  if (c.method === "PATCH" && c.path === `/me/conversations/${DM.conversation_id}/messages/${MSG.message_id}`) return { status: 200, body: { ...MSG, body: (c.body as { body: string }).body, edited_at: 1796344100 } };
  if (c.method === "DELETE" && c.path === `/me/conversations/${DM.conversation_id}/messages/${MSG.message_id}`) return { status: 200, body: { ...MSG, body: "", reactions: [], deleted_at: 1796344200 } };
  if (c.path === "/me/message-contacts") return { status: 200, body: contacts };
  if (c.path === "/me/conversations?kind=dm") return { status: 200, body: [DM] };
  if (c.path === "/me/conversations?kind=channel") return { status: 200, body: [GENERAL] };
  if (c.path.startsWith(`/me/conversations/${DM.conversation_id}/messages?`)) return { status: 200, body: { messages: [MSG], next_before: 3 } };
  if (c.path.startsWith(`/me/conversations/${DM.conversation_id}/messages/${MSG.message_id}/thread`)) return { status: 200, body: { messages: [MSG, { ...MSG, message_id: "r1", sequence: 9, thread_root_message_id: MSG.message_id, body: "reply" }], next_before: null } };
  if (c.method === "POST" && c.path === `/me/conversations/${DM.conversation_id}/messages`) {
    const b = c.body as { message_id: string; body: string };
    return { status: 201, body: { ...MSG, message_id: b.message_id, body: b.body, sender_user_id: ME, sequence: 10, reactions: [] } };
  }
  if (c.path.includes("/reactions/")) return { status: 204, body: null };
  if (c.path.endsWith("/read")) return { status: 204, body: null };
  if (c.path === `/me/conversations/${GENERAL.conversation_id}`) return { status: 200, body: GENERAL };
  if (c.path === "/me/conversations/nope") return { status: 404, body: { error: "conversation not found" } };
  return { status: 404, body: { error: "not found" } };
}

beforeEach(() => {
  resetChatAdapter();
  setChatWrites(false);
  setInvoke(null);
  setChannelOpener(null);
  caps = null;
});

test("the list: conversations and people (me first), from two calls", async () => {
  serve(flowform);
  const r = await chatRequest<{ channels: ChatChannelView[]; people: { id: string; name: string }[]; agents: unknown[]; online: unknown[] }>("/api/chat");
  assert.deepEqual(r.channels.map((c) => c.kind), ["dm", "open"]);
  assert.deepEqual(r.people.map((p) => p.name), ["Ed Itor", "Maya Vega", "Flowform Foundation"]);
  assert.deepEqual(r.agents, []);
  assert.deepEqual(r.online, []);
  const me = await chatRequest<{ user: { id: string } }>("/api/me");
  assert.equal(me.user.id, ME);
});

test("pages: newest, older (before), a thread (root first); a refusal is a sentence", async () => {
  serve(flowform);
  await chatRequest("/api/chat");
  const p = await chatRequest<{ messages: ChatMessage[]; before: boolean; after: boolean }>(`/api/chat/channels/${DM.conversation_id}/messages?limit=50`);
  assert.equal(p.messages[0].text, "hello @ed.itor");
  assert.equal(p.before, true);
  assert.equal(p.after, false);
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?before=7&limit=50`);
  assert.equal(calls.at(-1)!.path, `/me/conversations/${DM.conversation_id}/messages?before=7&limit=50`);
  // since / around / after: the newest page (no such paging on the server yet)
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?since=1&limit=200`);
  assert.equal(calls.at(-1)!.path, `/me/conversations/${DM.conversation_id}/messages?limit=100`);
  const t = await chatRequest<{ messages: ChatMessage[] }>(`/api/chat/channels/${DM.conversation_id}/messages?root=${MSG.message_id}&limit=200`);
  assert.deepEqual(t.messages.map((m) => m.root), [null, MSG.message_id]);
  await assert.rejects(chatRequest("/api/chat/channels/nope"), (e: Error & { status?: number }) => e.status === 404 && /conversation not found/.test(e.message));
});

test("the read-only preview writes nothing: no send, no reaction, no read mark, no new conversation", async () => {
  serve(flowform);
  await chatRequest("/api/chat");
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?limit=50`);
  const before = calls.length;
  for (const [path, method, json] of [
    [`/api/chat/channels/${DM.conversation_id}/messages`, "POST", { text: "hi", request_id: "rq_x" }],
    [`/api/chat/messages/${MSG.message_id}/react`, "POST", { emoji: "👍", on: true }],
    ["/api/chat/channels", "POST", { kind: "dm", members: [ED2] }],
    [`/api/chat/channels/${GENERAL.conversation_id}/join`, "POST", {}],
    [`/api/chat/channels/${GENERAL.conversation_id}/leave`, "POST", {}],
    [`/api/chat/channels/${GENERAL.conversation_id}/archive`, "POST", { confirm: true }],
    [`/api/chat/messages/${MSG.message_id}`, "DELETE", { confirm: true }],
  ] as const) {
    await assert.rejects(chatRequest(path, { method, json }), (e) => isNotImplemented(e), path);
  }
  // marking read is this page's alone
  assert.deepEqual(await chatRequest(`/api/chat/channels/${DM.conversation_id}/read`, { method: "POST", json: { seq: 9 } }), { ok: true });
  assert.equal(calls.length, before, "no call left the page");
  assert.ok(!calls.some((c) => c.method !== "GET"), "only reads, ever");
});

test("writing (Send): the body in Electron's format, the request id as the message id, reactions by name, read marks", async () => {
  setChatWrites(true);
  serve(flowform);
  await chatRequest("/api/chat");
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?limit=50`);
  const { message } = await chatRequest<{ message: ChatMessage }>(`/api/chat/channels/${DM.conversation_id}/messages`, { method: "POST", json: { text: "**hey** @maya.vega", files: [], root: null, request_id: "rq_52214607-2f88-4a17-9236-eb1d3e37a1de" } });
  const sent = calls.at(-1)!;
  assert.equal((sent.body as { message_id: string }).message_id, "522146072f884a179236eb1d3e37a1de");
  assert.equal((sent.body as { body: string }).body, `${RICH_PREFIX}${JSON.stringify({ blocks: [{ type: "p", inlines: [{ text: "hey", bold: true }, { text: " @Maya Vega" }] }], align: "left", font_scale: 1, line_height: 1.4, color: 0x222222 })}`);
  assert.equal(message.text, "**hey** @maya.vega");
  assert.equal(message.seq, 10);
  // a reply carries its thread
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages`, { method: "POST", json: { text: "r", root: MSG.message_id, request_id: "rq_x" } });
  assert.equal((calls.at(-1)!.body as { thread_root_message_id: string }).thread_root_message_id, MSG.message_id);
  // too long for the server: said before it's sent
  await assert.rejects(chatRequest(`/api/chat/channels/${DM.conversation_id}/messages`, { method: "POST", json: { text: "x".repeat(4001), request_id: "rq_y" } }), /4,000 characters/);
  const { message: reacted } = await chatRequest<{ message: ChatMessage }>(`/api/chat/messages/${MSG.message_id}/react`, { method: "POST", json: { emoji: "🔥", on: true } });
  assert.deepEqual(calls.at(-1), { method: "PUT", path: `/me/conversations/${DM.conversation_id}/messages/${MSG.message_id}/reactions/fire` });
  assert.ok(reacted.reactions.some((r) => r.emoji === "🔥" && r.by.includes("Ed Itor")));
  await chatRequest(`/api/chat/messages/${MSG.message_id}/react`, { method: "POST", json: { emoji: "👍", on: false } });
  assert.equal(calls.at(-1)!.method, "DELETE");
  await assert.rejects(chatRequest(`/api/chat/messages/${MSG.message_id}/react`, { method: "POST", json: { emoji: "🦖", on: true } }), /doesn't take that emoji/);
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/read`, { method: "POST", json: { seq: 9 } });
  assert.deepEqual(calls.at(-1), { method: "POST", path: `/me/conversations/${DM.conversation_id}/read`, body: { through_sequence: 9 } });
  // edit and delete wait for the server to say it has them
  await assert.rejects(chatRequest(`/api/chat/messages/${MSG.message_id}`, { method: "POST", json: { text: "x" } }), (e) => isNotImplemented(e));
});

test("the server's capabilities: edit (PATCH), delete (a tombstone back), the exact after cursor; an older server has none", async () => {
  setChatWrites(true);
  serve(flowform);
  // an older server: no capabilities route, so nothing extra, and catch-up is the newest page
  caps = null;
  assert.equal((await probeFeatures()).includes("edit"), false);
  await chatRequest("/api/chat");
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?since=7&limit=200`);
  assert.equal(calls.at(-1)!.path, `/me/conversations/${DM.conversation_id}/messages?limit=100`);
  resetChatAdapter();
  caps = ["edit", "delete", "history_after", "direct_created_event"];
  const f = await probeFeatures();
  assert.ok(f.includes("edit") && f.includes("delete"));
  assert.equal(f.includes("typing"), false, "no typing until the server has it");
  assert.equal(f.includes("history_after"), false, "the cursor is the adapter's, not a ChatForm feature");
  assert.equal(chatCan(true, f, "edit"), true);
  await chatRequest("/api/chat");
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?limit=50`);
  // catch-up after a reconnect: exact, oldest first, with older ones behind it
  const caught = await chatRequest<{ messages: ChatMessage[]; before: boolean; after: boolean }>(`/api/chat/channels/${DM.conversation_id}/messages?since=7&limit=200`);
  assert.equal(calls.at(-1)!.path, `/me/conversations/${DM.conversation_id}/messages?after=7&limit=100`);
  assert.deepEqual([caught.messages[0].seq, caught.before, caught.after], [8, true, false]);
  // edit: PATCH with the body in Electron's format
  const { message: edited } = await chatRequest<{ message: ChatMessage }>(`/api/chat/messages/${MSG.message_id}`, { method: "POST", json: { text: "now **bold**" } });
  assert.equal(calls.at(-1)!.method, "PATCH");
  assert.match((calls.at(-1)!.body as { body: string }).body, /^flowform-rich-v1:/);
  assert.equal(edited.text, "now **bold**");
  assert.equal(edited.editedAt, 1796344100_000);
  // delete: the server's tombstone is what this window keeps
  assert.deepEqual(await chatRequest(`/api/chat/messages/${MSG.message_id}`, { method: "DELETE", json: { confirm: true } }), { ok: true });
  assert.equal(calls.at(-1)!.method, "DELETE");
  const { message: after } = await chatRequest<{ message: ChatMessage }>(`/api/chat/messages/${MSG.message_id}/react`, { method: "POST", json: { emoji: "👍", on: false } });
  assert.deepEqual([after.text, after.deletedAt], ["", 1796344200_000], "the window holds the tombstone");
});

test("unmapped routes are 'To be implemented'", async () => {
  for (const p of ["/api/chat/search?q=x", "/api/chat/mentions?limit=50", "/api/chat/threads", `/api/chat/messages/${MSG.message_id}/pin`]) {
    assert.equal(chatImplemented(p, p.endsWith("/pin") ? "POST" : "GET"), false, p);
    await assert.rejects(chatRequest(p, { method: p.endsWith("/pin") ? "POST" : "GET" }), (e) => isNotImplemented(e));
  }
});

// ---------------------------------------------------------------- the socket

test("/ws/me as ChatForm's socket: hello on connect, events numbered, my send's echo settles its request, a drop closes", async () => {
  setChatWrites(true);
  serve(flowform);
  await chatRequest("/api/chat");
  let push: (m: unknown) => void = () => {};
  setChannelOpener(async (cmd, _args, on) => {
    assert.equal(cmd, "flowform_chat_open");
    push = on;
  });
  const sock = new FlowformChatSocket();
  const got: Record<string, unknown>[] = [];
  let opened = 0;
  let closed = 0;
  sock.onopen = () => opened++;
  sock.onclose = () => closed++;
  sock.onmessage = (e) => got.push(JSON.parse(e.data) as Record<string, unknown>);
  await sock.start();
  assert.equal(sock.readyState, 0);
  push(JSON.stringify({ type: "_status", status: "connecting" }));
  push(JSON.stringify({ type: "_status", status: "live" }));
  // a send in flight: its echo carries the request id
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages`, { method: "POST", json: { text: "mine", request_id: "rq_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" } });
  push(JSON.stringify({ type: "message_created", message: { ...MSG, message_id: "aaaaaaaabbbbccccddddeeeeeeeeeeee", sender_user_id: ME, body: "mine", sequence: 11 } }));
  push(JSON.stringify({ type: "message_created", message: { ...MSG, message_id: "m2", body: "from Electron", sequence: 12 } }));
  push(JSON.stringify({ type: "reaction_changed", conversation_id: DM.conversation_id, message_id: "m2", emoji_name: "eyes", user_id: ED2, active: true }));
  push(JSON.stringify({ type: "conversation_read", conversation_id: DM.conversation_id, through_sequence: 12 }));
  push(JSON.stringify({ type: "conversation_membership_changed", conversation_id: GENERAL.conversation_id, user_id: ED2, joined: true }));
  push(JSON.stringify({ type: "conversation_updated", conversation_id: GENERAL.conversation_id }));
  push(JSON.stringify({ type: "typing", conversation_id: DM.conversation_id, thread_root_message_id: null, user_id: ED2 }));
  push("not json");
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(opened, 1);
  assert.equal(sock.readyState, 1);
  assert.deepEqual(got.map((e) => e.t), ["hello", "message", "message", "message-changed", "read", "member", "channel", "typing"]);
  assert.deepEqual(got.map((e) => e.rev), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(got[0].you, ME);
  assert.equal(got[1].requestId, "rq_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(got[2].requestId, undefined);
  assert.equal((got[2].message as ChatMessage).text, "from Electron");
  assert.deepEqual((got[3].message as ChatMessage).reactions.find((r) => r.emoji === "👀")?.by, ["Maya Vega"]);
  assert.deepEqual([got[4].channel, got[4].readSeq], [DM.conversation_id, 12]);
  assert.equal((got[5].party as { name: string }).name, "Maya Vega");
  assert.equal("me" in (got[6].channel as object), false, "a channel event carries no membership");
  // the connection drops: ChatForm sees it close (and opens a new one itself)
  push(JSON.stringify({ type: "_status", status: "reconnecting", detail: "in 0 ms: socket ended" }));
  await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(closed, 1);
  assert.equal(sock.readyState, 3);
  push(JSON.stringify({ type: "message_created", message: { ...MSG, message_id: "late" } }));
  await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(got.length, 8, "nothing after close");
});

// ---------------------------------------------------------------- servers that answer differently (the preview on production)

test("the list is asked for as Electron asks (kind=dm, kind=channel), and says what it found in chat.log", async () => {
  serve(flowform);
  await chatRequest("/api/chat");
  assert.deepEqual(
    calls.filter((c) => c.path.startsWith("/me/conversations")).map((c) => c.path),
    ["/me/conversations?kind=dm", "/me/conversations?kind=channel"],
  );
  assert.ok(!calls.some((c) => c.path.includes("kind=all")));
  const line = logs.find((l) => l.startsWith("list:"));
  assert.match(line ?? "", /from server dm 1, channel 1 -> shown 2 \(dm 1, group 0, channel 1; member of 2\)/);
});

test("an older server's shapes: missing kind, members, joined, counts, reactions still show, as members", async () => {
  const bare = {
    conversation_id: "0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a",
    other_user: contact(ED2, "Maya Vega"),
    last_message: { message_id: "1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b", conversation_id: "0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a", sender_user_id: ED2, body: "hi", sequence: 4, created_at: 1796343985 },
    unread_count: 1,
    created_at: 1796343900,
  };
  const oldChannel = { conversation_id: "2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c", kind: "channel", name: "flowform-communication", visibility: "public", unread_count: 0, created_at: 1796343900 };
  serve((c) =>
    c.path === "/me/conversations?kind=dm" ? { status: 200, body: [bare] } : c.path === "/me/conversations?kind=channel" ? { status: 200, body: [oldChannel] } : flowform(c),
  );
  const r = await chatRequest<{ channels: ChatChannelView[] }>("/api/chat");
  const [dm, ch] = r.channels;
  assert.equal(dm.kind, "dm", "no kind is a direct conversation (Electron's default)");
  assert.ok(dm.me, "no joined field is joined (Electron's default), not hidden");
  assert.deepEqual(dm.members?.map((m) => m.id), [ME, ED2], "a direct conversation's people come from other_user");
  assert.equal(dm.unread, 1);
  assert.equal(dm.lastText, "hi");
  assert.equal(ch.kind, "open");
  assert.equal(ch.name, "flowform-communication");
  assert.ok(ch.me);
});

test("a conversation of a kind this app doesn't know is left out and counted; the rest show", async () => {
  serve((c) => (c.path === "/me/conversations?kind=dm" ? { status: 200, body: [DM, { ...DM, conversation_id: "3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d", kind: "foundation_thread" }, { name: "no id" }] } : flowform(c)));
  const r = await chatRequest<{ channels: ChatChannelView[] }>("/api/chat");
  assert.deepEqual(r.channels.map((c) => c.id), [DM.conversation_id, GENERAL.conversation_id]);
  assert.match(logs.find((l) => l.startsWith("list:")) ?? "", /left out: 1 unknown kind foundation_thread, 1 no id/);
});

test("no contact list (404): the conversations still come, their people named from the conversations", async () => {
  serve((c) => (c.path === "/me/message-contacts" ? { status: 404, body: { error: "not found" } } : flowform(c)));
  const r = await chatRequest<{ channels: ChatChannelView[]; people: { id: string; name: string }[] }>("/api/chat");
  assert.equal(r.channels.length, 2);
  assert.ok(r.people.some((p) => p.name === "Maya Vega"));
  assert.ok(logs.some((l) => l.startsWith("contacts: 404")));
});

test("a list that isn't a list is an error with a sentence (never an empty list), and logged", async () => {
  serve((c) => (c.path === "/me/conversations?kind=dm" ? { status: 200, body: { conversations: [DM] } } : flowform(c)));
  await assert.rejects(chatRequest("/api/chat"), (e: Error & { status?: number }) => e.status === 502 && /isn't a list/.test(e.message));
  assert.ok(logs.some((l) => l.startsWith("list: kind=dm answered object")));
  assert.ok(logs.some((l) => l.startsWith("list failed: 502")));
  // a refusal from the server is said too (e.g. a server that doesn't know a kind)
  serve((c) => (c.path === "/me/conversations?kind=dm" ? { status: 400, body: { error: "kind must be direct, dm, channel, or all" } } : flowform(c)));
  await assert.rejects(chatRequest("/api/chat"), (e: Error & { status?: number }) => e.status === 400 && /kind must be/.test(e.message));
});

test("chat.log lines carry counts and reasons, never what anyone wrote or who", async () => {
  serve(flowform);
  await chatRequest("/api/chat");
  await chatRequest(`/api/chat/channels/${DM.conversation_id}/messages?limit=50`);
  const all = logs.join("\n");
  for (const secret of ["hello", "reply in thread", "Maya Vega", "Ed Itor", "Everyone"]) assert.ok(!all.includes(secret), secret);
});

test("messages missing optional fields still read; one that can't be read is dropped, not the page", async () => {
  serve((c) =>
    c.path.startsWith(`/me/conversations/${DM.conversation_id}/messages?`)
      ? { status: 200, body: { messages: [{ message_id: "4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e", conversation_id: DM.conversation_id, sender_user_id: ED2, body: "bare", sequence: 3, created_at: 1 }, { body: "no ids" }], next_before: null } }
      : flowform(c),
  );
  await chatRequest("/api/chat");
  const p = await chatRequest<{ messages: ChatMessage[] }>(`/api/chat/channels/${DM.conversation_id}/messages?limit=50`);
  assert.deepEqual(p.messages.map((m) => [m.text, m.reactions.length, m.replyCount]), [["bare", 0, 0]]);
  assert.ok(logs.some((l) => l === "page: a message couldn't be read"));
});
