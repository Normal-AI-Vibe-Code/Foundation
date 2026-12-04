/**
 * A board's media on flowform-server, through presigned URLs (M2).
 *
 * A converted board names its files two ways:
 *  - a picture or video card's `src` is `flowform-media:<object key>`: `GET /media/url?key=`;
 *  - a file panel's `fileId`: `GET /rooms/<room>/assets/<fileId>/url?role=…`, which the page
 *    writes as `flowform-asset:<room>/<fileId>?role=<role>` so it travels like any other src.
 * Both ask from Rust with the session (`flowform_media_url`, `flowform_asset_url`); the server
 * checks this account is in the room. The answer is a short-lived address that carries no
 * session, so the webview loads it directly. It is kept until a minute before it expires.
 */
import { useEffect, useState } from "react";
import { call } from "../backend/native";
import { currentServer } from "../backend/targets";

export const MEDIA_SCHEME = "flowform-media:";
export const ASSET_SCHEME = "flowform-asset:";
export type AssetRole = "source" | "display" | "thumbnail" | "playback";

export const isFlowformSrc = (src: string | null | undefined): src is string => !!src && (src.startsWith(MEDIA_SCHEME) || src.startsWith(ASSET_SCHEME));

/** a file panel's file, as a src */
export function assetSrc(room: string, fileId: string, role: AssetRole = "source"): string {
  return `${ASSET_SCHEME}${encodeURIComponent(room)}/${encodeURIComponent(fileId)}?role=${role}`;
}

/** what a flowform src asks the Rust side for; null when it isn't one */
export function parseFlowformSrc(src: string): { cmd: "flowform_media_url"; args: { key: string } } | { cmd: "flowform_asset_url"; args: { room: string; fileId: string; role: AssetRole } } | null {
  if (src.startsWith(MEDIA_SCHEME)) {
    const key = src.slice(MEDIA_SCHEME.length);
    return key ? { cmd: "flowform_media_url", args: { key } } : null;
  }
  if (src.startsWith(ASSET_SCHEME)) {
    const m = /^([^/?]+)\/([^/?]+)(?:\?role=(source|display|thumbnail|playback))?$/.exec(src.slice(ASSET_SCHEME.length));
    if (!m) return null;
    return { cmd: "flowform_asset_url", args: { room: decodeURIComponent(m[1]), fileId: decodeURIComponent(m[2]), role: (m[3] as AssetRole) ?? "source" } };
  }
  return null;
}

interface Presigned {
  url: string;
  expiresInSecs: number;
}

const MARGIN_MS = 60_000;
const cache = new Map<string, { url: string; until: number }>();
const inflight = new Map<string, Promise<string>>();

/** tests */
export function clearMediaCache() {
  cache.clear();
  inflight.clear();
}

/** the address to load a flowform src from (presigned; kept while it's good) */
export function resolveFlowformSrc(src: string, now = Date.now): Promise<string> {
  const hit = cache.get(src);
  if (hit && hit.until > now()) return Promise.resolve(hit.url);
  const going = inflight.get(src);
  if (going) return going;
  const ask = parseFlowformSrc(src);
  if (!ask) return Promise.reject(new Error("not a flowform media source"));
  const server = currentServer();
  const p = call<Presigned>(server, ask.cmd, { server, ...ask.args })
    .then((r) => {
      cache.set(src, { url: r.url, until: now() + Math.max(0, r.expiresInSecs * 1000 - MARGIN_MS) });
      return r.url;
    })
    .finally(() => inflight.delete(src));
  inflight.set(src, p);
  return p;
}

/** the presigned address for a flowform src (undefined until it's known, or when it isn't one) */
export function useFlowformSrc(src: string | null | undefined, enabled = true): string | undefined {
  const want = enabled && isFlowformSrc(src) ? src : null;
  const [got, setGot] = useState<{ src: string; url: string } | null>(() => {
    const hit = want ? cache.get(want) : undefined;
    return want && hit && hit.until > Date.now() ? { src: want, url: hit.url } : null;
  });
  useEffect(() => {
    if (!want) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void resolveFlowformSrc(want)
        .then((url) => {
          if (!alive) return;
          setGot({ src: want, url });
          // ask again before it expires, so a card left open keeps working
          const hit = cache.get(want);
          if (hit) timer = setTimeout(load, Math.max(5_000, hit.until - Date.now()));
        })
        .catch(() => {
          /* not a member, gone, or offline: the card shows no picture */
        });
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [want]);
  return want && got?.src === want ? got.url : undefined;
}
