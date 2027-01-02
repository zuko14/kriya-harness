import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { kriyaHome, writeAtomic } from "./paths.js"

// Kriya presets (Harness 3.0 HX4, MODES §5; KRIYA_PRESETS=on, `--kriya-presets`). Two rows of the
// Web UI's profile, derived from the pinned DSH web bundle's own `standard` and `ptc` declarations so
// Kriya Standard's belt is DSH standard's plus Kriya's persona line (HXT-PRE-01), never a hand copy:
//   - kriya-standard: DSH `standard`, Kriya's persona, listed first; the registry default with the switch
//   - kriya-turbo: DSH `ptc` (many reads and searches in one program), for a qualified model only
// DSH's presets stay defined and visible after Kriya's (HXS-3: a stored session keeps its preset id, and
// recovery rejects a missing definition). A session made with any preset keeps it when the switch is off.

const require = createRequire(import.meta.url)
const WEB_APP = dirname(require.resolve("@deepseek-ai/dsh-web-app/package.json"))

export const PERSONA = "You are Kriya, a coding agent in Kriya Harness, working with the {{model}} model."
const DSH_PERSONA = "You are a coding agent powered by the {{model}} model."

export const KRIYA_PRESETS = Object.freeze({
  "kriya-standard": { from: "standard", order: -2, name: "Kriya Standard", description: "Start here: the standard tools, every call visible. Works with every model.", when: "process.env.KRIYA_PRESETS !== 'on' || ctx.get('profileContext')?.name !== 'kriya'" },
  // HXD-18: Standalone-only until the owner publishes which Kriya tiers passed; the launcher sets KRIYA_TURBO
  // only for a Standalone local model on the qualified list (turboFor)
  "kriya-turbo": { from: "ptc", order: -1, name: "Kriya Turbo", description: "For work that reads a lot, such as audits and large changes: many reads and searches in one program, so fewer model requests. Offered for a local model that passed kriya presets qualify.", when: "process.env.KRIYA_PRESETS !== 'on' || process.env.KRIYA_TURBO !== 'on' || ctx.get('profileContext')?.name !== 'kriya'" },
})

// A YAML single-quoted scalar
const quote = (text) => `'${text.replace(/'/g, "''")}'`

/** A DSH preset's patch file as shipped in the pinned dsh-web-app */
export const dshPresetText = (id) => readFileSync(join(WEB_APP, "presets", `${id}.patch.yml`), "utf8")

// H4-21: the rows the bundle tunes at its top level (the terminal). A preset brings its own copy of each, so it gets
// the same settings from the same text: the skill list, the pruner's cut, and compaction with each model's headroom
const TUNED = ["tool-skill", "tool-result-pruner", "compaction-basic"]
function tunedConfigs() {
  const text = readFileSync(BUNDLE, "utf8")
  return Object.fromEntries(
    TUNED.map((id) => {
      const config = new RegExp(`^- id: ${id}\\n(?:  (?!config:).*\\n)*  config:\\n((?:    .*\\n)+)`, "m").exec(text)?.[1]
      if (!config) throw new Error(`bundle/cordis.patch.yml has no config for ${id}: update src/presets.js`)
      return [id, config]
    })
  )
}
/** A preset's text with this row's config in place of DSH's own, or added where DSH gives none */
function withConfig(text, id, config, from) {
  const row = new RegExp(`^( *)- id: ${id}\\n\\1  name: .*\\n(?:\\1  config:\\n(?:\\1    .*\\n)+)?`, "m")
  if (!row.test(text)) throw new Error(`dsh-web-app presets/${from}.patch.yml changed shape: ${id} missing`)
  return text.replace(row, (said, indent) => `${said.split("\n").slice(0, 2).join("\n")}\n${indent}  config:\n${config.replace(/^(?=.)/gm, indent)}`)
}

/**
 * The bundle rows for Kriya's presets: each DSH declaration re-keyed, re-ordered, renamed, given Kriya's
 * persona and the terminal's lean settings, and disabled unless its switch. Text in, text out: the rest of the
 * plugin list stays DSH's byte for byte.
 */
export function presetRows({ configsOnly = false } = {}) {
  const rows = []
  const tuned = tunedConfigs()
  for (const [id, p] of Object.entries(KRIYA_PRESETS)) {
    const text = dshPresetText(p.from)
    const start = text.indexOf("    - id: preset-")
    if (start < 0 || !text.includes(DSH_PERSONA)) throw new Error(`dsh-web-app presets/${p.from}.patch.yml changed shape: update src/presets.js`)
    const body = text
      .slice(start)
      .replace(`    - id: preset-${p.from}\n`, `    - id: preset-${id}\n      disabled: !!js ${p.when}\n`)
      .replace(`        id: ${p.from}\n        order: `, `        id: ${id}\n        name: ${quote(p.name)}\n        description: ${quote(p.description)}\n        order: `)
      .replace(/(\n {8}order: )\d+\n/, `$1${p.order}\n`)
      .replace(DSH_PERSONA, PERSONA)
    const lean = Object.entries(tuned).reduce((said, [row, config]) => withConfig(said, row, config, p.from), body)
    if (configsOnly) {
      const config = lean.slice(lean.indexOf("      config:\n")).replace(/^    /gm, "")
      rows.push(`- id: preset-${id}\n${config.trimEnd()}\n`)
      continue
    }
    rows.push(`    # ${p.name}: DSH's \`${p.from}\` preset (dsh-web-app presets/${p.from}.patch.yml), generated by src/presets.js\n${lean.trimEnd()}`)
  }
  if (configsOnly) return rows.join("")
  // HXD-03 (owner, 2026-12-18): with the switch, new sessions default to Kriya Standard; a person's own
  // default (the registry's selectedDefault) still wins, and stored sessions keep their preset. Only in Kriya's
  // own profile, where preset-kriya-standard is enabled (Wave 5: a headless run defaulted to a disabled preset)
  const registry = `- id: agent-preset-registry\n  config:\n    default: !!js "process.env.KRIYA_PRESETS === 'on' && ctx.get('profileContext')?.name === 'kriya' ? 'kriya-standard' : 'standard'"`
  return `${BEGIN}\n- insert:\n${rows.join("\n")}\n${registry}\n${END}\n`
}

export const BEGIN = "# BEGIN kriya presets (generated: node src/presets.js --write)"
export const END = "# END kriya presets"
export const BUNDLE = join(dirname(fileURLToPath(import.meta.url)), "..", "bundle", "cordis.patch.yml")

// A CLI overlay replaces a whole config. Derive both preset configs from the same
// generator as the base bundle so the only difference is the model policy.
export const LARGE_WINDOW_PATCH = join(dirname(BUNDLE), "large-window.patch.yml")
export function largeWindowPatch() {
  const text = `- id: compaction-basic\n  config:\n${tunedConfigs()["compaction-basic"]}${presetRows({ configsOnly: true })}`
  const headroom = "headroomTokens: l.headroomTokens"
  if (text.split(headroom).length !== 4) throw new Error("Unexpected Kriya compaction layout")
  return "# Generated by node src/presets.js --write\n" + text.replaceAll(headroom, headroom +
    ", ...(process.env.KRIYA_CONTEXT_ENGINE === 'on' && /^own-/.test(model) && l.headroomTokens >= 131072 && !(process.env.KRIYA_COMPACT_CONTROLS === 'on' && (process.env.KRIYA_COMPACT_THRESHOLD || process.env.KRIYA_COMPACT_RETAIN)) ? { thresholdRatio: 60000 / l.headroomTokens, retainRatio: 16000 / l.headroomTokens, maxTokens: 16384 } : {})")
}

/** The generated block as it stands in the bundle, or undefined */
export function bundledPresetRows(file = BUNDLE) {
  const text = readFileSync(file, "utf8")
  const at = text.indexOf(BEGIN)
  return at < 0 ? undefined : text.slice(at, text.indexOf(END, at) + END.length + 1)
}

// The qualified list (MODES §5.1): ~/.kriya/presets.json, { "qualified": { "<model>": { at, ptc, standard } } }
export const presetsFile = (home = kriyaHome()) => join(home, "presets.json")

export function readQualified(home = kriyaHome()) {
  try {
    const data = JSON.parse(readFileSync(presetsFile(home), "utf8"))
    return data && typeof data.qualified === "object" && !Array.isArray(data.qualified) ? data.qualified : {}
  } catch {
    return {}
  }
}

export function writeQualified(model, result, home = kriyaHome()) {
  const qualified = readQualified(home)
  if (result.qualified) qualified[model] = { at: new Date().toISOString(), ptc: result.ptc, standard: result.standard }
  else delete qualified[model]
  mkdirSync(home, { recursive: true, mode: 0o700 })
  writeAtomic(presetsFile(home), `${JSON.stringify({ qualified }, null, 2)}\n`)
}

/** Whether Turbo is offered: Kriya presets on, Standalone, and this local model qualified (HXD-18) */
export const turboFor = (model, { env = process.env, home = kriyaHome() } = {}) =>
  env.KRIYA_PRESETS === "on" && env.KRIYA_STANDALONE === "on" && typeof model === "string" && Object.hasOwn(readQualified(home), model)

// The twelve qualification tasks (MODES §5.1): read-and-search, each judged by code from the files the
// answer names. A throwaway project holds them; nothing outside it is read.
export const QUALIFY_FILES = Object.freeze({
  "package.json": '{ "name": "qualify", "type": "module" }\n',
  "src/auth/session.js": "export function createSession(user) {\n  return { user, token: crypto.randomUUID() }\n}\n",
  "src/auth/password.js": "export const MIN_LENGTH = 12\nexport function strong(pw) {\n  return pw.length >= MIN_LENGTH\n}\n",
  "src/billing/invoice.js": "export function total(lines) {\n  return lines.reduce((n, l) => n + l.amount, 0)\n}\n",
  "src/billing/tax.js": "export const GST = 0.18\nexport const withTax = (n) => Math.round(n * (1 + GST))\n",
  "src/api/routes.js": "import { createSession } from '../auth/session.js'\nexport const routes = { '/login': createSession }\n",
  "src/api/rate-limit.js": "export const LIMIT_PER_MINUTE = 60\n",
  "src/ui/Button.jsx": "export const Button = ({ label }) => <button>{label}</button>\n",
  "src/ui/theme.css": ":root { --brand: #4f46e5; }\n",
  "src/jobs/cleanup.js": "// TODO: delete sessions older than 30 days\nexport async function cleanup() {}\n",
  "src/jobs/report.js": "// TODO: email the weekly report\nexport async function report() {}\n",
  "README.md": "# qualify\n\nA fixture for kriya presets qualify.\n",
})
export const QUALIFY_TASKS = Object.freeze([
  { ask: "Which file defines createSession?", want: ["src/auth/session.js"] },
  { ask: "Which files import from the auth folder?", want: ["src/api/routes.js"] },
  { ask: "Where is the minimum password length set?", want: ["src/auth/password.js"] },
  { ask: "Which files contain a TODO comment?", want: ["src/jobs/cleanup.js", "src/jobs/report.js"] },
  { ask: "Where is the GST rate defined?", want: ["src/billing/tax.js"] },
  { ask: "Which file sets the API rate limit?", want: ["src/api/rate-limit.js"] },
  { ask: "Which files are in the billing folder?", want: ["src/billing/invoice.js", "src/billing/tax.js"] },
  { ask: "Where is the brand colour set?", want: ["src/ui/theme.css"] },
  { ask: "Which file renders a button?", want: ["src/ui/Button.jsx"] },
  { ask: "Which file maps the /login route?", want: ["src/api/routes.js"] },
  { ask: "Which file sums invoice lines?", want: ["src/billing/invoice.js"] },
  { ask: "Which files under src/jobs export an async function?", want: ["src/jobs/cleanup.js", "src/jobs/report.js"] },
])

/** One task's answer, judged by code: every wanted path named, and no path that doesn't exist */
export function judgeAnswer(task, answer, files = QUALIFY_FILES) {
  const named = [...new Set(String(answer ?? "").match(/[\w./-]+\.(?:js|jsx|css|json|md)\b/g) ?? [])].map((p) => p.replace(/^\.\//, ""))
  return task.want.every((w) => named.includes(w)) && named.every((p) => Object.hasOwn(files, p) || task.want.some((w) => w.endsWith(p)))
}

/**
 * The verdict (MODES §5.1): PTC right on ≥ 11 of 12 and fewer model requests than standard tools.
 * @param {{ ptc: { right: number, requests: number, ran: boolean }, standard: { right: number, requests: number } }} runs
 */
export function verdict({ ptc, standard }, need = 11) {
  const reasons = []
  if (!ptc.ran) reasons.push("PTC never ran a program")
  if (ptc.right < need) reasons.push(`PTC right on ${ptc.right} (needs ${need})`)
  if (!(ptc.requests < standard.requests)) reasons.push(`PTC used ${ptc.requests} model requests, standard ${standard.requests} (needs fewer)`)
  return { qualified: reasons.length === 0, reasons, ptc, standard }
}

/** `kriya presets`: which preset new sessions start with, whether Turbo is offered and, if not, why */
export function presetsStatus({ env = process.env, home = kriyaHome() } = {}) {
  const models = Object.keys(readQualified(home))
  const on = env.KRIYA_PRESETS === "on"
  return [
    on ? "New sessions start with Kriya Standard, unless you picked another default in the preset picker." : "Kriya presets are off here, so new sessions start with DSH's standard preset. They are on in Standalone; signed in, add --kriya-presets.",
    "",
    ...Object.values(KRIYA_PRESETS).map((p) => `  ${p.name.padEnd(15)} ${p.description}`),
    `  ${"PTC mode".padEnd(15)} DSH's own version of Turbo, without the check that your model can use it. Pick Kriya Turbo instead when it is offered.`,
    "",
    models.length
      ? `Kriya Turbo is offered in Standalone for: ${models.join(", ")}.`
      : "Kriya Turbo isn't offered yet: no local model has passed. Test one, free on this computer: kriya presets qualify <model> --local-model",
    "A session keeps the preset it started with.",
  ].join("\n")
}

/** A qualification that never got an answer from the model: nothing was measured, so nothing is recorded */
export class QualifyError extends Error {}

/** Whether a model costs money to qualify: only a local model (Standalone, this computer) is free */
export const paidModel = (model, { local } = {}) => !(local && typeof model === "string")

/**
 * `kriya presets qualify <model>` (MODES §5.1): every task through standard tools and through PTC
 * (DSH_TOOLS_MODE=ptc, `run_code`), each answer judged by `judgeAnswer`, requests and `run_code` calls
 * counted on the wire through `countingProxy`. Read-only runs in a throwaway project.
 * @param {{ model: string, runTask: (arm: "standard" | "ptc", task: object, dir: string) => Promise<{ answer: string, requests: number, tools: string[], error?: string }>, tasks?: readonly object[], dir: string, say?: (line: string) => void }} options
 */
export async function qualify({ model, runTask, tasks = QUALIFY_TASKS, dir, say = () => {} }) {
  const arms = { standard: { right: 0, requests: 0, ran: false }, ptc: { right: 0, requests: 0, ran: false } }
  for (const [i, task] of tasks.entries())
    for (const arm of ["standard", "ptc"]) {
      const out = await runTask(arm, task, dir)
      if (out.error) throw new QualifyError(out.error)
      const right = judgeAnswer(task, out.answer)
      arms[arm].right += right ? 1 : 0
      arms[arm].requests += out.requests
      if (out.tools.includes("run_code")) arms[arm].ran = true
      say(`  ${String(i + 1).padStart(2)} ${arm.padEnd(8)} ${right ? "right" : "wrong"}  ${out.requests} requests`)
    }
  // The bar scales with the task count (11 of 12)
  const need = tasks.length - Math.floor(tasks.length / 12)
  const result = verdict({ ptc: arms.ptc, standard: arms.standard }, need)
  return { model, ...result }
}

/**
 * A counting pass-through in front of a local model server (127.0.0.1 only): every request is forwarded
 * unchanged; chat requests are counted and the tool calls already in their history are noted, so "a program
 * ran" (`run_code`) and "fewer requests" come from the wire, not from the model's own words.
 */
export async function countingProxy(target) {
  const { createServer } = await import("node:http")
  const stats = { requests: 0, answered: 0, problem: undefined, tools: new Set() }
  const base = new URL(target.endsWith("/") ? target : `${target}/`)
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const chat = req.method === "POST" && /\/chat\/completions$/.test(req.url ?? "")
    if (chat) {
      stats.requests++
      try {
        for (const m of JSON.parse(body.toString()).messages ?? []) for (const call of m.tool_calls ?? []) stats.tools.add(String(call.function?.name ?? ""))
      } catch {
        // Not JSON: forwarded as it is, counted, no tools noted
      }
    }
    try {
      const path = (req.url ?? "/").replace(/^\/v1\//, "").replace(/^\//, "")
      const upstream = await fetch(new URL(path, base), { method: req.method, headers: { "content-type": req.headers["content-type"] ?? "application/json" }, body: chunks.length ? body : undefined })
      if (chat && upstream.ok) stats.answered++
      else if (chat) stats.problem = `the model server answered ${upstream.status}`
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" })
      if (upstream.body) for await (const part of upstream.body) res.write(part)
      res.end()
    } catch (error) {
      if (chat) stats.problem = `the model server at ${base.origin} didn't answer`
      if (res.headersSent) return res.destroy()
      res.writeHead(502).end(String(error?.message ?? error))
    }
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, stats, close: () => new Promise((done) => server.close(done)) }
}

/** A throwaway project with the qualification files */
export function qualifyProject(dir) {
  for (const [rel, body] of Object.entries(QUALIFY_FILES)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes("--write")) {
  const text = readFileSync(BUNDLE, "utf8")
  const now = bundledPresetRows()
  const next = now ? text.replace(now, presetRows()) : `${text.trimEnd()}\n\n${presetRows()}`
  writeFileSync(BUNDLE, next)
  writeFileSync(LARGE_WINDOW_PATCH, largeWindowPatch())
  console.log(existsSync(BUNDLE) ? `presets: wrote ${BUNDLE}` : "presets: no bundle")
}
