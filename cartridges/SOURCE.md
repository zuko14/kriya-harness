# Where cartridges/index.json comes from

The 16 Harness 2.0 role cartridges, copied from the Kriya repository's
`skills-harness/kriya-role-*` (`SKILL.md` body after the frontmatter, as
Kriya serves it, plus `kriya.json` and `skills-harness/cartridges/<id>.json`)
by `node scripts/sync-cartridges.js <Kriya repository>`. Do not edit it here.

Builders get these only when Kriya serves no cartridges (signed out,
unreachable, Standalone Mode, or no `harness.workforce`); a served list
always wins, for the whole process. Each body carries its sha256, checked on
load and by `tests/crew.test.js`.

| Field | Value |
| --- | --- |
| Copied | 2026-12-25 (Harness 4.x Peak Alignment, `H4-44`: cartridges 1.4.0 and `kriya-role-ml` 1.5.0, bodies aligned with the 4.x tools and guardrails, 69,881 → 69,849 characters in all; before that 2026-12-22, Session 1B: 1.3.0 and `kriya-role-ml` 1.4.0 with "Look first" and "When it fails" sections, 75 new detectors wired; 2026-12-03: 1.2.0, "Edge cases that bite") |
| From | Kriya repository branch `ci/harness-4x-n1-n8`, commit `15919d1` plus the uncommitted Peak Alignment changes to `skills-harness/` |
| sha256 of index.json | `3afe88f7692b12a0ff3f4f4839a325b9520e1853fa725eeffc7c34c97f3f856d` |
