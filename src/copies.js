import { worktreeHome } from "./worktree-home.js"
import { randomUUID } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"
import { addWorktree, claimRunDir, prepareWorktree, removeWorktrees } from "./swarm.js"
import { projectKey } from "./runrecord.js"

// Throwaway copies of one commit or tree, for looks that must not touch the person's folder (bisect H4-33, the mutation
// check H4-34, Split M4-03). Made and readied like Swarm's (src/swarm.js), with their node_modules link and recipe. The
// run folder is under agents-runs, so what a crash leaves is swept at the next start.

/**
 * @param {string} root the repository's top folder
 * @param {{ home?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal }} [options]
 */
export function copies(root, { home = kriyaHome(), env = process.env, signal } = {}) {
  const dir = join(worktreeHome(home), "agents-runs", projectKey(root), `look-${randomUUID().slice(0, 8)}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  let n = 0
  return {
    /**
     * Runs `use` in a copy of `commit`, which goes afterwards, whatever happens. `extra` is what the project's recipe
     * adds to the environment there, and nothing else.
     * @param {string} commit
     * @param {(tree: string, extra: Record<string, string>) => Promise<any>} use
     */
    async at(commit, use) {
      const tree = join(dir, `t${++n}`)
      try {
        await addWorktree(root, tree, commit)
        const ready = await prepareWorktree(root, tree, commit, { dir, home, env, signal })
        return await use(tree, Object.fromEntries(Object.entries(ready.env).filter(([name, value]) => env[name] !== value)))
      } finally {
        await removeWorktrees(root, [tree])
      }
    },
    end: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  }
}
