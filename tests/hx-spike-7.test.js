import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { ROOT } from "./helpers.js"
import { folder, spikeRun, toolNames } from "./fixtures/hx/spike.js"

// HXS-7 (Harness 3.0 HX0, LEARNING_AND_MEMORY §2, HXD-24): DSH's experimental
// session-search group, inserted as the pinned bundle ships it, in a Kriya profile,
// searching only the caller's workspace. Three headless runs in one Kriya home.

const BUNDLE = join(ROOT, "node_modules", "@deepseek-ai", "dsh-experimental-session-search", "cordis.patch.yml")

test("HXS-7: session search mounts in kriya-run and finds only this folder's earlier sessions", { timeout: 600_000 }, async () => {
  const patch = readFileSync(BUNDLE, "utf8")
  const [a, b] = [folder(), folder()]
  const say = (word) => (body) => (body.tools?.length ? { content: `The answer is ${word}.` } : { content: "Spike check" })
  const first = await spikeRun({ patch, dir: a, chat: say("ZEBRAALPHA"), job: "a question in A" })
  assert.equal(first.run.code, 0, first.run.stderr.slice(-800))
  const second = await spikeRun({ patch, dir: b, home: first.home, chat: say("ZEBRABETA"), job: "a question in B" })
  assert.equal(second.run.code, 0, second.run.stderr.slice(-800))
  let offered
  const results = []
  const third = await spikeRun({
    patch,
    dir: a,
    home: first.home,
    job: "search",
    chat: (body) => {
      if (!body.tools?.length) return { content: "Spike check" }
      offered ??= toolNames(body)
      const done = body.messages.filter((m) => m.role === "tool")
      if (done.length) results[done.length - 1] = JSON.stringify(done.at(-1).content)
      // Literal tokens: "ZEBRA" alone matches neither (no prefix search)
      const query = ["ZEBRAALPHA", "ZEBRABETA", "ZEBRA"][done.length]
      return query ? { toolCall: { name: "session_search", args: { query } } } : { content: "Done." }
    },
  })
  assert.equal(third.run.code, 0, third.run.stderr.slice(-800))
  for (const name of ["session_search", "session_event_search", "session_trace", "session_event_trace", "session_event_read"]) assert.ok(offered.includes(name), name)
  assert.match(results[0], /Session search results \(1\)/)
  assert.match(results[0], /ZEBRAALPHA/)
  // B's session is another workspace: not found from A
  assert.match(results[1], /No prior session matches found/)
  assert.match(results[2], /No prior session matches found/)
})
