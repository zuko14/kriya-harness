---
id: split
label: Split
description: Turn a big change into small ones that are provably the same
base: ship
effort: high
hide: [kriya_swarm, kriya_milestones, deploy_preview, deploy_production]
verify: required
exit: [same-tree]
---
Split the change that is here into parts a reviewer can take one at a time. You change no file and run no
commit: you only say what goes where, and Kriya builds the parts and new `kriya/split-…` branches. Ship's own
steps (push, pull request) wait until the person asks, after the split.
1. Pick the base (`HEAD` for uncommitted work, else the commit the branch started from) and read
   `git diff -U3 <base>`. Hunks of a file are counted from 1 in that output.
2. Order the parts so each works with the ones before it. Keep a change and what it needs together. A new,
   deleted or binary file goes whole.
3. End your answer with the block, every changed file and hunk in exactly one part:

```split HEAD
## what part 1 does
src/a.js
src/b.js#1,3
## what part 2 does
src/b.js#2
```
Kriya fails the turn unless the last part gives the original tree, hash for hash.
