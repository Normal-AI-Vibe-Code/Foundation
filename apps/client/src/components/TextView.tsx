import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { onLook } from "@foundation/ui";
import { TEXT_PX, type TextFx } from "@foundation/protocol";
import { moveNote, removeNote, setTextLook, takeFreshNote, updateNoteText, type NoteMeta } from "../state/store";
import { getUi } from "../state/ui";
import { countRender } from "../state/renders";
import { ObjectFrame } from "./ObjectFrame";
import { ChannelNubs } from "./ChannelNubs";
import { EmojiPicker } from "../chat/EmojiPicker";
import "./text-view.css";

interface Props {
  note: NoteMeta;
  pos: { x: number; y: number };
  isActive: boolean;
  getScale(): number;
}

/** what each effect is called in its menu */
export const FX_LABEL: Record<TextFx, string> = {
  wave: "Wave",
  rise: "Rise",
  shimmer: "Shimmer",
  type: "Typewriter",
  sparkle: "Sparkle",
  embers: "Embers",
  confetti: "Confetti",
};
const PARTICLE_FX = new Set<TextFx>(["sparkle", "embers", "confetti"]);

/** the words' letters, an emoji (or a family of them) kept whole */
function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  if (!Seg) return [...s];
  return [...new Seg(undefined, { granularity: "grapheme" }).segment(s)].map((g) => g.segment);
}

/** an emoji letter: painted in its own colours even where the words' ink is a clipped gradient (shimmer) */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

/** the words as runs, each emoji its own span, so shimmer's clipped gradient doesn't turn it into a silhouette */
function Runs({ letters }: { letters: string[] }) {
  const out: (string | { e: string })[] = [];
  for (const g of letters) {
    if (EMOJI.test(g)) out.push({ e: g });
    else if (typeof out[out.length - 1] === "string") out[out.length - 1] += g;
    else out.push(g);
  }
  return <>{out.map((r, i) => (typeof r === "string" ? r : <span key={i} className="text-emoji">{r.e}</span>))}</>;
}

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A Text (2026-12-04, Josh: "a general Text Primitive … just a single line, that can be increased in size more like a
 * powerpoint text tool than a note … that also doesn't show up as a note in the notes interface"; then "more
 * presentation focused, being able to apply particle effects or animations to the text, and have it interact with other
 * elements, also the ability to put emojis inside, it should be transparent background by default").
 *
 * One line of words on the section's own paper. It is picked up anywhere, like a picture; a double-click (or a new
 * Text) puts the caret in it, and Enter, Esc or a click away is done. Pulling its corner or its edge sets its size,
 * as a slide's text box does: the words grow and its box follows them. Its words are the card's shared text (a
 * note's `noteText`), so two people can type in it at once; it isn't listed in Notes.
 *
 * In its corner, under the pointer: an emoji (into the words at the caret), the effect (letters that wave, rise,
 * shimmer or type themselves out; particles that sparkle, rise as embers or fall as confetti, shying from the pointer
 * and bouncing off the cards around it), and paper (none by default).
 */
export const TextView = memo(function TextView({ note, pos, isActive, getScale }: Props) {
  countRender("TextView");
  const canWrite = getUi().role !== "viewer";
  const px = note.px ?? TEXT_PX;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  const input = useRef<HTMLInputElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const caret = useRef<number | null>(null);
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [fxMenu, setFxMenu] = useState<HTMLElement | null>(null);
  // the effect plays again when it's chosen (a typewriter types its words out again)
  const [replay, setReplay] = useState(0);

  // a new Text: its maker's caret goes in it
  useEffect(() => {
    if (canWrite && takeFreshNote(note.id)) setEditing(true);
  }, [note.id, canWrite]);
  // someone else's typing lands while this one isn't writing
  useEffect(() => {
    if (!editing) setDraft(note.text);
  }, [note.text, editing]);
  useEffect(() => {
    if (!editing) return;
    const el = input.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const at = caret.current ?? el.value.length;
    el.setSelectionRange(at, at);
    caret.current = null;
  }, [editing]);

  const shown = editing ? draft : note.text;
  // its box is its words' (measured from a twin set in the same type), so it never wraps and never clips
  const [box, setBox] = useState({ w: note.w, h: note.h });
  useLayoutEffect(() => {
    const el = sizer.current;
    if (!el) return;
    const w = Math.ceil(el.offsetWidth) + Math.round(px * 0.5);
    const h = Math.ceil(el.offsetHeight);
    setBox((b) => (b.w === w && b.h === h ? b : { w, h }));
  }, [shown, px]);
  // the section's flow reads `w` and `h`: the one who changed it keeps them up to date
  const mine = useRef(false);
  useEffect(() => {
    if (!mine.current || !canWrite) return;
    mine.current = false;
    if (Math.abs(note.w - box.w) > 1 || Math.abs(note.h - box.h) > 1) setTextLook(note.id, { w: box.w, h: box.h });
  }, [box, note.id, note.w, note.h, canWrite]);

  const write = (text: string) => {
    const one = text.replace(/[\r\n]+/g, " ");
    setDraft(one);
    mine.current = true;
    updateNoteText(note.id, one);
  };
  const done = () => setEditing(false);

  // pulling the corner or an edge scales the words (the box follows them), as a slide's text box does
  const onResize = (dw: number, dh: number) => {
    const rw = dw ? (box.w + dw) / box.w : 1;
    const rh = dh ? (box.h + dh) / box.h : 1;
    const k = Math.abs(rh - 1) >= Math.abs(rw - 1) ? rh : rw;
    if (!(k > 0) || k === 1) return;
    mine.current = true;
    setTextLook(note.id, { px: (note.px ?? TEXT_PX) * k });
  };

  const insertEmoji = (char: string) => {
    const el = input.current;
    const base = editing ? draft : note.text;
    const at = editing && el ? (el.selectionStart ?? base.length) : base.length;
    const end = editing && el ? (el.selectionEnd ?? at) : at;
    write(base.slice(0, at) + char + base.slice(end));
    caret.current = at + char.length;
    if (!editing) setEditing(true);
    else requestAnimationFrame(() => input.current?.setSelectionRange(at + char.length, at + char.length));
  };

  const letters = useMemo(() => graphemes(note.text), [note.text]);
  const letterFx = note.fx && !PARTICLE_FX.has(note.fx) ? note.fx : null;
  const particles = note.fx && PARTICLE_FX.has(note.fx) ? (note.fx as keyof typeof KINDS) : null;

  const icons = canWrite ? (
    <>
      <button type="button" className="icon-btn round text-emoji-btn" aria-label="Add an emoji" data-tip="Add an emoji" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => setPicker(picker ? null : e.currentTarget)}>
        ☺
      </button>
      <button type="button" className={"icon-btn round text-fx-btn" + (note.fx ? " is-on" : "")} aria-label="Effect" aria-haspopup="menu" data-tip={note.fx ? `Effect: ${FX_LABEL[note.fx]}` : "Add an effect"} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => setFxMenu(fxMenu ? null : e.currentTarget)}>
        ✦
      </button>
      <button type="button" className={"icon-btn round text-paper-btn" + (note.paper ? " is-on" : "")} aria-pressed={!!note.paper} aria-label="Background" data-tip={note.paper ? "Take the background away" : "Give it a background"} onPointerDown={(e) => e.stopPropagation()} onClick={() => setTextLook(note.id, { paper: !note.paper })}>
        ▭
      </button>
    </>
  ) : undefined;

  return (
    <ObjectFrame
      id={note.id}
      title={note.name}
      pos={pos}
      width={box.w}
      float={note.float}
      isActive={isActive}
      getScale={getScale}
      onMove={(x, y) => moveNote(note.id, x, y)}
      onResize={canWrite ? onResize : undefined}
      onRemove={() => removeNote(note.id)}
      chrome="icons"
      icons={icons}
      bodyClass="text-body"
      cardClass={"text-card" + (note.paper ? " has-paper" : "") + (editing ? " is-editing" : "") + (!note.text && !editing ? " is-empty" : "")}
      data={{ text: note.id }}
    >
      <div
        className="text-inner"
        style={{ ["--text-px" as string]: `${px}px` }}
        onDoubleClick={canWrite ? (e) => (e.stopPropagation(), setEditing(true)) : undefined}
      >
        <ChannelNubs id={note.id} />
        <span ref={sizer} className="text-sizer" aria-hidden>
          {(shown || "Text") + "​"}
        </span>
        {editing ? (
          <input
            ref={input}
            className="text-field"
            value={draft}
            aria-label={`${note.name}: its words`}
            spellCheck={false}
            placeholder="Text"
            onChange={(e) => write(e.target.value)}
            onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              // a press on its own emoji button or picker keeps it open
              if ((e.relatedTarget as Element | null)?.closest?.(".text-emoji-btn, .chat-emoji-picker")) return;
              if (picker) return;
              done();
            }}
            onKeyDown={(e) => {
              // the grid's one-key shortcuts stand down while typing
              e.stopPropagation();
              if (e.key === "Enter" || e.key === "Escape") {
                e.preventDefault();
                done();
              }
            }}
            onPaste={(e) => {
              const t = e.clipboardData.getData("text/plain");
              if (!/[\r\n]/.test(t)) return;
              e.preventDefault();
              const el = e.currentTarget;
              const a = el.selectionStart ?? draft.length;
              const b = el.selectionEnd ?? a;
              const one = t.replace(/[\r\n]+/g, " ");
              write(draft.slice(0, a) + one + draft.slice(b));
              caret.current = a + one.length;
              requestAnimationFrame(() => el.setSelectionRange(a + one.length, a + one.length));
            }}
          />
        ) : (
          <span key={replay} className={"text-words" + (letterFx ? ` fx-${letterFx}` : "")} data-fx={note.fx} aria-label={note.text || undefined}>
            {!note.text ? (
              <span className="text-placeholder">{canWrite ? "Double-click to write" : ""}</span>
            ) : letterFx && letterFx !== "shimmer" ? (
              letters.map((g, i) => (
                <span key={i} className="text-letter" style={{ ["--i" as string]: i, ["--n" as string]: letters.length }} aria-hidden>
                  {g === " " ? " " : g}
                </span>
              ))
            ) : (
              <Runs letters={letters} />
            )}
          </span>
        )}
        {particles && <Particles kind={particles} id={note.id} px={px} />}
      </div>
      {picker && (
          <EmojiPicker
            anchor={picker}
            className="text-emoji-picker"
            onPick={(c) => {
              insertEmoji(c);
              setPicker(null);
            }}
            onClose={() => setPicker(null)}
          />
        )}
      {fxMenu &&
        createPortal(
          <FxMenu
            anchor={fxMenu}
            current={note.fx}
            onPick={(fx) => {
              setTextLook(note.id, { fx });
              setReplay((r) => r + 1);
              setFxMenu(null);
            }}
            onClose={() => setFxMenu(null)}
          />,
          document.body,
        )}
    </ObjectFrame>
  );
});

/** the effects, in a small menu under the ✦ in the Text's corner */
function FxMenu({ anchor, current, onPick, onClose }: { anchor: HTMLElement; current?: TextFx; onPick(fx: TextFx | null): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const w = box.current?.offsetWidth ?? 200;
    setAt({ left: Math.max(8, Math.min(a.right - w, innerWidth - w - 8)), top: a.bottom + 6 });
  }, [anchor]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!box.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), onClose());
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);
  return (
    <div ref={box} className="text-fx-menu" role="menu" aria-label="Effect" style={at ? { left: at.left, top: at.top } : { visibility: "hidden" }} onPointerDown={(e) => e.stopPropagation()}>
      <FxRows current={current} onPick={onPick} />
    </div>
  );
}

/** the effect menu's rows: None, then the letters' and the particles' (the menu, and #/design's still copy of it) */
export function FxRows({ current, onPick }: { current?: TextFx; onPick?(fx: TextFx | null): void }) {
  const row = (fx: TextFx | null, label: string, hint: string) => (
    <button key={fx ?? "none"} type="button" role="menuitemradio" aria-checked={(current ?? null) === fx} className={"text-fx-row" + ((current ?? null) === fx ? " is-on" : "")} onClick={() => onPick?.(fx)}>
      <span className="text-fx-name">{label}</span>
      <span className="text-fx-hint">{hint}</span>
    </button>
  );
  return (
    <>
      {row(null, "None", "still")}
      <div className="text-fx-eyebrow">Letters</div>
      {row("wave", FX_LABEL.wave, "a swell runs along them")}
      {row("rise", FX_LABEL.rise, "each rises into place")}
      {row("shimmer", FX_LABEL.shimmer, "light passes over")}
      {row("type", FX_LABEL.type, "typed out, once")}
      <div className="text-fx-eyebrow">Particles</div>
      {row("sparkle", FX_LABEL.sparkle, "glints around it")}
      {row("embers", FX_LABEL.embers, "rise from it")}
      {row("confetti", FX_LABEL.confetti, "falls over it")}
    </>
  );
}

/**
 * A Text held still, for #/design: the grid's own markup (ObjectFrame's, chrome "icons") and the same letters and
 * particles, with nothing that writes. `state` is the frame's demo state (is-hover shows the hairline and the corner).
 */
export function TextSpecimen({ text, px = TEXT_PX, fx, paper, state, editing }: { text: string; px?: number; fx?: TextFx; paper?: boolean; state?: string; editing?: boolean }) {
  const letters = useMemo(() => graphemes(text), [text]);
  const letterFx = fx && !PARTICLE_FX.has(fx) ? fx : null;
  const particles = fx && PARTICLE_FX.has(fx) ? (fx as keyof typeof KINDS) : null;
  return (
    <div className={`frame-anchor chrome-icons chrome-demo oncall-static${state ? ` ${state}` : ""}`}>
      <div className={"frame-card text-card" + (paper ? " has-paper" : "") + (editing ? " is-editing" : "")}>
        <div className="frame-body text-body">
          <div className="text-inner" style={{ ["--text-px" as string]: `${px}px` }}>
            {editing ? (
              <input className="text-field" readOnly value={text} aria-label="A Text's words" size={Math.max(1, letters.length)} />
            ) : (
              <span className={"text-words" + (letterFx ? ` fx-${letterFx}` : "")} aria-label={text}>
                {letterFx && letterFx !== "shimmer"
                  ? letters.map((g, i) => (
                      <span key={i} className="text-letter" style={{ ["--i" as string]: i, ["--n" as string]: letters.length }} aria-hidden>
                        {g}
                      </span>
                    ))
                  : <Runs letters={letters} />}
              </span>
            )}
            {particles && <Particles kind={particles} id="design" px={px} />}
          </div>
        </div>
        <div className="frame-corner">
          <button type="button" className="icon-btn round text-emoji-btn" aria-label="Add an emoji" data-tip="Add an emoji">
            ☺
          </button>
          <button type="button" className={"icon-btn round text-fx-btn" + (fx ? " is-on" : "")} aria-label="Effect" data-tip={fx ? `Effect: ${FX_LABEL[fx]}` : "Add an effect"}>
            ✦
          </button>
          <button type="button" className={"icon-btn round text-paper-btn" + (paper ? " is-on" : "")} aria-label="Background" data-tip={paper ? "Take the background away" : "Give it a background"}>
            ▭
          </button>
        </div>
        <div className="map-resize" data-tip="Resize" />
      </div>
    </div>
  );
}

interface P {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  c: number;
  spin: number;
  a: number;
}

/** how many of each, and how they move */
const KINDS = {
  sparkle: { n: 36, gravity: 0, drag: 0.96 },
  embers: { n: 44, gravity: -0.035, drag: 0.985 },
  confetti: { n: 64, gravity: 0.05, drag: 0.99 },
} as const;

/** the colours a token resolves to now (a canvas can't read `var()`) */
function resolveColors(el: HTMLElement, kind: keyof typeof KINDS): string[] {
  const names =
    kind === "sparkle"
      ? ["--color-pulse", "--color-warn", "--color-frost"]
      : kind === "embers"
        ? ["--color-warn", "--color-bad", "--viz-3"]
        : ["--viz-1", "--viz-2", "--viz-3", "--viz-4", "--viz-5", "--viz-6", "--viz-7", "--viz-8"];
  const was = el.style.color;
  const out = names.map((n) => {
    el.style.color = `var(${n})`;
    return getComputedStyle(el).color;
  });
  el.style.color = was;
  return out;
}

/**
 * Particles around a Text: drawn on a canvas that runs past the words on every side. They shy from the pointer and
 * bounce off the other cards in the section (read every half second). The loop runs only while the Text is on screen
 * and the window is shown, and not at all for someone who asked for less motion.
 */
function Particles({ kind, id, px }: { kind: keyof typeof KINDS; id: string; px: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv || reducedMotion()) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const spec = KINDS[kind];
    let colors = resolveColors(cv, kind);
    const offLook = onLook(() => (colors = resolveColors(cv, kind)));
    let W = 0;
    let H = 0;
    let dpr = 1;
    const fit = () => {
      dpr = Math.min(2, devicePixelRatio || 1);
      W = cv.offsetWidth;
      H = cv.offsetHeight;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(cv);
    // the words' own box inside the canvas (the canvas runs a margin past them)
    const inner = () => {
      const m = parseFloat(getComputedStyle(cv).getPropertyValue("--fx-pad")) || 0;
      return { x: m, y: m, w: Math.max(1, W - 2 * m), h: Math.max(1, H - 2 * m) };
    };
    const ps: P[] = [];
    const spawn = (p?: P): P => {
      const b = inner();
      const q = p ?? ({} as P);
      q.c = Math.floor(Math.random() * colors.length);
      q.spin = (Math.random() - 0.5) * 0.3;
      q.a = Math.random() * Math.PI * 2;
      q.life = 0;
      if (kind === "sparkle") {
        q.x = b.x + Math.random() * b.w;
        q.y = b.y + Math.random() * b.h;
        q.vx = (Math.random() - 0.5) * 0.6;
        q.vy = (Math.random() - 0.5) * 0.6;
        q.max = 50 + Math.random() * 70;
        q.size = Math.max(2, px * (0.04 + Math.random() * 0.06));
      } else if (kind === "embers") {
        q.x = b.x + Math.random() * b.w;
        q.y = b.y + b.h * (0.4 + Math.random() * 0.6);
        q.vx = (Math.random() - 0.5) * 0.5;
        q.vy = -0.3 - Math.random() * 0.8;
        q.max = 80 + Math.random() * 80;
        q.size = Math.max(1.5, px * (0.02 + Math.random() * 0.04));
      } else {
        q.x = Math.random() * W;
        q.y = -10 - Math.random() * H * 0.5;
        q.vx = (Math.random() - 0.5) * 1.2;
        q.vy = 0.5 + Math.random() * 1.2;
        q.max = 160 + Math.random() * 120;
        q.size = Math.max(3, px * (0.06 + Math.random() * 0.06));
      }
      return q;
    };
    for (let i = 0; i < spec.n; i++) {
      const p = spawn();
      p.life = Math.random() * p.max; // already under way
      ps.push(p);
    }

    // the pointer, and the other cards, in the canvas's own pixels (the grid's zoom undone)
    let pointer: { x: number; y: number } | null = null;
    const onMove = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      const k = r.width / Math.max(1, W);
      const x = (e.clientX - r.left) / k;
      const y = (e.clientY - r.top) / k;
      pointer = x > -80 && y > -80 && x < W + 80 && y < H + 80 ? { x, y } : null;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    let others: { x: number; y: number; w: number; h: number }[] = [];
    let othersAt = 0;
    const readOthers = () => {
      const r = cv.getBoundingClientRect();
      const k = r.width / Math.max(1, W);
      const scope = cv.closest(".section-content, [data-text-stage]") ?? document;
      others = [];
      scope.querySelectorAll<HTMLElement>(".frame-anchor").forEach((a) => {
        if (a.dataset.text === id || a.contains(cv)) return;
        const c = (a.querySelector(".frame-card") ?? a).getBoundingClientRect();
        if (c.right < r.left || c.left > r.right || c.bottom < r.top || c.top > r.bottom) return;
        others.push({ x: (c.left - r.left) / k, y: (c.top - r.top) / k, w: c.width / k, h: c.height / k });
      });
    };

    let raf = 0;
    let shown = true;
    const io = new IntersectionObserver(([e]) => {
      shown = e.isIntersecting;
      if (shown && !raf && !document.hidden) raf = requestAnimationFrame(tick);
    });
    io.observe(cv);
    const onVis = () => {
      if (!document.hidden && shown && !raf) raf = requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", onVis);

    function tick(t: number) {
      raf = 0;
      if (!shown || document.hidden || !ctx) return;
      if (t - othersAt > 500) {
        othersAt = t;
        readOthers();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      for (const p of ps) {
        p.life++;
        if (p.life > p.max || p.y > H + 20 || p.y < -40 || p.x < -40 || p.x > W + 40) {
          spawn(p);
          continue;
        }
        // shy from the pointer
        if (pointer) {
          const dx = p.x - pointer.x;
          const dy = p.y - pointer.y;
          const d2 = dx * dx + dy * dy;
          const R = Math.max(60, px * 1.2);
          if (d2 < R * R && d2 > 0.01) {
            const d = Math.sqrt(d2);
            const f = ((R - d) / R) * 0.9;
            p.vx += (dx / d) * f;
            p.vy += (dy / d) * f;
          }
        }
        p.vy += spec.gravity;
        if (kind === "sparkle") {
          p.vx += (Math.random() - 0.5) * 0.08;
          p.vy += (Math.random() - 0.5) * 0.08;
        } else if (kind === "embers") p.vx += Math.sin((p.life + p.a * 30) * 0.05) * 0.02;
        p.vx *= spec.drag;
        p.vy *= spec.drag;
        const nx = p.x + p.vx;
        const ny = p.y + p.vy;
        // bounce off the cards beside it
        for (const o of others) {
          if (nx > o.x && nx < o.x + o.w && ny > o.y && ny < o.y + o.h) {
            const wasIn = (x: number, y: number) => x > o.x && x < o.x + o.w && y > o.y && y < o.y + o.h;
            if (!wasIn(p.x, ny)) p.vy = -p.vy * 0.7;
            else if (!wasIn(nx, p.y)) p.vx = -p.vx * 0.7;
            else (p.vx = -p.vx), (p.vy = -p.vy);
            break;
          }
        }
        p.x += p.vx;
        p.y += p.vy;
        p.a += p.spin;
        const k = p.life / p.max;
        const alpha = kind === "confetti" ? Math.min(1, (1 - k) * 3) : Math.sin(Math.PI * k);
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.fillStyle = colors[p.c % colors.length];
        if (kind === "sparkle") {
          // a four-pointed glint
          const s = p.size * (0.6 + 0.4 * Math.sin(Math.PI * k));
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.a * 0.2);
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.quadraticCurveTo(0, 0, s, 0);
          ctx.quadraticCurveTo(0, 0, 0, s);
          ctx.quadraticCurveTo(0, 0, -s, 0);
          ctx.quadraticCurveTo(0, 0, 0, -s);
          ctx.fill();
          ctx.restore();
        } else if (kind === "embers") {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (1 - k * 0.6), 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.a);
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, (p.size / 2) * Math.abs(Math.cos(p.a * 1.7)) + 1);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      offLook();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [kind, id, px]);
  return <canvas ref={ref} className={`text-particles is-${kind}`} aria-hidden style={{ ["--fx-pad" as string]: `${Math.round(Math.max(40, px * 0.9))}px` }} />;
}
