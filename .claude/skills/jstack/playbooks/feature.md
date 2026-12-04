# Feature

You own the design. Plan it, have it built, review it, prove it.

1. **Trace the subsystem.** Read the code the feature passes through, end to end: the shape in
   `packages/protocol`, the route, socket or tool in `apps/server/src` that serves it, the panel in
   `apps/client/src` that draws it, and the area's doc. Read the plan card or SPEC §7 entry if the
   feature is one, including how it says it will be checked.
2. **Check the invariants it touches.** List the `CLAUDE.md` invariants the feature crosses (a
   board write, a delete, a person's press, a viewer, a private conversation, a LAN request, a
   sealed key, an agent's run). Each one becomes a constraint in the design and a test, not a
   later fix.
3. **Sketch two shapes, pick one.** Types, signatures and module boundaries, before any logic. Pick
   the one where each piece of state has one owner, each task has one way to do it, and callers
   need to know least. Prefer extending an existing shape (a card kind, a board section, a tool)
   to adding a parallel one.
4. **Subtract first.** Remove what the feature makes dead or redundant before adding to it.
5. **Plan the throughput,** as four task-list items. Write `n/a: <reason>` rather than dropping one.
   - Blocking first steps: the shape and anything every slice needs.
   - Independent slices: disjoint files that can be built in parallel.
   - Shared state: files or keys two slices would write. Split them, or serialize.
   - Smallest safe split: if one builder is best, say why.
6. **Build in verifiable units.** Each unit ends in a gate from `SKILL.md` before the next starts.
   Delegate code to a subagent with a full brief when the work is more than a handful of edits;
   keep the design and the review in the lead.
7. **Prove it on the matching surface.** Server tests for the shape and the invariants, `#/design`
   and the running app in day and night for the interface, the e2e spec for anything two people or
   two layouts see. Save the evidence. A wrong surface or an "inconclusive" result is not a pass:
   say so.
8. **Document it.** SPEC §3 and §7, the area's doc, and the card's column in `docs/plan.json`.
9. **Stress a contested design.** If two shapes were close, try to break the chosen one with a run
   (a failing test, a repro) before calling it done. Only findings proven by a run count.
10. **Order the commits** small and green, and stop. `plan:push`, a push or a PR waits for the
    person.

**Reply:** what was built, what was chosen and why, the throughput plan, the gates and their
output, the evidence folder, open decisions.
