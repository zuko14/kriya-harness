import { execFile, spawn as spawnProcess } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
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

const git = (cwd, args, input) =>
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

export function runChild({ cwd, prompt, signal, env = process.env, minutes = partMinutes(env) }) {
  return new Promise((done) => {
    let output = ""
    const child = spawnProcess(process.execPath, childArgs(prompt, env), {
      cwd,
      // One level deep: a part never starts its own swarm
      env: { ...env, KRIYA_SWARM_CHILD: "1", KRIYA_WORK_MODES: "on" },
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

/**
 * Runs the parts and applies the ready ones to `root`.
 * @param {{ root: string, parts: unknown, run?: typeof runChild, signal?: AbortSignal, home?: string, env?: NodeJS.ProcessEnv }} input
 */
export async function runSwarm({ root, parts: input, run = runChild, signal, home = kriyaHome(), env = process.env, local = false }) {
  const parts = validateParts(input, root)
  if ((await git(root, ["rev-parse", "--is-inside-work-tree"]).catch(() => "")).trim() !== "true") throw new SwarmError("Swarm needs a git repository: each part works in its own worktree.")
  const head = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => "")).trim()
  if (!head) throw new SwarmError("Swarm needs at least one commit: worktrees start from it.")
  // The person's tracked changes too, without touching their tree, index or stash
  const base = (await git(root, ["stash", "create"]).catch(() => "")).trim() || head
  const untracked = (await git(root, ["ls-files", "--others", "--exclude-standard"]).catch(() => "")).split("\n").filter(Boolean)
  const id = randomUUID().slice(0, 8)
  const dir = join(home, "swarm", createHash("sha256").update(root).digest("hex").slice(0, 16), id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const trees = []
  try {
    // Worktrees one after another (git locks its worktree list), then the parts at once
    const modules = join(root, "node_modules")
    for (let i = 0; i < parts.length; i++) {
      const tree = join(dir, String(i + 1))
      await git(root, ["worktree", "add", "--detach", tree, base])
      trees.push(tree)
      // Dependencies: the project's own node_modules, linked (removed before the diff)
      if (existsSync(modules)) symlinkSync(modules, join(tree, "node_modules"), "junction")
    }
    const results = await pool(parts, concurrency(env, local), async (part, i) => {
      const tree = trees[i]
      const link = join(tree, "node_modules")
      const child = await run({ cwd: tree, prompt: partPrompt(part), signal, env })
      // Linux's rmSync refuses a link to a directory; a part that installed its own copy has it removed
      const kind = lstatOrNull(link)
      if (kind?.isSymbolicLink()) unlinkSync(link)
      else if (kind?.isDirectory()) rmSync(link, { recursive: true, force: true })
      await git(tree, ["add", "-A"])
      const changed = (await git(tree, ["diff", "--cached", "--name-only", base])).split("\n").filter(Boolean)
      const outside = changed.filter((f) => !part.paths.some((p) => within(f, p)))
      const patch = changed.length && !outside.length ? await git(tree, ["diff", "--cached", "--binary", base]) : ""
      const status = child.stopped ? "stopped" : child.code !== 0 ? "failed" : outside.length ? "out of scope" : !changed.length ? "no change" : "ready"
      return { part: i + 1, title: part.title, status, changed, ...(outside.length && { outside }), output: child.output, patch }
    })
    // Apply in part order; one that no longer applies is left out, never forced
    for (const r of results) {
      if (r.status !== "ready") continue
      const file = join(dir, `part-${r.part}.patch`)
      writeFileSync(file, r.patch, { mode: 0o600 })
      try {
        await git(root, ["apply", "--check", "--binary", file])
        await git(root, ["apply", "--binary", file])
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
    for (const tree of trees) await git(root, ["worktree", "remove", "--force", tree]).catch(() => undefined)
    await git(root, ["worktree", "prune"]).catch(() => undefined)
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The tool's report */
export function swarmReport(result) {
  const lines = result.parts.map((p) => {
    const head = `Part ${p.part} (${p.title}): ${p.status}${p.changed.length ? `, ${p.changed.length} file${p.changed.length === 1 ? "" : "s"}` : ""}.`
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
