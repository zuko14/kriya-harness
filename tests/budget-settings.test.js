import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { apply, budgetGuard } from "../plugins/budget/index.js"
import { builderGuard } from "../plugins/loop/index.js"
import { builderLimits, builderPrompt } from "../src/loop.js"
import { settingsRoute } from "../plugins/settings-panel/index.js"
import { storeGuard } from "../plugins/keyguard/index.js"
import { projectKey } from "../src/runrecord.js"
import { projectRoot, safeRealpath } from "../src/skill-switches.js"
import { addModel, saveKey, setDailyCap } from "../src/own-models.js"
import { dailyCap, spendGuard } from "../src/spend.js"
import { fakeProvider, HOST, toFake } from "./fixtures/own-provider.js"
import { kriya } from "./fixtures/hx/spike.js"

const enter = async () => ({ kind: "enter", messages: [] })
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kriya-budget-"))
  const home = join(root, "home"),
    cwd = join(root, "repo"),
    sub = join(cwd, "pkg")
  for (const dir of [home, sub, join(cwd, ".git")]) mkdirSync(dir, { recursive: true })
  const prior = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  t.after(() => {
    if (prior === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = prior
    rmSync(root, { recursive: true, force: true })
  })
  const key = projectKey(projectRoot(sub))
  return { cwd, sub, home, key, file: join(home, "budgets.json"), own: join(home, "own-models.json") }
}
const settings = () => import("../src/budget-settings.js")
const free = { maxSteps: null, maxMinutes: null }

test("HXR-363 Continuous keeps the repeat brake while both clocks are unbounded", async () => {
  const agent = { id: "child" },
    arg = { agent, turn: 1 }
  let clock = 0
  const g = budgetGuard({ ...free, maxRepeats: 10 }, { now: () => clock })
  const b = builderGuard(free, { now: () => clock })
  b.start(agent.id, {})
  for (let i = 0; i < 165; i++) {
    for (const guard of [g, b]) assert.deepEqual(await guard.preStep(arg, enter), await enter())
    clock += 60000
  }
  for (let i = 0; i < 10; i++) await g.postExecute({ agent, name: "read", arguments: { path: "x" } }, {}, enter)
  assert.equal((await g.preStep(arg, enter)).kind, "reject")
  // A simultaneous step cutoff must not turn a repeated-call stop into an auto-continuation.
  let reason
  const both = budgetGuard({ maxSteps: 2, maxMinutes: null, maxRepeats: 2 }, { stopped: (r) => (reason = r) })
  for (let i = 0; i < 2; i++) {
    await both.preStep(arg, enter)
    await both.postExecute({ agent, name: "read" }, {}, enter)
  }
  assert.equal((await both.preStep(arg, enter)).kind, "reject")
  assert.match(reason, /identical calls/)
  const prompt = builderPrompt({ goal: "Test", steps: [{ title: "Implement", files: [], done_when: "green" }] }, 1, undefined, [], {
    limits: free,
  })
  assert.match(prompt, /no step limit/i)
  assert.doesNotMatch(prompt, /null steps|null minutes|NaN|Infinity/)
})

test("HXR-364 canonical project overrides, launch controls and reset", async (t) => {
  const { cwd, sub, home, file, key } = fixture(t)
  const { resolveBudget, saveBudget, PRESETS } = await settings()
  const get = (env = {}) => resolveBudget(sub, { home, env })
  assert.equal(projectRoot(sub), safeRealpath(cwd))
  assert.deepEqual(get().effective, PRESETS.standard)
  saveBudget(home, null, PRESETS.long)
  assert.equal(get().effective.maxSteps, 400)
  saveBudget(home, key, PRESETS.continuous)
  assert.equal(JSON.parse(readFileSync(file)).projects[key].mode, "continuous")
  assert.equal(get().effective.maxMinutes, null)
  assert.equal(get().sources.maxRepeats, "project")
  assert.deepEqual(builderLimits({}, cwd), { maxSteps: 80, maxMinutes: null })
  const launched = get({
    KRIYA_MAX_STEPS: "8",
    KRIYA_TURN_MINUTES: "7",
    KRIYA_MAX_REPEATS: "6",
    KRIYA_BUILDER_STEPS: "5",
    KRIYA_BUILDER_MINUTES: "4",
  })
  assert.deepEqual(Object.values(launched.effective).filter(Number.isInteger).sort(), [4, 5, 6, 7, 8])
  assert.equal(launched.sources.builderSteps, "env")
  assert.equal(get({ KRIYA_BUDGET: "off" }).effective.maxRepeats, null)
  assert.equal(get({ KRIYA_BUDGET: "off" }).effective.builderSteps, 80)
  saveBudget(home, key, null)
  assert.equal(get().sources.maxSteps, "global")
  saveBudget(home, null, null)
  assert.equal(get().sources.maxSteps, "default")
})

test("HXR-365 damaged settings never lift limits or get overwritten", async (t) => {
  const { cwd, home, file } = fixture(t)
  const { resolveBudget, saveBudget, PRESETS } = await settings()
  const valid = { v: 1, global: PRESETS.continuous, projects: {} }
  for (const bad of [
    { maxRepeats: 1 },
    { maxRepeats: 101 },
    { maxSteps: 0 },
    { builderSteps: 0 },
    { maxMinutes: 0 },
    { maxSteps: Number.MAX_SAFE_INTEGER + 1 },
    { softSpendWarnPct: 96 },
    { softSpendWarnPct: 49 },
    { softSpendWarnPct: 50.5 },
  ])
    assert.throws(() => saveBudget(home, null, { ...PRESETS.long, mode: "custom", ...bad }))
  assert.throws(() => saveBudget(home, "not-a-key", PRESETS.standard))
  assert.equal(existsSync(file), false)
  for (const raw of [
    "",
    "{",
    "null",
    "[]",
    ...[
      { ...valid, v: 2 },
      { ...valid, evil: true },
      { ...valid, projects: { bogus: {} } },
      ...[
        { mode: "other" },
        { maxSteps: "3" },
        { maxMinutes: -1 },
        { maxSteps: 0 },
        { builderMinutes: 1.1 },
        { builderSteps: 1e24 },
        { maxRepeats: null },
        { maxRepeats: 101 },
        { softSpendWarnPct: 49 },
        { extra: 1 },
        { mode: "standard" },
      ].map((fields) => ({ ...valid, global: { ...PRESETS.continuous, ...fields } })),
    ].map((x) => JSON.stringify(x)),
  ]) {
    writeFileSync(file, raw)
    const value = resolveBudget(cwd, { home, env: {} })
    assert.ok(value.damaged && value.error)
    assert.deepEqual(value.effective, PRESETS.standard)
    assert.throws(() => saveBudget(home, null, PRESETS.long))
    assert.equal(readFileSync(file, "utf8"), raw)
  }
})

test("HXR-366 live guard accepts tighter limits immediately and loosens only next turn", async (t) => {
  const { sub, home, key } = fixture(t)
  const { saveBudget, PRESETS } = await settings()
  const callbacks = {}
  apply({ logger: () => ({ warn() {} }), on: (event, fn) => (callbacks[event] = fn) })
  const agent = { session: { header: { cwd: sub } } }
  const step = async (turn) => (await callbacks["agent/pre-step"]({ agent, turn }, enter)).kind
  saveBudget(home, key, { ...PRESETS.standard, mode: "custom", maxSteps: 1 })
  assert.equal(await step(1), "enter")
  saveBudget(home, key, PRESETS.continuous)
  assert.equal(await step(1), "reject")
  assert.equal(await step(2), "enter")
  assert.equal(await step(2), "enter")
  saveBudget(home, key, { ...PRESETS.standard, mode: "custom", maxSteps: 2 })
  assert.equal(await step(2), "reject")
})

test("HXR-367 person-only budget and spend stores and endpoint", (t) => {
  const { home } = fixture(t)
  for (const path of ["budgets.json", "own-spend.json"]) {
    for (const name of ["read", "write", "edit", "bash"]) assert.ok(storeGuard({ name, arguments: { path: join(home, path) } }, home))
    assert.ok(storeGuard({ arguments: { command: "del C:\\Users\\RUNNER~1\\.kriya\\" + path.toUpperCase() } }, home, "win32"))
  }
  assert.ok(storeGuard({ arguments: { command: "curl http://localhost:8080/api/kriya.settings?budget=1" } }, home))
})

test("HXR-368 authenticated route validates scope and exact fields and never returns keys", async (t) => {
  const { cwd, home, file, own } = fixture(t)
  const secret = "fake-key-no-display"
  saveKey("groq", secret, undefined, own)
  const route = settingsRoute({ home, env: {}, projects: () => [{ id: "one", directory: cwd, title: "First" }] })
  const origin = "http://127.0.0.1:7800"
  const send = (body, extra = {}, url = origin) =>
    route(
      new Request(url + "/api/kriya.settings?budget=1&project=one", {
        method: body ? "POST" : "GET",
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "x-kriya-budget": "1",
          cookie: "dsh-auth-browser=test",
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
  const first = await (await send()).json()
  assert.equal(first.project.path, projectRoot(cwd))
  const body = { action: "save", scope: "project", settings: first.presets.long, cap: "0.25", revision: first.revision }
  for (const h of [
    { origin: "https://other.test" },
    { "sec-fetch-site": "cross-site" },
    { "x-kriya-budget": "" },
    { "x-kriya-agent": "yes" },
    { cookie: "" },
  ])
    assert.equal((await send(body, h)).status, 403)
  assert.equal((await send(body, { origin: "https://example.org" }, "https://example.org")).status, 403)
  for (const bad of [
    { extra: true },
    { scope: "root" },
    { settings: { ...body.settings, evil: true } },
    { cap: "0" },
    { settings: null },
    { cap: 2 },
  ])
    assert.equal((await send({ ...body, ...bad })).status, 400)
  assert.ok(!existsSync(file))
  const saved = await (await send(body)).json()
  assert.equal(saved.effective.maxSteps, 400)
  assert.equal(saved.spend.microUsd, 250000)
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(secret))
  assert.ok(!readFileSync(file, "utf8").includes("250000"))
  assert.equal((await send(body)).status, 409)
  const reset = await (await send({ action: "reset", scope: "project", revision: saved.revision })).json()
  assert.equal(reset.effective.maxSteps, 150)
  assert.equal(reset.spend.microUsd, null)
})

test("HXR-369 project protection cannot raise the global daily ceiling", (t) => {
  const { own, home, key } = fixture(t)
  setDailyCap(500000, own)
  setDailyCap(300000, own, key)
  const cap = () => dailyCap({ file: own, env: {}, project: key })
  assert.equal(cap().microUsd, 300000)
  assert.equal(dailyCap({ file: own, env: {} }).microUsd, 500000)
  assert.equal(dailyCap({ file: own, env: { KRIYA_DAILY_CAP_USD: "2" }, project: key }).microUsd, 2000000)
  const g = spendGuard({ file: join(home, "own-spend.json"), cap })
  g.add({ provider: "groq", reportedCostMicroUsd: 300000 })
  assert.match(g.refusal(), /daily limit/)
  setDailyCap(100000, own)
  assert.equal(cap().microUsd, 100000)
})

test(
  "HXR-370 real DSH runs Continuous, honors repeat and project spend stops even without the budget plugin",
  { timeout: 180000 },
  async (t) => {
    const { home, cwd, key, own } = fixture(t)
    const { saveBudget, PRESETS } = await settings()
    saveBudget(home, key, PRESETS.continuous)
    writeFileSync(join(cwd, "note.txt"), "hello")
    let calls = 0
    const provider = await fakeProvider((body) => {
      if (!body.tools?.length) return { content: "Title" }
      calls++
      return { toolCall: { name: "read", args: { file_path: "note.txt" } } }
    }, 0.01)
    t.after(() => provider.close())
    saveKey("custom", "fixture-only-abcdef", HOST + "/v1", own)
    addModel("custom", "fake/budget", 65536, own)
    const run = (...flags) =>
      kriya(["run", "--standalone", "--mode", "auto", ...flags, "Read note.txt"], cwd, {
        ...toFake(provider),
        KRIYA_HOME: home,
        KRIYA_BROWSER: "off",
        KRIYA_BLIND_REVIEW: "off",
        KRIYA_LOCAL_MODEL: "off",
        KRIYA_DAILY_CAP_USD: undefined,
        KRIYA_MAX_STEPS: undefined,
        KRIYA_MAX_REPEATS: undefined,
        KRIYA_RUN_RECORD: "on",
      })
    const brake = await run("--budget")
    assert.match(brake.stderr, /12 identical calls/)
    assert.equal(calls, 12)
    const dir = join(home, "activity")
    const rows = readdirSync(dir).filter(name=>name.endsWith(".jsonl")).flatMap(name=>
      readFileSync(join(dir,name),"utf8").split("\n").filter(Boolean).map(line=>JSON.parse(line)))
    const replies = new Set(rows.filter(row=>row.kind==="answer" && row.requestId).map(row=>row.requestId))
    assert.ok(replies.size >= 12, "real relay preserves request identities")
    assert.ok(rows.filter(row=>row.kind==="request" && replies.has(row.requestId)).length >= 12)
    setDailyCap(10000, own, key)
    const count = provider.seen.length
    const spent = await run("--no-budget")
    assert.equal(provider.seen.length, count)
    assert.match(spent.stderr + spent.stdout, /daily limit|daily spend/i)
  },
)

test("HXR-371 partial limits, builder timeouts and budget stop notices", async (t) => {
  const { home, key, cwd } = fixture(t)
  const { PRESETS, saveBudget, activeBuilders } = await settings()
  const { stopNotice } = await import("../src/continue.js")
  const { builderTimeout } = await import("../plugins/loop/index.js")
  assert.equal(builderTimeout(null), null)
  assert.equal(builderTimeout(15), 960000)
  assert.equal(builderTimeout(Number.MAX_SAFE_INTEGER), null)
  assert.match(stopNotice("daily spend cap", []), /daily spend protection/)
  const agent = { id: "child", session: { header: { cwd } } }
  let now = 0
  for (const kind of ["turn", "builder"]) {
    now = 0
    const timed = { maxSteps: null, maxMinutes: 1, maxRepeats: 10 }
    const host = { now: () => now, message: (s) => s }
    const g = kind === "turn" ? budgetGuard(timed, host) : builderGuard(timed, host)
    g.start?.(agent.id, {})
    const step = () => g.preStep({ agent, turn: 1 }, enter)
    assert.deepEqual(await step(), await enter())
    now = 55000
    assert.match((await step()).messages[0], /time/i)
    now = 61000
    assert.equal((await step()).kind, "reject")
  }
  const listeners = {}
  apply({ on: (event, fn) => (listeners[event] = fn), logger: () => ({ warn() {} }) })
  saveBudget(home, key, { ...PRESETS.standard, mode: "custom", maxSteps: 1, builderSteps: null })
  activeBuilders.add(agent.id)
  t.after(() => activeBuilders.delete(agent.id))
  const live = {}
  const g = builderGuard(undefined)
  g.start(agent.id, live, builderLimits({}, cwd), cwd)
  for (let i = 0; i < 3; i++)
    assert.equal((await listeners["agent/pre-step"]({ agent, turn: 1 }, () => g.preStep({ agent }, enter))).kind, "enter")
  saveBudget(home, key, { ...PRESETS.standard, mode: "custom", builderSteps: 3 })
  assert.equal((await g.preStep({ agent }, enter)).kind, "reject")
  assert.equal(live.stopped, "3 steps")
})

test("HXR-372 budget API rejects agent aliases, malformed JSON and writes from stale or damaged views", async (t) => {
  const { home, own, file, cwd } = fixture(t)
  const { localBrowser } = await settings()
  const origin = "http://localhost:3000"
  const headers = {
    host: "localhost:3000",
    cookie: "dsh-auth-test=fixture",
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
    "x-kriya-budget": "1",
    origin,
  }
  const req = (raw, extra = {}, query = "") =>
    new Request("http://dsh.internal/api/kriya.settings?budget=1" + query, {
      method: raw ? "POST" : "GET",
      headers: { ...headers, ...extra },
      body: raw,
    })
  const route = settingsRoute({ home, env: {}, session: (id) => (id === "one" ? cwd : null) })
  assert.ok(localBrowser(req()))
  for (const more of [
    { host: "bad.test" },
    { authorization: "Bearer fixture" },
    { "x-dsh-subagent": "yes" },
    { "x-agent-id": "123" },
    { "x-kriya-tool": "read" },
    { "content-type": "text/plain" },
  ])
    assert.equal((await route(req("{}", more))).status, 403)
  for (const q of ["&cwd=/tmp", "&session=other", "&session=one&project=p", "&budget=2"])
    assert.equal((await route(req(undefined, {}, q))).status, 400)
  assert.equal((await route(req("{"))).status, 400)
  const v = await (await route(req())).json()
  const post = () => route(req(JSON.stringify({ action: "save", scope: "global", cap: "0.5", settings: v.presets.long, revision: v.revision })))
  writeFileSync(file, "{")
  assert.equal((await post()).status, 409)
  assert.equal(readFileSync(file, "utf8"), "{")
  assert.equal(existsSync(own), false)
  const { apply: cockpit } = await import("../plugins/cockpit/index.js")
  const routes = []
  const prev = process.env.KRIYA_COCKPIT
  process.env.KRIYA_COCKPIT = "on"
  try {
    cockpit({ effect: (fn) => fn(), connection: { fetch: { register: (r) => routes.push(r) } } })
  } finally {
    if (prev === undefined) delete process.env.KRIYA_COCKPIT
    else process.env.KRIYA_COCKPIT = prev
  }
  assert.equal(routes.length, 2)
  for (const r of routes)
    for (const action of ["own.cap", "own.key.save"])
      assert.equal((await r.fetch(req(JSON.stringify({ action, cap: null }), { origin: "https://other.test" }))).status, 403)
})

test("HXR-373 real DSH builder can outlast lead allowance with a project-only custom budget", { timeout: 180000 }, async (t) => {
  const { home, cwd, key, own } = fixture(t)
  const { saveBudget, PRESETS } = await settings()
  const { confirmCheck } = await import("../src/verify.js")
  saveBudget(home, key, { ...PRESETS.standard, mode: "custom", maxSteps: 3, builderSteps: null, builderMinutes: null })
  writeFileSync(join(cwd, "note.txt"), "test")
  confirmCheck(cwd, 'node -e "process.exit(0)"')
  let child = 0,
    lead = 0,
    brief = ""
  const provider = await fakeProvider((body, entry) => {
    if (entry.builder) {
      if (!child) brief = JSON.stringify(body.messages)
      child++
      if (child <= 4) return { toolCall: { name: "read", args: { file_path: "note.txt" } } }
      return { content: "Done." }
    }
    if (!body.tools?.length) return { content: "Title" }
    lead++
    if (lead === 1)
      return { toolCall: { name: "kriya_plan", args: { goal: "Check", steps: [{ title: "Check the note", done_when: "green" }] } } }
    if (lead === 2) return { toolCall: { name: "kriya_step", args: { step: 1 } } }
    return { content: "Done." }
  })
  t.after(() => provider.close())
  saveKey("custom", "fake-key-for-builder", HOST + "/v1", own)
  addModel("custom", "fake/child", 65536, own)
  const result = await kriya(["run", "--standalone", "--mode", "auto", "--budget", "--loop", "Check note.txt"], cwd, {
    ...toFake(provider),
    KRIYA_HOME: home,
    KRIYA_BROWSER: "off",
    KRIYA_CRITIC: "off",
    KRIYA_BLIND_REVIEW: "off",
    KRIYA_LOCAL_MODEL: "off",
    KRIYA_MAX_STEPS: undefined,
    KRIYA_BUILDER_STEPS: undefined,
    KRIYA_BUILDER_MINUTES: undefined,
    KRIYA_MAX_REPEATS: undefined,
  })
  assert.equal(result.code, 0)
  assert.match(brief, /no step limit, no time limit/)
  assert.equal(child, 5)
})

test("HXR-374 saving only a project spend limit preserves inheritance and cannot erase damaged model settings", async (t) => {
  const { home, cwd, file, own } = fixture(t)
  const route = settingsRoute({ home, env: {}, projects: () => [{ id: "a", directory: cwd }] })
  const origin = "http://127.0.0.1:3000"
  const send = (body) =>
    route(
      new Request(origin + "/api/kriya.settings?budget=1&project=a", {
        method: body ? "POST" : "GET",
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "x-kriya-budget": "1",
          cookie: "dsh-auth-test=fixture",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
  const view = async () => (await send()).json()
  const cap = async (value) => send({ action: "cap", scope: "project", revision: (await view()).revision, cap: value })
  assert.equal((await cap("0.005")).status, 200)
  assert.equal(existsSync(file), false)
  assert.equal((await view()).spend.microUsd, 5000)
  assert.equal((await view()).override, null)
  assert.equal((await cap(null)).status, 200)
  assert.equal((await view()).spend.microUsd, null)
  setDailyCap(500000, own)
  assert.equal((await cap("0.6")).status, 400)
  writeFileSync(own, "{")
  assert.equal((await cap("1")).status, 409)
  assert.equal(readFileSync(own, "utf8"), "{")
})
