# Principles

Each is cited by name from the playbooks. Name the one that changed a decision in the reply.

## Shape

- **Model the domain.** Stateful or branchy code gets a structure: a state machine, a typed model,
  a table or registry, the right collection. Not conditionals spread across files.
- **Foundational thinking.** Decide the core types and what concurrent actors share before writing
  logic.
- **Redesign from first principles.** A new requirement is designed in as if it had been there from
  the start, not bolted on.
- **Type discipline.** Illegal states are unrepresentable. External data is parsed at the boundary
  (a route, a socket message, a file read) and trusted inside it: `packages/protocol` is that parse.
- **Boundary discipline.** Guards and error handling live at system edges; the logic between them
  stays pure.

## Size

- **Laziness protocol.** The smallest change that solves the problem. One decision in one place.
- **Subtract before you add.** Remove dead weight, then build. Design for observed use, not
  speculative cases. A reference with nothing new in it is deleted, not stubbed.
- **Minimize reader load.** Count layers and hidden state. Collapse one-caller wrappers. Shrink
  mutable scope.
- **Migrate callers, then delete the legacy API,** in one change. No compatibility shims.

## Proof

- **Prove it works.** Check the real thing: run it, read the value, look at the picture. When a
  check fails, suspect the way you looked before the system.
- **Fix root causes.** Trace back to the first wrong state and fix it there.
- **Attack the premise.** Two failed fixes that share an assumption mean the assumption is wrong.
  Test it directly before a third fix.
- **Sequence verifiable units.** Small units, each ending in a check, ordered so the sequence
  proves itself.
- **Test behaviour, not implementation.** Assert what a caller can observe, so the test survives a
  refactor and fails when behaviour breaks.
- **Explain the number.** Before trusting a measured number, find what limits it and rule out that
  it measured something else.
- **Build the lever.** Repeated mechanical work gets a script or a test, which a reviewer can rerun.

## Working

- **Guard the context window.** Wide reads and bulk output go to a subagent; the lead keeps the
  conclusion.
- **Never block on the person for something reversible.** Choose, do it, report the choice.
- **Encode lessons in structure.** An instruction written twice becomes a test, a type or a check.
  Foundation already does this: every invariant in `CLAUDE.md` has a test in `apps/server/test`.
- **No is an answer.** If an addition does not earn its place, say so.
