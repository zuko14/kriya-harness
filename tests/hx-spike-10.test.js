import assert from "node:assert/strict"
import { test } from "node:test"

import { spikeRun } from "./fixtures/hx/spike.js"

// HXS-10 (Harness 3.0 HX0, MODES §8): DSH's command registry on the pinned DSH.
// Registered from a plugin's apply in the kriya-run profile; listed from a tool call.

test("HXS-10: name pattern, duplicate throw, list(agent), and per-agent commands need an agent-mounted plugin", { timeout: 300_000 }, async () => {
  const { run, notes } = await spikeRun({
    spike: "commands",
    chat: (body) => {
      if (!body.tools?.length) return { content: "Spike check" }
      if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "hx_commands", args: {} } }
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const seen = notes.find((n) => n.event === "commands")
  assert.ok(seen, JSON.stringify(notes))
  const tried = Object.fromEntries(seen.tries.map((t) => [t.label, t]))
  assert.equal(tried["global hxdup"].ok, true)
  // A second registration of a name in the same layer throws (one bad file must not stop the rest: per-file try)
  assert.match(tried["global hxdup again"].error, /command "hxdup" is already registered/)
  // Names outside ^[a-z][a-z0-9_-]*$ throw: /btw+ and /mcp:… can't exist (HXR-07); /btw-read can
  assert.match(tried["global btw+"].error, /must match \/\^\[a-z\]\[a-z0-9_-\]\*\$\/u/)
  assert.match(tried["global mcp:x:y"].error, /must match/)
  assert.equal(tried["global btw-read"].ok, true)
  // In kriya-run, dsh-plan-mode and dsh-command-compact register via ctx.inject asynchronously, so
  // depending on load order they either haven't registered yet (ok: true — proving the reserved list
  // in MODES §8 rule 2 is required) or already registered (ok: false, "already registered").
  for (const name of ["plan", "compact"]) {
    const t = tried[`global ${name}`]
    if (!t.ok) assert.match(t.error, new RegExp(`command "${name}" is already registered`))
  }
  // list(agent) answers before registering: effective names, sorted, one per name
  assert.deepEqual(seen.names, [...seen.names].sort())
  for (const name of ["btw-read", "compact", "feedback", "goal", "hxdup", "permission", "plan"]) assert.ok(seen.names.includes(name), name)
  assert.equal(seen.resolved, "spike hxdup")
  // Per-agent shadowing isn't reached through agent.ctx.commands from a global plugin
  for (const s of seen.scoped) assert.match(s.error, /without inject/)
})
