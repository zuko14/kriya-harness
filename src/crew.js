import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join } from "node:path"

import { bundledCartridges, ROLES, selectCartridge } from "./cartridges.js"
import { kriyaHome } from "./paths.js"
import { chipOf } from "./runstrip.js"
import { MAX_ATTEMPTS, stepLabel } from "./verify.js"

// Crew (Kriya-Tavi docs/kriya-harness/crew/CREW.md): the role cartridges the
// loop already gives each step, shown as a team. Everything here is computed
// from the loop's ledger (~/.kriya/progress) and the live build record, never
// from model text (track-A rule 7). The one thing a person sets is a pin: the
// lead role of a project, which the loop prefers over guessing from a step's
// words. A pin adds no tool, approval or setting.

/** Each role's short name, two-letter mark, hue (for its badge only) and one line on what it does. */
export const ROSTER = Object.freeze({
  frontend: { label: "Frontend", mark: "FE", hue: 212, line: "Screens that load fast, work by keyboard and hold their layout." },
  designer: { label: "Design", mark: "DS", hue: 280, line: "Direction, tokens and taste before pixels." },
  backend: { label: "Backend", mark: "BE", hue: 152, line: "APIs with contracts, timeouts and honest errors." },
  fullstack: { label: "Full stack", mark: "FS", hue: 186, line: "One feature from the database to the screen." },
  mobile: { label: "Mobile", mark: "MB", hue: 330, line: "Apps that stay smooth on a slow phone." },
  game: { label: "Game", mark: "GM", hue: 18, line: "A steady frame loop and no allocation per tick." },
  devops: { label: "DevOps", mark: "OP", hue: 40, line: "Pinned builds, safe migrations, no secret in env files." },
  cloud: { label: "Cloud", mark: "CL", hue: 200, line: "Least-privilege infrastructure, nothing public by accident." },
  systems: { label: "Systems", mark: "SY", hue: 0, line: "Memory-safe, sanitizer-clean low-level code." },
  data: { label: "Data", mark: "DT", hue: 96, line: "Idempotent pipelines with checked schemas." },
  ml: { label: "ML & AI", mark: "ML", hue: 262, line: "Data, a baseline, leak-free splits, honest evaluation." },
  security: { label: "Security", mark: "SC", hue: 350, line: "Threat model first; no secret or injection gets through." },
  qa: { label: "QA", mark: "QA", hue: 120, line: "Tests that fail for the right reason and never flake." },
  sdet: { label: "Test automation", mark: "TA", hue: 168, line: "End-to-end suites with stable selectors." },
  database: { label: "Database", mark: "DB", hue: 230, line: "Row-level security, indexed keys, reversible migrations." },
  graphics: { label: "Graphics & 3D", mark: "GX", hue: 300, line: "Scenes with a direction, disposed resources, crisp pixels." },
})

/** What each gate proves, in words a person reads (the ids stay visible beside them). */
export const GATE_WORDS = Object.freeze({
  "G-CONTRACT": "matches its contracts",
  "G-DETECT": "no known bad pattern",
  "G-UI": "the page renders cleanly",
  "G-A11Y": "accessible",
  "G-STACK": "the stack's own checks",
  "G-API": "the API answers as specified",
  "G-TENANT": "one tenant can't read another",
  "G-SAST": "static security scan",
  "G-SECRETS": "no secret in the code",
  "G-FLAKE": "tests pass every time",
  "G-TRACE": "requests traced end to end",
  "G-DATA": "data checks pass",
  "G-EVAL": "beats the recorded baseline",
  "G-SAN": "sanitizers clean",
  "G-IAC": "infrastructure checks",
  "G-SIM": "runs on the simulator",
  "G-SIM-HEADLESS": "runs headless",
  "G-3D": "the scene renders",
})

export class CrewError extends Error {}

/** The roster as the Crew page draws it, from the shipped cartridges (the same the loop uses without Kriya). */
export function roster(cartridges = bundledCartridges()) {
  return ROLES.filter((role) => ROSTER[role]).map((role) => {
    const c = cartridges.find((x) => x.cartridge.role === role)
    return {
      role,
      ...ROSTER[role],
      title: c?.name ?? ROSTER[role].label,
      cartridge: c ? `${c.id}@${c.version}` : null,
      gates: (c?.cartridge.gates ?? []).map((id) => ({ id, words: GATE_WORDS[id] ?? id })),
      detectors: (c?.cartridge.detectors ?? []).length,
    }
  })
}

/* ─────────────────────────────── pins ─────────────────────────────── */

const pinsFile = (home = kriyaHome()) => join(home, "crew.json")

/** The person's pins: { "<project root>": "<role>" }; none when the file is missing or broken. */
export function readPins(home = kriyaHome()) {
  try {
    const pins = JSON.parse(readFileSync(pinsFile(home), "utf8"))?.pins ?? {}
    return Object.fromEntries(Object.entries(pins).filter(([root, role]) => isAbsolute(root) && ROLES.includes(role)))
  } catch {
    return {}
  }
}

/** Pins `role` as the project's lead, or unpins it with `role` null. Only a person's click calls this. */
export function setPin(root, role, home = kriyaHome()) {
  if (typeof root !== "string" || !isAbsolute(root) || root.length > 1024) throw new CrewError("Which project?")
  if (role !== null && !ROLES.includes(role)) throw new CrewError(`A lead role is one of: ${ROLES.join(", ")}.`)
  const pins = readPins(home)
  if (role === null) delete pins[root]
  else pins[root] = role
  const file = pinsFile(home)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.saving`
  writeFileSync(temp, `${JSON.stringify({ pins }, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
  return pins
}

/** The role pinned to the project holding `root`, or undefined (what the loop passes as `prefer`). */
export const pinFor = (root, home = kriyaHome()) => readPins(home)[root]

/* ─────────────────────────────── board ─────────────────────────────── */

const oneLine = (text, limit) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, limit)
const roleOfCartridge = (ref, cartridges) => {
  const id = String(ref ?? "").split("@")[0]
  return cartridges.find((c) => c.id === id)?.cartridge.role ?? (/^kriya-role-([a-z]+)$/.exec(id)?.[1] || undefined)
}

/**
 * One session's plan as the Crew page's lane: each step with its role (the
 * cartridge its builder got; else the plan's role; else what the loop would
 * pick, marked `predicted`), its state and its checks.
 * @param {{ progress: any, live?: { n: number, tier?: string, startedAt?: number } | null, pin?: string, cartridges?: any[] }} input
 */
export function lane({ progress, live = null, pin, cartridges = bundledCartridges() }) {
  const plan = progress?.plan
  if (!plan?.steps?.length) return null
  const steps = plan.steps.map((step, i) => {
    const label = stepLabel(plan, i + 1)
    const runs = (progress.runs ?? []).filter((r) => r.step === label)
    const builders = (progress.builders ?? []).filter((b) => b.step === label)
    const used = builders.findLast((b) => b.cartridge)?.cartridge
    let role = used ? roleOfCartridge(used, cartridges) : undefined
    let predicted = false
    if (!role && step.role && ROLES.includes(step.role)) role = step.role
    if (!role) {
      role = selectCartridge(step, cartridges, { prefer: pin })?.cartridge.role
      predicted = Boolean(role)
    }
    const last = runs.at(-1)
    const working = live?.n === i + 1
    const state = working ? "working" : !last ? "waiting" : last.status === "pass" ? "passed" : last.status === "blocked" ? "blocked" : "failed"
    return {
      n: i + 1,
      title: oneLine(step.title, 120),
      doneWhen: oneLine(step.doneWhen, 200),
      role: role ?? null,
      predicted,
      state,
      attempts: Math.min(runs.length + (working ? 1 : 0), MAX_ATTEMPTS),
      gates: (last?.gates ?? []).map((g) => chipOf(g, { pending: working })),
      // Under the hood: what the loop really did, for the person who looks
      detail: {
        cartridge: used ?? null,
        tier: (working ? live.tier : builders.at(-1)?.tier) ?? null,
        command: last?.command ? oneLine(last.command, 160) : null,
        files: (step.files ?? []).slice(0, 6),
        builders: builders.length,
      },
    }
  })
  return {
    goal: oneLine(plan.goal, 200),
    at: plan.at ?? null,
    running: Boolean(live),
    done: steps.filter((s) => s.state === "passed").length,
    of: steps.length,
    steps,
  }
}

// Parsed records by path, reused while the file is unchanged: the page polls every few seconds
const parsed = new Map()
function readRecord(path) {
  const { mtimeMs, size } = statSync(path)
  const hit = parsed.get(path)
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit
  const entry = { mtimeMs, size, progress: JSON.parse(readFileSync(path, "utf8")) }
  parsed.set(path, entry)
  if (parsed.size > 500) parsed.delete(parsed.keys().next().value)
  return entry
}

/** The progress records on this computer, grouped by project root, newest first (at most `limit` projects). */
export function progressByProject(home = kriyaHome(), limit = 24) {
  const dir = join(home, "progress")
  const projects = new Map()
  let keys = []
  try {
    keys = readdirSync(dir)
  } catch {
    return []
  }
  for (const key of keys) {
    let files = []
    try {
      files = readdirSync(join(dir, key)).filter((f) => f.endsWith(".json") && f !== "milestones.json")
    } catch {
      continue
    }
    for (const f of files) {
      const path = join(dir, key, f)
      let progress
      let mtime
      try {
        ;({ progress, mtimeMs: mtime } = readRecord(path))
      } catch {
        parsed.delete(path)
        continue
      }
      if (typeof progress?.root !== "string" || !progress.root || typeof progress.sessionId !== "string") continue
      const entry = projects.get(progress.root) ?? { root: progress.root, sessions: [], mtime: 0 }
      entry.sessions.push({ progress, mtime })
      entry.mtime = Math.max(entry.mtime, mtime)
      projects.set(progress.root, entry)
    }
  }
  return [...projects.values()].sort((a, b) => b.mtime - a.mtime).slice(0, limit)
}

/**
 * Everything the Crew page shows: the roster with who is working now, and one
 * card per project with its lead (pinned or not) and its latest plan as a lane.
 * @param {{ home?: string, live?: Map<string, any>, cartridges?: any[] }} [input] live: session id → its live build record
 */
export function crewBoard({ home = kriyaHome(), live = new Map(), cartridges = bundledCartridges() } = {}) {
  const pins = readPins(home)
  const team = roster(cartridges).map((r) => ({ ...r, working: 0, passed: 0, projects: 0 }))
  const byRole = new Map(team.map((r) => [r.role, r]))
  const projects = progressByProject(home).map(({ root, sessions }) => {
    const pin = pins[root]
    // The lane: a running session's plan first, else the newest plan
    const withPlan = sessions.filter((s) => s.progress.plan?.steps?.length)
    const chosen = withPlan.find((s) => live.has(s.progress.sessionId)) ?? withPlan.sort((a, b) => String(b.progress.plan.at ?? "").localeCompare(String(a.progress.plan.at ?? "")) || b.mtime - a.mtime)[0]
    const shown = chosen ? lane({ progress: chosen.progress, live: live.get(chosen.progress.sessionId) ?? null, pin, cartridges }) : null
    const seen = new Set()
    for (const s of shown?.steps ?? []) {
      const r = s.role && byRole.get(s.role)
      if (!r) continue
      if (s.state === "working") r.working += 1
      if (s.state === "passed" && !s.predicted) r.passed += 1
      if (!seen.has(s.role)) {
        seen.add(s.role)
        r.projects += 1
      }
    }
    return { root, project: basename(root) || root, exists: existsSync(root), pin: pin ?? null, sessions: sessions.length, lane: shown }
  })
  return { roles: team, projects, pinnable: ROLES.filter((role) => ROSTER[role]) }
}
