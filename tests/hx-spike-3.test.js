import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { ROOT } from "./helpers.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"

// HXS-3 (Harness 3.0 HX0, MODES §5, HXD-03): can DSH's presets be hidden without
// breaking a stored session that names one? The pinned contract says no: a session
// keeps its preset id and recovery rejects a missing definition, so DSH's preset rows
// must stay defined (HXD-03's fallback: listed after Kriya's). Kriya presets only
// matter in the web profile: headless runs don't join agents to presets (shown below).
// The web resume itself is exercised in HX4 (HXT-PRE), where the presets are built.

const pkg = (file) => readFileSync(join(ROOT, "node_modules", "@deepseek-ai", file), "utf8")

test("HXS-3: the pinned contract: a stored preset id must keep its definition", () => {
  assert.match(pkg("dsh-agent-preset-registry/README.md"), /recovery after restart uses the current definition of that ID and rejects a missing definition/)
  assert.match(pkg("dsh-headless/README.md"), /runs under an agent preset this profile does not compose/)
  // No field hides a preset from the picker; only order, name and description
  const fields = pkg("dsh-agent-preset/README.md").match(/^\| `(\w+)` \|/gm).map((f) => f.slice(3, -3))
  assert.deepEqual(fields, ["id", "plugins", "name", "description", "order"])
})

test("HXS-3: in a headless Kriya profile a registered default preset isn't joined (Kriya's rows decide)", { timeout: 300_000 }, async () => {
  const patch = `- insert:\n    - id: agent-preset-registry\n      name: '@deepseek-ai/dsh-agent-preset-registry'\n      config:\n        default: hxspike\n    - id: preset-hxspike\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: hxspike\n        order: 1\n        plugins:\n          - id: persona\n            name: '@deepseek-ai/dsh-persona'\n            config:\n              prefix: HXPRESET persona.\n`
  let system = ""
  const { run } = await spikeRun({
    patch,
    dir: folder(),
    chat: (body) => {
      system ||= JSON.stringify(body.messages.find((m) => m.role === "system")?.content ?? "")
      return { content: body.tools?.length ? "Done." : "Spike check" }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.match(system, /You are Kriya, a coding agent in Kriya Harness/)
  assert.doesNotMatch(system, /HXPRESET/)
})
