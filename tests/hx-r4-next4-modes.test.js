import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { modeEndHook } from "../plugins/loop/index.js"
import { RESERVED_COMMANDS } from "../src/commands.js"
import { loadCustomModes, MAX_BODY, parseModeFile } from "../src/custom-modes.js"
import { chooseWork, launchModes, NEW_MODES, WORK_MODES, workDeny, workForMessage, workGuidance, workNames, workPolicy } from "../src/work.js"
import { put, repo } from "./fixtures/hx/exits.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Wave N4, M4-01, M4-02 and M4-06: what the mode files say, and that nobody pays for one they didn't add.
// What each check does is in hx-r4-next4-{exits,resolve}; the runs on the real DSH are in hx-r4-next4-run.

const ON = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }
const NAMES = ["read", "write", "edit", "bash", "kriya_plan", "kriya_verify", "kriya_swarm", "kriya_milestones", "pr_create", "deploy_preview", "deploy_production", "api_changes"]
const file = (id) => readFileSync(join(ROOT, "kriya-modes", `${id}.md`), "utf8")
const builtIn = (name) => WORK_MODES[name] ?? NEW_MODES[name]
const cli = (cwd, ...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "modes", ...args], { cwd, encoding: "utf8", env: { ...process.env, KRIYA_HOME: freshHome() } })
function inMode(id) {
  const dir = repo({ [`.kriya/modes/${id}.md`]: file(id) })
  const a = { id, session: { id, header: { cwd: dir } } }
  chooseWork(a, id, ON)
  workForMessage(a, "go", ON)
  return { dir, policy: workPolicy(a, ON), hidden: workDeny(a, NAMES, ON), guidance: workGuidance(a, ON) }
}

test("M4-01a: Debug's contract is the one approved, and its guidance is short", () => {
  const { policy, hidden, guidance } = inMode("debug")
  assert.deepEqual(policy, { mode: "debug", verify: "required", contract: "none", paths: [], exit: ["repro"] })
  assert.deepEqual(hidden.toSorted(), ["deploy_preview", "deploy_production", "kriya_milestones", "kriya_swarm"])
  assert.match(guidance, /no reproduction/)
  const { front, body } = parseModeFile(file("debug"))
  assert.deepEqual([front.base, front.effort], ["boost", "high"])
  assert.ok(body.length < MAX_BODY, String(body.length))
})

test("M4-02a: Resolve's contract is the one approved; the person starts and ends the merge", () => {
  const { policy, hidden, guidance } = inMode("resolve")
  assert.deepEqual(policy, { mode: "resolve", verify: "required", contract: "none", paths: [], exit: ["resolved"] })
  assert.deepEqual(hidden.toSorted(), ["deploy_preview", "deploy_production", "kriya_milestones", "kriya_swarm", "pr_create"])
  assert.match(guidance, /never commit, continue,\nskip or abort/)
  const { front, body } = parseModeFile(file("resolve"))
  assert.deepEqual([front.base, front.effort], ["boost", "high"])
  assert.ok(body.length < MAX_BODY, String(body.length))
})

test("M4-06a: Data stands on Boost and keeps its paths, effort, check and words; Performance only gains `measured`", () => {
  const data = parseModeFile(file("data")).front
  assert.deepEqual(data, { id: "data", label: "Data", description: "Change queries, migrations and data scripts with a rollback", base: "boost", effort: "high", verify: "required", paths: ["**/migrations/**", "**/*.sql", "scripts/**", "db/**"] })
  assert.deepEqual(inMode("data").policy, { mode: "data", verify: "required", contract: "none", paths: data.paths })
  assert.match(file("data"), /write the reverse step/)
  assert.deepEqual(inMode("performance").policy, { mode: "performance", verify: "required", contract: "baseline", paths: [], exit: ["measured"] })
  assert.match(inMode("performance").guidance, /Measure: <command>/)
})

/** The turn-end hook for a mode's own policy: `changed` files, and whether api_changes was asked */
async function end(policy, changed, exits) {
  const steers = []
  const a = { id: "m", session: { id: "m" }, steer: (m) => steers.push(m) }
  const dir = repo({ "a.sql": "select 1;\n" })
  await modeEndHook({ policy: () => policy, cwd: async () => dir, tree: async () => ({ fingerprint: "after", changed }), start: () => ({ fingerprint: "before", changed: [] }), verdict: async () => ({ status: "not checked" }), check: async () => ({ status: "pass" }), text: () => "Done.", used: () => new Set(), has: () => true, baseline: () => ({ status: "pass" }), headText: async () => null, message: (m) => m, ...(exits && { exits }) })({ agent: a, turn: 1 })
  return steers
}

test("M4-06b: a change to SQL alone in Data ends quietly; it asked for api_changes before", async () => {
  assert.deepEqual(await end(inMode("data").policy, ["db/migrations/3.sql", "report.sql"]), [])
  // What it did while it stood on Migrate, which still asks
  const steers = await end(workPolicyOf("migrate"), ["report.sql"], async () => [{ name: "cited", state: "pass", why: "" }])
  assert.match(steers[0], /api_changes/)
})
function workPolicyOf(name) {
  const a = { id: name, session: { id: name, header: { cwd: ROOT } } }
  chooseWork(a, name, ON)
  workForMessage(a, "go", ON)
  return workPolicy(a, ON)
}

test("H4-38l: nobody sees or pays for a mode file they didn't add", () => {
  const dir = repo({ "a.js": "1\n" })
  freshHome()
  const a = { id: "none", session: { id: "none", header: { cwd: dir } } }
  assert.deepEqual(workNames(ON, a), workNames(ON))
  assert.deepEqual(Object.keys(launchModes(ON).modes), [])
  for (const id of ["debug", "resolve"]) assert.ok(!workNames(ON, a).includes(id))
})

test("H4-38m: kriya modes add gives each file as it is, names them all, and they are in the package", () => {
  const all = readdirSync(join(ROOT, "kriya-modes")).map((f) => f.slice(0, -3)).sort()
  const dir = repo({ "a.js": "1\n" })
  for (const id of all) assert.equal(cli(dir, "add", id).status, 0, id)
  for (const id of all) assert.equal(readFileSync(join(dir, ".kriya", "modes", `${id}.md`), "utf8"), file(id))
  const { modes, refused } = loadCustomModes(dir, builtIn, { home: freshHome(), reserved: RESERVED_COMMANDS })
  assert.deepEqual([Object.keys(modes).sort(), refused], [all, []])
  // One a person already has is theirs
  put(dir, { ".kriya/modes/data.md": "mine\n" })
  assert.equal(cli(dir, "add", "data").status, 1)
  assert.equal(readFileSync(join(dir, ".kriya", "modes", "data.md"), "utf8"), "mine\n")
  for (const id of ["nope", "../README", "debug.md"]) {
    const said = cli(dir, "add", id)
    assert.equal(said.status, 2, id)
    assert.ok(said.stderr.includes(all.join(", ")))
  }
  assert.ok(!existsSync(join(dir, ".kriya", "README.md")))
  assert.ok(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).files.includes("kriya-modes/"))
})
