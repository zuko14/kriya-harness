import { localBytes } from "./evidence.js"
import { syntaxEvidence } from "./syntax-evidence.js"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"

import { executionProof } from "./execution-proof.js"
import { localUrl } from "./browser.js"
import { DETECTORS, findSecrets } from "./gates/detectors.js"
import { judgeA11y, judgeUi, uiReports } from "./gates/ui.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { projectRoot } from "./skill-switches.js"
import { looked, prepared, SAID, stateText, stepOf, waitingText, withStep } from "./steps.js"
import { projectKey } from "./runrecord.js"

// Harness 2.0 W17, production delivery (Kriya-Tavi docs/kriya-harness/
// upgrade_2.0/DELIVERY_AND_STABILITY.md §1–4; WD-21, WD-22).
// - G-RELEASE: local checks of a production build, each line computed by code;
//   `ready` only when every line passes (not checked withholds it).
// - The path to production: a production deploy needs `ready` and `smoked`
//   records for the same commit.
// - G-DEPLOYED: the one gate that leaves this machine: GET/HEAD to the host a
//   deploy printed, ≤ 20 requests, no cookies, credentials or body.
// - WD-22: hosted-database migrations, production environment and secret
//   changes, DNS changes and merges are never run; they're written down for
//   the person instead.

export class ReleaseError extends Error {}

const sha = (text) => createHash("sha256").update(text).digest("hex")
export { projectKey }
const releaseFile = () => join(kriyaHome(), "release.json")
export const releasesDir = () => join(kriyaHome(), "releases")
const stateFile = (key) => join(releasesDir(), `${key}.json`)

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
}

/* ───────────────────────────── settings ───────────────────────────── */

const HOST = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const ROUTE = /^\/[A-Za-z0-9._~\/-]{0,200}$/

/**
 * `kriya release use`: the person confirms how a production build is made and
 * checked, once per project. The production server is one the person started
 * and confirmed (`--app`, loopback only): spike S2 didn't establish that a
 * sandboxed command may listen on loopback, so the harness doesn't start it.
 */
export function useRelease(cwd, options = {}, now = () => new Date()) {
  const root = projectRoot(cwd)
  const all = readJson(releaseFile(), {})
  const entry = { ...(all[root] ?? {}) }
  if (options.build !== undefined) {
    const b = String(options.build).trim()
    if (!b || b.length > 300 || /[\r\n]/.test(b)) throw new ReleaseError("Give the production build command on one line, e.g. --build \"npm run build\".")
    entry.build = b
  }
  if (options.app !== undefined) {
    const checked = localUrl(String(options.app))
    if (checked.error) throw new ReleaseError(`--app: ${checked.error}`)
    entry.app = checked.url ?? String(options.app)
  }
  if (options.out !== undefined) {
    const o = String(options.out).trim()
    if (!o || o.startsWith("/") || o.split(/[\\/]/).includes("..")) throw new ReleaseError("--out is a folder inside the project, e.g. --out dist.")
    entry.out = o
  }
  if (options.budgetKb !== undefined) {
    const n = Number(options.budgetKb)
    if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new ReleaseError("--budget-kb is a whole number of kilobytes.")
    entry.budgetKb = n
  }
  if (options.routes !== undefined) {
    const list = String(options.routes).split(",").map((r) => r.trim()).filter(Boolean)
    if (!list.length || list.length > 10 || list.some((r) => !ROUTE.test(r))) throw new ReleaseError("--routes is up to 10 paths like /,/pricing (no query strings).")
    entry.routes = list
  }
  if (options.domain !== undefined) {
    const d = String(options.domain).trim().toLowerCase()
    if (!HOST.test(d)) throw new ReleaseError("--domain is a host name like app.example.com.")
    entry.domain = d
  }
  if (options.headers !== undefined) {
    const allowed = ["content-security-policy", "strict-transport-security", "x-content-type-options", "x-frame-options"]
    const list = String(options.headers).split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)
    if (list.some((h) => !allowed.includes(h))) throw new ReleaseError(`--headers names some of: ${allowed.join(", ")}.`)
    entry.headers = list
  }
  if (options.marker !== undefined) {
    const m = String(options.marker)
    if (!m || m.length > 120) throw new ReleaseError("--marker is a short text the home page contains.")
    entry.marker = m
  }
  if (!entry.build) throw new ReleaseError('A release needs --build "<command>".')
  entry.confirmedAt = now().toISOString()
  all[root] = entry
  writeJson(releaseFile(), all)
  return entry
}

export const readRelease = (cwd) => readJson(releaseFile(), {})[projectRoot(cwd)]

/* ───────────────────────────── G-RELEASE ───────────────────────────── */

const line = (id, status, detail) => ({ id, status, ...(detail && { detail: String(detail).slice(0, 1500) }) })
export const SOURCE = /\.([cm]?[jt]sx?|py|svelte|vue|astro)$/
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "out", "coverage", ".venv", "venv", "__pycache__"])
export const ENV_READ = [/process\.env\.([A-Z][A-Z0-9_]*)/g, /process\.env\[["']([A-Z][A-Z0-9_]*)["']\]/g, /import\.meta\.env\.([A-Z][A-Z0-9_]*)/g, /os\.environ\[["']([A-Z][A-Z0-9_]*)["']\]/g, /os\.environ\.get\(["']([A-Z][A-Z0-9_]*)["']/g, /os\.getenv\(["']([A-Z][A-Z0-9_]*)["']/g]
// Set by platforms and runtimes themselves, never by the person's deployment
const PLATFORM_ENV = new Set(["NODE_ENV", "CI", "PORT", "HOME", "PATH", "PWD", "TZ", "LANG", "VERCEL", "VERCEL_ENV", "VERCEL_URL"])

// A partial traversal is not evidence of absence. Do not follow links,
// open special files, or recurse indefinitely into nested directories.
function walk(root, limit, unresolved) {
  const out = []
  const pending = [root]
  let remaining = limit
  while (pending.length) {
    const dir = pending.pop()
    try {
      if (!lstatSync(dir).isDirectory()) throw Error()
      for (const name of readdirSync(dir)) {
        if (SKIP_DIRS.has(name) || name.startsWith(".")) continue
        if (--remaining < 0) {
          unresolved.push("scan limit")
          return out
        }
        const full = join(dir, name)
        const st = lstatSync(full, { throwIfNoEntry: false })
        if (st?.isDirectory()) pending.push(full)
        else if (st?.isFile()) out.push(relative(root, full))
        else unresolved.push(relative(root, full))
      }
    } catch {
      unresolved.push(relative(root, dir) || ".")
    }
  }
  return out
}

/** REL-ENV: every variable the source reads is named in .env.example (names only, never values). */
export function envCompleteness(root) {
  const read = new Set()
  const unresolved = []
  for (const rel of walk(root, 3000, unresolved).filter((f) => SOURCE.test(f))) {
    try {
      const text = new TextDecoder("utf8", { fatal: true }).decode(localBytes(root, rel.split(sep).join("/")))
      if (rel.endsWith(".py")) {
        for (const re of ENV_READ.slice(3)) for (const m of text.matchAll(re)) if (!PLATFORM_ENV.has(m[1])) read.add(m[1])
      } else {
        const evidence = syntaxEvidence(rel, text, { environmentOnly: true })
        for (const { envName } of evidence.reads) if (!PLATFORM_ENV.has(envName)) read.add(envName)
        if (evidence.parseState === "unknown") unresolved.push(rel)
      }
    } catch {
      unresolved.push(rel)
    }
  }
  let example
  try {
    example = localBytes(root, ".env.example", true)?.toString("utf8") ?? ""
  } catch {
    return line("REL-ENV", "not_checked", "Cannot safely inspect .env.example")
  }
  const named = new Set([...example.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]))
  const missing = [...read].filter((v) => !named.has(v)).sort()
  if (unresolved.length) {
    const detail = missing.length ? "Missing names: " + missing.join(", ") + ". " : ""
    return line("REL-ENV", missing.length ? "fail" : "not_checked", detail + "Unknown environment reads in " + unresolved.join(", "))
  }
  if (!read.size) return line("REL-ENV", "pass", "the source reads no environment variables")
  return missing.length ? line("REL-ENV", "fail", `Read in the source but not in .env.example: ${missing.join(", ")}. A deployment wouldn't know to set them.`) : line("REL-ENV", "pass")
}

/** The build output's JS and CSS against the budget in release.json. */
export function bundleBudget(root, release) {
  if (!release?.budgetKb) return line("BUNDLE", "pass", "no budget set (kriya release use --budget-kb)")
  const out = join(root, release.out ?? "dist")
  if (!existsSync(out)) return line("BUNDLE", "not_checked", `no build output at ${release.out ?? "dist"}`)
  let total = 0
  const unresolved = []
  for (const rel of walk(out, 20_000, unresolved)) if (/\.(m?js|css)$/.test(rel)) total += statSync(join(out, rel)).size
  const kb = Math.ceil(total / 1024)
  if (unresolved.length && kb <= release.budgetKb) return line("BUNDLE", "not_checked", "Incomplete build output scan")
  return kb > release.budgetKb ? line("BUNDLE", "fail", `${kb} KB of JS and CSS, over the ${release.budgetKb} KB budget`) : line("BUNDLE", "pass", `${kb} KB of ${release.budgetKb} KB`)
}

const OPEN = /^(MIT|ISC|0BSD|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|MPL-2\.0|Unlicense|CC0-1\.0|BlueOak-1\.0\.0)$/
/** One of the usual open licences, or a choice that has one */
export const usableLicence = (licence) => typeof licence === "string" && licence.replace(/[()]/g, "").split(/\s+OR\s+/).some((l) => OPEN.test(l.trim()))

/** Lockfile present and in step with package.json; production dependencies' licences on the allow-list. */
export function dependencies(root) {
  const pkg = readJson(join(root, "package.json"), undefined)
  if (!pkg) return line("DEPS", "pass", "no package.json")
  const lock = readJson(join(root, "package-lock.json"), undefined)
  const hasOther = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb"].some((f) => existsSync(join(root, f)))
  if (!lock && !hasOther) return line("DEPS", "fail", "no lockfile: the deployment could install other versions than the ones checked")
  const problems = []
  if (lock) {
    const locked = lock.packages?.[""] ?? {}
    for (const field of ["dependencies", "devDependencies"])
      for (const [name, range] of Object.entries(pkg[field] ?? {}))
        if (locked[field]?.[name] !== range) problems.push(`${name} ${range} isn't in package-lock.json as declared (run the install again)`)
  }
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    const dep = readJson(join(root, "node_modules", name, "package.json"), undefined)
    if (!dep) continue
    const lic = typeof dep.license === "string" ? dep.license : dep.license?.type
    if (!usableLicence(lic)) problems.push(`${name}: licence ${lic ?? "not stated"} isn't on the allow-list`)
  }
  return problems.length ? line("DEPS", "fail", problems.slice(0, 12).join("\n")) : line("DEPS", "pass")
}

/** Migrations and secrets over the release diff: DB-DROP and OPS-MIGRATE-LOCK as errors here; G-SECRETS. */
export function diffChecks(files) {
  const migrations = []
  for (const id of ["DB-DROP", "OPS-MIGRATE-LOCK"]) {
    const d = DETECTORS[id]
    for (const f of files.filter((f) => d.files(f.path))) for (const hit of d.find(f)) migrations.push(`${f.path}:${hit.line} ${hit.why}`)
  }
  const secrets = files.flatMap((f) => findSecrets(f).map((s) => `${f.path}:${s.line} (${s.why})`))
  return [
    migrations.length ? line("MIGRATIONS", "fail", `Needs an explicit two-step plan in the contract:\n${migrations.join("\n")}`) : line("MIGRATIONS", "pass"),
    secrets.length ? line("G-SECRETS", "fail", secrets.join("\n")) : line("G-SECRETS", "pass"),
  ]
}

/**
 * G-RELEASE on the current commit. `host.run(command)` runs the confirmed
 * build under the session's sandbox; `host.files` gives the release diff's
 * files ({ path, content, added }); `host.rendered(app)` runs G-UI and G-A11Y
 * against the production server.
 */
export async function gRelease(cwd, host) {
  const proof = executionProof({ root: cwd, operationClass: "release", writerState: host.writerState })
  if (proof.state !== "pass") throw new ReleaseError(proof.reason)
  const root = projectRoot(cwd)
  const release = readRelease(root)
  if (!release) throw new ReleaseError('No release is confirmed for this project. The person runs kriya release use --build "<command>" --app http://localhost:<port> once.')
  const lines = []
  const built = await host.run(release.build)
  lines.push(built.exitCode === 0 && !built.timedOut ? line("BUILD", "pass") : line("BUILD", "fail", `${release.build} exited ${built.timedOut ? "on its time limit" : built.exitCode}:\n${String(built.output ?? "").slice(-1200)}`))
  if (!release.app) lines.push(line("RENDERED", "not_checked", "no production server is confirmed: start it and run kriya release use --app http://localhost:<port>"))
  else {
    const results = await (host.rendered ?? defaultRendered(root))(release.app)
    for (const r of results) lines.push(line(r.id, r.status, r.excerpt ?? r.reason))
  }
  lines.push(envCompleteness(root), bundleBudget(root, release), dependencies(root), ...diffChecks(await host.files()))
  const ready = lines.every((l) => l.status === "pass")
  return { commit: await host.commit(), ready, lines }
}

const defaultRendered = (root) => async (app) => {
  const pages = await uiReports({ root, label: "release", app })
  return [judgeUi(pages), judgeA11y(pages)].map((r) => (r.status === "not_checked" && r.optional ? { ...r, status: "not_checked" } : r))
}

/* ─────────────────────────── ready and smoked ─────────────────────────── */

export const stateOfKey = (key) => readJson(stateFile(key), { records: [], forPerson: [] })
export const readState = (root) => stateOfKey(projectKey(root))
function record(root, entry) {
  const state = readState(root)
  state.records = [...state.records, entry].slice(-50)
  writeJson(stateFile(projectKey(root)), state)
  return state
}
export const recordReady = (root, commit, ready, lines) => record(root, { kind: "ready", commit, ready, lines: lines.map((l) => ({ id: l.id, status: l.status })), at: new Date().toISOString() })
export const recordSmoke = (root, entry) => record(root, { kind: "smoke", at: new Date().toISOString(), ...entry })

/** Production needs a passing `ready` and a passing preview `smoked` for this very commit. */
export function productionAllowed(root, commit) {
  const records = readState(root).records
  const ready = records.findLast((r) => r.kind === "ready" && r.commit === commit)
  const smoked = records.findLast((r) => r.kind === "smoke" && r.target === "preview" && r.commit === commit)
  if (!ready?.ready) return { ok: false, why: "G-RELEASE hasn't passed on this commit (release_check)." }
  if (!smoked?.ok) return { ok: false, why: "No preview of this commit has passed G-DEPLOYED yet (deploy a preview first)." }
  return { ok: true }
}

/* ─────────────────────────── WD-22: the person's ─────────────────────────── */

// A --db-url that points at this computer (localhost, 127.0.0.1, ::1); the lookaheads skip the gap themselves, so backtracking can't step around them
const LOCAL_DB = String.raw`--db-url[\s=]+(?=[\s=]*["']?[a-z+]+:\/\/(?:[^@\s\/"']*@)?(?:localhost|127\.0\.0\.1|\[::1\])(?:[:\/\s"'?]|$))`
const REMOTE_DB = String.raw`--db-url[\s=]+(?![\s=]*["']?[a-z+]+:\/\/(?:[^@\s\/"']*@)?(?:localhost|127\.0\.0\.1|\[::1\])(?:[:\/\s"'?]|$))`

// Commands the harness never runs; each is written down for the person instead.
// The Supabase CLI's `db reset` is local unless --linked or --db-url says otherwise; `db push` is remote unless --local
export const PERSONS_ONLY = [
  [new RegExp(String.raw`\bsupabase\s+db\s+push\b(?![^\n]*(?:--local\b|${LOCAL_DB}))`, "i"), "applies migrations to a hosted database"],
  [new RegExp(String.raw`\bsupabase\s+db\s+reset\b(?=[^\n]*(?:--linked\b|${REMOTE_DB}))`, "i"), "resets a hosted database"],
  [/\bsupabase\s+migration\s+up\b[^\n]*--linked/i, "applies migrations to a hosted database"],
  [/\bgh\s+secret\s+(?:(?:-R|--repo)(?:\s+|=)\S+\s+)?(?:set|delete|remove)\b/i, "changes secrets on GitHub"],
  [/\bprisma\s+(migrate\s+(deploy|reset)|db\s+push)\b/i, "changes the schema of the database DATABASE_URL points at"],
  [/\b(drizzle-kit|knex|sequelize|typeorm|alembic|flyway|liquibase)\b[^\n]*\b(migrate|push|upgrade|migration:run)\b/i, "runs database migrations"],
  [/\b(vercel|netlify)\s+env\s+(add|rm|remove|set|unset|pull)\b|\bnetlify\s+env:(set|unset|import)\b/i, "changes a deployment's environment variables"],
  [/\bwrangler\s+secret\s+(put|delete|bulk)\b|\b(fly|flyctl)\s+secrets\s+(set|unset|import)\b|\bheroku\s+config:(set|unset)\b/i, "changes production secrets"],
  [/\b(vercel\s+(dns|domains)|netlify\s+(dns|domains)|wrangler\s+dns|(fly|flyctl)\s+(certs|ips)|aws\s+route53|gcloud\s+dns)\b/i, "changes DNS or domains"],
  [/\bgh\s+pr\s+merge\b|\bglab\s+mr\s+merge\b|\bgit\s+merge(?![\w-])|\bgit\s+push\b[^\n]*\s(-f|--force|--force-with-lease)\b|\bgit\s+push\b(?:[^\n;&|]|>&|&>)*[\s:]["']?(main|master)(?![\w./-])/i, "merges or rewrites a shared branch"],
  [/\b(vercel\s+(rm|remove)|netlify\s+sites:delete|wrangler\s+pages\s+(project|deployment)\s+delete|(fly|flyctl)\s+(apps\s+destroy|destroy))\b/i, "deletes a deployment or app"],
]

/** Why a command is the person's alone, or undefined. */
export const personsOnly = (command) => PERSONS_ONLY.find(([re]) => re.test(String(command ?? "")))?.[1]

/** The person's steps for this project (H4-09, src/steps.js); an entry an older version wrote becomes an open one */
export const personSteps = (root) => (readState(root).forPerson ?? []).map((s) => (s.id ? s : { ...stepOf(s.command, s.why, root), at: s.at }))
function keepSteps(root, change) {
  // Read again right before the write: another session of this project may have added one meanwhile
  const forPerson = change(personSteps(root))
  writeJson(stateFile(projectKey(root)), { ...readState(root), forPerson })
  return forPerson
}
const keepStep = (root, step) => keepSteps(root, (list) => list.map((s) => (s.id === step.id ? step : s)))

/** Writes the refused command down for the person as a step (it goes into the receipt and release state). */
export function forPerson(root, command, why) {
  const step = stepOf(command, why, root)
  keepSteps(root, (list) => withStep(list, step))
  return step
}

// What a check may start: never one of the person's own commands, whatever a check asks for
const reader = (root, { run, resolve, writerState }) => ({
  resolve,
  run: async (file, args) => {
    if (personsOnly([file, ...args].join(" "))) throw new ReleaseError("Kriya never runs one of your steps.")
    const proof = executionProof({ root, operationClass: "release", writerState })
    if (proof.state !== "pass") throw new ReleaseError(proof.reason)
    return run(file, args, root)
  },
})

/** Notes what a step's check needs from now, before the person acts */
export async function prepareStep(root, id, tools) {
  const step = personSteps(root).find((s) => s.id === id)
  if (step) keepStep(root, await prepared(step, reader(root, tools)))
}

/** Runs the read-only checks of the steps that aren't checked yet. @returns the list after it */
export async function checkSteps(root, tools) {
  for (const step of personSteps(root)) {
    const { step: next } = await looked(step, reader(root, tools))
    if (next !== step) keepStep(root, next)
  }
  return personSteps(root)
}

const nth = (root, n) => {
  const list = personSteps(root)
  const step = list.find((s) => s.id === n) ?? list[Number(n) - 1]
  if (!step) throw new ReleaseError("No such step: kriya steps lists them.")
  return step
}
/** The person says a step is done. A check that sees otherwise wins; without one it's on their word. */
export async function sayDone(root, n, tools) {
  const { step, seen } = await looked(nth(root, n), reader(root, tools))
  if (seen === false) throw new ReleaseError(`Not done as far as Kriya can see: ${step.note}. The step stays open.`)
  const done = step.state === "open" ? { ...step, state: "said", doneAt: new Date().toISOString() } : step
  keepStep(root, done)
  return done
}
/** The person doesn't need a step after all */
export function dropStep(root, n) {
  const step = nth(root, n)
  keepSteps(root, (list) => list.filter((s) => s.id !== step.id))
  return step
}
/** A step Kriya did itself with the person's approval (the rollback deploy_production offers) */
export const ranStep = (root, step) => keepStep(root, { ...step, state: "ran", doneAt: new Date().toISOString() })
export { SAID, stateText, waitingText }

/** What the agent is told while steps wait; nothing when none do */
export function openStepsText(root) {
  const list = personSteps(root)
  const open = list.filter((s) => s.state === "open")
  if (!open.length) return ""
  return [
    `The person's own steps for this project, ${waitingText(list)}. Kriya never runs these, and neither do you:`,
    ...open.slice(0, 10).map((s) => `- \`${s.command}\`: it ${s.why}${s.note ? ` (${s.note})` : ""}`),
    `Don't say the work is live, released or finished while one waits: say "${waitingText(list)}" and which. release_status looks again, reading only.`,
  ].join("\n")
}

/* ───────────────────────────── G-DEPLOYED ───────────────────────────── */

export const DEPLOYED_MAX_REQUESTS = 20
const SECURITY = { "content-security-policy": "Content-Security-Policy", "strict-transport-security": "Strict-Transport-Security", "x-content-type-options": "X-Content-Type-Options", "x-frame-options": "X-Frame-Options" }

/**
 * Checks a deployed URL: only its host, GET/HEAD only, no cookies,
 * credentials or body, redirects followed only within the host, at most 20
 * requests. Each route in release.json must answer 2xx (HTML for pages),
 * the home page must contain the marker if one is set, and the headers the
 * project listed must be present. Latency is reported, never gated.
 */
export async function gDeployed(target, release, { fetchImpl = fetch, now = Date.now } = {}) {
  let base
  try {
    base = new URL(target)
  } catch {
    return { id: "G-DEPLOYED", status: "fail", problems: ["not a URL"], requests: 0 }
  }
  if (base.protocol !== "https:" || base.username || base.password) return { id: "G-DEPLOYED", status: "fail", problems: ["only an https URL without credentials is checked"], requests: 0 }
  const host = base.host
  let requests = 0
  const problems = []
  const timings = []
  const get = async (path, method = "GET") => {
    let url = new URL(path, base)
    for (let hop = 0; hop < 5; hop++) {
      if (url.host !== host || url.protocol !== "https:") throw new ReleaseError(`a redirect left ${host}`)
      if (requests >= DEPLOYED_MAX_REQUESTS) throw new ReleaseError(`the ${DEPLOYED_MAX_REQUESTS}-request limit`)
      requests++
      const started = now()
      const res = await fetchImpl(url, { method, redirect: "manual", credentials: "omit", headers: { accept: "text/html,*/*" }, signal: AbortSignal.timeout(15_000) })
      timings.push(now() - started)
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = new URL(res.headers.get("location"), url)
        continue
      }
      return res
    }
    throw new ReleaseError("too many redirects")
  }
  const routes = release?.routes?.length ? release.routes : ["/"]
  try {
    for (const route of routes) {
      const res = await get(route)
      if (res.status < 200 || res.status > 299) problems.push(`${route} answered ${res.status}`)
      else if (!/text\/html|application\/json/.test(res.headers.get("content-type") ?? "")) problems.push(`${route} answered ${res.headers.get("content-type") ?? "no content type"}`)
      if (route === routes[0]) {
        if (release?.marker && !(await res.text()).includes(release.marker)) problems.push(`${route} doesn't contain the marker text`)
        for (const h of release?.headers ?? []) {
          const v = res.headers.get(h)
          if (h === "x-frame-options" && !v && /frame-ancestors/.test(res.headers.get("content-security-policy") ?? "")) continue
          if (!v) problems.push(`the ${SECURITY[h]} header is missing`)
        }
      }
    }
  } catch (error) {
    problems.push(`stopped: ${error?.message ?? error}`)
  }
  const sorted = [...timings].sort((a, b) => a - b)
  return {
    id: "G-DEPLOYED",
    status: problems.length ? "fail" : "pass",
    host,
    requests,
    ...(sorted.length && { medianMs: sorted[Math.floor((sorted.length - 1) / 2)] }),
    ...(problems.length && { problems }),
  }
}
