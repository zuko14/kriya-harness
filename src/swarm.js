import { worktreeHome } from "./worktree-home.js"
import { spawn as spawnProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, isAbsolute, join, normalize, relative, resolve, sep } from "node:path"

import { PLAIN_DIFF } from "./checkpoints.js"
import { git as runGit } from "./git.js"
import { gitEnv, kriyaHome, PACKAGE_ROOT } from "./paths.js"
import { secretFile } from "./project-secrets.js"
import { childEnv, closeLease, heldDirs, openLease, readyWords, recipeFor, setUpStep } from "./ready.js"
import { SECRET } from "./scout.js"
import { projectKey } from "./runrecord.js"
import { canonicalPath } from "./skill-switches.js"

// Swarm (src/work.js, Kriya-Tavi docs/kriya-harness/WORK_MODES.md): 2–4 independent parts of
// one job at once, each a `kriya run --work quick` in its own git worktree under ~/.kriya/swarm,
// started from the person's current tracked state. Code decides what counts: a part's child
// exited 0, changed something, and changed only the paths it declared; the parts' paths are
// disjoint, so their patches can't touch the same file. Ready parts are applied to the
// project one by one (`git apply --check` first); the lead then runs kriya_verify on the whole.

export const MIN_PARTS = 2
export const MAX_PARTS = 4
export const MAX_PATHS = 20
export const TASK_CHARS = 4000
export const OUTPUT_CHARS = 1500

export class SwarmError extends Error {}

// One model on this computer serves one part at a time: parallel parts only share it and each part's clock
// runs while it waits (2026-12-16, 9B local model: two parts both hit the 20-minute cap with no change)
const lstatOrNull = (path) => {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}
export const concurrency = (env = process.env, local = false) => {
  const n = Number(env.KRIYA_SWARM_CONCURRENCY ?? (local ? 1 : 3))
  return Number.isInteger(n) && n >= 1 && n <= MAX_PARTS ? n : 3
}
const partMinutes = (env = process.env) => {
  const n = Number(env.KRIYA_SWARM_MINUTES ?? 30)
  return Number.isFinite(n) && n > 0 && n <= 240 ? n : 30
}

/** A path a part may change: relative, inside the project, normalized with forward slashes, no trailing slash */
export function cleanPath(value, root) {
  let raw = String(value ?? "").trim()
  // An absolute path inside the project (a 9B lead wrote them, 2026-12-16) is the same path, relative
  if (root && isAbsolute(raw)) {
    const rel = relative(resolve(root), resolve(raw))
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) raw = rel
  }
  if (!raw || isAbsolute(raw) || /^[a-z]:/i.test(raw)) throw new SwarmError(`"${raw}" isn't a path inside the project.`)
  const path = normalize(raw).split(sep).join("/").replace(/\/+$/, "")
  if (path === "." || path === ".." || path.startsWith("../") || path === ".git" || path.startsWith(".git/")) throw new SwarmError(`"${raw}" isn't a path a part may change.`)
  return path
}

/** Whether `file` is `scope` or inside it */
export const within = (file, scope) => file === scope || file.startsWith(`${scope}/`)

/**
 * The parts, checked: 2–4, each with a task, a done_when and its paths; no path shared or nested across parts.
 * @returns {{ title: string, task: string, doneWhen: string, paths: string[] }[]}
 */
export const DEFAULT_DONE = "the project's check passes"

export function validateParts(parts, root, ordered = () => false) {
  if (!Array.isArray(parts) || parts.length < MIN_PARTS || parts.length > MAX_PARTS) throw new SwarmError(`A swarm has ${MIN_PARTS} to ${MAX_PARTS} parts; for one part, use kriya_plan.`)
  const clean = parts.map((p, i) => {
    const title = String(p?.title ?? "").trim().slice(0, 120)
    const task = String(p?.task ?? "").trim()
    // Done is the child's check either way (--auto-check); a missing done_when isn't worth another model call
    const doneWhen = String(p?.done_when ?? "").trim() || DEFAULT_DONE
    if (!title || !task) throw new SwarmError(`Part ${i + 1} needs a title and a task.`)
    if (task.length > TASK_CHARS) throw new SwarmError(`Part ${i + 1}'s task is over ${TASK_CHARS} characters.`)
    if (!Array.isArray(p?.paths) || !p.paths.length || p.paths.length > MAX_PATHS) throw new SwarmError(`Part ${i + 1} names 1 to ${MAX_PATHS} paths it may change.`)
    return { title, task, doneWhen: doneWhen.slice(0, 1000), paths: [...new Set(p.paths.map((x) => cleanPath(x, root)))] }
  })
  for (let a = 0; a < clean.length; a++)
    for (let b = a + 1; b < clean.length; b++)
      if (!ordered(a, b)) for (const x of clean[a].paths)
        for (const y of clean[b].paths)
          if (within(x, y) || within(y, x)) throw new SwarmError(`Parts ${a + 1} and ${b + 1} both may change ${x === y ? x : `${x} and ${y}`}: parts run at once, so their paths must not overlap.`)
  return clean
}

/** The prompt one part's child run gets */
export function partPrompt(part, built = []) {
  return `${part.task}

Done when: ${part.doneWhen}
${built.length ? `\nYour copy already has the finished work of: ${built.join("; ")}. Build on it; don't redo it.\n` : ""}
Change only these paths: ${part.paths.join(", ")}. Other parts of this job run at the same time in other copies of the project and change other files, so change nothing else. Finish by running the project's check.`
}

export const git = async (cwd, args, input, env) => {
  const { code, stdout, stderr } = await runGit(args, { cwd, input, env: { GIT_OPTIONAL_LOCKS: "0", ...env } })
  if (code !== 0) throw new SwarmError(`git ${args[0]}: ${stderr.trim().slice(0, 400)}`)
  return stdout
}

/**
 * A builder's command line. Standalone stays standalone: the launcher never takes Standalone Mode
 * from the shell, so without the flag a signed-in person's parts would run on Kriya's models.
 */
export const childArgs = (prompt, env = process.env) => [join(PACKAGE_ROOT, "bin", "kriya.js"), "run", ...(env.KRIYA_STANDALONE === "on" ? ["--standalone"] : []), "--mode", "auto", "--work", "quick", "--auto-check", prompt]

/** A child run's governor route: the host's relay with the role path (`sub`), only with the governor on */
export const governorEnv = (env = process.env, role = "sub") => (env.KRIYA_GOVERNOR === "on" && /^http:\/\/127\.0\.0\.1:\d+$/.test(env.KRIYA_GOVERNOR_RELAY ?? "") ? { KRIYA_GOVERNOR_URL: `${env.KRIYA_GOVERNOR_RELAY}/p/${role}` } : {})

/** How long a child has to end after it is asked to, before it is killed */
export const STOP_GRACE_MS = 15_000

/**
 * Follows a started child to its end: asked to stop at its time limit or by `signal`, killed when it
 * ignores that. Always answers, also when the killed child's own children keep its output open (Windows).
 * @returns {Promise<{ code: number, output: string, stopped?: true, timedOut?: true }>}
 */
export function followChild(child, { ms, signal, chars = OUTPUT_CHARS * 4, graceMs = STOP_GRACE_MS }) {
  return new Promise((done) => {
    let output = ""
    let why
    let grace
    const keep = (chunk) => (output = (output + chunk).slice(-chars))
    // Decoded as a stream: a letter's bytes can arrive in two chunks
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding?.("utf8")
    child.stdout.on("data", keep)
    child.stderr.on("data", keep)
    const end = (code, extra) => {
      clearTimeout(timer)
      clearTimeout(grace)
      signal?.removeEventListener("abort", stopped)
      done({ code, output, ...((why || extra) && { stopped: true }), ...(why === "time" && { timedOut: true }) })
    }
    const stop = (reason) => {
      if (why) return
      why = reason
      child.kill("SIGTERM")
      grace = setTimeout(() => {
        child.kill("SIGKILL")
        end(1)
      }, graceMs)
      grace.unref?.()
    }
    const stopped = () => stop("person")
    const timer = setTimeout(() => stop("time"), ms)
    timer.unref?.()
    signal?.addEventListener("abort", stopped, { once: true })
    if (signal?.aborted) stopped()
    child.on("error", (error) => {
      output = String(error.message)
      end(1)
    })
    child.on("close", (code, killed) => end(code ?? 1, killed))
  })
}

/** One child run: `kriya run --work quick --mode auto --auto-check` in the part's worktree; never throws */
export async function runChild({ cwd, prompt, signal, env = process.env, minutes = partMinutes(env) }) {
  if (signal?.aborted) return NOT_STARTED
  const child = spawnProcess(process.execPath, childArgs(prompt, env), {
    cwd,
    // One level deep: a part never starts its own swarm. With the governor (HX9), the host's relay paces it as a subagent
    env: gitEnv({ KRIYA_SWARM_CHILD: "1", KRIYA_WORK_MODES: "on", ...governorEnv(env) }, env),
    stdio: ["ignore", "pipe", "pipe"],
  })
  const { output, timedOut, ...ended } = await followChild(child, { ms: minutes * 60_000, signal })
  return { ...ended, output: `${output.slice(-OUTPUT_CHARS)}${timedOut ? `\nStopped at its ${minutes}-minute limit.` : ""}` }
}

const NOT_STARTED = Object.freeze({ code: 1, output: "Stopped before it started.", stopped: true })

/** Runs `work` over `items` with at most `n` at once, results in order */
async function pool(items, n, work) {
  const results = new Array(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await work(items[i], i)
    }
  })
  await Promise.all(lanes)
  return results
}

/** At most `n` pieces of work at once, first come first served */
export function slots(n) {
  let free = n
  const waiting = []
  return async (work) => {
    if (free > 0) free--
    else await new Promise((go) => waiting.push(go))
    try {
      return await work()
    } finally {
      // Handed straight to the next in line, so nobody slips in between
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}

// The worktree helpers (exported for Best-of-N, worktree agents and Swarm v2; Swarm v1 uses them unchanged)

/** Git's NUL-separated names: with newlines it quotes every non-ASCII one, and a quoted path matches nothing */
const names = (out) => out.split("\0").filter(Boolean)

/** Whether `root` is in git with a commit; the base to start from (the person's tracked changes too, unless `changes` is off) and the untracked files */
export async function worktreeBase(root, what = "Swarm", { changes = true } = {}) {
  if ((await git(root, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")).trim() !== "true") throw new SwarmError(`${what} needs a git repository: each part works in its own worktree.`)
  const head = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => "")).trim()
  if (!head) throw new SwarmError(`${what} needs at least one commit: worktrees start from it.`)
  // The person's tracked changes too, without touching their tree, index or stash
  const copy = async () => {
    try {
      return (await git(root, ["stash", "create"])).trim()
    } catch (error) {
      // From HEAD instead, the parts would rebuild over changes they can't see, and their patches would conflict
      throw new SwarmError(`${what} couldn't copy your current changes (${error.message}). If a merge, rebase or cherry-pick is open, finish or abort it first.`)
    }
  }
  const base = (changes && (await copy())) || head
  const untracked = names(await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).catch(() => ""))
  return { head, base, untracked }
}

/** `base` plus the untracked `files` (what earlier parts created), as a commit; the project's tree, index and stash stay as they are */
async function baseWith(root, base, files, index) {
  if (!files.length) return base
  const env = { GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: "Kriya", GIT_AUTHOR_EMAIL: "kriya@localhost", GIT_COMMITTER_NAME: "Kriya", GIT_COMMITTER_EMAIL: "kriya@localhost" }
  try {
    return await withRepo(root, async () => {
      await git(root, ["read-tree", base], undefined, env)
      await git(root, ["update-index", "--add", "-z", "--stdin"], files.join("\0"), env)
      const tree = (await git(root, ["write-tree"], undefined, env)).trim()
      return (await git(root, ["commit-tree", tree, "-p", base, "-m", "kriya swarm"], undefined, env)).trim()
    })
  } finally {
    rmSync(index, { force: true })
  }
}

// git reads every registered worktree while it adds one, and parallel git add/write-tree
// calls sharing one .git/objects store can fail with EACCES on Windows NTFS when writing
// the same loose object simultaneously. Serialize per canonical common git directory.
const worktreeTurn = new Map()
const oneAtATime = (key, work) => {
  const mine = (worktreeTurn.get(key) ?? Promise.resolve()).then(work)
  const last = mine.catch(() => undefined).then(() => worktreeTurn.get(key) === last && worktreeTurn.delete(key))
  worktreeTurn.set(key, last)
  return mine
}
async function repoKey(path) {
  try {
    const common = (await git(path, ["rev-parse", "--git-common-dir"])).trim()
    if (common) return canonicalPath(resolve(path, common))
  } catch {
    // Unavailable or not a git worktree yet: serialize by the resolved path
  }
  return canonicalPath(path)
}
const withRepo = async (path, work) => oneAtATime(await repoKey(path), work)

/** The project's node_modules linked into a copy that has none (a committed one is there already) */
function linkModules(root, tree) {
  const modules = join(root, "node_modules")
  if (existsSync(modules) && !lstatOrNull(join(tree, "node_modules"))) symlinkSync(modules, join(tree, "node_modules"), "junction")
}

/** One detached worktree at `base`, with the project's node_modules linked (removed before the diff) */
export async function addWorktree(root, tree, base) {
  await withRepo(root, () => git(root, ["worktree", "add", "--detach", tree, base]))
  linkModules(root, tree)
}

/**
 * Makes a worktree ready by the project's confirmed recipe (src/ready.js): its own ports, database name, variables and,
 * with an install, node_modules. Without a recipe nothing changes. What setup itself changed becomes the base of the
 * copy's diff, so it is never in a patch. `removeWorktrees` cleans up, also after a setup that failed half way.
 * @returns {Promise<{ base: string, env: NodeJS.ProcessEnv, words: string, note?: string }>}
 */
export async function prepareWorktree(root, tree, base, { dir, home = kriyaHome(), env = process.env, signal, readOnly } = {}) {
  const { recipe, note } = recipeFor(root, { home, readOnly })
  if (!recipe) return { base, env, words: "", ...(note && { note }) }
  const ready = await openLease({ root, tree, dir, recipe, home, env })
  if (recipe.install) {
    // Through the link, an install would empty the project's own
    if (lstatOrNull(join(tree, "node_modules"))?.isSymbolicLink()) unlinkSync(join(tree, "node_modules"))
    await setUpStep(ready.lease, "install", { env, signal })
    linkModules(root, tree)
  }
  if (recipe.prepare) await setUpStep(ready.lease, "prepare", { env, signal })
  // A committed node_modules is compared like any other file; else worktreeDiff takes it out. Naming an ignored one, even
  // to leave it out, is an error to git add
  const plain = (await git(tree, ["ls-files", "-z", "--", "node_modules"])) !== "" || (await git(tree, ["check-ignore", "-q", "node_modules"]).then(() => true, () => false))
  const only = ["--", ".", ...(plain ? [] : [":(exclude)node_modules"])]
  const secret = names(await git(tree, ["ls-files", "--others", "--exclude-standard", "-z", ...only])).find(secretFile)
  if (secret) throw new SwarmError(`The worktree recipe wrote ${secret}, which git doesn't ignore: add it to .gitignore, or its values could end up in a patch.`)
  const index = { GIT_INDEX_FILE: join(dir, `${basename(tree)}.ready.index`) }
  try {
    return await withRepo(root, async () => {
      await git(tree, ["read-tree", base], undefined, index)
      await git(tree, ["add", "-A", ...only], undefined, index)
      return { base: (await git(tree, ["write-tree"], undefined, index)).trim(), env: childEnv(env, ready), words: readyWords(ready.lease, ready.vars) }
    })
  } finally {
    rmSync(index.GIT_INDEX_FILE, { force: true })
  }
}

/** What a worktree changed against `base`, inside `paths` or not, and its patch when every change is inside */
export async function worktreeDiff(tree, base, paths) {
  // `paths`: prefixes (Swarm) or a predicate (an agent's globs)
  const inside = typeof paths === "function" ? paths : (f) => paths.some((p) => within(f, p))
  const link = join(tree, "node_modules")
  // Linux's rmSync refuses a link to a directory; a part that installed its own copy has it removed
  const kind = lstatOrNull(link)
  const committed = kind && (await git(tree, ["ls-files", "-z", "--", "node_modules"])) !== ""
  if (committed) {
    // The project's own files, compared like any other
  } else if (kind?.isSymbolicLink()) unlinkSync(link)
  else if (kind?.isDirectory()) rmSync(link, { recursive: true, force: true })
  await withRepo(tree, () => git(tree, ["add", "-A"]))
  // Both ends of a rename: by default git names only the new path, so moving a file in deleted one outside `paths`
  const changed = names(await git(tree, ["diff", "--cached", "--name-only", "--no-renames", "-z", base]))
  const outside = changed.filter((f) => !inside(f))
  const patch = changed.length && !outside.length ? await git(tree, ["diff", "--cached", ...PLAIN_DIFF, "--binary", "--no-renames", base]) : ""
  return { changed, outside, patch }
}

/** Applies a patch to `root` after `git apply --check`; throws SwarmError when it no longer applies */
export async function applyPatch(root, file, patch) {
  writeFileSync(file, patch, { mode: 0o600 })
  await git(root, ["apply", "--check", "--binary", "--whitespace=nowarn", file])
  await git(root, ["apply", "--binary", "--whitespace=nowarn", file])
}

/** Marks a run folder (Swarm, Best-of-N) as this process's: the start-up sweep leaves it alone while this process lives */
export function claimRunDir(dir) {
  writeFileSync(join(dir, ".owner"), JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 })
}

export const pidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

const writable = (file) => {
  try {
    chmodSync(file, 0o600)
  } catch {}
}

// A folder from before `.owner` existed is left alone this long, in case its run is still going
const UNCLAIMED_GRACE_MS = 60 * 60_000

/**
 * Harness 3.0 HX18 (PT-ENG-04): after a crash (kill -9, power loss) a Swarm or Best-of-N run never
 * reaches its `finally`. At the next start this removes every run folder under `<home>/swarm` and
 * `<home>/bon`, and every automation's worktree, whose owner process is gone: each worktree is unregistered from its repository
 * (`git worktree remove --force`, then `prune`) and the folder deleted. Never throws.
 * @returns {Promise<{ removed: string[], kept: string[] }>}
 */
export async function sweepRunDirs(home = kriyaHome(), { alive = pidAlive, now = Date.now() } = {}) {
  const removed = []
  const kept = []
  const subdirs = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name))
    } catch {
      return []
    }
  }
  // Include abandoned runs created by earlier releases.
  const groups = [home, worktreeHome(home, false)].filter(Boolean).flatMap(base => {
    const automations = join(base, "automations", "work")
    return [...subdirs(join(base, "swarm")), ...subdirs(join(base, "bon")), ...subdirs(join(base, "agents-runs")), ...(existsSync(automations) ? [automations] : [])]
  })
  // A set-up copy whose cleanup is still to do goes after it (src/ready.js sweepLeases)
  const held = heldDirs(home)
  for (const group of groups) {
    for (const run of subdirs(group)) {
      let owner = null
      try {
        owner = JSON.parse(readFileSync(join(run, ".owner"), "utf8"))
      } catch {}
      let live
      try {
        live = owner ? Number.isSafeInteger(owner.pid) && alive(owner.pid) : now - statSync(run).mtimeMs < UNCLAIMED_GRACE_MS
      } catch {
        continue // Gone since it was listed
      }
      if (live || held.has(run)) {
        kept.push(run)
        continue
      }
      for (const tree of subdirs(run)) {
        // A worktree's .git file names its repository: "gitdir: <root>/.git/worktrees/<name>"
        let root = null
        try {
          root = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(readFileSync(join(tree, ".git"), "utf8"))?.[1] ?? null
        } catch {}
        if (root) {
          await git(root, ["worktree", "remove", "--force", tree]).catch(() => undefined)
          await git(root, ["worktree", "prune"]).catch(() => undefined)
        }
      }
      try {
        rmSync(run, { recursive: true, force: true })
        removed.push(run)
      } catch {
        kept.push(run) // A file still open (Windows) or not ours to delete: the next start tries again
      }
    }
    try {
      if (!subdirs(group).length) rmSync(group, { recursive: true, force: true })
    } catch {}
  }
  return { removed, kept }
}

/** The diff took a copy's node_modules away; a cleanup command may need them. Best effort: the cleanup says what failed */
const linkForCleanup = (root, tree) => {
  try {
    if (existsSync(tree)) linkModules(root, tree)
  } catch {}
}

/** Removes worktrees and their folder, after their cleanup; never throws */
export async function removeWorktrees(root, trees, dir) {
  await Promise.all(trees.map((tree) => (linkForCleanup(root, tree), closeLease(tree))))
  await withRepo(root, async () => {
    for (const tree of trees) {
      // The link first: some gits on Windows follow a junction and would empty the project's own node_modules
      try {
        if (lstatOrNull(join(tree, "node_modules"))?.isSymbolicLink()) unlinkSync(join(tree, "node_modules"))
      } catch {}
      await git(root, ["worktree", "remove", "--force", tree]).catch(() => undefined)
    }
    await git(root, ["worktree", "prune"]).catch(() => undefined)
  })
  try {
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) // Windows: what ran in it may still be ending
  } catch {} // sweepRunDirs removes it at a later start
}

/** What a part's run came to; after a stop nothing is ready, whatever the run itself answered */
const partStatus = (child, outside, changed, signal) =>
  child.stopped || signal?.aborted ? "stopped" : child.code !== 0 ? "failed" : outside.length ? "out of scope" : !changed.length ? "no change" : "ready"

/** Applies a ready part, or says why it can't be; a stop between its run and this leaves it out */
async function applyPart(root, dir, r, name, signal) {
  if (signal?.aborted) {
    r.status = "stopped"
    return
  }
  try {
    await applyPatch(root, join(dir, `part-${name}.patch`), r.patch)
    r.status = "applied"
  } catch (error) {
    r.status = "conflict"
    r.output = `${r.output}\n${error.message}`.trim().slice(-OUTPUT_CHARS)
  }
}

/**
 * Runs the parts and applies the ready ones to `root`. `onPart(index, status)` hears each part start and end.
 * @param {{ root: string, parts: unknown, run?: typeof runChild, signal?: AbortSignal, home?: string, env?: NodeJS.ProcessEnv, onPart?: (index: number, status: string) => void }} input
 */
export async function runSwarm({ root, parts: input, run = runChild, signal, home = kriyaHome(), env = process.env, local = false, onPart = () => {} }) {
  // Swarm v2 (HX8): dependencies, one retry, untracked inputs; off, the v1 path below as before
  if (env.KRIYA_SWARM2 === "on") return runSwarm2({ root, parts: input, run, signal, home, env, local, onPart })
  const parts = validateParts(input, root)
  const { head, base, untracked } = await worktreeBase(root)
  const id = randomUUID().slice(0, 8)
  const dir = join(worktreeHome(home), "swarm", projectKey(root), id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  const trees = []
  const notes = new Set()
  try {
    // Worktrees one after another (git locks its worktree list), then the parts at once
    for (let i = 0; i < parts.length; i++) {
      const tree = join(dir, String(i + 1))
      await addWorktree(root, tree, base)
      trees.push(tree)
    }
    const results = await pool(parts, concurrency(env, local), async (part, i) => {
      if (signal?.aborted) return { part: i + 1, title: part.title, status: "stopped", changed: [], output: NOT_STARTED.output }
      onPart(i, "running")
      try {
        const tree = trees[i]
        const ready = await prepareWorktree(root, tree, base, { dir, home, env, signal })
        if (ready.note) notes.add(ready.note)
        const child = await run({ cwd: tree, prompt: `${partPrompt(part)}${ready.words}`, signal, env: ready.env })
        const { changed, outside, patch } = await worktreeDiff(tree, ready.base, part.paths)
        const status = partStatus(child, outside, changed, signal)
        onPart(i, status)
        return { part: i + 1, title: part.title, status, changed, ...(outside.length && { outside }), output: child.output, patch }
      } catch (error) {
        // One part that can't run fails alone: the others' work isn't thrown away with it
        const status = signal?.aborted ? "stopped" : "failed"
        onPart(i, status)
        return { part: i + 1, title: part.title, status, changed: [], output: String(error?.message ?? error) }
      }
    })
    // Apply in part order; one that no longer applies is left out, never forced
    for (const r of results) {
      if (r.status !== "ready") continue
      await applyPart(root, dir, r, r.part, signal)
      onPart(r.part - 1, r.status)
    }
    return {
      base: base === head ? "HEAD" : "your current tracked changes",
      ...(untracked.length && { untracked: untracked.length }),
      ...(notes.size && { note: [...notes].join(" ") }),
      parts: results.map(({ patch, ...r }) => r),
    }
  } finally {
    await removeWorktrees(root, trees, dir)
  }
}

// Swarm v2 (HX8, AGENTS §5): a part may name the parts it runs `after` (topological order, cycles
// refused), lists untracked `inputs` it needs (copied in, read-only: a change to one is out of
// scope), and a failed part gets one retry with its error. Parts run in waves: each wave starts
// from the project as the earlier waves left it, so a part sees what it depends on.
export const MAX_INPUTS = 20
export const INPUT_BYTES = 5 * 1024 * 1024

/** Whether one of two parts runs after the other, directly or through others: then they never run at once */
const inOrder = (parts, ids) => {
  const after = (i, j, seen = new Set()) => {
    if (seen.has(i)) return false
    seen.add(i)
    const needs = (Array.isArray(parts[i]?.after) ? parts[i].after : []).map((a) => ids.indexOf(String(a))).filter((k) => k >= 0)
    return needs.includes(j) || needs.some((k) => after(k, j, seen))
  }
  return (a, b) => after(a, b) || after(b, a)
}
const partId = (p, i) => (p?.id === undefined ? `p${i + 1}` : String(p.id).trim())

/** v2 parts: v1's checks (parts in order may share a path), plus ids, `after` and `inputs`; throws SwarmError on a cycle or an unknown id */
export function validateParts2(parts, root, untracked = []) {
  const clean = validateParts(parts, root, Array.isArray(parts) ? inOrder(parts, parts.map(partId)) : undefined)
  const ids = clean.map((_, i) => {
    const id = partId(parts[i], i)
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new SwarmError(`Part ${i + 1}'s id "${id}" isn't a short name.`)
    return id
  })
  if (new Set(ids).size !== ids.length) throw new SwarmError("Two parts have the same id.")
  const out = clean.map((p, i) => {
    const after = [...new Set((Array.isArray(parts[i]?.after) ? parts[i].after : []).map(String))]
    for (const a of after) if (!ids.includes(a) || a === ids[i]) throw new SwarmError(`Part ${ids[i]} runs after "${a}", which isn't another part.`)
    const inputs = (Array.isArray(parts[i]?.inputs) ? parts[i].inputs : []).map((x) => cleanPath(x, root))
    if (inputs.length > MAX_INPUTS) throw new SwarmError(`Part ${ids[i]} lists over ${MAX_INPUTS} inputs.`)
    for (const f of inputs) if (!untracked.includes(f)) throw new SwarmError(`Part ${ids[i]}'s input ${f} isn't an untracked file of the project (tracked files are in every part's copy already).`)
    return { ...p, id: ids[i], after, inputs }
  })
  return { parts: out, waves: waves(out) }
}

/** Parts grouped into waves by `after`; a cycle is refused */
export function waves(parts) {
  const done = new Set()
  const left = new Set(parts.map((p) => p.id))
  const result = []
  while (left.size) {
    const wave = parts.filter((p) => left.has(p.id) && p.after.every((a) => done.has(a)))
    if (!wave.length) throw new SwarmError(`Parts ${[...left].join(", ")} depend on each other in a circle; a swarm's parts can't.`)
    for (const p of wave) left.delete(p.id)
    for (const p of wave) done.add(p.id)
    result.push(wave.map((p) => p.id))
  }
  return result
}

// The parts of each session's latest swarm, for the Activity bar (plugins/activity-ui); in memory only
const boards = new Map()
/** Starts a session's board; returns the `onPart` that keeps it current */
export function trackSwarm(session, parts, now = Date.now) {
  const board = { at: now(), parts: parts.map((p, i) => ({ title: String(p?.title ?? "").trim() || `Part ${i + 1}`, status: "waiting", startedAt: null, endedAt: null })) }
  boards.delete(session)
  boards.set(session, board)
  if (boards.size > 100) boards.delete(boards.keys().next().value)
  return (index, status) => {
    const part = board.parts[index]
    if (!part) return
    part.status = status
    if (status === "running") part.startedAt = now()
    else if (status !== "retrying") part.endedAt = now()
  }
}
export const swarmBoard = (session) => boards.get(session)

/** The read cache folder a swarm's children share (src/read-cache.js), named in their environment */
export const readCacheDir = (dir) => join(dir, "read-cache")

const inPaths = (part, file) => part.paths.some((p) => within(file, p))

/** A part's folder: its id, or its number where the id can't be one ("A" and "a" are one folder on macOS and Windows) */
const folderName = (part, parts) => {
  const id = part.id.toLowerCase()
  const usable = !/^(read-cache|con|prn|aux|nul|com\d|lpt\d)$/.test(id) && parts.every((p) => p === part || p.id.toLowerCase() !== id)
  return usable ? part.id : `part.${parts.indexOf(part) + 1}` // an id has no dot
}

async function runSwarm2({ root, parts: input, run, signal, home, env, local, onPart }) {
  const first = await worktreeBase(root)
  const { parts, waves: order } = validateParts2(input, root, first.untracked)
  const id = randomUUID().slice(0, 8)
  const dir = join(worktreeHome(home), "swarm", projectKey(root), id)
  mkdirSync(readCacheDir(dir), { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  const partEnv = { ...env, KRIYA_READ_CACHE: readCacheDir(dir) }
  const byId = new Map()
  const trees = []
  const created = new Set() // Untracked files the applied parts left: a later part's copy needs them too
  // The project's git serves one part at a time: a base, a new worktree, an applied patch
  let turn = Promise.resolve()
  const alone = (work) => {
    const mine = turn.then(work)
    turn = mine.catch(() => undefined)
    return mine
  }
  const nameOf = (part) => folderName(part, parts)
  const notes = new Set()
  const attempt = async (part, prompt, from) => {
    const tree = join(dir, nameOf(part))
    // Not in turn: a slow setup of one part doesn't hold the others' git up
    const ready = await prepareWorktree(root, tree, from, { dir, home, env: partEnv, signal })
    if (ready.note) notes.add(ready.note)
    const { base } = ready
    const originals = new Map()
    for (const f of part.inputs) {
      const bytes = readFileSync(join(root, f))
      if (bytes.length > INPUT_BYTES) throw new SwarmError(`Input ${f} is over 5 MB.`)
      mkdirSync(join(tree, f, ".."), { recursive: true })
      writeFileSync(join(tree, f), bytes, { mode: 0o444 })
      originals.set(f, bytes)
    }
    const child = await run({ cwd: tree, prompt: `${prompt}${ready.words}`, signal, env: ready.env })
    // Inputs are read-only: an unchanged one leaves the copy before the diff; a changed one is out of scope
    const touched = []
    for (const [f, bytes] of originals) {
      const now = existsSync(join(tree, f)) ? readFileSync(join(tree, f)) : null
      // Writable again once compared: Windows' rmSync and the retry's `git clean -fdx` refuse a read-only file (EPERM)
      if (now) writable(join(tree, f))
      if (now && now.equals(bytes)) rmSync(join(tree, f), { force: true })
      else touched.push(f)
    }
    const diff = await worktreeDiff(tree, base, part.paths)
    const outside = [...new Set([...touched, ...diff.outside])]
    return { status: partStatus(child, outside, diff.changed, signal), changed: diff.changed, outside, output: child.output, patch: outside.length ? "" : diff.patch }
  }
  const build = async (part) => {
    const tree = join(dir, nameOf(part))
    const base = await alone(async () => {
      const now = await worktreeBase(root)
      // Untracked files it may change are in its copy too (an earlier swarm's result, say), or its patch could never
      // apply; its inputs are copied apart, and a file named like a secret never goes into git's objects
      const small = (stat) => Boolean(stat?.isFile()) && stat.size <= INPUT_BYTES
      const own = (f) => inPaths(part, f) && !SECRET.test(f) && small(lstatOrNull(join(root, f)))
      const files = now.untracked.filter((f) => !part.inputs.includes(f) && (created.has(f) || own(f)))
      const from = await baseWith(root, now.base, files, join(dir, `${nameOf(part)}.index`))
      await addWorktree(root, tree, from)
      trees.push(tree)
      return from
    })
    const prompt = partPrompt(part, part.after.map((a) => parts.find((p) => p.id === a).title))
    let r = await attempt(part, prompt, base)
    // One retry with its error, from a clean copy (a stop isn't retried: the person or the clock stopped it)
    if (r.status !== "failed") return r
    onPart(parts.indexOf(part), "retrying")
    await closeLease(tree)
    await git(tree, ["reset", "--hard", base]).catch(() => undefined)
    await git(tree, ["clean", "-fdx"]).catch(() => undefined)
    linkModules(root, tree)
    r = await attempt(part, `${prompt}\n\nYour first try failed. Its last output:\n${String(r.output ?? "").slice(-1200)}\nFix the cause this time.`, base)
    return { ...r, retried: true }
  }
  try {
    const slot = slots(concurrency(env, local))
    const settled = new Map()
    // In topological order, so each part's `after` already has its promise; a part starts as soon as those are applied
    for (const pid of order.flat()) {
      const part = parts.find((p) => p.id === pid)
      const at = parts.indexOf(part)
      const work = async () => {
        await Promise.all(part.after.map((a) => settled.get(a)))
        const blocked = part.after.find((a) => byId.get(a)?.status !== "applied")
        if (blocked) return { status: "skipped", changed: [], output: `Needs part ${blocked}, which wasn't applied.` }
        return slot(async () => {
          if (signal?.aborted) return { status: "stopped", changed: [], output: NOT_STARTED.output }
          onPart(at, "running")
          const r = await build(part)
          if (r.status !== "ready") return r
          await alone(() => applyPart(root, dir, r, nameOf(part), signal))
          if (r.status === "applied") for (const f of r.changed) created.add(f)
          return r
        })
      }
      settled.set(
        pid,
        work()
          // One part that can't run fails alone: the others' work isn't thrown away with it
          .catch((error) => ({ status: signal?.aborted ? "stopped" : "failed", changed: [], output: String(error?.message ?? error) }))
          .then(({ patch, outside, output, ...r }) => {
            byId.set(pid, { part: at + 1, id: pid, title: part.title, ...r, ...(outside?.length && { outside }), output: typeof output === "string" ? output.slice(-OUTPUT_CHARS) : output, ...(part.inputs.length && { inputs: part.inputs.length }) })
            onPart(at, r.status)
          }),
      )
    }
    await Promise.all(settled.values())
    const left = first.untracked.filter((f) => !parts.some((p) => inPaths(p, f))).length
    return {
      base: first.base === first.head ? "HEAD" : "your current tracked changes",
      ...(left && { untracked: left }),
      ...(notes.size && { note: [...notes].join(" ") }),
      v2: true,
      ...(order.length > 1 && { waves: order }),
      parts: parts.map((p) => byId.get(p.id)),
    }
  } finally {
    await removeWorktrees(root, trees, dir)
  }
}

/** The tool's report */
export function swarmReport(result) {
  const lines = result.parts.map((p) => {
    const head = `Part ${p.part} (${p.title}): ${p.status}${p.retried ? " after one retry" : ""}${p.changed.length ? `, ${p.changed.length} file${p.changed.length === 1 ? "" : "s"}` : ""}.`
    const why = p.outside ? ` Changed files outside its paths: ${p.outside.slice(0, 8).join(", ")}; not applied.` : ""
    const out = p.status === "applied" ? "" : p.output ? `\n  Last output: ${p.output.replace(/\s+/g, " ").slice(-400)}` : ""
    return `${head}${why}${out}`
  })
  const applied = result.parts.filter((p) => p.status === "applied").length
  return [
    `Swarm from ${result.base}: ${applied} of ${result.parts.length} parts applied.${result.untracked ? ` ${result.untracked} untracked file(s) weren't in the parts' copies.` : ""}${result.note ? `\n${result.note}` : ""}`,
    ...lines,
    applied ? "Now run kriya_verify on the whole project; parts that weren't applied need kriya_plan or another kriya_swarm." : "Nothing was applied; plan the parts again (smaller, or with kriya_plan).",
  ].join("\n")
}
