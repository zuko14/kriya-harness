import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { ciPoller, MAX_FAILURES, repoTools } from "../plugins/repo/index.js"
import { missionBoard } from "../plugins/mission/index.js"
import { waveDEngines, withBestOfN } from "../plugins/loop/index.js"
import { latestVerify } from "../src/best-of-n.js"
import { cacheTracker, VOLATILE } from "../src/cache-tracker.js"
import { runDaemon } from "../src/daemon.js"
import { confirmChecker, diagnosticsHook } from "../src/diagnostics.js"
import { remoteControlLine } from "../src/doctor.js"
import { featureMatrix } from "../src/features.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { launchEnv } from "../src/launch.js"
import { LOCAL_LEAD_ALIAS } from "../src/local-lead.js"
import { localPicks, localWorker } from "../src/local-model.js"
import { runStep, savePlan } from "../src/loop.js"
import { bindPlan, saveMilestones, syncMilestones } from "../src/milestones.js"
import { SWITCHES } from "../src/modes.js"
import { meterFigures } from "../src/overview.js"
import { addModel, launchOwn, saveKey } from "../src/own-models.js"
import { readRecord, recordFile } from "../src/runrecord.js"
import { safeRealpath } from "../src/skill-switches.js"
import { visionHook } from "../src/tool-repair.js"
import { confirmCheck, latestSession, progressFiles, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Kriya Harness 3.1.x hardening, Wave 2 (Kriya-Tavi status.md "Wave 2"): the core loop, read dedup, the cache
// tracker, prompt order, token totals, vision declarations, relay retries and the repo/deploy guards. Fakes and
// loopback servers only; nothing leaves this machine and no model is called.

const tmp = (prefix = "kriya-w2-") => safeRealpath(mkdtempSync(join(tmpdir(), prefix)))
const gitRepo = () => {
  const root = tmp()
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" })
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "t")
  writeFileSync(join(root, "app.js"), "export const x = 1\n")
  git("add", "-A")
  git("commit", "-qm", "init")
  return root
}
const listen = async (handler) => {
  const server = createServer(handler)
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) }
}
const withEnv = async (vars, fn) => {
  const prior = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

/** A fake DSH ctx for waveDEngines: listeners by event, run in registration order as middleware */
const fakeCtx = (profileName = "kriya-run") => {
  const listeners = new Map()
  return {
    listeners,
    get: (k) => (k === "profileContext" ? { name: profileName } : undefined),
    on: (event, fn) => listeners.set(event, [...(listeners.get(event) ?? []), fn]),
    systemPrompt: { section() {} },
    tools: { schemas: () => [] },
  }
}
const chain = (ctx, event, args, final) => (ctx.listeners.get(event) ?? []).reduceRight((next, fn) => () => fn(...args, next), final)()

test("W2-01: readDedup never records a paged read, counts every compaction, and needs a string path", async () => {
  const dir = tmp()
  const ctx = fakeCtx()
  waveDEngines(ctx, { host: { cwd: async () => dir }, folders: new WeakMap(), builders: new Set(), readOnly: () => false, env: { KRIYA_CONTEXT_ENGINE: "on" } })
  const agent = { id: "a1", session: { id: "s-w2", header: { cwd: dir } } }
  const lines = Array.from({ length: 1000 }, (_, i) => ({ number: i + 1, text: `line ${i + 1}` }))
  const exec = { name: "read", agent, arguments: { file_path: "big.js" } }
  const read = (decision, value = { path: join(dir, "big.js"), offset: 1, lines }) => chain(ctx, "tools/post-execute", [exec, { value }], async () => decision)
  const deduped = (d) => /Unchanged since step/.test(d.content?.[0]?.text ?? "")
  // 1. A read that readHook paged (content set): what the model saw was lines 1–400 only, so nothing is recorded
  const paged = { kind: "accept", content: [{ type: "text", text: "lines 1-400 … Use offset=401 to continue" }] }
  assert.deepEqual(await read(paged), paged)
  assert.equal(deduped(await read({ kind: "accept" })), false, "the full read after a paged one is not 'already in context'")
  assert.equal(deduped(await read({ kind: "accept" })), true, "a real repeat is still deduplicated")
  // 2. Compactions without a compactionId: the first and the second each clear what counts as seen
  const stream = (marks) => chain(ctx, "llm/stream", [{ sessionId: "s-w2", messages: Array.from({ length: marks }, () => ({ source: { kind: "compact-checkpoint" } })) }], () => "sent")
  await stream(1)
  assert.equal(deduped(await read({ kind: "accept" })), false, "first compaction cleared")
  assert.equal(deduped(await read({ kind: "accept" })), true)
  await stream(2)
  assert.equal(deduped(await read({ kind: "accept" })), false, "second compaction (no id) cleared too")
  // 3. No path in the result or the call: no `<cwd>/undefined`, the decision unchanged
  const noPath = { name: "read", agent, arguments: {} }
  const plain = { kind: "accept" }
  assert.equal(await chain(ctx, "tools/post-execute", [noPath, { value: { offset: 1, lines } }], async () => plain), plain)
})

test("W2-02: the cache tracker reads options.system, flags stable DSH sections VOLATILE used to skip, and evicts LRU", () => {
  const long = "x".repeat(60)
  const sections = new Map([
    ["tool:workflow", `Workflow v1 ${long}`],
    ["kriya:work", `Work v1 ${long}`],
  ])
  const events = []
  const t = cacheTracker({ sections, onEvent: (_id, e) => events.push(e) })
  const send = () => t.request("s", { system: [...sections.values()].join("\n"), messages: [{ role: "user", content: "hi" }] })
  send()
  sections.set("kriya:work", `Work v2 ${long}`)
  send()
  assert.deepEqual(events, [], "kriya:work changes by design")
  sections.set("tool:workflow", `Workflow v2 ${long}`)
  send()
  assert.deepEqual(events, [{ event: "break", section: "tool:workflow" }], "DSH's system prompt (options.system) is seen; 'work' no longer hides tool:workflow")
  for (const name of ["kriya:loop-state", "kriya:anchor", "kriya:digest", "kriya:repo-map", "kriya:work", "kriya:memory"]) assert.ok(VOLATILE.test(name), name)
  for (const name of ["tool:workflow", "harness:identity", "app:web-surface", "kriya:memory-x", "plan:policy", "kriya:milestones"]) assert.ok(!VOLATILE.test(name), name)
  // LRU: a session in use survives 200 newer ones
  const lru = cacheTracker({ sections: new Map() })
  lru.request("keep", {})
  for (let i = 0; i < 199; i++) lru.request(`s${i}`, {})
  lru.view("keep")
  lru.request("new", {})
  assert.equal(lru.view("keep").requests, 1)
  assert.equal(lru.view("s0").requests, 0, "the least recently used went instead")
})

test("W2-03: every Kriya prompt section has its own order, and the sorted order is what DSH's name tie-break gave", () => {
  const files = ["plugins/loop/index.js", "plugins/memory/index.js", "plugins/grounding/index.js", "plugins/router/index.js", "plugins/rea/index.js", "plugins/repo/index.js", "plugins/anchor/index.js", "plugins/shell-offline/index.js", "plugins/toolchain/index.js", "plugins/long-jobs/index.js"]
  const orders = new Map()
  for (const file of files) for (const m of readFileSync(join(ROOT, file), "utf8").matchAll(/name: "(kriya:[\w-]+)",?[\s\S]{0,200}?order: (\d+)/g)) orders.set(m[1], Number(m[2]))
  const values = [...orders.values()]
  assert.equal(new Set(values).size, values.length, JSON.stringify(Object.fromEntries(orders)))
  // Before: memory = milestones (10240), lean = repo-map (10255), digest = grounding = router (10260), names breaking ties
  const sorted = [...orders].sort((a, b) => a[1] - b[1]).map(([n]) => n)
  const before = (a, b) => assert.ok(sorted.indexOf(a) < sorted.indexOf(b), `${a} before ${b}: ${sorted.join(", ")}`)
  before("kriya:scout", "kriya:memory")
  before("kriya:memory", "kriya:milestones")
  before("kriya:milestones", "kriya:recall")
  before("kriya:loop-state", "kriya:lean")
  before("kriya:lean", "kriya:repo-map")
  before("kriya:repo-map", "kriya:work")
  before("kriya:work", "kriya:digest")
  before("kriya:digest", "kriya:grounding")
  before("kriya:grounding", "kriya:router")
  before("kriya:router", "kriya:rea")
})

test("W2-04: token totals count cache reads and writes (mission cards, overview)", () => {
  const board = missionBoard()
  board.created({ agent: { id: "a", session: { id: "s", header: { cwd: tmp() } } } })
  board.usage("s", { inputTokens: 100, cacheReadTokens: 4000, cacheWriteTokens: 500, outputTokens: 40 })
  assert.equal(board.cards.get("s").tokens, 4640)
  assert.deepEqual(meterFigures({ tokenUsage: { uncachedInputTokens: 100, cacheReadTokens: 4000, cacheWriteTokens: 500, outputTokens: 40 } }).usage, { input: 4600, output: 40, cacheRead: 4000 })
  assert.deepEqual(meterFigures({ tokenUsage: { outputTokens: 4 } }).usage, { input: undefined, output: 4, cacheRead: undefined })
})

test("W2-05a: vision declared by Ollama or an own model reaches the picker; Orchestration follows its head", () => {
  const home = freshHome()
  const file = join(home, "own-models.json")
  saveKey("deepseek", "sk-deepseek-123456", undefined, file)
  addModel("deepseek", "deepseek-vl", 65536, file, { vision: true })
  addModel("deepseek", "deepseek-chat", 65536, file)
  assert.deepEqual(launchOwn(file).models.map((m) => [m.id, m.vision === true]), [["own-1", true], ["own-2", false]])
  const local = { model: "llava-kriya", base: "llava", url: "http://127.0.0.1:11434/v1", vision: true, others: [{ model: "qwen-vl", base: "qwen-vl", context: 32768, vision: true }, { model: "coder", base: "coder", context: 32768 }] }
  assert.deepEqual(localPicks(local).map((p) => [p.id, p.vision === true]), [["local-2", true], ["local-3", false]])
  const o = { head: "own-1", worker: "local" }
  const own = { models: [{ id: "own-1", name: "VL", vision: true }, { id: "own-2", name: "Chat" }], orchestra: o, routes: {} }
  const env = launchEnv({ url: "http://relay", token: "t" }, {}, "auto", "own-1", ["balanced"], {}, {}, [], o, true, local, own, { reason: "x" })
  const images = env.KRIYA_MODEL_IMAGES.split(",")
  for (const id of ["local", LOCAL_LEAD_ALIAS, "local-2", "own-1"]) assert.ok(images.includes(id), `${id} in ${env.KRIYA_MODEL_IMAGES}`)
  for (const id of ["local-3", "own-2"]) assert.ok(!images.includes(id), id)
  assert.equal(launchEnv({ url: "http://relay", token: "t" }, { KRIYA_MODEL_IMAGES: "own-2" }).KRIYA_MODEL_IMAGES, "", "never from the shell")
  // The patch's models expression: listed ids take images, Orchestration follows its head, the rest unchanged
  const expression = (path) => /^ {8}models: !!js >-\n((?: {10}.*\n)+)/m.exec(readFileSync(path, "utf8"))[1].split("\n").map((l) => l.trim()).join(" ")
  const evaluate = (expr, vars) => new Function("process", `return ${expr}`)({ env: vars })
  const now = expression(join(ROOT, "bundle", "cordis.patch.yml"))
  const rows = Object.fromEntries(evaluate(now, env).map((m) => [m.id, m]))
  for (const id of ["local", LOCAL_LEAD_ALIAS, "local-2", "own-1", env.KRIYA_ORCHESTRA_PICK]) assert.deepEqual(rows[id]?.input, ["text", "image"], id)
  for (const id of ["local-3", "own-2"]) assert.equal(rows[id]?.input, undefined, id)
  // Without a declared model it evaluates exactly as 2.6.0's (HXT-REG-01's 1-to-1 entry)
  const old = expression(join(ROOT, "tests", "fixtures", "hx", "dumps-2.6.0", "kriya.dump.yml"))
  for (const vars of [{}, { ...env, KRIYA_MODEL_IMAGES: "balanced" }, { KRIYA_MODEL_IMAGES: "balanced,budget", KRIYA_ALLOWED_TIERS: "balanced,budget" }]) assert.deepEqual(evaluate(now, vars), evaluate(old, vars))
})

test("W2-05b: read_image under a model without image input says why, once per call; other models untouched", async () => {
  const hook = (image) => visionHook({ model: async () => ({ id: "deepseek-chat", image }) })
  const exec = { name: "read_image", agent: { id: "a" }, arguments: { file_path: "shot.png" } }
  const ok = await hook(false)(exec, { value: {} }, async () => ({ kind: "accept" }))
  assert.match(ok.content[0].text, /deepseek-chat\) doesn't declare image input.*Don't call read_image again/s)
  const failed = await hook(false)(exec, { isError: true, content: [{ type: "text", text: "cannot read" }] }, async () => ({ kind: "accept" }))
  assert.match(failed.content[0].text, /^This call failed: cannot read\n/)
  for (const image of [true, undefined]) assert.deepEqual(await hook(image)(exec, { value: {} }, async () => ({ kind: "accept" })), { kind: "accept" })
  assert.deepEqual(await hook(false)({ ...exec, name: "read" }, { value: {} }, async () => ({ kind: "accept" })), { kind: "accept" })
})

test("W2-06a: the relay tells the governor about a 429 before pausing, and keeps a 402's own headers", async () => {
  let calls = 0
  const provider = await listen(async (req, res) => {
    for await (const _ of req);
    if (req.url.includes("broke")) return res.writeHead(402, { "content-type": "application/json", "x-request-id": "req-123", "x-ratelimit-remaining": "0", "retry-after": "30" }).end('{"error":{"message":"Insufficient credits"}}')
    calls++
    if (calls <= 2) return res.writeHead(429, { "content-type": "application/json", "retry-after": "0" }).end('{"error":{"message":"rate limited"}}')
    res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"ok"}}]}')
  })
  const seen = []
  const governor = { acquire: async () => () => {}, observe: (status) => seen.push(status) }
  const KEY = "sk-or-v1-0123456789abcdef"
  const relay = await startGatewayProxy({ target: null, offline: "offline", encode: false, retryMs: 1, governor, routes: { "own-1": { url: `${provider.url}/busy`, model: "m", key: KEY, provider: "openrouter" }, "own-2": { url: `${provider.url}/broke`, model: "m", key: KEY, provider: "openrouter" } } })
  const send = (model) => fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [] }) })
  try {
    const ok = await send("own-1")
    assert.equal(ok.status, 400)
    assert.match(await ok.text(), /Provider paused/)
    assert.deepEqual(seen, [429])
    assert.equal(calls,1)
    relay.outage.resume({choice:"retry",confirmed:true})
    const broke = await send("own-2")
    assert.equal(broke.status, 402)
    assert.equal(broke.headers.get("x-request-id"), "req-123")
    assert.equal(broke.headers.get("x-ratelimit-remaining"), "0")
    assert.equal(broke.headers.get("retry-after"), "30")
    assert.match(await broke.text(), /Insufficient credits/)
  } finally {
    await relay.close()
    await provider.close()
  }
})

test("W2-06b: a local server that refuses reasoning_effort 'none' is asked once more without it", async () => {
  const bodies = []
  const server = await listen(async (req, res) => {
    let text = ""
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text)
    bodies.push(body)
    if (body.reasoning_effort !== undefined) return res.writeHead(400, { "content-type": "application/json" }).end('{"error":"unknown field reasoning_effort"}')
    res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"ok"}}]}')
  })
  await withEnv({ KRIYA_LOCAL_THINK: "off" }, async () => {
    const relay = await startGatewayProxy({ target: null, offline: "offline", encode: false, routes: { "local-2": { url: server.url, model: "m", provider: "local" } } })
    try {
      const answer = await fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "local-2", messages: [{ role: "user", content: "hi" }] }) })
      assert.equal(answer.status, 200)
      await answer.text()
      assert.equal(bodies.length, 2)
      assert.equal(bodies[0].reasoning_effort, "none")
      assert.equal("reasoning_effort" in bodies[1], false)
    } finally {
      await relay.close()
      await server.close()
    }
  })
})

test("W2-06c: the firewall retry's wait stops when the request is dropped", async () => {
  let calls = 0
  const fetchImpl = async () => (calls++, new Response("<html>Web Application Firewall. Request ID: abcdef123</html>", { status: 403, headers: { "content-type": "text/html" } }))
  const relay = await startGatewayProxy({ target: "http://kriya.invalid", encode: false, retryMs: 400, fetchImpl })
  try {
    const stop = new AbortController()
    const pending = fetch(`${relay.url}/api/harness/v1/me`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x", signal: stop.signal }).catch(() => "dropped")
    await new Promise((done) => setTimeout(done, 100))
    stop.abort()
    assert.equal(await pending, "dropped")
    await new Promise((done) => setTimeout(done, 600))
    assert.equal(calls, 1, "no second request after the person's request was dropped")
  } finally {
    await relay.close()
  }
})

test("W2-07a: a diagnostics checker that throws never fails the edit that succeeded", async () => {
  const home = freshHome()
  const dir = tmp()
  mkdirSync(join(dir, ".git"))
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true })
  writeFileSync(join(dir, "tsconfig.json"), "{}")
  writeFileSync(join(dir, "node_modules", ".bin", "tsc"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  writeFileSync(join(dir, "node_modules", ".bin", "tsc.cmd"), "@echo off\r\n")
  confirmChecker(dir, ["tsc"], home)
  const notes = []
  const edit = { name: "edit", arguments: { file_path: "src/a.ts" }, agent: { id: "a1", session: { id: "s1" } } }
  const host = (run) => ({ cwd: async () => dir, readOnly: () => false, home, note: (_e, kind, fields) => notes.push({ kind, ...fields }), run })
  const failing = await diagnosticsHook(host(async () => { throw new Error("spawn EACCES") }))(edit, { content: [] }, async () => ({ kind: "accept" }))
  assert.deepEqual(failing, { kind: "accept" })
  assert.deepEqual(notes, [{ kind: "skip", engine: "diagnostics", reason: "checker failed to run", checker: "tsc" }])
  const aborted = await diagnosticsHook(host(async () => { throw Object.assign(new Error("stop"), { name: "AbortError" }) }))(edit, { content: [] }, async () => ({ kind: "accept" }))
  assert.deepEqual(aborted, { kind: "accept" })
})

test("W2-07b: Best-of-N's consumed attempts belong to one plan: after a replan, step n builds again", async () => {
  const root = gitRepo()
  const home = tmp()
  await withEnv({ KRIYA_HOME: home }, async () => {
    const id = "agent-w2"
    savePlan(root, id, { goal: "g", steps: [{ title: "change x", done_when: "x is 5", files: ["app.js"] }] }, () => new Date("2026-12-21T10:00:00Z"))
    const normal = []
    const host = { spawn: async (_exec, _prompt, _label, live) => (normal.push(live.attempt), { output: [], stopReason: "completed" }), isBuilder: () => false }
    const run = async ({ cwd }) => {
      if (cwd.endsWith("2")) writeFileSync(join(cwd, "app.js"), "export const x = 5\n")
      return { code: cwd.endsWith("2") ? 0 : 1, output: "" }
    }
    const wrapped = withBestOfN(host, { cwd: async () => root, run, home, env: {} })
    const exec = { agent: { id, session: { id: "sess-w2", header: { cwd: root } } }, signal: new AbortController().signal }
    for (const attempt of [1, 2, 3, 4]) await wrapped.spawn(exec, "build", "Step 1", { n: 1, attempt })
    assert.deepEqual(normal, [1, 2], "attempt 4 consumed by Best-of-N")
    savePlan(root, id, { goal: "g2", steps: [{ title: "another step", done_when: "y", files: ["app.js"] }] }, () => new Date("2026-12-21T11:00:00Z"))
    await wrapped.spawn(exec, "build", "Step 1", { n: 1, attempt: 4 })
    assert.deepEqual(normal, [1, 2, 4], "the new plan's step 1 is built, not skipped")
  })
})

test("W2-07c: route policy keeps each session's decision apart, even with the same step title", async () => {
  const home = freshHome()
  const dir = tmp()
  await withEnv({ KRIYA_HOME: home }, async () => {
    const ctx = fakeCtx()
    const levels = { head: "escalation", worker: "budget", coder: "balanced" }
    const out = waveDEngines(ctx, { host: {}, folders: new WeakMap(), builders: new Set(), readOnly: () => false, levels, env: { KRIYA_ROUTE_POLICY: "on", KRIYA_RUN_RECORD: "on" } })
    const step = { title: "Build the parser" }
    out.tier(() => "budget", "s-one")({ attempt: 1, step })
    out.tier(() => "escalation", "s-two")({ attempt: 1, step })
    const agent = (id) => ({ id: `a-${id}`, session: { id, header: { cwd: dir } } })
    for (const fn of ctx.listeners.get("tools/result")) fn({ name: "kriya_step", agent: agent("s-one") }, { value: { title: step.title, status: "pass" } })
    for (const fn of ctx.listeners.get("tools/result")) fn({ name: "kriya_step", agent: agent("s-two") }, { value: { title: step.title, status: "fail" } })
    const outcome = (id) => readRecord(recordFile(dir, id, home)).filter((e) => e.kind === "route" && e.outcome)
    assert.deepEqual(outcome("s-one").map((e) => [e.level, e.outcome]), [["worker", "pass"]])
    assert.deepEqual(outcome("s-two").map((e) => [e.level, e.outcome]), [["head", "fail"]])
  })
})

test("W2-07d: attempt 3's strict rollback is never undone by loop v2's restore", async () => {
  freshHome()
  const dir = tmp()
  confirmCheck(dir, "check")
  savePlan(dir, "s-rb", { goal: "g", steps: [{ title: "Fix sum", done_when: "tests pass" }] }, undefined, { v2: true })
  const outputs = ["AssertionError: 0 !== 4", "SyntaxError: Unexpected token", "TypeError: x is not a function", ""]
  let attempt = 0
  const restored = []
  const rolled = []
  const result = await runStep({
    cwd: dir,
    sessionId: "s-rb",
    n: 1,
    spawn: async () => ({ output: [] }),
    verify: (label) => verifyStep({ cwd: dir, sessionId: "s-rb", step: label, v2: {}, tree: async () => undefined, run: async () => ({ exitCode: outputs[attempt] ? 1 : 0, timedOut: false, output: outputs[attempt++] }) }),
    v2: { snapshot: async (label) => `tree:${label}`, restore: async (tree, label) => restored.push(label) },
    guard: { restore: async (tree, why) => rolled.push([tree, why]) },
  })
  assert.equal(result.status, "pass")
  assert.equal(rolled.length, 1, JSON.stringify(rolled))
  assert.match(rolled[0][1], /attempts 2 and 3 of step 1 broke the build/)
  assert.deepEqual(restored, ["back to attempt 1 of step 1"], "only attempt 2's set-aside; nothing restored over the rollback")
  assert.equal(result.builders[2].rolledBack, true)
  assert.equal(result.builders[2].setAside, undefined)
})

test("W2-07e: commands, swarm2 and modes3 (custom modes with it) need the loop, as their bundle row does", () => {
  const variable = (flag) => SWITCHES.find(([f]) => f === flag)[1]
  const env = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on", [variable("commands")]: "on", [variable("swarm2")]: "on" }
  const rows = Object.fromEntries(featureMatrix({ env, home: freshHome() }).map((r) => [r.switch, r]))
  for (const flag of ["commands", "swarm2", "modes3"]) {
    assert.equal(rows[flag].state, "unavailable", flag)
    assert.match(rows[flag].reason, /--loop/, flag)
  }
  const on = Object.fromEntries(featureMatrix({ env: { ...env, KRIYA_LOOP: "on" }, home: freshHome() }).map((r) => [r.switch, r.state]))
  for (const flag of ["commands", "swarm2", "modes3"]) assert.equal(on[flag], "on", flag)
})

test("W2-08a: milestones.json is never read as a session; an empty plan is never done", async () => {
  const home = freshHome()
  await withEnv({ KRIYA_HOME: home }, async () => {
    const root = tmp()
    const dir = dirname(progressFiles(root, "x").json)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "milestones.json"), JSON.stringify({ milestones: [] }))
    assert.equal(latestSession(root), undefined)
    assert.equal(latestVerify(root, home), null)
    // A milestone bound to a plan with no steps stays active
    const project = gitRepo()
    await saveMilestones(project, [{ title: "M1", done_when: "it works" }])
    mkdirSync(dirname(progressFiles(project, "s-empty").json), { recursive: true })
    writeFileSync(progressFiles(project, "s-empty").json, JSON.stringify({ plan: { goal: "g", steps: [] }, runs: [] }))
    await bindPlan(project, "s-empty")
    const after = await syncMilestones(project, "s-empty")
    assert.equal(after.milestones[0].plan.sessionId, "s-empty", "the empty plan is the milestone's")
    assert.notEqual(after.milestones[0].status, "done")
  })
})

test("W2-08b: doctor reads Remote Control from the status: 400 and 2xx on, 404 off, anything else unknown", () => {
  assert.match(remoteControlLine(400), /^ok {4}.*: on$/)
  assert.match(remoteControlLine(204), /: on$/)
  assert.match(remoteControlLine(404), /: off \(harness\.remoteControl/)
  assert.match(remoteControlLine(0), /^note .*couldn't tell \(unreachable\)/)
  for (const s of [401, 500]) assert.match(remoteControlLine(s), new RegExp(`couldn't tell \\(HTTP ${s}\\)`))
})

test("W2-08c: the daemon's backoff and the local launcher's LM Studio probe", async () => {
  // Nothing answers: the daemon backs off 1 s, and Ctrl-C during that wait stops it at once
  const stop = new AbortController()
  const lines = []
  const began = Date.now()
  await runDaemon({ device: { url: "http://127.0.0.1:9", token: "t" }, folders: [tmp()], signal: stop.signal, log: (l) => (lines.push(l), /trying again/.test(l) && stop.abort()) })
  assert.ok(Date.now() - began < 900, `stopped in ${Date.now() - began} ms`)
  assert.ok(lines.some((l) => /trying again in 1 s/.test(l)), lines.join("\n"))
  // LM Studio already answering: Ollama isn't started
  let started = 0
  const start = async () => (started++, { started: false })
  const find = async () => ({ error: "No local model server is running" })
  await localWorker({ KRIYA_LOCAL_MODEL: "auto" }, { offered: true, alone: true }, find, start, async () => true)
  assert.equal(started, 0)
  await localWorker({ KRIYA_LOCAL_MODEL: "auto" }, { offered: true, alone: true }, find, start, async () => false)
  assert.equal(started, 1)
})

test("W2-08d: repo push and pull request honour Read only; the CI poller reports nothing once stopped; failures are capped", async () => {
  const root = gitRepo()
  const tools = Object.fromEntries(repoTools({ cwd: async () => root, approve: async () => assert.fail("never asked"), readOnly: () => true }).map((t) => [t.name, t]))
  const exec = { agent: { id: "a", session: { id: "s" } } }
  await assert.rejects(tools.repo_push.execute({}, exec), /Read only mode pushes nothing/)
  await assert.rejects(tools.pr_create.execute({ title: "t" }, exec), /Read only mode opens no pull request/)
  // Stopped while GitHub was answering: no failure reported, no further poll scheduled
  let answer
  const timers = []
  const failed = []
  const poller = ciPoller({ checks: () => new Promise((done) => (answer = done)), logs: async () => ({ text: "" }), onFail: (f) => failed.push(f), setTimer: (fn) => (timers.push(fn), { unref() {} }) })
  const tick = timers.shift()()
  poller.stop()
  answer({ checks: [{ name: "test", state: "FAILURE", link: "" }] })
  await tick
  assert.deepEqual(failed, [])
  assert.equal(timers.length, 0)
  assert.equal(MAX_FAILURES, 20)
})
