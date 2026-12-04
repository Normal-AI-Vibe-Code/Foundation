# Messages in the Tauri app: ChatForm on flowform-server (gap map)

Draft, 2026-12-03. Branch `feat/messages-chatform` (stacked on `feat/m1-signed-in-shell`, PR #11).
Scope: what Josh's ChatForm UI expects, what flowform-server has, and how to join them without
rewriting ChatForm.

**Status (end of 2026-12-03).** Phase A (read) and Phase B (write) are built on this branch;
evidence in `docs/evidence/2026-12-03_messages-chatform/`. A build with `VITE_CHAT_READ_ONLY=1` is
the read-only preview. On the server side, `feat/messages-server-gaps` has S1 (edit and soft delete),
S3 (`after=` cursor) and S4 (new DMs announced), and advertises them at
`GET /me/messaging/capabilities` (`{version, features, limits, reaction_names}`; 404 on older
servers). The client reads that route (not a header, as first guessed below), edits with `PATCH`
and uses `after=` for catch-up. S2 (typing) isn't built; typing stays grayed out. Attachments
(Phase C) are still a note naming the file. Every server answer is read with flowform-desktop's
own wire defaults (a missing `kind`, `members` or `joined` doesn't hide a conversation), and each
messaging call leaves a content-free line in the app's `chat.log`.

**Sources read.** Client: `apps/client/src/chat/*` (mostly `server.ts`, `model.ts`, `serverLogic.ts`,
`chatFiles.tsx`), `packages/protocol/src/chat.ts`, `apps/client/src/backend/*`,
`apps/client/src-tauri/src/flowform/*`. Josh's servers: `apps/chatserver/src/*`, `apps/server/src/chat.ts`.
flowform-server (read-only): `crates/flowform-server/src/messaging.rs`, `messaging/*`,
`messaging_crypto.rs`, `db/messages.rs`, `db/message_conversations.rs`, `db/crypto.rs`,
`media/{upload_sessions,message_attachments,transfer}.rs`, `mcp/workspace/messages.rs`,
`dev_local*.rs`. Electron: `flowform-desktop/src/main/workspace/{messages,message-events,message-attachments}.ts`,
`src/renderer/src/pages/messages/*`.

**Which server version.** The monorepo checkout is at Server 1.15.1 (`0a771dc`). `origin/main` is
1.16.0 (`aae7117`), and that's the version that added the MCP message tools. Dev sign-in and
`seed-dev` exist only on `feat/local-dev-server` (`91349ba` = 1.16.0 + 1 commit). The messaging
routes, encryption and attachments are the same in all three. Local testing therefore runs
`feat/local-dev-server`.

---

## 0. The two sides in one paragraph each

**ChatForm.** `chat/model.ts` is one store. All of its network traffic goes through two functions in
`chat/server.ts`: `chatApi(path, init)` for Josh's `/api/chat/*` JSON routes and
`openChatSocket("/chat")` for a JSON event socket (`{t: "hello"|"message"|…, rev}`). ChatForm already
has a **separate chat server** mode (`CHAT_REMOTE`). In that mode the server says what it supports
through `/auth/config` → `features`, and `chatCan()` in `serverLogic.ts` hides the buttons for
anything not listed: pins, star, notify, export, archive, members, topics, threads list, mentions,
files, previews. Huddles and agents are always off there. This is the gray-out mechanism to reuse.
Today `Shell.tsx` has `CHAT_LIVE = false`, so ChatForm is drawn as "To be implemented". The top-bar
button and the bell still start the store, and every call they make gets a 501.

**flowform-server.** REST under `/me/conversations*` takes a session bearer. `/ws/me` is a **JSON**
event socket (not bincode) that authenticates with an `Authorization` header on the upgrade, so only
Rust can open it. There are DMs (`direct`), group DMs (`group_dm`, 3–9 people) and channels (public
or private, with roles, and an automatic `#general`). It has threads, reactions from a fixed set of
100 names, read marks (`last_read_sequence`), server-computed `unread_count`, and attachments through
presigned upload sessions. Encryption is **at rest on the server only** (AES-256-GCM, KMS or a local
key). The client sends and receives plain text over TLS and does no crypto. It has **no** edit or
delete of user messages, no typing, no presence, no search, no pins and no mute.

---

## 1. Feature table

Status key: ✅ maps directly · 🔧 adapter in the client · 🟥 server work needed · ⬜ gray out for now.

| ChatForm feature (route / event) | flowform-server equivalent | Status | Notes |
|---|---|---|---|
| Who am I: `GET /api/me` → `{user:{id,email,name,color,role}}` | `GET /auth/me` (M1 `session()`) | ✅ | Reuse M1's session. No second sign-in. `color` comes from the id. |
| Server features: `GET /auth/config` → `features[]` | none (answered in the client) | 🔧 | The adapter answers with `["channels","direct","threads","reactions","files","members","topics","archive"]`. |
| Sign in / out of the chat server (`/auth/app/*`, `/auth/dev`, `/api/chat-session`, `/auth/logout`) | M1's sign-in and keychain token | 🔧 | In flowform mode the chat sign-in screen never shows. Signing out of the shell signs out of chat. |
| List: `GET /api/chat` → `{channels, people, agents, online}` | `GET /me/conversations?kind=all` + `GET /me/message-contacts` | 🔧 | Two calls, merged. `agents: []`, `online: []`. Not paginated on the server (fine at our size). |
| Channel kinds `open/private/dm/group` | `channel`+`public` / `channel`+`private` / `direct` / `group_dm` | 🔧 | Name a DM after `other_user`. Kinds `agent` and `portal` never occur. |
| Channel row: `lastSeq, lastPostAt, lastText, memberCount, archivedAt` | `last_message.{sequence,created_at,body}`, `member_count`, `archived_at` | 🔧 | `lastText` comes from the body after rich-text conversion. |
| Unread badge: client computes `lastSeq - readSeq` (`chatUnread`) | `unread_count` (server) + `last_read_sequence` | 🔧 (small change to Josh's code) | flowform's `sequence` is **global**, not per conversation, so `lastSeq - readSeq` counts other conversations' messages. Seed `unread` from `unread_count`, then count +1 per arriving message. See §2.6. |
| Mention count / `notify: "mentions"` | none | ⬜ | `me.mentions = 0`. The notify control stays hidden (`notify` isn't listed). |
| Open one channel: `GET /api/chat/channels/:c` | `GET /me/conversations/:id` | ✅ | |
| Create a channel: `POST /api/chat/channels {kind:"open"\|"private", name, topic}` | `POST /me/conversations {kind:"channel", name, description, visibility}` | ✅ | `topic` maps to `description`. `purpose` isn't shown. |
| Open a DM or group: `createChannel({kind:"dm"\|"group", members})` | `POST /me/conversations {kind:"direct", recipient_user_id}` / `{kind:"group_dm", member_user_ids}` | ✅ | `direct` finds or creates. Group size: the server allows 3–9 people in total, ChatForm's `CHAT_GROUP_MAX` is 8, so the server's limit wins. |
| Rename / topic: `POST /api/chat/channels/:c {name?, topic?}` | `PATCH /me/conversations/:id {name?, description?}` | ✅ | Channels only, for owners and managers. `#general` can't be renamed (the server returns 4xx and we toast it). |
| Star / notify: `POST …/:c {starred?, notify?}` | none | ⬜ | Could be kept per device later. |
| Join / leave: `POST …/:c/join` `/leave` | `POST /me/conversations/:id/join` `/leave` | ✅ | `leave` returns 204, so the adapter refetches the channel to answer `{channel}`. |
| Members: `POST …/:c/members {add[], remove[]}` | `POST …/members {user_id}` (one at a time), `DELETE …/members/:user_id` | 🔧 | The adapter loops over the ids. Channel members come from `GET …/members` (paged); `members[]` is empty on channel rows. |
| Archive: `POST …/:c/archive {confirm}` | `POST …/archive` | ✅ | Archived conversations are read-only (writes get 409). |
| Export a channel | none | ⬜ | Could be done in the client later. |
| Newest page: `GET …/messages?limit=50` → `{messages, before, after}` | `GET …/messages?limit=50` → `{messages, next_before}` | ✅ | Oldest first in both. `before` = `next_before`; `after` = null. |
| Older page: `?before=<seq>` | `?before=<sequence>` | ✅ | `sequence` is global but increasing, so paging works. |
| Newer page: `?after=<seq>` | none | 🔧 / 🟥 small | Only used after jumping to an old message. Until the server takes `after` (S3), the adapter returns the newest page. |
| Jump to a message: `?around=<seq>` | none | 🔧 / 🟥 small | Josh's Rust chatserver doesn't support it either; ChatForm falls back to the newest page. `after` (S3) is enough to do it properly. |
| Catch-up after reconnect: `?since=<ms>` | none | 🔧 | Newest page, merged (enough unless 50+ messages were missed). Exact once `after` exists. |
| Thread: `?root=<id>` → root + replies | `GET …/messages/:mid/thread` (root first, then replies) | ✅ | The top-level list excludes replies on both sides. |
| Thread summary on a message: `replyCount, lastReplyAt, repliers` | `thread_reply_count` only | 🔧 | `lastReplyAt = null`, `repliers = []`. A reply arriving live bumps the count (`bumpRoot` already does). |
| Threads list (`GET /api/chat/threads`) | none | ⬜ | `threads-list` isn't listed. |
| Send: `POST …/:c/messages {text, files[], root, request_id}` → `{message}` | `POST …/messages {message_id (uuid), body, attachments[], thread_root_message_id}` → message | ✅ | ChatForm's `request_id` (`rq_<uuid>`) becomes `message_id` (the uuid). Both sides are idempotent, so Retry is safe. Limits: **4000 chars** (ChatForm allows 16000) and **10 files** (ChatForm 12). The adapter checks them first and says why. |
| Message body (markdown) | Opaque text. Electron sends plain text or `flowform-rich-v1:{json blocks}` | 🔧 | Read: convert rich-v1 to markdown. Send: plain text for now (Electron shows `**bold**` literally; see §4 and Q4). |
| Message author `ChatParty` | `sender_user_id` + contact list | 🔧 | Look up the name and avatar in `people`. The Foundation system user becomes a `system` party. |
| Mentions `mentions: [ids]` | `@Name` plain text, no ids | 🔧 | Find mentions by matching `@Name` against the contact list when mapping. |
| Edit: `POST /api/chat/messages/:m {text}` | none for people (only Foundation's service token can) | 🟥 or ⬜ | Electron has no edit either (Q1). |
| Delete: `DELETE /api/chat/messages/:m {confirm}` | none | 🟥 or ⬜ | Same. Foundation's rule: deleting keeps the row as a tombstone. |
| React: `POST …/:m/react {emoji, on}` → `{message}` | `PUT` / `DELETE …/reactions/:emoji_name` → 204 | 🔧 | Map the emoji character to and from the server's 100 names (`flowform_protocol::MESSAGE_REACTION_NAMES`). Offer only those 100 in the picker. `by` holds **names** in ChatForm and user ids on the server, so map through `people`. The adapter answers `{message}` from its cache. |
| Pin a message | none | ⬜ | `pins` isn't listed. |
| Read mark: `POST …/:c/read {seq}` | `POST …/read {through_sequence}` | ✅ | Global sequence on both sides. Shared with Electron: reading in one app clears the other. |
| Search: `GET /api/chat/search?q=` | none (bodies are encrypted at rest, so SQL `LIKE` can't work) | ⬜ | A real project: decrypt-and-scan or an index (Q3). |
| Mentions list / bell (`GET /api/chat/mentions`) | none | ⬜ | `mentions` isn't listed, so the bell's chat list stays empty. |
| Typing: send `{t:"typing", channel, root}`, receive event `typing` | none | 🟥 small or ⬜ | S2: a frame on `/ws/me`, fanned out and never stored (Q2). |
| Presence: `online[]`, event `presence` | none | ⬜ | No online dots for now. |
| Grid whereabouts: `where` frame, `/api/whereabouts` | none | ⬜ | `where` isn't listed (that's the existing behaviour). |
| Upload a file: XHR `POST {chat}/api/files` → `{file:{id,…}}`, then send with `files:[id]` | `POST /me/file-uploads/init` → presigned S3 POST → `POST …/:id/complete`, then send with `attachments:[{upload_session_id, display_name}]` | 🔧 | Done in Rust (one command). The file id ChatForm keeps is the `upload_session_id`. Limits: image 50 MB, video 500 MB, file 50 MB, STEP 1 GiB. |
| Show / download a file: `GET {chat}/files/:id?w=256\|512` | `GET /me/files/:file_id/revisions/:rev/url?role=thumbnail\|display\|source` → presigned URL (fallback `GET /media/url?key=<s3_key>`) | 🔧 | Rust fetches the bytes and the page gets a blob URL. `w`/`h` are unknown until the image loads. |
| Link previews (`message.previews`) | none | ⬜ | `previews` isn't listed. |
| Huddles, agents, portals / Slack / Gmail bridges, history import, Vision / Places attach, CAD place-on-grid, side-menu pins (`/api/prefs`) | none | ⬜ | Foundation-only. Already hidden in remote mode (`FOUNDATION_ONLY`, the tab strip shows only `chat`). |
| Grid chat cards, carry-chat, drop cards into the composer, ping a place | none (they need boards: M2/M4) | ⬜ | `carry={!s.remote}` already turns carry off. Ping is a DM plus a `place` link, which goes in as text. |
| Foundation (AI) conversation and its answer buttons (`foundation.interaction`) | `POST …/messages/:mid/foundation-actions` | ⬜ (show as a DM) | Messages read fine; the buttons are grayed for now. |
| Socket connect: `POST /api/ws-ticket` → `wss://…/chat?ticket=` | `GET /ws/me` with a bearer header | 🔧 | Rust opens it, with the same reconnect as `room.rs`. The page gets a WebSocket-shaped object (§2.3). |
| Event `hello {rev, you}` | none | 🔧 | Rust sends it on every (re)connect. ChatForm's own `catchUp()` then runs. |
| Event `message` | `message_created {message}` | 🔧 | Includes my own other devices. The adapter adds `requestId` for my pending sends. |
| Event `message-changed` | `message_updated` (Foundation only) and `reaction_changed {message_id, emoji_name, user_id, active}` | 🔧 | Reactions are patched onto the cached message, which is then sent on as `message-changed`. |
| Event `channel` | `conversation_created` / `conversation_updated {conversation_id}` | 🔧 | Refetch the conversation, then emit. A **new DM sends no `conversation_created`**, but its first message arrives as `message_created` for an unknown channel, and ChatForm already refetches in that case (`apply()` in `model.ts`). |
| Event `member` | `conversation_membership_changed {conversation_id, user_id, joined}` | 🔧 | `party` from `people`. |
| Event `channel-gone` | `conversation_archived` | 🔧 | Emit `channel` with `archivedAt` (it stays readable). |
| Event `read {channel, readSeq, mentions}` | `conversation_read {conversation_id, through_sequence}` (my own sockets) | ✅ | `mentions: 0`. |
| `rev` gap detection | no event sequence, no resume, drops on 256 backlog | 🔧 | The adapter numbers events per connection. A reconnect sends a fresh `hello`, so ChatForm catches up (Electron doesn't, §4). |
| Keepalive `{t:"ping"}` every 25 s | the server answers WebSocket Ping; JSON frames are ignored | 🔧 | Rust pings every 20 s with a 60 s silence timeout (`room.rs`). The page's pings are dropped. |

**Count:** of about 50 rows, 11 ✅, 25 🔧, 3 🟥/⬜ decisions (edit, delete, typing), 2 small 🟥
paging items with 🔧 stopgaps, and the rest ⬜. Every 🔧 row has its data on the server today.

---

## 2. Client design

### 2.1 Principle
Josh's chat code stays as it is wherever possible. The adapter pretends to be a **separate chat
server that says what it has**: the `CHAT_REMOTE` mode ChatForm already supports. Its routes and
socket are answered by `backend/chat/*` through Rust, not by `fetch`. The changes to Josh's files are
a handful of lines in `chat/server.ts`, `chat/chatFiles.tsx`, `chat/model.ts` (unread) and
`shell/Shell.tsx` (`CHAT_LIVE`).

### 2.2 Layout

```
chat/model.ts ──chatApi()──────────► chat/server.ts ──(flowform mode)──► backend/chat/routes.ts
              ──openChatSocket()───►                                   ► backend/chat/socket.ts
chat/chatFiles.tsx (upload/download) ─────────────────────────────────► backend/chat/files.ts
                                                     backend/chat/mapping.ts (pure: shapes, rich→md, emoji)
                                                     backend/chat/cache.ts   (people, messages by id, reqId↔msgId)
backend/native.ts call() ──invoke──► src-tauri flowform/commands.rs
   flowform_me_call {method, path, query?, json?}   (allow-listed proxy, bearer added in Rust)
   flowform_me_socket_open(channel) / _close        (flowform/me_socket.rs)
   flowform_chat_upload {name, mime, bytes}         (init → S3 POST → complete)
   flowform_chat_file {file_id, revision_id, role}  (presigned URL → bytes)
```

- **`chat/server.ts`:** add `CHAT_FLOWFORM` (true when the shell's target is flowform-server, which is
  always the case in the Tauri app). When it's set:
  - `CHAT_REMOTE` is true, so the existing feature gating applies.
  - `chatApi` goes to `backend/chat/routes.request()`.
  - `openChatSocket` returns the bridged socket.
  - `chatBearer()` means "the shell is signed in" and keeps nothing in `localStorage` (this fixes the
    clash with M1's "the page never holds a session").
  - `chatWho` uses `session()`, `chatConfig` uses the adapter's feature list, and `chatSignOut` /
    `claimChatSession` do nothing.
  - `BUILT_CHAT_SERVER` (Josh's Vercel server) is ignored.
- **`backend/chat/routes.ts`:** a table like `backend/index.ts` `ROUTES`, keyed `"METHOD /api/chat/…"`
  with path parameters. Each entry calls `flowform_me_call`, maps the result with `mapping.ts`, and
  returns Josh's shape. Routes not in the table throw `NotImplementedError`, as they do today.
- **`backend/chat/mapping.ts`:** pure, unit-tested functions:
  - `toChannelView(conv, me, people)` and `toMessage(msg, people)`
  - `kindOf(conv)`
  - `richToMarkdown(body)`, the `flowform-rich-v1` blocks: p, quote, ul, ol, code, plus inline marks
  - `emojiName` ↔ char for the 100 names
  - `mentionsIn(text, people)`
  - `requestIdToMessageId("rq_<uuid>")`
  - the limits (4000 chars, 10 files)
- **`backend/chat/cache.ts`:**
  - the people map (contacts plus me)
  - recent messages by id, so a `reaction_changed` can become a full `message-changed` and a react
    call can answer `{message}`
  - pending `message_id → request_id`, so the `message_created` echo settles the right pending row
- **Rust `flowform_me_call`:** one generic proxy, **allow-listed in Rust**:
  - `/me/conversations*`, `/me/message-contacts`, `/me/file-uploads*`, `/me/files/*/revisions/*/url`,
    `/media/url`
  - methods GET/POST/PUT/PATCH/DELETE
  - It adds the bearer and `x-flowform-client-version` and returns `{status, json}`. Gates (426, 503,
    401) go through M1's `classify` / `report`, unchanged.
  - The token never reaches the page. Anything off the list is refused in Rust.
  - `http.rs` gains JSON request helpers (today it has only `get_json` / `post_empty`).

### 2.3 The live socket (`/ws/me`)
`flowform/me_socket.rs` is the same pattern as `room.rs`, just simpler: JSON, no lease, no Yjs.
- **Connect:** `GET /ws/me` with `Authorization: Bearer` and the client-version header.
- **Liveness:** a WebSocket Ping every 20 s; 60 s without traffic drops the connection.
- **Reconnect** with `ReconnectBackoff` (1 s to 30 s, with jitter).
- **Close codes:** maintenance (503 or close 4503) parks and polls `/maintenance`; 426 or close 1008
  is the version gate; 401 means signed out, the gate fires and the socket stops. The server also
  closes when the session expires (it re-checks every 30 s).
- **To the page:** every text frame goes over a Tauri `Channel`, plus a synthetic
  `{"type":"_connected"}` on each successful upgrade.

`backend/chat/socket.ts` exports `class FlowformChatSocket`, which has the WebSocket surface
`model.ts` uses (`readyState`, `onopen`, `onmessage`, `onclose`, `send`, `close`):
- on `_connected`: `onopen`, then `{t:"hello", rev:0, you: me.id}`
- on each server event: map it to a `ChatEvent` with `rev` + 1 (fetching first when needed, e.g.
  `conversation_updated` → `GET /me/conversations/:id` → `{t:"channel"}`), then `onmessage`
- on a Rust-side disconnect: `onclose`. ChatForm's own `later()` backoff then reopens it. On a
  reconnect, Rust's backoff dominates and the page just waits for the next `_connected` (no double
  backoff: `openChatSocket` resolves when the next upgrade lands).
- `send({t:"ping"})` is dropped. `send({t:"typing"})` is dropped until S2 exists.

**Reconnect correctness.** The server has no resume, so every reconnect means "refetch". ChatForm
already does that on a second `hello` (`catchUp()`: the list again, plus the open channel and thread).
That's better than Electron, which leaves an open timeline stale.

### 2.4 Auth
Nothing new. The M1 bearer in the keychain is the only credential, and the Rust side adds it to every
`/me/*` call and to the `/ws/me` upgrade. Global **viewers** can't open `/ws/me` and get 403 on
contacts. The adapter treats a viewer as "read-only history, no live updates": no composer, and a
banner saying why.

### 2.5 Gray-outs
- **Driven by the adapter's `features` list:** pins, star, notify, export, threads-list, mentions,
  previews. Huddles and agents are always off in remote mode.
- **Gated with new `ChatFeature` keys:** edit, delete, search, typing and presence aren't
  `ChatFeature`s yet, so add `"edit" | "delete" | "search" | "typing" | "presence"` to `serverLogic.ts`
  and gate the three or four places that offer them. That's a small edit to Josh's code.
- **Look of hidden controls:** where a control hides rather than dims, wrap it in `<GrayOut>` with
  "To be implemented", per the M1 rule (gray out, never delete).

### 2.6 Unread (the one real semantic gap)
`chatUnread` assumes per-conversation sequence numbers. With flowform's global sequence the
difference is wrong.

**Fix (client, small):** the list's `unread` comes from `unread_count`, `withUnread` keeps a server
value when there is one, and `land()` adds 1 for a message from someone else in a conversation that
isn't open (the server also counts thread replies, so we do the same). The read mark sets unread to 0.
`readSeq` and `lastSeq` stay as global sequences, which keeps ordering and marking read correct.

**Alternative (server):** add a per-conversation ordinal to `MessageResp`. That's more work and
nothing else needs it.

---

## 3. Server work (each item small and testable)

| # | Item | Size | Test |
|---|---|---|---|
| S0 | **seed-dev for messages** (`feat/local-dev-server`): a second editor (`editor2@flowform.test`), a DM editor↔editor2, a group with Foundation, a private channel, one thread, two reactions, one attachment (local media). | S | The seed's JSON output lists the conversation ids. A `db/tests` check that seeding twice is idempotent. |
| S1 | *(only if Q1 says yes)* **Edit and delete for people:** `PUT /me/conversations/:id/messages/:mid {body}` (author only, keeps an `edited_at`) and `DELETE …/:mid` (author or channel manager; tombstone: body cleared, `deleted_at` set, row kept, attachments archived). Both emit `message_updated`. MCP `message_edit` / `message_delete`. | M | `db/tests/messages.rs`: edit re-encrypts with the same AAD rules; delete keeps the row; a non-author gets 403; an archived conversation gets 409. A hub fan-out test. **Electron must render `message_updated` for people's messages first** (today it handles only Foundation's). |
| S2 | *(only if Q2 says yes)* **Typing:** client→server frame on `/ws/me` `{"type":"typing", conversation_id, thread_root_message_id?}`, membership checked, throttled to one per 3 s per user per conversation, fanned out to the other members' sockets as `{"type":"typing", conversation_id, thread_root_message_id, user_id}`. Never stored. | S | `messaging/tests.rs` ws test: two sockets, A types, B receives, A gets no echo, a non-member is ignored. |
| S3 | **`after=<sequence>` on the messages and thread listings** (`next_after` in the reply). Lets the client jump to an old message and catch up exactly. | S | `db/tests/messages.rs` paging test next to the existing `before` one. |
| S4 | **Emit `conversation_created` for new direct conversations too** (today it's skipped). Without it a new DM shows up only after its first message. | XS | Extend the existing hub test. |
| S5 | **MCP parity** (tools act as the signed-in user, same `*_for` functions, `messages:read` / `messages:write` scopes): `conversation_create` (direct, group, channel), `conversation_get`, `conversation_members_list`, `channel_update`, `channel_join`, `channel_leave`, `channel_member_add`, `channel_member_remove`, `channel_archive`, `message_reaction_set {emoji_name, active}`, `message_attachment_url`. Later, with S1: `message_edit`, `message_delete`. **Exists already (1.16.0):** `message_contacts_list`, `conversations_list`, `messages_list`, `message_thread`, `message_send`, `conversation_mark_read`. | M (split per tool) | One test per tool in `mcp/tests/workspace.rs`, modelled on `messages_read_send_and_mark_read_as_the_grants_user`. Each also checks that a socket client receives the event (shared `MessageHub`). |
| S6 | *(later)* **Search** over encrypted bodies. | L | Not in this stream. |
| S7 | *(later)* **Presence.** | M | Not in this stream. |

**Out of scope on purpose:** pins, star and mute, mention inbox, link previews, export. ChatForm
grays them out, and Electron doesn't have them either.

---

## 4. Electron interop risks

1. **Rich text.** Electron sends `flowform-rich-v1:{json}` for formatted messages. ChatForm must convert
   it to markdown or people see raw JSON. That's a P0 for the read phase, with golden tests built
   from Electron's `message-body.ts` fixtures. Going the other way, ChatForm's markdown shows up in
   Electron as literal `**bold**`, `` `code` `` and so on, unless we send rich-v1 for formatted text
   (Q4).
2. **Reactions.** Only 100 names are valid. If ChatForm's picker offers others, the server rejects
   them. Map exactly, so a 👍 from either app is the same `emoji_name` (`thumbsup` or whatever the
   list calls it).
3. **Read state is shared.** One `last_read_sequence` per account, so reading in Tauri clears Electron's
   badge. That's good and intended, but the two apps compute unread differently: ChatForm moves from
   "open channel = read" to the server's count, Electron sums `unread_count` itself. Check that both
   show the same number.
4. **Edit and delete (if S1 ships).** An Electron build that doesn't handle `message_updated` for
   people's messages keeps showing the old text until a reload. Ship the Electron handler first, or
   gray out edit and delete until Electron is retired.
5. **Limits differ.** ChatForm allows 16000 chars and 12 files; the server allows 4000 and 10. The
   adapter must refuse before sending, never truncate quietly.
6. **Typing / presence (if S2 ships).** Electron neither sends nor shows typing. That's fine
   (one-way), but Tauri people will never see "typing…" from Electron people.
7. **Features only one app has.**
   - Electron only: the rich-text composer, the Foundation answer buttons, 100-emoji reactions (both
     will have these), the members panel (both).
   - Tauri only (eventually): edit, delete, typing, threads list. Josh's ChatForm features that never
     reach Electron (huddles, agents, bridges) stay off.
8. **Encryption.** No client risk: it's server-at-rest only. The operational risk is that a local
   server must have `FLOWFORM_MESSAGING_*` set or it won't start. `apps/client/e2e/flowform/local-server.mjs`
   already generates a key per run. Never point a local server at a copy of the prod database
   without its key: startup refuses with "messaging crypto identity does not match", which is
   correct.
9. **Attachments.** Tauri uploads must go through upload sessions, so they become real Files
   revisions that Electron can preview and download. Downloads use `/me/files/.../url`, with
   `/media/url` for older attachments, exactly as Electron does.
10. **Version gate.** `/ws/me` and `/me/*` honour `FLOWFORM_MIN_CLIENT_VERSION`. Tauri sends its own
    version (M1), so raising the minimum to retire Electron mustn't lock out Tauri. That's M10's
    rule, restated.

---

## 5. Build order and test plans

**Prerequisite:** a local flowform-server from `feat/local-dev-server`, started the way
`apps/client/e2e/flowform/local-server.mjs` does it (`FLOWFORM_ENVIRONMENT=local`,
`FLOWFORM_MESSAGING_KEY_VERSION=v1`, `FLOWFORM_MESSAGING_LOCAL_KEY_PATH`, `FLOWFORM_DEV_SIGN_IN=1`,
`FLOWFORM_DEV_LOCAL_MEDIA=1`), then `cargo run -p flowform-server -- seed-dev`. S0 gives it a second
person and seeded conversations. Until S0 lands, add a second allowlisted email with
`FLOWFORM_ALLOWLIST_SEED` and create conversations with `curl` as each person (dev sign-in returns
`session_token` on the loopback redirect).

### Phase A: read (M3 "messages read"). No server work beyond S0.
1. Rust: `http.rs` JSON helpers, the `flowform_me_call` allow-listed proxy, `me_socket.rs`, and the
   socket commands.
2. `backend/chat/{mapping,cache,routes,socket}.ts` for the read routes: me, config, list, channel,
   pages (`limit`, `before`), thread. Events: `message_created`, `conversation_*`, `conversation_read`,
   `reaction_changed`, `message_updated`.
3. The `chat/server.ts` flowform mode, the unread fix (§2.6), new `ChatFeature` keys, and
   `CHAT_LIVE = true` with the composer gated off (read-only phase).

**Tests**
- **Unit, Vitest:**
  - `mapping.ts` against JSON captured from flowform-server's contract tests
    (the JSON contract tests in `messaging/tests.rs`): kinds, DM naming, rich→markdown goldens, emoji map,
    mentions, unread.
  - `socket.ts`: event → `ChatEvent`, `rev` numbering, `hello` on reconnect.
- **Unit, Rust:**
  - the allow-list refuses `/admin/*` and `/auth/*`
  - me_socket's backoff, close-code mapping (401, 426, 4503) and ping timer, using a tokio test server
    as `room.rs` does
- **e2e** (`apps/client/e2e/flowform`, real server):
  - sign in as editor, open ChatForm, see `#general` and the seeded DM
  - a script posts as editor2 over HTTP, and the message appears live within 2 s
  - kill and restart the server: the status goes offline, then live again, and the missed message
    is there
  - unread count on the DM matches `unread_count`
- **Hands-on:** Electron (editor2) sends plain and bold text → Tauri shows both correctly. Evidence in
  `docs/evidence/<date>_messages-read/`.

### Phase B: write (M5.5 "messages write"). No server work.
4. Send (optimistic pending row, `request_id` → `message_id`, Retry with the same id), read marks,
   reactions, create a DM, group or channel, join, leave, members, rename/topic, archive. Limits
   checked in the adapter.

**Tests**
- **Unit:** idempotent retry maps to the same `message_id`, and the echo settles the pending row;
  member add/remove loops; 409 on an archived conversation becomes a clear toast.
- **e2e:**
  - two Tauri people (the existing two-person harness): A sends, B sees it, B reacts, A sees it
  - A reads, and A's other window clears its badge
  - Retry after a forced network error creates exactly one message
- **Hands-on:** Tauri sends → Electron shows it, and the reverse. Reading in Tauri clears Electron's
  badge.
- **MCP:** a script using the existing `message_send` tool → the message appears live in Tauri.

### Phase C: attachments. No server work.
5. `flowform_chat_upload` (init, S3 or local-media POST, complete), `flowform_chat_file` (thumbnail,
   display or source) with blob URLs, and fold `chatFiles.tsx`'s direct `fetch` / XHR into the
   adapter.

**Tests**
- **Rust:** an upload against local media.
- **e2e:** send an image and a PDF; both render, download and survive a reload.
- **Hands-on:** an Electron attachment opens in Tauri, and the reverse.

### Phase D: extras, each gated on a server item and its answer below.
6. S3 `after` (exact jump-to and catch-up), S4 new DMs announced, S2 typing, S1 edit/delete
   (Electron handler first), S5 MCP parity tools (one PR per small group, each with an MCP test).
   Later: search, presence.

Each phase updates SPEC §3 / §7 and the plan board, per CLAUDE.md.

---

## 6. Open questions (for Aron)

1. **Edit and delete:** build them on the server (and add the handler to Electron), or keep them grayed
   out like Electron does?
2. **Typing indicator:** worth the small server change (S2) now, or later?
3. **Search:** gray it out for now? Message bodies are encrypted at rest, so server search is a real
   project.
4. **Formatting:** should ChatForm send bold, lists and code as Electron's `flowform-rich-v1` so they
   look right in Electron, or send plain markdown text (which Electron shows with the `**` visible)?
5. **Foundation (AI) conversation:** show it as a normal DM with its answer buttons grayed out for
   now?
6. **Plan correction:** the plan says there are no MCP message tools. 1.16.0 (`origin/main`) has six
   (list contacts, list conversations, list messages, read a thread, send, mark read). Should the
   TODO be updated?
7. **Prod version:** does prod run 1.16.0 yet? This doesn't block local work.
