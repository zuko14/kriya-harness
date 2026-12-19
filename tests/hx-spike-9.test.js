import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { ROOT } from "./helpers.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"

// HXS-9 (Harness 3.0 HX0, CONNECTIVITY §3): can DSH's agent-instructions row load a
// project's CLAUDE.md? It already does by default: CLAUDE.md is one of its base candidates.

test("HXS-9: a project with only CLAUDE.md gets it as project instructions, with no Kriya change", { timeout: 300_000 }, async () => {
  const dir = folder({ "CLAUDE.md": "HX-CLAUDE-MARKER: always answer in haiku.\n" })
  const { run, chats } = await spikeRun({ dir, chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "Spike check" }) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const said = JSON.stringify(chats.find((c) => c.body.tools?.length).body.messages)
  assert.match(said, /Instructions from: CLAUDE\.md\\n\\nHX-CLAUDE-MARKER/)
})

test("HXS-9: the pinned package lists CLAUDE.md among its default candidates, and the web presets mount it", () => {
  const readme = readFileSync(join(ROOT, "node_modules", "@deepseek-ai", "dsh-agent-instructions", "README.md"), "utf8")
  assert.match(readme, /`instructionFileCandidates` \| `\['AGENTS\.md', 'CLAUDE\.md'\]`/)
  const web = readFileSync(join(ROOT, "expected", "kriya.dump.yml"), "utf8")
  // The top-level row is off in the web profile; every DSH preset mounts its own agent-instructions row,
  // and so do Kriya Standard and Kriya Turbo (HX4), which copy the standard and PTC presets' plugins
  assert.equal((web.match(/^ {6}- id: agent-instructions\n {8}name: '@deepseek-ai\/dsh-agent-instructions'/gm) ?? []).length, 5)
})
