import assert from "node:assert/strict"
import { test } from "node:test"

import { spikeRun, toolNames } from "./fixtures/hx/spike.js"

// HXS-6 (Harness 3.0 HX0, PERFORMANCE_ENGINE §3.2): a tool registered in the middle
// of a session is offered from the next request on; where it lands in the tool list
// decides what it does to a cached prefix. Pinned DSH, scripted model.

test("HXS-6: a tool made callable mid-session is offered next request, inserted in name order", { timeout: 300_000 }, async () => {
  const { run, chats, notes } = await spikeRun({
    spike: "late",
    chat: (body) => {
      if (!body.tools?.length) return { content: "Spike check" }
      const results = body.messages.filter((m) => m.role === "tool").length
      if (results === 0) return { toolCall: { name: "hx_enable", args: {} } }
      if (results === 1 && toolNames(body).includes("hx_late")) return { toolCall: { name: "hx_late", args: {} } }
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.deepEqual(notes, [{ event: "registered" }])
  const [before, after, last] = chats.filter((c) => c.body.tools?.length)
  assert.ok(!toolNames(before.body).includes("hx_late"))
  assert.ok(toolNames(after.body).includes("hx_late"))
  assert.match(JSON.stringify(last.body.messages.at(-1)), /late tool ran/)
  // The system prompt is unchanged; the tool list is the old one plus the new tool, sorted by name,
  // so it lands inside the list (not at its end): the tools part of a cached prefix breaks once
  assert.equal(JSON.stringify(before.body.messages.filter((m) => m.role === "system")), JSON.stringify(after.body.messages.filter((m) => m.role === "system")))
  assert.equal(JSON.stringify(after.body.tools.filter((t) => (t.function?.name ?? t.name) !== "hx_late")), JSON.stringify(before.body.tools))
  const names = toolNames(after.body)
  assert.deepEqual(names, [...names].sort())
  assert.ok(names.indexOf("hx_late") < names.length - 1)
})
