import { execFile, spawn as spawnProcess } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path"

import { kriyaHome, PACKAGE_ROOT } from "./paths.js"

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

export function validateParts(parts, root) {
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
      for (const x of clean[a].paths)
        for (const y of clean[b].paths)
          if (within(x, y) || within(y, x)) throw new SwarmError(`Parts ${a + 1} and ${b + 1} both may change ${x === y ? x : `${x} and ${y}`}: parts run at once, so their paths must not overlap.`)
  return clean
}

/** The prompt one part's child run gets */
export function partPrompt(part) {
  return `${part.task}

Done when: ${part.doneWhen}

Change only these paths: ${part.paths.join(", ")}. Other parts of this job run at the same time in other copies of the project and change other files, so change nothing else. Finish by running the project's check.`
}

export const git = (cwd, args, input) =>
  new Promise((done, fail) => {
    const child = execFile("git", args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (error, out, err) =>
      error ? fail(new SwarmError(`git ${args[0]}: ${String(err || error.message).trim().slice(0, 400)}`)) : done(String(out)),
    )
    if (input !== undefined) child.stdin.end(input)
  })

/** One child run: `kriya run --work quick --mode auto --auto-check` in the part's worktree; never throws */
/**
 * A builder's command line. Standalone stays standalone: the launcher never takes Standalone Mode
 * from the shell, so without the flag a signed-in person's parts would run on Kriya's models.
 */
export const childArgs = (prompt, env = process.env) => [join(PACKAGE_ROOT, "bin", "kriya.js"), "run", ...(env.KRIYA_STANDALONE === "on" ? ["--standalone"] : []), "--mode", "auto", "--work", "quick", "--auto-check", prompt]

/** A child run's governor route: the host's relay with the role path (`sub`), only with the governor on */
export const governorEnv = (env = process.env, role = "sub") => (env.KRIYA_GOVERNOR === "on" && /^http:\/\/127\.0\.0\.1:\d+$/.test(env.KRIYA_GOVERNOR_RELAY ?? "") ? { KRIYA_GOVERNOR_URL: `${env.KRIYA_GOVERNOR_RELAY}/p/${role}` } : {})

export function runChild({ cwd, prompt, signal, env = process.env, minutes = partMinutes(env) }) {
  return new Promise((done) => {
    let output = ""
    const child = spawnProcess(process.execPath, childArgs(prompt, env), {
      cwd,
      // One level deep: a part never starts its own swarm. With the governor (HX9), the host's relay paces it as a subagent
      env: { ...env, KRIYA_SWARM_CHILD: "1", KRIYA_WORK_MODES: "on", ...governorEnv(env) },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const keep = (chunk) => {
      output = (output + chunk).slice(-OUTPUT_CHARS * 4)
    }
    child.stdout.on("data", keep)
    child.stderr.on("data", keep)
    const stop = () => child.kill("SIGTERM")
    const timer = setTimeout(stop, minutes * 60_000)
    timer.unref?.()
    signal?.addEventListener("abort", stop, { once: true })
    child.on("error", (error) => {
      clearTimeout(timer)
      done({ code: 1, output: String(error.message) })
    })
    child.on("close", (code, killed) => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", stop)
      done({ code: code ?? 1, output: output.slice(-OUTPUT_CHARS), ...(killed && { stopped: true }) })
    })
  })
}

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

// The worktree helpers (exported for Best-of-N, worktree agents and Swarm v2; Swarm v1 uses them unchanged)

/** Whether `root` is in git with a commit; the base to start from (the person's tracked changes too) and the untracked files */
export async function worktreeBase(root, what = "Swarm") {
  if ((await git(root, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")).trim() !== "true") throw new SwarmError(`${what} needs a git repository: each part works in its own worktree.`)
  const head = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => "")).trim()
  if (!head) throw new SwarmError(`${what} needs at least one commit: worktrees start from it.`)
  // The person's tracked changes too, without touching their tree, index or stash
  const base = (await git(root, ["stash", "create"]).catch(() => "")).trim() || head
  const untracked = (await git(root, ["ls-files", "--others", "--exclude-standard"]).catch(() => "")).split("\n").filter(Boolean)
  return { head, base, untracked }
}

/** One detached worktree at `base`, with the project's node_modules linked (removed before the diff) */
export async function addWorktree(root, tree, base) {
  await git(root, ["worktree", "add", "--detach", tree, base])
  const modules = join(root, "node_modules")
  if (existsSync(modules)) symlinkSync(modules, join(tree, "node_modules"), "junction")
}

/** What a worktree changed against `base`, inside `paths` or not, and its patch when every change is inside */
export async function worktreeDiff(tree, base, paths) {
  // `paths`: prefixes (Swarm) or a predicate (an agent's globs)
  const inside = typeof paths === "function" ? paths : (f) => paths.some((p) => within(f, p))
  const link = join(tree, "node_modules")
  // Linux's rmSync refuses a link to a directory; a part that installed its own copy has it removed
  const kind = lstatOrNull(link)
  if (kind?.isSymbolicLink()) unlinkSync(link)
  else if (kind?.isDirectory()) rmSync(link, { recursive: true, force: true })
  await git(tree, ["add", "-A"])
  const changed = (await git(tree, ["diff", "--cached", "--name-only", base])).split("\n").filter(Boolean)
  const outside = changed.filter((f) => !inside(f))
  const patch = changed.length && !outside.length ? await git(tree, ["diff", "--cached", "--binary", base]) : ""
  return { changed, outside, patch }
}

/** Applies a patch to `root` after `git apply --check`; throws SwarmError when it no longer applies */
export async function applyPatch(root, file, patch) {
  writeFileSync(file, patch, { mode: 0o600 })
  await git(root, ["apply", "--check", "--binary", file])
  await git(root, ["apply", "--binary", file])
}

/** Marks a run folder (Swarm, Best-of-N) as this process's: the start-up sweep leaves it alone while this process lives */
export function claimRunDir(dir) {
  writeFileSync(join(dir, ".owner"), JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 })
}

const pidAlive = (pid) => {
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
 * `<home>/bon` whose owner process is gone: each worktree is unregistered from its repository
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
  for (const kind of ["swarm", "bon"])
    for (const group of subdirs(join(home, kind))) {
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
        if (live) {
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

/** Removes worktrees and their folder; never throws */
export async function removeWorktrees(root, trees, dir) {
  for (const tree of trees) await git(root, ["worktree", "remove", "--force", tree]).catch(() => undefined)
  await git(root, ["worktree", "prune"]).catch(() => undefined)
  try {
    if (dir) rmSync(dir, { recursive: true, force: true })
  } catch {} // sweepRunDirs removes it at a later start
}

/**
 * Runs the parts and applies the ready ones to `root`.
 * @param {{ root: string, parts: unknown, run?: typeof runChild, signal?: AbortSignal, home?: string, env?: NodeJS.ProcessEnv }} input
 */
export async function runSwarm({ root, parts: input, run = runChild, signal, home = kriyaHome(), env = process.env, local = false }) {
  // Swarm v2 (HX8): dependencies, one retry, untracked inputs; off, the v1 path below as before
  if (env.KRIYA_SWARM2 === "on") return runSwarm2({ root, parts: input, run, signal, home, env, local })
  const parts = validateParts(input, root)
  const { head, base, untracked } = await worktreeBase(root)
  const id = randomUUID().slice(0, 8)
  const dir = join(home, "swarm", createHash("sha256").update(root).digest("hex").slice(0, 16), id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  const trees = []
  try {
    // Worktrees one after another (git locks its worktree list), then the parts at once
    for (let i = 0; i < parts.length; i++) {
      const tree = join(dir, String(i + 1))
      await addWorktree(root, tree, base)
      trees.push(tree)
    }
    const results = await pool(parts, concurrency(env, local), async (part, i) => {
      const tree = trees[i]
      const child = await run({ cwd: tree, prompt: partPrompt(part), signal, env })
      const { changed, outside, patch } = await worktreeDiff(tree, base, part.paths)
      const status = child.stopped ? "stopped" : child.code !== 0 ? "failed" : outside.length ? "out of scope" : !changed.length ? "no change" : "ready"
      return { part: i + 1, title: part.title, status, changed, ...(outside.length && { outside }), output: child.output, patch }
    })
    // Apply in part order; one that no longer applies is left out, never forced
    for (const r of results) {
      if (r.status !== "ready") continue
      try {
        await applyPatch(root, join(dir, `part-${r.part}.patch`), r.patch)
        r.status = "applied"
      } catch (error) {
        r.status = "conflict"
        r.output = `${r.output}\n${error.message}`.trim().slice(-OUTPUT_CHARS)
      }
    }
    return {
      base: base === head ? "HEAD" : "your current tracked changes",
      ...(untracked.length && { untracked: untracked.length }),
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

/** v2 parts: v1's checks, plus ids, `after` and `inputs`; throws SwarmError on a cycle or an unknown id */
export function validateParts2(parts, root, untracked = []) {
  const clean = validateParts(parts, root)
  const ids = clean.map((_, i) => {
    const raw = parts[i]?.id
    const id = raw === undefined ? `p${i + 1}` : String(raw).trim()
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

/** The read cache folder a swarm's children share (src/read-cache.js), named in their environment */
export const readCacheDir = (dir) => join(dir, "read-cache")

async function runSwarm2({ root, parts: input, run, signal, home, env, local }) {
  const first = await worktreeBase(root)
  const { parts, waves: order } = validateParts2(input, root, first.untracked)
  const id = randomUUID().slice(0, 8)
  const dir = join(home, "swarm", createHash("sha256").update(root).digest("hex").slice(0, 16), id)
  mkdirSync(readCacheDir(dir), { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  const childEnv = { ...env, KRIYA_READ_CACHE: readCacheDir(dir) }
  const byId = new Map()
  const trees = []
  try {
    for (const wave of order) {
      const { base } = await worktreeBase(root)
      const members = wave.map((pid) => parts.find((p) => p.id === pid))
      const ready = []
      for (const part of members) {
        const blocked = part.after.find((a) => byId.get(a)?.status !== "applied")
        if (blocked) byId.set(part.id, { part: parts.indexOf(part) + 1, id: part.id, title: part.title, status: "skipped", changed: [], output: `Needs part ${blocked}, which wasn't applied.` })
        else ready.push(part)
      }
      for (const part of ready) {
        const tree = join(dir, part.id)
        await addWorktree(root, tree, base)
        trees.push(tree)
      }
      const attempt = async (part, prompt) => {
        const tree = join(dir, part.id)
        const originals = new Map()
        for (const f of part.inputs) {
          const bytes = readFileSync(join(root, f))
          if (bytes.length > INPUT_BYTES) throw new SwarmError(`Part ${part.id}'s input ${f} is over 5 MB.`)
          mkdirSync(join(tree, f, ".."), { recursive: true })
          writeFileSync(join(tree, f), bytes, { mode: 0o444 })
          originals.set(f, bytes)
        }
        const child = await run({ cwd: tree, prompt, signal, env: childEnv })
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
        const status = child.stopped ? "stopped" : child.code !== 0 ? "failed" : outside.length ? "out of scope" : !diff.changed.length ? "no change" : "ready"
        return { status, changed: diff.changed, outside, output: child.output, patch: outside.length ? "" : diff.patch }
      }
      const results = await pool(ready, concurrency(env, local), async (part) => {
        let r = await attempt(part, partPrompt(part))
        let retried = false
        // One retry with its error, from a clean copy (a stop isn't retried: the person or the clock stopped it)
        if (r.status === "failed") {
          retried = true
          const tree = join(dir, part.id)
          await git(tree, ["reset", "--hard", base]).catch(() => undefined)
          await git(tree, ["clean", "-fdx"]).catch(() => undefined)
          const modules = join(root, "node_modules")
          if (existsSync(modules) && !lstatOrNull(join(tree, "node_modules"))) symlinkSync(modules, join(tree, "node_modules"), "junction")
          r = await attempt(part, `${partPrompt(part)}\n\nYour first try failed. Its last output:\n${String(r.output ?? "").slice(-1200)}\nFix the cause this time.`)
        }
        return { part: parts.indexOf(part) + 1, id: part.id, title: part.title, ...r, ...(r.outside.length ? {} : { outside: undefined }), ...(retried && { retried: true }), ...(part.inputs.length && { inputs: part.inputs.length }) }
      })
      for (const r of results) {
        if (r.status === "ready")
          try {
            await applyPatch(root, join(dir, `part-${r.id}.patch`), r.patch)
            r.status = "applied"
          } catch (error) {
            r.status = "conflict"
            r.output = `${r.output}\n${error.message}`.trim().slice(-OUTPUT_CHARS)
          }
        if (!r.outside) delete r.outside
        byId.set(r.id, r)
      }
    }
    const all = parts.map((p) => byId.get(p.id))
    return {
      base: first.base === first.head ? "HEAD" : "your current tracked changes",
      ...(first.untracked.length && { untracked: first.untracked.length }),
      v2: true,
      ...(order.length > 1 && { waves: order }),
      parts: all.map(({ patch, ...r }) => ({ ...r, output: typeof r.output === "string" ? r.output.slice(-OUTPUT_CHARS) : r.output })),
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
    `Swarm from ${result.base}: ${applied} of ${result.parts.length} parts applied.${result.untracked ? ` ${result.untracked} untracked file(s) weren't in the parts' copies.` : ""}`,
    ...lines,
    applied ? "Now run kriya_verify on the whole project; parts that weren't applied need kriya_plan or another kriya_swarm." : "Nothing was applied; plan the parts again (smaller, or with kriya_plan).",
  ].join("\n")
}
