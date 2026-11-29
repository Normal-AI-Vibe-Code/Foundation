/**
 * A person's read-only link to another service's MCP server, by the standard MCP authorization
 * (the 2025-11-25 spec): a public OAuth client registered for each connection (dynamic registration),
 * an authorization code with PKCE (S256) that the person approves on the service's own page, then an
 * access token and a refresh token, kept per person.
 *
 * It is flowformlink.ts made general, for HyperForm first (hyperform.ts); Flowform keeps its own copy for now.
 *
 * Rules (the same as Flowform's):
 *  - **Read only.** The link asks for its service's reading scope and nothing else, and `call` only
 *    calls the tools named in `readTools`, so a token that somehow could write is never asked to.
 *  - **A person connects it**, from their browser or desktop app; nobody reads the service as someone else.
 *  - The tokens are replayed, so they are sealed at rest (AES-256-GCM, flowformlink.ts `seal`) and never
 *    leave the server: not in a URL, a response or a log.
 *  - A rotated refresh token is written before the access token it came with is used (HyperForm revokes
 *    the whole connection when a used refresh token comes back).
 *  - Disconnect revokes the tokens at the service, then forgets them.
 */

import { createHash, randomBytes } from "node:crypto";
import { db, one, run } from "./db.ts";
import { HttpError } from "./http.ts";
import { callMcpTool } from "./mcpclient.ts";
import { guardEgress } from "./egressguard.ts";
import { seal, unseal } from "./flowformlink.ts";
import { config } from "./config.ts";

export interface McpLinkSpec {
  /** a short id for tables and paths: [a-z]+ */
  id: string;
  /** the service's name, as people read it */
  name: string;
  /** where the service is, without a trailing slash */
  base: () => string;
  /** the scope asked for: reading only */
  scope: string;
  /** the only tools `call` will call */
  readTools: ReadonlySet<string>;
  /** where Foundation's settings for it are, for "connect it again in …" */
  where: string;
}

interface AuthServer {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
}

interface TokenAnswer {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

export interface LinkStatus {
  connected: boolean;
  server: string;
  scope?: string;
  connectedAt?: number;
}

const ATTEMPT_MS = 10 * 60_000;
const sha = (s: string) => createHash("sha256").update(s).digest();

export function makeMcpLink(spec: McpLinkSpec) {
  if (!/^[a-z]+$/.test(spec.id)) throw new Error("an MCP link's id is lowercase letters");
  const table = `${spec.id}_links`;
  db.exec(`create table if not exists ${table} (
    user_id text primary key, access text not null, refresh text, expires_at integer not null,
    scope text not null default '', connected_at integer not null, client_id text not null
  )`);

  const base = () => spec.base().replace(/\/$/, "");
  const mcpUrl = () => `${base()}/mcp`;
  const redirectUri = () => `${config.publicUrl.replace(/\/$/, "")}/auth/${spec.id}/link/callback`;

  async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new HttpError(502, `${spec.name} (${new URL(url).host}) can't be reached from here`);
    }
    const text = await res.text();
    if (!res.ok) throw new HttpError(502, `${spec.name} answered ${res.status} at ${new URL(url).pathname}${text && text.length < 200 ? `: ${text}` : ""}`);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new HttpError(502, `${spec.name}'s answer at ${new URL(url).pathname} wasn't JSON`);
    }
  }

  let meta: { at: number; base: string; v: AuthServer } | null = null;
  async function authServer(): Promise<AuthServer> {
    if (meta && meta.base === base() && Date.now() - meta.at < 3600_000) return meta.v;
    const v = await getJson<AuthServer>(`${base()}/.well-known/oauth-authorization-server`);
    // every endpoint must be the service's own: a token is only ever sent to the server it's for
    for (const u of [v.authorization_endpoint, v.token_endpoint, v.registration_endpoint, v.revocation_endpoint])
      if (u && new URL(u).origin !== new URL(base()).origin) throw new HttpError(502, `${spec.name}'s sign-in points at another server; not following it`);
    meta = { at: Date.now(), base: base(), v };
    return v;
  }

  /** Foundation as a public client, registered afresh for each connection; the link keeps the id for its refreshes */
  async function registerClient(): Promise<string> {
    const as = await authServer();
    if (!as.registration_endpoint) throw new HttpError(502, `${spec.name} doesn't register clients, so Foundation can't connect to it`);
    const reg = await getJson<{ client_id: string }>(as.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Foundation",
        redirect_uris: [redirectUri()],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: spec.scope,
      }),
    });
    if (!reg.client_id) throw new HttpError(502, `${spec.name} registered Foundation without a client id`);
    return reg.client_id;
  }

  /** sign-ins in flight: state (hashed) → who started it and the PKCE verifier. Ten minutes, spent once, in memory. */
  const attempts = new Map<string, { userId: string; verifier: string; clientId: string; at: number }>();

  /** the address to send this person's browser to: the service's own approval page */
  async function beginLink(userId: string): Promise<{ url: string }> {
    const as = await authServer();
    const id = await registerClient();
    for (const [k, a] of attempts) if (Date.now() - a.at > ATTEMPT_MS) attempts.delete(k);
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    attempts.set(sha(state).toString("hex"), { userId, verifier, clientId: id, at: Date.now() });
    const u = new URL(as.authorization_endpoint);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", id);
    u.searchParams.set("redirect_uri", redirectUri());
    u.searchParams.set("scope", spec.scope);
    u.searchParams.set("state", state);
    u.searchParams.set("code_challenge", sha(verifier).toString("base64url"));
    u.searchParams.set("code_challenge_method", "S256");
    u.searchParams.set("resource", mcpUrl());
    return { url: u.toString() };
  }

  function keep(userId: string, t: TokenAnswer, clientId: string, connectedAt = Date.now()) {
    const old = one<{ refresh: string | null }>(`select refresh from ${table} where user_id = ?`, userId);
    run(
      `insert or replace into ${table} (user_id, access, refresh, expires_at, scope, connected_at, client_id) values (?, ?, ?, ?, ?, ?, ?)`,
      userId,
      seal(t.access_token),
      // a refresh that doesn't hand back a new refresh token keeps the old one
      t.refresh_token ? seal(t.refresh_token) : (old?.refresh ?? null),
      Date.now() + (t.expires_in ?? 3600) * 1000,
      t.scope ?? spec.scope,
      connectedAt,
      clientId,
    );
  }

  async function tokenRequest(params: Record<string, string>, clientId: string): Promise<TokenAnswer> {
    const as = await authServer();
    const t = await getJson<TokenAnswer>(as.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: clientId, resource: mcpUrl() }).toString(),
    });
    if (!t.access_token) throw new HttpError(502, `${spec.name} answered without a token`);
    return t;
  }

  /** the service sent the person back: trade the code for their tokens. Returns whose link it is. */
  async function finishLink(code: string, state: string): Promise<string> {
    const k = sha(state || "").toString("hex");
    const a = attempts.get(k);
    attempts.delete(k);
    if (!a || Date.now() - a.at > ATTEMPT_MS) throw new HttpError(400, `That ${spec.name} sign-in expired or was already used. Start it again from Foundation.`);
    if (!code) throw new HttpError(400, `${spec.name} didn't send a code`);
    const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), code_verifier: a.verifier }, a.clientId);
    // a token that came back able to write is not kept: Foundation asked to read, and reads only
    const granted = (t.scope ?? spec.scope).split(/\s+/).filter(Boolean);
    const asked = new Set(spec.scope.split(/\s+/));
    if (granted.some((s) => !asked.has(s))) {
      await revoke(a.clientId, [t.refresh_token, t.access_token]);
      throw new HttpError(400, `${spec.name} gave more than reading (${granted.join(" ")}), so Foundation didn't keep it. Connect again and choose Read only.`);
    }
    keep(a.userId, t, a.clientId);
    return a.userId;
  }

  function linkStatus(userId: string): LinkStatus {
    const row = one<{ scope: string; connected_at: number }>(`select scope, connected_at from ${table} where user_id = ?`, userId);
    const server = new URL(base()).host;
    return row ? { connected: true, server, scope: row.scope, connectedAt: row.connected_at } : { connected: false, server };
  }

  const refreshing = new Map<string, Promise<string>>();

  /** this person's access token, refreshed when it's within a minute of expiring (one refresh at a time per person) */
  async function accessToken(userId: string, force = false): Promise<string> {
    const row = one<{ access: string; refresh: string | null; expires_at: number; connected_at: number; client_id: string }>(
      `select access, refresh, expires_at, connected_at, client_id from ${table} where user_id = ?`,
      userId,
    );
    if (!row) throw new HttpError(409, `${spec.name} isn't connected for you yet. Connect it in ${spec.where}.`);
    if (!force && row.expires_at - Date.now() > 60_000) return unseal(row.access);
    if (!row.refresh) {
      run(`delete from ${table} where user_id = ?`, userId);
      throw new HttpError(409, `Your ${spec.name} connection expired. Connect it again in ${spec.where}.`);
    }
    let p = refreshing.get(userId);
    if (!p) {
      p = (async () => {
        try {
          const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: unseal(row.refresh!) }, row.client_id);
          keep(userId, t, row.client_id, row.connected_at);
          return t.access_token;
        } catch (e) {
          // the service refused the refresh token (revoked there, or expired): the link is over
          if (e instanceof HttpError && /answered 4\d\d/.test(e.message)) {
            run(`delete from ${table} where user_id = ?`, userId);
            throw new HttpError(409, `Your ${spec.name} connection was ended on ${spec.name}'s side. Connect it again in ${spec.where}.`);
          }
          throw e;
        } finally {
          refreshing.delete(userId);
        }
      })();
      refreshing.set(userId, p);
    }
    return p;
  }

  const unauthorized = (e: unknown) => /\b401\b|unauthori[sz]ed/i.test((e as Error)?.message ?? "");

  /** call one of the service's reading tools as this person; an access token it no longer takes is refreshed once */
  async function call(userId: string, name: string, args: Record<string, unknown> = {}) {
    if (!spec.readTools.has(name)) throw new HttpError(400, `Foundation only reads ${spec.name}; ${name} isn't one of the tools it calls`);
    guardEgress(spec.name); // an agent's call reaches the service only where a person allowed it (egress.ts)
    // a service that never answers costs 20 s, not a person's request held open for ever
    const go = async (force: boolean) => {
      const headers = { authorization: `Bearer ${await accessToken(userId, force)}` };
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(() => no(new HttpError(504, `${spec.name} didn't answer ${name} within 20 s`)), 20_000);
      });
      try {
        return await Promise.race([callMcpTool(mcpUrl(), name, args, headers), late]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      return await go(false);
    } catch (e) {
      if (e instanceof HttpError || !unauthorized(e)) throw e;
      return go(true);
    }
  }

  async function revoke(clientId: string, tokens: Array<string | null | undefined>) {
    try {
      const as = await authServer();
      if (!as.revocation_endpoint) return;
      for (const token of tokens) {
        if (!token) continue;
        await fetch(as.revocation_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token, client_id: clientId }).toString(),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => {});
      }
    } catch {
      /* unreachable: the tokens are gone from here either way */
    }
  }

  /** end the link: forget the tokens here, then revoke them at the service (best effort) */
  async function unlink(userId: string): Promise<void> {
    const row = one<{ access: string; refresh: string | null; client_id: string }>(`select access, refresh, client_id from ${table} where user_id = ?`, userId);
    if (!row) return;
    run(`delete from ${table} where user_id = ?`, userId);
    await revoke(row.client_id, [row.refresh ? unseal(row.refresh) : null, unseal(row.access)]);
  }

  /** the page the person lands on after the service sends them back */
  function landingPage(ok: boolean, message: string): string {
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Foundation · ${esc(spec.name)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f3ec;color:#201e19;font:400 14px/1.5 system-ui,sans-serif}
main{max-width:420px;padding:32px}h1{font-size:20px;margin:0 0 8px;letter-spacing:-.01em}p{margin:0;color:#5f5b51}b{color:${ok ? "#2e7d54" : "#b3261e"}}
@media (prefers-color-scheme:dark){body{background:#0a111f;color:#e6ecf7}p{color:#94a2b9}}</style>
<main><h1><b>${ok ? "✓" : "!"}</b> ${esc(ok ? `${spec.name} is connected` : `${spec.name} didn't connect`)}</h1><p>${esc(message)}</p></main>
<script>try{window.opener&&window.opener.postMessage({type:"foundation:${spec.id}-link",ok:${ok}},"*")}catch(e){}${ok ? "setTimeout(function(){window.close()},1200)" : ""}</script>`;
  }

  return { mcpUrl, redirectUri, beginLink, finishLink, linkStatus, call, unlink, landingPage, table };
}
