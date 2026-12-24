import assert from "node:assert/strict"
import { test } from "node:test"

import { analyse, checkPhases, parsePlan, PlanError } from "../src/campaign-plan.js"
import { readPlan } from "../src/campaigns.js"
import { put, repo } from "./fixtures/hx/campaign.js"
import { freshHome } from "./helpers.js"

// H4-41a, H4-41b: a plan's text becomes phases, and code decides what waits for what, each time with its reason.

const DOC = `# Accounts
One place for who may do what.

## Phase 1: Store the users
Files: src/users.js, migrations
Make the table.

\`\`\`md
## Phase 9: not a phase, an example
\`\`\`

## Phase 2: Sign in
After: 1
Files: src/sign-in.js
Check: node --test
Time: 30 minutes
Build it.

## Phase 3: Look for gaps
Mode: read
Files: src
Report what is missing.
`
const plan = (list, files = {}, own) => {
  const root = repo(files)
  const phases = checkPhases(list.map((p, i) => ({ label: String(i + 1), title: `T${i + 1}`, prompt: `Do it.`, ...p })), root)
  return analyse(phases, { root, own })
}
const rule = (p, from = "p1", to = "p2") => p.waits.find((w) => w.from === from && w.to === to)

test("H4-41a: a document's phases, what they may touch, wait for and are checked with; an example in a code block isn't one", () => {
  const root = repo()
  const { title, phases, how } = parsePlan(DOC, root)
  assert.equal(title, "Accounts")
  assert.equal(how, "named")
  const list = checkPhases(phases, root)
  assert.deepEqual(list.map((p) => [p.id, p.title, p.mode, p.files, p.after]), [["p1", "Store the users", "auto", ["migrations", "src/users.js"], []], ["p2", "Sign in", "auto", ["src/sign-in.js"], ["p1"]], ["p3", "Look for gaps", "read", ["src"], []]])
  assert.equal(list[1].check, "node --test")
  assert.equal(list[1].minutes, 30)
  assert.match(list[0].prompt, /Phase 9: not a phase/)
  // The lines that were understood are settings now, not words: the person may change them
  assert.equal(list[1].prompt, "Build it.")
  // A Windows document is the same plan
  assert.deepEqual(checkPhases(parsePlan(DOC.replaceAll("\n", "\r\n"), root).phases, root).map((p) => [p.title, p.files, p.after]), list.map((p) => [p.title, p.files, p.after]))
})

test("H4-41a: a circle, an unknown phase, a path outside the project and nothing at all are refused by name", () => {
  const root = repo()
  const two = (a, b) => checkPhases([{ label: "1", prompt: "a", ...a }, { label: "2", prompt: "b", ...b }], root)
  assert.throws(() => analyse(two({ after: ["2"] }, { after: ["1"] }), { root }), (e) => e instanceof PlanError && /1 → 2 → 1|2 → 1 → 2/.test(e.message))
  assert.throws(() => two({}, { after: ["7"] }), /waits for phase 7, which isn't in the plan/)
  for (const f of ["../elsewhere", "/etc/passwd", ".git/hooks"]) assert.throws(() => two({ files: [f] }, {}), PlanError, f)
  assert.throws(() => checkPhases([], root), PlanError)
  assert.throws(() => readPlan({ project: root, text: "" }, freshHome()), PlanError)
})

test("H4-41b: phases that share nothing run together; each reason to wait is found and said", () => {
  const apart = plan([{ files: ["a.js"] }, { files: ["b.js"] }], { "a.js": "", "b.js": "" })
  assert.deepEqual([apart.waits, apart.widest], [[], 2])
  const cases = [
    ["said", [{ files: ["a.js"] }, { files: ["b.js"], after: ["1"] }]],
    ["named", [{ files: ["a.js"] }, { files: ["b.js"], prompt: "Use what phase 1 made." }]],
    ["files", [{ files: ["src"] }, { files: ["src/b.js"] }]],
    ["blind", [{ files: ["a/one.cs"] }, { files: ["b/two.cs"] }], { "a/one.cs": "class One {}\n", "b/two.cs": "class Two {}\n" }],
    ["imports", [{ files: ["a.js"] }, { files: ["b.js"] }], { "a.js": "export const a = 1\n", "b.js": `import { a } from "./a.js"\n` }],
    ["unknown", [{ files: ["a.js"] }, { files: [] }]],
    ["wide", [{ files: ["a.js"] }, { files: ["."] }]],
    ["alone", [{ files: ["a.js"], alone: true }, { files: ["b.js"] }]],
    ["mine", [{ files: ["a.js"], mine: true }, { files: ["b.js"] }]],
    ["shared", [{ files: ["db/migrations"] }, { files: ["b.js"], prompt: "Add a migration for it." }]],
    ["shared", [{ files: ["a.js"], prompt: "Try it on localhost." }, { files: ["b.js"], check: "npx playwright test" }]],
  ]
  for (const [is, list, files] of cases) {
    const w = rule(plan(list, files))
    assert.equal(w?.rule, is, is)
    assert.ok(w.why.length > 10 && w.why.endsWith("."), w.why)
  }
  // Said to come after another, a phase doesn't wait for the person's step as well
  const past = plan([{ files: ["a.js"] }, { files: [], mine: true, after: ["1"] }, { files: ["b.js"], after: ["1"] }])
  assert.deepEqual([past.needs.p3, past.together], [["p1"], [["p2", "p3"]]])
  // One after the other by way of a third isn't "at the same time"
  assert.deepEqual(plan([{ files: ["a.js"] }, { files: ["b.js"], after: ["1"] }, { files: ["c.js"], after: ["2"] }]).together, [])
  // Two that only read don't disturb each other, whatever they read
  assert.equal(plan([{ files: [], mode: "read" }, { files: ["."], mode: "read" }]).widest, 2)
  // A copy that has its own port by the confirmed recipe doesn't share it
  assert.equal(plan([{ files: ["a.js"], prompt: "Try it on localhost." }, { files: ["b.js"], prompt: "Try it on localhost." }], {}, { ports: true }).widest, 2)
})

test("H4-41b: the drawing leaves out what follows from the rest, and what a phase needs holds all of it", () => {
  const p = plan([{ files: ["a"] }, { files: ["b"], after: ["1"] }, { files: ["c"], after: ["1", "2"] }, { files: ["d"], after: ["1"] }])
  assert.deepEqual(p.stages, [["p1"], ["p2", "p4"], ["p3"]])
  assert.deepEqual(p.needs.p3, ["p1", "p2"])
  assert.deepEqual(p.edges.map((e) => `${e.from}${e.to}`).sort(), ["p1p2", "p1p4", "p2p3"])
  // Twice the same plan is twice the same answer
  assert.deepEqual(plan([{ files: ["a"] }, { files: ["b"] }]).stages, plan([{ files: ["a"] }, { files: ["b"] }]).stages)
})

test("H4-41a: a document is read only inside the project", () => {
  const root = repo({ "docs/plan.md": DOC })
  assert.equal(readPlan({ project: root, file: "docs/plan.md" }, freshHome()).phases.length, 3)
  const other = repo({ "plan.md": DOC })
  for (const file of [`${other}/plan.md`, "../plan.md", "docs/none.md", "docs"]) assert.throws(() => readPlan({ project: root, file }, freshHome()), /document/)
  put(root, { "bin.md": "a\0b" })
  assert.throws(() => readPlan({ project: root, file: "bin.md" }, freshHome()), /text document/)
})
