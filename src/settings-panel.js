import { existsSync, readFileSync, rmSync } from "node:fs"
import { basename, join } from "node:path"

import { compactFile, effectiveSettings } from "./compact-controls.js"
import { diagnosticsState } from "./diagnostics.js"
import { featureMatrix } from "./features.js"
import { loadHooks } from "./hooks.js"
import { HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, SAVED_SWITCHES, SET_BY_PERSON, SWITCHES, saveSwitch, savedSwitches } from "./modes.js"
import { readServers } from "./my-mcp.js"
import { kriyaHome } from "./paths.js"
import { offFor, projectRoot, readSwitches } from "./skill-switches.js"
import { checksFile } from "./verify.js"

// The Settings page (Harness 3.1, switch settings-panel). Every switch, grouped, with its state and who set
// it; only SAVED_SWITCHES can be saved here (HXD-20: never hooks, hooks-v2, automations, route-policy,
// web-browse or github-write, and no switch joins that list without the owner's word). Per-project
// settings are read only: trusting hooks or MCP servers and choosing skills stay the person's own commands
// (`kriya hooks trust`, the MCP page, `kriya skills`), never a click here. Reset touches only
// ~/.kriya/switches.json and ~/.kriya/compact.json. Pure: no DSH.

export class SettingsError extends Error {}

/** Switches that run the person's commands, reach other sites or write to GitHub: a flag each start, never saved (HXD-20) */
export const SENSITIVE = Object.freeze(["hooks", "hooks-v2", "automations", "route-policy", "web-browse", "github-write"])
/** Approved UI-only switches joined SAVED_SWITCHES on 2026-12-20 (HXD-20); kept empty for clarity */
export const PROPOSED_SAVED = Object.freeze([])
export const RESET_WORD = "reset"

const WHY = Object.freeze({
  hooks: "runs your own commands at lifecycle events",
  "hooks-v2": "runs your own commands and prompt hooks (a model call) at more events",
  automations: "runs scheduled work without you watching",
  "route-policy": "changes which model tier a step uses",
  "web-browse": "lets the agent open other websites",
  "github-write": "lets the agent write to GitHub after your approval",
})

const era = (flag) => (HARNESS33_SWITCHES.includes(flag) ? "3.3" : HARNESS32_SWITCHES.includes(flag) ? "3.2" : HARNESS31_SWITCHES.includes(flag) ? "3.1" : HARNESS3_SWITCHES.includes(flag) ? "3.0" : "core")

/** Every switch's row: group, state, who set it, whether it needs a restart to match what's saved */
export function settingsRows({ env = process.env, home = kriyaHome() } = {}) {
  const person = new Set((env[SET_BY_PERSON] ?? "").split(",").filter(Boolean))
  const saved = savedSwitches(join(home, "switches.json"))
  const checks = new Map([...featureMatrix({ env, home }), ...featureMatrix({ env, home, list: [...HARNESS31_SWITCHES, ...HARNESS32_SWITCHES, ...HARNESS33_SWITCHES] })].map((r) => [r.switch, r]))
  return SWITCHES.map(([flag, variable, byDefault]) => {
    const on = env[variable] === "on"
    const check = checks.get(flag)
    const state = check?.state === "unavailable" ? "unavailable" : on ? "on" : "off"
    const group = SAVED_SWITCHES.includes(flag) ? "saveable" : SENSITIVE.includes(flag) ? "sensitive" : "flag"
    const savedValue = typeof saved[flag] === "boolean" ? saved[flag] : null
    return {
      switch: flag,
      variable,
      era: era(flag),
      group,
      state,
      byDefault,
      reason: check?.reason ?? (on ? "on" : `off; turn on with --${flag} or ${variable}=on`),
      setBy: savedValue !== null ? "you (saved here)" : person.has(flag) ? "you" : "default",
      saved: savedValue,
      needsRestart: savedValue !== null && savedValue !== on,
      command: on ? `kriya --no-${flag}` : `kriya --${flag}`,
      why: WHY[flag] ?? null,
    }
  })
}

/** Search (name, variable or reason, case ignored) and a state chip; both optional */
export function filterRows(rows, { q = "", state = "" } = {}) {
  const needle = String(q).trim().toLowerCase().slice(0, 80)
  const want = ["on", "off", "unavailable", "restart"].includes(state) ? state : ""
  return rows.filter((r) => (!needle || `${r.switch} ${r.variable} ${r.reason} ${r.why ?? ""}`.toLowerCase().includes(needle)) && (!want || (want === "restart" ? r.needsRestart : r.state === want)))
}

/** The page's groups, in order, each with its rows */
export const GROUPS = Object.freeze([
  ["saveable", "Saved on this computer", "Turn these on or off here; they apply the next time Kriya Harness starts."],
  ["sensitive", "Flag only: needs your explicit opt-in", "These run your commands, reach other sites or write to GitHub, so they are never saved: start Kriya with the flag each time."],
  ["flag", "Flag only", "A flag or variable when you start Kriya."],
])

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

/** Per-project settings, read only; each person-only action is named as the command or page that does it */
export function projectSettings(cwd, { env = process.env, home = kriyaHome() } = {}) {
  if (!cwd) return null
  const root = projectRoot(cwd)
  const check = readJson(checksFile())?.projects?.[root]
  // Each part is read on its own: one that fails is named in `problems`, never hidden, and the rest still show
  const problems = []
  const part = (label, read, fallback) => {
    try {
      return read()
    } catch (error) {
      problems.push(`${label}: ${String(error?.message ?? error).slice(0, 200)}`)
      return fallback
    }
  }
  const diagnostics = part("checkers", () => diagnosticsState(cwd, home), { detected: [], confirmed: [] })
  const hooks = part("hooks", () => loadHooks(root, home, { v2: env.KRIYA_HOOKS_V2 === "on" }).map((f) => ({ scope: f.scope, trusted: f.trusted, error: f.error ?? null, commands: f.parsed ? Object.values(f.parsed.hooks).reduce((n, groups) => n + groups.reduce((m, g) => m + g.hooks.length, 0), 0) : 0 })), [])
  const skillsOff = part("skills", () => offFor(cwd).size, 0)
  const servers = part("MCP servers", () => readServers(home), [])
  const compact = effectiveSettings(cwd, home)
  return {
    root,
    compaction: { auto: compact.autoCompact, threshold: compact.thresholdRatio, retain: compact.retainRatio, applied: env.KRIYA_COMPACT_CONTROLS === "on", ...(compact.problem && { problem: compact.problem }), on: env.KRIYA_COMPACT_CONTROLS === "on" },
    verify: check && typeof check.command === "string" ? { command: String(check.command).slice(0, 200), source: check.auto ? "picked by Kriya" : "confirmed by you" } : null,
    diagnostics: { detected: diagnostics.detected.length, confirmed: diagnostics.confirmed.length, action: "Context tab → Use these checkers, or kriya diagnostics use" },
    skills: { off: skillsOff, offEverywhere: readSwitches().everywhere.length, action: "kriya skills" },
    hooks: { files: hooks, action: "kriya hooks trust (or the Hooks page): you trust each file yourself" },
    mcp: { servers: servers.map((s) => ({ id: s.id, transport: s.transport, trust: s.trust ?? null })), action: "the MCP page or kriya mcp: you add and trust servers yourself" },
    problems,
  }
}

/** The person's switch choice, for the next start; only SAVED_SWITCHES (HXD-20) */
export function saveSetting(flag, on, home = kriyaHome()) {
  if (!SAVED_SWITCHES.includes(flag)) throw new SettingsError(SENSITIVE.includes(flag) ? `${flag} is never saved: start Kriya with --${flag} each time you want it.` : `${flag} isn't one you can save here: start Kriya with --${flag}.`)
  if (typeof on !== "boolean") throw new SettingsError("On or off?")
  return saveSwitch(flag, on, join(home, "switches.json"))
}

/** Reset to defaults: removes only ~/.kriya/switches.json and ~/.kriya/compact.json, after the person typed the word */
export function resetSettings(confirm, home = kriyaHome()) {
  if (confirm !== RESET_WORD) throw new SettingsError(`Type ${RESET_WORD} to confirm.`)
  const removed = []
  for (const file of [join(home, "switches.json"), compactFile(home)]) {
    if (!existsSync(file)) continue
    rmSync(file, { force: true })
    removed.push(basename(file))
  }
  return { removed, note: "Back to the defaults. Restart Kriya Harness for switches to follow." }
}
