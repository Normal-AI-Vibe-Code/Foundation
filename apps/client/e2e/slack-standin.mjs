// A stand-in Slack for checks (SLACK_API_BASE): search.files, files.info and
// downloads, serving real PNGs — a few about the Airform PTHP, one not.
// For the Slack board it also has channels with top-level messages (some with
// those pictures), a channel the app isn't in, and POST /_post, which says
// something in a channel (with a new picture when file=1), as a person would.
// For ChatForm's Slack bridge (chatform-slack.spec.ts) it also takes chat.postMessage / update / delete
// (GET /_sent lists what Foundation posted), answers conversations.replies, auth.test with its scopes,
// and plays Google's OAuth and a small Gmail under /accounts, /oauth and /google (never the real ones).
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";

const port = Number(process.argv[2] ?? 4440);
const base = `http://127.0.0.1:${port}`;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
/** a w×h picture: a soft diagonal gradient between two colours, with a band — enough to tell them apart */
function png(w, h, a, b) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = [0];
    for (let x = 0; x < w; x++) {
      const t = (x / w + y / h) / 2;
      const band = Math.abs(y - h * 0.62) < h * 0.04 ? 0.35 : 0;
      for (let k = 0; k < 3; k++) row.push(Math.round(a[k] * (1 - t) + b[k] * t + 255 * band) & 255);
    }
    rows.push(Buffer.from(row));
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const FILES = [
  { id: "F1", name: "pthp-stack-rev3.png", title: "Airform PTHP stack, rev 3", w: 480, h: 320, ts: 1_789_500_000, a: [50, 91, 180], b: [143, 118, 238], who: "noa" },
  { id: "F2", name: "pthp-thermal-map.png", title: "Airform PTHP thermal map", w: 320, h: 420, ts: 1_790_400_000, a: [200, 122, 28], b: [228, 87, 78], who: "kai" },
  { id: "F3", name: "pthp-manifold.png", title: "PTHP manifold, printed", w: 420, h: 420, ts: 1_791_100_000, a: [46, 125, 84], b: [42, 176, 190], who: "noa" },
  { id: "F4", name: "pthp-airflow.png", title: "Airform PTHP airflow test", w: 520, h: 300, ts: 1_791_900_000, a: [100, 116, 139], b: [84, 184, 238], who: "josh" },
  { id: "F5", name: "lunch.png", title: "Team lunch", w: 300, h: 300, ts: 1_789_000_000, a: [192, 122, 16], b: [46, 93, 67], who: "noa" },
];
const meta = (f) => ({ id: f.id, name: f.name, title: f.title, mimetype: "image/png", timestamp: f.ts, username: f.who, channels: ["airform-pthp"], permalink: `https://slack.example/${f.id}`, url_private_download: `${base}/download/${f.id}` });

// ---------- channels (the Slack board) ----------
const PEOPLE = { U1: "Noa", U2: "Kai", U3: "Josh" };
const CHANNELS = [
  { id: "C0AIRFORM1", name: "airform-pthp", is_private: false, is_member: true, topic: { value: "The packaged terminal heat pump" } },
  { id: "C0GENERAL1", name: "general", is_private: false, is_member: true, topic: { value: "" } },
  { id: "C0FACTORY1", name: "factory-floor", is_private: false, is_member: true, topic: { value: "" } },
  { id: "C0RANDOM01", name: "random", is_private: false, is_member: false, topic: { value: "" } },
];
const HISTORY = new Map(CHANNELS.map((c) => [c.id, []]));
let clock = 1_794_400_000;
const say = (channel, user, text, extra = {}) => {
  clock += 420;
  HISTORY.get(channel).unshift({ ts: `${clock}.000100`, user, text, ...extra });
};
const shared = (f) => ({ id: f.id, name: f.name, title: f.title, mimetype: "image/png", url_private_download: `${base}/download/${f.id}` });
say("C0AIRFORM1", "U1", "Stack rev 3 is up. Thinner lip, same fan.", { subtype: "file_share", files: [shared(FILES[0])] });
say("C0AIRFORM1", "U2", "Thermal map from last night's run: the hot spot moved to the manifold.", { subtype: "file_share", files: [shared(FILES[1])], reply_count: 5 });
say("C0AIRFORM1", "U1", "Printed the manifold. Fits, but the gasket seat is tight.", { subtype: "file_share", files: [shared(FILES[2])] });
say("C0AIRFORM1", "U3", "Airflow test Friday 2pm. Kai, can you bring the anemometer?", { reply_count: 2 });
say("C0AIRFORM1", "U3", "Airflow rig is ready.", { subtype: "file_share", files: [shared(FILES[3])] });
say("C0GENERAL1", "U3", "Office closed Monday.");
say("C0GENERAL1", "U1", "Friday demo moved to 3pm so the Kapaʻa folks can dial in.", { reply_count: 4 });
say("C0GENERAL1", "U2", "Lunch is on the lanai today.", { subtype: "file_share", files: [shared(FILES[4])] });
say("C0FACTORY1", "U2", "Line 2 is back up after the bearing swap.");
say("C0FACTORY1", "U1", "Vane stock arrives Thursday: 400 blanks.", { reply_count: 1 });
say("C0RANDOM01", "U2", "Surf's up.");
let made = 0;
/** what Foundation posted (chat.postMessage, update, delete), for checks */
const SENT = [];
const TINTS = [[[143, 118, 238], [50, 91, 180]], [[228, 87, 78], [200, 122, 28]], [[42, 176, 190], [46, 125, 84]], [[84, 184, 238], [100, 116, 139]]];

createServer((req, res) => {
  const url = new URL(req.url ?? "/", base);
  // the stand-in live app the checks put on cards (helpers.ts FRAME): a page on another origin than Foundation's
  if (url.pathname === "/e2e/frame.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(readFileSync(new URL("./frame.html", import.meta.url)));
  }
  // a stand-in for an app behind a sign-in (pages.spec.ts): a still page with words, a link and a field
  if (url.pathname === "/e2e/page.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(
      `<!doctype html><meta charset="utf-8"><title>DeployForm (stand-in)</title><style>body{margin:0;font:16px system-ui;background:#f4f1ea;color:#1c2330}header{padding:20px 28px;background:#1c2330;color:#f4f1ea;font-weight:600}main{padding:28px}td,th{padding:8px 18px 8px 0;text-align:left}input{font:inherit;padding:6px 10px}</style>` +
        `<header>DeployForm</header><main><h1>Customers</h1><p>Three customers are being deployed.</p>` +
        `<table><tr><th>Customer</th><th>Stage</th></tr><tr><td>Kapaa Works</td><td>Installing</td></tr><tr><td>Hilo Air</td><td>Commissioned</td></tr><tr><td>Lanai Cold</td><td>Quoted</td></tr></table>` +
        `<p><input id="q" placeholder="Find a customer"> <a href="/e2e/page.html?all=1">Show all</a></p><p id="typed"></p>` +
        // fixed where a check can find it on the picture: a button at (20,80)–(220,130), a field at (240,80)–(440,130)
        `<button id="press" style="position:fixed;left:20px;top:80px;width:200px;height:50px;font:inherit">Mark installed</button><input id="f" placeholder="A note" style="position:fixed;left:240px;top:80px;width:200px;height:50px;box-sizing:border-box;font:inherit">` +
        `<p><span id="presses">0 marked</span> · <span id="noted">no note</span> · keys: <span id="keys"></span></p>` +
        `<div style="height:1600px"></div>` +
        `<script>q.addEventListener("input", () => (typed.textContent = "Finding: " + q.value));let n=0;press.addEventListener("click", () => (presses.textContent = ++n + " marked"));f.addEventListener("input", () => (noted.textContent = "Note: " + f.value));` +
        `addEventListener("keydown", (e) => { if (e.target === document.body) keys.textContent += e.key + " "; });addEventListener("wheel", () => (document.title = "DeployForm (stand-in) scrolled"), { once: true })</script></main>`,
    );
  }
  // a stand-in for PartForm's parts list (neuron.spec.ts): a table whose cells hold pictures and links to files
  if (url.pathname === "/e2e/parts.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(
      `<!doctype html><meta charset="utf-8"><title>PartForm (stand-in)</title><style>body{margin:0;font:16px system-ui;background:#f4f1ea;color:#1c2330}main{padding:28px}td,th{padding:8px 18px 8px 0;text-align:left}img{width:48px;height:48px}</style>` +
        `<main><h1>Parts</h1><table><tr><th>Part</th><th>Picture</th><th>Drawing</th><th>Qty</th></tr>` +
        `<tr><td>Expansion valve</td><td><img src="/e2e/part-1.png" alt="valve"></td><td><a href="/e2e/files/valve.step">valve.step</a></td><td>2</td></tr>` +
        `<tr><td>Fan hub</td><td><img src="/e2e/part-2.png" alt="fan hub"></td><td><a href="/e2e/files/fan-hub.pdf">Fan hub drawing</a></td><td>1</td></tr>` +
        `</table></main>`,
    );
  }
  if (/^\/e2e\/part-\d\.png$/.test(url.pathname)) {
    const [a, b] = TINTS[Number(url.pathname.match(/\d/)[0]) % TINTS.length];
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(png(96, 96, a, b));
  }
  if (url.pathname.startsWith("/e2e/files/")) {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    return res.end("ISO-10303-21;");
  }
  // the stand-in's own door, for checks: someone says something in a channel
  if (url.pathname === "/_post") {
    const ch = CHANNELS.find((c) => c.id === url.searchParams.get("channel") || c.name === url.searchParams.get("channel"));
    if (!ch) return res.writeHead(404).end("no such channel");
    const extra = {};
    if (url.searchParams.get("file")) {
      const [a, b] = TINTS[made % TINTS.length];
      const f = { id: `N${++made}`, name: `posted-${made}.png`, title: url.searchParams.get("title") ?? undefined, w: 360 + (made % 3) * 60, h: 260 + (made % 2) * 160, ts: clock, a, b, who: "kai" };
      FILES.push(f);
      Object.assign(extra, { subtype: "file_share", files: [shared(f)] });
    }
    // said now (the seeded history sits in the past; a linked channel only takes what's said after the link)
    clock = Math.max(clock, Math.floor(Date.now() / 1000));
    say(ch.id, url.searchParams.get("user") ?? "U2", url.searchParams.get("text") ?? "", extra);
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ ok: true, channel: ch.id, ts: HISTORY.get(ch.id)[0].ts }));
  }
  // what Foundation posted to Slack (checks read it)
  if (url.pathname === "/_sent") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ ok: true, sent: SENT }));
  }
  // ----- a stand-in Google: the consent page approves at once and sends the browser back with a code -----
  if (url.pathname === "/accounts/o/oauth2/v2/auth") {
    const back = new URL(url.searchParams.get("redirect_uri") ?? "http://127.0.0.1:9/");
    back.searchParams.set("code", "standin-code");
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (url.pathname === "/oauth/token" || url.pathname === "/oauth/revoke") {
    req.resume();
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(url.pathname === "/oauth/revoke" ? {} : { access_token: "ya29.standin", refresh_token: "1//standin-refresh", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send" }));
  }
  if (url.pathname.startsWith("/google/gmail/v1/users/me/")) {
    res.setHeader("content-type", "application/json");
    const rest = url.pathname.slice("/google/gmail/v1/users/me".length);
    if (rest === "/profile") return res.end(JSON.stringify({ emailAddress: "admin@normal.dev", historyId: "1000" }));
    if (rest === "/labels") return res.end(JSON.stringify({ labels: [{ id: "Label_7", name: "Foundation" }] }));
    if (rest === "/threads") return res.end(JSON.stringify({ threads: [] }));
    if (rest === "/history") return res.end(JSON.stringify({ history: [], historyId: "1000" }));
    return res.writeHead(404).end(JSON.stringify({ error: { message: "not here" } }));
  }
  if (!/^Bearer xox[bp]-/.test(req.headers.authorization ?? "")) return res.writeHead(401).end();
  res.setHeader("content-type", "application/json");
  if (url.pathname === "/conversations.list") return res.end(JSON.stringify({ ok: true, channels: CHANNELS }));
  if (url.pathname === "/conversations.info") {
    const ch = CHANNELS.find((c) => c.id === url.searchParams.get("channel"));
    return res.end(JSON.stringify(ch ? { ok: true, channel: ch } : { ok: false, error: "channel_not_found" }));
  }
  if (url.pathname === "/conversations.history") {
    const ch = CHANNELS.find((c) => c.id === url.searchParams.get("channel"));
    if (!ch) return res.end(JSON.stringify({ ok: false, error: "channel_not_found" }));
    if (!ch.is_member) return res.end(JSON.stringify({ ok: false, error: "not_in_channel" }));
    let top = HISTORY.get(ch.id).filter((m) => !m.thread_ts || m.thread_ts === m.ts);
    const latest = url.searchParams.get("latest");
    if (latest) top = top.filter((m) => (url.searchParams.get("inclusive") ? Number(m.ts) <= Number(latest) : Number(m.ts) < Number(latest)));
    return res.end(JSON.stringify({ ok: true, messages: top }));
  }
  if (url.pathname === "/conversations.join") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const ch = CHANNELS.find((c) => c.id === JSON.parse(body || "{}").channel);
      if (ch) ch.is_member = true;
      res.end(JSON.stringify(ch ? { ok: true } : { ok: false, error: "channel_not_found" }));
    });
    return;
  }
  if (url.pathname === "/conversations.replies") {
    const ch = CHANNELS.find((c) => c.id === url.searchParams.get("channel"));
    const root = url.searchParams.get("ts");
    return res.end(JSON.stringify({ ok: true, messages: (HISTORY.get(ch?.id) ?? []).filter((m) => m.ts === root || m.thread_ts === root).reverse() }));
  }
  if (/^\/chat\.(postMessage|update|delete)$/.test(url.pathname)) {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const b = JSON.parse(body || "{}");
      const ch = CHANNELS.find((c) => c.id === b.channel);
      if (!ch) return res.end(JSON.stringify({ ok: false, error: "channel_not_found" }));
      if (!ch.is_member) return res.end(JSON.stringify({ ok: false, error: "not_in_channel" }));
      const method = url.pathname.slice(1);
      SENT.push({ method, channel: ch.id, ...b });
      if (method === "chat.postMessage") {
        clock = Math.max(clock + 1, Math.floor(Date.now() / 1000));
        const ts = `${clock}.000200`;
        HISTORY.get(ch.id).unshift({ ts, bot_id: "B0FDN", subtype: "bot_message", username: b.username, text: b.text, metadata: b.metadata, ...(b.thread_ts ? { thread_ts: b.thread_ts } : {}) });
        return res.end(JSON.stringify({ ok: true, channel: ch.id, ts }));
      }
      if (method === "chat.update") for (const m of HISTORY.get(ch.id)) if (m.ts === b.ts) m.text = b.text;
      if (method === "chat.delete") HISTORY.set(ch.id, HISTORY.get(ch.id).filter((m) => m.ts !== b.ts));
      return res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  if (url.pathname === "/users.info") {
    const id = url.searchParams.get("user") ?? "";
    return res.end(JSON.stringify(PEOPLE[id] ? { ok: true, user: { name: id, profile: { display_name: PEOPLE[id] } } } : { ok: false, error: "user_not_found" }));
  }
  if (url.pathname === "/search.files") {
    const words = (url.searchParams.get("query") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const hits = FILES.filter((f) => words.every((w) => `${f.name} ${f.title}`.toLowerCase().includes(w)));
    return res.end(JSON.stringify({ ok: true, files: { matches: hits.map(meta) } }));
  }
  if (url.pathname === "/files.list") return res.end(JSON.stringify({ ok: true, files: FILES.map(meta) }));
  if (url.pathname === "/files.info") {
    const f = FILES.find((x) => x.id === url.searchParams.get("file"));
    return res.end(JSON.stringify(f ? { ok: true, file: meta(f) } : { ok: false, error: "file_not_found" }));
  }
  if (url.pathname === "/auth.test") {
    res.setHeader("x-oauth-scopes", "channels:read,groups:read,channels:history,groups:history,channels:join,chat:write,chat:write.customize,users:read,users:read.email,files:read,reactions:read");
    return res.end(JSON.stringify({ ok: true, team: "Form Industries (stand-in)", user: "foundation", bot_id: "B0FDN" }));
  }
  const d = /^\/download\/(\w+)$/.exec(url.pathname);
  if (d) {
    const f = FILES.find((x) => x.id === d[1]);
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(png(f.w, f.h, f.a, f.b));
  }
  res.writeHead(404).end(JSON.stringify({ ok: false, error: "unknown_method" }));
}).listen(port, "127.0.0.1", () => console.log(`stand-in Slack on ${base}`));
