import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { _resetEffort, autoEffort, effortFor, lastRequest, noteRequest } from "../src/effort.js"
import { launchEnv } from "../src/launch.js"
import { STANDALONE_SWITCHES, SWITCHES } from "../src/modes.js"
import { addModel, launchOwn, saveKey, setOrchestra } from "../src/own-models.js"

// Effort levels (src/effort.js): low, medium, high, xhigh for OpenRouter models in the picker, and
// one picked per turn by code when the person leaves it open. EF-*.

const KEY = "sk-or-v1-0123456789abcdef"

test("EF-01: the request decides low, medium or high; never xhigh", () => {
  assert.equal(effortFor("what does this function do?"), "low")
  assert.equal(effortFor("explain the retry logic"), "low")
  assert.equal(effortFor("add a logout button to the header"), "medium")
  assert.equal(effortFor("fix the failing date test"), "medium")
  assert.equal(effortFor("design the architecture for multi-tenant billing"), "high")
  assert.equal(effortFor("find the race condition in the queue worker"), "high")
  assert.equal(effortFor("x ".repeat(800)), "high")
  assert.equal(effortFor(""), "medium")
})

test("EF-02: the person's latest words, not AGENTS.md or tool results", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "explain this" }] },
    { role: "user", source: { kind: "agent-instructions" }, content: [{ type: "text", text: "design architecture security" }] },
    { role: "tool", content: [{ type: "text", text: "output" }] },
  ]
  assert.equal(lastRequest(messages), "explain this")
  assert.equal(lastRequest([{ role: "user", content: "plain" }]), "plain")
  assert.equal(lastRequest(undefined), "")
})

const agentWith = (id, events = [], options = {}) => ({ id, options, session: { seq: events.length, eventAt: (i) => events[i] } })

test("EF-03: fills an effort only where the model offers them and the person chose none", async () => {
  _resetEffort()
  const env = { KRIYA_EFFORT_MODELS: "own-1,orchestra" }
  const hook = autoEffort(env)
  const agent = agentWith("s1")
  await noteRequest({ agent, step: 1, messages: [{ role: "user", content: "design the system architecture" }] }, async () => ({ kind: "enter" }))
  assert.deepEqual(await hook({ agent }, async () => ({ provider: "kriya", model: "own-1" })), { provider: "kriya", model: "own-1", reasoningEffort: "high" })
  // Later steps of the turn don't change it
  await noteRequest({ agent, step: 2, messages: [{ role: "user", content: "what?" }] }, async () => ({}))
  assert.equal((await hook({ agent }, async () => ({ provider: "kriya", model: "orchestra", reasoningEffort: "high" }))).reasoningEffort, "high")
  // A model without levels: untouched
  assert.deepEqual(await hook({ agent }, async () => ({ provider: "kriya", model: "local" })), { provider: "kriya", model: "local" })
  // The next turn is classified again
  await noteRequest({ agent, step: 1, messages: [{ role: "user", content: "what is this file?" }] }, async () => ({}))
  assert.equal((await hook({ agent }, async () => ({ provider: "kriya", model: "own-1", reasoningEffort: "high" }))).reasoningEffort, "low")
})

test("EF-04: the person's pick always wins: at launch and in the picker", async () => {
  _resetEffort()
  const hook = autoEffort({ KRIYA_EFFORT_MODELS: "own-1" })
  const said = (agent) => noteRequest({ agent, step: 1, messages: [{ role: "user", content: "what is this?" }] }, async () => ({}))
  const launched = agentWith("s2", [], { reasoningEffort: "xhigh" })
  await said(launched)
  assert.equal((await hook({ agent: launched }, async () => ({ model: "own-1", reasoningEffort: "xhigh" }))).reasoningEffort, "xhigh")
  const events = [{ type: "model/selection", data: { provider: "kriya", model: "own-1", reasoningEffort: "medium" } }]
  const picked = agentWith("s3", events)
  await said(picked)
  assert.equal((await hook({ agent: picked }, async () => ({ model: "own-1", reasoningEffort: "medium" }))).reasoningEffort, "medium")
  // A later pick that leaves effort open hands it back to Kriya
  events.push({ type: "request/header", data: {} }, { type: "model/selection", data: { provider: "kriya", model: "own-1" } })
  picked.session.seq = events.length
  assert.equal((await hook({ agent: picked }, async () => ({ model: "own-1" }))).reasoningEffort, "low")
})

test("EF-05: launchEnv lists OpenRouter models (and what they lead) only with switch effort", () => {
  const dir = mkdtempSync(join(tmpdir(), "kriya-effort-"))
  const file = join(dir, "own-models.json")
  saveKey("openrouter", KEY, undefined, file)
  saveKey("openai", KEY, undefined, file)
  addModel("openrouter", "deepseek/deepseek-chat", 65_536, file)
  addModel("openai", "gpt-4o-mini", 65_536, file)
  setOrchestra({ head: "own-1", worker: "budget" }, file)
  const own = launchOwn(file, { allowed: ["budget", "escalation"] })
  const device = { url: "http://127.0.0.1:9", token: "dev-token" }
  const on = launchEnv(device, { KRIYA_ORCHESTRA: "on", KRIYA_LOOP: "on", KRIYA_EFFORT: "on" }, undefined, "escalation", ["budget", "escalation"], {}, {}, [], own.orchestra, true, null, own)
  assert.equal(on.KRIYA_EFFORT_MODELS, "own-1,orchestra")
  const off = launchEnv(device, { KRIYA_ORCHESTRA: "on", KRIYA_LOOP: "on", KRIYA_EFFORT_MODELS: "budget" }, undefined, "escalation", ["budget", "escalation"], {}, {}, [], own.orchestra, true, null, own)
  assert.equal("KRIYA_EFFORT_MODELS" in off, false, "never from the shell")
})

test("EF-06: the picker declares the levels for those ids only; the expression still evaluates", () => {
  const yml = readFileSync(new URL("../bundle/cordis.patch.yml", import.meta.url), "utf8")
  const block = /^ {8}models: !!js >-\n((?: {10}.*\n)+)/m.exec(yml)[1]
  const expr = block.split("\n").map((l) => l.trim()).join(" ")
  const models = (env) => new Function("process", `return ${expr}`)({ env })
  const own = JSON.stringify([{ id: "own-1", name: "OpenRouter · a/b", contextWindow: 65536 }, { id: "own-2", name: "OpenAI · c", contextWindow: 65536 }])
  const list = models({ KRIYA_OWN_MODELS: own, KRIYA_ALLOWED_TIERS: "none", KRIYA_EFFORT_MODELS: "own-1" })
  assert.deepEqual(list.find((m) => m.id === "own-1").reasoningEfforts, { low: "low", medium: "medium", high: "high", xhigh: "xhigh" })
  assert.deepEqual(list.find((m) => m.id === "own-1").compat, { thinkingFormat: "openrouter" })
  assert.equal("reasoningEfforts" in list.find((m) => m.id === "own-2"), false)
  const before = models({ KRIYA_OWN_MODELS: own, KRIYA_ALLOWED_TIERS: "none" })
  assert.ok(before.every((m) => !("reasoningEfforts" in m) && !("compat" in m)), "off: as before")
})

test("EF-07: switch effort exists, defaults off, and is on in Standalone", () => {
  assert.deepEqual(
    SWITCHES.find(([flag]) => flag === "effort"),
    ["effort", "KRIYA_EFFORT", false],
  )
  assert.ok(STANDALONE_SWITCHES.includes("effort"))
})

test("EF-08: short picker names: no provider prefix, vendor path or tier suffix", async () => {
  const { shortName, cascadeName } = await import("../src/orchestra.js")
  assert.equal(shortName("OpenRouter · deepseek/deepseek-chat"), "deepseek-chat")
  assert.equal(shortName("Local · qwen2.5-coder:14b"), "qwen2.5-coder:14b")
  assert.equal(shortName("OpenRouter · meta-llama/llama-3.3-70b-instruct:free"), "llama-3.3-70b-instruct")
  assert.equal(shortName("Gemini neon · escalation"), "Gemini neon")
  assert.equal(shortName("Kriya budget"), "Kriya budget")
  const names = { "own-1": "OpenRouter · anthropic/claude-sonnet-4.5", "own-2": "OpenRouter · qwen/qwen3-coder", budget: "Kriya budget" }
  assert.equal(cascadeName({ head: "own-1", coder: "own-2", worker: "budget" }, names), "Cascade · claude-sonnet-4.5 + qwen3-coder")
})
