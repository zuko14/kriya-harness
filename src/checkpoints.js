import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, parse, relative, resolve, sep } from "node:path"

import { git as runGit } from "./git.js"
import { kriyaHome } from "./paths.js"
import { safeRealpath } from "./skill-switches.js"
import { projectKey } from "./runrecord.js"

// Step checkpoints and undo (H14b, K3; KRIYA_LOOP.md in the Kriya
// repository). Before the agent changes files, the working tree (tracked
// and untracked files, never ignored ones) is saved as a commit on Kriya's
// own ref, refs/kriya/checkpoints/<session>/<n>. `kriya undo` puts the
// working tree back one step. What's never touched: the person's branches,
// tags, stash, HEAD and index (every git call that stages uses a separate
// index file), ignored files, and anything under .git but Kriya's refs and
// git's object store. Before an undo changes a file, the state it replaces
// is saved too (refs/kriya/undone/<n>), so an undo can be undone.

export const REF_ROOT = "refs/kriya"
export const KEEP = 100 // checkpoints kept per session; older refs are dropped
const MB = 1024 * 1024
const SESSION = /^[A-Za-z0-9_-]{1,128}$/
// Neutral identity, so a checkpoint never depends on (or pretends to be) the person's git config
const IDENTITY = {
  GIT_AUTHOR_NAME: "Kriya Harness",
  GIT_AUTHOR_EMAIL: "harness@kriya.invalid",
  GIT_COMMITTER_NAME: "Kriya Harness",
  GIT_COMMITTER_EMAIL: "harness@kriya.invalid",
}

export class CheckpointError extends Error {}

// Folders that aren't git repositories (2026-11-04, owner: "it created the
// files … why it was not showing at all"): checkpoints, undo and the Changes
// tab use a private git store in ~/.kriya/shadow/<folder hash>.git whose
// work tree is the folder. Nothing is written into the folder itself (no
// .git); dependency, build and cache folders are left out; the home folder
// and filesystem roots are never tracked. A real repository always wins.
const shadows = new Map() // folder → its store's git dir
export const SHADOW_EXCLUDES = [
  "node_modules/", ".npm-cache/", ".npm/", ".pnpm-store/", ".yarn/", "bower_components/",
  "dist/", "build/", "out/", ".next/", ".nuxt/", ".svelte-kit/", ".turbo/", ".cache/", ".parcel-cache/", ".vite/",
  "coverage/", "target/", ".venv/", "venv/", "__pycache__/", "*.pyc", ".gradle/", ".idea/", ".vscode/",
  ".DS_Store", "Thumbs.db", "*.log", "playwright-report/", "test-results/", ".playwright/", ".git/",
]
const EXCLUDE_HEAD = "# Kriya Harness: never tracked in this folder"

// A folder's snapshots and restores share one index file, so in this process they take turns
const turns = new Map() // folder → the last one's promise
function inTurn(root, work) {
  const mine = (turns.get(root) ?? Promise.resolve()).then(work)
  const settled = mine.catch(() => {}).then(() => turns.get(root) === settled && turns.delete(root))
  turns.set(root, settled)
  return mine
}

// The first snapshot of a big folder reads every file; later ones only what changed
const SHADOW_TIMEOUT_MS = 60_000

async function git(cwd, args, { env, input, timeout, raw = false } = {}) {
  // raw: git as the folder itself sees it, never through Kriya's store
  const store = raw ? undefined : shadows.get(cwd)
  const full = store ? ["--git-dir", store, ...args] : args
  const r = await runGit(full, { cwd, env: { LC_ALL: "C", ...env }, input, encoding: "buffer", maxBuffer: 256 * MB, ...(timeout && { timeout }) })
  if (r.code === 0) return r.stdout
  const said = r.stderr.trim()
  throw Object.assign(new CheckpointError(said.split("\n")[0] || r.error?.message), { said })
}
const text = async (cwd, args, options) => (await git(cwd, args, options)).toString().trim()

/** The repository's top folder, or undefined when `cwd` isn't in one. */
export async function repoRoot(cwd) {
  try {
    return await text(cwd, ["rev-parse", "--show-toplevel"], { raw: true })
  } catch {
    return undefined
  }
}

/** Whether a folder is too broad to track: the home folder or a filesystem root */
export function tooBroad(folder, home = homedir()) {
  const real = resolve(folder)
  return real === resolve(home) || real === parse(real).root
}

/** The private store's git dir for a folder that isn't a repository */
export const shadowDir = (folder) => join(kriyaHome(), "shadow", `${projectKey(folder)}.git`)

/**
 * Where checkpoints for `cwd` live: its repository's top folder, or, for a
 * folder in no repository, the folder itself with its private store set up
 * (undefined for the home folder or a filesystem root, or without git).
 * @returns {Promise<{ root: string, shadow: boolean } | undefined>}
 */
export async function trackedRoot(cwd) {
  const repo = await repoRoot(cwd)
  if (repo) {
    // A folder that became a repository (git init) is the repository's again
    shadows.delete(repo)
    return { root: repo, shadow: false }
  }
  if (!existsSync(cwd)) return undefined
  const folder = safeRealpath(cwd)
  if (tooBroad(folder)) return undefined
  const store = shadowDir(folder)
  try {
    await inTurn(store, () => openStore(folder, store))
  } catch {
    return undefined
  }
  shadows.set(folder, store)
  return { root: folder, shadow: true }
}

async function openStore(folder, store) {
  // The exclude file is written last: with it, the store is whole
  const exclude = join(store, "info", "exclude")
  try {
    if (readFileSync(exclude, "utf8").startsWith(EXCLUDE_HEAD)) return
  } catch {
    // No store yet
  }
  mkdirSync(dirname(store), { recursive: true })
  await git(dirname(store), ["init", "-q", "--bare", store])
  await git(dirname(store), ["--git-dir", store, "config", "core.bare", "false"])
  await git(dirname(store), ["--git-dir", store, "config", "core.worktree", folder])
  // Kriya's store keeps no reflogs or hooks of its own
  await git(dirname(store), ["--git-dir", store, "config", "core.logAllRefUpdates", "false"])
  mkdirSync(join(store, "info"), { recursive: true })
  writeFileSync(exclude, `${EXCLUDE_HEAD}\n${SHADOW_EXCLUDES.join("\n")}\n`)
}

// Kriya's own index per repository, kept between snapshots so `add -A` only
// rereads what changed; outside the repository, so .git gains nothing else
const indexFile = (root) => join(kriyaHome(), "checkpoint-index", `${projectKey(root)}.index`)

// Longer than staging takes: a lock this old was left by a git that was killed
const STALE_LOCK_MS = 10 * 60_000
const NO_COMMIT = /^error: '.*' does not have a commit checked out$|^error: unable to index file '.*'$|^$/

async function stage(root, index) {
  const options = { env: { GIT_INDEX_FILE: index }, ...(shadows.has(root) && { timeout: SHADOW_TIMEOUT_MS }) }
  try {
    await git(root, ["add", "-A", "--", "."], options)
  } catch (error) {
    if (!/does not have a commit checked out/.test(error.said)) throw error
    // A nested repository with no commit has nothing to point at: the rest is saved without it
    await git(root, ["add", "-A", "--ignore-errors", "--", "."], options).catch((again) => {
      if (!again.said?.split("\n").every((line) => NO_COMMIT.test(line.trim()))) throw again
    })
  }
  return text(root, ["write-tree"], options)
}

async function takeSnapshot(root) {
  const index = indexFile(root)
  const lock = `${index}.lock`
  mkdirSync(dirname(index), { recursive: true })
  try {
    return await stage(root, index)
  } catch (error) {
    if (/index file (smaller|corrupt)|index signature|bad (index|signature)|index file .*(corrupt|smaller)/i.test(error.said)) {
      rmSync(index, { force: true })
      return stage(root, index)
    }
    const held = statSync(lock, { throwIfNoEntry: false })
    if (!held) throw error
    if (Date.now() - held.mtimeMs > STALE_LOCK_MS) {
      rmSync(lock, { force: true })
      return stage(root, index)
    }
    // Another Kriya process is staging this folder: work on a copy of the index
    const copy = `${index}.${process.pid}.${randomUUID()}`
    try {
      const kept = statSync(index, { throwIfNoEntry: false })
      if (kept) {
        copyFileSync(index, copy)
        // Git trusts a file older than its index: a copy with a newer time would hide an edit made in the index's second
        utimesSync(copy, kept.atime, kept.mtime)
      }
      return await stage(root, copy)
    } finally {
      rmSync(copy, { force: true })
      rmSync(`${copy}.lock`, { force: true })
    }
  }
}

/** The working tree as a tree object: tracked and untracked files, not ignored ones. */
export const snapshot = (root) => inTurn(root, () => takeSnapshot(root))

const seq = (ref) => Number(ref.split("/").pop())

/** Kriya's checkpoints (all, or those under one ref), newest first: { ref, commit, tree, at, label, session, kind } */
export async function listCheckpoints(root, under = REF_ROOT) {
  const out = await text(root, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(tree)%09%(creatordate:iso-strict)%09%(contents:subject)", under])
  if (!out) return []
  return out
    .split("\n")
    .map((line) => {
      const [ref, commit, tree, at, label] = line.split("\t")
      const parts = ref.split("/")
      const kind = parts[2] === "undone" ? "undone" : "checkpoint"
      return { ref, commit, tree, at, label, kind, session: kind === "checkpoint" ? parts[3] : undefined, n: seq(ref) }
    })
    .sort((a, b) => b.at.localeCompare(a.at) || b.n - a.n)
}

async function save(root, prefix, tree, label, now) {
  const existing = await listCheckpoints(root, prefix)
  let n = existing.reduce((max, c) => Math.max(max, c.n), 0) + 1
  const date = now().toISOString()
  const commit = await text(root, ["commit-tree", tree, "-m", label], {
    env: { ...IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  })
  // Created, never overwritten: another Kriya process may have just taken this number
  let ref
  for (const last = n + 5; ; n++) {
    ref = `${prefix}/${String(n).padStart(6, "0")}`
    try {
      await git(root, ["update-ref", ref, commit, "0".repeat(commit.length)])
      break
    } catch (error) {
      if (n >= last) throw error
    }
  }
  // Keep the newest KEEP; dropping a ref leaves its objects to git's own gc
  for (const old of existing.sort((a, b) => b.n - a.n).slice(KEEP - 1)) await git(root, ["update-ref", "-d", old.ref])
  return { ref, commit, tree, at: date, label }
}

/**
 * Saves the working tree before a change, unless it's the same as the
 * session's last checkpoint.
 * @returns {Promise<undefined | { ref: string, commit: string, tree: string, created: boolean }>} undefined where nothing can be tracked
 */
export async function checkpoint(cwd, sessionId, label, now = () => new Date()) {
  if (!SESSION.test(sessionId)) throw new CheckpointError("That session id can't name a checkpoint.")
  const root = (await trackedRoot(cwd))?.root
  if (!root) return undefined
  return inTurn(root, async () => {
    const tree = await takeSnapshot(root)
    const prefix = `${REF_ROOT}/checkpoints/${sessionId}`
    const last = (await listCheckpoints(root, prefix))[0]
    if (last?.tree === tree) return { ...last, created: false }
    return { ...(await save(root, prefix, tree, String(label).replace(/\s+/g, " ").slice(0, 200), now)), created: true }
  })
}

/** The files that differ between two trees, by what restoring `to` does to each. */
async function differences(root, from, to) {
  const out = (await git(root, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to])).toString()
  const fields = out.split("\0").filter(Boolean)
  const write = []
  const remove = []
  const added = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === "A") added.push(fields[i + 1])
    const paths = fields[i] === "D" ? remove : write
    paths.push(fields[i + 1])
  }
  return { write, remove, added }
}

/**
 * One step back from the files as they are: if they match a checkpoint
 * (a previous undo landed there), the newest older one that differs;
 * otherwise (new work since) the newest that differs. Never forward.
 * @param {Array<{ tree: string }>} checkpoints newest first
 */
export function stepBack(checkpoints, current) {
  const here = checkpoints.findIndex((c) => c.tree === current)
  return checkpoints.slice(here + 1).find((c) => c.tree !== current)
}

/**
 * Puts the working tree back to a checkpoint. With no `target`, one step
 * back (stepBack).
 * @param {string} cwd
 * @param {{ target?: number, now?: () => Date }} [options] target: a number from `kriya undo --list`
 */
export async function undo(cwd, { target, now = () => new Date() } = {}) {
  const root = (await trackedRoot(cwd))?.root
  if (!root) throw new CheckpointError("Kriya doesn't track this folder (your home folder or a drive root), so there are no checkpoints to go back to.")
  return inTurn(root, async () => {
    const all = await listCheckpoints(root)
    const current = await takeSnapshot(root)
    const chosen = target === undefined ? stepBack(all.filter((c) => c.kind === "checkpoint"), current) : all[target - 1]
    if (!chosen) throw new CheckpointError(target === undefined ? "Nothing to undo: no checkpoint differs from the files as they are." : `There's no checkpoint ${target}; kriya undo --list shows them.`)
    if (chosen.tree === current) return { root, restored: chosen, changed: 0, saved: undefined }
    return { root, restored: chosen, ...(await restore(root, current, chosen.tree, `before undo to ${chosen.label}`, now)) }
  })
}

/**
 * Loop v2: puts the working tree back to `tree` (a checkpoint's), the way
 * undo does, keeping what it replaces on refs/kriya/undone first.
 * @returns {Promise<undefined | { changed: number, saved?: object }>} undefined where nothing can be tracked
 */
export async function restoreTree(cwd, tree, label, now = () => new Date()) {
  const root = (await trackedRoot(cwd))?.root
  if (!root) return undefined
  return inTurn(root, async () => {
    const current = await takeSnapshot(root)
    return current === tree ? { changed: 0, saved: undefined } : restore(root, current, tree, String(label).replace(/\s+/g, " ").slice(0, 200), now)
  })
}

async function restore(root, current, tree, label, now) {
  const { write, remove, added } = await differences(root, current, tree)
  // These paths have no copy in the safety snapshot. Check before removing even .gitignore.
  const present = added.filter((path) => {
    try {
      return lstatSync(join(root, path), { throwIfNoEntry: false })?.isDirectory() === false
    } catch (error) {
      if (error.code === "ENOTDIR") return false
      throw error
    }
  })
  const ignored = present.length && (await ignoredPaths(root, present))[0]
  if (ignored) throw new CheckpointError(`${ignored} is ignored by Git.`)
  // What this replaces is kept first: nothing is lost
  const saved = await save(root, `${REF_ROOT}/undone`, current, label, now)

  // Removed first: where only a name's case changed, both names are one file on macOS and Windows
  const base = resolve(root) // git names it with "/" on Windows too
  const kept = []
  for (const path of remove) {
    const file = resolve(base, path)
    if (/^\.\.($|[\\/])/.test(relative(base, file))) continue
    try {
      unlinkSync(file)
    } catch {
      // Already gone, or a nested repository's folder, which an undo leaves alone
      if (lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === false) kept.push(path)
      continue
    }
    // Folders the undo emptied go too, never the root
    for (let dir = dirname(file); dir !== base && dir.startsWith(base + sep); dir = dirname(dir)) {
      try {
        rmdirSync(dir)
      } catch {
        break
      }
    }
  }
  if (write.length) {
    const index = `${indexFile(root)}.${process.pid}.${randomUUID()}`
    const env = { GIT_INDEX_FILE: index }
    try {
      await git(root, ["read-tree", tree], { env })
      await git(root, ["checkout-index", "-f", "-z", "--stdin"], { env, input: `${write.join("\0")}\0` })
    } finally {
      rmSync(index, { force: true })
    }
  }
  // Kriya's index now matches the restored files
  await takeSnapshot(root)
  if (kept.length) throw new CheckpointError(`${kept[0]}${kept.length > 1 ? ` and ${kept.length - 1} more` : ""} couldn't be removed; every other file was put back`)
  return { changed: write.length + remove.length, saved }
}

/* ───────── the Changes tab in a folder with no repository (src/changes.js) ───────── */

/**
 * The files before the session's first change: the oldest checkpoint that
 * is the session's own or was taken in the folder after the session began
 * (`since`, ms). A step's builder is a child agent whose checkpoints carry
 * its own id, so time is what ties them to the session that started it.
 */
export async function sessionBase(root, sessionId, since) {
  if (!SESSION.test(sessionId)) return undefined
  const started = Number.isFinite(since) ? since : undefined
  const mine = (await listCheckpoints(root)).filter((c) => c.kind === "checkpoint" && (c.session === sessionId || (started !== undefined && Date.parse(c.at) >= started)))
  return mine.sort((a, b) => a.at.localeCompare(b.at) || a.n - b.n)[0]?.tree
}

/** Files that differ between two trees: { path, status, from?, added?, deleted?, binary? } */
export async function treeChanges(root, from, to) {
  const names = (await git(root, ["diff-tree", "-r", "-z", "-M", "--name-status", from, to])).toString().split("\0").filter(Boolean)
  const counts = new Map()
  const numstat = (await git(root, ["diff-tree", "-r", "-z", "-M", "--numstat", from, to])).toString().split("\0")
  for (let i = 0; i < numstat.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(numstat[i])
    if (!m) continue
    let path = m[3]
    if (path === "") {
      i++
      path = numstat[++i]
    }
    counts.set(path, m[1] === "-" ? { binary: true } : { added: Number(m[1]), deleted: Number(m[2]) })
  }
  const files = []
  for (let i = 0; i < names.length; ) {
    const code = names[i++]
    const renamed = code[0] === "R" || code[0] === "C"
    const fromPath = renamed ? names[i++] : undefined
    const path = names[i++]
    const status = code[0] === "A" ? "added" : code[0] === "D" ? "deleted" : renamed ? "renamed" : "modified"
    files.push({ path, status, ...(fromPath && { from: fromPath }), ...(counts.get(path) ?? {}) })
  }
  return files
}

// A diff Kriya reads or applies looks the same whatever the person's git config says
export const PLAIN_DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-U3", "--submodule=short"]

/** A file's text in a tree; undefined where the tree doesn't have it */
export const treeFile = (root, tree, path) => git(root, ["cat-file", "blob", `${tree}:${path}`]).then((b) => b.toString(), () => undefined)

/** Which of these files (relative to the root) no checkpoint holds, because git ignores them */
export async function ignoredPaths(cwd, paths) {
  const root = (await trackedRoot(cwd))?.root
  if (!root) return paths
  try {
    const out = (await git(root, ["check-ignore", "-z", "--stdin"], { input: `${paths.join("\0")}\0` })).toString().split("\0")
    return paths.filter((p) => out.includes(p))
  } catch (error) {
    // Exit 1 and no words: none of them is ignored. Anything else: unknown, so none counts as held
    return error.said ? paths : []
  }
}

/** One file's unified diff between two trees */
export async function treeFileDiff(root, from, to, path, fromPath) {
  return (await git(root, ["--literal-pathspecs", "diff", ...PLAIN_DIFF, "-M", from, to, "--", ...(fromPath ? [fromPath] : []), path])).toString()
}
