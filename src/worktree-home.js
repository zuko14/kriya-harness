import { randomUUID } from "node:crypto"
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// Worktrees are executable project data. Keep them outside the sandbox's
// private home, with a stable, per-installation namespace for crash recovery.
export function worktreeHome(home, create = true) {
  const marker = join(home, ".worktree-id")
  if (!lstatSync(marker, { throwIfNoEntry: false })) {
    if (!create) return
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const id = randomUUID()
    const tmp = marker + "." + id
    writeFileSync(tmp, id, { flag: "wx", mode: 0o600 })
    try {
      linkSync(tmp, marker)
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    } finally {
      unlinkSync(tmp)
    }
  }
  if (!lstatSync(marker).isFile()) throw Error("Unsafe worktree identity")
  const id = readFileSync(marker, "utf8")
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid worktree identity")
  const dir = join(dirname(realpathSync.native(home)), ".kriya-work-" + id)
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir, { throwIfNoEntry: false })
  if (!st && !create) return
  if (!st?.isDirectory() || (process.getuid && (st.uid !== process.getuid() || st.mode & 0o077)))
    throw Error("Unsafe worktree directory")
  return dir
}
