import { execFile, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"

import { executionProof, writerAt } from "./execution-proof.js"
import { readNever } from "./never-send.js"
import { gitEnv, PACKAGE_ROOT } from "./paths.js"

// The one place Kriya starts Git (Harness 4.x F4-01, HXD-31; tests/hx-r4-next1-git.test.js holds every other file to
// it). An agent's sandboxed shell can write the project's .git/config, and Git starts the programs named there
// (core.fsmonitor, hooks, filters, ssh, signing…): outside the sandbox when it is Kriya that runs Git.
//
// - The settings are read first, with where each is from (reading them starts nothing). A program named by the
//   repository, by a file it includes or by a submodule is replaced by the person's own setting, else by Git's default
//   or by nothing. So Git LFS from `git lfs install` works, and a filter the project brings doesn't.
// - The replacements travel in GIT_CONFIG_PARAMETERS, as `git -c` passes them on: they beat every file and reach the
//   Git that Git itself starts in a submodule, and the one `gh` or a deploy CLI starts.
// - No hook runs, except the ones a person was shown and approved (hooksOf).
// shortcut: a process still running in the sandbox can change the settings between the look and the call. What has a
// fixed name (fsmonitor, hooks, ssh, signing) is always replaced, so that race is only open for a filter's or a
// credential helper's name; closing it needs a Git that can ignore the repository's settings.

// A folder that can't exist, whatever anyone writes: it would lie inside a file
const NO_HOOKS = join(PACKAGE_ROOT, "package.json", "none")
const ALWAYS = [
  ["core.fsmonitor", "false"],
  ["protocol.ext.allow", "never"],
  ["diff.submodule", "short"],
  // Kriya never starts Git's housekeeping, which has a hook of its own
  ["gc.auto", "0"],
  ["maintenance.auto", "false"],
]
// Settings that name a program, as `git config --list` spells them, and what stands there when the person's own
// settings have nothing: Git's default, or something that does nothing
const PROGRAMS = [
  [/^filter\..*\.(clean|smudge|process)$/s, ""],
  [/^filter\..*\.required$/s, "false"],
  [/^diff\.(.*\.)?(command|textconv|external)$/s, "true"],
  [/^merge\..*\.driver$/s, "false"],
  [/^remote\..*\.vcs$/s, ""],
  [/^submodule\..*\.update$/s, "none"],
  [/^trailer\..*\.(cmd|command)$/s, "true"],
  [/^core\.alternaterefscommand$/, "true"],
  [/^gpg\.ssh\.defaultkeycommand$/, ""],
  // Git LFS reads programs of its own from the same file
  [/^lfs\.extension\..*\.(clean|smudge)$/s, "false"],
  [/^lfs\.customtransfer\..*\.path$/s, "false"],
  [/^lfs\.(.*\.)?standalonetransferagent$/s, ""],
]
// Of these Git takes the first it reads, the project's before anything said later, so they can't be replaced: with one
// of them there, every way to a remote is closed
const FIRST = /^(?:core\.gitproxy|remote\..*\.(?:uploadpack|receivepack))$/s
const TRANSPORTS = ["file", "git", "ssh", "http", "https"]
const REMOTE = new Set(["fetch", "push", "ls-remote", "pull", "clone"])
const TRUSTED = new Set(["system", "global", "command"])
// These read no file's content, no index and no remote, so what the settings name plays no part
const PLAIN = new Set(["rev-parse", "config", "symbolic-ref", "merge-base", "check-ignore", "check-ref-format", "init"])
// These never look inside a submodule
const FLAT = new Set(["show", "log", "ls-files", "ls-tree", "cat-file", "hash-object", "diff-tree", "update-ref", "for-each-ref", "write-tree", "commit-tree", "update-index", "check-attr", "branch", "remote", "ls-remote", "show-ref"])
const DIFFS = new Set(["diff", "log", "show", "diff-tree", "diff-index", "diff-files"])
const WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"])

/** Git's command among its arguments, and the options before it that say which repository */
function read(args, cwd) {
  let at = 0
  const where = []
  while (at < args.length && args[at].startsWith("-")) {
    const option = args[at]
    const value = WITH_VALUE.has(option) ? args[++at] : undefined
    if (option === "-C") cwd = resolve(cwd, value)
    else if (/^--(git-dir|work-tree)\b/.test(option)) where.push(option, ...(value === undefined ? [] : [value]))
    at++
  }
  return { at, command: args[at], where, cwd }
}

const quoted = (text) => `'${String(text).replace(/['!]/g, (c) => `'\\${c}'`)}'`
/** The environment with these settings on top. A name with "=" needs the newer spelling: an older Git then refuses to run */
function withSettings(env, pins) {
  const said = pins.map(([key, value]) => (key.includes("=") ? `${quoted(key)}=${quoted(value)}` : quoted(`${key}=${value}`)))
  return { ...env, GIT_CONFIG_PARAMETERS: [env.GIT_CONFIG_PARAMETERS, ...said].filter(Boolean).join(" ") }
}

class Failed extends Error {
  constructor(result) {
    super(result.stderr)
    this.result = result
  }
}

/** Every setting in force in a folder, in Git's order: { key, value, own }; own: the person's, not the project's */
function* settings(where, cwd, env) {
  const list = (...more) => ({ args: [...where, "config", "--list", ...more, "-z"], cwd, env })
  let r = yield list("--show-scope")
  // Before Git 2.26 nothing says where a setting is from: then none is the person's
  const scoped = r.code !== 129
  if (!scoped) r = yield list()
  if (r.code !== 0) throw new Failed(r)
  const parts = r.stdout.split("\0").slice(0, -1)
  const found = []
  for (let i = 0; i < parts.length; i++) {
    const own = scoped && TRUSTED.has(parts[i++])
    const end = parts[i].indexOf("\n")
    found.push({ key: end < 0 ? parts[i] : parts[i].slice(0, end), value: end < 0 ? "" : parts[i].slice(end + 1), own })
  }
  return found
}

/** The submodules Git may look into, at any depth, and what their own settings hold */
function* below(where, cwd, env, seen = new Set()) {
  const r = yield { args: [...where, "ls-files", "-s", "-z", "--", ":/"], cwd, env: withSettings(env, ALWAYS) }
  const found = []
  if (r.code !== 0) return found
  for (const entry of r.stdout.split("\0")) {
    if (!entry.startsWith("160000 ")) continue
    const dir = resolve(cwd, entry.slice(entry.indexOf("\t") + 1))
    if (seen.has(dir) || !existsSync(join(dir, ".git"))) continue
    seen.add(dir)
    const { GIT_INDEX_FILE: _index, ...rest } = env
    found.push(...(yield* settings([], dir, rest)), ...(yield* below([], dir, rest, seen)))
  }
  return found
}

/** What to set so that Git starts only the person's own programs. `command` undefined: any command may follow */
function* pinsFor({ command, where, cwd, env, hooks }) {
  const pins = [...ALWAYS, ["core.hooksPath", hooks?.dir ?? NO_HOOKS]]
  if (PLAIN.has(command)) return pins
  const all = yield* settings(where, cwd, env)
  if (!FLAT.has(command)) all.push(...(yield* below(where, cwd, env)))
  const mine = all.filter((s) => s.own)
  const own = (...keys) => mine.findLast((s) => keys.includes(s.key))?.value
  const theirs = all.filter((s) => !s.own)

  // GIT_SSH and SSH_ASKPASS count after these two settings, so they are what is left without them
  pins.push(["core.sshCommand", own("core.sshcommand") ?? (env.GIT_SSH ? quoted(env.GIT_SSH) : "ssh")], ["core.askPass", own("core.askpass") ?? env.SSH_ASKPASS ?? ""])
  const gpg = own("gpg.program", "gpg.openpgp.program") ?? "gpg"
  pins.push(["gpg.program", gpg], ["gpg.openpgp.program", gpg], ["gpg.x509.program", own("gpg.x509.program") ?? "gpgsm"], ["gpg.ssh.program", own("gpg.ssh.program") ?? "ssh-keygen"])

  for (const key of new Set(theirs.map((s) => s.key))) {
    const row = PROGRAMS.find(([name]) => name.test(key))
    if (row) pins.push([key, own(key) ?? row[1]])
  }
  const first = theirs.find((s) => FIRST.test(s.key))
  if (first && REMOTE.has(command)) throw new Failed({ code: 128, stderr: `This repository's own settings name a program for its remote (${first.key}), and Kriya doesn't start programs a repository names. To go on without it: git config --unset-all ${first.key}`, missing: false })
  if (first) pins.push(...TRANSPORTS.map((name) => [`protocol.${name}.allow`, "never"]))
  // A list: emptied, then the person's own again
  const helper = /^credential\.(.*\.)?helper$/s
  if (theirs.some((s) => helper.test(s.key))) pins.push(["credential.helper", ""], ...mine.filter((s) => helper.test(s.key)).map((s) => [s.key, s.value]))
  for (const name of new Set(all.flatMap((s) => /^hook\.(.*)\.(?:command|event)$/s.exec(s.key)?.[1] ?? []))) if (!hooks?.names.includes(name)) pins.push([`hook.${name}.enabled`, "false"])
  return pins
}

const LISTING = { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 60_000 }
const empty = (encoding) => (encoding === "buffer" ? Buffer.alloc(0) : "")

const start = ({ args, cwd, env, input, ...limits }) =>
  new Promise((done) => {
    const { encoding } = limits
    const child = execFile("git", args, { cwd, env, windowsHide: true, ...limits }, (error, stdout, stderr) =>
      done({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: stdout ?? empty(encoding), stderr: String(stderr ?? "") || (typeof error?.code === "number" ? "" : (error?.message ?? "")), missing: error?.code === "ENOENT", error })
    )
    // A git that ends early closes the pipe; its exit code says why
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
  })
function startSync({ args, cwd, env, input, ...limits }) {
  // As bytes: Node reads a text's input in the output's encoding, and "buffer" is none
  const r = spawnSync("git", args, { cwd, env, windowsHide: true, input: typeof input === "string" ? Buffer.from(input) : input, ...limits })
  return { code: r.error ? 1 : (r.status ?? 1), stdout: r.stdout ?? empty(limits.encoding), stderr: String(r.stderr ?? "") || r.error?.message || "", missing: r.error?.code === "ENOENT", error: r.error }
}

// The same steps, waiting or not
async function drive(steps) {
  let next = steps.next()
  while (!next.done) next = steps.next(await start({ ...LISTING, ...next.value }))
  return next.value
}
function driveSync(steps) {
  let next = steps.next()
  while (!next.done) next = steps.next(startSync({ ...LISTING, ...next.value }))
  return next.value
}

// Read-only object/history lookups also serve never-send itself. Commands
// that can start a filter or credential helper cannot use that exception.
const OBJECT_READS = new Set(["log","ls-tree","ls-files","cat-file","show-ref","for-each-ref"])
function ensureIsolated(cwd, writerState, command) {
  if (writerState === undefined && !writerAt(cwd) && (OBJECT_READS.has(command) || !readNever().length)) return
  const proof = executionProof({ root: cwd, operationClass: "git", writerState })
  if (proof.state !== "pass") throw new Failed({ code: 128, stderr: proof.reason, missing: false, proof })
}

function* prepared(args, { cwd = process.cwd(), env: more, base, hooks, writerState, encoding = "utf8", maxBuffer = 64 * 1024 * 1024, ...rest }) {
  const env = gitEnv(more, base)
  const said = read(args, cwd)
  if (!PLAIN.has(said.command)) ensureIsolated(said.cwd, writerState, said.command)
  const pins = said.command === undefined ? ALWAYS : yield* pinsFor({ ...said, env, hooks })
  if (!PLAIN.has(said.command)) ensureIsolated(said.cwd, writerState, said.command)
  const at = said.at + 1
  // Kriya reads text: no external diff and no conversion, whoever set it
  const full = DIFFS.has(said.command) ? [...args.slice(0, at), "--no-ext-diff", "--no-textconv", ...args.slice(at)] : args
  return { args: full, cwd, env: withSettings(env, pins), encoding, maxBuffer, ...rest }
}
/** A look at the settings that failed is the call's own answer: Git never runs on settings Kriya couldn't read */
function refused(error, encoding) {
  if (!(error instanceof Failed)) throw error
  return { ...error.result, stdout: empty(encoding), error: error.result.error ?? error }
}

/**
 * Runs Git. Never throws for what Git says. `stderr` is Git's own words (none is an answer too: `check-ignore`), or why
 * it didn't run to its end.
 * @param {string[]} args
 * @param {{ cwd?: string, env?: object, base?: object, input?: string | Buffer, hooks?: Awaited<ReturnType<typeof hooksOf>>, encoding?: string, timeout?: number, maxBuffer?: number }} [options]
 *   env: added to the environment; base: the environment, Kriya's own by default; hooks: the ones the person approved
 * @returns {Promise<{ code: number, stdout: string | Buffer, stderr: string, missing: boolean, error?: Error }>}
 */
export async function git(args, options = {}) {
  try {
    return await start(await drive(prepared(args, options)))
  } catch (error) {
    return refused(error, options.encoding)
  }
}
/** The same, waiting for it */
export function gitSync(args, options = {}) {
  try {
    return startSync(driveSync(prepared(args, options)))
  } catch (error) {
    return refused(error, options.encoding)
  }
}

/** The environment for a program that starts Git itself in `cwd` (gh, a deploy CLI, Semgrep) */
export async function toolEnv(cwd = process.cwd(), base = process.env) {
  ensureIsolated(cwd)
  const env = gitEnv({}, base)
  try {
    return withSettings(env, await drive(pinsFor({ where: [], cwd, env })))
  } catch (error) {
    if (!(error instanceof Failed)) throw error
    // No Git to start, or none that reads these settings
    return withSettings(env, [...ALWAYS, ["core.hooksPath", NO_HOOKS]])
  }
}

/* ───────────────── what the person is asked before Git writes ───────────────── */

const EVENTS = {
  commit: ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction", "post-index-change"],
  push: ["pre-push", "reference-transaction"],
  switch: ["post-checkout", "reference-transaction", "post-index-change"],
}
const runs = (file) => {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The hooks Git will start for this command, for the question the person answers.
 * @param {"commit" | "push" | "switch"} command
 * @returns {Promise<{ list: { event: string, what: string }[], dir?: string, names: string[], digest: string }>}
 *   list: what to show; the rest is what `git(…, { hooks })` needs
 */
export async function hooksOf(command, cwd) {
  const env = gitEnv()
  const list = []
  const names = []
  const digest = createHash("sha256")
  const at = await start({ ...LISTING, args: ["rev-parse", "--show-toplevel", "--git-path", "hooks"], cwd, env })
  const [top, path] = at.stdout.split(/\r?\n/)
  if (at.code !== 0 || !path) return { list, names, digest: "" }
  // Git starts a hook from the top folder, and reads a relative core.hooksPath from there
  const dir = isAbsolute(path) ? path : [resolve(top, path), resolve(cwd, path)].find(existsSync) ?? resolve(top, path)
  for (const event of EVENTS[command]) {
    const file = join(dir, event)
    if (!runs(file)) continue
    // Husky's wrapper only starts the file of the same name one folder up, which is the one people know
    const behind = basename(dir) === "_" ? join(dirname(dir), event) : undefined
    const shown = behind && existsSync(behind) ? behind : file
    const near = relative(top, shown)
    list.push({ event, what: near.startsWith("..") || isAbsolute(near) ? shown : near.replaceAll("\\", "/") })
    for (const f of new Set([file, shown])) digest.update(`${f}\0`).update(readFileSync(f)).update("\0")
  }
  const all = await drive(settings([], cwd, env))
  for (const name of new Set(all.flatMap((s) => /^hook\.(.*)\.event$/s.exec(s.key)?.[1] ?? []))) {
    const said = (what) => all.filter((s) => s.key === `hook.${name}.${what}`).map((s) => s.value)
    const events = said("event").slice(said("event").lastIndexOf("") + 1).filter((e) => EVENTS[command].includes(e))
    const what = said("command").at(-1)
    if (!events.length || !what || /^(false|no|off|0)$/i.test(said("enabled").at(-1) ?? "")) continue
    names.push(name)
    for (const event of events) list.push({ event, what })
    digest.update(`${name}\0${events}\0${what}\0`)
  }
  return { list, names, ...(list.length && { dir }), digest: digest.digest("hex") }
}
/** The question's last lines, or "" when Git starts no hook */
export const hooksText = ({ list }) => (list.length ? `\n\nGit also starts these hooks, outside the sandbox:\n${list.map((h) => `- ${h.event}: ${h.what}`).join("\n")}` : "")

/**
 * The first of these files that goes through a filter only the project's settings define. Kriya doesn't start that
 * filter, so committing the file would store something else than the person's own Git does.
 */
export async function filteredByProject(cwd, paths) {
  if (!paths.length) return undefined
  const all = await drive(settings([], cwd, gitEnv()))
  const defined = (name, own) => all.some((s) => s.own === own && s.value && (s.key === `filter.${name}.clean` || s.key === `filter.${name}.process`))
  const said = await git(["check-attr", "-z", "--stdin", "filter"], { cwd, input: `${paths.join("\0")}\0` })
  const parts = said.stdout.split("\0")
  for (let i = 0; i + 2 < parts.length; i += 3) if (defined(parts[i + 2], false) && !defined(parts[i + 2], true)) return { path: parts[i], filter: parts[i + 2] }
  return undefined
}
export const filterText = ({ path, filter }) =>
  `${path} goes through the "${filter}" filter, which only this repository's own settings define. Kriya doesn't start programs a repository names, and without it the commit would hold something else. The person can define it in their own Git settings (for Git LFS: git lfs install), or commit the file themselves.`
