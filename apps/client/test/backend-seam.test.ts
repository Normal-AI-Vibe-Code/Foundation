/**
 * The backend seam (src/backend): what maps to flowform-server, what answers "To be implemented",
 * how refusals become states, and what the guard keeps from leaving the page.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as backend from "../src/backend";
import { ApiError, BackendError, NotImplementedError, TO_BE_IMPLEMENTED, asShellError, isNotImplemented } from "../src/backend/errors";
import { getShellState, resetShellState } from "../src/backend/gates";
import { foundationPath, foundationTarget, legacyServerOrigins } from "../src/backend/guard";
import { accountRole, colorOf, roomRole, toBoardRow, toBoardRows, toUserInfo } from "../src/backend/mapping";
import { setInvoke } from "../src/backend/native";
import { CREATE_LIVE, SURFACES, settingsSurface, tbiAction } from "../src/backend/surfaces";
import { LOCAL_SERVER_DEFAULT, PRODUCTION_SERVER, currentServer, isLoopback, originOf, targetOf, targets } from "../src/backend/targets";

const ME = { user_id: "u1", display_name: "Ed Itor", email: "editor@flowform.test", avatar_url: null, role: "user" };
const ROOMS = [
  { room_id: "b", name: "Zeta", role: "viewer", asset_count: 0 },
  { room_id: "dev-every-kind", name: "Dev: every primitive kind", role: "owner", asset_count: 3 },
];

let calls: { cmd: string; args: Record<string, unknown> }[] = [];
function answer(table: Record<string, unknown | ((args: Record<string, unknown>) => unknown)>) {
  calls = [];
  setInvoke(async <T,>(cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (!(cmd in table)) throw { kind: "invalid", message: `no ${cmd}` };
    const v = table[cmd];
    const out = typeof v === "function" ? (v as (a: Record<string, unknown>) => unknown)(args) : v;
    if (out instanceof Error) throw out;
    if (out && typeof out === "object" && "reject" in (out as object)) throw (out as { reject: unknown }).reject;
    return out as T;
  });
}

beforeEach(() => {
  resetShellState();
  setInvoke(null);
});

test("the session, the board list and sign-out map to flowform-server commands, naming the server", async () => {
  answer({ flowform_session: ME, flowform_list_rooms: ROOMS, flowform_sign_out: { serverConfirmed: true } });
  const me = await backend.request<{ user: { id: string; name: string; role: string } | null }>("/api/me");
  assert.deepEqual(me.user && { id: me.user.id, name: me.user.name, role: me.user.role }, { id: "u1", name: "Ed Itor", role: "member" });
  assert.equal(getShellState().profile?.email, "editor@flowform.test");
  const { boards } = await backend.request<{ boards: { id: string; name: string; role: string; kind: string }[] }>("/api/boards");
  assert.deepEqual(
    boards.map((b) => [b.id, b.name, b.role, b.kind]),
    [
      ["dev-every-kind", "Dev: every primitive kind", "admin", "grid"],
      ["b", "Zeta", "viewer", "grid"],
    ],
  );
  const out = await backend.request<{ serverConfirmed: boolean }>("/auth/logout", { method: "POST" });
  assert.equal(out.serverConfirmed, true);
  assert.equal(getShellState().profile, null);
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["flowform_session", "flowform_list_rooms", "flowform_sign_out"],
  );
  for (const c of calls) assert.equal(c.args.server, currentServer());
});

test("no session is signed out, not an error", async () => {
  answer({ flowform_session: null });
  assert.deepEqual(await backend.request("/api/me"), { user: null });
});

test("every other Foundation route answers To be implemented (501) without calling anything", async () => {
  answer({});
  for (const [path, method] of [
    ["/api/search?q=x&board=b&remote=1", "GET"],
    ["/api/boards", "POST"],
    ["/api/boards/b/tools/place_file", "POST"],
    ["/api/system-grids/plan", "POST"],
    ["/api/agent", "POST"],
    ["/auth/dev", "POST"],
  ] as const) {
    await assert.rejects(backend.request(path, { method }), (e: unknown) => {
      assert.ok(e instanceof NotImplementedError);
      assert.ok(e instanceof ApiError);
      assert.ok(isNotImplemented(e));
      assert.equal((e as ApiError).status, 501);
      assert.equal((e as Error).message, TO_BE_IMPLEMENTED);
      return true;
    });
    assert.equal(backend.implemented(path, method), false);
  }
  assert.equal(calls.length, 0);
  assert.ok(backend.implemented("/api/me"));
  assert.ok(backend.implemented("/api/boards?x=1"));
  assert.ok(backend.implemented("/auth/logout", "post"));
});

test("426 and maintenance become the shell's gates; a sign-out tells the shell", async () => {
  answer({ flowform_session: { reject: { kind: "updateRequired", min: "9.0.0" } } });
  await assert.rejects(backend.request("/api/me"), (e: unknown) => e instanceof BackendError && e.status === 426 && /9\.0\.0/.test(e.message));
  assert.deepEqual(getShellState().gate, { kind: "updateRequired", min: "9.0.0" });

  answer({ flowform_list_rooms: { reject: { kind: "maintenance" } } });
  await assert.rejects(backend.request("/api/boards"), (e: unknown) => e instanceof BackendError && e.status === 503);
  assert.equal(getShellState().gate?.kind, "maintenance");

  // the next call that goes through lifts it
  answer({ flowform_list_rooms: [] });
  await backend.request("/api/boards");
  assert.equal(getShellState().gate, null);

  answer({ flowform_list_rooms: { reject: { kind: "signedOut" } } });
  await assert.rejects(backend.request("/api/boards"), (e: unknown) => e instanceof BackendError && e.status === 401);
  assert.equal(getShellState().gate, null);
});

test("sign-in: begin hands the page an address and a poll handle; the poll ends with the profile", async () => {
  let polls = 0;
  answer({
    flowform_sign_in_begin: (a: Record<string, unknown>) => ({ url: `http://x/auth/google/start?login_hint=${a.loginHint}`, poll: "p1", expiresIn: 120 }),
    flowform_sign_in_poll: () => (++polls < 2 ? { status: "pending" } : { status: "ok", user: ME }),
  });
  const opened: string[] = [];
  const user = await backend.signInAs("editor@flowform.test", async (url) => void opened.push(url), 5000);
  assert.equal(user.email, "editor@flowform.test");
  assert.deepEqual(opened, ["http://x/auth/google/start?login_hint=editor@flowform.test"]);
  const begin = await backend.signInBegin();
  assert.equal(begin.code, "");
  assert.equal(calls.find((c) => c.cmd === "flowform_sign_in_begin")?.args.loginHint, "editor@flowform.test");

  answer({ flowform_sign_in_poll: { status: "error", error: { kind: "signInFailed", message: "Sign-in timed out. Try again." } } });
  assert.deepEqual(await backend.signInPoll("p1"), { status: "error", error: "Sign-in timed out. Try again." });
});

test("outside the desktop app there is no backend to reach", async () => {
  await assert.rejects(backend.request("/api/me"), (e: unknown) => e instanceof BackendError && e.shell.kind === "noDesktop" && e.status === 0);
  await assert.rejects(backend.authConfig(), (e: unknown) => e instanceof BackendError && e.shell.kind === "noDesktop");
  backend.setDesktopForTests(true);
  const cfg = await backend.authConfig();
  assert.equal(cfg.google, true);
  assert.equal(cfg.invite, false);
  assert.equal(cfg.devLogin, isLoopback(currentServer()));
  backend.setDesktopForTests(false);
});

test("a rejection that isn't a ShellError is kept as its message", () => {
  assert.deepEqual(asShellError(new Error("boom")), { kind: "invalid", message: "boom" });
  assert.deepEqual(asShellError({ kind: "maintenance" }), { kind: "maintenance" });
  assert.deepEqual(asShellError({ kind: "nope" }), { kind: "invalid", message: "[object Object]" });
});

test("the guard catches Josh's paths on the page's origin and anything at his servers, and nothing else", () => {
  const page = "tauri://localhost";
  const servers = ["http://localhost:4410", "https://foundation-chatserver.vercel.app"];
  for (const url of ["/api/me", "/auth/flowform/begin", "/files/abc", "/sync/company", "/huddle/x", "/machines/m/tty", "/vms/v", "/host/term", "/m/abc/", "/mcp", "/chat", "/chat?x=1", `${page}/api/boards`]) {
    assert.ok(foundationTarget(url, page, servers), url);
  }
  for (const url of ["http://localhost:4410/anything", "https://foundation-chatserver.vercel.app/api/chat"]) assert.ok(foundationTarget(url, page, servers), url);
  for (const url of ["/assets/index.js", "/src/chat/ChatForm.tsx", "/chatform.png", "/apiary", "https://tiles.example/1/2/3.png", "https://server.formresearch.ai/rooms", "data:text/plain,x"]) {
    assert.ok(!foundationTarget(url, page, servers), url);
  }
  assert.ok(foundationPath("/api"));
  assert.ok(!foundationPath("/"));
});

test("the guard knows the old servers this build and device named", () => {
  const stored: Record<string, string> = { "foundation-server": "https://foundation.example/x", "chatform-server": "http://localhost:4420", "chatform-servers": JSON.stringify(["https://chat.example"]) };
  const origins = legacyServerOrigins({ VITE_FOUNDATION_SERVER: "http://localhost:4410" }, (k) => stored[k] ?? null);
  for (const o of ["http://localhost:4410", "https://foundation.example", "http://localhost:4420", "https://chat.example", "https://foundation-chatserver.vercel.app"]) assert.ok(origins.includes(o), o);
  assert.ok(!origins.includes(PRODUCTION_SERVER));
});

test("rooms and the profile in Josh's shapes", () => {
  assert.equal(roomRole("owner"), "admin");
  assert.equal(roomRole("editor"), "member");
  assert.equal(roomRole("viewer"), "viewer");
  assert.equal(roomRole("something-new"), "member");
  assert.equal(accountRole("admin"), "admin");
  assert.equal(accountRole("user"), "member");
  assert.equal(accountRole("viewer"), "viewer");
  assert.deepEqual(toBoardRow({ room_id: "r", name: "", role: "owner" }), { id: "r", name: "r", role: "admin", kind: "grid", parent: null });
  assert.deepEqual(toBoardRows(ROOMS).map((r) => r.name), ["Dev: every primitive kind", "Zeta"]);
  const u = toUserInfo({ ...ME, display_name: "" });
  assert.equal(u.name, "editor@flowform.test");
  assert.equal(u.color, colorOf("u1"));
  assert.match(u.color, /^var\(--color-crew-[0-5]\)$/);
});

test("server targets: production and local, any address as an origin", () => {
  assert.deepEqual(
    targets().map((t) => [t.id, t.url]),
    [
      ["production", PRODUCTION_SERVER],
      ["local", LOCAL_SERVER_DEFAULT],
    ],
  );
  assert.equal(currentServer(), PRODUCTION_SERVER);
  assert.equal(targetOf("https://server.formresearch.ai/").id, "production");
  assert.equal(targetOf("http://127.0.0.1:1234").id, "local");
  assert.equal(targetOf("https://other.example").id, "custom");
  assert.equal(originOf("localhost:1234"), "http://localhost:1234");
  assert.equal(originOf("server.formresearch.ai/x"), "https://server.formresearch.ai");
  assert.equal(originOf("ftp://x"), null);
  assert.equal(originOf("https://u:p@x.test"), null);
  assert.equal(originOf(""), null);
  assert.ok(isLoopback("http://127.0.0.1:1234"));
  assert.ok(!isLoopback(PRODUCTION_SERVER));
});

test("the grayed-out surfaces: every one is labelled, and Settings keeps General and Releases", () => {
  for (const [id, s] of Object.entries(SURFACES)) {
    assert.ok(s.name && s.detail, id);
  }
  // M2 opens rooms read-only; editing them is what's left
  assert.equal(SURFACES.room.milestone, "M4");
  assert.equal(settingsSurface("general"), null);
  assert.equal(settingsSurface("releases"), null);
  for (const tab of ["agents", "avatars", "plan", "design", "services", "places", "renderer"]) assert.equal(settingsSurface(tab), `settings.${tab}`);
  assert.equal(settingsSurface("unknown-new-tab"), "settings.services");
  assert.equal(new NotImplementedError("x").message, "To be implemented");
});

test("making a grid has no backend yet: its buttons stay, dimmed and labelled", () => {
  assert.equal(CREATE_LIVE, backend.implemented("/api/boards", "POST"));
  assert.deepEqual(tbiAction(false, "New grid"), { "aria-disabled": true, "data-tbi-off": true, "data-tip": `New grid · ${TO_BE_IMPLEMENTED}` });
  assert.deepEqual(tbiAction(true, "New grid"), { "data-tip": "New grid" });
});

test("the server panel knows when the server is down: flowform_ping, whatever the session says", async () => {
  let up = true;
  const asked: string[] = [];
  setInvoke(async <T,>(cmd: string, args?: Record<string, unknown>) => {
    asked.push(`${cmd} ${String(args?.server)}`);
    return { reachable: up, maintenance: false } as T;
  });
  try {
    assert.equal(getShellState().reachable, null);
    assert.equal(await backend.ping(), true);
    assert.equal(getShellState().reachable, true);
    up = false;
    assert.equal(await backend.ping(), false);
    assert.equal(getShellState().reachable, false);
    assert.deepEqual(asked, [`flowform_ping ${currentServer()}`, `flowform_ping ${currentServer()}`]);
  } finally {
    setInvoke(null);
  }
});
