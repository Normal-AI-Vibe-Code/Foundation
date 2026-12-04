/**
 * YouTube on the grid (2026-12-04, Josh: "allow youtube embeds to run in Foundation"). A YouTube address is a video
 * card whose picture is YouTube's own player, framed from youtube-nocookie.com (no cookies until it plays). This file
 * only reads addresses and writes the player's; components/YouTubeCard.tsx draws the card.
 */

export interface YouTubeRef {
  id: string;
  /** a Short: drawn upright (9:16) */
  short: boolean;
  /** where it starts, in seconds (?t= / ?start=) */
  start?: number;
}

const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com)$/i;

/** read a YouTube address (watch, Shorts, youtu.be, embed, live); anything else is null */
export function parseYouTube(raw: string): YouTubeRef | null {
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  let id: string | null = null;
  let short = false;
  if (/^youtu\.be$/i.test(u.hostname)) id = u.pathname.split("/")[1] ?? null;
  else if (HOSTS.test(u.hostname)) {
    const [, first, second] = u.pathname.split("/");
    if (first === "watch") id = u.searchParams.get("v");
    else if (first === "shorts") {
      id = second ?? null;
      short = true;
    } else if (first === "embed" || first === "live" || first === "v") id = second ?? null;
  }
  if (!id || !ID.test(id)) return null;
  const t = u.searchParams.get("t") ?? u.searchParams.get("start");
  const start = t ? seconds(t) : undefined;
  return { id, short, ...(start ? { start } : {}) };
}

/** 90, "90s", "1m30s", "1h2m3s" */
function seconds(t: string): number | undefined {
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || !m[0]) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** the address a person would open: a Short as a Short */
export function watchUrl(r: YouTubeRef): string {
  const at = r.start ? `${r.short ? "?" : "&"}t=${r.start}` : "";
  return r.short ? `https://www.youtube.com/shorts/${r.id}${at}` : `https://www.youtube.com/watch?v=${r.id}${at}`;
}

export const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";

/** the player's address: it starts as it mounts (it mounts only on a person's press, or their focus of its section) */
export function playerUrl(r: YouTubeRef, o: { muted: boolean; controls: boolean; loop: boolean }): string {
  const q = new URLSearchParams({
    autoplay: "1",
    mute: o.muted ? "1" : "0",
    controls: o.controls ? "1" : "0",
    playsinline: "1",
    rel: "0",
    modestbranding: "1",
    iv_load_policy: "3",
    enablejsapi: "1",
  });
  if (o.loop) {
    q.set("loop", "1");
    q.set("playlist", r.id); // YouTube loops a single video only as a playlist of itself
  }
  if (r.start) q.set("start", String(r.start));
  if (typeof location !== "undefined" && /^https?:$/.test(location.protocol)) q.set("origin", location.origin);
  return `${PLAYER_ORIGIN}/embed/${r.id}?${q}`;
}

/** its still, until it plays (a Short's 4:3 still has its upright picture in the middle: a 9:16 cover shows just that) */
export function stillUrl(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

/** a card's size: a Short upright, anything else 16:9 */
export function youTubeSize(r: YouTubeRef): { w: number; h: number } {
  return r.short ? { w: 270, h: 480 } : { w: 480, h: 270 };
}

/** the video's title, from YouTube's oEmbed; null when it can't be read */
export async function youTubeTitle(r: YouTubeRef): Promise<string | null> {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl({ ...r, start: undefined }))}`);
    if (!res.ok) return null;
    const j = (await res.json()) as { title?: unknown };
    return typeof j.title === "string" ? j.title.slice(0, 80) : null;
  } catch {
    return null;
  }
}
