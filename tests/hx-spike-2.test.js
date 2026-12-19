import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { ROOT } from "./helpers.js"

// HXS-2 (Harness 3.0 HX0, AGENTS_AND_PARALLELISM §8): does DSH's composer already offer
// steering? Yes: the pinned conversation UI has a Busy-Enter setting, `queue` (default) or
// `steer`, read here from the installed package itself.

const pkg = (file) => readFileSync(join(ROOT, "node_modules", "@deepseek-ai", file), "utf8")

test("HXS-2: the pinned composer offers Queue and Steer, Queue by default", async () => {
  const conversation = await import("@deepseek-ai/dsh-client-ui-conversation")
  assert.deepEqual([...conversation.BUSY_ENTER_BEHAVIORS], ["queue", "steer"])
  assert.equal(conversation.DEFAULT_BUSY_ENTER_BEHAVIOR, "queue")
  assert.match(pkg("dsh-client-ui-conversation/lib/types/submission-settings.d.ts"), /BUSY_ENTER_FIELD = "busyEnter"/)
  // And the agent seam it rides on
  assert.match(pkg("dsh-agent/lib/types/runtime-types.d.ts"), /steer\(message: UserMessage\): void/)
})
