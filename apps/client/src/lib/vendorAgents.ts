/**
 * Models from other labs, by API (2026-12-02; server: apps/server/src/vendors.ts): ChatGPT (OpenAI), Gemini, Kimi
 * and Amazon, each run by Foundation itself on a key an admin stores here. How each stands, kept ready like the
 * Claude status (lib/claudeAgents.ts); an older server (404) has none.
 */

import { useSyncExternalStore } from "react";
import { api } from "./api";

export type VendorId = "openai" | "gemini" | "kimi" | "amazon";

export interface VendorState {
  vendor: VendorId;
  label: string;
  company: string;
  configured: boolean;
  last4?: string;
  model: string;
  region?: string;
  keyPage: string;
  keyHint: string;
}

export interface Vendors {
  list: VendorState[];
  loaded: boolean;
  /** the server predates vendors */
  older: boolean;
}

let now: Vendors = { list: [], loaded: false, older: false };
const subs = new Set<() => void>();
let asking: Promise<void> | null = null;
const tell = () => subs.forEach((f) => f());

export function refreshVendors(): Promise<void> {
  asking ??= api<{ vendors: VendorState[] }>("/api/agents/vendors")
    .then((r) => {
      now = { list: r.vendors, loaded: true, older: false };
      tell();
    })
    .catch((e: Error & { status?: number }) => {
      now = { ...now, loaded: true, older: e.status === 404 || /not found/i.test(e.message) };
      tell();
    })
    .finally(() => {
      asking = null;
    });
  return asking;
}

export function useVendors(): Vendors {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      if (!now.loaded) void refreshVendors();
      return () => subs.delete(f);
    },
    () => now,
  );
}

export async function storeVendorKey(v: VendorId, key: string, region?: string): Promise<VendorState> {
  const r = await api<{ vendor: VendorState }>(`/api/agents/vendors/${v}/key`, { method: "PUT", json: { key, ...(region ? { region } : {}) } });
  await refreshVendors();
  return r.vendor;
}

export async function forgetVendorKey(v: VendorId): Promise<void> {
  await api(`/api/agents/vendors/${v}/key`, { method: "DELETE", json: { confirm: true } });
  await refreshVendors();
}

export async function vendorModels(v: VendorId): Promise<{ models: string[]; source: "live" | "builtin" }> {
  return api(`/api/agents/vendors/${v}/models`);
}

export async function setVendorModel(v: VendorId, model: string): Promise<void> {
  await api(`/api/agents/vendors/${v}/model`, { method: "PUT", json: { model } });
  await refreshVendors();
}
