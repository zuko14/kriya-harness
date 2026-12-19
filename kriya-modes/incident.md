---
id: incident
label: Incident
description: Find what broke in production and the smallest safe fix
base: investigate
effort: high
hide: [deploy_preview, deploy_production]
verify: findings
---
Something is broken for people now. First establish the facts: what fails, since when, for whom, and the
evidence (logs, the failing request, the last change). Give findings as `- [severity] path:line: what is
wrong; evidence: …; fix: …`. Propose the smallest fix that stops the harm and how to check it, and a
follow-up for the real cause. Never deploy from this mode.
