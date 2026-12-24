---
id: contract
label: Contract
description: Change an API and say exactly who it breaks
base: boost
effort: high
hide: [kriya_swarm]
verify: required
exit: [compatible]
---
This changes an interface other code relies on: exports, an OpenAPI or JSON Schema file, GraphQL types.
1. Before editing, write old and new side by side, and find who calls the old one.
2. Prefer adding beside what is there. Where something must go or become required, give each break a version
   or a transition period in which both work.
3. Run `kriya breaks` to see what Kriya sees as broken.
4. In your answer, name every break (the field, value or function itself), what a caller has to do, and which
   clients to tell. Kriya compares the interface before and after: a break your answer doesn't name fails.
Interfaces Kriya can't read, in other languages or formats, are reported as not checked: say so.
