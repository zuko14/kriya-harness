import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"

// Test-output shaping (Harness 3.0 HX11, switch context-engine; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §3.5): a failing run of a known test runner
// (node --test, vitest, jest, pytest, go test, cargo test) is reduced by code to its counts, each
// failing test's name, its first assertion line and file:line; the full output is saved under
// ~/.kriya/out/<session>/<n>.log and its path given, so nothing is lost. Unknown runners and
// passing runs are left as they are (the pruner's head and tail still apply).

export const MAX_FAILURES = 12
export const MAX_TEXT = 2000

const ANSI = /\x1b\[[0-9;]*m/g
const LOC = /(\/?(?:[\w.-]+[\\/])*[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs)):(\d+)/

/** Which runner printed this, from the command and its output; undefined when unknown */
export function detectRunner(command, output) {
  const c = String(command ?? "")
  const o = String(output ?? "")
  if (/\bcargo\s+(?:\S+\s+)*test\b/.test(c) || /^test result: (?:ok|FAILED)\./m.test(o)) return "cargo"
  if (/\bgo\s+test\b/.test(c) || /^--- FAIL: /m.test(o)) return "go"
  if (/\bpytest\b|python\d?\s+-m\s+pytest/.test(c) || /^=+ .*(?:failed|passed).* in [\d.]+s/m.test(o)) return "pytest"
  if (/\bvitest\b/.test(c) || /^\s*Test Files\s+\d/m.test(o)) return "vitest"
  if (/\bjest\b/.test(c) || /^Tests:\s+\d/m.test(o)) return "jest"
  if (/\bnode\s+(?:\S+\s+)*--test\b/.test(c) || /^ℹ fail \d+|^TAP version 1[34]/m.test(o)) return "node"
  return undefined
}

const firstLoc = (lines) => {
  for (const l of lines) {
    const m = LOC.exec(l.replace(/file:\/\//, ""))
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
  } else if (runner === "cargo") {
    lines.forEach((l, i) => {
      const m = /^---- (\S+) stdout ----$/.exec(l)
      if (m) add(m[1], block(i, (x) => /^---- |^failures:$/.test(x)))
    })
    counts = { failed: num(/test result: FAILED\. \d+ passed; (\d+) failed/, text), passed: num(/test result: \w+\. (\d+) passed/, text) }
  }
  return { failures: out, ...counts }
}

/** The next log path for a session's full output: ~/.kriya/out/<session>/<n>.log */
export function saveFull(session, output, home = kriyaHome()) {
  const dir = join(home, "out", String(session).replace(/[^\w.-]/g, "_").slice(0, 80))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let n = 1
  try {
    n = readdirSync(dir).filter((f) => /^\d+\.log$/.test(f)).length + 1
  } catch {
    // A fresh folder
  }
  const path = join(dir, `${n}.log`)
  writeFileSync(path, output, { mode: 0o600 })
  return path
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
  const head = `${runner === "node" ? "node --test" : runner === "go" ? "go test" : runner === "cargo" ? "cargo test" : runner}: ${parsed.failed ?? parsed.failures.length} failed${parsed.passed !== undefined ? `, ${parsed.passed} passed` : ""}${exitCode !== undefined ? ` (exit ${exitCode})` : ""}. Full output: ${path}`
  const rows = parsed.failures.map((f) => `✖ ${f.name}${f.assertion ? `\n    ${f.assertion}` : ""}${f.at ? `\n    at ${f.at}` : ""}`)
  let text = [head, ...rows].join("\n")
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 40)}\n… (more in the full output)`
  return { text, runner, path, failures: parsed.failures.length }
}
