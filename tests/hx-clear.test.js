import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage } from "@deepseek-ai/dsh-llm"
import { deriveEventMessage, Session, SessionId } from "@deepseek-ai/dsh-session"

import { apply, clearContext, clearSurface, COMMAND, NOTE, said } from "../plugins/clear/index.js"
import { RESERVED_COMMANDS } from "../src/commands.js"
import { HARNESS3_SWITCHES, HARNESS31_SWITCHES, SAVED_SWITCHES, STANDALONE_SWITCHES, SWITCHES, WORKFORCE_SWITCHES } from "../src/modes.js"

// Harness 3.1 /clear (switch clear-command; Kriya-Tavi REAUDIT HXR-80), on the real, pinned DSH Session:
// its own surface validator accepts the replacement, the model sees only the system prompt and the note,
// the raw log keeps everything, and an open turn, compaction or tool call is refused before anything changes.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const text = (t) => [{ type: "text", text: t }]

/** A real session: system prompt, then one finished turn with a tool call and its result */
function session({ closeTurn = true, answerTool = true } = {}) {
  const s = Session.create(SessionId(`session-${Math.random().toString(36).slice(2)}`))
  s.append("system/message", { turn: 0, step: 0, message: createSystemMessage({ content: text("You are Kriya.") }) }, { surfaceOp: "append" })
  s.append("turn/start", { turn: 1 })
  s.append("user/message", createUserMessage({ content: text("read package.json"), source: { kind: "user" } }), { surfaceOp: "append" })
  s.append("assistant/message", { turn: 1, step: 1, message: createAssistantMessage({ content: [{ type: "tool-call", id: "c1", name: "read", args: {} }], provider: "p", model: "m" }), stream: [] }, { surfaceOp: "append" })
  if (answerTool) {
    s.append("tool/result", { turn: 1, step: 1, message: createToolResultMessage({ callId: "c1", content: text("{}"), isError: false }) }, { surfaceOp: "append" })
    s.append("assistant/message", { turn: 1, step: 2, message: createAssistantMessage({ content: text("Done."), provider: "p", model: "m" }), stream: [] }, { surfaceOp: "append" })
  }
  if (closeTurn) s.append("turn/end", { turn: 1, reason: "completed" })
  return s
}
const agentOf = (s, { busy = false } = {}) => ({
  session: s,
  runMaintenance: (task) => {
    if (busy) throw new Error("turn-driving owns the agent")
    return task(new AbortController().signal)
  },
})
const modelSees = (s) => s.surface.nodes.map((seq) => deriveEventMessage(s.eventAt(seq))).filter(Boolean)

test("/clear: the model sees only the system prompt and the note; the log keeps every event; flushed once", async () => {
  const s = session()
  const before = s.seq
  const flushed = []
  const done = await clearContext(agentOf(s), { flush: (x) => flushed.push(x) })
  assert.equal(done.cleared, 4)
  const seen = modelSees(s)
  assert.deepEqual(seen.map((m) => m.role), ["system", "user"])
  assert.equal(seen[1].content[0].text, NOTE)
  assert.equal(seen[1].source.kind, "kriya-clear")
  assert.equal(s.seq, before + 1, "one event appended, nothing removed")
  assert.equal(s.eventAt(2).data.content[0].text, "read package.json", "earlier events stay in the log (the chat still shows them)")
  assert.deepEqual(flushed, [s])
  assert.match(said(done), /^Context cleared: 4 earlier history items no longer reach the model\. Same session/)
  // A second /clear replaces the note itself, and the session goes on normally
  assert.equal((await clearContext(agentOf(s))).cleared, 1)
  s.append("user/message", createUserMessage({ content: text("next"), source: { kind: "user" } }), { surfaceOp: "append" })
  assert.deepEqual(modelSees(s).map((m) => m.role), ["system", "user", "user"])
})

test("/clear: nothing after the system prompt is nothing to clear, and nothing is written", async () => {
  const s = Session.create(SessionId("session-empty"))
  s.append("system/message", { turn: 0, step: 0, message: createSystemMessage({ content: text("sys") }) }, { surfaceOp: "append" })
  let flushed = 0
  assert.deepEqual(await clearContext(agentOf(s), { flush: () => flushed++ }), { cleared: 0 })
  assert.equal(s.seq, 1)
  assert.equal(flushed, 0)
  assert.equal(said({ cleared: 0 }), "Nothing to clear yet.")
})

test("/clear refuses, unchanged: an open turn, an open compaction, an unanswered tool call, a busy agent, no session", async () => {
  const unchanged = async (s, pattern, agent = agentOf(s)) => {
    const seq = s.seq
    const nodes = [...s.surface.nodes]
    await assert.rejects(clearContext(agent), pattern)
    assert.equal(s.seq, seq)
    assert.deepEqual([...s.surface.nodes], nodes)
  }
  await unchanged(session({ closeTurn: false }), /still working/)
  const compacting = session()
  compacting.append("compaction/start", { compactionId: "k1", turn: null })
  await unchanged(compacting, /compaction is running/)
  // A finished compaction doesn't block
  const compacted = session()
  compacted.append("compaction/start", { compactionId: "k0", turn: null })
  compacted.append("compaction/end", { compactionId: "k0", turn: null })
  assert.equal(clearSurface(compacted).cleared, 4)
  await unchanged(session({ answerTool: false }), /tool call is still open/)
  await unchanged(session(), /busy/, agentOf(session(), { busy: true }))
  await assert.rejects(clearContext(undefined), /isn't open/)
})

test("/clear registers as `clear`, reserved from custom commands; its handler answers in DSH's command shape", async () => {
  assert.equal(COMMAND, "clear")
  assert.ok(RESERVED_COMMANDS.includes("clear"))
  const commands = []
  const flushed = []
  apply({ commands: { register: (c) => commands.push(c) }, get: (name) => (name === "sessions" ? { flush: (s) => flushed.push(s) } : undefined) }, {})
  assert.deepEqual(commands.map((c) => c.name), ["clear"])
  const s = session()
  const ok = await commands[0].handler({ agent: agentOf(s) })
  assert.equal(ok.kind, "success")
  assert.match(ok.text, /Context cleared/)
  assert.equal(flushed.length, 1)
  const busy = await commands[0].handler({ agent: agentOf(session(), { busy: true }) })
  assert.deepEqual(busy, { kind: "error", text: "The agent is busy: wait for it to finish, then /clear." })
  assert.throws(() => apply({}), /ctx\.commands is missing/)
})

test("switches: sidebar-more and clear-command are off everywhere but Standalone, never saved, and their rows load only when on", () => {
  for (const [flag, variable] of [["sidebar-more", "KRIYA_SIDEBAR_MORE"], ["clear-command", "KRIYA_CLEAR_COMMAND"]]) {
    assert.deepEqual(SWITCHES.find(([f]) => f === flag), [flag, variable, false])
    assert.ok(HARNESS31_SWITCHES.includes(flag) && STANDALONE_SWITCHES.includes(flag), flag)
    assert.ok(!HARNESS3_SWITCHES.includes(flag) && !WORKFORCE_SWITCHES.includes(flag) && !SAVED_SWITCHES.includes(flag), flag)
  }
  for (const file of ["kriya.dump.yml", "kriya-run.dump.yml", "kriya-acp.dump.yml"]) {
    const dump = readFileSync(join(ROOT, "expected", file), "utf8")
    assert.match(dump, /- id: kriya-sidebar-more\n {2}name: '@kriya-ai\/harness-sidebar-more'\n {2}disabled: !!js process\.env\.KRIYA_SIDEBAR_MORE !== 'on'/)
    assert.match(dump, /- id: kriya-clear\n {2}name: '@kriya-ai\/harness-clear'\n {2}disabled: !!js process\.env\.KRIYA_CLEAR_COMMAND !== 'on'/)
  }
})
