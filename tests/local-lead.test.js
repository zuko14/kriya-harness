import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { planTool } from "../plugins/loop/index.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { launchEnv } from "../src/launch.js"
import { isLocalModel } from "../src/lean.js"
import { contextPack, DEFAULT_HEAD_CALLS, diagnosePrompt, headBudget, headCall, headCallCap, LOCAL_LEAD_ALIAS, PACK_CHARS, parseHeadPlan, planPrompt } from "../src/local-lead.js"
import { localQueue, quietThinking, repairArguments, repairingStream, withThinking } from "../src/local-stream.js"
import { builderPrompt, readPlan, runStep, savePlan } from "../src/loop.js"
import { stripState } from "../src/runstrip.js"
import { tierFor } from "../src/orchestra.js"
import { confirmCheck, readProgress, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Local lead (src/local-lead.js) and the relay's care for local models
// (src/local-stream.js), owner 2026-12-03: the session on this computer's
// model, the frontier head only in a few counted, tool-less calls. LL-*.

const O = { head: "own-1", worker: "local" }

function project() {
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-ll-")))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "hr", scripts: { test: "vitest run", lint: "eslint ." }, dependencies: { next: "16" } }))
  confirmCheck(dir, "npm test")
  savePlan(dir, "s", { goal: "g", steps: [{ title: "one", done_when: "it works", files: ["a.js"] }] })
  return dir
}
const FAIL = { exitCode: 1, timedOut: false, output: "AssertionError: SAME\n  at a.js:3" }
const PASS = { exitCode: 0, timedOut: false, output: "ok" }
const verifier = (dir, results, extra = {}) => {
  let i = 0
  return (label) => verifyStep({ cwd: dir, sessionId: "s", step: label, tree: async () => undefined, run: async () => results[Math.min(i++, results.length - 1)], ...extra })
}

test("LL-01: the head-call cap from KRIYA_HEAD_CALLS (0–30), else the default; the budget counts by code", () => {
  assert.equal(headCallCap({}), DEFAULT_HEAD_CALLS)
  assert.equal(headCallCap({ KRIYA_HEAD_CALLS: "0" }), 0)
  assert.equal(headCallCap({ KRIYA_HEAD_CALLS: "30" }), 30)
  for (const bad of ["31", "-1", "x", "1.5"]) assert.equal(headCallCap({ KRIYA_HEAD_CALLS: bad }), DEFAULT_HEAD_CALLS, bad)
  const b = headBudget(2)
  assert.equal(b.use("s", "plan"), true)
  assert.equal(b.use("s", "diagnosis"), true)
  assert.equal(b.use("s", "advice"), false)
  assert.equal(b.used("s"), 2)
  assert.deepEqual(b.kinds("s"), { plan: 1, diagnosis: 1 })
  assert.equal(b.use("other", "plan"), true, "per session")
  assert.equal(headBudget(0).use("s", "plan"), false)
})

test("LL-02: the context pack is built by code, bounded, and holds the branch, uncommitted files, rules and scripts", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-pack-")))
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir })
  writeFileSync(join(dir, "AGENTS.md"), `# Rules\nTenant isolation always.\n${"x".repeat(5000)}`)
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "hr", scripts: { test: "vitest run" }, dependencies: { next: "16" } }))
  writeFileSync(join(dir, ".env.local"), "SECRET=1")
  const pack = contextPack(dir)
  assert.ok(pack.length <= PACK_CHARS)
  assert.match(pack, /Git: branch main; \d+ uncommitted file/)
  assert.match(pack, /Project rules \(AGENTS\.md, start\):\n# Rules\nTenant isolation always\./)
  assert.match(pack, /scripts:\ntest: vitest run/)
  assert.match(pack, /dependencies: next/)
  assert.doesNotMatch(pack, /Top of the tree:[^\n]*\.env\.local/)
  assert.doesNotMatch(pack, /SECRET=1/)
})

test("LL-03: the head's plan replaces only the goal and steps; anything else leaves the draft", () => {
  const draft = { goal: "Leave page", steps: [{ title: "do it", done_when: "works" }], contract: { kind: "feature" } }
  const prompt = planPrompt("PACK", draft)
  assert.match(prompt, /<project>\nPACK\n<\/project>/)
  assert.match(prompt, /"title": "do it"/)
  const good = 'Here: {"goal":"Leave approval page","steps":[{"title":"Schema","done_when":"migration test passes","files":["db/x.sql"],"blueprint":{"approach":"add table"}},{"title":"UI","done_when":"e2e passes","after":[1]}]} done'
  const refined = parseHeadPlan(good, draft)
  assert.equal(refined.goal, "Leave approval page")
  assert.equal(refined.steps.length, 2)
  assert.deepEqual(refined.contract, { kind: "feature" })
  assert.deepEqual(refined.steps[0].blueprint, { approach: "add table" })
  for (const bad of ["no json", '{"goal":"g","steps":[]}', '{"steps":[{"title":"x"}]}', `{"steps":${JSON.stringify(Array.from({ length: 8 }, () => ({ title: "t", done_when: "d" })))}}`, "{broken"]) assert.equal(parseHeadPlan(bad, draft), undefined, bad)
})

test("LL-04: a diagnosis prompt carries the step, the check's failure lines and the diff, bounded, as data", () => {
  const p = diagnosePrompt({ step: { title: "Schema", done_when: "tests pass", files: ["a.sql"] }, n: 2, previous: { command: "npm test", exitCode: 1, output: "x".repeat(9000), kind: "test" }, history: [{ attempt: 1, kind: "test" }], diff: "+ add" })
  assert.match(p, /building step 2/)
  assert.match(p, /Latest check: `npm test`, exit 1, failure class test:\n<output>\nx+…\n<\/output>/)
  assert.match(p, /The builder's change so far:\n<output>\n\+ add\n<\/output>/)
  assert.ok(p.length < 8000)
})

test("LL-05: under Local lead the head never builds: each escalation point is one diagnosis, given to the next local builder", async () => {
  const dir = project()
  const tiers = []
  const prompts = []
  const asked = []
  const orchestra = {
    head: O.head,
    worker: O.worker,
    localLead: true,
    tier: (input) => tierFor({ orchestra: O, ...input }),
    diagnose: async (input) => (asked.push(input.previous.attempt), `Cause ${asked.length}: fix a.js line 3`),
  }
  const result = await runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async (prompt, _l, live) => (tiers.push(live.tier), prompts.push(prompt), { output: [] }), verify: verifier(dir, [FAIL, FAIL, FAIL, PASS]), orchestra })
  assert.equal(result.status, "pass")
  assert.deepEqual(tiers, ["local", "local", "local", "local"], "the head never builds")
  assert.deepEqual(asked, [2, 3], "a diagnosis where the head would have taken over, once per failure")
  assert.doesNotMatch(prompts[1], /stronger model read this failure/)
  assert.match(prompts[2], /A stronger model read this failure and the change so far\. Its diagnosis \(check it against the code before you follow it\):\n```\nCause 1: fix a\.js line 3\n```/)
  assert.match(prompts[3], /Cause 2/)
  // A diagnosis that fails (cap reached, head down) leaves the builder as before
  const dir2 = project()
  const t2 = []
  const r2 = await runStep({ cwd: dir2, sessionId: "s", n: 1, spawn: async (_p, _l, live) => (t2.push(live.tier), { output: [] }), verify: verifier(dir2, [FAIL, FAIL, PASS]), orchestra: { ...orchestra, diagnose: async () => undefined } })
  assert.equal(r2.status, "pass")
  assert.deepEqual(t2, ["local", "local", "local"])
})

test("LL-06: a local worker repeating itself untouched gets one diagnosis, then stalls as before", async () => {
  const dir = project()
  const tiers = []
  let diagnoses = 0
  const orchestra = { head: O.head, worker: O.worker, localLead: true, tier: (input) => tierFor({ orchestra: O, ...input }), diagnose: async () => (diagnoses++, "Try another cause") }
  const r = await runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async (_p, _l, live) => (tiers.push(live.tier), { output: [] }), verify: verifier(dir, [FAIL], { guard: true }), guard: { snapshot: async () => "same-tree" }, orchestra })
  assert.equal(r.status, "blocked")
  assert.equal(r.stalled, "the same failure again with no file changed")
  assert.deepEqual(tiers, ["local", "local", "local"])
  assert.equal(diagnoses, 1)
})

test("LL-07: kriya_plan takes the head's refined plan; a refinement the rules refuse, or none, keeps the draft", async () => {
  const dir = project()
  const host = (refine) => ({ isBuilder: () => false, cwd: async () => dir, checked: () => true, refinePlan: refine })
  const exec = { agent: { id: "lead" } }
  const draft = { goal: "Leave page", steps: [{ title: "draft step", done_when: "works" }] }
  await planTool(host(async () => ({ goal: "Leave page", steps: [{ title: "Schema", done_when: "db test passes" }, { title: "UI", done_when: "e2e passes" }] }))).execute(draft, exec)
  assert.deepEqual(readPlan(dir, "lead").steps.map((s) => s.title), ["Schema", "UI"])
  await planTool(host(async () => ({ goal: "x", steps: [{ title: "", done_when: "" }] }))).execute(draft, { agent: { id: "lead2" } })
  assert.deepEqual(readPlan(dir, "lead2").steps.map((s) => s.title), ["draft step"])
  await planTool(host(async () => Promise.reject(new Error("down")))).execute(draft, { agent: { id: "lead3" } })
  assert.deepEqual(readPlan(dir, "lead3").steps.map((s) => s.title), ["draft step"])
})

test("LL-08: headCall is one tool-less, non-streamed request through the relay with the session's token", async () => {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) })
    if (seen.length === 2) return res.writeHead(402).end("{}")
    res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"  The cause is X.  "}}]}')
  })
  await new Promise((d) => server.listen(0, "127.0.0.1", d))
  const env = { KRIYA_GATEWAY_URL: `http://127.0.0.1:${server.address().port}/api/harness/v1`, KRIYA_DEVICE_TOKEN: "tok" }
  try {
    assert.equal(await headCall({ model: "own-1", user: "why?", env }), "The cause is X.")
    assert.equal(seen[0].url, "/api/harness/v1/chat/completions")
    assert.equal(seen[0].auth, "Bearer tok")
    assert.equal(seen[0].body.stream, false)
    assert.equal(seen[0].body.model, "own-1")
    assert.equal(seen[0].body.tools, undefined)
    assert.equal(seen[0].body.messages[0].role, "system")
    await assert.rejects(headCall({ model: "own-1", user: "why?", env }), /402/)
    await assert.rejects(headCall({ model: "own-1", user: "x", env: {} }), /no gateway/)
  } finally {
    await new Promise((d) => server.close(d))
  }
})

test("LL-09: the picker offers Local lead only when the worker is local and the head isn't; the relay sends it to the local model", () => {
  const device = { url: "http://relay", token: "t" }
  const local = { model: "mimo:9b", base: "mimo:9b", url: "http://127.0.0.1:11434/v1" }
  const o = { head: "own-1", worker: "local" }
  const own = { models: [{ id: "own-1", name: "Gemini neon" }], orchestra: o, routes: {} }
  const env = launchEnv(device, {}, "auto", "own-1", ["balanced"], {}, {}, [], o, true, local, own, { reason: "x" })
  assert.equal(env.KRIYA_LOCAL_LEAD_PICK, LOCAL_LEAD_ALIAS)
  assert.equal(env.KRIYA_LOCAL_LEAD_NAME, "Local lead · mimo:9b + Gemini neon")
  const o2 = { head: "own-1", worker: "own-2" }
  const two = launchEnv(device, {}, "auto", "own-1", ["balanced"], {}, {}, [], o2, true, local, { models: [{ id: "own-1", name: "A" }, { id: "own-2", name: "B" }], orchestra: o2, routes: {} }, { reason: "x" })
  assert.equal(two.KRIYA_LOCAL_LEAD_PICK, undefined)
  // Never from the shell
  assert.equal(launchEnv(device, { KRIYA_LOCAL_LEAD_PICK: "x" }).KRIYA_LOCAL_LEAD_PICK, undefined)
  assert.equal(isLocalModel(LOCAL_LEAD_ALIAS), true, "a Local lead session works lean")
  const dump = readFileSync(join(ROOT, "expected", "kriya.dump.yml"), "utf8")
  assert.match(dump, /process\.env\.KRIYA_LOCAL_LEAD_PICK \?\s+\[\{ id:\s+process\.env\.KRIYA_LOCAL_LEAD_PICK/)
  assert.match(dump, /- id: tool-result-pruner\n {2}name: '@deepseek-ai\/dsh-compaction-tool-result-pruner'\n {2}config:\n {4}thresholdChars: 6000\n {4}headChars: 3000\n {4}tailChars: 1500\n {2}disabled: !!js process\.env\.KRIYA_PRUNER !== 'on'/)
})

test("LL-10: thinking off only for a builder's first attempt; on for the lead and for a retry; the switch overrides", () => {
  const builder = { messages: [{ role: "system", content: "s" }, { role: "user", content: "Step 1. Do only this step, then stop." }] }
  const retry = { messages: [{ role: "user", content: [{ type: "text", text: "Do only this step, then stop.\nThe previous attempt failed the project's check (`npm test`, exit 1)" }] }] }
  const lead = { messages: [{ role: "user", content: "Add a leave page" }] }
  assert.equal(quietThinking(builder, {}), true)
  assert.equal(quietThinking(retry, {}), false)
  assert.equal(quietThinking(lead, {}), false)
  assert.equal(quietThinking(lead, { KRIYA_LOCAL_THINK: "off" }), true)
  assert.equal(quietThinking(builder, { KRIYA_LOCAL_THINK: "on" }), false)
  assert.equal(JSON.parse(withThinking(Buffer.from(JSON.stringify(builder)), {}).toString()).reasoning_effort, "none")
  const kept = Buffer.from(JSON.stringify(lead))
  assert.equal(withThinking(kept, {}), kept)
  assert.equal(withThinking(Buffer.from("not json"), {}).toString(), "not json")
  assert.equal(JSON.parse(withThinking(Buffer.from(JSON.stringify({ ...builder, reasoning_effort: "high" })), {}).toString()).reasoning_effort, "high", "an explicit choice stays")
})

test("LL-11: a small model's broken tool arguments are repaired; valid ones are untouched; hopeless ones pass on", () => {
  assert.equal(repairArguments('{"path":"a.js"}'), '{"path":"a.js"}')
  assert.equal(repairArguments(""), "{}")
  assert.deepEqual(JSON.parse(repairArguments('```json\n{"path": "a.js",}\n```')), { path: "a.js" })
  assert.deepEqual(JSON.parse(repairArguments("{path: 'x'}".replace("'x'", '"x"'))), { path: "x" })
  assert.deepEqual(JSON.parse(repairArguments('{"all": True, "n": None}')), { all: true, n: null })
  assert.deepEqual(JSON.parse(repairArguments('Sure: {"command": "npm test"} done')), { command: "npm test" })
  assert.equal(repairArguments("{totally broken"), "{totally broken")
})

const sse = (events) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("")
async function through(text, chunkSize = 7) {
  const bytes = new TextEncoder().encode(text)
  const input = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize))
      c.close()
    },
  })
  return new Response(input.pipeThrough(repairingStream())).text()
}
const events = (text) => text.split("\n\n").filter(Boolean).map((e) => e.slice(6)).map((d) => (d === "[DONE]" ? d : JSON.parse(d)))

test("LL-12: the stream's tool-call fragments are joined, repaired and sent once before the finish; text streams through", async () => {
  const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: "m" }
  const out = events(
    await through(
      sse([
        { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Reading." }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "read", arguments: '{"path": ' } }] }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"a.js",}' } }] }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...base, choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
        "[DONE]",
      ])
    )
  )
  assert.equal(out[0].choices[0].delta.content, "Reading.")
  assert.deepEqual(out[1].choices[0].delta.tool_calls, [{ index: 0, id: "t1", type: "function", function: { name: "read", arguments: '{"path": "a.js"}' } }])
  assert.equal(out[2].choices[0].finish_reason, "tool_calls", "a model that called a tool and said stop")
  assert.deepEqual(out[3].usage, { prompt_tokens: 3, completion_tokens: 2 })
  assert.equal(out.at(-1), "[DONE]")
  // No tool call: the stream is the same events
  const plain = sse([{ ...base, choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }] }, "[DONE]"])
  assert.deepEqual(events(await through(plain)), events(plain))
})

test("LL-13: local requests run one at a time, each held until its answer has finished", async () => {
  const q = localQueue()
  const log = []
  const job = (name, ms) => () => new Promise((d) => (log.push(`${name} start`), setTimeout(() => (log.push(`${name} end`), d(name)), ms)))
  const results = await Promise.all([q.run(job("a", 30)), q.run(job("b", 5)), q.run(() => Promise.reject(new Error("x"))).catch(() => "failed"), q.run(job("c", 1))])
  assert.deepEqual(results, ["a", "b", "failed", "c"])
  assert.deepEqual(log, ["a start", "a end", "b start", "b end", "c start", "c end"])
})

test("LL-14: through the relay: a local builder's request goes without thinking, its tool call is repaired, and two never overlap", async () => {
  let active = 0
  let most = 0
  const bodies = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    bodies.push(JSON.parse(Buffer.concat(chunks).toString()))
    active++
    most = Math.max(most, active)
    await new Promise((d) => setTimeout(d, 30))
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write(`data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "t", type: "function", function: { name: "bash", arguments: "{command: \"npm test\"}" } }] }, finish_reason: "tool_calls" }] })}\n\n`)
    res.end("data: [DONE]\n\n")
    active--
  })
  await new Promise((d) => server.listen(0, "127.0.0.1", d))
  const relay = await startGatewayProxy({ target: null, offline: "offline", encode: false, local: { url: `http://127.0.0.1:${server.address().port}/v1`, model: "mimo:9b" }, aliases: { [LOCAL_LEAD_ALIAS]: "local" } })
  const send = (model, text) =>
    fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, stream: true, tools: [{ type: "function", function: { name: "bash" } }], messages: [{ role: "user", content: text }] }) }).then((r) => r.text())
  try {
    const [a, b] = await Promise.all([send("local", "Do only this step, then stop."), send(LOCAL_LEAD_ALIAS, "Add a leave page")])
    assert.equal(most, 1, "one local request at a time")
    for (const out of [a, b]) assert.equal(JSON.parse(events(out)[0].choices[0].delta.tool_calls[0].function.arguments).command, "npm test")
    const builder = bodies.find((x) => x.messages[0].content.startsWith("Do only"))
    const lead = bodies.find((x) => x.messages[0].content.startsWith("Add"))
    assert.equal(builder.reasoning_effort, "none")
    assert.equal(lead.reasoning_effort, undefined)
    assert.equal(lead.model, "mimo:9b", "Local lead goes to the local model")
  } finally {
    await relay.close()
    await new Promise((d) => server.close(d))
  }
})

test("LL-15: the Run strip shows the session's frontier calls of its cap", () => {
  const plan = { at: "t", goal: "g", steps: [{ title: "one", doneWhen: "x" }] }
  const state = stripState({ sessionId: "s", progress: { plan, runs: [], headCalls: { used: 2, cap: 8, kinds: { plan: 1, diagnosis: 1 } } }, live: { n: 1, startedAt: 0 }, ledger: null, orchestra: O, now: 10 })
  assert.deepEqual(state.frontier, { used: 2, cap: 8, kinds: "1 plan, 1 diagnosis" })
  assert.equal(stripState({ sessionId: "s", progress: { plan, runs: [] }, live: { n: 1, startedAt: 0 }, ledger: null, now: 10 }).frontier, null)
})

test("LL-16: a builder's prompt without a diagnosis is as before", () => {
  const plan = { goal: "g", steps: [{ title: "one", doneWhen: "x", files: [] }] }
  const previous = { attempt: 1, command: "npm test", exitCode: 1, output: "boom" }
  assert.equal(builderPrompt(plan, 1, previous).includes("stronger model"), false)
  assert.match(builderPrompt(plan, 1, { ...previous, diagnosis: "Cause: X" }), /Cause: X/)
})

test("LL-17: a paid provider's 429 is asked again after Retry-After; a local server's error is never retried", async () => {
  let paid = 0
  let local = 0
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    if (req.url.startsWith("/paid")) {
      paid++
      if (paid === 1) return res.writeHead(429, { "content-type": "application/json", "retry-after": "0" }).end('{"error":{"message":"rate limited"}}')
      return res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"ok"}}]}')
    }
    local++
    res.writeHead(429, { "content-type": "application/json" }).end('{"error":"busy"}')
  })
  await new Promise((d) => server.listen(0, "127.0.0.1", d))
  const at = `http://127.0.0.1:${server.address().port}`
  const logs = []
  const relay = await startGatewayProxy({ target: null, offline: "offline", encode: false, retryMs: 1, log: (t) => logs.push(t), routes: { "own-1": { url: `${at}/paid`, model: "m", key: "k", provider: "openrouter" } }, local: { url: `${at}/local`, model: "q" } })
  const send = (model) => fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [] }) })
  try {
    assert.equal((await send("own-1")).status, 200)
    assert.equal(paid, 2)
    assert.match(logs.join("\n"), /is rate-limiting this key; asking again in 0 s/)
    assert.equal((await send("local")).status, 429)
    assert.equal(local, 1)
  } finally {
    await relay.close()
    await new Promise((d) => server.close(d))
  }
})
