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
| Copied | 2026-12-02 (Crew; `kriya-role-ml` 1.1.0 with the ML playbook) |
| From | Kriya repository branch `main` (uncommitted, on `74bcf59`) |
| sha256 of index.json | `d50d742c7e12448bb2ab49bbd415765450ed79e1ad21c60d6a8ce821eea55f78` |
