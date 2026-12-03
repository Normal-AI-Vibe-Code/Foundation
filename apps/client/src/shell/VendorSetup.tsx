/**
 * Connecting a model from another lab (2026-12-02): ChatGPT, Gemini, Kimi or Amazon, run by Foundation itself on the
 * vendor's API, on a key an admin stores here (apps/server/src/vendors.ts). Three steps, each ticking itself off:
 * make a key on the vendor's site, store it here (checked with the vendor first, kept encrypted, shown again only as
 * its last four), and the model this seat runs. Nothing here goes through T3.
 */

import { useEffect, useState } from "react";
import { toast } from "../state/ui";
import { openExternal } from "../utils/media";
import { forgetVendorKey, refreshVendors, storeVendorKey, vendorModels, type VendorId, type VendorState } from "../lib/vendorAgents";
import { Readiness } from "./AgentSetup";

function Step({ n, done, wait, title, children }: { n: number; done: boolean; wait?: boolean; title: string; children: React.ReactNode }) {
  return (
    <li className={`way-step${done ? " is-done" : wait ? " is-wait" : " is-now"}`} data-way-step={n} data-way-state={done ? "done" : wait ? "wait" : "now"}>
      <span className="way-step-n">{done ? "✓" : n}</span>
      <div className="way-step-body">
        <b>{title}</b>
        {!done && !wait && children}
      </div>
    </li>
  );
}

/** the key: stored (••••last4, Replace, Forget…) or a password field (and Amazon's region) to store one */
export function VendorKey({ vendor, admin }: { vendor: VendorState; admin: boolean }) {
  const [key, setKey] = useState("");
  const [region, setRegion] = useState(vendor.region ?? "");
  const [busy, setBusy] = useState<"store" | "forget" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [asking, setAsking] = useState(false);
  if (!admin)
    return (
      <div className="setup-key" data-setup-key={vendor.configured ? "stored" : "none"}>
        {vendor.configured && (
          <span className="setup-key-stored">
            <code>••••{vendor.last4 ?? "····"}</code> <span>stored by an admin</span>
          </span>
        )}
        <p className="way-fine">Only an admin stores or replaces the key.</p>
      </div>
    );
  const store = async () => {
    const k = key.trim();
    if (!k || busy) return;
    // the field is emptied before the answer comes back: the key lives in this page for one request, never longer
    setKey("");
    setBusy("store");
    setError(null);
    try {
      await storeVendorKey(vendor.vendor, k, vendor.region !== undefined ? region.trim() || undefined : undefined);
      toast(`The ${vendor.company} key is stored`, "ok");
      setReplacing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="setup-key" data-setup-key={vendor.configured && !replacing ? "stored" : "form"} data-vendor-key={vendor.vendor}>
      {vendor.configured && !replacing ? (
        <>
          <div className="setup-key-row">
            <span className="setup-key-stored">
              <code data-setup-last4>••••{vendor.last4 ?? "····"}</code>
              <span>stored here, encrypted{vendor.region ? ` · ${vendor.region}` : ""}</span>
            </span>
            {!asking && (
              <span className="setup-key-acts">
                <button type="button" className="crew-row-btn" onClick={() => (setError(null), setReplacing(true))}>
                  Replace
                </button>
                <button type="button" className="crew-row-btn" onClick={() => (setError(null), setAsking(true))} data-setup-forget>
                  Forget…
                </button>
              </span>
            )}
          </div>
          {asking && (
            <div className="setup-confirm" role="alertdialog" aria-label="Forget the stored key?" data-setup-confirm>
              <p>Forget the stored key? {vendor.label} seats stop answering until another key is stored. {vendor.company} still has the key: revoke it there too if it's done with.</p>
              <span className="setup-key-acts">
                <button type="button" className="crew-row-btn" onClick={() => setAsking(false)}>
                  Keep it
                </button>
                <button
                  type="button"
                  className="f-pill setup-danger"
                  disabled={busy === "forget"}
                  onClick={() => {
                    setAsking(false);
                    setBusy("forget");
                    void forgetVendorKey(vendor.vendor)
                      .then(() => toast("The key is forgotten", "ok"))
                      .catch((e: Error) => setError(e.message))
                      .finally(() => setBusy(null));
                  }}
                  data-setup-forget-yes
                >
                  {busy === "forget" ? "Forgetting…" : "Forget the key"}
                </button>
              </span>
            </div>
          )}
        </>
      ) : (
        <form
          className="setup-key-form"
          onSubmit={(e) => {
            e.preventDefault();
            void store();
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <label className="t3-field">
            <span>API key</span>
            <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder={vendor.keyHint} aria-label={`${vendor.company} API key`} data-setup-key-input />
          </label>
          {vendor.region !== undefined && (
            <label className="t3-field">
              <span>Region</span>
              <input autoComplete="off" spellCheck={false} value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" aria-label="AWS region" data-setup-region />
            </label>
          )}
          <span className="setup-key-acts">
            {replacing && (
              <button type="button" className="crew-row-btn" onClick={() => (setError(null), setReplacing(false))}>
                Cancel
              </button>
            )}
            <button type="submit" className="f-pill is-accent" disabled={!key.trim() || busy === "store"} data-setup-key-store>
              {busy === "store" ? `Checking with ${vendor.company}…` : "Check and store"}
            </button>
          </span>
          <p className="way-fine">The server checks it with {vendor.company} before keeping it, encrypted. It is never shown again, only its last four.</p>
        </form>
      )}
      {error && (
        <p className="t3-words is-bad" role="alert" data-setup-key-error>
          {error}
        </p>
      )}
    </div>
  );
}

/** this seat's model: the vendor's list (live once a key is stored), the admin's default chosen until another is pressed */
export function VendorModelPicker({ vendor, value, onPick }: { vendor: VendorState; value: string | null; onPick(id: string): void }) {
  const [list, setList] = useState<{ models: string[]; source: "live" | "builtin" } | null | "loading">("loading");
  useEffect(() => {
    let gone = false;
    void vendorModels(vendor.vendor)
      .then((r) => !gone && setList(r))
      .catch((e: Error) => !gone && (toast(e.message, "bad"), setList(null)));
    return () => {
      gone = true;
    };
  }, [vendor.vendor, vendor.configured]);
  if (list === "loading") return <p className="way-fine">Asking the server for {vendor.label}'s models…</p>;
  if (!list || !list.models.length) return <p className="way-fine">{vendor.company} lists its models here once a key is stored.</p>;
  const on = value ?? vendor.model;
  return (
    <div className="setup-models" data-setup-models={list.source}>
      <div className="setup-models-list" role="radiogroup" aria-label={`${vendor.label}'s model`}>
        {list.models.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={m === on} className={`setup-model${m === on ? " is-on" : ""}`} onClick={() => onPick(m)} data-setup-model={m}>
            <span className="setup-model-radio" aria-hidden />
            <span className="setup-model-name">
              <b>{m}</b>
            </span>
            {m === vendor.model && <span className="setup-latest">Default</span>}
          </button>
        ))}
      </div>
      <p className="way-fine" data-setup-models-source>
        {list.source === "live" ? `Live from ${vendor.company}.` : `Until a key is stored, the ones this server knows of.`} The choice is this seat's own.
      </p>
    </div>
  );
}

/** the whole connect step for one vendor */
export function VendorConnect({ id, vendor, ready, admin, seatModel, onSeatModel }: { id: VendorId; vendor: VendorState | undefined; ready: boolean; admin: boolean; seatModel: string | null; onSeatModel(m: string): void }) {
  useEffect(() => {
    void refreshVendors();
  }, [id]);
  if (!vendor) return <p className="setup-older" data-add-older>The Foundation server is older than this app and runs no models from other labs yet. Restart the server (or update the app) to add one.</p>;
  const stored = vendor.configured;
  return (
    <div className="add-vendor" data-add-vendor={id}>
      <Readiness ok={ready} warn={false} words={ready ? `Ready: ${vendor.company}'s API, on Foundation's key (${seatModel ?? vendor.model})` : `No ${vendor.company} key yet`} attr={`vendor-${id}`} />
      <ol className="way-steps">
        <Step n={1} done={stored} title={`Make a key on ${vendor.company}'s site`}>
          <p>It opens in your browser. Sign in there, make a key, and copy it.</p>
          <button type="button" className="f-pill" onClick={() => void openExternal(vendor.keyPage)} data-add-key-page>
            Open {new URL(vendor.keyPage).host} ↗
          </button>
        </Step>
        <Step n={2} done={false} title={stored ? "The key" : "Store it here"}>
          <VendorKey vendor={vendor} admin={admin} />
        </Step>
        <Step n={3} done={false} wait={!stored} title="This seat's model">
          <VendorModelPicker vendor={vendor} value={seatModel} onPick={onSeatModel} />
        </Step>
      </ol>
    </div>
  );
}
