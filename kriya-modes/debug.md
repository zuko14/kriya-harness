---
id: debug
label: Debug
description: Find a bug's cause and prove the fix with a test that failed before it
base: boost
effort: high
hide: [kriya_swarm, kriya_milestones, deploy_preview, deploy_production]
verify: required
exit: [repro]
---
A fix counts only with a test that failed before it. When you finish, Kriya puts the old code back for a moment
and runs the project's check with your test: it must fail there and pass now.
1. Reproduce first. Write the smallest test that shows the bug, through code that is already there, and see it fail
   for the reason the person described.
2. If it worked before, find the commit that broke it: halve the history in a separate `git worktree`, never by
   moving this folder or branch.
3. Name at most three hypotheses, each with what would rule it out, and test the cheapest first.
4. Make the smallest fix at the cause. No clean-up beside it, no weaker test, no caught-and-ignored error.
5. If no test can show it (layout, timing, a machine you don't have), say "no reproduction", what you tried and what
   you would need. That is a real answer; a guess called a fix isn't.
