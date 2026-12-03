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
| Copied | 2026-12-03 (peak upgrade, second pass: cartridges 1.2.0 and `kriya-role-ml` 1.3.0 with "Edge cases that bite" sections, the root-cause protocol moved into Kriya Harness, G-DETECT and the new detectors wired, wider globs; earlier that day: 1.1.0, `escalateAfter` per role, 3–4 judgement items) |
| From | Kriya repository branch `feat/peak-orchestra-2.4.0`, commit `c28a6af` |
| sha256 of index.json | `20acae4bf119ef97858fa7762381ab54f050fb8d8f3b39730eed92135c11cb99` |
