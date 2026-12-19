import assert from "node:assert/strict"
import { test } from "node:test"

import { filesContaining, normalized, spikeRun } from "./fixtures/hx/spike.js"

// HXS-1 (Harness 3.0 HX0, AGENTS_AND_PARALLELISM §1): on the pinned DSH, a fork child
// started while the parent's turn is in flight (a) runs, (b) isn't written into the
// parent's history, (c) is known to the parent session only as a child id, and (d)
// leaves the parent's next request unchanged. Scripted model, nothing leaves this machine.

const script = (body) => {
  if (JSON.stringify(body.messages).includes("HXSIDE")) return { content: "side says 4" }
  if (!body.tools?.length) return { content: "Spike check" }
  if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "hx_side", args: {} } }
  return { content: "Done." }
}

test("HXS-1: a zero-tool fork child mid-turn answers and leaves the main line unchanged", { timeout: 600_000 }, async () => {
  const side = await spikeRun({ spike: "fork", chat: script })
  const plain = await spikeRun({ spike: "fork", chat: script, env: { HX_SPIKE_NOFORK: "1" } })
  assert.equal(side.run.code, 0, side.run.stderr.slice(-800))
  assert.equal(plain.run.code, 0, plain.run.stderr.slice(-800))
  // (a) it runs, with every tool masked before its first request
  const fork = side.notes.find((n) => n.event === "fork")
  assert.ok(fork, JSON.stringify(side.notes))
  assert.equal(fork.output, "side says 4")
  assert.ok(side.notes.some((n) => n.event === "masked-child" && n.child === fork.childId))
  const child = side.chats.find((c) => JSON.stringify(c.body.messages).includes("HXSIDE"))
  assert.deepEqual(child.body.tools ?? [], [])
  // The seed: first turn, so nothing of the parent's in-flight turn (dsh-subagent-fork-in-process "Seed boundary")
  assert.deepEqual(child.body.messages.map((m) => m.role), ["system", "user", "user"])
  // (b) the answer is in no file of the Kriya home (DSH's sessions included), only in the spike's own notes
  assert.deepEqual(filesContaining(side.home, "side says 4"), ["spike.jsonl"])
  // (c) the parent session's projection cache names the child id (so DSH can list it)
  assert.ok(filesContaining(side.home, fork.childId).some((f) => f.startsWith("storages/session_projcache/sessions/")))
  // (d) both of the parent's requests are byte-identical with and without the side question
  const parents = (r) => r.chats.filter((c) => c.body.tools?.length)
  assert.equal(parents(side).length, 2)
  for (const i of [0, 1]) assert.equal(normalized(side, parents(side)[i].body), normalized(plain, parents(plain)[i].body), `parent request ${i}`)
})
