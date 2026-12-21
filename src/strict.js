import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

// The strict loop (KRIYA_STRICT_LOOP=on, `--strict-loop`; Kriya repository,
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
const CASE =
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
const python = (platform = process.platform) => {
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
    ...js.map((p) => `node --check ${quote(p)}`),
    ...py.map((p) => `python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read(), sys.argv[1])' ${quote(p)}`),
    ...json.map((p) => `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' ${quote(p)}`),
  ]
  return parts.length ? parts.join(" && ") : undefined
}

/** How this project runs named test files, or undefined when it can't be told */
function testCommand(root, tests, platform = process.platform) {
  const scripts = (() => {
    try {
      return JSON.stringify(JSON.parse(read(join(root, "package.json")) ?? "{}").scripts ?? {})
    } catch {
      return "{}"
    }
  })()
  const files = tests.map((t) => quote(t, platform)).join(" ")
  // Before the JS runners: a polyglot repository's Python tests never go to vitest or jest
  if (tests.every((t) => t.endsWith(".py"))) return `${python(platform)} -m pytest -q ${files}`
  if (/vitest/.test(scripts)) return `npx --no-install vitest run ${files}`
  if (/jest/.test(scripts)) return `npx --no-install jest ${files}`
  if (/node --test/.test(scripts)) return `node --test ${files}`
  return undefined
}

/**
 * The rungs under the person's check, cheapest first, for the files that
 * changed. `names` keeps a rung to this work: a type error elsewhere in the
 * project is older than this change and isn't the builder's to fix.
 * @param {string} root the repository's top folder
 * @param {string[]} changed paths relative to it
 * @param {string[]} [tests] test files the change affects (src/recon.js)
 * @param {string[]} [neighbours] the blast radius's other test files (defensive)
 * @returns {Array<{ level: number, name: string, command: string, kind?: string, names?: string[] }>}
 */
export function ladder(root, changed, tests = [], neighbours = [], platform = process.platform) {
  const present = changed.filter((rel) => existsSync(join(root, rel)))
  const rungs = []
  const syntax = syntaxCommand(present, platform)
  if (syntax) rungs.push({ level: 1, name: "syntax", command: syntax, kind: "syntax" })
  if (present.some((rel) => /\.tsx?$/.test(rel)) && existsSync(join(root, "tsconfig.json")) && existsSync(join(root, "node_modules", ".bin", "tsc")))
    rungs.push({ level: 2, name: "types", command: "npx --no-install tsc --noEmit", kind: "type", names: present })
  if (tests.length) {
    const command = testCommand(root, tests.slice(0, 10), platform)
    if (command) rungs.push({ level: 3, name: "affected tests", command, targeted: true })
  }
  // Slower, so after the tests of the code itself: a failure there costs seconds, not minutes
  if (neighbours.length) {
    const command = testCommand(root, neighbours, platform)
    if (command) rungs.push({ level: 3, name: "neighbouring tests", command })
  }
  return rungs
}
