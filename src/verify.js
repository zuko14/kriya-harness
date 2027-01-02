import { tmpdir } from "node:os"
import { createHash, randomUUID } from "node:crypto"
import { cpSync, mkdtempSync, existsSync, lstatSync, realpathSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync, readdirSync } from "node:fs"
import { isAbsolute, dirname, join, relative, sep } from "node:path"

import { approveRuntime, missingManager, runBound, runtimeCurrent } from "./check-runtime.js"
import { checkpoint } from "./checkpoints.js"
import { causalCheck, classify, signature } from "./failure.js"
import { failingTests, flake, flakyText } from "./flaky.js"
import { git as runGit } from "./git.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { passingTests } from "./test-shape.js"
import { noteFailure } from "./rules.js"
import { blastRadius, importGraph, targetedTests } from "./recon.js"
import { hasBoundaryTest, newSurface, reviewDiff, sentinel } from "./sentinel.js"
import { canonicalPath, projectRoot, safeRealpath } from "./skill-switches.js"
import { isSource, ladder, saysNothing, silencers, weakenedTest } from "./strict.js"
import { isTest, COLLECTS, testLines } from "./test-files.js"
import { projectKey } from "./runrecord.js"

// The Kriya loop's verify step (H14a, docs/kriya-harness/KRIYA_LOOP.md in
// the Kriya repository). "Passed" comes only from the exit code of the
// project's own check, run by the harness, never from what the model says.
//
// - discoverChecks: commands the project already defines (package.json
//   scripts, Makefile targets, cargo, go, pytest…). Only suggestions.
// - The confirmed check: the one command the person chose for a project
//   (`kriya verify use`), kept in ~/.kriya/verify.json by project root. No
//   tool can set it: the agent runs it, the person picks it.
// - Progress: every verify run per session and step, in
//   ~/.kriya/progress/<project>/<session>.json and a readable .md beside
//   it; never inside the project, so Read only stays read-only.
// - The verdict, computed from those runs: verified, failed, blocked at a
//   step, or not checked.

export const MAX_ATTEMPTS = 4 // the first try and 3 fixes (KRIYA_LOOP.md §1, (5))
export const OUTPUT_LIMIT = 4000
// What a failed run keeps of its output (loop guard), so a resumed step's next builder still sees it
const KEPT_OUTPUT = 2500
const COMMAND_LIMIT = 500

export class VerifyError extends Error {}

/* ───────────────────────────── discovery ───────────────────────────── */

const read = (file) => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

export function packageManager(dir) {
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm"
  if (existsSync(join(dir, "yarn.lock"))) return "yarn"
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) return "bun"
  return "npm"
}

const runScript = (pm, script) =>
  pm === "npm" ? (script === "test" ? "npm test" : `npm run ${script}`) : pm === "yarn" ? `yarn ${script}` : `${pm} run ${script}`

// npm init's placeholder isn't a check
const PLACEHOLDER = /no test specified/

/**
 * The checks a project already defines, best first. Suggestions only: none
 * runs until the person confirms it.
 * @param {string} cwd
 * @returns {Array<{ command: string, source: string }>}
 */
export function discoverChecks(cwd) {
  const root = projectRoot(cwd)
  const here = checksIn(root)
  if (here.length) return here
  // A workspace holding its projects in subfolders (e.g. benchmarks/<app>):
  // each one's checks, run from the workspace with `cd <folder> && …`
  const found = []
  for (const rel of projectFolders(root)) for (const c of checksIn(join(root, rel))) found.push({ command: `cd ${rel} && ${c.command}`, source: `${rel}/${c.source}` })
  return found
}

// Folders never searched for projects: dependencies, build output, caches, VCS
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "target", "coverage", "vendor", "venv", "__pycache__"])
const SAFE_REL = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/
const PROJECT_FILES = ["package.json", "Makefile", "makefile", "Cargo.toml", "go.mod", "pyproject.toml", "pytest.ini", "deno.json", "deno.jsonc", "gradlew", "mvnw", "pom.xml", "build.gradle", "build.gradle.kts", "phpunit.xml", "phpunit.xml.dist", "composer.json", ".rspec", "Gemfile"]
const dotnetProject = (dir) => {
  try {
    return readdirSync(dir).some((name) => /\.(sln|slnx|csproj|fsproj)$/i.test(name))
  } catch {
    return false
  }
}

/** Subfolders (one or two levels down, at most 5) that hold a project, as safe relative paths */
export function projectFolders(root, limit = 5) {
  const out = []
  const list = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !SKIP_DIRS.has(d.name))
        .map((d) => d.name)
        .sort()
    } catch {
      return []
    }
  }
  const isProject = (dir) => PROJECT_FILES.some((f) => existsSync(join(dir, f))) || dotnetProject(dir)
  for (const a of list(root)) {
    if (out.length >= limit) break
    if (isProject(join(root, a))) {
      if (SAFE_REL.test(a)) out.push(a)
      continue
    }
    for (const b of list(join(root, a))) {
      if (out.length >= limit) break
      const rel = `${a}/${b}`
      if (SAFE_REL.test(rel) && isProject(join(root, rel))) out.push(rel)
    }
  }
  return out
}

/** The checks one folder's project defines, best first */
function checksIn(dir) {
  const found = []
  const add = (command, source) => {
    if (!found.some((c) => c.command === command)) found.push({ command, source })
  }

  const pkg = read(join(dir, "package.json"))
  if (pkg) {
    let scripts = {}
    try {
      scripts = JSON.parse(pkg).scripts ?? {}
    } catch {
      // Unreadable package.json: nothing to suggest from it
    }
    const pm = packageManager(dir)
    for (const name of ["check", "test", "typecheck", "lint", "build"])
      if (typeof scripts[name] === "string" && !PLACEHOLDER.test(scripts[name])) add(runScript(pm, name), `package.json script "${name}"`)
  }
  const makefile = read(join(dir, "Makefile")) ?? read(join(dir, "makefile"))
  if (makefile) for (const target of ["check", "test"]) if (new RegExp(`^${target}\\s*:`, "m").test(makefile)) add(`make ${target}`, `Makefile target "${target}"`)
  if (existsSync(join(dir, "Cargo.toml"))) add("cargo test", "Cargo.toml")
  if (existsSync(join(dir, "go.mod"))) add("go test ./...", "go.mod")
  const pyproject = read(join(dir, "pyproject.toml")) ?? ""
  if (/pytest/.test(pyproject) || existsSync(join(dir, "pytest.ini")) || /pytest/.test(read(join(dir, "tox.ini")) ?? "") || /pytest/.test(read(join(dir, "setup.cfg")) ?? ""))
    add("python -m pytest", "pytest configuration")
  const deno = read(join(dir, "deno.json")) ?? read(join(dir, "deno.jsonc"))
  if (deno && /"test"\s*:/.test(deno)) add("deno task test", "deno.json task \"test\"")
  if (existsSync(join(dir, "gradlew"))) add("./gradlew test", "Gradle wrapper")
  else if (existsSync(join(dir, "mvnw"))) add("./mvnw -q test", "Maven wrapper")
  else if (existsSync(join(dir, "pom.xml"))) add("mvn -q test", "pom.xml")
  else if (existsSync(join(dir, "build.gradle")) || existsSync(join(dir, "build.gradle.kts"))) add("gradle test", "build.gradle")
  if (dotnetProject(dir)) add("dotnet test", ".NET project")
  if (existsSync(join(dir, "phpunit.xml")) || existsSync(join(dir, "phpunit.xml.dist")) || /"phpunit\/phpunit"/.test(read(join(dir, "composer.json")) ?? "")) add("php vendor/bin/phpunit", "PHPUnit configuration")
  if (existsSync(join(dir, ".rspec")) || /^[ \t]*gem\s+["']rspec/m.test(read(join(dir, "Gemfile")) ?? "")) add("bundle exec rspec", "RSpec configuration")
  return found
}

/* ─────────────────────────── the confirmed check ──────────────────────── */

export const checksFile = () => join(kriyaHome(), "verify.json")

function readChecks() {
  try {
    const raw = JSON.parse(readFileSync(checksFile(), "utf8"))
    return raw && typeof raw.projects === "object" ? raw.projects : {}
  } catch {
    return {}
  }
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * The person's confirmed check for the project `cwd` is in, if any. A check
 * in KRIYA_VERIFY_CHECK (set in the person's own shell, e.g. by a benchmark
 * run) wins unless the owner designated a runtime-bound check.
 */
export function confirmedCheck(cwd, { discover = true } = {}) {
  const root = projectRoot(cwd)
  const projects = readChecks()
  const entry = projects[root]
  if (entry?.runtime) return { ...entry, root }
  const fromEnv = (process.env.KRIYA_VERIFY_CHECK ?? "").trim()
  if (fromEnv && fromEnv.length <= COMMAND_LIMIT && !/[\r\n]/.test(fromEnv)) return { root, command: fromEnv, source: "KRIYA_VERIFY_CHECK" }
  if (entry && typeof entry.command === "string") return { root, ...entry }
  if (!discover || process.env.KRIYA_AUTO_CHECK !== "on") return undefined
  // Auto-check (switch auto-check; on in Standalone, owner 2026-12-05: "Not checked" on every step of a
  // finished task): with no check of the person's, Kriya picks one by code from the project's own files
  // and keeps it, so later edits can't swap it. The person's choice (Proof tab, kriya verify use) replaces it.
  const auto = autoCheck(discoverChecks(root))
  if (!auto) return undefined
  projects[root] = { command: auto.command, source: auto.source, auto: true, revision: randomUUID(), confirmedAt: new Date().toISOString() }
  try {
    writeJson(checksFile(), { version: 1, projects })
  } catch {
    // Unsaved: chosen again next time, the same way
  }
  return { root, ...projects[root] }
}

// Package scripts that together prove the work, in the order to run them; build is left out (slow, and a
// passing typecheck and test cover what it would catch first)
const AUTO_SCRIPTS = ["typecheck", "lint", "test"]

/**
 * The check Kriya picks when the person hasn't: the project's "check" script alone, else its typecheck,
 * lint and test scripts together, else the first check found (make, cargo, go, pytest…).
 * @param {Array<{ command: string, source: string }>} found discoverChecks' result
 */
export function autoCheck(found) {
  if (!found.length) return undefined
  const named = (name) => found.find((c) => c.source.endsWith(`script "${name}"`))
  const whole = named("check")
  if (whole) return { command: whole.command, source: "chosen by Kriya: the project's check script" }
  const parts = AUTO_SCRIPTS.map(named).filter(Boolean)
  if (parts.length) return { command: parts.map((c) => c.command).join(" && "), source: `chosen by Kriya: the project's ${parts.map((c) => c.source.match(/"(\w+)"/)?.[1]).join(", ")} scripts` }
  return { command: found[0].command, source: `chosen by Kriya: ${found[0].source}` }
}

/** A check's command as it would be saved, or why it can't be one */
export function checkCommand(command) {
  const text = typeof command === "string" ? command.trim() : ""
  if (!text) throw new VerifyError("Which command? kriya verify use <number> or kriya verify use \"<command>\"")
  if (text.length > COMMAND_LIMIT || /[\r\n]/.test(text)) throw new VerifyError(`A check is one line of at most ${COMMAND_LIMIT} characters.`)
  return text
}

/**
 * The person confirms the project's check: in the CLI, the Progress tab, or answering the harness's own question. No tool calls this.
 * @param {string} cwd
 * @param {string} command
 */
export function confirmCheck(cwd, command, now = () => new Date(), extra = {}) {
  const text = checkCommand(command)
  const root = projectRoot(cwd)
  const projects = readChecks()
  projects[root] = { command: text, ...extra, ...(extra.runtime && { runtime: approveRuntime(root, extra.runtime) }), revision: randomUUID(), confirmedAt: now().toISOString() }
  writeJson(checksFile(), { version: 1, projects })
  return { root, command: text }
}

/** The person removes the project's check: its runs end "not checked" again. */
export function clearCheck(cwd) {
  const root = projectRoot(cwd)
  const projects = readChecks()
  const had = root in projects
  delete projects[root]
  writeJson(checksFile(), { version: 1, projects })
  return had
}

/* ─────────────────────────── the work's state ─────────────────────────── */

// Harness upgrade U8: a pass belongs to the files it ran on. The working
// tree's fingerprint (HEAD, the changed and untracked paths, and their
// contents) is taken with read-only git commands (no objects written, no
// index refresh), so Read only stays read-only. Outside a repository there
// is none, and a pass stays a pass.
const git = async (cwd, args, input, encoding = "utf8") => {
  const { code, stdout } = await runGit(args, { cwd, encoding, input, env: { GIT_OPTIONAL_LOCKS: "0" } })
  return code === 0 ? stdout : null
}

/** A tree's fingerprint: HEAD, git's status text and the blob ids of what is changed there. Release notes (H4-37) ask it of a commit */
export const fingerprintOf = (head, status, blobs) => createHash("sha256").update(`${head}\0${status}\0${blobs}`).digest("hex").slice(0, 16)

function repositoryExpected(root) {
  try {
    const marker = join(root, ".git")
    const stat = lstatSync(marker, { throwIfNoEntry: false })
    // An empty project boundary directory has no Git metadata.
    return Boolean(stat && (!stat.isDirectory() || readdirSync(marker).length))
  } catch {
    return true
  }
}

/**
 * @returns {Promise<{ fingerprint: string, changed: string[] } | undefined>}
 *   changed: paths that differ from HEAD (staged, unstaged, untracked)
 */
export async function workTree(cwd, base = "HEAD") {
  const status = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"])
  if (status === null) return undefined
  const head = ((await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"])) ?? "no commit").trim()
  const root = ((await git(cwd, ["rev-parse", "--show-toplevel"])) ?? cwd).trim()
  // Harness 2.0 W16: with a plan's base (repository tools on), files committed since it count as changed too
  const committed = base === "HEAD" ? "" : await git(root, ["diff", "--name-only", "-z", "--no-renames", base, "HEAD"])
  if (committed === null) return undefined
  const open = status
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3))
  const changed = [...new Set([...open, ...committed.split("\0").filter(Boolean)])]
  // The fingerprint names HEAD, which holds what was committed: the same work gives the same one whatever the base
  const present = open.filter((rel) => existsSync(join(root, rel)))
  return { fingerprint: fingerprintOf(head, status, await contents(root, present)), changed: changed.sort() }
}

// Files that decide what "passing" means: tests (src/test-files.js) and the checks' own config, here.
// A pass that changed one is still a pass, but the person is told which
const CHECK_FILE = [
  /(^|\/)(?:[tj]sconfig[^/]*\.jsonc?|pnpm-workspace\.yaml|pnpm-lock\.yaml|yarn\.lock|package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|\.npmrc|\.yarnrc\.yml|(?:vite|webpack|babel|rollup)\.config\.[^/]+)$/,
  /(^|\/)(package\.json|Makefile|makefile|pytest\.ini|pyproject\.toml|setup\.cfg|tox\.ini|Cargo\.toml|go\.mod|deno\.jsonc?|conftest\.py)$/,
  /(^|\/)(jest|vitest|playwright|karma|mocha)\.config\.[^/]+$/,
  /(^|\/)\.mocharc[^/]*$/,
]
export const checkFiles = (paths) => paths.filter((p) => isTest(p) || CHECK_FILE.some((re) => re.test(p)))

/**
 * What the changed paths hold now, one line each. git hashes the files; a path it can't hash (a symlinked folder, a
 * nested repository) makes it refuse the whole list, and one constant for every tree let a stale pass stand, so
 * those are read here, and the files too should git still refuse.
 */
async function contents(root, present) {
  const files = []
  const others = []
  for (const rel of present) {
    const path = join(root, rel)
    let isFile = false
    try {
      isFile = statSync(path).isFile()
    } catch {
      // Gone since git listed it
    }
    if (isFile) files.push(rel)
    else if (existsSync(join(path, ".git")) && !lstatSync(path).isSymbolicLink()) others.push(`${rel}\0${(await workTree(path))?.fingerprint}`)
    else others.push(`${rel}\0${linkOf(path)}`)
  }
  const hashed = files.length ? await git(root, ["hash-object", "--stdin-paths"], files.join("\n") + "\n") : ""
  return [hashed ?? files.map((rel) => hashOf(join(root, rel))).join("\n"), ...others].join(others.length ? "\n" : "")
}
const linkOf = (path) => {
  try {
    return readlinkSync(path)
  } catch {
    return "not a file"
  }
}
const hashOf = (path) => {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex")
  } catch {
    return "unreadable"
  }
}

const liveCopies = new Set()
const within = (base, target) => {
  const rel = relative(base, target)
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
}

/** The active disposable originals copy containing `dir`, if any. */
export function originalsRoot(dir) {
  if (!liveCopies.size || !dir) return undefined
  try {
    const target = canonicalPath(dir)
    for (const copy of liveCopies) if (within(copy, target)) return copy
  } catch {
    return undefined
  }
  return undefined
}

// Restore originals only inside a disposable copy. Check each component,
// including the parents of deleted files, before writing anything.
export async function onOriginals(cwd, paths, run, base = "HEAD") {
  const root = await gitRoot(cwd)
  if (!root || !/^(HEAD|[\da-f]{40,64})$/.test(base)) return undefined
  const tree = (await git(root, ["rev-parse", "--verify", "-q", base + "^{tree}"]))?.trim()
  if (!tree) return undefined
  const copy = canonicalPath(mkdtempSync(join(tmpdir(), "kriya-originals-")))
  liveCopies.add(copy)
  try {
    try {
      for (const rel of paths) {
        if (isAbsolute(rel) || rel.split(/[\\/]/).some(part => !part || part === "." || part === "..")) return undefined
      }
      const realRoot = safeRealpath(root)
      // Decide before restoring anything: configs and sources can precede their manifest.
      const packages = []
      for (const rel of paths) {
        if (!rel.endsWith("/package.json")) continue
        const entry = await git(root, ["--literal-pathspecs", "ls-tree", "-z", tree, "--", rel])
        if (entry === null) return undefined
        if (!entry) packages.push(rel.slice(0, -"package.json".length))
      }
      const inPackage = rel => packages.some(prefix => rel.startsWith(prefix))
      cpSync(root, copy, { recursive: true, verbatimSymlinks: true, filter: path => {
        if (path === join(root, ".git")) return false
        if (!inPackage(relative(root, path).split(sep).join("/"))) return true
        const stat = lstatSync(path, { throwIfNoEntry: false })
        if (!stat) return false
        if (stat.isSymbolicLink()) {
          // pnpm links point back into the workspace. Reject broken links and escapes.
          try {
            const target = relative(realRoot, realpathSync.native(path))
            return !!target && !isAbsolute(target) && target !== ".." && !target.startsWith(".." + sep)
          } catch {
            return false
          }
        }
        return stat.isFile() || stat.isDirectory()
      } })
      for (const rel of paths) {
        let file = copy
        for (const part of rel.split("/")) {
          file = join(file, part)
          const stat = lstatSync(file, { throwIfNoEntry: false })
          if (stat?.isSymbolicLink() && file === join(copy, rel) && inPackage(rel)) break
          if (stat && (stat.isSymbolicLink() || (file === join(copy, rel) ? !stat.isFile() : !stat.isDirectory()))) return undefined
        }
        const entry = await git(root, ["--literal-pathspecs", "ls-tree", "-z", tree, "--", rel])
        if (entry === null) return undefined
        if (packages.length && (inPackage(rel) || rel === "pnpm-lock.yaml" || rel === "pnpm-workspace.yaml")) continue
        if (!entry) {
          rmSync(file, { force: true })
          continue
        }
        if (!/^100(?:644|755) blob /.test(entry)) return undefined
        const original = await fileAt(root, tree, rel)
        if (original === null) return undefined
        mkdirSync(dirname(file), { recursive: true })
        rmSync(file, { force: true })
        writeFileSync(file, original, { flag: "wx", mode: entry.startsWith("100755") ? 0o755 : 0o644 })
      }
    } catch {
      return undefined
    }
    return await run(copy, root)
  } finally {
    liveCopies.delete(copy)
    rmSync(copy, { recursive: true, force: true })
  }
}

/* ───────────────────────────── the strict loop ─────────────────────── */

export const gitRoot = async (cwd) => (await git(cwd, ["rev-parse", "--show-toplevel"]))?.trim()
/** A file's bytes as `base` has them, or null */
export const fileAt = (root, base, rel) => git(root, ["show", `${base}:${rel}`], undefined, "buffer")
// Null for a folder too: git lists an untracked nested repository as one path
const fileNow = (file) => (statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, "utf8") : null)
const refusal = (kind, command, output) => ({ exitCode: 1, timedOut: false, output, command, kind, own: true })

// `a/*` and `a/**` match below a folder; anything else is one path
const matches = (pattern, rel) => (/\*+$/.test(pattern) ? rel.startsWith(pattern.replace(/\*+$/, "")) : rel === pattern)

export const protects = (plan, rel) => Boolean(plan?.invariants?.some((p) => matches(p, rel)))

/**
 * Records what a new plan's protected files hold when they have changes that aren't committed: that is what must not
 * change, not what the last commit has. A change an earlier plan of the session forbade isn't recorded, so making a
 * new plan doesn't accept it.
 */
export async function holdInvariants(cwd, sessionId) {
  const progress = readProgress(projectRoot(cwd), sessionId)
  const root = progress.plan?.invariants?.length ? await gitRoot(cwd) : undefined
  if (!root) return
  const held = {}
  for (const rel of (await workTree(cwd))?.changed ?? []) {
    const now = hashOf(join(root, rel))
    if (protects(progress.plan, rel) && !progress.earlier?.some(({ plan }) => protects(plan, rel) && plan.held?.[rel] !== now)) held[rel] = now
  }
  if (Object.keys(held).length) writeProgress(projectRoot(cwd), sessionId, { ...progress, plan: { ...progress.plan, held } })
}

/**
 * What fails a step before the person's check runs (strict loop): a broken
 * invariant, a weakened test, a silenced compiler, then the ladder's fast
 * rungs. Each can only fail: a pass still needs the confirmed check. Against
 * HEAD, so outside a repository none of this applies.
 * @returns {Promise<undefined | { exitCode: number | null, timedOut: boolean, output: string, command: string, kind?: string, level?: number }>}
 */
async function strictBefore(cwd, plan, work, run, defensive, seen = {}, check, tiered) {
  const root = await gitRoot(cwd)
  if (!root || !work?.changed.length) return undefined
  const base = baseOf(plan)
  const head = (rel) => git(root, ["show", `${base}:${rel}`])
  const hit = work.changed.find((rel) => protects(plan, rel) && plan.held?.[rel] !== hashOf(join(root, rel)))
  if (hit) return refusal("invariant broken", "the plan's invariants", `${hit} must not change in this task (the plan's invariants). Put it back${plan.held?.[hit] ? " as it was when the plan was recorded, with the changes it had then," : ""} and solve this another way.`)
  const checks = new Set(checkFiles(work.changed))
  for (const rel of checks) {
    const before = await head(rel)
    const why = before !== null && !/(package\.json|Makefile|makefile|\.toml|\.ini|\.cfg|go\.mod|deno\.jsonc?|\.config\.[^/]+|\.mocharc[^/]*)$/.test(rel) && weakenedTest(before, fileNow(join(root, rel)), rel)
    if (why) return refusal("tests changed", "the test files", `${rel} was weakened: ${why}. Put the test back and fix the code; adding tests is fine.`)
  }
  for (const rel of work.changed.filter((f) => isSource(f) && !checks.has(f))) {
    const now = fileNow(join(root, rel))
    const added = now === null ? [] : silencers(await head(rel), now, rel)
    if (added.length) return refusal("silenced", "the changed source", `${rel} adds ${added.join(" and ")} to get past a check. Fix the cause instead.`)
  }
  const graph = importGraph(root)
  const tests = targetedTests(root, work.changed, graph)
  let neighbours = []
  if (defensive) {
    const diffs = await diffsOf(root, work.changed, base)
    const found = sentinel(diffs, { tenancy: graph.files.some((rel) => /\bwithUser\(/.test(graph.text(rel))) })
    if (found.length) return refusal("invariant violated", "the invariant sentinel", findings(found.map((f) => `${f.file}:${f.line} [${f.rule}] ${f.why}`)))
    // The neighbours' suites too: the work isn't done if it passes here and breaks there
    neighbours = blastRadius(graph, diffs).tests.filter((rel) => !tests.includes(rel))
  }
  // git's paths start at the repository's top; the commands run in the session's folder
  const [here, top] = [canonicalPath(cwd), canonicalPath(root)]
  const local = (rel) => (here === top ? rel : relative(here, join(top, rel)).split(sep).join("/"))
  const targeted = []
  let unsaid = false
  for (const rung of ladder(here === top ? root : here, work.changed.map(local), tests.map(local), neighbours.map(local), undefined, { top: here === top ? root : top, check, tiered })) {
    const result = await run(rung.command)
    if (result.aborted) throw new VerifyError("The check was stopped.")
    if (result.exitCode === 0 && !result.timedOut) {
      if (rung.targeted) targeted.push(rung.command)
      continue
    }
    if (saysNothing(rung, result)) {
      if (rung.targeted) unsaid = true
      continue
    }
    // A type error in a file this work never touched is older than it
    // Windows checkers print `src\a.ts`; the changed paths are git's `src/a.ts`
    if (rung.names) {
      const diagnostics = result.output.replaceAll("\\", "/").replace(/\x1b\[[\d;]*m/g, "").split(/\r?\n/)
      const changed = new Set(rung.names.map((rel) => join(here, rel).replaceAll("\\", "/")))
      if (!diagnostics.some((line) => {
        const file = line.trim().split(/\(\d+,\d+\)|:\d+:\d+/)[0]
        return changed.has(file) || changed.has(join(here, file).replaceAll("\\", "/"))
      })) continue
    }
    return { ...result, command: rung.command, level: rung.level, ...(rung.kind && { kind: rung.kind }) }
  }
  // Tiered tests: every targeted suite passed (a step may pass on them while others stay open)
  if (targeted.length && !unsaid) seen.targeted = targeted.join(" && ")
  return undefined
}

const diffsOf = async (root, changed, base = "HEAD") =>
  Promise.all(changed.map(async (rel) => ({ rel, before: await git(root, ["show", `${base}:${rel}`]), after: fileNow(join(root, rel)) })))

/**
 * Harness 2.0 W16 (repository tools): "the code before this session" is the
 * commit kriya_plan recorded, so a commit made in the session can't make
 * weakened tests the new originals. Without one, HEAD, exactly as before.
 */
export const baseOf = (plan) => (typeof plan?.base === "string" && /^[0-9a-f]{40}$/.test(plan.base) ? plan.base : "HEAD")

const findings = (lines) => `${lines.slice(0, 12).join("\n")}${lines.length > 12 ? `\n… ${lines.length - 12} more` : ""}`

/**
 * Before a plan can read verified (defensive): the whole diff against code it
 * didn't touch, a bad-input test for anything new, and each pre-mortem claim
 * backed by the test it named.
 */
async function defensiveAfter(cwd, plan, work) {
  const root = await gitRoot(cwd)
  if (!root || !work?.changed.length) return undefined
  const diffs = await diffsOf(root, work.changed, baseOf(plan))
  const hazards = reviewDiff(importGraph(root), diffs)
  if (hazards.length) return refusal("regression hazard", "the diff review", findings(hazards.map((h) => `${h.file}${h.line ? `:${h.line}` : ""} [${h.hazard}] ${h.why}`)))
  const surface = newSurface(diffs)
  if (surface.length && !hasBoundaryTest(diffs)) return refusal("no negative test", "the diff review", `${surface[0]} adds something callers can reach, and no added test tries a bad input (invalid, empty, unauthorized, a boundary). Add one that shows it fails cleanly.`)
  const open = plan?.premortem?.failures.find((f) => !existsSync(join(root, f.coveredBy)))
  if (open) return refusal("premortem open", "the pre-mortem", `"${open.what}" was to be covered by ${open.coveredBy}, which doesn't exist. Write that test.`)
  return undefined
}

/** What fails a passing step afterwards: the plan's acceptance commands, and a bug fix with no proof of the bug */
async function strictAfter(cwd, sessionId, plan, work, check, run, runCheck, defensive, finishing) {
  // Only for the pass that would finish the plan: an earlier step can't satisfy what a later one builds
  for (const command of finishing ? (plan?.acceptance ?? []) : []) {
    const result = await run(command)
    if (result.aborted) throw new VerifyError("The check was stopped.")
    if (result.exitCode !== 0 || result.timedOut) return { ...result, command, kind: "acceptance" }
  }
  if (defensive && finishing) {
    const late = await defensiveAfter(cwd, plan, work)
    if (late) return late
  }
  if (plan?.kind !== "surgical_bugfix") return undefined
  const code = (work?.changed ?? []).filter((rel) => !checkFiles([rel]).length)
  if (!code.length) return undefined
  // The red phase, proved: on the code as it was, the check (with any new test) must fail
  const kept = await checkpoint(cwd, sessionId, "before the check on the old code").catch(() => undefined)
  const old = kept && (await onOriginals(cwd, code, runCheck, baseOf(plan)))
  if (old?.aborted) throw new VerifyError("The check was stopped.")
  if (!old || old.exitCode === null || old.timedOut || old.kind === "runtime" || /\berror TS\d{4}\b/.test(old.output))
    return refusal("no reproduction", check.command, `The old check could not establish a failing test. ${old ? classify(old).excerpt : "No old tree was available."}`)
  if (old.exitCode === 0)
    return refusal("no reproduction", check.command, "The check also passes on the code before your change, so nothing proves the bug or its fix. Add a test that fails on the old code and passes on the new.")
  return undefined
}

/* ───────────────────────────── progress ───────────────────────────── */

const SESSION = /^[A-Za-z0-9_-]{1,128}$/

export function progressFiles(root, sessionId) {
  if (!SESSION.test(sessionId)) throw new VerifyError("That session id can't name a progress file.")
  const dir = join(kriyaHome(), "progress", projectKey(root))
  return { json: join(dir, `${sessionId}.json`), md: join(dir, `${sessionId}.md`) }
}

export function readProgress(root, sessionId) {
  try {
    const value = JSON.parse(readFileSync(progressFiles(root, sessionId).json, "utf8"))
    if (Array.isArray(value.runs) && value.runs.every(run => run && typeof run === "object" && typeof run.step === "string" && ["pass", "fail"].includes(run.status))) return value
    throw new VerifyError("Invalid progress history.")
  } catch (error) {
    if (error.code !== "ENOENT") throw new VerifyError("Cannot read progress. Repair the existing history before continuing.", { cause: error })
  }
  return { version: 1, root, sessionId, runs: [] }
}

/**
 * The session's verdict, from its runs and plan. A step that failed its
 * MAX_ATTEMPTS-th run, or that the loop guard stopped as stalled, is blocked;
 * otherwise each step's last run decides. A step that failed under a name of its own (in no plan) is settled by a later
 * pass of the person's whole check, whatever that run was called: a model names "see what fails" and "check the fix"
 * apart, and it's one check. With a plan, "verified" needs every
 * step of it passed: passes with steps still open are "partial", never verified.
 * With `current` (the work's fingerprint now, U8): "verified" holds only for
 * the files the last run saw; changed since, it's "not checked" and stale.
 * `touched`: test or check files the last passing run's work had changed.
 * `approved`: how many changed expectations that pass holds only with, each approved by the person (H4-02).
 * @returns {{ status: "verified" | "partial" | "failed" | "blocked" | "not checked", stale?: true, touched?: string[], approved?: number, steps: Array<{ step: string, status: "pass" | "fail" | "blocked", attempts: number, failures: number, settled?: true }> }}
 */
export function verdict(progress, current) {
  const steps = new Map()
  const lastRun = new Map()
  for (const [i, run] of progress.runs.entries()) {
    lastRun.set(run.step, i)
    const prev = steps.get(run.step) ?? { step: run.step, attempts: 0, failures: 0, status: "fail" }
    // A pass the person made possible, by approving the changed tests it holds with, opens a blocked step again
    if (prev.status === "blocked" && !(run.status === "pass" && run.approved)) continue
    const failures = run.status === "pass" ? prev.failures : prev.failures + 1
    steps.set(run.step, {
      step: run.step,
      attempts: prev.attempts + 1,
      failures,
      status: run.status === "pass" ? "pass" : failures >= MAX_ATTEMPTS || run.stalled ? "blocked" : "fail",
    })
  }
  const list = [...steps.values()]
  const planned = new Set(progress.plan?.steps.map((_, i) => stepLabel(progress.plan, i + 1)))
  const whole = progress.runs.findLastIndex((r) => r.status === "pass" && r.scope !== "targeted" && !r.red)
  for (const s of list) if (s.status === "fail" && !planned.has(s.step) && lastRun.get(s.step) < whole) s.settled = true
  const open = progress.plan?.steps.some((_, i) => steps.get(stepLabel(progress.plan, i + 1))?.status !== "pass")
  const status = !list.length
    ? "not checked"
    : list.some((s) => s.status === "blocked")
      ? "blocked"
      : list.every((s) => s.status === "pass" || s.settled)
        ? open || whole !== progress.runs.length - 1
          ? "partial"
          : "verified"
        : "failed"
  const last = progress.runs.at(-1)
  const touched = progress.runs.findLast((r) => r.status === "pass")?.touched
  // How many behaviours a starter check held, where the last pass was one (H4-01): it proves those and no more
  const starter = progress.runs.findLast((r) => r.status === "pass")?.starter
  // Of the last pass that ran the whole check, which is the one "verified" rests on
  const approved = progress.runs[whole]?.approved?.reduce((n, a) => n + a.n, 0)
  const latest = new Map((progress.critiques ?? []).map(entry => [entry.blind ? "blind:" + entry.tree : entry.step, entry]))
  const reviews = [...latest.values()]
  const review = reviews.some(r => r.unavailable) ? "unavailable" : reviews.some(r => r.incomplete) ? "incomplete" : reviews.length ? "completed" : "off"
  const omitted = progress.runs.some(run => run.gates?.some(g => g.required && !last?.gates?.some(current => current.id === g.id)))
  const gate = last?.gates?.some(g => g.status === "fail") ? "fail" : omitted || last?.gates?.some(g => g.status === "not_checked") ? "not_checked" : last?.gates?.length ? "pass" : "off"
  const check = last?.red ? "red" : last?.scope === "targeted" ? "targeted" : last?.checkStatus ?? last?.status ?? "not_checked"
  const extra = { check, gate, review, ...(touched?.length && { touched }), ...(starter && { starter }), ...(approved && { approved }) }
  if (status === "verified" && current && last?.tree && last.tree !== current) return { status: "not checked", stale: true, steps: list, ...extra }
  if (status === "verified" && (gate === "not_checked" || gate === "fail" || ["unavailable", "incomplete"].includes(review)))
    return { status: "partial", steps: list, ...extra }
  return { status, steps: list, ...extra }
}

export const starterLabel = (n) => `starter check: ${n} behaviour${n === 1 ? "" : "s"}`
export const approvedLabel = (n) => `verified with ${n} expectation${n === 1 ? "" : "s"} you approved`
/** A verdict in words. Neither a starter check's pass nor one that needs the person's approval of a changed test is called plain "verified" */
export const verdictText = (v) => v.status === "partial" && (v.gate === "not_checked" || ["unavailable", "incomplete"].includes(v.review))
  ? "check " + v.check + ", gates " + v.gate + ", review " + v.review
  : (v.status !== "verified" ? v.status : v.starter ? starterLabel(v.starter) : v.approved ? approvedLabel(v.approved) : v.status)

function renderProgress(progress) {
  const now = verdict(progress)
  const { steps, touched } = now
  const lines = [`# Progress`, "", `Project: ${progress.root}`, `Session: ${progress.sessionId}`, `Verdict: ${verdictText(now)}`, ""]
  if (touched) lines.push(`Changed test or check files: ${touched.join(", ")}`, "")
  if (progress.plan) {
    lines.push(`## Plan`, "", `Goal: ${progress.plan.goal}`, "")
    progress.plan.steps.forEach((step, i) => lines.push(`${i + 1}. ${step.title}: done when ${step.doneWhen}`))
    lines.push("")
  }
  for (const s of steps) lines.push(`- ${s.step}: ${s.status} (${s.attempts} run${s.attempts === 1 ? "" : "s"})${s.settled ? ", then the check passed" : ""}`)
  if (progress.exits) lines.push("", `## At the end of the turn (${progress.exits.mode})`, "", ...progress.exits.results.flatMap((r) => [`- ${r.name}: ${r.state} · ${r.why}`, ...(r.confirm ?? []).map((l) => `  - to confirm: ${l}`)]))
  lines.push("", "## Runs", "")
  for (const run of progress.runs)
    lines.push(`- ${run.at} · ${run.step} · ${run.status} · exit ${run.exitCode ?? "none"}${run.timedOut ? " (timed out)" : ""} · ${run.durationMs} ms · \`${run.command}\`${run.flaky ? ` · ${flakyText(run)}` : ""}`)
  return `${lines.join("\n")}\n`
}

/** Saves a session's whole progress record (its plan, if any, and its runs) */
export function writeProgress(root, sessionId, progress) {
  const files = progressFiles(root, sessionId)
  readProgress(root, sessionId) // Never overwrite unreadable history, even with a cached record.
  writeJson(files.json, progress)
  writeFileSync(files.md, renderProgress(progress), { mode: 0o600 })
  return progress
}

function recordRun(root, sessionId, run, receipt, contracts) {
  const progress = readProgress(root, sessionId)
  progress.runs.push(run)
  progress.receipt = receipt
  if (contracts && Object.keys(contracts).length) progress.contracts = { ...progress.contracts, ...contracts }
  return writeProgress(root, sessionId, progress)
}

/* ───────────────────────────── the verify step ──────────────────────── */

/** The failing part of a long output: its end, where test runners report. */
export function trimOutput(text, limit = OUTPUT_LIMIT) {
  if (text.length <= limit) return text
  return `… (${text.length - limit} earlier characters left out)\n${text.slice(-limit)}`
}

// A label is only a name for the runs: models write plan titles with commas and pluses,
// and refusing those spent a call on nothing, so it's cleaned instead
export const normalStep = (step) => (typeof step === "string" ? step : "").replace(/[^\p{L}\p{N} ._:/#()-]/gu, " ").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 80).trim() || "all"

/** The step label kriya_verify records runs under: "<n> <title>", within its limits */
export const stepLabel = (plan, n) => normalStep(`${n} ${plan.steps[n - 1].title}`)

/**
 * The project's confirmed check and how it is run, or undefined without one.
 * @param {(command: string, limits?: { workdir?: string }) => Promise<any>} run
 * @param {ReturnType<typeof confirmedCheck>} [given] Kriya's own code hands over the check: a campaign's copy has none saved for its folder
 */
export function checkRunner(cwd, run, given, env = process.env) {
  const selected = confirmedCheck(cwd, { discover: !given })
  const check = selected?.runtime ? selected : given ?? selected
  if (!check) return undefined
  const mapped = (copy, root, path) => copy ? join(copy, relative(root, canonicalPath(path))) : path
  if (check.runtime) return { check, runCheck: (copy, root) => runBound({ ...check, root: mapped(copy, root, check.root), owner: check.root, cwd: mapped(copy, root, cwd) }, run) }
  const guidance = !check.starter && missingManager(check.root, check.command, env)
  if (guidance) return { check, runCheck: async () => ({ kind: "runtime", own: true, output: guidance, exitCode: null, timedOut: false }) }
  // A check Kriya found is written from the project's top folder, so it runs there, also in a session opened
  // in a subfolder (a monorepo's package); a command the person typed runs in the session's folder
  const fromTop = check.auto || (check.command.startsWith("cd ") && discoverChecks(cwd).some((c) => c.command === check.command))
  return { check, runCheck: async (copy, root) => {
    const top = mapped(copy, root, check.root)
    if (check.starter) return (await import("./starter.js")).runStarter(check.starter, { root: top, run })
    return fromTop || copy ? run(check.command, { workdir: fromTop ? top : mapped(copy, root, cwd) }) : run(check.command)
  } }
}

/** The files this work changed, against the commit it started from: the plan's, else the one before the agent's own commits */
export async function changedWork(cwd, plan, since, tree = workTree) {
  // `since`: a commit the agent made after it isn't the person's word on a changed test, so the tests are those of then
  const own = since && since !== (await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]))?.trim() ? since : undefined
  const base = baseOf(baseOf(plan) === "HEAD" ? { base: own } : plan)
  return { base, work: await (base === "HEAD" ? tree(cwd) : tree(cwd, base)) }
}

// A failed replay is still a failure. Only attribute it to tests when
// reverting the tests alone reproduces a test failure. The broader replay
// may have removed a new package or changed the compiler configuration.
async function testChangeEvidence(cwd, base, paths, accepted, originals, runCheck) {
  const candidate = r => ["assertion", "unknown"].includes(r.kind ?? classify(r).kind)
  if (!candidate(originals)) return
  const root = await gitRoot(cwd)
  if (!root) return
  const changed = []
  for (const path of paths) {
    if (!isTest(path)) continue
    const original = await fileAt(root, base, path)
    // H4-02: an approved test can still require a newly added helper.
    if (original !== null) changed.push(path)
    else if (accepted.length && !Object.values(COLLECTS).some(collects => collects(path))) {
      const text = fileNow(join(root, path))
      if (text && !text.match(testLines(path).case) && !text.match(testLines(path).assertion)) changed.push(path)
    }
  }
  if (!changed.length) return
  const checked = changed.length === paths.length ? originals : await onOriginals(cwd, changed, runCheck, base)
  if (checked?.aborted) throw new VerifyError("The check was stopped.")
  if (!checked || (checked.exitCode === 0 && !checked.timedOut)) return
  return { checked, weakened: candidate(checked) ? changed : undefined }
}

async function workspaceHint(cwd, paths, excerpt, replayed) {
  const missing = /error TS2307: Cannot find module ['"]([^'"]+)['"]/.exec(excerpt)?.[1]
  if (!missing || missing.startsWith(".")) return ""
  const root = await gitRoot(cwd)
  if (!root || !existsSync(join(root, "pnpm-workspace.yaml"))) return ""
  for (const path of paths) {
    if (!path.endsWith("/package.json")) continue
    const file = join(root, path)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > 1048576) continue
    try {
      if (JSON.parse(readFileSync(file, "utf8"))?.name !== missing) continue
    } catch (error) {
      if (error instanceof SyntaxError) continue
      throw error
    }
    return replayed
      ? "\nThe original check used the committed dependency configuration. Compare dependency declarations and build outputs before changing tests."
      : "\nA changed workspace package declares this module. Check the consumer dependency, exports, build output and links. If links are stale, ask before running pnpm install at the workspace root."
  }
  return ""
}

/**
 * Runs the project's confirmed check for one step and records it.
 * @param {{ cwd: string, sessionId: string, step?: string, run: (command: string, limits?: { timeoutMs?: number, workdir?: string }) => Promise<{ exitCode: number | null, timedOut: boolean, aborted?: boolean, output: string }>, now?: () => Date, tree?: (cwd: string) => Promise<{ fingerprint: string, changed: string[] } | undefined>, v2?: { readOnly?: boolean }, guard?: boolean, since?: string }} input
 *   run executes the command under the session's own sandbox (the tool passes DSH's shell)
 *   v2 (loop v2, KRIYA_LOOP_V2=on): a failure's class and excerpt, a pass that changed tests re-run on the originals, repeated failures proposed as rules
 *   guard (KRIYA_LOOP_GUARD=on): a failure's class and excerpt too, with its signature, and the excerpt kept in the run so a resumed step can use it
 *   since: the commit HEAD was on when the person last wrote; without a plan's base, changed tests are compared with it
 *   check: the check to run instead of the folder's saved one (src/campaigns.js); no tool passes it
 *   strict (KRIYA_STRICT_LOOP=on): the checks of strictBefore and strictAfter around the person's check; never in Read only
 */
export async function verifyStep({ cwd, sessionId, step, run, now = () => new Date(), tree = workTree, v2, guard, strict, gates, expect, since, check: given }) {
  const label = normalStep(step)
  const { check, runCheck } = checkRunner(cwd, run, given) ?? {}
  if (!check) return { status: "not configured", step: label, suggestions: discoverChecks(cwd) }
  const recorded = readProgress(check.root, sessionId)
  const receipt = checkIdentity(check, cwd)
  const before = verdict(recorded).steps.find((s) => s.step === label)
  const last = before?.status === "blocked" ? recorded.runs.findLast((r) => r.step === label) : undefined
  const stays = () => ({ status: "blocked", step: label, attempts: before.attempts, command: last.command, ...(last.excerpt && { output: last.excerpt }) })
  // Only the person's approval of the tests that blocked it can open it again (H4-02), which the files below decide
  if (last && !last.weakened) return stays()
  // The files this run checks, taken before the command (a check that writes
  // files, e.g. a build, doesn't make its own pass stale)
  const planned = readProgress(check.root, sessionId).plan
  const expectedTree = repositoryExpected(projectRoot(cwd))
  const { base, work } = await changedWork(cwd, planned, since, tree)
  // The changed tests whose exact change the person approved, read with the files this run checks (H4-02)
  const { approvedChanges, reviewAssertions, assertionDisposition } = await import("./expectations.js")
  const paths = checkFiles(work?.changed ?? [])
  const reviews = await reviewAssertions(cwd, paths, base)
  const accepted = await approvedChanges(cwd, paths, base)
  const isAccepted = (rel) => accepted.some((a) => a.path === rel)
  if (last && !last.weakened.every(isAccepted)) return stays()
  const started = now()
  const hard = strict && !strict.readOnly && expect !== "red"
  const plan = hard && planned ? { ...planned, ...(base !== "HEAD" && { base }) } : undefined
  const seen = {}
  const early = hard ? await strictBefore(cwd, plan, work, run, strict.defensive, seen, check.command, strict.tiered) : undefined
  // Tiered tests (--tiered-tests): a step that isn't the plan's last open one passes on its targeted
  // tests; the step that would finish the plan always runs the person's whole confirmed check, so
  // "verified" still means that check exited 0 on the final tree
  const othersOpen = () =>
    plan.steps.some(
      (_, i) =>
        stepLabel(plan, i + 1) !== label &&
        verdict(readProgress(check.root, sessionId)).steps.find(
          (s) => s.step === stepLabel(plan, i + 1),
        )?.status !== "pass",
    )
  const tiered =
    !early &&
    !check.runtime &&
    strict?.tiered &&
    seen.targeted &&
    expect !== "red" &&
    plan?.steps?.length > 1 &&
    othersOpen()
  const ci = check.runtime && !early && expect !== "red" ? await import("./ci.js") : undefined
  const content = ci && await ci.contentOf(check.root)
  const result = early ?? (tiered
      ? {
          exitCode: 0,
          timedOut: false,
          output: "",
          command: seen.targeted,
          tiered: true,
        }
      : await runCheck())
  if (result.aborted) throw new VerifyError("The check was stopped.")
  if (ci && content) await ci.recordRan(check.root,check.command,result.timedOut ? 1 : result.exitCode,{
    dir: relative(check.root,cwd).replaceAll("\\","/"), content, runtime: result.runtime
  })
  const passes = (r) => r.exitCode === 0 && !r.timedOut
  let status = passes(result) ? "pass" : "fail"
  let touched = work && status === "pass" ? checkFiles(work.changed) : []
  // Harness 2.0 W5, a spec-test step (ORCHESTRA §7): its tests can't pass before the code exists, so it passes
  // only red for the right reason: the check fails now, passes with the new check files moved aside (the
  // strict loop's red-phase proof), and the failure isn't a syntax error
  let red
  if (expect === "red" && result.kind !== "runtime") {
    const tests = work ? work.changed.filter(isTest) : []
    const failing = classify(result)
    if (passes(result)) red = refusal("not red", check.command, "The check passes with the new tests, so they test nothing the code lacks yet. Write tests for what the next steps add, named after their criteria (AC-1, AC-2, …), so they fail now.")
    else if (!Number.isInteger(result.exitCode) || result.exitCode < 1 || result.exitCode >= 126 || result.signal || result.cancelled)
      red = refusal("not red", check.command, "The test process did not exit normally.")
    else if (["syntax", "type", "environment", "timeout"].includes(failing.kind))
      red = { ...result, kind: failing.kind }
    else if (failing.kind !== "assertion") red = refusal("not red", check.command, "No failing assertion was reported.")
    else if (!tests.length) red = refusal("not red", check.command, "This step changed no test file. A spec step writes the tests, and only the tests.")
    else {
      const kept = await checkpoint(cwd, sessionId, "before proving the failing spec").catch(() => undefined)
      const without = kept && await onOriginals(cwd, tests, runCheck, base)
      if (without?.aborted) throw new VerifyError("The check was stopped.")
      if (!without) red = refusal("not red", check.command, "Kriya can't set the new tests aside here (no git repository with a commit), so it can't prove they are what fails.")
      else if (!passes(without)) red = refusal("red for another reason", check.command, `The check fails even without the new tests, so their failure proves nothing. Fix that first:\n${classify(without).excerpt}`)
      else red = { ...result, exitCode: 0, red: true }
    }
    status = red.red ? "pass" : "fail"
    touched = []
  }
  // v2 and strict: a pass that changed tests or the check's files must hold on the originals too
  let checked = red ?? result
  let replayed = false
  let weakened
  let approved
  if (((v2 && !v2.readOnly) || hard) && touched.length) {
    // The work's own files are saved first, so a crash mid-swap loses nothing (kriya undo); no save, no swap
    const kept = await checkpoint(cwd, sessionId, "before the check on the committed tests").catch(() => undefined)
    let originals = kept && (await onOriginals(cwd, touched, runCheck, base))
    if (!originals && (!kept || base !== "HEAD" || await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]))) {
      status = "fail"
      checked = refusal("not checked", check.command, "Required checkpoint or originals replay unavailable.")
    }
    if (originals?.aborted) throw new VerifyError("The check was stopped.")
    const others = touched.filter((rel) => !isAccepted(rel))
    if (originals && originals.kind !== "runtime" && !passes(originals) && others.length < touched.length) {
      // It fails on the originals, and the person approved some of the changes: everything else still has to hold as committed
      originals = others.length ? (await onOriginals(cwd, others, runCheck, base)) ?? originals : result
      if (originals?.aborted) throw new VerifyError("The check was stopped.")
      if (originals && passes(originals)) approved = accepted
    }
    if (originals && !passes(originals)) {
      status = "fail"
      checked = originals
      replayed = true
      touched = []
      const evidence = await testChangeEvidence(cwd, base, others, accepted, originals, runCheck)
      if (evidence) ({ checked, weakened } = evidence)
    }
  }
  if (hard && status === "pass") {
    // The whole diff is reviewed when this pass could finish the work: a plan's last open step, or no plan
    const open = plan ? plan.steps.filter((_, i) => verdict(readProgress(check.root, sessionId)).steps.find((s) => s.step === stepLabel(plan, i + 1))?.status !== "pass" && stepLabel(plan, i + 1) !== label) : []
    const late = await strictAfter(cwd, sessionId, plan, work, check, run, runCheck, strict.defensive, !open.length)
    if (late) [status, checked, touched] = ["fail", late, []]
  }
  // Harness 2.0 gates (--gates): after a pass, the step's gates; the first failure fails the run
  let gated
  if (gates && status === "pass") {
    const required = [...new Set(recorded.runs.flatMap(r => r.gates?.filter(g => g.required).map(g => g.id) ?? []))]
    gated = await gates({ root: check.root, initial: result, required, base, treeUnavailable: !work, changed: work?.changed ?? [], output: checked.output ?? "", rerun: runCheck, command: (...args) => run(...args), label, ...(expect === "red" && { red: true }), recorded: readProgress(check.root, sessionId).contracts ?? {} })
    if (gated.failure) [status, checked, touched] = ["fail", refusal(gated.failure.kind, `gate ${gated.failure.id}`, gated.failure.excerpt), []]
  }
  // A refusal's words are its whole output; a rung's error is cut like any other
  if (status === "pass" && !given) {
    const current = confirmedCheck(cwd, { discover: false })
    if (!current || receipt !== checkIdentity(current, cwd)) {
      status = "fail"
      checked = refusal("not checked", check.command, "The confirmed check changed while it ran.")
    }
  }
  if (status === "pass" && !work?.fingerprint && (expectedTree || repositoryExpected(projectRoot(cwd)) || recorded.runs.some(r => r.tree))) {
    status = "fail"
    checked = refusal("not checked", check.command, "Cannot establish the current Git fingerprint.")
  }
  const classified = () => {
    if (checked.own) return { kind: checked.kind, excerpt: checked.output }
    const diagnosis = classify(checked)
    return { kind: checked.kind ?? (weakened ? "tests changed" : diagnosis.kind), excerpt: diagnosis.excerpt }
  }
  const failure = (v2 || guard || gated?.failure || red || checked.kind === "not checked") && status === "fail" ? classified() : undefined
  if (failure && replayed && !weakened)
    failure.excerpt = "The working check passed. Rechecking with the original tests and check files failed:\n" + failure.excerpt
  if (failure?.kind === "type" && work)
    failure.excerpt += await workspaceHint(cwd, work.changed, failure.excerpt, replayed)
  // What a refused change was compared with, so the person is shown the same (H4-02)
  const against = status === "fail" && (weakened || checked.kind === "tests changed") ? (await git(cwd, ["rev-parse", "--verify", "-q", base]))?.trim() : undefined
  const sig = guard && failure ? createHash("sha256").update(signature(check.command, failure)).digest("hex").slice(0, 16) : undefined
  // Flaky, or broken? (H4-32): what the command itself answered on these files, whatever else then failed the step
  const answer = v2 && !result.own && expect !== "red" ? { command: result.command ?? check.command, status: passes(result) ? "pass" : "fail" } : undefined
  const targeted = v2 && seen.targeted !== answer?.command ? seen.targeted : undefined
  const mark = flake(recorded.runs, { ...answer, tree: work?.fingerprint, targeted, ...(answer?.status === "fail" && { kind: classify(result).kind }) })
  const failing = answer?.status === "fail" && work ? failingTests(result.output, await gitRoot(cwd), [cwd, check.root]) : []
  const eligible = causalCheck({ ...checked, kind: failure?.kind ?? (status === "fail" ? classified().kind : checked.kind),
    onOriginals: replayed, weakened, approved, flaky: mark, scope: checked.tiered ? "targeted" : undefined })
  const tests = status === "pass" && !checked.red && checked.exitCode === 0 ? passingTests(checked.command ?? check.command, checked.output) : undefined
  const syntax = assertionDisposition(recorded.runs.at(-1)?.syntax, reviews, {
    changed: work?.changed, accepted, verified: status === "pass" && !checked.tiered && !checked.red,
  })
  const runId = randomUUID()
  const progress = recordRun(check.root, sessionId, {
    runId, receipt,
    ...(!eligible && { nonCausal: true }),
    at: started.toISOString(),
    ...(gated && { checkStatus: "pass" }),
    ...(result.runtime && { runtime: result.runtime }),
    ...(tests && { tests }),
    ...(syntax.length && { syntax }),
    step: label,
    command: checked.command ?? check.command,
    status,
    exitCode: checked.exitCode,
    timedOut: checked.timedOut,
    durationMs: Math.max(0, now().getTime() - started.getTime()),
    ...(work && { tree: work.fingerprint }),
    ...(touched.length && { touched }),
    ...(failure && { kind: failure.kind }),
    ...(replayed && { onOriginals: true }),
    ...(weakened && { weakened }),
    ...(against && { base: against }),
    ...(status === "pass" && approved && { approved }),
    ...(sig && { sig, excerpt: failure.excerpt.slice(0, KEPT_OUTPUT) }),
    ...(checked.level && { level: checked.level }),
    ...(checked.red && { red: true }),
    ...(checked.tiered && { scope: "targeted" }),
    ...(check.starter && { starter: check.starter.behaviours.length }),
    ...(targeted && { targeted }),
    ...(failing.length && { failing }),
    ...(mark && { flaky: mark }),
    ...(gated && { gates: gated.results.map(({ id, status: s, reason, note, required, scanned, excluded, unreadable }) => ({ id, status: s, ...(required && { required }), ...(scanned && { scanned, excluded, unreadable }), ...(reason && { reason }), ...(note && { note: String(note).slice(0, 600) }) })) }),
  }, receipt, status === "pass" && gated?.contracts)
  const proposed = (v2 || strict) && eligible && failure && noteFailure(check.root, check.command, { ...progress.runs.at(-1), ...failure }, now)
  const after = verdict(progress)
  const mine = after.steps.find((s) => s.step === label)
  const both = mark && flakyText({ at: started, flaky: mark })
  const output = status === "pass" ? "" : failure ? failure.excerpt : trimOutput(result.output)
  return {
    status: mine.status,
    ...(result.runtime && { runtime: result.runtime }),
    ...(tests && { tests }),
    ...(syntax.length && { syntax }),
    step: label,
    attempts: mine.attempts,
    attemptsLeft: mine.status === "fail" ? MAX_ATTEMPTS - mine.failures : 0,
    command: checked.command ?? check.command,
    exitCode: checked.exitCode,
    timedOut: checked.timedOut,
    output: both && status !== "pass" ? `${output}\n\n${both}` : output,
    ...(both && { flaky: both }),
    verdict: verdictText(after),
    ...(checked.red && { red: true }),
    ...(status === "pass" && approved && { approved: approved.map((a) => a.path) }),
    ...(checked.tiered && {
      scope: "targeted",
      note: "Passed on its targeted tests; the plan's last step runs the whole check.",
    }),
    ...(touched.length && { touched }),
    ...(failure && { failure: failure.kind }),
    ...(weakened && { weakened }),
    ...(proposed && { proposed: proposed.text }),
    ...(sig && { signature: sig }),
    ...(gated && { gates: gated.results }),
  }
}

/**
 * Loop guard: the last failed run stopped the step early, so the step is
 * blocked though it has attempts left. Marked on the run, so the verdict and
 * every later read agree; the reason says why more builders can't help.
 */
export function markStalled(root, sessionId, reason) {
  const progress = readProgress(root, sessionId)
  const run = progress.runs.at(-1)
  if (run) run.stalled = reason
  return verdict(writeProgress(root, sessionId, progress))
}

/** What a session's records say happened, in numbers: the bench's and KRHE's view of a run */
export function trajectory(progress) {
  const { steps } = verdict(progress)
  const failedRuns = progress.runs.filter((r) => r.status !== "pass")
  const classes = {}
  for (const run of failedRuns) if (run.kind) classes[run.kind] = (classes[run.kind] ?? 0) + 1
  const planned = progress.plan?.steps.length ?? 0
  const passed = steps.filter((s) => s.status === "pass").length
  return {
    plans: (progress.earlier?.length ?? 0) + (progress.plan ? 1 : 0),
    planned,
    // Plan steps with no pass and no block: work the session left undone
    open: progress.plan ? progress.plan.steps.filter((_, i) => !["pass", "blocked"].includes(steps.find((s) => s.step === stepLabel(progress.plan, i + 1))?.status)).length : 0,
    passed,
    blocked: steps.filter((s) => s.status === "blocked").length,
    // Steps that failed at least once and then passed
    recovered: steps.filter((s) => s.status === "pass" && s.failures > 0).length,
    checkRuns: progress.runs.length,
    failedRuns: failedRuns.length,
    stalled: failedRuns.filter((r) => r.stalled).length,
    builders: progress.builders?.length ?? 0,
    builderSteps: (progress.builders ?? []).reduce((n, b) => n + (b.steps ?? 0), 0),
    interrupted: Object.values(progress.interrupted ?? {}).reduce((n, c) => n + c, 0),
    rollbacks: progress.rollbacks ?? 0,
    // Failures the fast rungs caught before the full check ran
    earlyFailures: failedRuns.filter((r) => r.level).length,
    peakTokens: Math.max(0, ...(progress.builders ?? []).map((b) => b.tokens ?? 0)),
    classes,
  }
}

/** This project's newest session with a record (the one `kriya verify status` reports), or `sessionId`'s */
export function latestSession(cwd, sessionId) {
  if (sessionId) return sessionId
  const root = confirmedCheck(cwd)?.root ?? projectRoot(cwd)
  const dir = dirname(progressFiles(root, "x").json)
  // milestones.json is the project's milestone ledger, not a session
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "milestones.json") : []
  // The parent's record, not a builder's: a plan first, then the newest
  const rows = names.map((f) => ({ id: f.slice(0, -5), at: statSync(join(dir, f)).mtimeMs, plan: Boolean(readProgress(root, f.slice(0, -5)).plan) }))
  return rows.sort((a, b) => Number(b.plan) - Number(a.plan) || b.at - a.at)[0]?.id
}

/** What a mode's exit checks said (src/exit-checks.js), and whether the files moved since. Beside the verdict, never part of it */
export const exitReport = async (cwd, { mode, at, tree, results }, now = workTree) => ({ mode, at, ...(tree && tree !== (await now(cwd))?.fingerprint && { stale: true }), results })

/** Where a session stands, with its evidence: the verdict on the files as they are now, each step, each run */
export async function sessionReport(cwd, sessionId) {
  const id = latestSession(cwd, sessionId)
  if (!id) return { status: "not checked", steps: [], runs: [], trajectory: null }
  const root = confirmedCheck(cwd)?.root ?? projectRoot(cwd)
  const progress = readProgress(root, id)
  const now = await currentVerdict(cwd, id)
  return {
    session: id,
    status: now.status, check: now.check, gate: now.gate, review: now.review,
    ...(now.stale && { stale: true }),
    ...(now.touched && { touched: now.touched }),
    ...(now.starter && { starter: now.starter }),
    ...(now.approved && { approved: now.approved }),
    goal: progress.plan?.goal ?? null,
    steps: now.steps,
    ...(progress.exits && { exits: await exitReport(cwd, progress.exits) }),
    runs: progress.runs.map((r) => ({ at: r.at, ...(r.runId && { runId: r.runId }), ...(r.tests && { tests: r.tests }), ...(r.runtime && { runtime: r.runtime }), ...(r.syntax && { syntax: r.syntax }), step: r.step, status: r.status, exitCode: r.exitCode ?? null, command: r.command, ...(r.kind && { kind: r.kind }), ...(r.stalled && { stalled: r.stalled }), ...(r.flaky && { flaky: flakyText(r) }) })),
    trajectory: trajectory(progress),
  }
}

const checkIdentity = (check, cwd) => createHash("sha256").update(JSON.stringify([canonicalPath(cwd), check.root, check.command, check.revision, check.confirmedAt, check.source, check.runtime])).digest("hex")

/**
 * The session's verdict against the files as they are now (U8): what the
 * loop checks before a turn ends, and what `kriya verify` reports.
 */
export async function currentVerdict(cwd, sessionId, tree = workTree) {
  const check = confirmedCheck(cwd)
  const root = check?.root ?? projectRoot(cwd)
  const progress = readProgress(root, sessionId)
  if (!progress.runs.length) return { status: "not checked", steps: [] }
  const last = progress.runs.at(-1)
  const fingerprint = await Promise.resolve().then(() => tree(cwd)).then(work => work?.fingerprint).catch(() => undefined)
  const answer = verdict(progress, fingerprint)
  if (last.status === "pass" && ((last.tree ? last.tree !== fingerprint : fingerprint || repositoryExpected(root)) || (progress.receipt && (!check || progress.receipt !== checkIdentity(check, cwd)))))
    return { ...answer, status: "not checked", stale: true }
  if (answer.status === "verified" && check?.runtime && !runtimeCurrent(progress.runs.at(-1)?.runtime, { ...check, cwd }))
    return { ...answer, status: "not checked", stale: true }
  return answer
}
