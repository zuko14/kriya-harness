import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// The shared read cache (Harness 3.0 HX8 hook, AGENTS §5; used by HX11's context engine): what a
// tool derived from a file (an outline, a summary), keyed by the sha256 of the file's bytes and a
// kind, so Swarm v2's parts (each a `kriya run` in its own worktree, KRIYA_READ_CACHE naming the
// folder) never derive the same thing twice. Content-addressed, so a changed file is a new key and
// nothing is ever stale. Never holds a secret more than the file itself did; the folder is the
// swarm's own and is removed with it.

export const MAX_VALUE = 256 * 1024
const KIND = /^[a-z][a-z0-9_-]{0,31}$/

export const fileKey = (bytes) => createHash("sha256").update(bytes).digest("hex")

const slot = (dir, key, kind) => {
  if (!/^[0-9a-f]{64}$/.test(key) || !KIND.test(kind)) throw new Error("read cache: bad key")
  return join(dir, key.slice(0, 2), `${key}.${kind}`)
}

/** The cached value for a file's bytes and a kind, or undefined; never throws */
export function cached(dir, bytes, kind) {
  if (!dir) return undefined
  try {
    return readFileSync(slot(dir, fileKey(bytes), kind), "utf8")
  } catch {
    return undefined
  }
}

/** Stores a value (atomic rename, so a reader never sees half of it); never throws */
export function remember(dir, bytes, kind, value) {
  if (!dir || typeof value !== "string" || value.length > MAX_VALUE) return false
  try {
    const path = slot(dir, fileKey(bytes), kind)
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
    writeFileSync(`${path}.tmp`, value, { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
    return true
  } catch {
    return false
  }
}

// Read de-duplication (Harness 3.0 HX11, switch context-engine; PERFORMANCE_ENGINE §3.3): a file read
// again in the same session with the same range and the same content hash, with no compaction and no
// edit of it in between, comes back as one line pointing at the earlier result instead of the text.
// In memory per session; a changed file is a new hash, so the note is never stale. `fresh: true` in
// the call (when the tool accepts it) or another offset or limit reads it in full.

export const readKey = ({ path, offset, end }) => `${path}#${offset ?? 1}-${end ?? ""}`

export function readDedup() {
  const sessions = new Map()
  const of = (session) => {
    let s = sessions.get(session)
    if (!s) {
      s = { step: 0, reads: new Map() }
      sessions.set(session, s)
      if (sessions.size > 200) sessions.delete(sessions.keys().next().value)
    }
    return s
  }
  return {
    /** One tool call in the session (the step count the note names) */
    tick(session) {
      return ++of(session).step
    },
    /**
     * @returns the note when this read is unchanged since an earlier one, else undefined (and remembered)
     * @param {{ session: string, path: string, offset?: number, end?: number, text: string, fresh?: boolean }} read
     */
    check({ session, path, offset, end, text, fresh = false }) {
      const s = of(session)
      const key = readKey({ path, offset, end })
      const hash = fileKey(text)
      const before = s.reads.get(key)
      if (!fresh && before?.hash === hash) return `Unchanged since step ${before.step} (sha256 ${hash.slice(0, 12)}): ${path}, lines ${offset ?? 1}–${end ?? "end"}. Use the text from that step; to read it in full again, pass another offset or limit.`
      s.reads.set(key, { hash, step: s.step })
      return undefined
    },
    /** An edit or write of a file: its earlier reads no longer count */
    changed(session, path) {
      const s = sessions.get(session)
      if (!s) return
      for (const key of [...s.reads.keys()]) if (key.startsWith(`${path}#`)) s.reads.delete(key)
    },
    /** A compaction: nothing earlier is in the context for sure any more */
    compacted(session) {
      sessions.get(session)?.reads.clear()
    },
  }
}
