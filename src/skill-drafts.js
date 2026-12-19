import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { skillsDir } from "./local-skills.js"
import { kriyaHome } from "./paths.js"
import { redact } from "./runrecord.js"
import { verdict } from "./verify.js"

// Skill drafts (Harness 3.0 HX13; Kriya-Tavi docs/kriya-harness/upgrade_3.0/LEARNING_AND_MEMORY.md §4).
// A verified run whose plan had at least 3 steps can become a reusable skill: code assembles SKILL.md
// from the ledger (when to use it, the steps, the checks that passed) into
// ~/.kriya/skill-drafts/<name>/SKILL.md, which is no skills root, so a draft is never listed to the
// agent. Approving moves it to ~/.kriya/skills/<name>: the person's alone (track-A rule 11); no tool
// reaches this module. Code also notices ≥ 3 delivered runs with the same mode and overlapping changed
// paths and offers a draft once per pattern.

export const MIN_STEPS = 3
export const OFFER_AFTER = 3
export const NAME = /^[a-z][a-z0-9-]{0,39}$/
const MAX_RUNS = 200

export class DraftError extends Error {}

export const draftsDir = (home = kriyaHome()) => join(home, "skill-drafts")
const historyFile = (home) => join(draftsDir(home), ".history.json")

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

const oneLine = (text, n) => redact(String(text ?? "").replace(/\s+/g, " ").trim()).slice(0, n)

/** SKILL.md from a session's ledger; throws DraftError unless the run is verified with ≥ 3 plan steps */
export function draftFromProgress(progress, { name, mode = null } = {}) {
  if (!NAME.test(String(name ?? ""))) throw new DraftError("A skill name is lowercase letters, digits and dashes (at most 40), starting with a letter.")
  const steps = progress?.plan?.steps ?? []
  if (steps.length < MIN_STEPS) throw new DraftError(`Only a plan with at least ${MIN_STEPS} steps becomes a skill (this one had ${steps.length}).`)
  if (verdict(progress).status !== "verified") throw new DraftError("Only a verified run becomes a skill.")
  const checks = [...new Set((progress.runs ?? []).filter((r) => r.status === "pass" && r.command).map((r) => r.command))].slice(0, 8)
  const goal = oneLine(progress.plan.goal, 200)
  return [
    "---",
    `name: ${name}`,
    `description: ${JSON.stringify(`How this project did it before: ${goal}`.slice(0, 160))}`,
    "---",
    "",
    `# ${name}`,
    "",
    "## When to use it",
    "",
    `When the task is like: ${goal}${mode ? ` (it was done in ${mode} mode)` : ""}.`,
    "",
    "## Steps",
    "",
    ...steps.map((s, i) => `${i + 1}. ${oneLine(s.title, 160)}: done when ${oneLine(s.doneWhen, 200)}`),
    "",
    "## Checks that passed",
    "",
    ...(checks.length ? checks.map((c) => `- \`${oneLine(c, 200)}\``) : ["- (none recorded)"]),
    "",
    "_Drafted by Kriya from a verified run; review and edit before approving._",
    "",
  ].join("\n")
}

/** Writes a draft (never over an existing draft or skill) */
export function saveDraft(name, text, { home = kriyaHome(), skills = join(home, "skills") } = {}) {
  if (!NAME.test(String(name))) throw new DraftError("That isn't a skill name.")
  if (existsSync(join(skills, name))) throw new DraftError(`There's already a skill ${name}.`)
  const file = join(draftsDir(home), name, "SKILL.md")
  if (existsSync(file)) throw new DraftError(`There's already a draft ${name}.`)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, text, { mode: 0o600 })
  return file
}

export function listDrafts(home = kriyaHome()) {
  let names = []
  try {
    names = readdirSync(draftsDir(home)).filter((n) => NAME.test(n) && existsSync(join(draftsDir(home), n, "SKILL.md")))
  } catch {}
  return names.map((name) => ({ name, text: readFileSync(join(draftsDir(home), name, "SKILL.md"), "utf8") }))
}

/** The person approves a draft, optionally with their edited text: it becomes ~/.kriya/skills/<name> */
export function approveDraft(name, { home = kriyaHome(), skills = home === kriyaHome() ? skillsDir() : join(home, "skills"), text } = {}) {
  if (!NAME.test(String(name))) throw new DraftError("That isn't a skill name.")
  const from = join(draftsDir(home), name)
  if (!existsSync(join(from, "SKILL.md"))) throw new DraftError(`There's no draft ${name}.`)
  const to = join(skills, name)
  if (existsSync(to)) throw new DraftError(`There's already a skill ${name}.`)
  if (typeof text === "string" && text.trim()) writeFileSync(join(from, "SKILL.md"), text.slice(0, 20_000), { mode: 0o600 })
  mkdirSync(skills, { recursive: true })
  renameSync(from, to)
  return to
}

export function discardDraft(name, home = kriyaHome()) {
  if (!NAME.test(String(name))) throw new DraftError("That isn't a skill name.")
  rmSync(join(draftsDir(home), name), { recursive: true, force: true })
}

const areaOf = (path) => String(path).split("/").slice(0, 2).join("/")

/**
 * Notes one delivered run (mode and changed paths). When ≥ 3 delivered runs share the mode and an area
 * of changed paths, the pattern is offered once. @returns {{ pattern: string, mode: string, area: string } | null}
 */
export function noteDelivered({ mode, paths = [], session }, home = kriyaHome()) {
  if (!mode || !paths.length) return null
  const h = readJson(historyFile(home), { runs: [], offered: [] })
  if (h.runs.some((r) => r.session === session)) return null
  h.runs = [...h.runs, { mode, areas: [...new Set(paths.map(areaOf))].slice(0, 20), session, at: new Date().toISOString() }].slice(-MAX_RUNS)
  let offer = null
  for (const area of new Set(paths.map(areaOf))) {
    const pattern = `${mode}:${area}`
    if (h.offered.includes(pattern)) continue
    if (h.runs.filter((r) => r.mode === mode && r.areas.includes(area)).length >= OFFER_AFTER) {
      h.offered.push(pattern)
      offer = { pattern, mode, area }
      break
    }
  }
  writeJson(historyFile(home), h)
  return offer
}

/** Offers made and not yet drafted or dismissed */
export const pendingOffers = (home = kriyaHome()) => readJson(historyFile(home), { pending: [] }).pending ?? []
export function addOffer(offer, home = kriyaHome()) {
  const h = readJson(historyFile(home), { runs: [], offered: [] })
  h.pending = [...(h.pending ?? []).filter((o) => o.pattern !== offer.pattern), offer].slice(-20)
  writeJson(historyFile(home), h)
}
export function dropOffer(pattern, home = kriyaHome()) {
  const h = readJson(historyFile(home), { runs: [], offered: [] })
  h.pending = (h.pending ?? []).filter((o) => o.pattern !== pattern)
  writeJson(historyFile(home), h)
}
