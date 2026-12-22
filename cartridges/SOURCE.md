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
| Copied | 2026-12-22 (Session 1B: cartridges 1.3.0 and `kriya-role-ml` 1.4.0 with "Look first" and "When it fails" sections, 75 new detectors wired, G-DATA for ml, G-SECRETS for cloud and mobile, G-TENANT for backend and fullstack, wider globs; before that 2026-12-03: 1.2.0, "Edge cases that bite") |
| From | Kriya repository branch `main`, commit `30a8648` plus the uncommitted Session 1B changes to `skills-harness/` |
| sha256 of index.json | `372622aca1b51e06237a733b91f588830f97adc2da9c4870ddf2857dc5b48503` |
