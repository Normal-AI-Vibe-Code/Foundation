/**
 * Models from other labs, by API (2026-12-02, Josh: "add back Gemini, ChatGPT, Kimi, and … [Amazon's] open-weight
 * model … which I believe currently only can be operated by API"). Each is a kind of its own (agentkinds.ts), run by
 * Foundation itself on a key an admin stored here, through the vendor's OpenAI-compatible Chat Completions API and
 * the same board tools as Claude on the API (agent.ts runVendor). T3 stays the separate harness for agents that run
 * as programs on this computer (Codex, Antigravity…); nothing here goes through T3.
 *
 * | kind        | key          | where it is asked                                                    |
 * |-------------|--------------|----------------------------------------------------------------------|
 * | openai-api  | `api:openai` | OpenAI (ChatGPT's models), api.openai.com/v1                          |
 * | gemini-api  | `api:gemini` | Google's Gemini API, its OpenAI-compatible endpoint                   |
 * | kimi-api    | `api:kimi`   | Moonshot's Kimi, api.moonshot.ai/v1                                   |
 * | amazon-api  | `api:amazon` | Amazon Bedrock's OpenAI-compatible endpoint, in the region an admin picks (its open-weight models) |
 *
 * The same rules as Anthropic's key: sealed at rest, held unsealed in memory only, never returned (its last four
 * characters at most), never logged (the audit names the vendor, never the value), never in a child's environment
 * or a URL; set and cleared by an admin in person, checked against the vendor's model list before it is kept.
 * A vendor seat never falls through to another vendor or to Claude.
 *
 * Tests point a vendor at a stand-in with FOUNDATION_VENDOR_BASE_<VENDOR> (loopback only).
 */

import type { AgentKind, UserInfo } from "@foundation/protocol";
import { audit } from "./audit.ts";
import { scrub, store, stored } from "./agentkinds.ts";
import { HttpError } from "./http.ts";

export type Vendor = "openai" | "gemini" | "kimi" | "amazon";
export const VENDOR_LIST: Vendor[] = ["openai", "gemini", "kimi", "amazon"];

export interface VendorInfo {
  id: Vendor;
  kind: AgentKind;
  /** the agent key a seat carries */
  key: string;
  /** what a person calls it */
  label: string;
  /** the mark it wears (characters/providers.tsx) */
  provider: "chatgpt" | "gemini" | "kimi" | "amazon";
  /** whose API, in words */
  company: string;
  /** where a person makes a key */
  keyPage: string;
  /** the vendor's own words for its key, for the form */
  keyHint: string;
  /** a key's shape: a typo is refused before anything is sent */
  keyShape: RegExp;
  /** the models offered when the list can't be asked for, best first */
  builtin: string[];
  /** a model id that's for chat (the list has embeddings, images, audio …) */
  chatModel: RegExp;
  /** it needs a region (Amazon) */
  region?: boolean;
}

export const VENDORS: Record<Vendor, VendorInfo> = {
  openai: {
    id: "openai",
    kind: "openai-api",
    key: "api:openai",
    label: "ChatGPT",
    provider: "chatgpt",
    company: "OpenAI",
    keyPage: "https://platform.openai.com/api-keys",
    keyHint: "sk-…",
    keyShape: /^sk-[A-Za-z0-9_-]{20,400}$/,
    builtin: ["gpt-5.1", "gpt-5", "gpt-5-mini"],
    chatModel: /^(gpt-|o\d|chatgpt-)(?!.*(audio|realtime|transcribe|tts|image|search|embedding))/i,
  },
  gemini: {
    id: "gemini",
    kind: "gemini-api",
    key: "api:gemini",
    label: "Gemini",
    provider: "gemini",
    company: "Google",
    keyPage: "https://aistudio.google.com/apikey",
    keyHint: "AIza…",
    keyShape: /^[A-Za-z0-9_-]{30,200}$/,
    builtin: ["gemini-2.5-pro", "gemini-2.5-flash"],
    chatModel: /gemini-(?!.*(embedding|image|tts|audio|live))/i,
  },
  kimi: {
    id: "kimi",
    kind: "kimi-api",
    key: "api:kimi",
    label: "Kimi",
    provider: "kimi",
    company: "Moonshot",
    keyPage: "https://platform.moonshot.ai/console/api-keys",
    keyHint: "sk-…",
    keyShape: /^sk-[A-Za-z0-9_-]{20,400}$/,
    builtin: ["kimi-k2-thinking", "kimi-k2-0905-preview"],
    chatModel: /^(kimi|moonshot)/i,
  },
  amazon: {
    id: "amazon",
    kind: "amazon-api",
    key: "api:amazon",
    label: "Amazon",
    provider: "amazon",
    company: "Amazon Bedrock",
    keyPage: "https://console.aws.amazon.com/bedrock/home#/api-keys",
    keyHint: "a Bedrock API key",
    keyShape: /^[A-Za-z0-9+/=_.-]{20,2000}$/,
    builtin: [],
    chatModel: /./,
    region: true,
  },
};

const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;
const DEFAULT_REGION = "us-east-1";

export function vendorOfKind(kind: AgentKind | null | undefined): Vendor | null {
  return VENDOR_LIST.find((v) => VENDORS[v].kind === kind) ?? null;
}
export function vendorOfKey(key: string): Vendor | null {
  return VENDOR_LIST.find((v) => VENDORS[v].key === key) ?? null;
}

export function vendorRegion(v: Vendor): string {
  return stored(`${v}_region`) || DEFAULT_REGION;
}

/** where a vendor's OpenAI-compatible API is (a stand-in on loopback in tests) */
export function vendorBase(v: Vendor): string {
  const env = (process.env[`FOUNDATION_VENDOR_BASE_${v.toUpperCase()}`] ?? "").trim().replace(/\/+$/, "");
  if (env && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(env)) return env;
  switch (v) {
    case "openai":
      return "https://api.openai.com/v1";
    case "gemini":
      return "https://generativelanguage.googleapis.com/v1beta/openai";
    case "kimi":
      return "https://api.moonshot.ai/v1";
    case "amazon":
      return `https://bedrock-mantle.${vendorRegion(v)}.api.aws/v1`;
  }
}

/** the key, from the server's own store (never from a request after it was set) */
export function vendorKey(v: Vendor): string {
  return stored(`${v}_key`);
}

export function vendorModel(v: Vendor): string {
  return stored(`${v}_model`) || VENDORS[v].builtin[0] || "";
}

export interface VendorState {
  vendor: Vendor;
  label: string;
  company: string;
  configured: boolean;
  last4?: string;
  model: string;
  region?: string;
  keyPage: string;
  keyHint: string;
}

export function vendorState(v: Vendor): VendorState {
  const k = vendorKey(v);
  const i = VENDORS[v];
  return {
    vendor: v,
    label: i.label,
    company: i.company,
    configured: Boolean(k),
    ...(k.length >= 16 ? { last4: k.slice(-4) } : {}),
    model: vendorModel(v),
    ...(i.region ? { region: vendorRegion(v) } : {}),
    keyPage: i.keyPage,
    keyHint: i.keyHint,
  };
}

export function vendorStates(): VendorState[] {
  return VENDOR_LIST.map(vendorState);
}

/** a request to a vendor: the key as a bearer, never in the URL; the base from vendorBase only */
export async function vendorFetch(v: Vendor, path: string, init: { method?: string; body?: unknown; key?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Response> {
  const key = init.key ?? vendorKey(v);
  if (!key) throw new HttpError(409, `${VENDORS[v].label} has no API key here: an admin adds one in Settings → Agents.`);
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  init.signal?.addEventListener("abort", stop, { once: true });
  const t = init.timeoutMs ? setTimeout(stop, init.timeoutMs) : null;
  try {
    return await fetch(`${vendorBase(v)}${path}`, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: ctrl.signal,
      redirect: "error",
    });
  } finally {
    if (t) clearTimeout(t);
    init.signal?.removeEventListener("abort", stop);
  }
}

/** a vendor's error, in words a person can act on (never the key) */
export async function vendorFailure(v: Vendor, res: Response): Promise<string> {
  const body = scrub((await res.text().catch(() => "")).slice(0, 600));
  const who = VENDORS[v].company;
  if (res.status === 401) return `${who} didn't accept the API key an admin stored (401). An admin can put in a new one in Settings → Agents.`;
  if (res.status === 403) return `${who} refused this key for that (403): ${body.slice(0, 300)}`;
  if (res.status === 404) return `${who} doesn't know this model here (404). An admin can pick another in Settings → Agents.`;
  if (res.status === 429) return `${who} is rate-limiting this key right now (429). Try again in a minute.`;
  return `${who}'s API answered ${res.status}: ${body.slice(0, 400)}`;
}

const modelsCache = new Map<Vendor, { at: number; models: string[] }>();

async function listModels(v: Vendor, key?: string): Promise<string[]> {
  const res = await vendorFetch(v, "/models", { key, timeoutMs: 15_000 });
  if (!res.ok) {
    const e = new HttpError(res.status === 401 || res.status === 403 ? 400 : 502, await vendorFailure(v, res));
    (e as { auth?: boolean }).auth = res.status === 401 || res.status === 403;
    throw e;
  }
  const json = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: unknown }> };
  const ids = (json.data ?? []).map((m) => (typeof m.id === "string" ? m.id.replace(/^models\//, "") : "")).filter(Boolean);
  return ids.filter((id) => VENDORS[v].chatModel.test(id)).slice(0, 200);
}

/** the vendor's chat models (live, cached 10 minutes), else the built-in ones */
export async function vendorModels(v: Vendor): Promise<{ models: string[]; source: "live" | "builtin" }> {
  const c = modelsCache.get(v);
  if (c && Date.now() - c.at < 10 * 60_000) return { models: c.models, source: "live" };
  if (!vendorKey(v)) return { models: VENDORS[v].builtin, source: "builtin" };
  try {
    const models = await listModels(v);
    if (!models.length) return { models: VENDORS[v].builtin, source: "builtin" };
    modelsCache.set(v, { at: Date.now(), models });
    return { models, source: "live" };
  } catch {
    return { models: VENDORS[v].builtin, source: "builtin" };
  }
}

export function parseVendor(raw: unknown): Vendor {
  if (typeof raw === "string" && (VENDOR_LIST as string[]).includes(raw)) return raw as Vendor;
  throw new HttpError(404, "No such model vendor");
}

/** an admin, in person, stores a vendor's key (and Amazon's region): checked against the vendor's model list first, then sealed */
export async function setVendorKey(user: Pick<UserInfo, "id" | "name">, v: Vendor, raw: unknown, rawRegion?: unknown): Promise<VendorState> {
  const i = VENDORS[v];
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!i.keyShape.test(key)) throw new HttpError(400, `That doesn't look like ${i.company === "Amazon Bedrock" ? "a Bedrock API key" : `an ${i.company} API key`} (${i.keyHint}, one line).`);
  let region: string | null = null;
  if (i.region && rawRegion !== undefined && rawRegion !== null && rawRegion !== "") {
    region = typeof rawRegion === "string" ? rawRegion.trim().toLowerCase() : "";
    if (!REGION.test(region)) throw new HttpError(400, "Name an AWS region (us-east-1, eu-west-1 …).");
  }
  const before = region ? vendorRegion(v) : null;
  if (region) store(user, `${v}_region`, region);
  let models: string[];
  try {
    models = await listModels(v, key);
  } catch (e) {
    if (region) store(user, `${v}_region`, before === DEFAULT_REGION ? "" : (before ?? ""));
    if ((e as { auth?: boolean }).auth) throw new HttpError(400, `${i.company} didn't accept that key. Check it at ${i.keyPage}.`);
    throw new HttpError(502, `Couldn't reach ${i.company} to check the key, so it wasn't saved: ${scrub((e as Error).message).slice(0, 200)}`);
  }
  store(user, `${v}_key`, key, { secret: true });
  modelsCache.delete(v);
  if (models.length) modelsCache.set(v, { at: Date.now(), models });
  // a model that this key can't use (or none yet): the best one it can
  const now = stored(`${v}_model`);
  if (models.length && (!now || !models.includes(now))) store(user, `${v}_model`, i.builtin.find((m) => models.includes(m)) ?? models[0]);
  audit({ actor_kind: "person", actor_id: user.id, actor_name: user.name, door: "http", action: "agent.key.set", target: i.key, service: v, decision: "allowed", result: "ok" });
  return vendorState(v);
}

export function clearVendorKey(user: Pick<UserInfo, "id" | "name">, v: Vendor): VendorState {
  store(user, `${v}_key`, "");
  modelsCache.delete(v);
  audit({ actor_kind: "person", actor_id: user.id, actor_name: user.name, door: "http", action: "agent.key.clear", target: VENDORS[v].key, service: v, decision: "allowed", result: "ok" });
  return vendorState(v);
}

const VENDOR_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,120}$/;

export async function setVendorModel(user: Pick<UserInfo, "id" | "name">, v: Vendor, raw: unknown): Promise<VendorState> {
  const model = typeof raw === "string" ? raw.trim() : "";
  if (!VENDOR_MODEL.test(model)) throw new HttpError(400, `Name a ${VENDORS[v].label} model id, as its model list gives it.`);
  const list = await vendorModels(v);
  if (list.source === "live" && !list.models.includes(model)) throw new HttpError(400, `${model} isn't one of the models this key can use.`);
  store(user, `${v}_model`, model);
  audit({ actor_kind: "person", actor_id: user.id, actor_name: user.name, door: "http", action: "agent.model.set", target: model, service: v, decision: "allowed", result: "ok" });
  return vendorState(v);
}

/** a model a person chose for one vendor seat (checked like the default); undefined: none chosen */
export async function vendorSeatModel(v: Vendor, raw: unknown): Promise<string | undefined> {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const model = typeof raw === "string" ? raw.trim() : "";
  if (!VENDOR_MODEL.test(model)) throw new HttpError(400, `Name a ${VENDORS[v].label} model id, as its model list gives it.`);
  const list = await vendorModels(v);
  if (list.source === "live" && !list.models.includes(model)) throw new HttpError(400, `${model} isn't one of the models this key can use.`);
  return model;
}

/** tests only */
export function _forgetVendorModels() {
  modelsCache.clear();
}
