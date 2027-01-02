import { mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"
import { canonicalPath, projectRoot } from "./skill-switches.js"

// Auto-compact controls and focus compaction (Harness 3.1, switch compact-controls; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/REAUDIT.md HXR-67). The person's compaction settings live in
// ~/.kriya/compact.json (mode 0600): one personal block and per-project blocks keyed by the canonical
// project root. Pure: no DSH here. What applies where (HXR-67): DSH's compaction-basic reads auto,
// thresholdRatio and retainRatio once at load and, in the Web UI, only inside agent presets, so these
// three are saved in ~/.kriya/compact.json and applied at the next start when compact-controls is on
// (HXD-25, approved 2026-12-20): into Kriya's own presets (kriya-standard, kriya-turbo) and the top-level
// compaction-basic row for headless kriya run. DSH's standard/ptc presets keep DSH's defaults. The focus
// is live: it goes in as a verbatim note after DSH's checkpoint (Agent.inject), never inside DSH's summary.

// The model policy in all three bundle rows uses fractions of the window's quarter.
export const LARGE_WINDOW_NOTE = "With the context engine on, personal models with windows of at least 524,288 tokens default to compaction at about 240,000 tokens and retain about 64,000. Explicit threshold or retention settings override this policy."

export class CompactError extends Error {}

export const THRESHOLD = Object.freeze({ min: 0.4, max: 0.95 })
export const RETAIN = Object.freeze({ min: 0.05, max: 0.4 })
export const FOCUS_CHARS = 500
/** DSH's own defaults (dsh-compaction-basic README "Tuning when condensation starts") */
export const DSH_DEFAULTS = Object.freeze({ autoCompact: true, thresholdRatio: 0.8, retainRatio: 0.16 })
export const PRESETS = Object.freeze([0.5, 0.65, 0.75, 0.85, 0.9])
const KEYS = new Set(["autoCompact", "thresholdRatio", "retainRatio", "defaultFocus"])

export const compactFile = (home = kriyaHome()) => join(home, "compact.json")

const clamp = (n, { min, max }) => Math.min(max, Math.max(min, n))
const ratio = (value, range, name) => {
  const n = typeof value === "string" && value.trim() ? Number(value) : value
  if (typeof n !== "number" || !Number.isFinite(n)) throw new CompactError(`${name} is a number between ${range.min} and ${range.max}.`)
  // Two decimals: a slider's float noise never reaches the file
  return Math.round(clamp(n, range) * 100) / 100
}

/** The person's focus text: control characters out, spaces collapsed, at most 500 characters (longer is refused, never cut) */
export function sanitizeFocus(text) {
  if (text === undefined || text === null) return ""
  if (typeof text !== "string") throw new CompactError("The focus is text.")
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
  if (clean.length > FOCUS_CHARS) throw new CompactError(`The focus is at most ${FOCUS_CHARS} characters (this one has ${clean.length}).`)
  return clean
}

/**
 * One block of settings, checked whole: unknown keys refused, ratios clamped (0.40–0.95 and 0.05–0.40),
 * retain below half the threshold (DSH's default threshold when none is set). Unset keys stay unset.
 */
export function validateSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new CompactError("Settings are an object.")
  for (const key of Object.keys(input)) if (!KEYS.has(key)) throw new CompactError(`Unknown setting ${key}.`)
  const out = {}
  if (input.autoCompact !== undefined && input.autoCompact !== null) {
    if (typeof input.autoCompact !== "boolean") throw new CompactError("autoCompact is true or false.")
    out.autoCompact = input.autoCompact
  }
  if (input.thresholdRatio !== undefined && input.thresholdRatio !== null) out.thresholdRatio = ratio(input.thresholdRatio, THRESHOLD, "thresholdRatio")
  if (input.retainRatio !== undefined && input.retainRatio !== null) {
    out.retainRatio = ratio(input.retainRatio, RETAIN, "retainRatio")
    const threshold = out.thresholdRatio ?? DSH_DEFAULTS.thresholdRatio
    if (!(out.retainRatio < threshold / 2)) throw new CompactError(`retainRatio must be below half the threshold (${threshold}): at most ${Math.floor((threshold / 2) * 100 - 1) / 100}.`)
  }
  if (input.defaultFocus !== undefined && input.defaultFocus !== null) {
    const focus = sanitizeFocus(input.defaultFocus)
    if (focus) out.defaultFocus = focus
  }
  return out
}

/** The whole file; never throws: a missing or broken file is no settings, with the problem named */
export function readCompact(home = kriyaHome()) {
  let text
  try {
    text = readFileSync(compactFile(home), "utf8")
  } catch {
    return { personal: {}, projects: {} }
  }
  try {
    const value = JSON.parse(text)
    const refused = []
    const block = (b, where) => {
      try {
        return validateSettings(b ?? {})
      } catch (error) {
        refused.push(`${where}: ${error.message}`)
        return {}
      }
    }
    const projects = {}
    for (const [root, b] of Object.entries(value?.projects ?? {})) if (typeof root === "string" && root.length <= 4096) projects[root] = block(b, root)
    const personal = block(value?.personal, "personal")
    return { personal, projects, ...(refused.length && { problem: `${compactFile(home)} has settings Kriya refused (DSH defaults used for them): ${refused.join("; ").slice(0, 400)}` }) }
  } catch {
    return { personal: {}, projects: {}, problem: `${compactFile(home)} isn't valid JSON; Kriya uses DSH's defaults until it's fixed or reset.` }
  }
}

/** The key a project's block is kept under: its canonical root (8.3 short paths and symlinks resolved) */
export const projectKey = (cwd) => canonicalPath(projectRoot(cwd))

/** What applies to a folder: DSH's defaults, then the person's block, then the project's; each value says where it came from */
export function effectiveSettings(cwd, home = kriyaHome()) {
  const file = readCompact(home)
  const project = cwd ? (file.projects[projectKey(cwd)] ?? {}) : {}
  const out = { ...(file.problem && { problem: file.problem }) }
  for (const key of ["autoCompact", "thresholdRatio", "retainRatio", "defaultFocus"]) {
    const from = project[key] !== undefined ? "project" : file.personal[key] !== undefined ? "personal" : "default"
    out[key] = { value: from === "project" ? project[key] : from === "personal" ? file.personal[key] : (DSH_DEFAULTS[key] ?? ""), from }
  }
  return out
}

/** Saves one block (personal, or the folder's project), replacing it; mode 0600, written atomically */
export function saveCompact(settings, { scope = "personal", cwd, home = kriyaHome() } = {}) {
  const block = validateSettings(settings)
  if (scope !== "personal" && scope !== "project") throw new CompactError("Save for you or for this project?")
  if (scope === "project" && !cwd) throw new CompactError("Which project?")
  const file = readCompact(home)
  const next = { personal: file.personal, projects: { ...file.projects } }
  if (scope === "personal") next.personal = block
  else if (Object.keys(block).length) next.projects[projectKey(cwd)] = block
  else delete next.projects[projectKey(cwd)]
  const path = compactFile(home)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`)
  return next
}

/**
 * The overrides compaction-basic takes from validated settings (HXD-25): nothing for unset values, so an
 * empty block leaves DSH's config exactly as before.
 */
export function compactionOverrides(settings = {}) {
  return {
    ...(settings.autoCompact === false && { auto: false }),
    ...(settings.thresholdRatio !== undefined && { thresholdRatio: settings.thresholdRatio }),
    ...(settings.retainRatio !== undefined && { retainRatio: settings.retainRatio }),
  }
}

/**
 * Env variables for DSH's compaction-basic rows at startup (HXD-25): personal + project settings merged
 * for `cwd`, omitting unset/default values and dropping any retainRatio that conflicts with the merged
 * thresholdRatio (`!(retain < threshold / 2)`).
 */
export function compactionEnv(cwd, home = kriyaHome()) {
  const s = effectiveSettings(cwd, home)
  const o = compactionOverrides({
    ...(s.autoCompact.from !== "default" && { autoCompact: s.autoCompact.value }),
    ...(s.thresholdRatio.from !== "default" && { thresholdRatio: s.thresholdRatio.value }),
    ...(s.retainRatio.from !== "default" && { retainRatio: s.retainRatio.value }),
  })
  const threshold = o.thresholdRatio ?? DSH_DEFAULTS.thresholdRatio
  if (o.retainRatio !== undefined && !(o.retainRatio < threshold / 2)) delete o.retainRatio
  return {
    ...(o.auto === false && { KRIYA_COMPACT_AUTO: "false" }),
    ...(o.thresholdRatio !== undefined && { KRIYA_COMPACT_THRESHOLD: String(o.thresholdRatio) }),
    ...(o.retainRatio !== undefined && { KRIYA_COMPACT_RETAIN: String(o.retainRatio) }),
  }
}

/**
 * The guarded `!!js` expressions of bundle/cordis.patch.yml's compaction row, word for word (H4-21a holds the two
 * equal). src/presets.js copies that row into kriya-standard and kriya-turbo. With KRIYA_COMPACT_CONTROLS !== 'on' or any invalid/NaN/out-of-range
 * value, each evaluates identically to DSH's default ({ auto: true, thresholdRatio: 0.8, retainRatio: 0.16 }).
 */
export const COMPACTION_AUTO_JS = "\"process.env.KRIYA_COMPACT_CONTROLS === 'on' ? process.env.KRIYA_COMPACT_AUTO !== 'false' : true\""
export const COMPACTION_THRESHOLD_JS = `((v) => Number.isFinite(v) && v >= ${THRESHOLD.min} && v <= ${THRESHOLD.max} ? v : ${DSH_DEFAULTS.thresholdRatio})(process.env.KRIYA_COMPACT_CONTROLS === 'on' ? Number(process.env.KRIYA_COMPACT_THRESHOLD || ${DSH_DEFAULTS.thresholdRatio}) : ${DSH_DEFAULTS.thresholdRatio})`
export const COMPACTION_RETAIN_JS = `((r, t) => Number.isFinite(r) && r >= ${RETAIN.min} && r <= ${RETAIN.max} && r < t / 2 ? r : ${DSH_DEFAULTS.retainRatio})(process.env.KRIYA_COMPACT_CONTROLS === 'on' ? Number(process.env.KRIYA_COMPACT_RETAIN || ${DSH_DEFAULTS.retainRatio}) : ${DSH_DEFAULTS.retainRatio}, ((t) => Number.isFinite(t) && t >= ${THRESHOLD.min} && t <= ${THRESHOLD.max} ? t : ${DSH_DEFAULTS.thresholdRatio})(process.env.KRIYA_COMPACT_CONTROLS === 'on' ? Number(process.env.KRIYA_COMPACT_THRESHOLD || ${DSH_DEFAULTS.thresholdRatio}) : ${DSH_DEFAULTS.thresholdRatio}))`

/** The note the model reads after the checkpoint: the person's focus, framed as their instruction for what to keep in view */
export const focusNote = (focus) => `The person asked that this conversation's history be compacted with this focus. Keep it in view as you continue:\n${focus}`
