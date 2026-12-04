/**
 * The node's terminal (2026-12-03, Josh: "The terminal on the bottom should be a real terminal … when you type into
 * the terminal the agent understands that it is working on the context of this node and its inputs and outputs").
 *
 * xterm.js, coloured from the tokens (MachineView's themeFromTokens), in the pane at the node's foot. Two ways in:
 *
 *   - **Agent** (anyone who may ask): the line goes to an agent on the node's council (the one picked, else the
 *     first; with none, the server's own), with the node named as its focus: the server reads the node, its ports
 *     and the wires into and out of it off the board and tells the agent (server focus.ts). The answer streams back
 *     into the terminal as the agent writes it, with each tool it uses as a dim line.
 *   - **Shell** (an admin, on a Foundation that runs on their own computer): the server computer's shell, the same
 *     one-time-key socket as the tools pane's terminal (hostterm.ts), started by the person's press on Shell.
 *
 * It presses nothing by itself: an ask starts only from a person's Enter, a shell only from their press.
 */

import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { onLook } from "@foundation/ui";
import type { AgentEvent } from "@foundation/protocol";
import { api, wsUrl } from "../lib/api";
import { HOLDS_KEYS } from "../lib/keysHeld";
import { themeFromTokens } from "../panels/MachineView";
import { useSession } from "../state/sessions";

export interface TerminalSeat {
  id: string;
  name: string;
}

export interface NeuronTerminalProps {
  /** the node's name, for the first lines */
  node: string;
  /** the agents on its council; none: the server's own agent answers */
  seats: TerminalSeat[];
  /** may this person ask (not a viewer) */
  canAsk: boolean;
  /** may this person open the server computer's shell (an admin, on a local server) */
  canShell: boolean;
  /** say a line to an agent, about this node: the sessions it started (or carried on) */
  onSay: (text: string, seat: TerminalSeat | null) => Promise<{ name: string; session?: string }>;
}

const DIM = (s: string) => `\x1b[2m${s}\x1b[0m`;
const BOLD = (s: string) => `\x1b[1m${s}\x1b[0m`;
const AGENT = (s: string) => `\x1b[35m${s}\x1b[0m`;
const nl = (s: string) => s.replace(/\r?\n/g, "\r\n");

export function NeuronTerminal(p: NeuronTerminalProps) {
  const host = useRef<HTMLDivElement>(null);
  const xt = useRef<{ term: XTerm; fit: FitAddon } | null>(null);
  const [mode, setMode] = useState<"agent" | "shell">("agent");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [seatId, setSeatId] = useState<string | null>(null);
  const seat = p.seats.find((s) => s.id === seatId) ?? p.seats[0] ?? null;
  const seatRef = useRef(seat);
  seatRef.current = seat;
  const sayRef = useRef(p.onSay);
  sayRef.current = p.onSay;
  /** the session whose answer is streaming in now */
  const [following, setFollowing] = useState<{ session: string; since: number } | null>(null);
  const busy = useRef(false);
  const line = useRef("");
  const shell = useRef<{ ws: WebSocket; prompts: number } | null>(null);
  const [shellState, setShellState] = useState<"off" | "opening" | "open" | "closed">("off");

  const prompt = () => {
    const t = xt.current?.term;
    if (!t) return;
    if (modeRef.current === "agent") t.write(`\r\n${AGENT(seatRef.current?.name ?? "Claude")} ${BOLD("›")} `);
  };

  // the terminal itself: made once, fitted to its box as the pane changes size
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const font = getComputedStyle(el).getPropertyValue("--font-code").trim() || "ui-monospace, monospace";
    const term = new XTerm({ fontFamily: font, fontSize: 12.5, lineHeight: 1.25, cursorBlink: true, scrollback: 4000, allowTransparency: true, theme: themeFromTokens(el), convertEol: false });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    xt.current = { term, fit };
    const doFit = () => {
      try {
        fit.fit();
      } catch {
        /* hidden: fitted when shown */
      }
    };
    doFit();
    const ro = new ResizeObserver(doFit);
    ro.observe(el);
    const offLook = onLook(() => {
      for (const ms of [0, 760, 1500]) setTimeout(() => host.current && (term.options.theme = themeFromTokens(host.current)), ms);
    });
    term.writeln(DIM(`The terminal of ${p.node}.`));
    term.write(DIM(p.canAsk ? "Say something to its agent: it knows this node, its inputs and its outputs." : "You can read this grid, not ask its agents."));
    if (p.canAsk) prompt();

    const history: string[] = [];
    let back = 0;
    const replace = (next: string) => {
      term.write("\b \b".repeat(line.current.length));
      line.current = next;
      term.write(next);
    };
    const enter = () => {
      const text = line.current;
      line.current = "";
      if (text.trim()) history.push(text);
      back = 0;
      if (modeRef.current === "shell") {
        const sh = shell.current;
        term.write("\r\n");
        if (sh && sh.ws.readyState === WebSocket.OPEN) sh.ws.send(JSON.stringify({ t: "line", text }));
        return;
      }
      if (!text.trim()) return prompt();
      if (!p.canAsk) return;
      busy.current = true;
      term.write("\r\n");
      const who = seatRef.current;
      const asked = Date.now() - 1500;
      sayRef.current(text, who).then(
        (r) => {
          if (r.session) setFollowing({ session: r.session, since: asked });
          else {
            // T3's agents answer in their own thread, not here
            term.write(DIM(`${r.name} took it. Its answer is in its own thread.`));
            busy.current = false;
            prompt();
          }
        },
        (e: Error) => {
          term.write(`\x1b[33m${e.message}\x1b[0m`);
          busy.current = false;
          prompt();
        },
      );
    };
    const sub = term.onData((data) => {
      if (data === "\x1b[A" || data === "\x1b[B") {
        if (!history.length) return;
        back = data === "\x1b[A" ? Math.min(history.length, back + 1) : Math.max(0, back - 1);
        return replace(back ? history[history.length - back] : "");
      }
      if (data === "\x0c") return term.clear();
      if (data === "\x03") {
        term.write("^C");
        line.current = "";
        if (modeRef.current === "shell" && shell.current) shell.current.ws.send(JSON.stringify({ t: "restart" }));
        else prompt();
        return;
      }
      if (busy.current && modeRef.current === "agent") return;
      for (const ch of data.replace(/\r\n/g, "\r")) {
        if (ch === "\r" || ch === "\n") enter();
        else if (ch === "\x7f" || ch === "\b") {
          if (line.current) {
            line.current = line.current.slice(0, -1);
            term.write("\b \b");
          }
        } else if (ch >= " " || ch === "\t") {
          line.current += ch;
          term.write(ch);
        }
      }
    });
    return () => {
      sub.dispose();
      offLook();
      ro.disconnect();
      shell.current?.ws.close();
      term.dispose();
      xt.current = null;
    };
    // made once; what changes is read through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- the shell: the server computer's, on a person's press
  const openShell = async () => {
    const term = xt.current?.term;
    if (!term || shell.current) return;
    setShellState("opening");
    term.write(`\r\n${DIM("Starting a shell on the server's computer…")}\r\n`);
    let opened: { id: string; key: string; shell: string; cwd: string };
    try {
      opened = await api("/api/host-terminal", { method: "POST", json: {} });
    } catch (e) {
      term.write(`\x1b[33m${(e as Error).message}\x1b[0m`);
      setShellState("off");
      setMode("agent");
      prompt();
      return;
    }
    const ws = new WebSocket(wsUrl(`/host/terminal/${opened.id}?key=${encodeURIComponent(opened.key)}`));
    shell.current = { ws, prompts: 0 };
    ws.onopen = () => setShellState("open");
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as { t: string; data?: string; cwd?: string; code?: number; err?: boolean };
      const t = xt.current?.term;
      if (!t || modeRef.current !== "shell") return;
      if (m.t === "out" && m.data) t.write(m.err ? `\x1b[33m${m.data}\x1b[0m` : m.data);
      else if (m.t === "prompt") t.write(`${shell.current && shell.current.prompts++ ? "\r\n" : ""}${DIM(m.cwd ?? "")} ${BOLD("❯")} ${line.current}`);
      else if (m.t === "exit") t.write(`\r\n${DIM(`The shell ended (exit ${m.code ?? "?"}).`)}\r\n`);
    };
    ws.onclose = () => {
      shell.current = null;
      setShellState("closed");
      if (modeRef.current === "shell") xt.current?.term.write(`\r\n${DIM("The shell closed.")}\r\n`);
    };
  };
  const pickMode = (next: "agent" | "shell") => {
    if (next === mode) return;
    setMode(next);
    modeRef.current = next;
    line.current = "";
    const t = xt.current?.term;
    if (!t) return;
    t.write(`\r\n${DIM(next === "shell" ? "— the server's shell —" : "— the agent —")}`);
    if (next === "shell") {
      if (!shell.current) void openShell();
      else t.write(`\r\n${DIM("❯")} `);
    } else prompt();
    t.focus();
  };

  return (
    <div className="neuron-term" data-neuron-terminal data-neuron-term-mode={mode}>
      <div className="neuron-term-bar">
        <span className="neuron-term-modes" role="radiogroup" aria-label="Who it talks to">
          <button type="button" role="radio" aria-checked={mode === "agent"} className="neuron-term-mode" onClick={() => pickMode("agent")} data-neuron-term="agent">
            Agent
          </button>
          {p.canShell && (
            <button type="button" role="radio" aria-checked={mode === "shell"} className="neuron-term-mode" onClick={() => pickMode("shell")} data-neuron-term="shell" data-tip="A shell on the server's computer: an admin's, started by this press">
              Shell{shellState === "opening" ? " …" : ""}
            </button>
          )}
        </span>
        {mode === "agent" && p.seats.length > 1 && (
          <select className="neuron-term-seat" value={seat?.id ?? ""} onChange={(e) => setSeatId(e.target.value)} aria-label="Which agent">
            {p.seats.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        {mode === "agent" && <span className="neuron-term-who">{p.seats.length ? `${seat?.name} knows this node, its inputs and outputs` : "Claude answers (no agent on its council yet)"}</span>}
      </div>
      <div ref={host} className="neuron-term-screen" {...{ [HOLDS_KEYS]: "" }} onPointerDown={() => xt.current?.term.focus()} />
      {following && (
        <Follow
          key={following.session}
          session={following.session}
          since={following.since}
          write={(s) => xt.current?.term.write(s)}
          done={() => {
            setFollowing(null);
            busy.current = false;
            prompt();
          }}
        />
      )}
    </div>
  );
}

/** an agent's answer, as it comes: its words as they're written, each tool it uses as a dim line, until its turn ends */
function Follow({ session, since, write, done }: { session: string; since: number; write: (s: string) => void; done: () => void }) {
  const run = useSession(session);
  const at = useRef<{ turn: number; event: number; chars: number } | null>(null);
  const finished = useRef(false);
  useEffect(() => {
    if (finished.current) return;
    // the turn this line started (a line said to a busy agent waits for its run to end, then starts its own)
    const turnIx = run.turns.length - 1;
    const turn = run.turns[turnIx];
    if (!turn || turn.at < since) return;
    if (!at.current || at.current.turn !== turnIx) at.current = { turn: turnIx, event: 0, chars: 0 };
    const pos = at.current;
    const evs: AgentEvent[] = turn.events;
    for (; pos.event < evs.length; pos.event++, pos.chars = 0) {
      const e = evs[pos.event];
      const last = pos.event === evs.length - 1;
      if (e.type === "text") {
        write(nl(e.text.slice(pos.chars)));
        pos.chars = e.text.length;
        if (last && turn.status === "running") return; // more of this text may come
      } else if (e.type === "tool") write(`\r\n${DIM(`· ${e.name}`)}\r\n`);
      else if (e.type === "tool_result" && !e.ok) write(`${DIM(`  ${e.summary}`)}\r\n`);
      else if (e.type === "error") write(`\r\n\x1b[33m${e.message}\x1b[0m`);
    }
    if (turn.status !== "running" && !run.busy) {
      finished.current = true;
      done();
    }
  });
  return null;
}
