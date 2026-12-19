import assert from "node:assert/strict"
import { test } from "node:test"

import { normalized, spikeRun, toolNames } from "./fixtures/hx/spike.js"

// HXS-5 (Harness 3.0 HX0, AGENTS_AND_PARALLELISM §6.1): how a request from an
// in-process child can be told apart at the relay, and whether the local relay
// forwards a signed-in request unchanged. Pinned DSH, scripted model.

const script = (body) => {
  if (JSON.stringify(body.messages).includes("HXCHILD")) return { content: "hi from child" }
  if (!body.tools?.length) return { content: "Spike check" }
  if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "hx_spawn", args: {} } }
  return { content: "Done." }
}

test("HXS-5a: agent/request can't add a header; a child's agentOptions.model reaches the wire", { timeout: 300_000 }, async () => {
  const { run, chats, notes } = await spikeRun({ spike: "tag", chat: script, env: { HX_CHILD_MODEL: "budget" } })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.ok(notes.some((n) => n.event === "spawn" && n.output === "hi from child"), JSON.stringify(notes))
  // The listener returned { headers, kriyaRole } with the config: neither reaches the request
  for (const c of chats) {
    assert.equal(c.headers["x-kriya-role"], undefined)
    assert.ok(!("headers" in c.body) && !("kriyaRole" in c.body), Object.keys(c.body).join(","))
  }
  // A per-role model entry works: the child asked for `budget` and its requests say so; the parent stays on its own
  const child = chats.filter((c) => JSON.stringify(c.body.messages).includes("HXCHILD"))
  assert.ok(child.length >= 1)
  for (const c of child) assert.equal(c.body.model, "budget")
  for (const c of chats.filter((c) => c.body.tools?.length)) assert.equal(c.body.model, "balanced")
})

test("HXS-5b: the relay forwards the same body and Kriya headers as a direct request (plain bodies)", { timeout: 300_000 }, async () => {
  const chat = (body) => (body.tools?.length ? { content: "Done." } : { content: "Spike check" })
  const relayed = await spikeRun({ chat })
  const direct = await spikeRun({ chat, env: { KRIYA_RELAY: "off" } })
  assert.equal(relayed.run.code, 0, relayed.run.stderr.slice(-800))
  assert.equal(direct.run.code, 0, direct.run.stderr.slice(-800))
  const agent = (r) => r.chats.find((c) => toolNames(c.body).length)
  assert.equal(normalized(relayed, agent(relayed).body), normalized(direct, agent(direct).body))
  for (const name of ["x-kriya-harness", "content-type"]) assert.equal(agent(relayed).headers[name], agent(direct).headers[name], name)
  assert.match(agent(relayed).headers.authorization, /^Bearer .+/)
})
