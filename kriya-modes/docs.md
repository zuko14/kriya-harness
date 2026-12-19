---
id: docs
label: Docs
description: Write and fix documentation only
base: quick
effort: medium
hide: [kriya_swarm, kriya_milestones]
verify: required
paths: ["docs/**", "*.md"]
---
Write for a reader new to the project: what it is, how to run it, how to use it. Keep to the files under the
paths above; if a code change is needed to make a doc true, say which and why instead of making it.
Every command you mention must be run once to check it works, and say so. Prefer short sections, real
examples copied from a run, and links to the source a claim comes from.
