import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { confirmCheck } from "../src/verify.js"
import { app, scriptedModel, textOf } from "./fixtures/hx/app.js"
import { git, put, repo } from "./fixtures/hx/exits.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { kriya } from "./fixtures/hx/spike.js"
import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Wave N4 on the real, pinned DSH with a scripted model: Kriya's own turn end, shell and tools

const mode = (id) => ({ [`.kriya/modes/${id}.md`]: readFileSync(join(ROOT, "kriya-modes", `${id}.md`), "utf8") })
const ON = { KRIYA_LOOP: "on", KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on", KRIYA_RUN_RECORD: "on" }
const read = (path) => ({ name: "read", args: { file_path: path } })
const write = (path, content) => ({ name: "write", args: { file_path: path, content } })
const shell = (command) => ({ name: process.platform === "win32" ? "pwsh" : "bash", args: { command, description: "run" } })

/**
 * One message in the real app in `dir`, in the mode the person chose with /work, until the turn is over and nothing
 * more is asked: Standalone with a model on this machine, or signed in to a Kriya made for the test
 */
async function session(dir, work, list, { env = {}, check, signedIn = false } = {}) {
  const home = freshHome()
  if (check) confirmCheck(dir, check)
  let i = 0
  const next = () => list[Math.min(i++, list.length - 1)]
  let requests, close, args, url
  if (signedIn) {
    const fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], chat: (body) => (body.tools?.length ? ((said) => (typeof said === "string" ? { content: said } : { toolCall: said }))(next()) : { content: "Title" }) })
    assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })).code, 0)
    requests = () => fake.state.requests.filter((r) => r.path === "/chat/completions").map((r) => r.body)
    close = () => fake.close()
    args = ["--kriya-presets"]
  } else {
    const model = await scriptedModel(next)
    requests = () => model.requests
    close = () => model.close()
    url = model.url
  }
  const web = await app(url, dir, { home, env: { ...ON, ...env }, ...(args && { args }) })
  try {
    const { sessionId } = await web.call("session/create", { cwd: dir, agentPreset: "kriya-standard" })
    assert.equal((await web.command(sessionId, `/work ${work}`))?.result?.kind, "success")
    await web.say(sessionId, "Do the task")
    const idle = () => {
      if (i < list.length) return false
      const events = recordedEvents(home)
      const idleAt = events.findLastIndex((e) => e.kind === "agent:idle")
      const toolCount = events.filter((e) => e.kind === "tool").length
      const expectedTools = list.filter((x) => typeof x !== "string").length
      return idleAt >= 0 && idleAt === events.length - 1 && toolCount >= expectedTools
    }
    await web.until(idle, "the turn didn't reach its last step")
    const events = recordedEvents(home)
    const file = readdirSync(join(home, "progress"), { recursive: true }).find((f) => String(f).endsWith(`${sessionId}.json`))
    return { home, sessionId, events, end: events.find((e) => e.kind === "turn-end"), exits: file && JSON.parse(readFileSync(join(home, "progress", String(file)), "utf8")).exits, asked: requests().map((r) => textOf(r.messages.at(-1)?.content)), tools: requests().flatMap((r) => (r.tools ?? []).map((t) => t.function?.name)) }
  } finally {
    await web.stop()
    await close()
  }
}
const times = (r, pattern) => r.asked.filter((m) => pattern.test(m)).length

const PKG = JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } })
const BAD = "export const sum = (a, b) => a - b\n"
const GOOD = "export const sum = (a, b) => a + b\n"
const testOf = (a, b, want) => `import { test } from "node:test"\nimport assert from "node:assert/strict"\nimport { sum } from "../src/sum.js"\ntest("sum ${a} ${b}", () => assert.equal(sum(${a}, ${b}), ${want}))\n`
const buggy = () => repo({ ...mode("debug"), "package.json": PKG, "src/sum.js": BAD, "test/zero.test.js": testOf(2, 0, 2) })

for (const signedIn of [true, false])
  test(`M4-01r: Debug, ${signedIn ? "signed in" : "Standalone"}: a fix without a test buys one turn, and the test then proves it`, { timeout: 300_000 }, async () => {
    const dir = buggy()
    const src = join(dir, "src/sum.js")
    const r = await session(dir, "debug", [read(src), write(src, GOOD), "Fixed.", write(join(dir, "test/sum.test.js"), testOf(2, 3, 5)), "Fixed, with a test."], { check: "node --test", signedIn })
    assert.deepEqual(r.end.exits, ["repro: failed"], JSON.stringify(r.end))
    assert.equal(times(r, /repro: no reproduction/), 1)
    assert.equal(r.exits.results[0].state, "pass", r.exits.results[0].why)
    assert.equal(readFileSync(src, "utf8"), GOOD)
    for (const gone of ["kriya_swarm", "kriya_milestones", "deploy_production"]) assert.ok(!r.tools.includes(gone), gone)
  })

test("M4-01r: with a test that passes on the old code too it stays failed, is asked once, and the turn still ends", { timeout: 300_000 }, async () => {
  const dir = buggy()
  const src = join(dir, "src/sum.js")
  const r = await session(dir, "debug", [read(src), write(src, GOOD), write(join(dir, "test/sum.test.js"), testOf(7, 0, 7)), "Fixed.", "No reproduction."], { check: "node --test" })
  assert.equal(r.exits.results[0].state, "failed")
  assert.equal(times(r, /repro: no reproduction/), 1)
})

test("M4-06r: Migrate asks for every package that moved, on the real tool", { timeout: 300_000 }, async () => {
  const manifest = (v) => JSON.stringify({ name: "p", scripts: { test: "node -e 0" }, dependencies: { alpha: v, beta: v } })
  const ask = (name) => ({ name: "api_changes", args: { package: name } })
  const run = (...rest) => {
    const dir = repo({ "package.json": manifest("^1.0.0") })
    const path = join(dir, "package.json")
    return session(dir, "migrate", [read(path), write(path, manifest("^2.0.0")), ...rest], { env: { KRIYA_GROUNDING: "on" }, check: "node -e 0", signedIn: true })
  }
  const one = await run(ask("alpha"), "Upgraded both.", "Upgraded.")
  assert.deepEqual(one.end.issues, ["exit:cited"])
  assert.equal(times(one, /wasn't asked about it: beta/), 1)
  assert.equal(one.exits.results[0].state, "failed")
  const both = await run(ask("alpha"), ask("beta"), "Upgraded both.")
  assert.deepEqual([both.end.exits, both.end.problems], [["cited: pass"], 0])
  // A model on this computer has a short tool list, without api_changes: nothing to demand, and nothing passes
  const dir = repo({ "package.json": manifest("^1.0.0") })
  const path = join(dir, "package.json")
  const local = await session(dir, "migrate", [read(path), write(path, manifest("^2.0.0")), "Upgraded both."], { check: "node -e 0" })
  assert.ok(!local.tools.includes("api_changes"))
  assert.deepEqual([local.end.exits, local.end.problems], [["cited: not checked"], 0])
  assert.match(local.exits.results[0].why, /api_changes isn't offered here/)
})

test("M4-06r: Data ends quietly after SQL alone, with api_changes on the belt", { timeout: 300_000 }, async () => {
  const dir = repo({ ...mode("data"), "package.json": PKG, "db/1.sql": "select 1;\n" })
  const path = join(dir, "db/1.sql")
  const r = await session(dir, "data", [read(path), write(path, "select 2;\n"), "Changed the query."], { env: { KRIYA_GROUNDING: "on" }, check: "node -e 0", signedIn: true })
  assert.deepEqual([r.end.mode, r.end.changed, r.end.problems], ["data", true, 0], JSON.stringify(r.end))
  assert.ok(r.tools.includes("api_changes"))
})

test("M4-06r: Performance times both versions through the session's shell, and gets the baseline its base promises", { timeout: 300_000 }, async () => {
  const slow = "await new Promise((done) => setTimeout(done, 600))\nexport const work = () => 1\n"
  const dir = repo({ ...mode("performance"), "package.json": PKG, "src/work.js": slow, "bench/run.js": 'import { work } from "../src/work.js"\nwork()\n' })
  const path = join(dir, "src/work.js")
  const r = await session(dir, "performance", [shell("node bench/run.js"), read(path), write(path, "export const work = () => 1\n"), "Faster.\n\nMeasure: `node bench/run.js`"], { check: "node -e 0" })
  assert.equal(r.exits.results[0].state, "pass", r.exits.results[0].why)
  assert.match(r.exits.results[0].why, /^faster/)
  assert.equal(r.events.find((e) => e.kind === "baseline")?.status, "pass")
})

test("M4-02r: Resolve: a marker left behind is asked about once, then the dropped line is listed; the merge stays the person's", { timeout: 300_000 }, async () => {
  const dir = repo({ ...mode("resolve"), "package.json": PKG, "tax.js": "export const rate = 1\n" })
  git(dir, "checkout", "-qb", "theirs")
  put(dir, { "tax.js": "export const rate = 2\n" })
  git(dir, "commit", "-qam", "theirs")
  git(dir, "checkout", "-q", "main")
  put(dir, { "tax.js": "export const rate = 3\n" })
  git(dir, "commit", "-qam", "ours")
  git(dir, "merge", "theirs")
  const path = join(dir, "tax.js")
  const r = await session(dir, "resolve", [read(path), write(path, "export const rate = 3\n>>>>>>> theirs\n"), "Settled.", write(path, "export const rate = 3\n"), "Settled: ours stays."], { check: "node -e 0" })
  assert.equal(times(r, /a conflict marker is left at tax\.js:2/), 1)
  assert.equal(r.exits.results[0].state, "pass", r.exits.results[0].why)
  assert.deepEqual(r.exits.results[0].confirm, ["from theirs, tax.js:1 isn't in the result: export const rate = 2"])
  assert.ok(existsSync(join(dir, ".git", "MERGE_HEAD")))
})

test("H4-32r: a flaky test through the real tool: one rerun alone, then the line in the answer; the verdict is the check's", { timeout: 300_000 }, async () => {
  const some = `import { test } from "node:test"\nimport assert from "node:assert/strict"\nimport { readFileSync, writeFileSync } from "node:fs"\ntest("sometimes", () => {\n  const file = new URL("../count", import.meta.url)\n  const n = Number(readFileSync(file, "utf8")) + 1\n  writeFileSync(file, String(n))\n  assert.ok(n !== 1 && n !== 3)\n})\n`
  // In the project, ignored by Git: a sandboxed check on Linux has a /tmp of its own, and Git doesn't see the count
  const dir = repo({ "package.json": PKG, ".gitignore": "count\n", "src/other.js": "export const other = 1\n", "test/some.test.js": some })
  writeFileSync(join(dir, "count"), "0")
  const path = join(dir, "src/other.js")
  const verify = (more) => ({ name: "kriya_verify", args: { step: "one", ...more } })
  const r = await session(dir, "boost", [read(path), write(path, "export const other = 2\n"), verify(), verify({ step: "rerun alone" }), verify(), verify(), "Done: the test is flaky."], { check: "node --test" })
  assert.equal(times(r, /step "rerun alone" runs it alone/), 1)
  assert.equal(times(r, /passed alone at .* This is no pass of the check/), 1)
  assert.equal(times(r, /Step "one" passes: .*This check gave both answers on the same files \(\d\d:\d\d fail, \d\d:\d\d pass\)/), 1)
  const kept = JSON.parse(readFileSync(join(r.home, "progress", readdirSync(join(r.home, "progress"))[0], `${r.sessionId}.json`), "utf8"))
  assert.deepEqual(kept.runs.map((x) => [x.status, Boolean(x.flaky)]), [["fail", false], ["fail", false], ["pass", true]])
  assert.equal(kept.alone.length, 1)
})
