import assert from "node:assert/strict"
import { test } from "node:test"

import { answer, handler, meterStream } from "../plugins/context/index.js"
import { _resetMeter, breakdown, composition, latestRequest, textSize, toolCategory } from "../src/context-meter.js"
import { _reset, noteCall, noteInlined } from "../src/usage.js"

// 2026-12-05 (owner, in chat: a context panel like Claude Code's): the Context tab's measurement (CX-*).

const tool = (name, description = "d".repeat(100), extra = {}) => ({ name, description, parameters: { type: "object" }, ...extra })
const REQUEST = {
  provider: "own",
  model: "m",
  sessionId: "s1",
  messages: [
    { role: "system", content: `DSH identity. ${"k".repeat(400)} more DSH. ${"r".repeat(200)}` },
    { role: "user", content: [{ type: "text", text: "A".repeat(300) }], source: { kind: "agent-instructions" } },
    { role: "user", content: [{ type: "text", text: "build it" }], source: { kind: "user" } },
    { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", arguments: '{"path":"a"}' }] },
    { role: "tool", toolCallId: "c1", content: [{ type: "text", text: "x".repeat(500) }] },
  ],
  tools: [tool("read"), tool("bash"), tool("kriya_plan"), tool("mcp__github__list_issues"), tool("mcp__github__get_issue"), tool("skill", "s".repeat(900)), tool("mcp__big__x", "z", { deferLoading: true })],
}
const SECTIONS = new Map([
  ["kriya:anchor", "k".repeat(400)],
  ["kriya:router", "r".repeat(200)],
  ["persona", "DSH identity."],
])

test("CX-01: a request is split by category from what was sent; sections are matched in the sent prompt", () => {
  const c = composition(REQUEST, SECTIONS)
  assert.equal(c.chars.kriya, 400)
  assert.equal(c.chars.skills, 200 + 900 + "skill".length + '{"type":"object"}'.length, "the router's skills and the skill catalogue tool")
  assert.equal(c.chars.memory, 300)
  assert.equal(c.chars.toolResults, 500)
  assert.equal(c.chars.messages, "build it".length + "read".length + '{"path":"a"}'.length)
  assert.equal(c.chars.system, REQUEST.messages[0].content.length - 600)
  assert.ok(c.chars.mcpTools > 0 && c.chars.systemTools > 0 && c.chars.kriyaTools > 0)
  assert.deepEqual([c.toolCount, c.deferredTools], [7, 1])
  assert.deepEqual(c.mcpServers, [{ name: "github", count: 2 }])
  // A section that wasn't sent (another agent's) counts nothing
  assert.equal(composition(REQUEST, new Map([["kriya:lean", "q".repeat(500)]])).chars.kriya, 0)
  assert.deepEqual([toolCategory("browser_click"), toolCategory("glob"), toolCategory("mcp__a__b")], ["kriyaTools", "systemTools", "mcpTools"])
  assert.equal(textSize({ id: "zzzz", text: "ab", source: { kind: "long-kind" } }), 2)
})

test("CX-02: estimates are 4 characters a token, scaled to the provider's reported prompt when known", () => {
  const c = composition(REQUEST, SECTIONS)
  const total = Object.values(c.chars).reduce((a, b) => a + b, 0)
  const est = breakdown(c, { window: 100_000 })
  assert.equal(est.used, Math.ceil(total / 4))
  assert.equal(est.reported, false)
  assert.equal(est.free, 100_000 - est.used)
  const rep = breakdown(c, { reportedPrompt: 5000, window: 100_000 })
  assert.equal(rep.reported, true)
  assert.equal(rep.used, 5000)
  assert.ok(Math.abs(rep.rows.reduce((a, r) => a + r.tokens, 0) - 5000) <= rep.rows.length, "rows sum to the reported prompt")
  assert.equal(rep.percent, 5)
  assert.equal(breakdown(c).window, undefined)
})

test("CX-03: the stream hook records each session's request and the provider's usage, and passes every chunk on", async () => {
  _resetMeter()
  const chunks = [{ type: "text-delta", index: 0, text: "hi" }, { type: "usage", usage: { inputTokens: 100, cacheReadTokens: 900, outputTokens: 7 } }, { type: "finish", reason: { kind: "stop" } }]
  const hook = meterStream(SECTIONS)
  const seen = []
  for await (const c of hook(REQUEST, async function* () { yield* chunks })) seen.push(c)
  assert.deepEqual(seen, chunks)
  assert.equal(latestRequest("s1").reportedPrompt, 1000, "uncached plus cached input")
  assert.equal(latestRequest("s1").output, 7)
  // Auxiliary calls aren't the session's context, and their stream is untouched
  const title = { ...REQUEST, sessionId: "s2", purpose: "session-title" }
  const raw = (async function* () {})()
  assert.equal(hook(title, () => raw), raw)
  assert.equal(latestRequest("s2"), undefined)
  // A malformed request is never stopped by the measurement
  const odd = { sessionId: "s3", messages: [null], tools: [null] }
  for await (const _ of hook(odd, async function* () {})) void _
})

test("CX-04: the route: context, skills installed with what was used, MCP servers, connectors", async () => {
  _resetMeter()
  _reset()
  for await (const _ of meterStream(SECTIONS)(REQUEST, async function* () {})) void _
  noteCall("s1", "skill", { name: "frontend" })
  noteCall("s1", "skill", { name: "frontend" })
  noteInlined("s1", "frontend")
  noteCall("s1", "mcp__github__list_issues", {})
  noteCall("s1", "web_search", {})
  const route = handler({
    live: (id) => (id === "s1" ? { header: { cwd: "/p" } } : undefined),
    window: () => 128_000,
    skills: async (cwd) => (assert.equal(cwd, "/p"), [{ name: "testing", description: "t" }, { name: "frontend", description: "f", source: { kind: "project" } }]),
    mcp: () => [{ id: "github", state: "connected", tools: 2, error: null }, { id: "notes", state: "failed", tools: 0, error: "spawn ENOENT" }],
  })
  const body = await route(new Request("http://x/api/kriya.context?session=s1"))
  assert.equal(body.live, true)
  assert.equal(body.context.window, 128_000)
  assert.equal(body.context.model, "m")
  assert.deepEqual(body.skills.map((s) => [s.name, s.loaded, s.inlined, s.source]), [["frontend", 2, 1, "project"], ["testing", 0, 0, ""]])
  assert.deepEqual(body.mcp.map((m) => [m.id, m.used]), [["github", 1], ["notes", 0]])
  assert.deepEqual(body.used.connectors, [{ name: "Web", count: 1 }])
  const unknown = await route(new Request("http://x/api/kriya.context?session=nope"))
  assert.deepEqual([unknown.live, unknown.context], [false, null])
  const bad = await answer(route, new Request("http://x/api/kriya.context"))
  assert.equal(bad.status, 400)
  _reset()
  _resetMeter()
})
