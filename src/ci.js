import { globSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join, posix, sep } from "node:path"

import { runtimeCurrent } from "./check-runtime.js"
import { confirmedCheck } from "./verify.js"
import { snapshot, trackedRoot } from "./checkpoints.js"
import { SECRET_RULES } from "./gates/detectors.js"
import { sendsOut } from "./outward.js"
import { personsOnly } from "./release.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { probe as probeTools } from "./toolchain.js"
import { parseYaml } from "./yaml.js"
import { projectKey } from "./runrecord.js"

// Harness 4.0 H4-10, "Same as CI" (switch repo-tools; `kriya ci` needs none): before a push, the project's GitHub
// workflow files against this computer and against what really ran here. Everything is read: no workflow is edited or
// started. What Kriya can't work out is listed as "not compared", never guessed. Of variables only names are kept, and
// of a command only the workflow's own words.
// shortcut: GitHub Actions only; a GitLab, CircleCI or Buildkite file isn't looked at. Add one when a person uses it.

const SYSTEM = { darwin: "macOS", linux: "Linux", win32: "Windows" }
const RUNTIME = { node: "Node", python3: "Python", go: "Go", java: "Java", pnpm: "pnpm", bun: "Bun" }
// The actions that install a runtime: which tool, its version's input, and the file it may be read from
const SETUP = {
  "actions/setup-node": ["node", "node-version"],
  "actions/setup-python": ["python3", "python-version"],
  "actions/setup-go": ["go", "go-version"],
  "actions/setup-java": ["java", "java-version"],
  "pnpm/action-setup": ["pnpm", "version"],
  "oven-sh/setup-bun": ["bun", "bun-version"],
}
const PLUMBING = /^actions\/(?:checkout|cache|upload-artifact|download-artifact|upload-pages-artifact|configure-pages)$/
const INSTALL = /^(?:sudo\s|(?:npm|pnpm|bun)\s+(?:ci|i|install)\b|yarn(?:\s+install\b.*)?$|corepack\b|(?:python3?\s+-m\s+)?pip3?\s+install\b|uv\s+(?:sync|pip|venv)\b|(?:poetry|pipenv|bundle|composer)\s+install\b|go\s+mod\s+download\b|cargo\s+fetch\b|rustup\b|apt(?:-get)?\s|brew\s|choco\s|npx\s+(?:--yes\s+)?playwright\s+install\b)/
const LEAVES = /\b(?:publish|login)\b|\b(?:docker|podman|helm)\s+(?:image\s+)?push\b|\b(?:twine|gsutil|rsync|scp|ssh|curl|wget|aws|gcloud|az|kubectl|vercel|netlify|wrangler|flyctl?|firebase|heroku|supabase|terraform|tofu|pulumi)\b/
const CONTROL = /^\s*(?:for|while|until|if|case|select|function)\b|^\s*[\w-]+\s*\(\)|<<|^\s*[({]/m
const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const read = (path) => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}
const unsecret = (text) => SECRET_RULES.reduce((t, [, re]) => t.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`), "[hidden]"), text)

/* ───────────────────────────── the workflow files ───────────────────────────── */

/** Every combination a job's matrix makes, as GitHub does for lists, include and exclude. Undefined: only GitHub knows it */
function combinations(matrix) {
  if (matrix === undefined || matrix === null) return [{}]
  if (!isMap(matrix)) return undefined
  const { include, exclude, ...axes } = matrix
  if (Object.values(axes).some((v) => !Array.isArray(v)) || [include, exclude].some((v) => v !== undefined && !(Array.isArray(v) && v.every(isMap)))) return undefined
  let all = Object.keys(axes).length ? [{}] : []
  for (const [key, values] of Object.entries(axes)) all = all.flatMap((c) => values.map((v) => ({ ...c, [key]: v }))).slice(0, 256)
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  all = all.filter((c) => !list(exclude).some((x) => Object.entries(x).every(([k, v]) => same(c[k], v))))
  for (const extra of list(include)) {
    const fits = all.filter((c) => Object.entries(extra).every(([k, v]) => !(k in axes) || same(c[k], v)))
    if (fits.length && Object.keys(extra).some((k) => k in axes)) fits.forEach((c) => Object.assign(c, extra))
    else if (fits.length && !Object.keys(extra).some((k) => k in axes)) all.forEach((c) => Object.assign(c, extra))
    else all.push({ ...extra })
  }
  return all.length ? all : [{}]
}

const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g
/** The text with the values of the matrix and of literal inputs in it. @param {{ matrix?: object, inputs?: object }} scope */
const filled = (text, scope) =>
  String(text ?? "").replace(EXPRESSION, (whole, inner) => {
    const path = /^\s*((?:matrix|inputs)(?:\.[\w-]+)+)\s*$/.exec(inner)?.[1].split(".")
    const value = path?.reduce((v, k) => (isMap(v) && Object.hasOwn(v, k) ? v[k] : undefined), scope)
    return value === undefined || typeof value === "object" ? whole : String(value)
  })
/** What an expression refers to, by name: a literal in it isn't repeated */
const expressionIn = (text) => {
  const m = new RegExp(EXPRESSION.source).exec(text)
  return m && `\${{ ${/[A-Za-z_][\w-]*(?:\.[\w-]+)+/.exec(m[1])?.[0] ?? "…"} }}`
}

const systemOf = (label) => (/ubuntu|linux/i.test(label) ? "linux" : /macos|mac-/i.test(label) ? "darwin" : /windows/i.test(label) ? "win32" : undefined)

/** `K=v command` → the names, and the command without them */
function assignments(line) {
  const names = []
  let rest = line
  for (let m; (m = /^([A-Za-z_]\w*)=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+/.exec(rest)); rest = rest.slice(m[0].length)) names.push(m[1])
  return { names, rest }
}

// F4-06: how deep a repository's own workflows and actions are followed, and how many calls in all
const MAX_DEPTH = 4
const MAX_CALLS = 500
/** What a call hands over: literal values, or a default where it gives none. One only GitHub works out stays unknown, and so does all that uses it */
function inputsOf(declared, given, scope) {
  const all = {}
  for (const [name, input] of Object.entries(isMap(declared) ? declared : {})) {
    const value = isMap(given) && Object.hasOwn(given, name) ? given[name] : input?.default
    if (value === undefined || value === null || typeof value === "object") continue
    const text = filled(value, scope)
    if (!text.includes("${{")) all[name] = text
  }
  return all
}

/**
 * What the project's workflow files do on a push or a pull request, its own reusable workflows and composite actions
 * (`./…`) followed. Nothing from another repository is read.
 * @param {string} root
 */
export function readCi(root) {
  const dir = join(root, ".github", "workflows")
  let files = []
  try {
    files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()
  } catch {
    // No workflows here
  }
  const systems = new Set()
  const runtimes = new Map()
  const commands = new Map()
  const env = new Map()
  const notCompared = []
  const skip = (what) => notCompared.includes(what) || notCompared.push(what)
  const names = (vars) => {
    if (isMap(vars)) for (const [name, value] of Object.entries(vars)) env.set(name, env.get(name) || /\$\{\{[^}]*\bsecrets\./.test(String(value)))
  }
  const called = new Set()
  let calls = 0
  /** A `./…` file of this repository, as the first of `names` that is there: its map, or why it isn't read */
  const local = (uses, names, chain) => {
    for (const name of names) {
      const path = join(root, uses, name)
      let real
      try {
        real = realpathSync(path)
      } catch {
        continue
      }
      // By its real path: dots and links alike
      if (!real.startsWith(realpathSync(root) + sep)) return { why: ", outside this repository" }
      if (chain.includes(real)) return { why: ", which calls itself" }
      if (chain.length > MAX_DEPTH) return { why: `, nested more than ${MAX_DEPTH} deep` }
      if (++calls > MAX_CALLS) return { why: `, past the first ${MAX_CALLS} calls` }
      try {
        const value = parseYaml(read(real) ?? "")
        if (isMap(value)) return { value, real }
      } catch {
        // Said below, as one that can't be read
      }
      return { why: ", which Kriya can't read" }
    }
    return { why: "" }
  }

  const unread = new Map()
  for (const file of files) {
    let flow
    try {
      flow = parseYaml(read(join(dir, file)) ?? "")
      if (!isMap(flow) || !isMap(flow.jobs)) throw new Error("no jobs")
    } catch (error) {
      skip(`${file}: Kriya can't read it (${error.message})`)
      continue
    }
    const events = isMap(flow.on) ? Object.keys(flow.on) : list(flow.on).map(String)
    if (!events.some((e) => /^(?:push|pull_request|pull_request_target|merge_group)$/.test(e))) {
      unread.set(file, `${file}: doesn't start on a push or a pull request (${events.join(", ")})`)
      skip(unread.get(file))
      continue
    }
    workflow(flow, { file, inputs: {}, chain: [realpathSync(join(dir, file))] })
  }
  // One that was read because another calls it is compared there
  for (const file of called) if (unread.has(file)) notCompared.splice(notCompared.indexOf(unread.get(file)), 1)

  /** One workflow's jobs. `under`: the job that calls it; `chain`: the files that led here */
  function workflow(flow, { file, under = "", inputs, chain }) {
    const at = (job) => `${file}, job ${job}`
    names(flow.env)
    for (const [name, job] of Object.entries(flow.jobs)) {
      if (!isMap(job) || job.if === false) continue
      const id = `${under}${name}`
      if (job.uses) {
        const own = /^\.\//.test(job.uses) ? local(job.uses, [""], chain) : { why: "" }
        const on = own.value?.on
        const call = isMap(on) ? on.workflow_call : undefined
        const takes = isMap(own.value?.jobs) && (isMap(on) ? "workflow_call" in on : list(on).includes("workflow_call"))
        if (!takes) {
          skip(`${at(id)}: another workflow (${job.uses})${own.why ?? ", which takes no calls"}`)
          continue
        }
        called.add(posix.basename(job.uses))
        const combos = combinations(job.strategy?.matrix)
        if (!combos) skip(`${at(id)}: a matrix only GitHub works out`)
        for (const matrix of combos ?? [{}]) workflow(own.value, { file, under: `${id} / `, inputs: inputsOf(call?.inputs, job.with, { matrix, inputs }), chain: [...chain, own.real] })
        continue
      }
      names(job.env)
      const image = isMap(job.container) ? job.container.image : job.container
      if (image) skip(`${at(id)}: runs in the container image ${image}`)
      if (isMap(job.container)) names(job.container.env)
      for (const [service, s] of Object.entries(isMap(job.services) ? job.services : {})) {
        skip(`${at(id)}: the service ${service}`)
        names(s?.env)
      }
      const combos = combinations(job.strategy?.matrix)
      if (!combos) skip(`${at(id)}: a matrix only GitHub works out`)
      for (const matrix of combos ?? [{}]) {
        const scope = { matrix, inputs }
        const labels = (isMap(job["runs-on"]) ? list(job["runs-on"].labels) : list(job["runs-on"])).map((l) => filled(l, scope))
        const system = labels.map(systemOf).find(Boolean)
        if (system) systems.add(system)
        else skip(`${at(id)}: the runner ${expressionIn(labels.join(" ")) ?? (labels.join(", ") || "(none named)")}`)

        const defaults = { ...(isMap(flow.defaults?.run) && flow.defaults.run), ...(isMap(job.defaults?.run) && job.defaults.run) }
        steps(job.steps, { id, place: at(id), scope, system, defaults, chain })
      }
    }
  }

  /** The steps of a job, or of a composite action it uses (then `conditional` when that is) */
  function steps(all, { id, place: at, scope, system, defaults, chain, conditional = false }) {
    list(all).forEach((step) => {
      if (!isMap(step) || step.if === false) return
      names(step.env)
      for (const [, inner] of JSON.stringify(step).matchAll(EXPRESSION)) for (const [, secret] of inner.matchAll(/\bsecrets\.([\w-]+)/g)) if (!env.has(secret) && !isMap(step.env)) env.set(secret, true)
      if (typeof step.uses === "string") {
        const action = step.uses.split("@")[0]
        const setup = SETUP[action]
        if (setup) runtime(step.with ?? {}, setup, scope, id, at)
        else if (/^\.\//.test(action)) {
          const own = local(step.uses, ["action.yml", "action.yaml"], chain)
          if (own.value?.runs?.using === "composite") steps(own.value.runs.steps, { id, place: at, scope: { inputs: inputsOf(own.value.inputs, step.with, scope) }, system, defaults: {}, chain: [...chain, own.real], conditional: conditional || step.if !== undefined })
          else skip(`${at}: the action ${action}${own.why ?? ", which isn't made of steps"}`)
        } else if (!PLUMBING.test(action)) skip(`${at}: the action ${action}`)
        return
      }
      if (typeof step.run !== "string") return
      const title = step.name ? ` (${step.name})` : ""
      const run = filled(step.run, scope).replace(/\\\r?\n\s*/g, " ")
      const where = filled(step["working-directory"] ?? defaults["working-directory"] ?? "", scope)
      const shell = String(step.shell ?? defaults.shell ?? "").split(" ")[0]
      const unknown = expressionIn(run) ?? expressionIn(where)
      if (unknown) return void skip(`${at}: a step that uses ${unknown}${title}`)
      if (CONTROL.test(run)) return void skip(`${at}: a step with shell control lines${title}`)
      if (shell && !/^(?:bash|sh|pwsh|powershell|cmd)$/.test(shell)) return void skip(`${at}: a step written for ${shell}${title}`)
      let folder = posix.normalize(where || ".")
      for (const line of run.split(/\r?\n/).map((l) => l.trim())) {
        if (!line || /^(?:#|set\s+[-+]|true$|:$)/.test(line)) continue
        const cd = /^cd\s+([\w./-]+)$/.exec(line)
        const set = /^export\s+([A-Za-z_]\w*)=/.exec(line)
        if (cd) folder = posix.join(folder, cd[1])
        else if (set) env.set(set[1], env.get(set[1]) ?? false)
        else if (/\$\{?GITHUB_(?:ENV|PATH|OUTPUT|STEP_SUMMARY)/.test(line)) skip(`${at}: a line that sets things for later steps${title}`)
        else if (!/^(?:echo|printf|Write-Host)\b[^>|&;]*$/.test(line)) {
          const { names: own, rest } = assignments(line)
          for (const name of own) env.set(name, env.get(name) ?? false)
          const command = tidy(rest)
          const place = folder === "." ? "" : folder.replace(/\/$/, "")
          const key = `${place}\0${command}`
          const known = commands.get(key) ?? { run: unsecret(command), dir: place, jobs: [], systems: [], kind: kindOf(root, command, place), plain: !own.length && unsecret(command) === command && !/\$\{?(?:GITHUB|RUNNER)_|\$env:/.test(command), ...((conditional || step.if !== undefined) && { conditional: true }) }
          if (!known.jobs.includes(id)) known.jobs.push(id)
          if (system && !known.systems.includes(system)) known.systems = [...known.systems, system].sort()
          commands.set(key, known)
        }
      }
    })
  }

  function runtime(given, [tool, input], scope, job, place) {
    let version = given[input] === undefined ? undefined : filled(given[input], scope)
    const from = given[`${input}-file`]
    if (version === undefined && from) {
      const text = read(join(root, filled(from, scope))) ?? ""
      version = /(^|\/)go\.mod$/.test(from) ? /^go\s+([\d.]+)/m.exec(text)?.[1] : /^\s*v?(\d[\w.]*)\s*$/.exec(text)?.[1]
      if (!version) return void skip(`${place}: ${RUNTIME[tool]}'s version in ${from}`)
    }
    if (version === undefined) return
    const plain = String(version).trim().replace(/^v/, "").replace(/(?:\.[x*])+$/, "")
    if (!/^\d+(?:\.\d+)*$/.test(plain)) return void skip(`${place}: the ${RUNTIME[tool]} version ${expressionIn(version) ?? version}`)
    const known = runtimes.get(`${tool} ${plain}`) ?? { tool, version: plain, jobs: [] }
    if (!known.jobs.includes(job)) known.jobs.push(job)
    runtimes.set(`${tool} ${plain}`, known)
  }

  return {
    files,
    systems: [...systems].sort(),
    runtimes: [...runtimes.values()],
    commands: [...commands.values()],
    env: [...env].map(([name, secret]) => ({ name, secret: Boolean(secret) })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    notCompared,
  }
}

/* ───────────────────────────── what a command really runs ───────────────────────────── */

const tidy = (text) => text.replace(/\s*2>&1\s*$/, "").replace(/\s+/g, " ").trim()

/** Splits at an operator outside quotes */
function cut(text, at) {
  const parts = [""]
  let quote = ""
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = ""
    } else if (ch === '"' || ch === "'") quote = ch
    else {
      const op = at.find((o) => text.startsWith(o, i))
      if (op) {
        parts.push("")
        i += op.length - 1
        continue
      }
    }
    parts[parts.length - 1] += ch
  }
  return parts.map((p) => p.trim()).filter(Boolean)
}
/** Whether it pipes, chooses or backgrounds: its exit code isn't the first program's */
const mixed = (text) => cut(text.replace(/\d?>&\d/g, ""), ["|", ";", "&"]).length > 1

const TEST_FLAGS = /^--test(?:-(?:timeout|concurrency|reporter|reporter-destination|force-exit))?(?:=.*)?$/
/** `node --test a "b*.js"`: the files it runs, and its other flags */
function nodeTest(root, dir, text) {
  if (!/^node\s(?:.*\s)?--test(?:\s|$)/.test(text)) return undefined
  const words = [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]).slice(1)
  const flags = words.filter((w) => w.startsWith("-") && !TEST_FLAGS.test(w)).sort().join(" ")
  const files = words.filter((w) => !w.startsWith("-")).flatMap((w) => {
    try {
      return /[*?[{]/.test(w) ? globSync(w, { cwd: join(root, dir) }).map((f) => f.replaceAll("\\", "/")) : [posix.normalize(w)]
    } catch {
      return [w]
    }
  })
  return files.length ? { flags, files: new Set(files) } : undefined
}

/** The programs a command comes down to: package scripts followed, `a && b` apart */
function leaves(root, command, dir = "", depth = 0) {
  const out = []
  let folder = dir
  for (const part of cut(command, ["&&"])) {
    const text = tidy(assignments(part).rest)
    const cd = /^cd\s+([\w./-]+)$/.exec(text)
    if (cd) {
      const to = posix.join(folder || ".", cd[1]).replace(/\/$/, "")
      folder = to === "." ? "" : to
      continue
    }
    const m = mixed(text) ? null : /^(npm|pnpm|yarn|bun)\s+(?:(?:-s|--silent)\s+)*(?:(run(?:-script)?)\s+)?(?:(?:-s|--silent)\s+)*([\w:.-]+)(\s.*)?$/.exec(text)
    // A workspace selection changes which manifest supplies the script. Keep it opaque.
    const scoped = m && /(?:^|\s)(?:--workspaces?|--prefix|--filter|--dir|-w|-C)(?:[=\s]|$)/.test(m[4] ?? "")
    const name = m && !scoped && (m[2] || m[1] === "yarn" || (m[1] !== "bun" && /^(?:test|t|start)$/.test(m[3]))) ? (m[3] === "t" ? "test" : m[3]) : undefined
    let scripts
    try {
      scripts = name && JSON.parse(read(join(root, folder, "package.json")) ?? "{}").scripts
    } catch {
      // A package.json that can't be read: the command stays as written
    }
    if (depth < 8 && typeof scripts?.[name] === "string") {
      const extra = (m[4] ?? "").trim().replace(/^--\s+/, "")
      if (m[1] === "npm" && scripts[`pre${name}`]) out.push(...leaves(root, scripts[`pre${name}`], folder, depth + 1))
      out.push(...leaves(root, extra ? `${scripts[name]} ${extra}` : scripts[name], folder, depth + 1))
      if (m[1] === "npm" && scripts[`post${name}`]) out.push(...leaves(root, scripts[`post${name}`], folder, depth + 1))
    } else out.push({ dir: folder, text, tests: nodeTest(root, folder, text) })
  }
  return out
}

/** Installs, what leaves this computer, or a check. The scripts behind a name count too */
function kindOf(root, command, dir) {
  const all = [command, ...leaves(root, command, dir).map((l) => l.text)]
  if (all.some((c) => sendsOut(c) || personsOnly(c) || LEAVES.test(c))) return "outward"
  return INSTALL.test(command) ? "setup" : "check"
}

const covers = (ran, wanted) =>
  ran.dir === wanted.dir && (ran.text === wanted.text || Boolean(ran.tests && wanted.tests && ran.tests.flags === wanted.tests.flags && [...wanted.tests.files].every((f) => ran.tests.files.has(f))))
const keyOf = (leaf) => unsecret(leaf.dir ? `${leaf.dir}: ${leaf.text}` : leaf.text)
const ciLeaves = (root, ci) => ci.commands.filter((c) => c.kind === "check").flatMap((c) => leaves(root, c.run, c.dir))

/** Which of CI's commands a command run here also runs. Of `a; b` only the last one's exit code is seen. @returns {string[]} */
export function ciCovers(root, command, dir = "", ci = readCi(root)) {
  if (!ci.commands.length) return []
  const last = cut(String(command ?? ""), [";", "\n"]).at(-1) ?? ""
  const ran = leaves(root, last, dir)
  return [...new Set(ciLeaves(root, ci).filter((w) => ran.some((r) => covers(r, w))).map(keyOf))]
}

/* ───────────────────────────── what ran here ───────────────────────────── */

const ranFile = (root) => join(kriyaHome(), "ran", `${projectKey(root)}.json`)
function readRan(root) {
  try {
    const value = JSON.parse(readFileSync(ranFile(root), "utf8"))
    if (isMap(value.commands)) return { commands: value.commands, failedOnCi: list(value.failedOnCi) }
  } catch {
    // Nothing kept yet
  }
  return { commands: {}, failedOnCi: [] }
}
function writeRan(root, value) {
  const file = ranFile(root)
  mkdirSync(join(kriyaHome(), "ran"), { recursive: true, mode: 0o700 })
  writeAtomic(file, `${JSON.stringify({ version: 1, ...value })}\n`)
}

/** The files' own content, the same before and after a commit. Undefined where it can't be told */
export async function contentOf(root) {
  try {
    const tracked = await trackedRoot(root)
    return tracked && (await snapshot(tracked.root))
  } catch {
    return undefined
  }
}

/**
 * Remembers that a command ran here, if CI runs it too.
 * @param {{ dir?: string, content?: string }} [more] the folder it ran in, and the files it saw (contentOf before it began)
 */
export async function recordRan(root, command, exitCode, { dir = "", content, runtime, now = () => new Date() } = {}) {
  const ci = readCi(root)
  const covered = ciCovers(root, command, dir, ci)
  if (!covered.length) return
  const seen = content ?? (await contentOf(root))
  const wanted = new Set(ciLeaves(root, ci).map(keyOf))
  const kept = readRan(root)
  const commands = Object.fromEntries(Object.entries(kept.commands).filter(([key]) => wanted.has(key)))
  // A chain that failed doesn't say which part did, so none of it is a pass
  const selected = confirmedCheck(root, { discover: false })
  const proved = selected?.runtime && command === selected.command && runtime && runtimeCurrent(runtime, { ...selected, cwd: join(root,dir) })
  for (const key of covered) commands[key] = { ...(proved && { runtime }), ok: exitCode === 0, content: seen, at: now().toISOString() }
  writeRan(root, { ...kept, commands })
}

/** The jobs that failed on the last pull request Kriya watched; [] once they all passed */
export const recordCiFailures = (root, names) => writeRan(root, { ...readRan(root), failedOnCi: [...new Set(names.map((n) => unsecret(String(n)).slice(0, 120)))].slice(0, 20) })

/* ───────────────────────────── the comparison ───────────────────────────── */

const fits = (wanted, has) => {
  const h = String(has).replace(/^v/, "").split(".")
  return wanted.split(".").every((part, i) => part === h[i])
}

/** CI against this computer and what ran on it. Reads only. */
export async function ciDiff(root, { platform = process.platform, env = process.env, probe = probeTools } = {}) {
  const ci = readCi(root)
  const ran = readRan(root)
  const selected = confirmedCheck(root, { discover: false })
  const [tools, content] = await Promise.all([ci.runtimes.length && !selected?.runtime ? probe([...new Set(ci.runtimes.map((r) => r.tool))]) : {}, Object.keys(ran.commands).length ? contentOf(root) : undefined])
  return {
    present: ci.files.length > 0,
    runtimes: ci.runtimes.map(({ tool, version, jobs }) => ({ tool, ci: version, here: tools[tool]?.version ?? null, same: Boolean(tools[tool]?.version && fits(version, tools[tool].version)), jobs })),
    systems: { here: platform, notHere: ci.systems.filter((s) => s !== platform) },
    commands: ci.commands
      .filter((c) => c.kind === "check")
      .map(({ kind: _kind, ...c }) => {
        const runs = leaves(root, c.run, c.dir).map((l) => ran.commands[keyOf(l)])
        const state = !runs.length || runs.some((r) => !r) ? "never" : runs.some((r) => !r.ok) ? "failed" : content && runs.every((r) => r.content === content) ? "passed" : "older"
        // A package script, subset or equivalent-looking chain cannot attest to an exact CI launch.
        if (state === "passed" && selected?.runtime && c.run === selected.command &&
            !runs.every(r => r.runtime && runtimeCurrent(r.runtime, { ...selected, cwd: join(root,c.dir) })))
          return { ...c, state: "older", reason: "runtime evidence missing or stale" }
        return { ...c, state }
      }),
    outward: ci.commands.filter((c) => c.kind === "outward").map((c) => c.run),
    env: ci.env.map((e) => ({ ...e, here: Object.hasOwn(env, e.name) })),
    notCompared: ci.notCompared,
    failedOnCi: ran.failedOnCi,
  }
}

/** The commands worth offering: CI's own checks that haven't passed on these files, and that only read and report */
export const missingChecks = (diff) => diff.commands.filter((c) => c.state !== "passed" && c.plain && !/(?:^|[^&\d])>(?!&|\s*\/dev\/null)/.test(c.run))
/** As it's typed at the project's top */
export const typed = (c) => (c.dir ? `cd ${c.dir} && ${c.run}` : c.run)

const and = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`)
const some = (items, max) => `${items.slice(0, max).join("; ")}${items.length > max ? `; and ${items.length - max} more (\`kriya ci\` lists them)` : ""}`

/** In words, or "" for a project with no workflow files. @param {{ max?: number }} [options] how many of each to name */
export function ciText(diff, { max = 8 } = {}) {
  if (!diff.present) return ""
  const shown = (c) => `\`${typed(c)}\` (job ${c.jobs.join(", ")}${c.systems.length ? `, on ${and(c.systems.map((s) => SYSTEM[s]))}` : ""}${c.conditional ? ", only under a condition" : ""})`
  const of = (state) => diff.commands.filter((c) => c.state === state).map(shown)
  const off = diff.runtimes.filter((r) => !r.same)
  const unset = diff.env.filter((e) => !e.here)
  const line = (label, items) => items.length && `- ${label}: ${some(items, max)}`
  const lines = [
    ...off.map((r) => `- ${RUNTIME[r.tool]}: CI uses ${r.ci} (job ${r.jobs.join(", ")}); here ${r.here ? `it's ${r.here}` : "Kriya found none"}`),
    diff.systems.notHere.length && `- CI also runs ${and(diff.systems.notHere.map((s) => SYSTEM[s]))}, you didn't: this is ${SYSTEM[diff.systems.here] ?? diff.systems.here}, so a problem only they have can't show here`,
    line("Never run here", of("never")),
    line("Failed here, alone or in a chain that did", of("failed")),
    line("Passed here, but files changed since", of("older")),
    line("Variables CI sets that aren't set here", unset.map((e) => `${e.name}${e.secret ? " (a secret)" : ""}`)),
    line("Failed on the last pull request Kriya watched", diff.failedOnCi),
    line("Left to CI, because it publishes, deploys or calls out", diff.outward.map((c) => `\`${c}\``)),
    line("Not compared", diff.notCompared),
  ].filter(Boolean)
  const passed = of("passed").length
  if (passed) lines.unshift(`- ${passed} of the ${diff.commands.length} commands CI checks with passed here on these files`)
  return ["Same as CI? Compared with .github/workflows:", ...(lines.length ? lines : ["- No difference that Kriya can see"])].join("\n")
}
