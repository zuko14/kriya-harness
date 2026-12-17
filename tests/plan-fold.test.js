import assert from "node:assert/strict"
import { test } from "node:test"

import { foldBlueprints, planTool } from "../plugins/loop/index.js"

// PF-*: a 9B model put symbols and verify on the step instead of in its blueprint (2026-12-16); the plan
// was refused and a model call wasted. They're folded in; anything else unknown is still refused
test("PF-01: blueprint fields on a step fold into its blueprint; the blueprint's own value wins", () => {
  const args = { goal: "g", steps: [{ title: "a", done_when: "b", symbols: ["x"], verify: "npm test", blueprint: { verify: "node --test" } }, { title: "c", done_when: "d" }] }
  assert.deepEqual(foldBlueprints(args).steps, [{ title: "a", done_when: "b", blueprint: { symbols: ["x"], verify: "node --test" } }, { title: "c", done_when: "d" }])
  assert.equal(foldBlueprints({ goal: "g" }).goal, "g")
})

test("PF-02: with blueprints on, kriya_plan validates after folding; an unknown field is still refused", async () => {
  const tool = planTool({ blueprint: true, isBuilder: () => false, cwd: async () => "/x" })
  const call = (step) => tool.execute({ goal: "g", steps: [{ title: "a", done_when: "b", ...step }] }, {})
  // Past validation: refused only for having no session
  await assert.rejects(call({ symbols: ["x"], verify: "npm test" }), /needs a session/)
  await assert.rejects(call({ colour: "red" }), /invalid arguments/)
})
