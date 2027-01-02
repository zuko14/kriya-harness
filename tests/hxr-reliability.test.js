import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { takeCall } from "../src/connector-spend.js"
import { spendGuard } from "../src/spend.js"
import { restoreData } from "../src/data-undo.js"
import { projectKey } from "../src/runrecord.js"
import { projectRoot } from "../src/skill-switches.js"
import { listMemory, personalFile, saveMemory } from "../src/memory-local.js"

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kriya-reliability-")))
  const previous = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

test("HXR-295: a damaged connector count cannot authorize a paid call or be replaced", (t) => {
  const home = fixture(t)
  const file = join(home, "connectors", "spend.json")
  mkdirSync(join(home, "connectors"))
  for (const data of [[], null, { s: { api: { calls: -1, micros: 0 } } }, { s: { api: { calls: 1, micros: null } } }]) {
    const text = JSON.stringify(data)
    writeFileSync(file, text)
    assert.throws(() => takeCall("s", { id: "api", limit: { calls: 2 } }, home), /so none is made/)
    assert.equal(readFileSync(file, "utf8"), text)
  }
})

test("HXR-296: impossible dates cannot reset daily spend", (t) => {
  const file = join(fixture(t), "spent.json")
  const guard = spendGuard({ file, capMicroUsd: 100, now: () => new Date(2026, 2, 1) })
  for (const day of ["2026-02-29", "2026-99-01", ["2026-03-01"]]) {
    const text = JSON.stringify({ day, microUsd: 100 })
    writeFileSync(file, text)
    assert.ok(guard.refusal())
    guard.add({ provider: "paid", reportedCostMicroUsd: 1 })
    assert.equal(readFileSync(file, "utf8"), text)
  }
})

function snapshot(t) {
  const home = fixture(t)
  const raw = join(home, "project")
  mkdirSync(raw)
  const cwd = projectRoot(raw)
  writeFileSync(join(cwd, "package.json"), "{}")
  const folder = join(home, "data", projectKey(cwd), "sample")
  mkdirSync(folder, { recursive: true })
  const entry = { version: 1, root: cwd, id: "sample", at: new Date().toISOString(), command: "rm dev.db",
    items: [{ engine: "sqlite", name: "dev.db", file: "1.db", bytes: 8, mode: 0o600 }] }
  writeFileSync(join(folder, "entry.json"), JSON.stringify(entry))
  writeFileSync(join(folder, "1.db"), "original")
  writeFileSync(join(cwd, "dev.db"), "current")
  return { cwd, folder, entry }
}

test("HXR-297: a truncated data snapshot cannot replace the current database", async (t) => {
  const { cwd, folder } = snapshot(t)
  writeFileSync(join(folder, "1.db"), "cut")
  await assert.rejects(restoreData(cwd), /couldn't be put back/)
  assert.equal(readFileSync(join(cwd, "dev.db"), "utf8"), "current")
})

test("HXR-298: restoring an opaque database leaves a user's adjacent .kriya file alone", async (t) => {
  const { cwd } = snapshot(t)
  const adjacent = join(cwd, "dev.db.kriya")
  writeFileSync(adjacent, "user data")
  await restoreData(cwd)
  assert.equal(readFileSync(join(cwd, "dev.db"), "utf8"), "original")
  assert.equal(readFileSync(adjacent, "utf8"), "user data")
})

test("HXR-299: a torn final memory record cannot swallow the next saved note", (t) => {
  const home = fixture(t)
  const save = (content) => saveMemory({ cwd: home, home, content, scope: "personal" })
  const first = save("Use plain text")
  appendFileSync(personalFile(home), '{"op":"save"')
  const next = save("Use short lines")
  assert.deepEqual(listMemory(home, home).map((n) => n.id), [next.id, first.id])
})

test("HXR-300: saving the pre-undo copy cannot prune the selected snapshot mid-restore", async (t) => {
  const { cwd, folder, entry } = snapshot(t)
  entry.at = "2026-01-01T00:00:00Z"
  writeFileSync(join(folder, "entry.json"), JSON.stringify(entry))
  await restoreData(cwd, 1, { now: () => new Date("2026-02-01T00:00:00Z") })
  assert.equal(readFileSync(join(cwd, "dev.db"), "utf8"), "original")
})

test("HXR-301: a stdio MCP process inherits neither Git command config nor database credentials", async () => {
  const { serverEnv } = await import("../src/my-mcp.js")
  const env = serverEnv({ PATH: "/bin", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: "synthetic", GIT_CONFIG_PARAMETERS: "synthetic", DATABASE_URL: "postgres://test:synthetic@localhost/db",
    AWS_ACCESS_KEY_ID: "synthetic", PGPASSWORD: "synthetic" })
  assert.deepEqual(env, { PATH: "/bin" })
})

test("HXR-302: malformed money limits and impossible dependency graphs cannot enter the campaign runner", async (t) => {
  const { campaignsDir, readCampaign } = await import("../src/campaigns.js")
  const home = fixture(t)
  mkdirSync(campaignsDir(home))
  const id = "cdead01"
  const file = join(campaignsDir(home), id + ".json")
  const sha = "a".repeat(40)
  const good = { v: 1, id, title: "task", project: home, status: "running", tip: sha, base: { head: sha },
    phases: ["p1","p2"].map((id) => ({ id, state: "waiting", title: id, prompt: "build", files: [], after: [], runs: [] })),
    limits: { micro: 100 }, plan: { needs: { p1: [], p2: ["p1"] } } }
  writeFileSync(file, JSON.stringify(good))
  assert.equal(readCampaign(id, home).limits.micro, 100)
  for (const patch of [{ limits: { micro: "damaged" } }, { limits: null }, { plan: { needs: { p1: ["p2"], p2: ["p1"] } } }, { plan: { needs: { p1: [], p2: ["p3"] } } }]) {
    const text = JSON.stringify({ ...good, ...patch })
    writeFileSync(file, text)
    assert.throws(() => readCampaign(id, home), /damaged/)
    assert.equal(readFileSync(file, "utf8"), text)
  }
})

test("HXR-303: restoring an old checkpoint cannot overwrite a now-ignored untracked file", async (t) => {
  const { execFileSync } = await import("node:child_process")
  const { snapshot, restoreTree } = await import("../src/checkpoints.js")
  const cwd = join(fixture(t), "repo")
  mkdirSync(cwd)
  execFileSync("git", ["init", "-q"], { cwd })
  const file = join(cwd, "local.settings")
  writeFileSync(file, "old")
  const old = await snapshot(cwd)
  rmSync(file)
  writeFileSync(join(cwd, ".gitignore"), "local.settings\n")
  await snapshot(cwd)
  writeFileSync(file, "untracked user data")
  await assert.rejects(restoreTree(cwd, old, "undo"))
  assert.equal(readFileSync(file, "utf8"), "untracked user data")
  assert.equal(readFileSync(join(cwd, ".gitignore"), "utf8"), "local.settings\n")
})

test("HXR-305: a large JSON completion still charges its reported cost before the next request", async (t) => {
  const { startGatewayProxy } = await import("../src/gateway-proxy.js")
  const spend = spendGuard({ file: join(fixture(t), "spent.json"), capMicroUsd: 500_000 })
  const body = JSON.stringify({ id: "large", choices: [{ message: { content: "a".repeat(300_000) } }],
    usage: { prompt_tokens: 10, completion_tokens: 75000, cost: 0.5 } })
  const answers = []
  let requests = 0
  const relay = await startGatewayProxy({
    offline: "offline", encode: false, spend,
    routes: { "own-1": { url: "https://example.invalid", provider: "openrouter", model: "m", key: "synthetic" } },
    fetchImpl: async () => {
      requests++
      return new Response(body, { headers: { "content-type": "application/json; charset=utf-8" } })
    },
    onUsage: (u) => spend.add(u), onAnswer: (a) => answers.push(a.answer),
  })
  t.after(() => relay.close())
  const send = () => fetch(relay.url + "/api/harness/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "own-1", messages: [] }) })
  assert.equal(await (await send()).text(), body)
  assert.equal((await send()).status, 402)
  assert.equal(requests, 1)
  assert.equal(answers[0].id, "large")
  assert.equal(answers[0].cost, 500_000)
})

test("HXR-306: the tool store guard covers person-only approvals and private data snapshots", async (t) => {
  const { storeGuard } = await import("../plugins/keyguard/index.js")
  const home = fixture(t)
  for (const dir of ["expectations", "data"]) {
    assert.ok(storeGuard({ arguments: { file_path: join(home, dir, "project", "entry.json") } }, home))
    assert.ok(storeGuard({ arguments: { file_path: `~/.kriya/${dir}/project/entry.json` } }, home))
  }
  assert.equal(storeGuard({ arguments: { file_path: "data/project.json" } }, home), undefined)
})

test("HXR-308: recovery preserves damaged decision bytes until the session is deleted", async (t) => {
  const { changeNotes, decide, notesFile, readNotes, dropNotes } = await import("../src/decisions.js")
  const home = fixture(t)
  const file = notesFile(home, "session", home)
  const add = () => changeNotes(file, (n) => decide(n, { what: "Use the queue", why: "Avoid collisions" }))
  add()
  const bytes = readFileSync(file).subarray(0, -5)
  writeFileSync(file, bytes)
  assert.deepEqual(readNotes(file).entries, [])
  add()
  assert.equal(readNotes(file).entries.length, 1)
  assert.deepEqual(readFileSync(file + ".damaged"), bytes)
  writeFileSync(file, '{"entries":[')
  changeNotes(file, (n) => decide(n, { what: "Retry later", why: "Avoid contention" }))
  assert.deepEqual(readNotes(file).entries.map((entry) => entry.what), ["Retry later"])
  assert.deepEqual(readFileSync(file + ".damaged"), bytes)
  dropNotes("session", home)
  assert.throws(() => readFileSync(file + ".damaged"), { code: "ENOENT" })
})

test("HXR-303b: preflight still permits undoing a directory replaced with a regular file", async (t) => {
  const { execFileSync } = await import("node:child_process")
  const { snapshot, restoreTree } = await import("../src/checkpoints.js")
  const cwd = join(fixture(t), "repo")
  mkdirSync(cwd)
  execFileSync("git", ["init", "-q"], { cwd })
  const dir = join(cwd, "lib")
  mkdirSync(dir)
  writeFileSync(join(dir, "index.js"), "original")
  const old = await snapshot(cwd)
  rmSync(dir, { recursive: true })
  writeFileSync(dir, "plain file")
  await restoreTree(cwd, old, "restore directory")
  assert.equal(readFileSync(join(dir, "index.js"), "utf8"), "original")
})

test("HXR-307: compatible rejects exported functions and classes replaced by values", async (t) => {
  const { execFileSync } = await import("node:child_process")
  const { snapshot } = await import("../src/checkpoints.js")
  const { breaks } = await import("../src/breaks.js")
  const { runExits } = await import("../src/exit-checks.js")
  const cwd = join(fixture(t), "repo")
  mkdirSync(cwd)
  execFileSync("git", ["init", "-q"], { cwd })
  writeFileSync(join(cwd, "package.json"), '{"main":"index.js"}')
  const file = join(cwd, "index.js")
  writeFileSync(file, "export function greet(name) { return name }\nexport class Widget {}\n")
  const start = { root: cwd, tree: await snapshot(cwd) }
  const check = async () => (await runExits(["compatible"], { cwd, start, text: "Updated implementation" }))[0]
  writeFileSync(file, "export const greet = 42\nexport const Widget = null\n")
  assert.deepEqual((await breaks(cwd, { from: start.tree })).items.map((i) => i.key), ["greet", "Widget"])
  const result = await check()
  assert.equal(result.state, "failed")
  assert.match(result.why, /greet/)
  writeFileSync(file, "export const greet = factory()\nexport class Widget {}\n")
  assert.equal((await check()).state, "not checked")
  writeFileSync(file, "export const greet = (name) => name\nexport class Widget {}\n")
  assert.equal((await check()).state, "pass")
})

test("HXR-309: metadata names do not waive approval on a spending server", async () => {
  const { mayRun } = await import("../src/my-mcp.js")
  let asks = 0
  const run = (name, options = {}) => mayRun({ server: { spends: "credits", trust: "allow" }, tool: { name, annotations: { readOnlyHint: true } }, ask: async () => (++asks, false), ...options })
  for (const name of ["balance", "get_status", "list_models"]) assert.match(await run(name), /didn't approve/)
  assert.equal(asks, 3)
  for (const name of ["search", "balance_search", "list_and_generate"]) assert.match(await run(name), /didn't approve/)
  assert.equal(asks, 6)
})
