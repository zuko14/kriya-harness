import assert from "node:assert/strict"
import { test } from "node:test"

import { folder, spikeRun, toolNames } from "./fixtures/hx/spike.js"

// HXS-4 (Harness 3.0 HX0, MODES §5): DSH's PTC tool presentation through Kriya's
// llm-pi-ai route (the gateway via the local relay), on the pinned DSH with a scripted
// model. DSH's own switch (DSH_TOOLS_MODE on the `tools` row) selects it for the whole
// headless deployment; a preset selects it per agent with dsh-agent-tool-presentation.

const PROGRAM = 'const r = await tools.read({ file_path: "notes.txt" }); console.log(r.lines[0].text); const v = await tools.kriya_verify({ step: "x" }); console.log("verify:" + v.status)'

test("HXS-4: in PTC mode the model sees only run_code; a program reads a file and calls a Kriya tool", { timeout: 300_000 }, async () => {
  const dir = folder({ "notes.txt": "PTC-MARKER-42\n" })
  let first
  let result
  const { run } = await spikeRun({
    dir,
    env: { DSH_TOOLS_MODE: "ptc" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "Spike check" }
      first ??= body
      const results = body.messages.filter((m) => m.role === "tool")
      if (!results.length) return { toolCall: { name: "run_code", args: { code: PROGRAM, description: "read the notes and verify" } } }
      result = JSON.stringify(results.at(-1).content)
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.deepEqual(toolNames(first), ["run_code"])
  // The SDK lists Kriya's tools next to DSH's
  assert.match(JSON.stringify(first.messages), /kriya_verify/)
  assert.match(result, /PTC-MARKER-42/)
  assert.match(result, /verify:not configured/)
})
