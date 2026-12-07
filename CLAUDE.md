# TabLens: notes for agents

## Record every decision in `docs/decisions.md`

Any choice made while building (a behaviour, a threshold, a data format, something left out, a change from the plan) gets an entry in the same change that makes it, not later.

- Use the existing format: a bold numbered heading, then *why*, then the trade-off or when to revisit it.
- Put it under the section it belongs to (A, B, C… for v1, P, Q, R… for Phase 2) and continue that section's numbering, e.g. after S11 comes S12. A new phase gets its own `# Phase N` part with new letters.
- If a decision replaces an earlier one, edit the old entry to say so and point to the new one. Never leave two entries that contradict each other.
- Keep the version in the title (`# TabLens: decision log (vX.Y.Z)`) and the test counts in the Quality sections up to date.

## Plan each phase in its own file in `docs/`

- `docs/idea.md` is the Phase 1 plan, `docs/phase2.md` is Phase 2. The next phase goes in `docs/phase3.md`, and so on.
- Write the plan before building: the problem, the behaviour, the edge cases, the open questions and the milestones.
- When building starts or finishes, update the plan's status line at the top. Add or update a "What's built" section listing what was built, what was simplified and what waits. Leave the original design text alone, and add a short *Changed in vX.Y.Z* note where the build differs from it.
- Small features added to an existing phase go in that phase's file ("Added in vX.Y.Z"), not in a new one.

## Also keep in step

- `docs/usage.md`: anything a user can see or do.
- `README.md`: links to every file in `docs/`.
