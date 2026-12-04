---
name: jstack
description: Foundation's engineering mode for cleaning up code and building features, adapted from pstack. Use when asked to clean up, tidy, simplify, refactor or de-slop code in Foundation, or to build, add, implement or execute a feature, a plan-board card (docs/plan.json) or a SPEC §7 issue. Also for /jstack or "work in jstack mode".
---

# jstack

jstack is how an agent changes Foundation: go deep first, write less, prove it on the real thing.
It is adapted from pstack (Lauren Tan, MIT, `https://github.com/cursor/plugins/tree/main/pstack`;
the notice is in `LICENSE-pstack`). The same skill runs in Control, Vision and HomeForm; only the
gates and rules differ by repo. Nothing of pstack is installed or called.

Files next to this one:

- `playbooks/feature.md`: new or changed behaviour.
- `playbooks/cleanup.md`: the same behaviour in less, simpler code.
- `principles.md`: the principles the playbooks cite, by name.
- `writing.md`: how replies, docs, commit messages and PR bodies are written.

## Start

1. Restate the goal in one sentence and name the smallest change that meets it. Open every
   subagent brief and the final reply with that goal.
2. Pick the playbook. Behaviour a person can see changes: `feature`. It does not: `cleanup`. A
   cleanup that turns up a bug or a missing feature splits it out and lands the cleanup first.
   A question with no change is not jstack: answer it.
3. Copy the playbook's steps into the task list verbatim before the first edit, and keep one
   step in progress.
4. Read `AGENTS.md` (the invariants), `SPEC.md` §3 and §7 for the area, `DESIGN.md` for anything
   drawn, and the area's doc in `docs/` (`timeline.md`, `chatform.md`, `server.md`, …). Those
   rules outrank this skill. Where jstack and a rule disagree, the rule wins.
5. If the work is a plan-board card, move it to Doing in `docs/plan.json` before the first edit.

## Non-negotiables

- **Name the data shape before the logic.** A state machine over loose booleans, a table over a
  branch ladder, a type over repeated shape assumptions. A board's shape lives once, in
  `packages/protocol`; the server parses at the route or socket and trusts inside; the client
  draws what it is given.
- **Subtract before you add.** Delete dead code, one-caller wrappers and stale references first,
  then build on the smaller base. A cleanup that does not lower what a reader must hold in mind
  is reverted.
- **Prove it on the real artifact.** "It compiles" is not proof. The proof for each kind of change
  is in "Gates" below. Say what was run and what it printed; label anything not run.
- **Fix the root cause.** Trace a symptom to where the system first went wrong. A guard is a fix
  only when the state it handles is legitimate.
- **Migrate callers, then delete the old API in the same change.** No shims, no parallel paths.
- **The invariants hold through every step.** A cleanup that moves a write path, a route or a tool
  keeps its `request_id`, its `confirm`, its viewer check and its person-only gate, and the test
  in `apps/server/test` that pins each one passes unchanged. A test that pins an invariant is
  never edited to make a change pass.
- **Ask only for what cannot be undone.** Reversible choices are made, then reported with the
  reason. Pushing (a push to `main` is a desktop release), merging, `npm run plan:push` (it writes
  public issues), deleting data or messaging anyone waits for the person.

## Gates

Run the ones the change touches, in this order, and fix before moving on:

- Every change: `npm test` and `npm run typecheck`. A failing test at the base is reported in one
  line, not fixed silently. Before a commit: `npm run check` (adds `check:security` on the diff).
- Server: the route or tool's test in `apps/server/test`, including the invariant tests for the
  area (`chat*.test.ts`, `timeline.test.ts`, `network.test.ts`).
- Interface: tokens only (`packages/ui/src/tokens.css`). A new or changed component is shown on
  `#/design` first. Run `npm run dev`, open http://localhost:1430 (`?rafshim` in a hidden pane),
  and look at it in day and in night. Screenshots go in `docs/evidence/<date>_<slice>/`.
- Behaviour across people, layouts or frames: the matching spec in `apps/client/e2e`
  (`npm run e2e -w @foundation/client -- <spec>`). A surface that animates: `PERF_GPU=1 … -- frames`.
- Docs: SPEC §3 status and §7 say what is now true, in the same change. A new route, tool or
  setting is in the area's doc.

Never commit `.private/`, a token, a sealed key, a person's data or anything under `data/`. The
repo is public: a commit message or doc never describes an unfixed security gap.

## Subagents

The lead keeps the design and the review; a subagent writes code only from a brief that names the
files, the data shape, the behaviour to hold, the invariants it crosses and the gate that proves
it. Give each brief the goal first and a pointer to this file. Independent slices (disjoint files)
run in parallel; slices that write the same file run one after another. A worktree starts from
`origin/main`: tell the builder to fast-forward to local `main` first. Read every subagent's diff
before accepting it, and write the summary yourself. A retry goes to a fresh subagent with the
original brief and the last report, not to the one that failed.

## Commits

Small and ordered: subtraction first, then the reshape or the feature, then follow-on cleanup. Each
commit passes `npm test` and `npm run typecheck` on its own. Messages follow the repo's style (one
plain sentence of what changed for a person, as in `git log`), say how it was checked, and follow
`writing.md`. Commit only when the person asked; push and open a PR only when they asked for that.

## Reply

What changed for the person, in a sentence. Then what was chosen and why (name the principle that
changed a decision), the gates run with their result, the card's column, and what is open. Tables
only for real alternatives. Write it by `writing.md`.
