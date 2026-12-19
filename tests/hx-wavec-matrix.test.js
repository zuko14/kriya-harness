import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { switchedRun } from "./fixtures/hx/silent.js"

// Harness 3.0 Wave C end-of-session gate (TEST_STRATEGY switch matrix): each pair of
// interacting switches on together in one real scripted DSH session. The session must
// finish, its one write must land, and every switched-on engine must leave either an
// engine event or a named skip in the run record (never silence).

const writer = (body) => {
  if (!body.tools?.length) return { content: "t" }
  if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "write", args: { file_path: "out.txt", content: "ok\n" } } }
  return { content: "Done." }
}

const PAIRS = [
  ["side", { KRIYA_MISSION: "on", KRIYA_GOVERNOR: "on" }, ["side", "mission", "governor"]],
  ["agents", { KRIYA_BEST_OF_N: "on", KRIYA_LOOP: "on" }, ["agents"]],
  ["governor", { KRIYA_SWARM2: "on", KRIYA_WORK_MODES: "on" }, ["governor"]],
]

for (const [flag, env, engines] of PAIRS) {
  const label = [flag, ...Object.keys(env).map((k) => k.slice(6).toLowerCase())].join("+")
  test(`HXT-MATRIX (${label}): one session finishes, its write lands, no engine is silent`, { timeout: 300_000 }, async () => {
    const { run, events, dir } = await switchedRun(flag, { chat: writer, env })
    assert.equal(run.code, 0, run.stderr.slice(-800))
    assert.equal(readFileSync(join(dir, "out.txt"), "utf8"), "ok\n")
    for (const engine of engines) assert.ok(events.some((e) => (e.kind === "engine" || e.kind === "skip") && e.engine === engine), `${engine}: ${JSON.stringify(events)}`)
  })
}
