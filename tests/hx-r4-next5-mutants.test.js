import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { verifyTool } from "../plugins/loop/index.js"
import { mutants, mutantsText, mutations } from "../src/mutants.js"
import { personRun } from "../src/starter.js"
import { git, put, repo } from "./fixtures/hx/exits.js"

// Harness 4.0 Wave N5, H4-34: would the tests notice. Real Git, real node --test, in a throwaway copy; the person's
// files are byte for byte what they were.

// Inside node --test, a nested `node --test` reports to this one and exits 0 whatever happens
delete process.env.NODE_TEST_CONTEXT

const BIN = fileURLToPath(new URL("../bin/kriya.js", import.meta.url))
const PKG = '{"type":"module","scripts":{"test":"node --test"}}'
const BEFORE = "export const fee = (n) => n\n"
const AFTER = "export function fee(n) {\n  if (n >= 100) return n - 10\n  return n\n}\n"
const suite = (cases) => `import assert from "node:assert/strict"\nimport { test } from "node:test"\nimport { fee } from "../src/fee.js"\ntest("fee", () => {\n${cases.map(([n, want]) => `  assert.equal(fee(${n}), ${want})`).join("\n")}\n})\n`

function project(cases, more = {}) {
  const dir = repo({ "package.json": PKG, "src/fee.js": BEFORE, "test/fee.test.js": suite([[5, 5]]) })
  put(dir, { "src/fee.js": AFTER, "test/fee.test.js": suite(cases), ...more })
  return dir
}
/** Every file of the folder but Git's own, by content */
function hashes(dir, rel = "") {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const at = join(rel, e.name)
    if (e.name === ".git") return []
    return e.isDirectory() ? hashes(dir, at) : [`${at} ${createHash("sha256").update(readFileSync(join(dir, at))).digest("hex")}`]
  })
}
const state = (dir) => [hashes(dir).join("\n"), git(dir, "rev-parse", "HEAD").out, git(dir, "status", "--porcelain=v2").out, git(dir, "worktree", "list").out, git(dir, "for-each-ref").out]

test("H4-34a: a boundary no test looks at is shown; one they look at is clean; the person's files don't change", { timeout: 120_000 }, async () => {
  const loose = project([[5, 5], [200, 190]])
  const before = state(loose)
  const found = await mutants({ cwd: loose, run: personRun })
  assert.equal(found.outcome, "survivors")
  assert.ok(found.survivors.some((s) => s.was === ">=" && s.to === ">" && s.line === 2), JSON.stringify(found.survivors))
  assert.ok(found.survivors.some((s) => s.was === "100" && s.to === "101"))
  const said = mutantsText(found)
  assert.match(said, /src\/fee\.js:2 `>=` changed to `>`/)
  assert.match(said, /equivalent.*finding, not a verdict/)
  assert.deepEqual(state(loose), before)

  const tight = project([[5, 5], [200, 190], [100, 90], [99, 99]])
  const clean = await mutants({ cwd: tight, run: personRun })
  assert.equal(clean.outcome, "clean", mutantsText(clean))
  assert.ok(clean.tried >= 3 && clean.caught === clean.tried, mutantsText(clean))
  assert.doesNotMatch(mutantsText(clean), /equivalent|verdict|safe/)
})

test("H4-34a: a copy checked out with other line ends than the person's file still gets every change", { timeout: 120_000 }, async () => {
  const dir = project([[5, 5], [200, 190]])
  // Git for Windows' default: the file here has LF, the throwaway copy gets CRLF
  git(dir, "config", "core.autocrlf", "true")
  const found = await mutants({ cwd: dir, run: personRun })
  assert.equal(found.outcome, "survivors", mutantsText(found))
  assert.ok(found.survivors.some((s) => s.was === ">=" && s.to === ">" && s.line === 2), JSON.stringify(found.survivors))
})

test("H4-34b: a flaky suite, a failing one and no tests are said, never read as covered", { timeout: 120_000 }, async () => {
  const counter = join(mkdtempSync(join(tmpdir(), "kriya-n5-mut-")), "n")
  const flaky = `import fs from "node:fs"\nimport { test } from "node:test"\nimport "../src/fee.js"\ntest("coin", () => {\n  let n = 0\n  try { n = Number(fs.readFileSync(${JSON.stringify(counter)}, "utf8")) } catch {}\n  fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1))\n  if (n % 2) throw new Error("flaky")\n})\n`
  const dir = project([[5, 5]], { "test/fee.test.js": flaky })
  const found = await mutants({ cwd: dir, run: personRun })
  assert.equal(found.outcome, "can't tell")
  assert.match(mutantsText(found), /can't tell, the tests gave both answers/)
  assert.match((await mutants({ cwd: project([[5, 4]]), run: personRun })).why, /fail with nothing changed/)
  const untested = repo({ "package.json": PKG, "src/fee.js": BEFORE })
  put(untested, { "src/fee.js": AFTER })
  assert.equal((await mutants({ cwd: untested, run: personRun })).outcome, "not checked")
})

test("H4-34c: the five minutes are a limit, at most twelve are tried, and a link is never written through", { timeout: 120_000 }, async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `export const v${i} = (n) => n > ${i + 2}`).join("\n")
  const dir = project([[5, 5], [200, 190]], { "src/many.js": `${lines}\n`, "test/many.test.js": 'import "../src/many.js"\n' })
  let runs = 0
  const counted = async () => (runs++, { exitCode: 0, timedOut: false, output: "" })
  const many = await mutants({ cwd: dir, run: counted })
  assert.equal(many.tried, 12)
  assert.ok(many.notTried > 0)
  assert.match(mutantsText(many), /and \d+ more[\s\S]*weren't tried/)
  let clock = 0
  const out = await mutants({ cwd: dir, run: async () => ((clock += 100_000), { exitCode: 0, timedOut: false, output: "" }), now: () => clock })
  assert.ok(out.tried <= 1 && out.notTried > 0, JSON.stringify(out))
  // The time gone before the first change: nothing tried is never "clean"
  clock = 0
  const none = await mutants({ cwd: dir, run: async () => ((clock += 150_000), { exitCode: 0, timedOut: false, output: "" }), now: () => clock })
  assert.ok(none.outcome === "can't tell" && none.tried === 0 && none.notTried > 0, JSON.stringify(none))

  if (process.platform === "win32") return
  const outside = join(mkdtempSync(join(tmpdir(), "kriya-n5-link-")), "mine.js")
  put(join(outside, ".."), { "mine.js": "export const z = (n) => n > 1\n" })
  const linked = project([[5, 5]])
  symlinkSync(outside, join(linked, "src/link.js"))
  const at = statSync(outside).mtimeMs
  await mutants({ cwd: linked, run: counted })
  assert.equal(statSync(outside).mtimeMs, at)
})

test("H4-34d: the changes read tokens, not text: strings, generics and Python words", () => {
  const all = (rel, text) => mutations(rel, text, new Set(text.split("\n").map((_, i) => i + 1))).map((m) => `${m.was}→${m.to}`)
  assert.deepEqual(all("a.ts", 'const s = "a > 1 && b"\nconst x: Array<string> = []\nimport "p2"\n// n > 3\n'), [])
  assert.deepEqual(all("a.js", "if (a && b > 2) go()\n"), ["a && b > 2→false", "&&→||", ">→>=", "2→3"])
  assert.deepEqual(all("a.py", "if a and b <= 4:\n    pass\n"), ["a and b <= 4→False", "and→or", "<=→<", "4→5"])
})

test("H4-34e: kriya verify mutants in a terminal, and kriya_verify's parameters are as before under gates too", { timeout: 120_000 }, async () => {
  const dir = project([[5, 5], [200, 190]])
  const out = execFileSync(process.execPath, [BIN, "verify", "mutants"], { cwd: dir, encoding: "utf8" })
  assert.match(out, /`>=` changed to `>`/)
  assert.deepEqual(Object.keys(verifyTool({ mutants: async () => "" }).parameters.properties), ["step"])
})

test("H4-34f: only the changed lines are changed by the check", () => {
  const made = mutations("src/a.js", "export const a = (n) => n > 1\nexport const b = (n) => n > 2\n", new Set([2]))
  assert.ok(made.length > 0)
  assert.deepEqual([...new Set(made.map((m) => m.line))], [2])
})
