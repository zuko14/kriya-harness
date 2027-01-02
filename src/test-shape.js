import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"

// Test-output shaping (Harness 3.0 HX11, switch context-engine; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §3.5): a failing run of a known test runner
// (node --test, vitest, jest, pytest, go test, cargo test, dotnet test, PHPUnit, RSpec, Gradle, Maven) is reduced by code to its counts, each
// failing test's name, its first assertion line and file:line; the full output is saved under
// ~/.kriya/out/<session>/<n>.log and its path given, so nothing is lost. Unknown runners and
// passing runs are left as they are (the pruner's head and tail still apply).

export const MAX_FAILURES = 12
export const MAX_TEXT = 2000
/** Each known runner, as its output is headed */
export const RUNNERS = Object.freeze({ node: "node --test", vitest: "vitest", jest: "jest", pytest: "pytest", go: "go test", cargo: "cargo test", dotnet: "dotnet test", phpunit: "PHPUnit", rspec: "RSpec", gradle: "Gradle test", maven: "Maven test" })

const ANSI = /\x1b\[[0-9;]*m/g
const LOC = /(\/?(?:[\w.-]+[\\/])*[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|swift)):(\d+)/

/** Which runner printed this, from the command and its output; undefined when unknown */
export function detectRunner(command, output) {
  const c = String(command ?? "")
  const o = String(output ?? "")
  if (/\bcargo\s+(?:\S+\s+)*test\b/.test(c) || /^test result: (?:ok|FAILED)\./m.test(o)) return "cargo"
  if (/\bgo\s+test\b/.test(c) || /^--- FAIL: /m.test(o)) return "go"
  if (/\bpytest\b|python\d?\s+-m\s+pytest/.test(c) || /^=+ .*(?:failed|passed).* in [\d.]+s/m.test(o)) return "pytest"
  // Before jest: PHPUnit's last line begins "Tests: 3" too
  if (/\bdotnet\s+test\b/.test(c) || /^(?:Failed|Passed)!\s+- Failed:|^Test summary: total: \d/m.test(o)) return "dotnet"
  if (/\bphpunit\b/.test(c) || /^PHPUnit \d+\.\d+/m.test(o)) return "phpunit"
  if (/\brspec\b/.test(c) || /^\d+ examples?, \d+ failures?/m.test(o)) return "rspec"
  if (/\bgradlew?(?:\.bat)?\s+(?:\S+\s+)*\S*test\b/i.test(c) || /^> Task :\S*[Tt]est\S* FAILED|^\d+ tests? completed, \d+ failed/m.test(o)) return "gradle"
  if (/\bmvnw?(?:\.cmd)?\s+(?:\S+\s+)*(?:test|verify|package|install)\b/.test(c) || /^\[(?:INFO|ERROR|WARNING)\] Tests run: \d/m.test(o)) return "maven"
  if (/\bvitest\b/.test(c) || /^\s*Test Files\s+\d/m.test(o)) return "vitest"
  if (/\bjest\b/.test(c) || /^Tests:\s+\d/m.test(o)) return "jest"
  if (/\bnode\s+(?:\S+\s+)*--test\b/.test(c) || /^ℹ fail \d+|^TAP version 1[34]/m.test(o)) return "node"
  return undefined
}

// Success receipts never retain stdout. A package count isn't a test count.
export function passingTests(command, output) {
  const text = String(output ?? "").slice(-128_000).replace(ANSI, "")
  const runner = detectRunner(command, text) ?? "unknown"
  const noCases = /^(?:=+\s*)?(?:collected 0 items|no tests (?:ran|found)|no test files found|(?:ℹ|#) tests 0\b|Tests:?\s+0 total)/im.test(text)
  const summary = ["pytest", "jest", "vitest"].includes(runner) && text.split("\n").findLast(line => runner === "pytest" ? /\d+ (?:passed|failed|skipped).* in [\d.]+s/.test(line) : /^\s*Tests:?\s+\d/.test(line))
  const parsed = parseFailures(runner, summary || text)
  const passed = parsed.passed
  const failed = num(/(\d+) failed/, summary ?? "") ?? parsed.failed
  const packages = runner === "go" ? (text.match(/^ok\s+\S+/gm) ?? []).length : 0
  const skipped = runner === "go" ? (text.match(/^\s*--- SKIP: /gm) ?? []).length :
    runner === "node" ? num(/^(?:ℹ|#) skipped (\d+)/m, text) : num(/(\d+) skipped/, summary ?? "")
  const empty = noCases || (passed === 0 && !skipped && !failed) ||
    (runner === "go" && !passed && !failed && !skipped && /\[no (?:test files|tests to run)\]/.test(text) &&
      !text.split("\n").some(line => /^ok\s+/.test(line) && !line.includes("[no tests to run]")))
  const known = empty || passed != null || failed > 0 || skipped > 0
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null
  return { runner, passed: count(passed ?? (known ? 0 : null)), failed: count(known || packages ? failed ?? 0 : null),
    skipped: count(known ? skipped ?? 0 : null), ...(packages && { packages }), ...(empty && { warning: "Zero tests collected" }) }
}

const firstLoc = (lines) => {
  for (const l of lines) {
    const m = LOC.exec(l.replace(/file:\/\//, "").replace(/:line (\d+)/, ":$1"))
    if (m && !/node_modules|node:internal/.test(l)) return `${m[1]}:${m[2]}`
  }
  return undefined
}
const firstAssert = (lines) => lines.map((l) => l.trim()).find((l) => /assert|expect|Error|panicked|failed|!=|==/i.test(l) && !/^at /.test(l))?.slice(0, 200)
const num = (re, text) => {
  const m = re.exec(text)
  return m ? Number(m[1]) : undefined
}

/** Failing tests (name, first assertion, location) and counts, per runner */
export function parseFailures(runner, output) {
  const text = String(output ?? "").replace(ANSI, "")
  // Windows runners print CRLF: a kept "\r" breaks every `$`-anchored pattern below
  const lines = text.split(/\r?\n/)
  const out = []
  const block = (start, isEnd) => {
    const body = []
    for (let i = start + 1; i < lines.length && body.length < 40 && !isEnd(lines[i]); i++) body.push(lines[i])
    return body
  }
  const add = (name, body) => out.length < MAX_FAILURES && out.push({ name: name.trim().slice(0, 160), assertion: firstAssert(body), at: firstLoc(body) })
  let counts = {}
  if (runner === "node") {
    // The spec reporter repeats failures under "✖ failing tests:"; read the part after it when present
    const from = Math.max(0, lines.findIndex((l) => /^✖ failing tests:/.test(l)))
    lines.forEach((l, i) => {
      const m = /^\s*✖ (.+?)(?: \([\d.]+m?s\))?$/.exec(l)
      if (!(i > from && m) || /failing tests:/.test(l)) return
      // Its own place is on the line before it ("test at <file>:<line>"); the next one's isn't part of it
      const body = block(i, (x) => /^\s*✖ |^test at /.test(x))
      add(m[1], firstLoc(body) || !/^test at /.test(lines[i - 1] ?? "") ? body : [...body, lines[i - 1]])
    })
    // TAP, what Node 20 and 22 print when their output isn't a terminal
    if (/^TAP version/m.test(text))
      lines.forEach((l, i) => {
        const m = /^(\s*)not ok \d+ - (.+)$/.exec(l)
        if (!m || / # (?:TODO|SKIP)\b/i.test(l)) return
        const body = block(i, (x) => x.startsWith(`${m[1]}  ...`))
        // A parent fails only because a subtest did, and that one is listed itself
        if (body.some((x) => /failureType: 'subtestsFailed'/.test(x))) return
        const at = body.findIndex((x) => /^\s*error: /.test(x))
        const said = at < 0 ? undefined : /error: [|>]-?\s*$/.test(body[at]) ? body.slice(at + 1).find((x) => x.trim()) : body[at].replace(/^\s*error: /, "")
        if (out.length < MAX_FAILURES) out.push({ name: m[2].trim().slice(0, 160), assertion: said?.trim().replace(/^'|'$/g, "").slice(0, 200), at: firstLoc(body) })
      })
    // A file that couldn't load only says 'test failed'; why (a missing module, a syntax error) was printed before it
    for (const f of out) {
      if (!/^'?test failed'?$/.test(f.assertion ?? "")) continue
      const at = lines.findIndex((l) => /^(?:✖|not ok \d+ -) /.test(l) && l.includes(f.name))
      const from = lines.slice(0, Math.max(0, at)).findLastIndex((l) => /^(?:[✔✖]|(?:not )?ok \d+ -) /.test(l)) + 1
      const why = lines.slice(from, Math.max(0, at)).find((l) => /^(?:# )?(?:[A-Z]\w*)?Error(?: \[\w+\])?: /.test(l))
      if (why) f.assertion = why.replace(/^# /, "").slice(0, 500)
    }
    counts = { failed: num(/^(?:ℹ|#) fail (\d+)/m, text), passed: num(/^(?:ℹ|#) pass (\d+)/m, text) }
  } else if (runner === "vitest") {
    lines.forEach((l, i) => {
      const m = /^\s*(?:FAIL|×|✗)\s+(.+?)(?:\s+\d+m?s)?$/.exec(l)
      if (m && !/Test Files/.test(l)) add(m[1], block(i, (x) => /^\s*(?:FAIL|×|✗)\s/.test(x)))
    })
    counts = { failed: num(/^\s*Tests\s+(\d+) failed/m, text), passed: num(/(\d+) passed/m, (/^\s*Tests\s+.*$/m.exec(text) ?? [""])[0]) }
  } else if (runner === "jest") {
    lines.forEach((l, i) => {
      const m = /^\s*● (.+)$/.exec(l)
      if (m && !/Test suite failed to run/.test(l)) add(m[1].replace(/ › /g, " > "), block(i, (x) => /^\s*● /.test(x)))
    })
    counts = { failed: num(/^Tests:\s+(\d+) failed/m, text), passed: num(/^Tests:.*?(\d+) passed/m, text) }
  } else if (runner === "pytest") {
    for (const l of lines) {
      const m = /^FAILED (\S+?)(?: - (.*))?$/.exec(l)
      if (m) {
        const file = m[1].split("::")[0]
        const where = lines.find((x) => x.startsWith(`${file}:`) && /:\d+:/.test(x))
        out.length < MAX_FAILURES && out.push({ name: m[1], assertion: m[2]?.slice(0, 200), at: where ? firstLoc([where]) : undefined })
      }
    }
    counts = { failed: num(/(\d+) failed/, text), passed: num(/(\d+) passed/, text) }
  } else if (runner === "go") {
    lines.forEach((l, i) => {
      const m = /^\s*--- FAIL: (\S+)/.exec(l)
      if (m) add(m[1], block(i, (x) => /^\s*--- (?:FAIL|PASS)|^(?:FAIL|ok)\s/.test(x)))
    })
    counts = { failed: out.length, passed: (text.match(/^\s*--- PASS: /gm) ?? []).length || undefined }
  } else if (runner === "dotnet") {
    lines.forEach((l, i) => {
      const m = /^\s+Failed (\S.*?)(?: \[[^\]]*\])?$/.exec(l)
      if (!m) return
      const body = block(i, (x) => /^\s+(?:Failed|Passed) \S|^(?:Failed|Passed)!/.test(x))
      // The message is under its heading; the heading itself says "Error"
      const said = body.findIndex((x) => /^\s*Error Message:/.test(x))
      add(m[1], said < 0 ? body : body.slice(said + 1))
    })
    const sum = (re) => [...text.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0) || undefined
    counts = { failed: sum(/^(?:Failed|Passed)!\s+- Failed:\s+(\d+)/gm) ?? sum(/^Test summary: total: \d+, failed: (\d+)/gm), passed: sum(/^(?:Failed|Passed)!\s+- Failed:\s+\d+, Passed:\s+(\d+)/gm) ?? sum(/^Test summary:.*?succeeded: (\d+)/gm) }
  } else if (runner === "phpunit") {
    lines.forEach((l, i) => {
      const m = /^\d+\) (\S+::.+)$/.exec(l)
      if (m) add(m[1], block(i, (x) => /^\d+\) |^(?:FAILURES|ERRORS)!|^--$/.test(x)))
    })
    const bad = (num(/^Tests: .*?Failures: (\d+)/m, text) ?? 0) + (num(/^Tests: .*?Errors: (\d+)/m, text) ?? 0)
    const all = num(/^Tests: (\d+),/m, text)
    counts = { failed: bad || undefined, passed: all === undefined ? num(/^OK \((\d+) tests?,/m, text) : all - bad }
  } else if (runner === "rspec") {
    lines.forEach((l, i) => {
      const m = /^  \d+\) (.+)$/.exec(l)
      if (m) add(m[1], block(i, (x) => /^  \d+\) |^Finished in /.test(x)))
    })
    const total = num(/^(\d+) examples?,/m, text)
    const failed = num(/^\d+ examples?, (\d+) failures?/m, text)
    counts = { failed, passed: total === undefined ? undefined : total - (failed ?? 0) }
  } else if (runner === "gradle") {
    lines.forEach((l, i) => {
      const m = /^(\S.* > .+?) FAILED$/.exec(l)
      if (m && !m[1].startsWith("> Task")) add(m[1], block(i, (x) => !/^\s+\S/.test(x)))
    })
    const failed = num(/^\d+ tests? completed, (\d+) failed/m, text)
    const total = num(/^(\d+) tests? completed,/m, text)
    counts = { failed, passed: total === undefined || failed === undefined ? undefined : total - failed }
  } else if (runner === "maven") {
    lines.forEach((l, i) => {
      // Surefire 3 ("Class.test -- Time elapsed"), and 2 ("test(Class)  Time elapsed")
      const m = /^(?:\[ERROR\] )?(?!Tests run:)(\S+(?:\(\S+\))?)(?: --)?\s+Time elapsed:.*<<< (?:FAILURE|ERROR)!/.exec(l)
      if (m) add(m[1], block(i, (x) => /<<< (?:FAILURE|ERROR)!|^\[(?:INFO|ERROR)\] /.test(x)))
    })
    const end = [...text.matchAll(/^\[(?:ERROR|WARNING|INFO)\] Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)\s*$/gm)]
    const sum = (at) => end.reduce((n, m) => n + Number(m[at]), 0)
    counts = end.length ? { failed: sum(2) + sum(3), passed: sum(1) - sum(2) - sum(3) - sum(4) } : {}
  } else if (runner === "cargo") {
    lines.forEach((l, i) => {
      const m = /^---- (\S+) stdout ----$/.exec(l)
      if (m) add(m[1], block(i, (x) => /^---- |^failures:$/.test(x)))
    })
    counts = { failed: num(/test result: FAILED\. \d+ passed; (\d+) failed/, text), passed: num(/test result: \w+\. (\d+) passed/, text) }
  }
  return { failures: out, ...counts }
}

/**
 * The first failing test in a check's output, or in the part of it that a record keeps: there the lines a runner is
 * known by can be gone, so each runner's own form is tried. Vitest and Node come last: Jest prints their marks too.
 * @returns {{ name: string, assertion?: string, at?: string } | undefined}
 */
export function firstFailure(command, output) {
  // Node's list needs a line before it
  const text = `\n${output ?? ""}`
  for (const runner of new Set([detectRunner(command, text), "pytest", "go", "cargo", "dotnet", "phpunit", "rspec", "gradle", "maven", "jest", "vitest", "node"])) {
    const found = runner && parseFailures(runner, text).failures[0]
    // A kept part can lack the assertion's own line; the runner's count is no assertion
    if (found) return /^Tests?:?\s+\d+ failed/.test(found.assertion ?? "") ? { ...found, assertion: undefined } : found
  }
  return undefined
}

/** The next log path for a session's full output: ~/.kriya/out/<session>/<n>.log */
export function saveFull(session, output, home = kriyaHome()) {
  const name = String(session).replace(/[^\w.-]/g, "_").slice(0, 80)
  if (!name || name === "." || name === "..") throw new Error("Invalid output session")
  const dir = join(home, "out", name)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let n = 1
  try {
    n = readdirSync(dir).filter((f) => /^\d+\.log$/.test(f)).length + 1
  } catch {
    // A fresh folder
  }
  for (;;) {
    const path = join(dir, `${n++}.log`)
    try {
      writeFileSync(path, output, { mode: 0o600, flag: "wx" })
      return path
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
  }
}

/**
 * The shaped text of a failing test run, or undefined (unknown runner, nothing parsed, or a pass).
 * @param {{ command?: string, output: string, exitCode?: number, session: string, home?: string }} run
 */
export function shapeTestOutput({ command, output, exitCode, session, home }) {
  if (exitCode === 0) return undefined
  const runner = detectRunner(command, output)
  if (!runner) return undefined
  const parsed = parseFailures(runner, output)
  if (!parsed.failures.length) return undefined
  const path = saveFull(session, String(output), home)
  const head = `${RUNNERS[runner]}: ${parsed.failed ?? parsed.failures.length} failed${parsed.passed !== undefined ? `, ${parsed.passed} passed` : ""}${exitCode !== undefined ? ` (exit ${exitCode})` : ""}. Full output: ${path}`
  const rows = parsed.failures.map((f) => `✖ ${f.name}${f.assertion ? `\n    ${f.assertion}` : ""}${f.at ? `\n    at ${f.at}` : ""}`)
  let text = [head, ...rows].join("\n")
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 40)}\n… (more in the full output)`
  return { text, runner, path, failures: parsed.failures.length, first: parsed.failures[0] }
}
