/**
 * Models from other labs, by API (vendors.ts), over HTTP against the real server in a folder of its own, with a
 * stand-in OpenAI-compatible vendor on loopback (no network):
 * - a person reads how each stands; only an admin, in person, sets, picks or forgets (agents and the service token can't);
 * - a key is checked against the vendor's model list, stored sealed, and never in a response, the audit or the output;
 * - forgetting it needs confirm;
 * - a vendor seat runs on that vendor only, with the board tools through the same gates, and says so when no key is set;
 * - a seat's own model is one of that vendor's.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer as createHttp, type IncomingMessage } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const serverDir = resolve(import.meta.dirname, "..");
const SERVICE = "s".repeat(40);
const GOOD = `sk-proj-${"v".repeat(36)}KEYG`;

const freePort = () =>
  new Promise<number>((ok, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => ok(port));
    });
  });

// ---------- the stand-in vendor ----------
const seen: Array<{ method: string; path: string; auth: string; body: any }> = [];
const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => ok(b));
  });
const vendor = createHttp(async (req, res) => {
  const raw = await readBody(req);
  const body = raw ? JSON.parse(raw) : null;
  const auth = String(req.headers.authorization ?? "");
  seen.push({ method: req.method ?? "", path: req.url ?? "", auth, body });
  const send = (status: number, json: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  };
  if (auth !== `Bearer ${GOOD}`) return send(401, { error: { message: "Incorrect API key provided" } });
  if (req.url === "/v1/models") return send(200, { data: [{ id: "gpt-test-1" }, { id: "gpt-test-2" }, { id: "text-embedding-3-small" }] });
  if (req.url === "/v1/chat/completions") {
    const answered = (body.messages as Array<{ role: string }>).some((m) => m.role === "tool");
    if (!answered) return send(200, { choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read_board", arguments: "{}" } }] } }], usage: { prompt_tokens: 10, completion_tokens: 3 } });
    return send(200, { choices: [{ finish_reason: "stop", message: { content: "Read it: all quiet on the grid." } }], usage: { prompt_tokens: 20, completion_tokens: 8 } });
  }
  send(404, { error: { message: "no such route" } });
});
await new Promise<void>((ok) => vendor.listen(0, "127.0.0.1", ok));
const vendorBase = `http://127.0.0.1:${(vendor.address() as AddressInfo).port}/v1`;

let child: ChildProcess;
let base = "";
let home = "";
const said = { out: "" };

before(async () => {
  home = mkdtempSync(join(tmpdir(), "foundation-vendors-"));
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(FOUNDATION_|SLACK_|ANTHROPIC_|GOOGLE_|GITHUB_|MESHY_|T3)/.test(k)) env[k] = v;
  Object.assign(env, {
    FOUNDATION_PORT: String(port),
    FOUNDATION_ROOT: home,
    FOUNDATION_EXIT_WITH_PARENT: "1",
    FOUNDATION_STARTER_DIR: "",
    FOUNDATION_DEV_LOGIN: "1",
    FOUNDATION_ALLOWLIST: "@example.test",
    FOUNDATION_ADMIN_EMAILS: "boss@example.test",
    FOUNDATION_SERVICE_TOKEN: SERVICE,
    FOUNDATION_CLAUDE_CLI: join(home, "no-claude"),
    FOUNDATION_VENDOR_BASE_OPENAI: vendorBase,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
    T3_CLI: join(home, "no-t3"),
    T3_URL: "http://127.0.0.1:9",
    FACTORYFORM_URL: "http://127.0.0.1:9",
  });
  child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: serverDir, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  child.stdout!.on("data", (d) => (said.out += d));
  child.stderr!.on("data", (d) => (said.out += d));
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 1200 && child.exitCode === null; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the server didn't come up:\n${said.out}`);
});

after(async () => {
  child?.stdin?.end();
  child?.kill();
  await new Promise<void>((ok) => vendor.close(() => ok()));
});

async function call(method: string, path: string, opts: { cookie?: string; bearer?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) Object.assign(headers, { cookie: opts.cookie, origin: "http://localhost:1430" });
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* a stream */
  }
  return { status: res.status, text, json, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const signIn = async (email: string) => (await call("POST", "/auth/dev", { body: { email, name: email.split("@")[0] } })).cookie;

const CHANGES: Array<[string, string, unknown]> = [
  ["PUT", "/api/agents/vendors/openai/key", { key: GOOD }],
  ["DELETE", "/api/agents/vendors/openai/key", { confirm: true }],
  ["PUT", "/api/agents/vendors/openai/model", { model: "gpt-test-2" }],
];

test("each vendor is a kind of its own on the list, not ready until an admin adds its key; only an admin, in person, changes one", async () => {
  const ada = await signIn("ada@example.test");
  const list = await call("GET", "/api/agents/available", { cookie: ada });
  const keys = (list.json.agents as Array<{ key: string; kind: string; provider: string; ready: boolean }>).filter((a) => a.key.startsWith("api:"));
  assert.deepEqual(
    keys.map((a) => [a.key, a.kind, a.provider, a.ready]),
    [
      ["api:openai", "openai-api", "chatgpt", false],
      ["api:gemini", "gemini-api", "gemini", false],
      ["api:kimi", "kimi-api", "kimi", false],
      ["api:amazon", "amazon-api", "amazon", false],
    ],
  );
  const st = await call("GET", "/api/agents/vendors", { cookie: ada });
  assert.equal(st.status, 200, st.text);
  assert.equal(st.json.vendors.length, 4);
  assert.ok(st.json.vendors.every((v: { configured: boolean }) => !v.configured));
  const agent = (await call("POST", "/api/agent/token", { cookie: ada })).json.token as string;
  for (const bearer of [agent, SERVICE]) {
    assert.equal((await call("GET", "/api/agents/vendors", { bearer })).status, 403);
    for (const [method, path, body] of CHANGES) assert.equal((await call(method, path, { bearer, body })).status, 403, `${method} ${path}`);
  }
  for (const [method, path, body] of CHANGES) {
    const r = await call(method, path, { cookie: ada, body });
    assert.equal(r.status, 403, `${method} ${path}: ${r.text}`);
    assert.match(r.json.error, /Only an admin/);
  }
  assert.equal((await call("PUT", "/api/agents/vendors/nobody/key", { cookie: await signIn("boss@example.test"), body: { key: GOOD } })).status, 404);
});

test("a vendor seat with no key says so and asks nothing of anyone", async () => {
  const ada = await signIn("ada@example.test");
  const seated = await call("POST", "/api/boards/company/agents", { cookie: ada, body: { place: "*", agent: "api:gemini" } });
  assert.equal(seated.status, 200, seated.text);
  assert.equal(seated.json.seat.kind, "gemini-api");
  const before = seen.length;
  const r = await call("POST", "/api/agent", { cookie: ada, body: { board: "company", prompt: "hello", seat: seated.json.seat.id, runtime: "api" } });
  assert.match(r.text, /runs on Google's API, and no key is set/);
  assert.equal(seen.length, before, "nothing was sent anywhere");
  await call("POST", "/api/boards/company/agents/remove", { cookie: ada, body: { place: "*", agent: seated.json.seat.id } });
});

test("the key: checked against the vendor, sealed, never said back or logged; the model follows the vendor's list; forgetting needs confirm", async () => {
  const boss = await signIn("boss@example.test");
  const ada = await signIn("ada@example.test");
  assert.equal((await call("PUT", "/api/agents/vendors/openai/key", { cookie: boss, body: { key: "not a key" } })).status, 400, "a typo is refused before anything is sent");
  const wrong = await call("PUT", "/api/agents/vendors/openai/key", { cookie: boss, body: { key: `sk-proj-${"w".repeat(40)}` } });
  assert.equal(wrong.status, 400, wrong.text);
  assert.match(wrong.json.error, /didn't accept that key/);
  const put = await call("PUT", "/api/agents/vendors/openai/key", { cookie: boss, body: { key: GOOD } });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.vendor.configured, true);
  assert.equal(put.json.vendor.last4, "KEYG");
  assert.equal(put.json.vendor.model, "gpt-test-1", "the best model the key can use (none of the built-in ones are on its list)");
  const piece = GOOD.slice(8, 36);
  for (const r of [put, await call("GET", "/api/agents/vendors", { cookie: ada }), await call("GET", "/api/agents/available", { cookie: ada })]) assert.ok(!r.text.includes(piece), "never in a response");
  const models = await call("GET", "/api/agents/vendors/openai/models", { cookie: ada });
  assert.deepEqual(models.json, { models: ["gpt-test-1", "gpt-test-2"], source: "live" }, "chat models only");
  assert.equal((await call("PUT", "/api/agents/vendors/openai/model", { cookie: boss, body: { model: "gpt-imaginary" } })).status, 400);
  assert.equal((await call("PUT", "/api/agents/vendors/openai/model", { cookie: boss, body: { model: "gpt-test-2" } })).json.vendor.model, "gpt-test-2");
  assert.ok(seen.every((s) => !s.path.includes(piece)), "the key never in a URL");
  const db = new DatabaseSync(join(home, "data", "foundation.db"), { readOnly: true });
  const rows = JSON.stringify(db.prepare("select * from agent_settings").all());
  const audit = JSON.stringify(db.prepare("select * from audit_log").all());
  db.close();
  assert.ok(!rows.includes(piece), "sealed at rest");
  assert.ok(!audit.includes(piece) && audit.includes("api:openai"), "the audit names the vendor, never the key");
  assert.ok(!said.out.includes(piece), "never in the server's output");
});

test("a ChatGPT seat runs on OpenAI's API with the board tools, on its own model; another seat's model must be the vendor's", async () => {
  const ada = await signIn("ada@example.test");
  assert.equal((await call("POST", "/api/boards/company/agents", { cookie: ada, body: { place: "*", agent: "api:openai", model: "claude-opus-5-5" } })).status, 400, "a Claude model is not OpenAI's");
  const seated = await call("POST", "/api/boards/company/agents", { cookie: ada, body: { place: "*", agent: "api:openai", model: "gpt-test-1" } });
  assert.equal(seated.status, 200, seated.text);
  assert.equal(seated.json.seat.model, "gpt-test-1");
  const before = seen.length;
  const r = await call("POST", "/api/agent", { cookie: ada, body: { board: "company", prompt: "what's on the grid?", seat: seated.json.seat.id } });
  assert.match(r.text, /"type":"tool","name":"read_board"/);
  assert.match(r.text, /all quiet on the grid/);
  assert.match(r.text, /"type":"done","runtime":"vendor"/);
  const asks = seen.slice(before).filter((s) => s.path === "/v1/chat/completions");
  assert.equal(asks.length, 2, "asked, then answered the tool");
  assert.equal(asks[0].body.model, "gpt-test-1", "the seat's own model");
  assert.ok(asks[0].body.tools.some((t: { function: { name: string } }) => t.function.name === "read_board"), "the board tools");
  const tool = (asks[1].body.messages as Array<{ role: string; tool_call_id?: string; content: string }>).find((m) => m.role === "tool");
  assert.equal(tool?.tool_call_id, "call_1");
  assert.ok(tool!.content.length > 10, "the board went back to the model");
  // forgetting the key needs confirm, then the seat stops
  const boss = await signIn("boss@example.test");
  assert.equal((await call("DELETE", "/api/agents/vendors/openai/key", { cookie: boss, body: {} })).status, 400);
  assert.equal((await call("DELETE", "/api/agents/vendors/openai/key", { cookie: boss, body: { confirm: true } })).json.vendor.configured, false);
  const after = await call("POST", "/api/agent", { cookie: ada, body: { board: "company", prompt: "again", seat: seated.json.seat.id } });
  assert.match(after.text, /no key is set/);
});
