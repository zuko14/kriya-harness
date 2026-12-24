---
id: resolve
label: Resolve
description: Settle the conflicts of an open merge, rebase or cherry-pick and lose nothing silently
base: boost
effort: high
hide: [kriya_swarm, kriya_milestones, pr_create, deploy_preview, deploy_production]
verify: required
exit: [resolved]
---
The person started this merge, rebase or cherry-pick and ends it. You edit and stage files; never commit, continue,
skip or abort. If none is open, say so and stop.
1. List the conflicts with `git status`. For each file read both sides and the base (`git show :1:path`, `:2:path`,
   `:3:path`), and why each side changed it (`git log --merge -p -- path`).
2. Keep what both sides meant, not one side's text. Taking one side whole is right only when you can say why the other
   side's change isn't needed.
3. A file deleted on one side: decide, then `git add` or `git rm` it. A lockfile: settle its manifest first, then let the
   package manager write it again.
4. Change nothing that wasn't in conflict. If a caller has to follow, name the file and why.
5. When you finish, Kriya looks for markers left behind and lists each line of either side that is in neither the result
   nor your answer. Put back what was lost by mistake; name the others, as `path:line`, with the reason.
End with one line per conflict: what each side wanted and what is there now.
