import { spawnSync } from "node:child_process"
import { accessSync, constants, mkdirSync } from "node:fs"

import { HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, SET_BY_PERSON, SWITCHES } from "./modes.js"
import { browserTarget } from "./browser.js"
import { kriyaHome } from "./paths.js"
import { runsDir } from "./runrecord.js"
import { offlineProblem } from "./shell-offline.js"

// The Harness 3.0 feature self-check (HX2; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/CHANGE_IMPACT_AND_SAFETY.md §5 "Silent-failure
// guards"): every 3.0 switch is on, off or unavailable, with the reason, so a
// feature that is on but can't work is visible (`kriya doctor --features`, and
// later the Kriya features page), never silently inert.

/** Each 3.0 switch's preconditions: a reason it can't work here, or undefined */
const CHECKS = {
  "run-record": ({ home }) => {
    const dir = runsDir(home)
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      accessSync(dir, constants.W_OK)
      return undefined
    } catch (error) {
      return `can't write run records in ${dir} (${error.code ?? error.message})`
    }
  },
  // The Kriya modes ride on the work modes and the loop (ARCHITECTURE §4 "Needs")
  modes3: ({ env }) => needs(env, ["KRIYA_WORK_MODES", "work-modes"], ["KRIYA_LOOP", "loop"]),
  "verify-at-end": ({ env }) => needs(env, ["KRIYA_WORK_MODES", "work-modes"], ["KRIYA_LOOP", "loop"]),
  // Presets are rows of the web profile: nothing else to need
  "kriya-presets": () => undefined,
  // Custom commands are registered by the work plugin, which loads with work modes and the loop (bundle row kriya-work)
  commands: ({ env }) => needs(env, ["KRIYA_WORK_MODES", "work-modes"], ["KRIYA_LOOP", "loop"]),
  // Wave C (HX6–HX9; ARCHITECTURE §4 "Needs")
  side: () => undefined,
  agents: () => undefined,
  "best-of-n": ({ env }) => needs(env, ["KRIYA_LOOP", "loop"]) ?? (hasGit() ? undefined : "needs git on this computer (candidates are worktrees)"),
  swarm2: ({ env }) => needs(env, ["KRIYA_WORK_MODES", "work-modes"], ["KRIYA_LOOP", "loop"]),
  governor: () => undefined,
  mission: ({ env }) => needs(env, ["KRIYA_GOVERNOR", "governor"]),
  // Wave D (HX11, HX12): the engines live in the loop plugin (and my-mcp for tool search)
  "context-engine": ({ env }) => needs(env, ["KRIYA_LOOP", "loop"]),
  "tool-search": ({ env }) => needs(env, ["KRIYA_MY_MCP", "my-mcp"]),
  "tool-repair": ({ env }) => needs(env, ["KRIYA_LOOP", "loop"]),
  "route-policy": ({ env }) => needs(env, ["KRIYA_LOOP", "loop"], ["KRIYA_ORCHESTRA", "orchestra"]),
  diagnostics: ({ env }) => needs(env, ["KRIYA_LOOP", "loop"]),
  // Wave E (HX10, HX13–HX15)
  automations: ({ env }) => (hasGit() ? (env.KRIYA_STANDALONE === "on" || String(env.KRIYA_V3_OFFER ?? "").split(",").includes("automations") ? undefined : "signed in, needs the owner's harness.v3Automations offer") : "needs git on this computer (each run is a worktree)"),
  "local-memory": ({ env }) => (env.KRIYA_STANDALONE === "on" ? undefined : "Standalone only: signed in, Kriya's memory is used"),
  recall: () => undefined,
  rules2: ({ env }) => needs(env, ["KRIYA_LOOP", "loop"]),
  hooks: () => undefined,
  "mcp-oauth": ({ env }) => needs(env, ["KRIYA_MY_MCP", "my-mcp"]),
  "review-loop": ({ env }) => needs(env, ["KRIYA_REPO_TOOLS", "repo-tools"]),
  // Wave F (HX16): web surfaces only; the Plan and Findings tabs fill in Kriya modes (modes3)
  steer: () => undefined,
  // Live step checklist and collapsible activity bar (web surface; works with or without loop)
  "activity-ui": () => undefined,
  // Harness 3.1 (REAUDIT HXR-67…HXR-71). Compaction settings apply at next start in Kriya's presets and headless kriya run (HXD-25)
  "compact-controls": () => undefined,
  "settings-panel": () => undefined,
  "hooks-v2": ({ env }) => needs(env, ["KRIYA_HOOKS", "hooks"]),
  "web-browse": () => (browserTarget() ? undefined : "needs Google Chrome or another Chromium browser on this computer"),
  "inline-ui": () => undefined,
  // HXR-80: a Web UI surface and a command, no other needs
  "sidebar-more": () => undefined,
  "clear-command": () => undefined,
  // Session 1A
  decisions: ({ env }) => needs(env, ["KRIYA_LOOP", "loop"], ["KRIYA_CONTEXT_ENGINE", "context-engine"]),
  "auto-safety": () => undefined,
  "blind-review": ({ env }) => needs(env, ["KRIYA_LOOP", "loop"]),
  "shell-offline": () => offlineProblem(),
  // Session 1B
  toolchain: () => undefined,
  "long-jobs": () => undefined,
  "github-write": ({ env }) => needs(env, ["KRIYA_REPO_TOOLS", "repo-tools"]) ?? (hasGh() ? undefined : "needs the GitHub CLI (gh) on this computer"),
}

const hasGh = () => spawnSync("gh", ["--version"], { stdio: "ignore", windowsHide: true }).status === 0

const hasGit = () => spawnSync("git", ["--version"], { stdio: "ignore", windowsHide: true }).status === 0

/** The first switch a feature needs that is off, as a reason; undefined when all are on */
const needs = (env, ...required) => {
  const off = required.filter(([variable]) => env[variable] !== "on").map(([, flag]) => `--${flag}`)
  return off.length ? `needs ${off.join(" and ")}` : undefined
}

/**
 * The matrix: one row per 3.0 switch, in SWITCHES order.
 * @returns {{ switch: string, variable: string, state: "on" | "off" | "unavailable", reason: string }[]}
 */
export function featureMatrix({ env = process.env, home = kriyaHome(), list = HARNESS3_SWITCHES } = {}) {
  return SWITCHES.filter(([flag]) => list.includes(flag)).map(([flag, variable]) => {
    const missing = CHECKS[flag] ? CHECKS[flag]({ env, home }) : "no self-check yet"
    const on = env[variable] === "on"
    if (on && missing) return { switch: flag, variable, state: "unavailable", reason: missing }
    if (on) return { switch: flag, variable, state: "on", reason: "self-check passed" }
    return { switch: flag, variable, state: "off", reason: missing ? `off; turn on with --${flag} (${missing})` : `off; turn on with --${flag} or ${variable}=on` }
  })
}

/**
 * `kriya doctor --features`: prints the matrix, for Standalone Mode as `kriya` starts it there. False when a switch
 * the person turned on is unavailable; one that Standalone turned on itself is only shown (R4-05).
 */
export function doctorFeatures({ say = (line) => process.stdout.write(`${line}\n`), ...options } = {}) {
  const env = options.env ?? process.env
  const alone = env.KRIYA_STANDALONE === "on"
  const person = env[SET_BY_PERSON]?.split(",")
  const rows = featureMatrix(options)
  if (alone) say("Signed out: Standalone Mode. This is how kriya starts each switch here; turn one off with --no-<name>.")
  say(`Kriya Harness 3.0 features${alone ? "" : " (all off by default)"}:`)
  for (const row of rows) say(`  ${row.state.padEnd(11)} ${row.switch.padEnd(14)} ${row.reason}`)
  const next = featureMatrix({ ...options, list: HARNESS31_SWITCHES })
  say(`Kriya Harness 3.1 features${alone ? "" : " (off in signed-in mode; on in Standalone)"}:`)
  for (const row of next) say(`  ${row.state.padEnd(11)} ${row.switch.padEnd(16)} ${row.reason}`)
  const last = featureMatrix({ ...options, list: [...HARNESS32_SWITCHES, ...HARNESS33_SWITCHES] })
  say(`Newer features${alone ? "" : " (off in signed-in mode; in Standalone all but auto-safety and shell-offline are on)"}:`)
  for (const row of last) say(`  ${row.state.padEnd(11)} ${row.switch.padEnd(16)} ${row.reason}`)
  return [...rows, ...next, ...last].every((row) => row.state !== "unavailable" || (person && !person.includes(row.switch)))
}
