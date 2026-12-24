import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { modeEndHook } from "../plugins/loop/index.js"
import { loadCustomModes } from "../src/custom-modes.js"
import { turnStart } from "../src/exit-checks.js"
import { hunksOf, parseSplit } from "../src/split.js"
import { confirmCheck } from "../src/verify.js"
import { NEW_MODES, WORK_MODES } from "../src/work.js"
import { git, look, put, repo } from "./fixtures/hx/exits.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Wave N5: the Split, Legacy and Contract modes (M4-03 to M4-05) and their two new exit checks, on real Git.

delete process.env.NODE_TEST_CONTEXT
const ROOT = fileURLToPath(new URL("..", import.meta.url))
const lines = (n, more = {}) => `${Array.from({ length: n }, (_, i) => more[i + 1] ?? `line ${i + 1}`).join("\n")}\n`
const PNG = (byte) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, byte, 1, 2])

/** A change of four kinds: two hunks in one file, one new file, one deleted, one binary; CRLF and no final newline too */
function work() {
  const dir = repo({ "a.txt": lines(40), "b.txt": "one\r\ntwo\r\nthree", "gone.txt": "bye\n", "logo.png": "" })
  put(dir, { "logo.png": PNG(1) })
  git(dir, "commit", "-qam", "logo")
  confirmCheck(dir, "node -e 0")
  put(dir, { "a.txt": lines(40, { 3: "changed near the top", 35: "changed near the bottom" }), "b.txt": "one\r\ntwo\r\nTHREE", "gone.txt": null, "logo.png": PNG(2), "new.txt": "fresh\n" })
  return dir
}
const split = (body, base = "HEAD") => `Here is the split.\n\n\`\`\`split ${base}\n${body}\n\`\`\`\n`
const THREE = "## the top\na.txt#1\n## the bottom and the logo\na.txt#2\nlogo.png\n## the rest\nb.txt#1\ngone.txt\nnew.txt"
const same = async (dir, text, start, more = {}) => (await look(dir, ["same-tree"], start, { text, ...more }))["same-tree"]
const branches = (dir) => git(dir, "for-each-ref", "--format=%(refname:short)", "refs/heads/kriya").out.split("\n").filter(Boolean)
const state = (dir) => [git(dir, "rev-parse", "HEAD").out, git(dir, "symbolic-ref", "HEAD").out, git(dir, "status", "--porcelain=v2").out, git(dir, "worktree", "list").out]

test("M4-03: three parts, a hunk each way, a binary file and CRLF: the original tree, each part checked, nothing moved", { timeout: 120_000 }, async () => {
  const dir = work()
  const start = await turnStart(dir)
  const before = state(dir)
  const found = await same(dir, split(THREE), start)
  assert.equal(found.state, "pass", found.why)
  const made = branches(dir)
  assert.equal(made.length, 3)
  assert.equal(git(dir, "rev-parse", `${made[2]}^{tree}`).out, start.tree)
  assert.equal(git(dir, "rev-parse", `${made[0]}~1`).out, git(dir, "rev-parse", "HEAD").out)
  assert.match(git(dir, "show", "--stat", "--format=%s", made[0]).out, /^the top[\s\S]*a\.txt \| +2 /)
  assert.deepEqual(state(dir), before)
  // A second look finds its own branches and makes no more
  assert.equal((await same(dir, split(THREE), start)).state, "pass")
  assert.equal(branches(dir).length, 3)
})

test("M4-03: a lost hunk is caught by the tree hash and named; no branch is made", { timeout: 120_000 }, async () => {
  const dir = work()
  const start = await turnStart(dir)
  const lost = await same(dir, split(THREE.replace("a.txt#2\n", "")), start)
  assert.equal(lost.state, "failed")
  assert.match(lost.why, /doesn't give the original tree: not in any part: a\.txt#2$/)
  assert.deepEqual(branches(dir), [])
  for (const [body, why] of [
    [THREE.replace("logo.png", "logo.png#1"), /logo\.png can only go whole/],
    [`${THREE}\n## again\na.txt#1`, /has no hunk 1 left/],
    [`${THREE}\nnope.txt`, /nope\.txt isn't changed/],
    ["a.txt", /each part starts with a `## title` line/],
  ]) {
    const found = await same(dir, split(body), start)
    assert.notEqual(found.state, "pass", body)
    assert.match(found.why, why)
  }
  assert.match((await same(dir, split(THREE, "--output=x"), start)).why, /no commit/)
  assert.equal((await same(dir, "no block here", start)).state, "not checked")
  put(dir, { "a.txt": "edited during the turn\n" })
  assert.match((await same(dir, split(THREE), start)).why, /files changed during this turn/)
})

test("M4-03: a part that needs another fails alone and is said with the part to join; dependent parts in order pass", { timeout: 120_000 }, async () => {
  const dir = repo({ "check.js": 'require("./use.js")\n', "use.js": "module.exports = 1\n", "lib.js": "" })
  confirmCheck(dir, "node check.js")
  put(dir, { "use.js": 'const { x } = require("./lib.js")\nif (x !== 2) process.exit(1)\n', "lib.js": "exports.x = 2\n" })
  const start = await turnStart(dir)
  const wrong = await same(dir, split("## use it\nuse.js\n## add it\nlib.js"), start)
  assert.equal(wrong.state, "failed", wrong.why)
  assert.match(wrong.why, /part 1 \("use it"\) fails the check[\s\S]*join it with part 2/)
  assert.deepEqual(branches(dir), [])
  const right = await same(dir, split("## add it\nlib.js\n## use it\nuse.js"), start)
  assert.equal(right.state, "pass", right.why)
  assert.equal(branches(dir).length, 2)
})

test("M4-03: the hunk reader keeps bytes and a missing last newline; a block is the last one", () => {
  assert.deepEqual(hunksOf("@@ -1,2 +1,2 @@\n a\r\n-b\n\\ No newline at end of file\n+B\n\\ No newline at end of file\n")[0], { from: 0, count: 2, lines: ["a\r\n", "B"] })
  assert.deepEqual(hunksOf("@@ -0,0 +1 @@\n+x\n")[0], { from: 0, count: 0, lines: ["x\n"] })
  assert.equal(parseSplit("```split a\n## x\nf\n```\n\n```split b\npart 1: y\n- `g#2, 3`\n```").base, "b")
  assert.equal(parseSplit("```js\n1\n```"), undefined)
})

test("M4-04: an odd rounding rule is pinned as it is; a later correction fails the check", { timeout: 120_000 }, async () => {
  const price = "export const round = (n) => Math.floor(n + 0.4)\n"
  const dir = repo({ "package.json": '{"type":"module","scripts":{"test":"node --test"}}', "src/price.js": price, "test/zero.test.js": 'import { test } from "node:test"\ntest("zero", () => {})\n' })
  confirmCheck(dir, "node --test")
  const pinned = (want) => `import assert from "node:assert/strict"\nimport { test } from "node:test"\nimport { round } from "../src/price.js"\ntest("rounds up only from .6", () => assert.equal(round(2.5), ${want}))\n`
  const start = await turnStart(dir)
  // What a person would expect (3) isn't what the code does: the new test can't pin it
  put(dir, { "test/price.test.js": pinned(3) })
  assert.equal((await look(dir, ["pins"], start, { check: "fail" })).pins.state, "failed")
  put(dir, { "test/price.test.js": pinned(2) })
  const { pins } = await look(dir, ["pins"], start)
  assert.equal(pins.state, "pass", pins.why)
  // The later "correction": the pinned test holds it to what it did
  put(dir, { "src/price.js": "export const round = (n) => Math.round(n)\n" })
  const { run } = await import("./fixtures/hx/exits.js")
  assert.notEqual((await run("node --test", dir)).exitCode, 0)
})

const API = (props) => JSON.stringify({ openapi: "3.0.0", paths: { "/me": { get: { responses: { 200: { content: { "application/json": { schema: { type: "object", properties: props } } } } } } } } })
const compatible = async (dir, start, text) => (await look(dir, ["compatible"], start, { text })).compatible

test("M4-05: a removed field nobody is told about fails; named with its transition it passes; another language is not checked", { timeout: 60_000 }, async () => {
  const dir = repo({ "openapi.json": API({ id: { type: "string" }, userName: { type: "string" } }), "main.go": "package main\n" })
  const start = await turnStart(dir)
  put(dir, { "openapi.json": API({ id: { type: "string" }, handle: { type: "string" } }) })
  const silent = await compatible(dir, start, "Renamed the field to handle. All done.")
  assert.equal(silent.state, "failed")
  assert.match(silent.why, /doesn't name[\s\S]*userName` was removed/)
  const told = await compatible(dir, start, "`userName` is removed; both are sent until v3, and the mobile app must read `handle`.")
  assert.equal(told.state, "pass", told.why)
  put(dir, { "main.go": "package main\nfunc A() {}\n" })
  const go = await compatible(dir, start, "`userName` is removed until v3.")
  assert.equal(go.state, "not checked")
  assert.match(go.why, /main\.go: its names aren't read/)
  put(dir, { "openapi.json": API({ id: { type: "string" }, userName: { type: "string" } }), "main.go": "package main\n" })
  assert.equal((await compatible(dir, start, "nothing")).state, "not checked")
})

test("M4-03: a failed split buys one more turn though no file changed; a turn without a block doesn't", { timeout: 60_000 }, async () => {
  const run = async (results) => {
    const steered = []
    const agent = { id: "s", steer: (m) => steered.push(m) }
    const hook = modeEndHook({ policy: () => ({ mode: "split", verify: "none", contract: "none", exit: ["same-tree"] }), cwd: async () => repo({ a: "1\n" }), start: () => undefined, tree: async () => undefined, text: () => "", used: () => new Set(), has: () => false, check: async () => undefined, baseline: () => undefined, exits: async () => results, message: (text) => text })
    await hook({ agent, turn: 1 })
    return steered
  }
  assert.equal((await run([{ name: "same-tree", state: "failed", why: "a hunk is missing", fresh: true }])).length, 1)
  assert.equal((await run([{ name: "pins", state: "failed", why: "x" }])).length, 0)
  assert.equal((await run([{ name: "same-tree", state: "not checked", why: "no split" }])).length, 0)
})

test("M4-03 to M4-05: the three files load and narrow their bases, add their check and give up nothing", () => {
  const home = freshHome()
  const dir = repo(Object.fromEntries(["split", "legacy", "contract"].map((id) => [`.kriya/modes/${id}.md`, readFileSync(join(ROOT, "kriya-modes", `${id}.md`), "utf8")])))
  const { modes, refused } = loadCustomModes(dir, (name) => ({ ...WORK_MODES, ...NEW_MODES })[name], { home })
  assert.deepEqual(refused, [])
  assert.deepEqual([modes.split.exit, modes.legacy.exit, modes.contract.exit].map((e) => [...e]), [["same-tree"], ["pins"], ["compatible"]])
  assert.deepEqual([modes.split.contract, modes.legacy.contract, modes.split.verify, modes.legacy.verify, modes.contract.verify], ["release", "test-scope", "required", "required", "required"])
  assert.ok(modes.legacy.paths.includes("**/test/**"))
})

test("M4-03: a file name with brackets takes its own hunks, not those of a file the brackets would match", { timeout: 60_000 }, async () => {
  const dir = repo({ "p1.txt": lines(9), "p[1].txt": lines(9) })
  confirmCheck(dir, "node -e 0")
  put(dir, { "p1.txt": lines(9, { 2: "one" }), "p[1].txt": lines(9, { 8: "bracket" }) })
  const found = await same(dir, split("## first\np[1].txt#1\n## second\np1.txt#1"), await turnStart(dir))
  assert.equal(found.state, "pass", found.why)
})
