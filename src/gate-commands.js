import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, win32 } from "node:path"

import { kriyaHome } from "./paths.js"
import { projectRoot } from "./skill-switches.js"

// Harness 2.0 W6: the commands the command-running gates use (Kriya-Tavi
// docs/kriya-harness/upgrade_2.0/GATES.md §3: G-DATA, G-EVAL, G-SAN, G-IAC,
// G-SIM, G-SIM-HEADLESS). A model never writes a gate's command (WD-04): the
// person confirms each one per project with `kriya gates use`, the same trust
// as `kriya verify use`. Kept in ~/.kriya/gates.json, outside the project; the
// G-EVAL baseline beside it, in ~/.kriya/evidence, so a builder can't move it.

export class GateCommandError extends Error {}

export const COMMAND_GATES = {
  data: { id: "G-DATA", what: "runs the data pipeline on its dirty fixture", options: ["output", "key", "required", "maxNull", "minRows", "noPii", "train", "test", "label"] },
  eval: { id: "G-EVAL", what: "runs the evaluation and writes a metrics JSON file", options: ["metrics", "metric", "direction", "margin", "repeat", "artifact", "max", "min"] },
  san: { id: "G-SAN", what: "builds and tests with warnings as errors and sanitizers on", options: [] },
  iac: { id: "G-IAC", what: "validates and policy-checks the infrastructure offline (no apply)", options: [] },
  sim: { id: "G-SIM", what: "builds and launches the app on a simulator or emulator", options: [] },
  "sim-headless": { id: "G-SIM-HEADLESS", what: "runs the game's seeded headless simulation and prints STATE-HASH:", options: ["frameBudgetMs", "frameP95Ms"] },
}
const LIMIT = 500
const MAX_MINUTES = 240
const flagOf = (name) => `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`
const NAMES = [...new Set(Object.values(COMMAND_GATES).flatMap((g) => g.options)), "timeoutMin"]
const SWITCH = new Set(["noPii", "repeat"])
const LIST = new Set(["max", "min"])

/** Splits `kriya gates use <gate> …`'s words into the command and this gate's options; after `--` everything is the command's. */
export function gateOptions(args) {
  const words = []
  const options = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") {
      words.push(...args.slice(i))
      break
    }
    const name = NAMES.find((n) => flagOf(n) === args[i])
    if (!name) words.push(args[i])
    else if (SWITCH.has(name)) options[name] = true
    else if (LIST.has(name)) options[name] = [...(options[name] ?? []), args[++i]]
    else options[name] = args[++i]
  }
  return { words, options }
}

// G-IAC only reads and validates. A script can still hide one of these; the command is the person's own
const CHANGES_INFRA =
  /\b(terraform|tofu|terragrunt)\b[^|;&]*\s(apply|destroy|import|taint)\b|\bkubectl\b(?![^|;&]*--dry-run=client)[^|;&]*\s(apply|create|delete|replace|patch|edit|scale|drain|cordon)\b|\bhelm\b(?![^|;&]*--dry-run)[^|;&]*\s(install|upgrade|uninstall|rollback)\b|\bpulumi\b[^|;&]*\s(up|destroy|refresh|import)\b|\bcdk\b[^|;&]*\s(deploy|destroy)\b|\bdocker\b[^|;&]*\spush\b|\b(aws|gcloud|az)\b[^|;&]*\s(create|delete|deploy|update|put|remove|rm)\b/
/** Whether an infrastructure command would change something real instead of checking files. */
export const changesInfra = (command) => CHANGES_INFRA.test(command)

export const gatesFile = () => join(kriyaHome(), "gates.json")

function read() {
  try {
    const v = JSON.parse(readFileSync(gatesFile(), "utf8"))
    return v && typeof v.projects === "object" ? v.projects : {}
  } catch {
    return {}
  }
}

function write(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

const relative = (value) => {
  const v = String(value ?? "").trim()
  // win32 knows both kinds of absolute path: /data and C:\data
  if (!v || win32.isAbsolute(v) || v.split(/[\\/]/).includes("..")) throw new GateCommandError("Paths are relative to the project and stay inside it.")
  return v
}

/** One gate's command and options as they would be saved, checked; nothing is saved */
export function checkGateCommand(gate, command, options = {}, now = () => new Date()) {
  const spec = COMMAND_GATES[gate]
  if (!spec) throw new GateCommandError(`The gates that run a command are: ${Object.keys(COMMAND_GATES).join(", ")}.`)
  const text = typeof command === "string" ? command.trim() : ""
  if (!text || text.length > LIMIT || /[\r\n]/.test(text)) throw new GateCommandError(`A gate command is one line of at most ${LIMIT} characters.`)
  const entry = { command: text, confirmedAt: now().toISOString() }
  for (const name of Object.keys(options)) {
    if (options[name] === undefined || name === "timeoutMin" || spec.options.includes(name)) continue
    const owner = Object.keys(COMMAND_GATES).find((g) => COMMAND_GATES[g].options.includes(name))
    throw new GateCommandError(owner ? `${flagOf(name)} is an option of the ${owner} gate.` : `Unknown option ${name}.`)
  }
  const number = (name, ok, what) => {
    if (options[name] === undefined) return
    const n = Number(options[name])
    if (!Number.isFinite(n) || !ok(n)) throw new GateCommandError(`${flagOf(name)} is ${what}.`)
    entry[name] = n
  }
  number("timeoutMin", (n) => Number.isInteger(n) && n >= 1 && n <= MAX_MINUTES, `a whole number of minutes, 1 to ${MAX_MINUTES}`)
  if (gate === "iac" && changesInfra(text)) throw new GateCommandError("That command changes real infrastructure. G-IAC only validates: use validate, plan, template, lint or --dry-run=client.")
  if (gate === "data") {
    if (!options.output) throw new GateCommandError("G-DATA needs --output <file or folder the pipeline writes>, to compare two runs.")
    entry.output = relative(options.output)
    for (const name of ["key", "required"]) if (options[name]) entry[name] = String(options[name]).split(",").map((c) => c.trim()).filter(Boolean).slice(0, 40)
    number("maxNull", (n) => n >= 0 && n <= 1, "a share between 0 and 1, e.g. 0.02")
    number("minRows", (n) => Number.isInteger(n) && n >= 1, "a whole number above 0")
    if (options.noPii) entry.noPii = true
    if (Boolean(options.train) !== Boolean(options.test)) throw new GateCommandError("Give --train and --test together, to look for rows in both.")
    if (options.train) Object.assign(entry, { train: relative(options.train), test: relative(options.test) })
    if (options.label) entry.label = String(options.label).slice(0, 80)
  }
  if (gate === "eval") {
    if (!options.metrics || !options.metric) throw new GateCommandError("G-EVAL needs --metrics <file.json> and --metric <name>, e.g. --metrics eval/metrics.json --metric f1.")
    entry.metrics = relative(options.metrics)
    entry.metric = String(options.metric).slice(0, 80)
    entry.direction = options.direction === "lower" ? "lower" : "higher"
    const margin = Number(options.margin ?? 0)
    if (!Number.isFinite(margin) || margin < 0) throw new GateCommandError("--margin is a number ≥ 0.")
    entry.margin = margin
    if (options.repeat) entry.repeat = true
    if (options.artifact) entry.artifact = relative(options.artifact)
    for (const name of ["max", "min"]) {
      if (!options[name]) continue
      entry[name] = Object.fromEntries(
        [options[name]].flat().map((pair) => {
          const [, metric, value] = /^([^=]{1,80})=(-?[\d.]+(?:e-?\d+)?)$/i.exec(String(pair)) ?? []
          if (!metric || !Number.isFinite(Number(value))) throw new GateCommandError(`--${name} takes name=number, e.g. --${name} latency_ms=200.`)
          return [metric, Number(value)]
        })
      )
    }
  }
  if (gate === "sim-headless" && options.frameBudgetMs !== undefined) {
    const ms = Number(options.frameBudgetMs)
    if (!Number.isFinite(ms) || ms <= 0) throw new GateCommandError("--frame-budget-ms is a number above 0.")
    entry.frameBudgetMs = ms
  }
  number("frameP95Ms", (n) => n > 0, "a number above 0")
  return entry
}

/** Confirms one gate's command (and its options) for this project. */
export function useGateCommand(cwd, gate, command, options = {}, now = () => new Date()) {
  const entry = checkGateCommand(gate, command, options, now)
  const root = projectRoot(cwd)
  const projects = read()
  projects[root] = { ...(projects[root] ?? {}), [gate]: entry }
  write(gatesFile(), { version: 1, projects })
  return { root, gate, ...entry }
}

export function forgetGateCommand(cwd, gate) {
  const root = projectRoot(cwd)
  const projects = read()
  const had = Boolean(projects[root]?.[gate])
  if (projects[root]) delete projects[root][gate]
  write(gatesFile(), { version: 1, projects })
  return had
}

/** This project's confirmed gate commands: { data?: {...}, eval?: {...}, … } */
export const gateCommands = (cwd) => read()[projectRoot(cwd)] ?? {}

const baselineFile = (root) => join(kriyaHome(), "evidence", createHash("sha256").update(root).digest("hex").slice(0, 16), "eval-baseline.json")
const candidateFile = (root) => baselineFile(root).replace(/baseline\.json$/, "candidate.json")

export function readBaseline(root) {
  try {
    return JSON.parse(readFileSync(baselineFile(root), "utf8"))
  } catch {
    return null
  }
}
export const writeCandidate = (root, value) => write(candidateFile(root), value)

/** `kriya eval baseline confirm`: the last recorded first run becomes the baseline; only the person does this. */
export function confirmBaseline(cwd) {
  const root = projectRoot(cwd)
  if (!existsSync(candidateFile(root))) throw new GateCommandError("There's no recorded run to confirm yet: run the work with --gates once, then confirm.")
  const candidate = JSON.parse(readFileSync(candidateFile(root), "utf8"))
  write(baselineFile(root), { ...candidate, confirmedAt: new Date().toISOString() })
  return candidate
}
