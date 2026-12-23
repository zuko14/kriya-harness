import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

// The strict loop (on; KRIYA_STRICT_LOOP=off until 5.0; Kriya repository,
// docs/kriya-harness/harness_upgradation/KRIYA_CODING_HARNESS_REPORT.md): the
// pure half. Task kinds and their planning bounds, what counts as weakening a
// test or silencing the compiler, and the fast rungs that run before the
// person's check. Every rung can only fail a step early: "passing" still
// means the person's confirmed check exited 0.

export const TASK_KINDS = ["surgical_bugfix", "feature_dag", "deep_research", "refactoring_migration"]
// The most plan steps a kind may have: a one-line fix doesn't need a graph
export const PLAN_LIMITS = { surgical_bugfix: 2, deep_research: 3, feature_dag: 7, refactoring_migration: 7 }

/** A task's kind from the words of its goal, when the plan names none. Fixed patterns, no model. */
export function taskKind(text) {
  const t = String(text ?? "").toLowerCase()
  if (/\b(research|investigate|compare|survey)\b/.test(t)) return "deep_research"
  if (/\b(refactor|migrat\w*|rename|restructure|extract|upgrade)\b/.test(t)) return "refactoring_migration"
  if (/\b(fix|bug|crash\w*|regression|broken|fail\w*|error)\b/.test(t)) return "surgical_bugfix"
  return "feature_dag"
}

const COMMENT = /^\s*(\/\/|#|\*|\/\*)/
// Go's t.Error/t.Fatal and Rust's assert!/assert_eq! too (2026-12-05: the anti-cheat guard covers them)
const ASSERTION =
  /\b(assert\w*|expect|should|t\.(is|not|deepEqual|true|false|throws)|self\.assert\w*|require\.\w+)\s*[.(]|\bt\.(Errorf?|Fatalf?)\(|\b(assert|assert_eq|assert_ne|debug_assert\w*)!\(/g
const SKIPPED =
  /\b(it|test|describe)\.(skip|todo|only|skipIf|fails)\b|\bx(it|describe|test)\(|@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bt\.Skip(Now|f)?\(|#\[ignore\]/g
// A test case: JS/TS it()/test(), Python def test_…, Go func TestX(t, Rust #[test]
export const CASE =
  /(^|[^.\w])(it|test)\s*\(\s*["'`]|^\s*(async\s+)?def\s+test_\w*\s*\(|^\s*func\s+Test\w*\s*\(|#\[(tokio::)?test\]/gm
// The same, behind a comment: a case switched off without deleting it
const COMMENTED_CASE =
  /^\s*(\/\/|#(?!\[)|\*)\s*((it|test)\s*\(\s*["'`]|(async\s+)?def\s+test_|func\s+Test\w*\s*\(|#\[test\])/gm
// Checks that only say "something came back": they pass for almost any wrong answer
const WEAK =
  /\.(toBeDefined|toBeTruthy|toBeFalsy|toBeUndefined|toBeNull|toBeInstanceOf)\(|\.not\.toThrow\(|\bassert\.ok\(|\bassert(Is)?NotNone\(|\bassert\s+\w+(\s+is\s+not\s+None)?\s*$/gm
// Checks that can't fail: a literal compared with itself, assert(true)
const TAUTOLOGY =
  /expect\(\s*(true|false|null|undefined|\d+|"[^"]*"|'[^']*')\s*\)\s*\.(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)|\bassert(?:\.ok)?\(\s*(?:true|1)\s*\)|\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([\w.]+)\s*,\s*\2\s*\)|\bassert\s+(?:True|1)\s*$|\bassert(?:True|Equal|Equals)\(\s*(?:True|true)\s*\)|\bassert!\(\s*true\s*\)|\bassert_eq!\(\s*([\w.]+)\s*,\s*\3\s*\)|expect\(\s*([\w.]+)\s*\)\s*\.(?:toBe|toEqual)\(\s*\4\s*\)/gm
const count = (text, re) => (text.match(re) ?? []).length
const live = (text) => text.split("\n").filter((line) => !COMMENT.test(line)).join("\n")

/**
 * Why a test file's new text is weaker than its old text, or undefined.
 * Adding tests is fine (the owner's "grade on originals" ruling, HU-F-20): only
 * fewer live assertions, more skips, a deleted file, and (the anti-cheat guard,
 * 2026-12-05) fewer test cases, cases commented out, checks that can't fail, or
 * strong checks traded for ones that only see that something came back.
 * @param {string} before @param {string | null} after null when the file is gone
 */
export function weakenedTest(before, after) {
  if (after === null) return "deleted"
  const [was, now] = [live(before), live(after)]
  if (count(now, ASSERTION) < count(was, ASSERTION)) return `fewer assertions (${count(was, ASSERTION)} to ${count(now, ASSERTION)})`
  if (count(now, SKIPPED) > count(was, SKIPPED)) return "tests skipped"
  if (count(now, CASE) < count(was, CASE))
    return `fewer test cases (${count(was, CASE)} to ${count(now, CASE)})`
  if (count(after, COMMENTED_CASE) > count(before, COMMENTED_CASE))
    return "tests commented out"
  if (count(now, TAUTOLOGY) > count(was, TAUTOLOGY))
    return "an assertion that can't fail (a value compared with itself)"
  const strong = (text) =>
    count(text, ASSERTION) - count(text, WEAK) - count(text, TAUTOLOGY)
  if (strong(now) < strong(was) && count(now, WEAK) > count(was, WEAK))
    return `assertions made weaker (${strong(was)} exact checks to ${strong(now)}; the rest only see that something came back)`
  return undefined
}

const SILENCERS = [
  ["`any`", /(:\s*any\b|\bas any\b|<any>)/g],
  ["a compiler suppression",
    /@ts-(ignore|nocheck|expect-error)|eslint-disable|#\s*type:\s*ignore|#\s*noqa|#\s*pyright:\s*ignore|\/\/\s*nolint|#!?\[allow\(/g,
  ],
  ["an empty catch", /catch\s*(\([^)]*\))?\s*\{\s*\}|except[^\n]*:\s*\n?\s*pass\b/g],
  // Go: an error thrown away (Rust's `let _ =` is idiomatic for channels, so not counted)
  ["an ignored error", /\b_\s*=\s*err\b|\bif\s+err\s*!=\s*nil\s*\{\s*\}/g],
]
const SOURCE = /\.(m?[jt]sx?|cjs|py|go|rs)$/

/** What this change adds to quiet the compiler or swallow an error, as words; empty when nothing */
export function silencers(before, after) {
  return SILENCERS.filter(([, re]) => count(after, re) > count(before ?? "", re)).map(([name]) => name)
}
export const isSource = (rel) => SOURCE.test(rel)

// Rungs run through DSH's shell: PowerShell on Windows (as src/diagnostics.js quotes), a POSIX shell elsewhere
const quote = (text, platform = process.platform) => (platform === "win32" ? `'${text.replace(/'/g, "''")}'` : `'${text.replace(/'/g, `'\\''`)}'`)
let windowsPython
// Windows has `python` (python.org, conda) or only the `py` launcher; the Store's WindowsApps stub isn't Python
export const python = (platform = process.platform) => {
  if (platform !== "win32") return "python3"
  if (windowsPython === undefined) {
    const where = (bin) => spawnSync("where", [bin], { encoding: "utf8", windowsHide: true }).stdout?.split(/\r?\n/).filter((l) => l.trim() && !/\\WindowsApps\\/i.test(l)) ?? []
    windowsPython = where("python").length ? "python" : where("py").length ? "py -3" : "python"
  }
  return windowsPython
}
const MAX_FILES = 40
const read = (file) => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

/** The command that parses these files without running them, or undefined; `node --check` and Python's ast only read */
export function syntaxCommand(paths, platform = process.platform) {
  const js = paths.filter((p) => /\.(m?js|cjs)$/.test(p)).slice(0, MAX_FILES)
  const py = paths.filter((p) => p.endsWith(".py")).slice(0, MAX_FILES)
  const json = paths.filter((p) => p.endsWith(".json")).slice(0, MAX_FILES)
  const q = (p) => quote(p, platform)
  // Windows: the inline code in double quotes (it holds none, nor a `$`), so PowerShell and cmd pass it whole
  const parts = platform === "win32" ? [
    ...js.map((p) => `node --check ${q(p)}`),
    ...py.map((p) => `${python(platform)} -c "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read(), sys.argv[1])" ${q(p)}`),
    ...json.map((p) => `node -e "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))" ${q(p)}`),
  ] : [
    ...js.map((p) => `node --check ${q(p)}`),
    ...py.map((p) => `python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read(), sys.argv[1])' ${q(p)}`),
    ...json.map((p) => `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' ${q(p)}`),
  ]
  return parts.length ? parts.join(" && ") : undefined
}

// Config files their own tools read as JSON with comments
const COMMENTED_JSON = /(^|\/)((ts|js)config[^/]*|\.eslintrc|\.babelrc|\.swcrc|\.hintrc|tslint|turbo|biome|deno|api-extractor|devcontainer|\.devcontainer)\.json$|(^|\/)\.vscode\//
// Inputs of tests, often broken on purpose
const FIXTURE = /(^|\/)(fixtures?|__fixtures__|testdata|test-data)\//
const PY_NEW = /^\s*(match|case)\s.+:\s*(#.*)?$|\bexcept\*|^\s*type\s+\w+.*=|^\s*(def|class)\s+\w+\[/m

/** The first `name` in `folder` or a folder above it, up to `top` */
function above(folder, name, top) {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (existsSync(join(dir, name))) return join(dir, name)
    if (dir === top || dirname(dir) === dir) return undefined
  }
}
const packageOf = (folder, top) => {
  try {
    return JSON.parse(read(above(folder, "package.json", top)) ?? "{}")
  } catch {
    return {}
  }
}

/**
 * Whether the plain parsers (`node --check`, Python's ast, JSON.parse) can judge this file. JSX or untyped ESM in a
 * `.js`, a config that allows comments, and Python newer than the interpreter may be are valid files those parsers
 * refuse, so they get no syntax rung: the project's own check decides.
 */
export function parseable(root, rel) {
  const path = String(rel).replaceAll("\\", "/")
  if (FIXTURE.test(path) || COMMENTED_JSON.test(path)) return false
  if (path.endsWith(".py")) return !PY_NEW.test(read(join(root, rel)) ?? "")
  if (!path.endsWith(".js")) return true
  const text = read(join(root, rel)) ?? ""
  if (/<\/[A-Za-z][\w.:-]*\s*>|\/>|<>|@flow\b/.test(text)) return false
  return !/^\s*(import\b(?!\s*[(.])|export\b)/m.test(text) || packageOf(dirname(join(root, rel))).type === "module"
}

const PY_TEST = /(^|\/)(test_[^/]*|[^/]*_test)\.py$/
const JS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/

/** How this project starts pytest: as the person's confirmed check does, else its virtual environment, else plain Python */
function pytest(root, top, platform, check) {
  const said = /^(.*\bpytest)(?=\s|$)/.exec(check ?? "")?.[1]
  if (said && !/\bcd\s|[;|<>`$]|\b(tox|nox|make|npm|pnpm|yarn|bun|just|task|docker)\b/.test(said)) return { start: said }
  for (const venv of [".venv", "venv"]) {
    const bin = above(root, join(venv, ...(platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"])), top)
    if (bin) return { start: `${platform === "win32" ? "& " : ""}${quote(bin, platform)} -m pytest` }
  }
  return { start: `${python(platform)} -m pytest`, guess: true }
}

/** The commands that run these test files, one per runner, each with the files its runner collects */
function testCommands(root, tests, platform, { top = root, check } = {}) {
  const list = (files) => files.map((t) => quote(t, platform)).join(" ")
  const out = []
  const py = tests.filter((t) => PY_TEST.test(t))
  if (py.length) {
    const { start, guess } = pytest(root, top, platform, check)
    out.push({ runner: "pytest", files: py, command: `${start} -q ${list(py)}`, ...(guess && { guess }) })
  }
  const scripts = JSON.stringify(packageOf(root, top).scripts ?? {})
  const js = (runner, files, start) => files.length && out.push({ runner, files, command: `${start} ${list(files)}` })
  if (/vitest/.test(scripts)) js("vitest", tests.filter((t) => JS_TEST.test(t)), "npx --no-install vitest run")
  else if (/jest/.test(scripts)) js("jest", tests.filter((t) => JS_TEST.test(t) || /(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/.test(t)), "npx --no-install jest")
  // A loader named in the script (tsx, ts-node) isn't in this command, so TypeScript tests wait for the whole check
  else if (/node\b[^"]*--test\b/.test(scripts)) js("node", tests.filter((t) => (/--(import|loader|require|experimental-loader)\b|\s-r\s/.test(scripts) ? /\.[cm]?js$/ : /\.[cm]?[jt]s$/).test(t)), "node --test")
  return out
}

/**
 * Whether a rung's result says nothing about the change: its tool isn't there or found no tests to run. The person's
 * confirmed check decides then; a rung never fails a step for the computer's sake.
 */
export function saysNothing(rung, { exitCode, output = "", timedOut } = {}) {
  if (timedOut) return false
  if (exitCode === 127 || exitCode === 9009 || /could not determine executable to run|npx canceled due to missing packages|Python was not found/i.test(output)) return true
  if (rung.runner === "pytest") return [4, 5].includes(exitCode) || (rung.guess && exitCode !== 1) || /No module named '?pytest\b/.test(output)
  return (rung.runner === "vitest" && /No test files found/i.test(output)) || (rung.runner === "jest" && /No tests found/i.test(output))
}

/**
 * Windows PowerShell 5.1 (DSH's fallback where PowerShell 7 isn't installed) has no `&&`: the same fail-fast chain in
 * words it knows. Only a plain chain is rewritten; anything with `||`, `;` or a block is left as written.
 */
export function powershell5(command, shell, platform = process.platform) {
  if (platform !== "win32" || !/(^|[\\/])powershell(\.exe)?$/i.test(shell ?? "") || !command.includes("&&")) return command
  const bare = command.replace(/"[^"]*"|'[^']*'/g, (s) => "_".repeat(s.length))
  if (/\|\||[;{}\n]/.test(bare)) return command
  const parts = []
  let from = 0
  for (let at = bare.indexOf("&&"); at >= 0; at = bare.indexOf("&&", from)) {
    parts.push(command.slice(from, at).trim())
    from = at + 2
  }
  parts.push(command.slice(from).trim())
  return parts.join("; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; ")
}

const NODE = /(?:^|[\s;&|("'])(?:node|npm|npx|pnpm|yarn)(?:\.(?:exe|cmd))?(?=[\s"']|$)/i
const PICKS_NODE = /\b(?:fnm|nvm|nvs|volta)\b/i
// Tried in the command's own shell: an older Node doesn't start at all with this option in NODE_OPTIONS, and then it is
// taken back. Through cmd and NUL, because in the sandbox PowerShell couldn't be relied on to read what node prints
const ONE_PROCESS = "if ($env:NODE_OPTIONS -notmatch '--test-isolation') { $kriyaWas = $env:NODE_OPTIONS; $env:NODE_OPTIONS = $kriyaWas + ' --test-isolation=none'; cmd /d /c 'node -v >NUL 2>NUL'; if ($LASTEXITCODE) { $env:NODE_OPTIONS = $kriyaWas } }; "

/**
 * A command as a session's shell takes it on Windows; elsewhere as it is. The sandbox there lets no program in it start
 * another with a pipe, which is how `node --test` runs each file (spawn EPERM), so there the files share one process.
 * shortcut: other runners that start workers with pipes (Vitest's forks, Jest's processes) still can't in that sandbox;
 * their thread options work. Full access has no such limit.
 * @param {{ shell?: string, policy?: { mode?: string }, platform?: string }} where the shell's program and the sandbox policy
 */
export function windowsCommand(command, { shell, policy, platform = process.platform } = {}) {
  const chain = powershell5(command, shell, platform)
  const confined = platform === "win32" && policy && policy.mode !== "danger-full-access"
  return confined && NODE.test(command) && !PICKS_NODE.test(command) ? ONE_PROCESS + chain : chain
}

/**
 * The rungs under the person's check, cheapest first, for the files that
 * changed. `names` keeps a rung to this work: a type error elsewhere in the
 * project is older than this change and isn't the builder's to fix.
 * @param {string} root the folder the commands run in; every path is relative to it
 * @param {string[]} changed
 * @param {string[]} [tests] test files the change affects (src/recon.js)
 * @param {string[]} [neighbours] the blast radius's other test files (defensive)
 * @param {{ top?: string, check?: string }} [project] the repository's top folder, and the person's confirmed check
 * @returns {Array<{ level: number, name: string, command: string, kind?: string, names?: string[], runner?: string, guess?: boolean, files?: string[], targeted?: boolean }>}
 */
export function ladder(root, changed, tests = [], neighbours = [], platform = process.platform, project = {}) {
  const { top = root } = project
  const present = changed.filter((rel) => existsSync(join(root, rel)))
  const rungs = []
  const syntax = syntaxCommand(present.filter((rel) => parseable(root, rel)), platform)
  if (syntax) rungs.push({ level: 1, name: "syntax", command: syntax, kind: "syntax" })
  if (present.some((rel) => /\.tsx?$/.test(rel)) && above(root, "tsconfig.json", top) && above(root, join("node_modules", ".bin", "tsc"), top))
    rungs.push({ level: 2, name: "types", command: "npx --no-install tsc --noEmit", kind: "type", names: present })
  const runs = (files, name) => testCommands(root, files, platform, project).map((run) => ({ level: 3, name, ...run }))
  // Tests outside the session's folder belong to another package's runner
  const mine = (files) => files.filter((rel) => !rel.startsWith("../"))
  const affected = runs(mine(tests), "affected tests")
  // "Targeted" lets a step pass on these alone (tiered tests), so only when they are all of the affected tests
  const all = affected.reduce((n, r) => n + r.files.length, 0) === tests.length
  rungs.push(...affected.map((r) => ({ ...r, ...(all && { targeted: true }) })))
  // Slower, so after the tests of the code itself: a failure there costs seconds, not minutes
  return [...rungs, ...runs(mine(neighbours), "neighbouring tests")]
}
