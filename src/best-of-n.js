import { worktreeHome } from "./worktree-home.js"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"
import { projectRoot } from "./skill-switches.js"
import { addWorktree, applyPatch, claimRunDir, prepareWorktree, removeWorktrees, runChild, SwarmError, worktreeBase, worktreeDiff } from "./swarm.js"
import { MAX_ATTEMPTS } from "./verify.js"

// Best-of-N (Harness 3.0 HX8, HXD-08; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §4): for one plan step whose first attempts failed, N candidates built
// apart (each a `kriya run --work quick --auto-check` in its own worktree under
// ~/.kriya/bon/<session>/<step>-<run>/<k>, from the person's tracked state) and **chosen by code**.
// Candidates count inside MAX_ATTEMPTS = 4: Best-of-N never adds an attempt. Sequential by default,
// stopping at the first candidate that passes; parallel only when asked. The winner's patch is
// applied with `git apply --check` first; every worktree is removed in `finally`, crash or not.

export const MAX_CANDIDATES = 3
// The attempt that hands off: after two failed builders (the escalation alternative)
export const HAND_OFF_AT = 3

export class BestOfNError extends Error {}

/** How many candidates fit: never past MAX_ATTEMPTS counting the attempts already used */
export const candidateCount = (attempt, wanted = 2, max = MAX_ATTEMPTS) => Math.max(0, Math.min(MAX_CANDIDATES, wanted, max - attempt + 1))

/** Diversity by code: as is; then "a different approach"; then (3rd) on the head level */
export function candidatePrompt(prompt, k, failures = []) {
  if (k === 1) return prompt
  const tried = failures.map((f) => String(f).replace(/\s+/g, " ").slice(0, 160)).filter(Boolean).slice(-3).join("; ")
  return `${prompt}\n\nTake a different approach from the attempts that already failed${tried ? `: ${tried}` : ""}.`
}

const compareDeterministic = (a, b) =>
  Number(b.passed) - Number(a.passed) ||
  (b.gates ?? 0) - (a.gates ?? 0) ||
  (a.outside?.length ?? 0) - (b.outside?.length ?? 0) ||
  (a.lines ?? 0) - (b.lines ?? 0)

/** Counts unique passing gates from structured gate results written by verifyStep() (never model text) */
export function countPassedGates(gates) {
  if (!Array.isArray(gates)) return 0
  const passed = new Set()
  for (const g of gates) {
    if (g?.status === "pass" && typeof g.id === "string" && /^G-[A-Z0-9-]+$/.test(g.id)) passed.add(g.id)
  }
  return passed.size
}

/** Reads the candidate worktree's newest progress record and returns its last verify run's status and gate list */
export function latestVerify(tree, home = kriyaHome()) {
  try {
    const dir = join(home, "progress", keyOf(projectRoot(tree)))
    const files = readdirSync(dir)
      // milestones.json is the project's milestone ledger, not a session's progress record
      .filter((f) => f.endsWith(".json") && f !== "milestones.json")
      .map((f) => {
        const path = join(dir, f)
        return { path, mtime: statSync(path).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    if (!files.length) return null
    const progress = JSON.parse(readFileSync(files[0].path, "utf8"))
    const last = Array.isArray(progress?.runs) ? progress.runs.at(-1) : undefined
    if (!last || typeof last.status !== "string") return null
    return { status: last.status, gates: last.status === "pass" && Array.isArray(last.gates) ? last.gates : [] }
  } catch {
    return null
  }
}

/** Reads structured gate results written by verifyStep() in the candidate worktree's newest progress record */
export const latestGates = (tree, home = kriyaHome()) => latestVerify(tree, home)?.gates ?? []

/**
 * Orders candidates best first, by code: passed → more gates passed → fewer files outside the step's
 * declared files → smaller diff → (only on an exact tie) the critic's preference → lower k.
 */
export function rank(candidates, critic = null) {
  return [...candidates].sort((a, b) => compareDeterministic(a, b) || (critic ? critic(a, b) : 0) || a.k - b.k)
}

/**
 * Picks the winning candidate deterministically. Calls `critic` ONLY when two or more passing
 * candidates are exactly tied on (passed, gates, outside count, diff lines); if no critic is
 * configured or it errors/abstains, falls back safely to the lower candidate index with a skip reason.
 */
export async function pickWinner(candidates, critic = null) {
  const ordered = [...candidates].sort((a, b) => compareDeterministic(a, b) || a.k - b.k)
  const top = ordered[0]
  if (!top?.passed) return { best: top, criticUsed: false }
  const tied = ordered.filter((c) => compareDeterministic(c, top) === 0)
  if (tied.length <= 1) return { best: top, criticUsed: false }
  if (!critic) return { best: top, criticUsed: false, criticSkip: "no critic configured" }
  try {
    const choice = await critic(tied)
    const winnerK = typeof choice === "number" ? choice : choice?.winner
    const picked = tied.find((c) => c.k === winnerK)
    if (picked) return { best: picked, criticUsed: true }
    const reason = typeof choice?.reason === "string" && choice.reason.trim() ? choice.reason.trim() : "critic abstained"
    return { best: top, criticUsed: false, criticSkip: reason }
  } catch (error) {
    return { best: top, criticUsed: false, criticSkip: `critic failed: ${String(error?.message ?? error).slice(0, 120)}` }
  }
}

const changedLines = (patch) => String(patch).split("\n").filter((l) => (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---")).length
const keyOf = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 16)

/**
 * Builds up to `n` candidates for one step and applies the winner to `root`.
 * @param {{ root: string, session: string, step: number, prompt: string, n: number, declared?: string[], failures?: string[], run?: typeof runChild, requireVerify?: boolean, home?: string, env?: NodeJS.ProcessEnv, parallel?: boolean, signal?: AbortSignal, gatesOf?: ((output: string, child: any) => number) | null, critic?: ((tied: any[]) => Promise<number | { winner?: number, reason?: string } | null> | number | { winner?: number, reason?: string } | null) | null }} input
 * @returns {Promise<{ skipped?: string, stopped?: boolean, winner?: number, applied?: boolean, criticUsed?: boolean, criticSkip?: string, candidates: any[] }>}
 */
export async function runBestOfN({ root, session, step, prompt, n, declared = [], failures = [], run = runChild, requireVerify = run === runChild, home = kriyaHome(), env = process.env, parallel = false, signal, gatesOf = null, critic = null }) {
  if (n < 2) return { skipped: `only ${n} attempt left inside the limit of ${MAX_ATTEMPTS}`, candidates: [] }
  let base
  let untracked
  try {
    ;({ base, untracked } = await worktreeBase(root, "Best-of-N"))
  } catch (error) {
    return { skipped: error instanceof SwarmError ? error.message : String(error?.message ?? error), candidates: [] }
  }
  // Worktrees copy tracked files only (HXF-18): a step on untracked files stays with the normal builder
  const onUntracked = declared.filter((f) => untracked.includes(f))
  if (onUntracked.length) return { skipped: `the step touches untracked files (${onUntracked.slice(0, 3).join(", ")}), which candidates' copies wouldn't have`, candidates: [] }
  // A folder of its own per run: the progress records are kept by path, so in a reused one an earlier
  // run's pass would vouch for a candidate that never ran its check
  const dir = join(worktreeHome(home), "bon", keyOf(session), `${step}-${randomUUID().slice(0, 8)}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  const trees = []
  const candidates = []
  let note
  try {
    const tryBuild = async (k) => {
      const tree = join(dir, String(k))
      await addWorktree(root, tree, base)
      trees.push(tree)
      const ready = await prepareWorktree(root, tree, base, { dir, home, env, signal })
      note = ready.note
      const child = await run({ cwd: tree, prompt: `${candidatePrompt(prompt, k, failures)}${ready.words}`, signal, env: ready.env })
      const { changed, patch } = await worktreeDiff(tree, ready.base, () => true)
      const outside = declared.length ? changed.filter((f) => !declared.some((d) => f === d || f.startsWith(`${d.replace(/\/+$/, "")}/`))) : []
      // `--auto-check` enables check discovery; a recorded failing/blocked kriya_verify overrides exit 0.
      // Real child runs (`runChild`) must record a passing kriya_verify verdict — unverified edits cannot pass silently (HXR-57).
      const recorded = latestVerify(tree, home)
      const verifyFailed = recorded?.status === "fail" || recorded?.status === "blocked"
      const unverified = requireVerify && !verifyFailed && recorded?.status !== "pass"
      const passed = !child.stopped && child.code === 0 && changed.length > 0 && !verifyFailed && !unverified
      const gates = gatesOf ? gatesOf(String(child.output ?? ""), child) : Array.isArray(child.gates) ? countPassedGates(child.gates) : countPassedGates(recorded?.gates)
      const why = passed
        ? "passed the check"
        : child.stopped
          ? "stopped"
          : verifyFailed
            ? `check ${recorded.status}`
            : child.code !== 0
              ? `check failed (exit ${child.code})`
              : changed.length === 0
                ? "changed nothing"
                : recorded
                  ? `unverified (check ${recorded.status})`
                  : "unverified (kriya_verify did not run)"
      const c = { k, passed, gates, changed, outside, lines: changedLines(patch), patch, why, ...(unverified && changed.length > 0 && { unverified: true }), output: String(child.output ?? "").slice(-600) }
      candidates.push(c)
      return c
    }
    const strip = ({ error, ...c }) => ({ ...c, patch: undefined })
    // One that can't run loses alone: the others' work isn't thrown away with it
    const build = (k) =>
      tryBuild(k).catch((error) => {
        const c = { k, passed: false, gates: 0, changed: [], outside: [], lines: 0, patch: "", why: `couldn't run: ${String(error?.message ?? error).slice(0, 200)}`, error, output: "" }
        candidates.push(c)
        return c
      })
    if (parallel) await Promise.all(Array.from({ length: n }, (_, i) => build(i + 1)))
    else for (let k = 1; k <= n && !signal?.aborted; k++) if ((await build(k)).passed) break
    if (signal?.aborted) return { stopped: true, candidates: candidates.sort((a, b) => a.k - b.k).map(strip) }
    const crashed = candidates.filter((c) => c.error)
    if (crashed.length === candidates.length) return { skipped: `no candidate could run: ${crashed[0].why.replace("couldn't run: ", "")}`, candidates: [] }
    if (crashed.length && !candidates.some((c) => c.passed)) throw crashed[0].error
    const { best, criticUsed, criticSkip } = await pickWinner(candidates, critic)
    const meta = { ...(note && { note }), ...(criticUsed && { criticUsed: true }), ...(criticSkip && { criticSkip }) }
    // The critic takes a while: a stop during it counts too
    if (signal?.aborted) return { ...meta, stopped: true, candidates: candidates.sort((a, b) => a.k - b.k).map(strip) }
    if (!best?.passed) return { ...meta, candidates: candidates.sort((a, b) => a.k - b.k).map(strip) }
    try {
      await applyPatch(root, join(dir, `winner-${best.k}.patch`), best.patch)
      return { winner: best.k, applied: true, ...meta, candidates: candidates.sort((a, b) => a.k - b.k).map(strip) }
    } catch (error) {
      best.why = `passed, but no longer applies: ${String(error.message).slice(0, 200)}`
      return { winner: best.k, applied: false, ...meta, candidates: candidates.sort((a, b) => a.k - b.k).map(strip) }
    }
  } finally {
    await removeWorktrees(root, trees, dir)
  }
}

/** The ledger line for the step: what was kept and why the others lost (UX §5) */
export function bestOfNReport(result) {
  if (result.skipped) return `Best-of-N skipped: ${result.skipped}.`
  if (result.stopped) return "Best-of-N was stopped; nothing was changed."
  const lines = result.candidates.map((c) => `Candidate ${c.k}: ${c.why}; ${c.gates ? `${c.gates} gate(s) passed, ` : ""}${c.changed.length} file(s), ${c.lines} line(s)${c.outside.length ? `, ${c.outside.length} outside the step's files` : ""}.`)
  const tie = result.criticUsed ? "; critic broke an exact tie" : result.criticSkip ? `; tie broken by order (${result.criticSkip})` : ""
  const head = result.applied ? `Best-of-N kept candidate ${result.winner} (passed the check, ${result.candidates.find((c) => c.k === result.winner).lines} lines${tie}); the harness now checks it in the project.` : result.winner ? `Best-of-N: candidate ${result.winner} passed but didn't apply; nothing was changed.` : `Best-of-N: no candidate passed; nothing was changed.`
  return [head, ...lines, ...(result.note ? [result.note] : [])].join("\n")
}
