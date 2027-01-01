import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { syntaxEvidence, compareSyntax } from "../src/syntax-evidence.js"
import { envCompleteness } from "../src/release.js"

const file = "É.test.ts"
const before = 'const key: string = "東京";\ntest(key, () => { expect(total()).toBe(2) })'
const compare = (after) => compareSyntax(file, before, after)
test("H41-10 moved assertion retains owner, path case and Unicode across CRLF", () => {
  const moved = compare("\r\n" + before.replace("expect", "\r\nexpect"))
  assert.equal(moved.parseState, "parsed")
  assert.deepEqual(moved.unmatched, [])
  assert.deepEqual(syntaxEvidence(file, before), syntaxEvidence(file, before.replaceAll("\n", "\r\n")))
  assert.equal(syntaxEvidence(file, before).assertions[0].file, file)
  assert.notDeepEqual(syntaxEvidence(file.toLowerCase(), before), syntaxEvidence(file, before))
})
test("H41-10 unrelated addition cannot mask deletion or changed owner, matcher or multiplicity", () => {
  for (const [a, b] of [
    ["total", "other"],
    ["東京", "Kyoto"],
    ["toBe", "toEqual"],
  ]) {
    assert.equal(compare(before.replace(a, b)).unmatched.length, 1)
  }
  assert.equal(compareSyntax(file, "assert.ok(x); assert.ok(x)", "assert.ok(x)").unmatched.length, 1)
})
test("H41-10 public names only, const aliases and lexical process shadowing", () => {
  const e = syntaxEvidence(
    file,
    'const env = process.env; const { API_KEY: x = "private", NEXT } = env; function f(process) { return process.env.FAKE }',
  )
  assert.deepEqual(
    e.reads.map((x) => x.envName),
    ["API_KEY", "NEXT"],
  )
  assert.doesNotMatch(JSON.stringify(e), /private|FAKE/)
  for (const src of [
    "{ process.env.X; const process = {} }",
    "const process = {}; process.env.X",
    "(process => process.env.X)({})",
    "// process.env.X",
  ]) {
    assert.deepEqual(syntaxEvidence(file, src).reads, [])
  }
})
test("H41-10 uncertain syntax stays unknown, even alongside a real loss", () => {
  for (const code of ["if (", "process.env[name]", "let e = process.env; e.X", "const e = flag ? process.env : other; e.X"]) {
    assert.equal(compare(code).parseState, "unknown")
  }
  assert.equal(compare(before.replace("total", "other") + "; process.env[k]").unmatched.length, 1)
})
test("H41-10 release review includes destructured keys and unresolved evidence without source", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kriya-env-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, "env.ts"), "const { LIVE } = process.env; function f(process) { return process.env.FALSE }")
  assert.match(envCompleteness(root).detail, /LIVE/)
  assert.doesNotMatch(envCompleteness(root).detail, /FALSE/)
  writeFileSync(join(root, "env.ts"), "process.env[secretValue]")
  const result = envCompleteness(root)
  assert.equal(result.status, "not_checked")
  assert.doesNotMatch(result.detail, /secretValue/)
})

test("H41-10 labeled corpus precision on environment and assertion fixtures", (t) => {
  const env = [
    ["process.env.LIVE", ["LIVE"]],
    ["const { API_KEY: renamed } = process.env", ["API_KEY"]],
    ["const cfg = process.env; cfg.PORT", ["PORT"]],
    ["import.meta.env.NAME", ["NAME"]],
    ['process.env["FOO"]', ["FOO"]],
    ["function f(process){return process.env.KEY}", []],
    ["let process; process.env.KEY", []],
    ["{ const process = {}; process.env.BAD } process.env.OK", ["OK"]],
    ['"process.env.BAD"; // process.env.NO', []],
    ["try {} catch(process) {process.env.NOT_REAL}", []],
  ]
  for (const [source, keys] of env) {
    const e = syntaxEvidence("a.js", source)
    assert.equal(e.parseState, "parsed", source)
    assert.deepEqual(
      e.reads.map((r) => r.envName),
      keys,
      source,
    )
  }
  const losses = [
    ["expect(other()).toBe(2)", true],
    ["expect(total()).toEqual(2)", true],
    ["assert.ok(total())", true],
    ["expect(total()).toBe(2)", false],
    ["\nexpect(total()).toBe(2); assert.ok(x)", false],
  ]
  for (const [candidate, lost] of losses) assert.equal(!!compare(before.replace("expect(total()).toBe(2)", candidate)).unmatched.length, lost)
  t.diagnostic("Public names 6/6 correct, unmatched assertions 3/3 correct on 15 labeled cases")
})

test("H41-10 unsupported assertions and aliases cannot silently pass", () => {
  for (const code of [
    "const a = cond ? assert : foo; a.ok(x)",
    "expect(x).not.toBe(1)",
    "expect(x)[name](1)",
    'import process from "node:process"; process.env.A',
    "const run = process.env; use(run)",
  ]) {
    assert.equal(syntaxEvidence(file, code).parseState, "unknown", code)
  }
})

test(
  "Audit H41-10 release review stops at symlinks and never imports outside key names",
  { skip: process.platform === "win32" },
  async (t) => {
    const { symlinkSync } = await import("node:fs")
    const root = mkdtempSync(join(tmpdir(), "syntax-root-"))
    const outside = mkdtempSync(join(tmpdir(), "syntax-out-"))
    for (const dir of [root, outside]) t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(outside, "app.js"), "process.env.OUTSIDE")
    symlinkSync(outside, join(root, "external"))
    const review = envCompleteness(root)
    assert.equal(review.status, "not_checked")
    assert.doesNotMatch(review.detail, /OUTSIDE/)
  },
)
