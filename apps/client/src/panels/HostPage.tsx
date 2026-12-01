/**
 * A page card shown by the built-in browser (2026-11-19; PanelDoc.via === "browser").
 *
 * A frame can't show a site that refuses framing or sits behind a sign-in whose cookie doesn't travel into a frame:
 * everything on HyperForm (PartForm, DeployForm, FactoryForm, the dock itself). Such a card is a tab of the real
 * browser on the server's computer (apps/server/src/hostbrowser.ts), where a person signs in once and stays
 * signed in. It is drawn by distance, like every live thing on the grid:
 *
 *   far (or off screen)   the picture the server last kept of the page, with when it was seen;
 *   near                  the live page (the browser's pictures on a canvas), once this person has started it;
 *   in use (⌘/Ctrl-click) the pointer, the wheel and the keys are the page's, with back, reload, the address and Agents.
 *
 * Near and at rest (2026-11-24, Josh: "clicking on buttons, or using ctrl + scroll wheel zoom should work", but the
 * page mustn't "take over scroll and zoom interactions, or navigation key strokes to move between panels"): a plain
 * left click is the page's, so its buttons and links work; the wheel, ⌘/Ctrl-wheel, the middle and right buttons
 * and the keys stay the grid's. A click that leaves the caret in one of the page's fields (the server says so) gives
 * the page the keys, to type in it, until Esc twice or a click anywhere else.
 *
 * Nothing starts without a person: the browser starts on a press ("Go live" here, "Open in Foundation" on Today, or
 * the Browser tool's own Start), and that press holds for this visit (session storage), so the next card you come
 * near goes live by itself. Moving away pauses the pictures at once and closes this card's socket after a while;
 * the browser stops when nobody is looking at any page.
 *
 * It is an admin's (the browser holds a person's sign-ins). Everyone else sees the kept picture and ↗.
 */

import "../shell/browser-tool.css";
import { useEffect, useRef, useState } from "react";
import { useHostBrowser, hostOf } from "../shell/hostBrowser";
import { HOLDS_KEYS } from "../lib/keysHeld";
import { useFileSrc } from "../lib/fileSrc";
import { keys } from "../lib/keys";
import { modHeld, putInUse } from "../lib/cardUse";
import { openExternal } from "../utils/media";
import { requestSnap, updatePanel, type PanelMeta } from "../state/store";
import { openNeuron } from "../neuron/open";
import "../neuron/neuron.css";
import { useUi } from "../state/ui";
import { activeBoard } from "../sync/board";

const LIVE_KEY = "foundation-pages-live";
/** how long a card nobody is near keeps its socket (coming back within it is instant) */
const AWAY_MS = 45_000;
/** the board's copy of "seen at" is written at most this often (everyone on the board syncs it) */
const SEEN_WRITE_MS = 60_000;

/** has this person started the browser on this visit? */
export function pagesLive(): boolean {
  try {
    return sessionStorage.getItem(LIVE_KEY) === "1";
  } catch {
    return false;
  }
}
/** a person's press: pages near them may go live from now on (this visit) */
export function allowPagesLive(on = true) {
  try {
    if (on) sessionStorage.setItem(LIVE_KEY, "1");
    else sessionStorage.removeItem(LIVE_KEY);
  } catch {
    /* private window: one press per card */
  }
  window.dispatchEvent(new Event("foundation:pages-live"));
}

/** "seen 14:02", "seen yesterday", "seen 12 Nov" */
export function seenWords(at: number, now = Date.now()): string {
  const d = new Date(at);
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return `seen ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  if (days === 1) return "seen yesterday";
  return `seen ${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

export function HostPage({ panel, near }: { panel: PanelMeta; near: boolean }) {
  const ui = useUi();
  const admin = ui.role === "admin";
  const engaged = ui.engaged === panel.id;
  const board = activeBoard()?.boardId ?? "company";
  const url = panel.url ?? "";

  const [allowed, setAllowed] = useState(pagesLive);
  useEffect(() => {
    const on = () => setAllowed(pagesLive());
    window.addEventListener("foundation:pages-live", on);
    return () => window.removeEventListener("foundation:pages-live", on);
  }, []);

  // the picture: the board's "seen at", or what the server told this socket just now
  const [seen, setSeen] = useState(0);
  const seenAt = Math.max(seen, panel.seenAt ?? 0);
  const wrote = useRef(panel.seenAt ?? 0);
  const b = useHostBrowser({
    page: { board, card: panel.id, url },
    layout: true,
    onSeen: (at) => {
      setSeen(at);
      if (at - wrote.current < SEEN_WRITE_MS) return;
      wrote.current = at;
      updatePanel(panel.id, { seenAt: at });
    },
    rest: !engaged,
    // at rest, a press in one of the page's fields gives it the keys; a press anywhere else in it gives them back
    onEditing: (editing) => {
      if (engaged) return;
      const el = b.page.current;
      if (editing) el?.focus({ preventScroll: true });
      else if (el && document.activeElement === el) el.blur();
    },
  });
  const { state, tab, painted, dialog, did, agents, held } = b;
  /** this press went to the page (at rest only a plain left press does) */
  const pressed = useRef(false);

  // near, and a person has started the browser on this visit: go live. Away for a while: let the socket go.
  const want = admin && near && allowed && Boolean(url);
  useEffect(() => {
    if (want && state === "idle") void b.start();
  }, [want, state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (near || state === "idle") return;
    const t = setTimeout(() => b.stop(), AWAY_MS);
    return () => clearTimeout(t);
  }, [near, state]); // eslint-disable-line react-hooks/exhaustive-deps
  // in use: the keys go to the page
  useEffect(() => {
    if (engaged && state === "open") b.page.current?.focus({ preventScroll: true });
  }, [engaged, state]); // eslint-disable-line react-hooks/exhaustive-deps

  const live = near && state === "open";
  const showPage = live && painted;
  const picture = useFileSrc(seenAt ? `/api/boards/${encodeURIComponent(board)}/pages/${encodeURIComponent(panel.id)}/picture?at=${seenAt}` : null, true);
  const domain = hostOf(tab?.url || url);
  const goLive = () => {
    allowPagesLive();
    if (state === "closed") b.again();
  };

  return (
    <div className={`host-page${engaged ? " is-engaged" : ""}`} data-host-page={panel.id} data-host-page-state={live ? (painted ? "live" : "opening") : seenAt ? "picture" : "poster"}>
      {/* in use: where it is, and the browser's own presses */}
      {live && engaged && (
        <form
          className="tool-addr host-page-bar"
          onSubmit={(e) => {
            e.preventDefault();
            b.go(b.text);
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button type="button" className="top-btn" disabled={!tab?.canBack} onClick={() => b.send({ t: "back" })} aria-label="Back" data-tip="Back">
            ←
          </button>
          <button type="button" className="top-btn" disabled={!tab?.canForward} onClick={() => b.send({ t: "forward" })} aria-label="Forward" data-tip="Forward">
            →
          </button>
          <button type="button" className="top-btn" onClick={() => b.send({ t: tab?.loading ? "stop" : "reload" })} aria-label={tab?.loading ? "Stop" : "Reload"} data-tip={tab?.loading ? "Stop loading" : "Reload"}>
            {tab?.loading ? "✕" : "↻"}
          </button>
          <input
            ref={b.addr}
            className="tool-addr-field"
            value={b.text}
            onChange={(e) => {
              b.editing.current = true;
              b.setText(e.target.value);
            }}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={() => {
              b.editing.current = false;
              b.setText(b.url);
            }}
            aria-label="Address"
            spellCheck={false}
            autoComplete="off"
            data-host-page-addr
          />
          <button type="button" className="top-btn" onClick={() => b.go(url)} aria-label="Home" data-tip={`Back to ${panel.name}`}>
            ⌂
          </button>
          <button type="button" className="top-btn" onClick={() => void openExternal(b.url || url)} aria-label="Open outside" data-tip="Open in your browser">
            ↗
          </button>
          <button
            type="button"
            className={`f-pill btool-agents${agents ? " is-agent" : ""}`}
            aria-pressed={agents}
            onClick={() => b.send({ t: "agents", allow: !agents })}
            data-tip={agents ? "Your agents can read and use this page (and the browser's other pages) while it's open. Press to stop them." : "Let your agents read and use this page: they can press and type here, while it's open"}
            data-host-page-agents
          >
            <i className={`f-dot${agents ? " is-agent" : ""}`} aria-hidden />
            Agents
          </button>
        </form>
      )}

      <div className="host-page-view">
        {/* the live page: kept mounted while the socket is, hidden when far (a hidden box tells the server to pause) */}
        {state === "open" && (
          <div
            ref={b.page}
            className={`btool-page host-page-live${held ? " has-keys" : ""}`}
            style={near ? undefined : { display: "none" }}
            tabIndex={engaged ? 0 : -1}
            role="application"
            aria-label={tab?.title ? `The page: ${tab.title}` : panel.name}
            {...{ [HOLDS_KEYS]: "" }}
            onPointerDown={(e) => {
              if (!engaged) {
                // at rest: ⌘/Ctrl-click uses the card; the middle and right buttons are the grid's (pan, the card's menu)
                pressed.current = false;
                if (e.button !== 0) return;
                e.stopPropagation();
                if (modHeld(e)) {
                  e.preventDefault();
                  putInUse(panel.id);
                  return;
                }
              } else e.stopPropagation();
              pressed.current = true;
              b.onPointerDown(e);
            }}
            onPointerMove={(e) => {
              // at rest the page sees the pointer hover and its own drags, not another button's (a pan passing over)
              if (!engaged && e.buttons !== 0 && !pressed.current) return;
              b.onPointerMove(e);
            }}
            onPointerUp={(e) => {
              if (!pressed.current) return;
              pressed.current = false;
              b.onPointerUp(e);
            }}
            onContextMenu={(e) => engaged && e.preventDefault()}
            onKeyDown={b.onKeyDown}
            onKeyUp={b.onKeyUp}
            onPaste={(e) => {
              e.preventDefault();
              const t = e.clipboardData.getData("text/plain");
              if (t && !dialog) b.send({ t: "paste", text: t });
            }}
            onFocus={(e) => e.target === e.currentTarget && b.setHeld(true)}
            onBlur={(e) => e.target === e.currentTarget && b.setHeld(false)}
          >
            <canvas ref={b.canvas} className="btool-canvas" data-host-page-canvas data-browser-painted={painted || undefined} />
            {held && !engaged && (
              <span className="btool-held" data-host-page-typing>
                Typing goes to this page · Esc Esc to leave
              </span>
            )}
            {did && (
              <div className="btool-did" role="status" key={did.n}>
                <i className="btool-did-mark" aria-hidden>
                  ✦
                </i>
                <span>
                  <b>{did.who}</b> {did.did}
                </span>
              </div>
            )}
            {dialog && (
              <div className="btool-veil">
                <form
                  className="btool-sheet"
                  role="alertdialog"
                  aria-label="The page says"
                  onSubmit={(e) => {
                    e.preventDefault();
                    b.settle(true);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") b.settle(false);
                  }}
                  onKeyUp={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPaste={(e) => e.stopPropagation()}
                >
                  <span className="btool-sheet-from">{domain || "The page"} says</span>
                  <p>{dialog.message || (dialog.kind === "prompt" ? "It asks for an answer." : "(nothing)")}</p>
                  {dialog.kind === "prompt" && <input className="tool-addr-field" value={b.answer} onChange={(e) => b.setAnswer(e.target.value)} autoFocus aria-label="Your answer" />}
                  <span className="btool-sheet-presses">
                    {dialog.kind !== "alert" && (
                      <button type="button" className="f-pill" onClick={() => b.settle(false)}>
                        Cancel
                      </button>
                    )}
                    <button type="submit" className="f-pill is-accent" autoFocus={dialog.kind !== "prompt"}>
                      OK
                    </button>
                  </span>
                </form>
              </div>
            )}
          </div>
        )}

        {/* far, or not live yet: the picture kept of it, or its name while there is none */}
        {!showPage && (
          <div className={`host-page-still${picture ? " has-picture" : ""}`}>
            {picture ? (
              <img className="host-page-picture" src={picture} alt={`${panel.name}, as last seen`} draggable={false} data-host-page-picture />
            ) : (
              <div className="frame-poster">
                <div className="frame-poster-name">{panel.name}</div>
                <div className="frame-poster-domain">{domain || "no address yet"}</div>
                {panel.text && <div className="frame-poster-text">{panel.text}</div>}
              </div>
            )}
            {/* the first thing to press (2026-11-30, Josh: "there should be some initial interaction"): in the middle of
                the card, at any distance, not a pill in its corner that shows only up close */}
            {(state === "closed" || (state === "idle" && (!allowed || !admin))) && (
              <div className="host-page-first" data-host-page-first>
                {!picture && <p className="host-page-first-title">{panel.name}</p>}
                <p className="host-page-first-note">
                  {admin
                    ? `${seenAt ? "This is a picture of it" : "Nothing has been seen of it yet"}. Its live page runs in the browser on the server's computer, signed in as you are there.`
                    : "Its live page runs in a browser on the server's computer, which an admin opens."}
                </p>
                <span className="host-page-first-presses">
                  {admin && (
                    <button
                      type="button"
                      className="f-pill is-accent"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        goLive();
                        if (!near) requestSnap({ kind: "object", id: panel.id });
                      }}
                      data-host-page-live
                    >
                      {state === "closed" ? "Go live again" : "Go live"}
                    </button>
                  )}
                  <button type="button" className="f-pill" onPointerDown={(e) => e.stopPropagation()} onClick={() => openNeuron({ kind: "card", id: panel.id })} data-host-page-first-neuron>
                    What flows in and out
                  </button>
                  {!admin && (
                    <button type="button" className="f-pill" onPointerDown={(e) => e.stopPropagation()} onClick={() => void openExternal(url)}>
                      Open in your browser ↗
                    </button>
                  )}
                </span>
                {b.why && <span className="host-page-note is-bad">{b.why}</span>}
              </div>
            )}
            <div className="host-page-foot">
              <span className="host-page-seen">
                <b>{panel.name}</b>
                {seenAt ? ` · ${seenWords(seenAt)}` : domain ? ` · ${domain}` : ""}
              </span>
              {near && live && !painted && <span className="host-page-note">Opening the page…</span>}
              {near && state === "opening" && <span className="host-page-note">Starting the browser…</span>}
            </div>
          </div>
        )}

        {/* at rest a plain click is the page's; holding the modifier says what a click would do (lib/cardUse.ts).
            The keyboard still reaches "use": a button only a keyboard or a screen reader lands on (Tab, then Enter). */}
        {showPage && !engaged && !held && (
          <>
            <span className="f-pill frame-engage-pill host-page-hint" aria-hidden>
              {keys("mod+click")} to use · {keys("mod+enter")} full screen
            </span>
            <button type="button" className="f-sr-only" aria-label={`Use ${panel.name}`} onClick={() => putInUse(panel.id)} data-host-page-use />
          </>
        )}
      </div>
    </div>
  );
}
