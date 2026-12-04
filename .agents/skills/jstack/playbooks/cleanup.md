# Cleanup

You own the contract. The structure changes; the behaviour does not. A bug or a missing feature
found on the way is written down (SPEC §7 or a plan card) and split out; the cleanup lands first,
against the pinned behaviour.

1. **Fence the scope.** What the person named, otherwise the files the current diff touches. Say
   the fence before starting. Nothing outside it changes, however tempting. In Foundation a fence
   is one area: a server module and its routes, one panel, one package.
2. **Pin the behaviour.** Find the tests that cover it (`apps/server/test`, the package's own
   tests, `apps/client/e2e`). Where there are none, write a characterization test, or screenshot
   the panel in day and night into `docs/evidence/`, before moving any code. Type checks are not a
   pin.
3. **Name what the code is missing.** The structure that would remove branches or invalid states:
   a type in `packages/protocol`, a table, a state machine, one owner for a piece of state. Plain
   local code that already reads clearly stays.
4. **Subtract.** In this order, each its own small step with the pin green:
   - dead code, unused exports, stale references, orphaned docs and leftover built files;
   - one-caller wrappers and pass-through layers;
   - repeated decisions, collapsed to one source of truth (a second copy of a type that lives in
     `packages/protocol`, a colour or size that belongs in `tokens.css`);
   - validators and guards for states that cannot happen inside the boundary. A check that an
     invariant needs is never one of these;
   - comments that say what the code already says. A comment that says why stays.
5. **Reshape, if still worth it.** Move toward the named structure in small behaviour-preserving
   steps. An API that changes has every caller moved and the old one deleted in the same step.
   Check every rename against the files, strings, routes, tool names and docs, not just
   `npm run typecheck`.
6. **Prove nothing changed.** The pin passes, and so do the invariant tests for the area. For a
   larger move, compare before and after on the real artifact: the same route answers, the same
   screenshots in day and night, the same e2e spec.
7. **Keep only what lowers reader load.** Count what a reader must hold in mind before and after
   (layers, hidden state, mutable scope, lines). A step that does not lower it is reverted, even
   if it compiles and passes.
8. **Order the commits:** subtraction, then reshape, then follow-on cleanup, each green alone.

**Reply:** the fence, what was removed and reshaped, the pin and the equivalence proof, the
reader-load change, what was reverted, and the bugs or features split out. No new behaviour.
