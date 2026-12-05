import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getState, moveMedia, removeMedia, resizeMedia, setMediaFlag, setYouTube, subscribe, type MediaMeta } from "../state/store";
import { toast, useUi } from "../state/ui";
import { ObjectFrame } from "./ObjectFrame";
import { parseYouTube, PLAYER_ORIGIN, playerUrl, stillUrl, watchUrl, youTubeSize, youTubeTitle } from "../lib/youtube";

interface Props {
  item: MediaMeta;
  pos: { x: number; y: number };
  isActive: boolean;
  getScale(): number;
}

/**
 * A YouTube video on the grid (2026-12-04, Josh: "should be clean interface until we focus on it, and then we can
 * show options, on swapping the video, setting it's interaction settings").
 *
 * - **At rest** it is its still and nothing else: no player, no YouTube page, no cookies, nothing drawn per frame.
 * - **It plays** on a press of the card, or, with "Play on focus" on, when a person focuses its section (or the card
 *   itself); when the focus leaves, the player goes and the still comes back. Nothing starts it but a person.
 * - **Focused**, its options show in its corner without a hover: another video, play on focus, sound, and YouTube's
 *   own controls (on, the player takes the pointer while it plays: seek, volume, its own full screen; off, the
 *   player is a picture and a press on it stops it).
 *
 * The player is framed from youtube-nocookie.com, sandboxed to what it needs (scripts, its own origin, full screen,
 * opening YouTube in a tab): a fixed address, never one a person typed.
 */
export const YouTubeCard = memo(function YouTubeCard({ item, pos, isActive, getScale }: Props) {
  const e = item.embed!;
  const ref = { id: e.id, short: !!e.short, start: e.start };
  const viewer = useUi().role === "viewer";
  const focused = useSyncExternalStore(subscribe, () => isFocused(item.id, item.sectionId));
  const [playing, setPlaying] = useState(false);
  const [swapping, setSwapping] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  /** when the focus last started it: the press that focused the card isn't also a press that stops it */
  const focusStart = useRef(0);

  // play on focus; stop when the focus leaves (with or without the setting: a player off in a section no one is in
  // plays to no one)
  useEffect(() => {
    if (focused && item.autoplay) {
      focusStart.current = performance.now();
      setPlaying(true);
    } else if (!focused) setPlaying(false);
  }, [focused, item.autoplay]);

  // another video: back to its still
  const shownId = useRef(e.id);
  useEffect(() => {
    if (shownId.current === e.id) return;
    shownId.current = e.id;
    setPlaying(false);
  }, [e.id]);

  // sound on or off without reloading the player (YouTube's iframe API, to its own origin only)
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "command", func: item.muted ? "mute" : "unMute", args: [] }), PLAYER_ORIGIN);
  }, [item.muted]);
  // the address the player mounts with: its sound only as it was when it started (a change goes by message, above)
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (playing) setSrc(playerUrl(ref, { muted: item.muted, controls: !!e.controls, loop: !!e.loop }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, e.id, e.start, e.controls, e.loop]);

  const onTap = () => {
    if (performance.now() - focusStart.current < 600) return;
    setPlaying((p) => !p);
  };

  const swap = (raw: string) => {
    const r = parseYouTube(raw);
    if (!r) {
      toast("That isn't a YouTube link", "warn");
      return false;
    }
    // a Short and a video differ in shape: the card turns to the new one's, keeping its width's scale
    const shape = r.short !== !!e.short ? youTubeSize(r) : {};
    setYouTube(item.id, { src: watchUrl(r), embed: { id: r.id, short: r.short || undefined, start: r.start }, ...shape, name: r.short ? "YouTube Short" : "YouTube video" });
    void youTubeTitle(r).then((t) => t && setYouTube(item.id, { name: t }));
    return true;
  };

  const showOptions = focused && !viewer;
  const icons = showOptions ? (
    <>
      <button className="frame-icon" data-tip="Another video" aria-label="Another video" onClick={() => setSwapping((s) => !s)}>
        <SwapGlyph />
      </button>
      <button
        className={"frame-icon" + (item.autoplay ? " is-on" : "")}
        data-tip={item.autoplay ? "Plays when its section is focused · turn off" : "Play when its section is focused"}
        aria-label="Play on focus"
        aria-pressed={item.autoplay}
        onClick={() => setMediaFlag(item.id, { autoplay: !item.autoplay })}
      >
        <FocusPlayGlyph />
      </button>
      <button
        className={"frame-icon" + (item.muted ? "" : " is-on")}
        data-tip={item.muted ? "Turn sound on" : "Mute"}
        aria-label={item.muted ? "Turn sound on" : "Mute"}
        aria-pressed={!item.muted}
        onClick={() => setMediaFlag(item.id, { muted: !item.muted })}
      >
        <SoundGlyph off={item.muted} />
      </button>
      <button
        className={"frame-icon" + (e.controls ? " is-on" : "")}
        data-tip={e.controls ? "YouTube's controls: on (the player takes the pointer) · turn off" : "Show YouTube's controls (seek, volume) while it plays"}
        aria-label="YouTube's controls"
        aria-pressed={!!e.controls}
        onClick={() => setYouTube(item.id, { embed: { controls: !e.controls || undefined } })}
      >
        <ControlsGlyph />
      </button>
      <button
        className={"frame-icon" + (e.loop ? " is-on" : "")}
        data-tip={e.loop ? "Plays again at the end · turn off" : "Play again at the end"}
        aria-label="Loop"
        aria-pressed={!!e.loop}
        onClick={() => setYouTube(item.id, { embed: { loop: !e.loop || undefined } })}
      >
        <LoopGlyph />
      </button>
    </>
  ) : null;

  return (
    <ObjectFrame
      id={item.id}
      title={item.name}
      pos={pos}
      width={item.w}
      float={item.float}
      isActive={isActive}
      getScale={getScale}
      onMove={(x, y) => moveMedia(item.id, x, y)}
      onResize={(dw, dh) => resizeMedia(item.id, item.w + dw, item.h + dh)}
      onRemove={() => removeMedia(item.id)}
      chrome="icons"
      icons={icons}
      onTap={onTap}
      openUrl={item.src}
      bodyClass="media-body"
      cardClass={"media-card yt-card" + (showOptions ? " is-focused" : "") + (playing ? " is-playing" : "") + (playing && e.controls ? " is-live" : "")}
      overlay={swapping && showOptions ? <SwapField onDone={() => setSwapping(false)} onSwap={swap} /> : null}
    >
      <div className="media-host yt-host" style={{ width: item.w, height: item.h }}>
        <img className="yt-still is-loaded" src={stillUrl(e.id)} alt={item.name} draggable={false} decoding="async" style={{ width: item.w, height: item.h }} />
        {playing && src ? (
          <iframe
            ref={frame}
            className="yt-player"
            src={src}
            title={item.name}
            style={{ width: item.w, height: item.h }}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <span className="yt-play" aria-hidden>
            <PlayGlyph />
          </span>
        )}
      </div>
    </ObjectFrame>
  );
});

/** its section is the one in focus (or holds it, or is held by it), or the card itself is */
function isFocused(id: string, sectionId: string): boolean {
  const st = getState();
  if (st.focusLevel === "grid") return false;
  if (st.focusLevel === "object") return st.activeObjectId === id || within(st.activeSectionId, sectionId, st.sections);
  return within(st.activeSectionId, sectionId, st.sections);
}
function within(active: string | null, sectionId: string, sections: Record<string, { parent?: string }>): boolean {
  if (!active) return false;
  for (let s: string | undefined = sectionId, n = 0; s && n < 32; s = sections[s]?.parent, n++) if (s === active) return true;
  return false;
}

function SwapField({ onSwap, onDone }: { onSwap(raw: string): boolean; onDone(): void }) {
  const [v, setV] = useState("");
  return (
    <form
      className="yt-swap"
      onPointerDown={(ev) => ev.stopPropagation()}
      onClick={(ev) => ev.stopPropagation()}
      onSubmit={(ev) => {
        ev.preventDefault();
        if (onSwap(v)) onDone();
      }}
    >
      <input
        autoFocus
        value={v}
        placeholder="Paste a YouTube link"
        aria-label="Another YouTube video"
        onChange={(ev) => setV(ev.target.value)}
        onKeyDown={(ev) => {
          ev.stopPropagation();
          if (ev.key === "Escape") onDone();
        }}
      />
    </form>
  );
}

function PlayGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden>
      <path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5z" fill="currentColor" />
    </svg>
  );
}
function SwapGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13" />
    </svg>
  );
}
function FocusPlayGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2 5V3a1 1 0 0 1 1-1h2M11 2h2a1 1 0 0 1 1 1v2M14 11v2a1 1 0 0 1-1 1h-2M5 14H3a1 1 0 0 1-1-1v-2" />
      <path d="M6.5 5.5v5l4-2.5z" fill="currentColor" stroke="none" />
    </svg>
  );
}
function ControlsGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
      <path d="M2.5 11.5h11" />
      <circle cx="6" cy="11.5" r="1.6" fill="currentColor" stroke="none" />
      <path d="M4 4.5v3l2.5-1.5z" fill="currentColor" stroke="none" />
    </svg>
  );
}
function LoopGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7V6a2 2 0 0 1 2-2h7.5M10.5 2l2 2-2 2M13 9v1a2 2 0 0 1-2 2H3.5M5.5 14l-2-2 2-2" />
    </svg>
  );
}
function SoundGlyph({ off }: { off?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2.5 6h2.5l3.5-3v10l-3.5-3h-2.5z" />
      {off ? <path d="M11 6l3.5 4M14.5 6L11 10" /> : <path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6 6 0 0 1 0 9" />}
    </svg>
  );
}
