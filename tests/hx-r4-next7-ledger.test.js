import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"

import { PROTECTED_DIRS } from "../plugins/keyguard/index.js"
import { activityDir, activityLedger, activityProject, activityRecorder, answerFields, answerLedger, askedModel, estimate, ledgerLine, roleOf } from "../src/activity-ledger.js"
import { readLedger, readLine } from "../src/activity-stats.js"
import { answerOf, startGatewayProxy, usageOf } from "../src/gateway-proxy.js"
import { folder, kriya } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-40 (Harness 4.x Wave N7): what is written down for the Activity & cost page, and what never is.

const linesOf = (home) => readdirSync(activityDir(home)).flatMap((f) => readFileSync(join(activityDir(home), f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
const kept = () => {
  const lines = []
  return { lines, write: (kind, fields, t) => lines.push({ kind, ...fields, ...(t && { t }) }) }
}
const drain = async (stream) => {
  const out = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

test("H4-40a: an answer's figures are the provider's: what it leaves out stays out, never zero; the older reader says what it said", () => {
  const usage = { prompt_tokens: 1000, completion_tokens: 50, cost: 0.0012345, prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 100 }, completion_tokens_details: { reasoning_tokens: 30 } }
  const stream = `data: {"id":"gen-1","choices":[{"delta":{"content":"hi"}}]}\n\ndata: ${JSON.stringify({ id: "gen-1", choices: [], usage })}\n\ndata: [DONE]\n\n`
  assert.deepEqual(answerOf(stream), { id: "gen-1", prompt: 1000, output: 50, read: 800, write: 100, thinking: 30, cost: 1235 })
  assert.deepEqual(usageOf(stream), { inputTokens: 1000, outputTokens: 50, reportedCostMicroUsd: 1235 })
  assert.deepEqual(answerOf(JSON.stringify({ id: "x", usage: { prompt_tokens: 5, completion_tokens: 6 } })), { id: "x", prompt: 5, output: 6 }, "no cache, thinking or cost said: none claimed")
  assert.deepEqual(answerOf(JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 6, cost: 0, is_byok: true } })), { prompt: 5, output: 6, cost: 0, byok: true })
  assert.equal(answerOf(JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 6, cost: -1 } })).cost, undefined)
  assert.equal(answerOf("data: [DONE]\n\n"), null)
  // DeepSeek's own field for the cache
  assert.equal(answerOf(JSON.stringify({ usage: { prompt_tokens: 9, completion_tokens: 1, prompt_cache_hit_tokens: 4 } })).read, 4)
  assert.equal(answerFields({ provider: "openai", model: "m", answer: null }), undefined, "no count is no line")
  assert.equal(answerFields({ provider: "local", model: "m", answer: { prompt: 1, output: 1, cost: 5 } }).cost, undefined, "a model on this computer costs nothing")
})

test("H4-40a: the relay hands each counted answer over once, and passes it on byte for byte", async () => {
  const body = `data: ${JSON.stringify({ id: "gen-9", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.5 } })}\n\ndata: [DONE]\n\n`
  const ledger = kept()
  const used = []
  const relay = await startGatewayProxy({
    offline: "off",
    encode: false,
    routes: { "own-1": { provider: "openrouter", model: "a/b", url: "https://openrouter.invalid/v1", key: "k" } },
    onUsage: (u) => used.push(u),
    onAnswer: answerLedger(() => {}, ledger),
    fetchImpl: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
  })
  try {
    const r = await fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "own-1", messages: [{ role: "user", content: "my secret question" }] }) })
    assert.equal(await r.text(), body)
    assert.deepEqual(ledger.lines, [{ kind: "answer", id: "gen-9", provider: "openrouter", model: "a/b", input: 10, output: 2, cost: 500_000 }])
    assert.equal(used.length, 1)
    assert.equal(used[0].reportedCostMicroUsd, 500_000)
  } finally {
    await relay.close()
  }
})

const session = (id, cwd, over = {}) => ({ id, cwd, ...over })
test("H4-40b: a request is written for its lead, task, project, mode and role, with counts only: no question, answer, step title or path", async () => {
  const cwd = folder()
  const headers = { lead: session("lead", cwd), kid: session("kid", cwd, { origin: "subagent", parentSession: "lead" }) }
  const ledger = kept()
  const env = { KRIYA_MODEL_NAMES: JSON.stringify({ "own-1": "OpenRouter · a/b", balanced: "Kriya Balanced" }), KRIYA_MODEL_PRICES: JSON.stringify({ balanced: { inputPerMTok: 900_000, outputPerMTok: 3_000_001 } }) }
  const r = activityRecorder({ headerOf: (id) => headers[id], modeOf: () => "build", ledger, env })
  const ask = (options, usage, id) =>
    drain(r.stream(options, () => (async function* () {
      yield { type: "text", text: "the answer SECRET-ANSWER" }
      if (usage) yield { type: "usage", usage }
      yield { type: "finish", reason: { kind: "stop" }, replayState: { response: { responseId: id } } }
    })()))
  r.event({ id: "lead" }, { type: "turn/start", data: { turn: 3 } })
  const passed = await ask({ sessionId: "lead", model: "own-1", messages: "SECRET-PROMPT" }, { inputTokens: 100, outputTokens: 7, cacheReadTokens: 900 }, "gen-1")
  assert.equal(passed.length, 3, "the stream goes on as it was")
  r.event({ id: "kid" }, { type: "subagent/descriptor", data: { label: "Step 2: rename SECRET-STEP" } })
  await ask({ sessionId: "kid", model: "balanced" }, { inputTokens: 10, outputTokens: 1 })
  await ask({ sessionId: "lead", model: "own-1", purpose: "session-title" }, null, "bad id\n")
  assert.deepEqual(ledger.lines.map(({ project, name, ...l }) => l), [
    { kind: "request", session: "lead", turn: 3, mode: "build", role: "lead", where: "own", model: "OpenRouter · a/b", input: 100, output: 7, read: 900, id: "gen-1" },
    { kind: "request", session: "lead", helper: "kid", turn: 3, mode: "build", role: "builder", where: "kriya", model: "Kriya Balanced", input: 10, output: 1, estimate: 13, price: [900_000, 3_000_001] },
    { kind: "request", session: "lead", turn: 3, mode: "build", role: "title", where: "own", model: "OpenRouter · a/b", ended: "stop" },
  ])
  const all = JSON.stringify(ledger.lines)
  assert.doesNotMatch(all, /SECRET|rename/)
  assert.ok(!all.includes(cwd), "a folder's path is never kept, only its name")
  for (const { kind, ...fields } of ledger.lines) assert.equal(readLine(ledgerLine(kind, fields, 1)).kind, kind)
})

test("H4-40b: a person who stops an answer, and a ledger that fails, never stop the session", async () => {
  const r = activityRecorder({ headerOf: () => undefined, ledger: { write: () => { throw new Error("disk") } } })
  const source = () => (async function* () {
    yield { type: "text" }
    yield { type: "text" }
  })()
  for await (const chunk of r.stream({ sessionId: "s", model: "m" }, source)) {
    assert.ok(chunk)
    break
  }
  assert.equal((await drain(r.stream({ sessionId: "s", model: "m" }, source))).length, 2)
  const same = source()
  assert.equal(r.stream({ model: "m" }, () => same), same, "no session: untouched")
})

test("H4-40b: whose model, what for, and what it is estimated at", () => {
  assert.equal(askedModel("local-2", {}).where, "local")
  assert.equal(askedModel("own-1", {}).where, "own")
  assert.equal(askedModel("balanced", {}).where, "kriya")
  assert.equal(askedModel("balanced", { KRIYA_STANDALONE: "on" }).where, "own", "in Standalone a tier is one of the person's own")
  const helper = { origin: "subagent" }
  assert.deepEqual(["Step 12: x", "Scout", "Side", "Advice", "@docs", "Independent review", "else"].map((label) => roleOf({ header: helper, label })), ["builder", "scout", "side", "advisor", "agent", "reviewer", "helper"])
  assert.equal(roleOf({ header: {}, env: { KRIYA_AUTOMATION_CHILD: "1" } }), "automation")
  // Whole micro-USD, rounded up, past what a float can hold
  assert.equal(estimate({ prompt: 1, output: 0 }, { inputPerMTok: 1, outputPerMTok: 0 }), 1)
  assert.equal(estimate({ prompt: 1_000_000, output: 0 }, { inputPerMTok: 250_000, outputPerMTok: 0 }), 250_000)
  assert.equal(estimate({ prompt: 900_719_925_474, output: 1 }, { inputPerMTok: 9_999_991, outputPerMTok: 7 }), Number((900_719_925_474n * 9_999_991n + 7n + 999_999n) / 1_000_000n))
})

test("H4-40b: a worktree counts for its repository", () => {
  const repo = folder()
  mkdirSync(join(repo, ".git", "worktrees", "part-1"), { recursive: true })
  const part = mkdtempSync(join(tmpdir(), "kriya-part-"))
  writeFileSync(join(part, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "part-1")}\n`)
  assert.deepEqual(activityProject(part), activityProject(repo))
  // Git on Windows writes its own line ends
  writeFileSync(join(part, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "part-1")}\r\n`)
  assert.deepEqual(activityProject(part), activityProject(repo))
})

test("H4-40c: a task's end keeps its checks by step number: the baseline and older runs don't count, no step's name is kept", () => {
  const cwd = folder()
  const ledger = kept()
  let now = 1_000_000
  const at = (t) => new Date(t).toISOString()
  const progress = () => ({ runs: [
    { step: "old", status: "fail", at: at(1000) },
    { step: "baseline", status: "fail", at: at(1_000_100) },
    { step: "SECRET step", status: "fail", at: at(1_000_200) },
    { step: "other", status: "pass", at: at(1_000_300) },
    { step: "SECRET step", status: "pass", at: at(1_000_400) },
  ] })
  const r = activityRecorder({ headerOf: (id) => ({ cwd, ...(id === "kid" && { origin: "subagent", parentSession: "s" }) }), ledger, now: () => now, progress })
  r.event({ id: "s" }, { type: "turn/start", data: { turn: 1 } })
  r.event({ id: "kid" }, { type: "turn/start", data: { turn: 1 } })
  now += 5000
  r.event({ id: "kid" }, { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } })
  r.event({ id: "s" }, { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } })
  assert.equal(ledger.lines.length, 1, "a helper's turn is part of its lead's")
  const { project, name, ...turn } = ledger.lines[0]
  assert.deepEqual(turn, { kind: "turn", session: "s", turn: 1, how: "done", ms: 5000, checks: [[1, 0, 1_000_200], [2, 1, 1_000_300], [1, 1, 1_000_400]] })
  assert.doesNotMatch(JSON.stringify(ledger.lines), /SECRET/)
  for (const [kind, how] of [["aborted", "stopped"], ["blocked", "stopped"], ["error", "error"], ["new-kind", "error"]]) {
    r.event({ id: "s" }, { type: "turn/start", data: { turn: 2 } })
    r.event({ id: "s" }, { type: "turn/end", data: { turn: 2, reason: { kind } } })
    assert.equal(ledger.lines.at(-1).how, how)
  }
})

test("H4-40d: four Kriya processes writing at once lose nothing and garble nothing", async () => {
  const home = freshHome()
  const script = `const { activityLedger } = await import(${JSON.stringify(new URL("../src/activity-ledger.js", import.meta.url).href)})
    const l = activityLedger({ home: process.env.KRIYA_HOME })
    for (let i = 0; i < 400; i++) l.write("answer", { id: process.argv[1] + "-" + i, provider: "openrouter", model: "x".repeat(100), input: i, output: 1, cost: 3 })`
  await Promise.all(["a", "b", "c", "d"].map((who) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, who], { env: { ...process.env, KRIYA_HOME: home, NODE_TEST_CONTEXT: undefined } })))
  const { asks, health } = await readLedger(home)
  assert.equal(asks.length, 1600)
  assert.deepEqual(health.bad, [])
  assert.equal(asks.reduce((n, a) => n + a.money, 0), 4800)
  if (process.platform !== "win32") for (const f of readdirSync(activityDir(home))) assert.equal(statSync(join(activityDir(home), f)).mode & 0o077, 0, `${f} is the person's alone`)
})

test("H4-40d: a line cut off by a crash spoils only itself; what a full disk refuses is kept, tried again and said", async () => {
  const home = freshHome()
  const l = activityLedger({ home })
  const answer = { provider: "openrouter", model: "m", input: 1, output: 1, cost: 10 }
  l.write("answer", answer)
  const [file] = readdirSync(activityDir(home))
  appendFileSync(join(activityDir(home), file), '\n{"v":1,"t":17')
  l.write("answer", answer)
  const { asks, health } = await readLedger(home)
  assert.equal(asks.length, 2)
  assert.deepEqual(health.bad, [{ file, lines: 1 }])

  const other = freshHome()
  let full = true
  const said = []
  const full_ = activityLedger({ home: other, log: (t) => said.push(t), append: (...args) => {
    if (full) throw Object.assign(new Error("no space"), { code: "ENOSPC" })
    appendFileSync(...args)
  } })
  assert.equal(full_.write("answer", answer), false)
  assert.equal(full_.write("answer", answer), false)
  assert.deepEqual(full_.unsaved(), { waiting: 2, dropped: 0 })
  assert.equal(said.length, 1, "said once, not for every line")
  assert.match(said[0], /ENOSPC/)
  full = false
  assert.equal(full_.write("answer", answer), true)
  assert.deepEqual(full_.unsaved(), { waiting: 0, dropped: 0 })
  assert.equal(linesOf(other).length, 3)
  full = true
  for (let i = 0; i < 1005; i++) full_.write("answer", answer)
  assert.deepEqual(full_.unsaved(), { waiting: 1000, dropped: 5 }, "bounded, and what was given up is counted")
})

test("H4-40e: an agent can't read it: not through its file tools, and kriya stats is the person's", async () => {
  assert.ok(PROTECTED_DIRS.includes("activity"))
  const home = freshHome()
  const run = await kriya(["stats"], folder(), { KRIYA_HOME: home, KRIYA_AGENT_SHELL: "1" })
  assert.notEqual(run.code, 0)
  assert.match(run.stdout + run.stderr, /yours alone/)
})

test("H4-40f: it is part of the run record: that switch off, the relay writes nothing and the page's row is off", () => {
  assert.match(readFileSync(join(ROOT, "src", "launch.js"), "utf8"), /const activity = process\.env\.KRIYA_RUN_RECORD === "on" \? answerLedger\(say\) : null/)
  for (const profile of ["kriya", "kriya-run", "kriya-acp"]) assert.match(readFileSync(join(ROOT, "expected", `${profile}.dump.yml`), "utf8"), /- id: kriya-stats\r?\n\s+name: '@kriya-ai\/harness-stats'\r?\n\s+disabled: !!js process\.env\.KRIYA_RUN_RECORD !== 'on'/)
})
