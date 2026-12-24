import { randomInt, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { redactLine } from "./critic.js"
import { visible } from "./expectations.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { hider, parseSecrets } from "./project-secrets.js"
import { windowsCommand } from "./strict.js"
import { sha256, trust, trustedText, trustFile, untrust } from "./trust.js"
import { autoCheck, confirmedCheck, discoverChecks } from "./verify.js"

// Ready worktrees (Harness 4.0 H4-16): how a copy of this project is made ready to run, so several at once don't share
// a port or a database. The recipe is `.kriya/worktree.json` in the project:
//
//   { "install": "npm ci",                          own node_modules, instead of a link to the project's
//     "prepare": "createdb {db} && npm run migrate", after it; {port}, {port1}…{port9} and {db} are this copy's own
//     "cleanup": "dropdb --if-exists {db}",          when the copy goes, also after a crash
//     "env": ["PG_PASSWORD"],                        names whose values may come from your shell, or the project's .env
//     "set": { "PORT": "{port}", "DATABASE_URL": "postgres://app:{PG_PASSWORD}@localhost/{db}" },
//     "checks": ["npm test"] }                       only when the project's check runs one of these; absent: always
//
// - It runs only while its exact bytes are the ones the person confirmed (`kriya worktree confirm`, src/trust.js).
// - Its commands run in DSH's own shell, able to write in the copy and the temp folder only: what they start (a
//   package's install script, a migration) is the project's code, which an agent may have changed.
// - A value named in `env` is never saved, never in a prompt, and hidden from what the copy's agent reads.
//
// src/swarm.js prepareWorktree is the one caller for swarm, best-of-n, automations and agents.

export const RECIPE_FILE = ".kriya/worktree.json"
export const PORTS = 10
const FIRST = 20_000
const BLOCKS = 1200 // to 31999: below the ports systems hand out themselves (Linux from 32768, macOS and Windows from 49152)
const MAX_BYTES = 16 * 1024
const SETUP_MS = 10 * 60_000
const SHELL_CAP_MS = 10 * 60_000
const CLEANUP_MS = 2 * 60_000
const OUTPUT_CHARS = 1200
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
// These would change Kriya or the shell themselves, not the project
const RESERVED = /^(?:PATH|HOME|USERPROFILE|SHELL|ENV|BASH_ENV|TMPDIR|TEMP|TMP|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED)|(?:HTTPS?|ALL|NO)_PROXY|(?:KRIYA|DSH|GIT|LD|DYLD|NPM_CONFIG)_.*)$/i
const OWN = /^(?:port[1-9]?|db)$/

export class ReadyError extends Error {}

const strings = (value, what, check) => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 40 || !value.every((v) => typeof v === "string" && check(v))) throw new ReadyError(`${RECIPE_FILE}: ${what}`)
  return [...new Set(value)]
}

/** The recipe in `text`, checked; a key Kriya doesn't know is an error, so a typo is never a step left out */
export function parseRecipe(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new ReadyError(`${RECIPE_FILE} isn't valid JSON.`)
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReadyError(`${RECIPE_FILE} must be a JSON object.`)
  const { install, prepare, cleanup, env, set = {}, checks, ...rest } = value
  if (Object.keys(rest).length) throw new ReadyError(`${RECIPE_FILE}: unknown key ${Object.keys(rest).map((k) => JSON.stringify(k)).join(", ")}. It takes install, prepare, cleanup, env, set and checks.`)
  for (const [key, command] of Object.entries({ install, prepare, cleanup })) if (command !== undefined && (typeof command !== "string" || !command.trim() || command.length > 2000)) throw new ReadyError(`${RECIPE_FILE}: ${key} must be a command.`)
  const allowed = (name) => NAME.test(name) && !RESERVED.test(name)
  const names = strings(env, "env lists the names of variables, without their values; PATH, HOME, NODE_OPTIONS and the like can't be among them.", allowed)
  if (!set || typeof set !== "object" || Array.isArray(set)) throw new ReadyError(`${RECIPE_FILE}: set must be an object of names and values.`)
  for (const [name, template] of Object.entries(set)) {
    if (!allowed(name)) throw new ReadyError(`${RECIPE_FILE}: set can't change ${JSON.stringify(name)}.`)
    if (typeof template !== "string" || template.length > 1000) throw new ReadyError(`${RECIPE_FILE}: the value of ${name} must be text.`)
    for (const [, key] of template.matchAll(/\{(\w+)\}/g)) if (!OWN.test(key) && !names.includes(key)) throw new ReadyError(`${RECIPE_FILE}: ${name} uses {${key}}, which is neither {port}, {port1}…{port9}, {db} nor a name in env.`)
    const plain = `${name}=${template.replace(/\{\w+\}/g, "")}`
    if (redactLine(plain) !== plain) throw new ReadyError(`${RECIPE_FILE}: ${name} looks like it holds a secret. Put its name in env and use {NAME} here: this file may be committed.`)
  }
  const recipe = { ...(install && { install }), ...(prepare && { prepare }), ...(cleanup && { cleanup }), env: names, set, ...(checks !== undefined && { checks: strings(checks, "checks lists commands.", (c) => Boolean(c.trim())) }) }
  if (!install && !prepare && !names.length && !Object.keys(set).length) throw new ReadyError(`${RECIPE_FILE} sets nothing up.`)
  return recipe
}

const recipePath = (root) => join(root, ...RECIPE_FILE.split("/"))

/** This project's recipe as it is now: undefined without one, else its text, whether it's confirmed, and the recipe or what is wrong */
export function readRecipe(root, home = kriyaHome()) {
  const path = recipePath(root)
  if (!existsSync(path)) return undefined
  const trusted = trustedText(path, home)
  const text = trusted ?? readFileSync(path, "utf8")
  const found = { text, id: sha256(text).slice(0, 12), confirmed: trusted !== null }
  try {
    if (Buffer.byteLength(text) > MAX_BYTES) throw new ReadyError(`${RECIPE_FILE} is over 16 KB.`)
    return { ...found, recipe: parseRecipe(text) }
  } catch (error) {
    if (!(error instanceof ReadyError)) throw error
    return { ...found, error: error.message }
  }
}

/** The person confirms the recipe they read, by its id: another byte is another recipe */
export function confirmRecipe(root, id, home = kriyaHome()) {
  const found = readRecipe(root, home)
  if (!found) throw new ReadyError(`This project has no ${RECIPE_FILE}.`)
  if (found.error) throw new ReadyError(found.error)
  if (found.id !== id) throw new ReadyError("The recipe isn't the one with that id. Read it again: kriya worktree.")
  if (!trust(recipePath(root), home).startsWith(id)) {
    untrust(recipePath(root), home)
    throw new ReadyError("The recipe changed just now. Read it again: kriya worktree.")
  }
  return found.recipe
}

/**
 * What a copy of this project needs now: `{ recipe }`, or `{ note }` when there is one that doesn't run, or neither.
 * @param {{ home?: string, readOnly?: boolean }} options readOnly: the run changes nothing and runs no check
 */
export function recipeFor(root, { home = kriyaHome(), readOnly = false } = {}) {
  const found = readRecipe(root, home)
  if (!found) return {}
  if (!found.confirmed) return { note: `This project's worktree recipe (${RECIPE_FILE}) isn't confirmed, or changed since, so it didn't run: the copies share the project's ports and database. The person confirms it with kriya worktree.` }
  if (found.error) return { note: `The worktree recipe didn't run: ${found.error}` }
  if (readOnly) return { note: "The worktree recipe didn't run: a Read only run needs no setup." }
  const { recipe } = found
  if (recipe.checks) {
    const check = confirmedCheck(root)?.command ?? autoCheck(discoverChecks(root))?.command
    if (!check || !recipe.checks.some((c) => check.includes(c))) return { note: `The worktree recipe didn't run: the project's check${check ? ` (${check})` : ""} doesn't need it.` }
  }
  if (!shells.length) return { note: "The worktree recipe didn't run: it needs Kriya's own shell, which isn't there in this command." }
  return { recipe }
}

// --- Its commands -----------------------------------------------------------------------------------------------------

// The shells of this process that can confine a command to one folder, newest last
const shells = []
let swept = false

/**
 * Lets recipes run through DSH's shell for as long as `ctx` lives, and cleans up what a crash left behind.
 * @param {any} ctx with `shell`
 */
export function useShell(ctx, { home = kriyaHome(), env = process.env } = {}) {
  const run = async (command, { tree, writable = tree, env: vars, signal, timeoutMs }) => {
    // The copy and the temp folder, whatever the session may do elsewhere
    const policy = ctx.shell.sandboxMode === undefined ? undefined : { mode: "workspace-write", workspaceRoot: writable }
    // DSH caps a command's own limit, so a longer one is ours: aborting stops the same process tree
    const own = timeoutMs > SHELL_CAP_MS ? AbortSignal.timeout(timeoutMs) : undefined
    const spec = ctx.shell.resolve({
      command: windowsCommand(command, { shell: ctx.shell.pwshPath, policy }),
      workdir: tree,
      timeoutMs: own ? SHELL_CAP_MS : timeoutMs,
      ...(own && { onExpiry: "none" }),
      env: vars,
      ...(policy && { sandboxPolicy: policy }),
      ...((signal || own) && { signal: own && signal ? AbortSignal.any([signal, own]) : (own ?? signal) }),
    })
    const { exitCode, timedOut, aborted, stdout, stderr } = await (await ctx.shell.execute(spec)).result()
    const expired = Boolean(own?.aborted) && !signal?.aborted
    return { exitCode, timedOut: timedOut || expired, aborted: aborted && !expired, output: [stdout.text, stderr.text].filter(Boolean).join("\n") }
  }
  ctx.effect(() => {
    shells.push(run)
    return () => void shells.splice(shells.indexOf(run), 1)
  }, "kriya: worktree recipes")
  // A part, a candidate or an automation's child cleans nothing up: the Kriya that started it does
  if (swept || env.KRIYA_SWARM_CHILD === "1" || env.KRIYA_AUTOMATION_CHILD === "1") return
  swept = true
  sweepLeases(home).catch((error) => process.stderr.write(`kriya: worktree cleanup: ${error.message}\n`))
}

/** The newest of those shells, for other looks that run in a throwaway copy (bisect, the mutation check); or undefined */
export const copyShell = () => shells.at(-1)

const expand = (text, own) => text.replace(/(?<!\$)\{(port[1-9]?|db)\}/g, (_all, key) => own[key])

/** Where a named variable's value is: the person's environment, else the project's own .env */
function valuesOf(root, names, env) {
  const files = [".env.local", ".env"].flatMap((name) => {
    try {
      return parseSecrets(readFileSync(join(root, name), "utf8"), name).filter((p) => !p.line)
    } catch {
      return []
    }
  })
  const values = {}
  const missing = []
  for (const name of names) {
    const value = env[name] || files.find((p) => p.name === name)?.value
    if (value) values[name] = value
    else missing.push(name)
  }
  if (missing.length) throw new ReadyError(`${missing.join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} set in your shell or the project's .env, and the worktree recipe needs ${missing.length === 1 ? "it" : "them"}.`)
  return values
}

/** The variables a lease's copy gets, and which of them hold a value the person named: those are hidden */
function variables({ root, recipe, own }, env) {
  const values = valuesOf(root, recipe.env, env)
  const set = Object.fromEntries(Object.entries(recipe.set).map(([name, template]) => [name, template.replace(/\{(\w+)\}/g, (_all, key) => own[key] ?? values[key])]))
  return { vars: { ...values, ...set }, secret: [...recipe.env, ...Object.keys(set).filter((n) => [...recipe.set[n].matchAll(/\{(\w+)\}/g)].some(([, key]) => recipe.env.includes(key)))] }
}
const pairsOf = (names, vars) => names.filter((n) => vars[n]).flatMap((name) => [{ name, value: vars[name] }, ...parseSecrets(vars[name]).filter((p) => p.name === "password in a URL")])

/** One command of the recipe in the copy; what it printed comes back without the named values */
async function command(lease, step, { env, tree = lease.tree, signal, timeoutMs }) {
  const run = shells.at(-1)
  if (!run) throw new ReadyError("Kriya's shell is gone.")
  const { vars, secret } = variables(lease, env)
  // Package managers keep their caches in the home folder, which the copy can't write
  const cache = join(tmpdir(), `kriya-setup-${lease.own.db}`)
  try {
    const result = await run(expand(lease.recipe[step], lease.own), { tree, signal, timeoutMs, env: { npm_config_cache: join(cache, "npm"), YARN_CACHE_FOLDER: join(cache, "yarn"), PIP_CACHE_DIR: join(cache, "pip"), XDG_CACHE_HOME: cache, ...vars } })
    if (result.exitCode === 0 && !result.timedOut && !result.aborted) return
    const said = hider(pairsOf(secret, vars))(result.output).trim().slice(-OUTPUT_CHARS)
    throw new ReadyError(`The worktree recipe's ${step} ${result.aborted ? "was stopped" : result.timedOut ? `ran over ${timeoutMs / 60_000} minutes` : `failed (exit ${result.exitCode ?? "none"})`}.${said ? `\n${said}` : ""}`)
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
}

// --- One copy's own ports and database name ---------------------------------------------------------------------------

const leaseDir = (home) => join(trustFile(home), "..", "worktrees")
const alive = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

/** Every copy that is set up, or whose cleanup is still to do */
export function listLeases(home = kriyaHome()) {
  let files = []
  try {
    files = readdirSync(leaseDir(home)).filter((f) => /^\d+\.json$/.test(f))
  } catch {
    // None yet
  }
  return files.flatMap((f) => {
    try {
      return [JSON.parse(readFileSync(join(leaseDir(home), f), "utf8"))]
    } catch {
      return []
    }
  })
}
/** The run folders the start-up sweep must leave: their cleanup runs in them first */
export const heldDirs = (home = kriyaHome()) => new Set(listLeases(home).filter((l) => l.recipe?.cleanup && l.dir).map((l) => l.dir))
const leaseFile = (home, lease) => join(leaseDir(home), `${lease.own.port}.json`)
const save = (home, lease) => writeAtomic(leaseFile(home, lease), `${JSON.stringify(lease)}\n`)

/** Whether nothing on this computer listens on the port, on any of the addresses a server would take */
const free = async (port) => {
  for (const host of ["127.0.0.1", "0.0.0.0", "::"]) {
    const ok = await new Promise((done) => {
      const server = createServer()
      server.once("error", (error) => done(["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code)))
      server.listen({ port, host, exclusive: true }, () => server.close(() => done(true)))
    })
    if (!ok) return false
  }
  return true
}
const taken = async (first) => {
  for (let p = first; p < first + PORTS; p++) if (!(await free(p))) return p
  return undefined
}

// The copies this process set up, by folder
const open = new Map()

/** Ports and a database name of its own for one copy. Held in a file, so another Kriya takes others, and a crash is found */
export async function openLease({ root, tree, dir, recipe, home = kriyaHome(), env = process.env, from = randomInt(BLOCKS) }) {
  mkdirSync(leaseDir(home), { recursive: true, mode: 0o700 })
  const slug = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20) || "project"
  const db = `kriya_${slug}_${randomUUID().slice(0, 8)}`
  // From a random block: a Kriya with another home folder on this computer can't see these leases
  for (let i = 0; i < BLOCKS; i++) {
    const port = FIRST + ((from + i) % BLOCKS) * PORTS
    const own = { port, db, ...Object.fromEntries(Array.from({ length: PORTS - 1 }, (_, i) => [`port${i + 1}`, port + i + 1])) }
    const lease = { pid: process.pid, at: new Date().toISOString(), root, tree, dir, own, recipe }
    try {
      writeFileSync(leaseFile(home, lease), `${JSON.stringify(lease)}\n`, { mode: 0o600, flag: "wx" })
    } catch (error) {
      if (error.code === "EEXIST") continue
      throw error
    }
    if ((await taken(port)) !== undefined) {
      rmSync(leaseFile(home, lease), { force: true })
      continue
    }
    try {
      const { vars, secret } = variables(lease, env)
      open.set(tree, { lease, home, env })
      return { lease, vars, secret }
    } catch (error) {
      rmSync(leaseFile(home, lease), { force: true })
      throw error
    }
  }
  throw new ReadyError("No ports are left for another copy. See kriya worktree for the ones that are held.")
}

export const setUpStep = (lease, step, { env, signal }) => command(lease, step, { env, signal, timeoutMs: SETUP_MS })

/** Runs a lease's cleanup and gives its ports back, or keeps the lease and says why */
async function settle(home, lease, { env, tree }) {
  let note
  if (lease.recipe.cleanup) await command(lease, "cleanup", { env, tree, timeoutMs: CLEANUP_MS }).catch((error) => (note = error.message))
  for (let tries = 0; !note && tries < 5; tries++) {
    const port = await taken(lease.own.port)
    if (port === undefined) break
    if (tries < 4) await new Promise((go) => setTimeout(go, 300))
    else note = `Something this copy started may still be running: port ${port} is in use.`
  }
  if (!note) rmSync(leaseFile(home, lease), { force: true })
  // Tried again when Kriya next starts, from an empty folder: this one goes now
  else save(home, { ...lease, pid: null, dir: null, tree: null, note })
  return note
}

/** Before a copy goes: its cleanup. Never throws; does nothing for a copy that wasn't set up */
export async function closeLease(tree) {
  const mine = open.get(tree)
  if (!mine) return
  open.delete(tree)
  const note = await settle(mine.home, mine.lease, { env: mine.env, tree }).catch((error) => error.message)
  if (note) process.stderr.write(`kriya: a worktree of ${mine.lease.root} wasn't cleaned up; Kriya tries again at its next start (kriya worktree shows it). ${note}\n`)
}

/** The copies whose Kriya is gone: cleaned up now, then their folders. @returns the leases still held */
export async function sweepLeases(home = kriyaHome(), env = process.env) {
  for (const lease of listLeases(home)) {
    if (alive(lease.pid)) continue
    // Two Kriyas starting at once: the rename is won by one
    const file = leaseFile(home, lease)
    const mine = `${file}.${process.pid}`
    try {
      renameSync(file, mine)
      writeFileSync(file, `${JSON.stringify({ ...lease, pid: process.pid })}\n`, { mode: 0o600, flag: "wx" })
    } catch {
      continue
    } finally {
      rmSync(mine, { force: true })
    }
    const empty = lease.tree && existsSync(lease.tree) ? undefined : mkdtempSync(join(tmpdir(), "kriya-cleanup-"))
    try {
      await settle(home, lease, { env, tree: empty ?? lease.tree })
    } catch (error) {
      save(home, { ...lease, pid: null, dir: null, tree: null, note: error.message })
    } finally {
      if (empty) rmSync(empty, { recursive: true, force: true })
    }
  }
  const { sweepRunDirs } = await import("./swarm.js")
  await sweepRunDirs(home)
  return listLeases(home).filter((l) => !alive(l.pid))
}

/** The person cleaned up by hand: the lease is let go */
export function forgetLease(port, home = kriyaHome()) {
  const lease = listLeases(home).find((l) => String(l.own?.port) === String(port))
  if (!lease) throw new ReadyError(`No copy holds port ${visible(String(port))}: see kriya worktree.`)
  if (alive(lease.pid)) throw new ReadyError("That copy is in use now.")
  rmSync(leaseFile(home, lease), { force: true })
  return lease
}

// --- Inside the copy --------------------------------------------------------------------------------------------------

/** The environment of the agent in a copy. DSH's shell drops names like API_KEY, so the names go along for the project's check */
export const childEnv = (env, { vars, secret }) => ({ ...env, ...vars, KRIYA_WORKTREE_ENV: Object.keys(vars).join(","), KRIYA_WORKTREE_SECRETS: secret.join(",") })

const listed = (env, key) => String(env[key] ?? "").split(",").filter((n) => NAME.test(n) && !RESERVED.test(n) && env[n] !== undefined)
/** What the project's own check gets by name in a set-up copy; undefined anywhere else */
export function checkEnv(env = process.env) {
  const names = listed(env, "KRIYA_WORKTREE_ENV")
  return names.length ? Object.fromEntries(names.map((n) => [n, env[n]])) : undefined
}
/** The values the recipe passed by name, for plugins/keyguard to hide */
export const passedSecrets = (env = process.env) => pairsOf(listed(env, "KRIYA_WORKTREE_SECRETS"), env)

/** What the agent in the copy is told: names, ports and the database name, never a value */
export function readyWords({ own }, vars) {
  const names = Object.keys(vars)
  return `\n\nThis copy of the project was set up for you: ports ${own.port} to ${own.port + PORTS - 1} and the database name ${own.db} are its own, and other copies run beside it.${names.length ? ` The project's check runs with ${names.join(", ")} set for this copy.` : ""} Start nothing on another port or database.`
}
