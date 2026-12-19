import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"

import { swarmTool } from "../plugins/loop/index.js"
import { cached, remember } from "../src/read-cache.js"
import { runSwarm, SwarmError, swarmReport, validateParts2, waves } from "../src/swarm.js"

// Harness 3.0 HX8: Swarm v2 (AGENTS_AND_PARALLELISM.md §5) behind swarm2. Real git worktrees;
// each part's child run is a stand-in, so no model is called. Swarm v1's own tests
// (tests/work-modes.test.js, WM-SW-*) run unchanged.

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "kriya-sw2-")))
function repo() {
  const root = tmp()
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" })
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "t")
  writeFileSync(join(root, "a.js"), "a0\n")
  writeFileSync(join(root, "b.js"), "b0\n")
  writeFileSync(join(root, "c.js"), "c0\n")
  git("add", "-A")
  git("commit", "-qm", "init")
  return root
}
const part = (id, paths, extra = {}) => ({ id, title: `part ${id}`, task: `do ${id}`, paths, ...extra })
const ON = { KRIYA_SWARM2: "on" }
const worktrees = (root) => execFileSync("git", ["worktree", "list"], { cwd: root }).toString().trim().split("\n").length

test("HXT-SW2-01: parts run in dependency order; a part starts from the project as its dependencies left it", async () => {
  const root = repo()
  const seen = {}
  const run = async ({ cwd, env }) => {
    const id = basename(cwd)
    seen[id] = readFileSync(join(cwd, "a.js"), "utf8")
    writeFileSync(join(cwd, `${id}.js`), `${id}1\n`)
    seen.cache = env.KRIYA_READ_CACHE
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: ON, run, parts: [part("b", ["b.js"], { after: ["a"] }), part("a", ["a.js"])] })
  assert.deepEqual(result.waves, [["a"], ["b"]])
  assert.equal(seen.b, "a1\n", "b saw a's applied change")
  assert.deepEqual(result.parts.map((p) => p.status), ["applied", "applied"])
  assert.equal(worktrees(root), 1)
  assert.match(swarmReport(result), /2 of 2 parts applied/)
})

test("HXT-SW2-02: cycles, unknown or self dependencies and duplicate ids are refused", () => {
  const root = repo()
  assert.throws(() => validateParts2([part("a", ["a.js"], { after: ["b"] }), part("b", ["b.js"], { after: ["a"] })], root), /circle/)
  assert.throws(() => validateParts2([part("a", ["a.js"], { after: ["zz"] }), part("b", ["b.js"])], root), /isn't another part/)
  assert.throws(() => validateParts2([part("a", ["a.js"], { after: ["a"] }), part("b", ["b.js"])], root), /isn't another part/)
  assert.throws(() => validateParts2([part("a", ["a.js"]), part("a", ["b.js"])], root), /same id/)
  assert.deepEqual(waves([{ id: "x", after: [] }, { id: "y", after: ["x"] }, { id: "z", after: [] }]), [["x", "z"], ["y"]])
})

test("HXT-SW2-03: a failed part gets one retry with its error; a second failure stays failed; dependents are skipped", async () => {
  const root = repo()
  const tries = {}
  const run = async ({ cwd, prompt }) => {
    const id = basename(cwd)
    tries[id] = (tries[id] ?? 0) + 1
    if (id === "a" && tries.a === 1) return { code: 1, output: "TypeError: boom" }
    if (id === "a") assert.match(prompt, /first try failed[\s\S]*TypeError: boom/)
    if (id === "c") return { code: 1, output: "always fails" }
    writeFileSync(join(cwd, `${id}.js`), `${id}2\n`)
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: ON, run, parts: [part("a", ["a.js"]), part("c", ["c.js"]), part("b", ["b.js"], { after: ["c"] })] })
  const by = Object.fromEntries(result.parts.map((p) => [p.id, p]))
  assert.equal(by.a.status, "applied")
  assert.equal(by.a.retried, true)
  assert.equal(tries.a, 2)
  assert.equal(by.c.status, "failed")
  assert.equal(tries.c, 2)
  assert.equal(by.b.status, "skipped")
  assert.match(by.b.output, /Needs part c/)
  assert.match(swarmReport(result), /applied after one retry/)
})

test("HXT-SW2-04: untracked inputs are copied in read-only; unchanged they stay out of the patch, changed they put the part out of scope", async () => {
  const root = repo()
  writeFileSync(join(root, "data.json"), '{"rows":1}\n')
  const run = async ({ cwd }) => {
    const id = basename(cwd)
    assert.equal(readFileSync(join(cwd, "data.json"), "utf8"), '{"rows":1}\n')
    writeFileSync(join(cwd, `${id}.js`), `${id}3\n`)
    if (id === "b") {
      execFileSync("chmod", ["u+w", join(cwd, "data.json")])
      writeFileSync(join(cwd, "data.json"), "changed\n")
    }
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: ON, run, parts: [part("a", ["a.js"], { inputs: ["data.json"] }), part("b", ["b.js"], { inputs: ["data.json"] })] })
  const by = Object.fromEntries(result.parts.map((p) => [p.id, p]))
  assert.equal(by.a.status, "applied")
  assert.deepEqual(by.a.changed, ["a.js"])
  assert.equal(by.b.status, "out of scope")
  assert.ok(by.b.outside.includes("data.json"))
  assert.equal(readFileSync(join(root, "data.json"), "utf8"), '{"rows":1}\n')
  assert.throws(() => validateParts2([part("a", ["a.js"], { inputs: ["b.js"] }), part("b", ["c.js"])], root, []), /isn't an untracked file/)
})

test("HXT-SW2-05: the shared read cache is content-addressed and named in every part's environment", async () => {
  const dir = tmp()
  assert.equal(cached(dir, Buffer.from("x"), "outline"), undefined)
  assert.equal(remember(dir, Buffer.from("x"), "outline", "OUT"), true)
  assert.equal(cached(dir, Buffer.from("x"), "outline"), "OUT")
  assert.equal(cached(dir, Buffer.from("y"), "outline"), undefined, "changed bytes are a new key")
  assert.equal(remember(dir, Buffer.from("x"), "Bad Kind", "v"), false)
  const root = repo()
  const envs = []
  await runSwarm({ root, home: tmp(), env: ON, run: async ({ cwd, env }) => (envs.push(env.KRIYA_READ_CACHE), writeFileSync(join(cwd, `${basename(cwd)}.js`), "z\n"), { code: 0, output: "" }), parts: [part("a", ["a.js"]), part("b", ["b.js"])] })
  assert.equal(new Set(envs).size, 1)
  assert.match(envs[0], /read-cache$/)
  assert.ok(!existsSync(envs[0]), "removed with the swarm")
})

test("HXT-SW2-06: off, Swarm v1 is unchanged: the same tool schema, no dependencies, no retry", async () => {
  const v1 = swarmTool({ swarm: async () => "" }, false)
  const v2 = swarmTool({ swarm: async () => "" }, true)
  const props = (t) => Object.keys(t.parameters?.parts?.items?.properties ?? t.inputSchema?.properties?.parts?.items?.properties ?? {})
  const schemaText = (t) => JSON.stringify(t.parameters ?? t.inputSchema ?? t)
  assert.ok(!schemaText(v1).includes("\"after\"") && schemaText(v2).includes("\"after\""), props(v1).join(","))
  const root = repo()
  let tries = 0
  const result = await runSwarm({ root, home: tmp(), env: {}, run: async () => (tries++, { code: 1, output: "x" }), parts: [part("a", ["a.js"], { after: ["b"] }), part("b", ["b.js"])] })
  assert.equal(tries, 2, "no retry, both at once, `after` ignored")
  assert.equal(result.v2, undefined)
  assert.ok(result.parts.every((p) => p.status === "failed" && !p.retried))
  assert.ok(SwarmError)
})
