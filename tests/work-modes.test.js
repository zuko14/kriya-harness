import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { handleMode, handleWork } from "../plugins/work/index.js"
import { autoEffort, effortFor, _resetEffort } from "../src/effort.js"
import { leanAgent } from "../src/lean.js"
import { STANDALONE_SWITCHES, SWITCHES, WORK_ENGINES, WORKFORCE_SWITCHES } from "../src/modes.js"
import { childArgs, cleanPath, concurrency, partPrompt, runSwarm, SwarmError, swarmReport, validateParts } from "../src/swarm.js"
import { ALL_MODE_TOOLS, chooseWork, leanKeepsForModes, leanModeDeny, parseWork, pickWork, WORK_MODES, WORK_NAMES, workAllows, workDeny, workEffort, WorkError, workForMessage, workGuidance, workOf } from "../src/work.js"

// Work modes (src/work.js, plugins/work, src/swarm.js; Kriya-Tavi docs/kriya-harness/WORK_MODES.md), WM-*

const ON = { KRIYA_WORK_MODES: "on" }
const OFF = {}
const NAMES = ["read", "write", "edit", "bash", "grep", "skill", "kriya_plan", "kriya_step", "kriya_verify", "kriya_milestones", "kriya_swarm", "kriya_memory_save", "repo_status", "repo_commit", "repo_push", "deploy_preview", "browser_open", "mcp__mine__thing"]

test("WM-01: the switch is off by default, on in Standalone, not part of the owner's workforce offer", () => {
  const row = SWITCHES.find(([flag]) => flag === "work-modes")
  assert.deepEqual(row, ["work-modes", "KRIYA_WORK_MODES", false])
  assert.ok(STANDALONE_SWITCHES.includes("work-modes"))
  assert.ok(!WORKFORCE_SWITCHES.includes("work-modes"))
  for (const engine of WORK_ENGINES) assert.ok(SWITCHES.some(([flag]) => flag === engine), engine)
})

test("WM-02: code picks a mode from the request, deterministically", () => {
  const cases = [
    ["", "quick"],
    ["rename the button label to Save", "quick"],
    ["what does this function return?", "quick"],
    ["why does the checkout test fail on CI?", "investigate"],
    ["find out what causes the memory leak in the worker", "investigate"],
    ["audit the auth module for security issues", "investigate"],
    ["fix the race condition in the job queue", "boost"],
    ["the upload test is flaky, fix it", "boost"],
    ["optimize the search algorithm, it's too slow", "boost"],
    ["build a complete app for booking appointments end to end", "marathon"],
    ["migrate the whole codebase from Express to Fastify", "marathon"],
    [`implement these:\n1. login\n2. signup\n3. reset\n4. profile\n5. billing`, "marathon"],
  ]
  for (const [text, mode] of cases) assert.equal(pickWork(text), mode, text)
  // Never Swarm or Lean by code
  for (const [text] of cases) assert.ok(!["swarm", "lean"].includes(pickWork(text)))
  assert.equal(pickWork("fix the flaky test"), pickWork("fix the flaky test"))
})

test("WM-03: --work takes a mode or auto", () => {
  assert.equal(parseWork(undefined), undefined)
  assert.equal(parseWork("auto"), "auto")
  for (const name of WORK_NAMES) assert.equal(parseWork(name), name)
  assert.throws(() => parseWork("turbo"), WorkError)
})

test("WM-04: the person's choice beats the launch default, which beats code; auto gives it back", () => {
  const agent = {}
  assert.equal(workForMessage(agent, "fix the race condition", ON), "boost")
  assert.equal(workForMessage(agent, "fix the race condition", { ...ON, KRIYA_WORK: "lean" }), "lean")
  assert.equal(workForMessage(agent, "fix the race condition", { ...ON, KRIYA_WORK: "auto" }), "boost")
  chooseWork(agent, "swarm")
  assert.equal(workForMessage(agent, "rename a label", { ...ON, KRIYA_WORK: "lean" }), "swarm")
  chooseWork(agent, "auto")
  assert.equal(workForMessage(agent, "rename a label", ON), "quick")
  chooseWork(agent, "nonsense")
  assert.equal(workForMessage(agent, "rename a label", ON), "quick")
})

test("WM-05: off, nothing changes: every engine runs, nothing hidden, no guidance or effort", () => {
  const agent = {}
  workForMessage(agent, "rename a label", ON)
  assert.equal(workOf(agent), "quick")
  assert.equal(workAllows(agent, "critic", OFF), true)
  assert.deepEqual(workDeny(agent, NAMES, OFF), [])
  assert.equal(workGuidance(agent, OFF), "")
  assert.equal(workEffort(agent, OFF), undefined)
  // An agent with no mode yet (a builder, a helper) runs as before
  assert.equal(workAllows({}, "critic", ON), true)
  assert.deepEqual(workDeny({}, NAMES, ON), [])
})

test("WM-06: each mode's engines", () => {
  const expected = {
    quick: [],
    boost: ["critic", "auto-continue"],
    investigate: [],
    marathon: ["critic", "milestones", "auto-continue"],
    swarm: ["critic", "swarm"],
    lean: [],
  }
  for (const [mode, engines] of Object.entries(expected)) {
    const agent = {}
    chooseWork(agent, mode)
    workForMessage(agent, "anything", ON)
    for (const engine of ["critic", "milestones", "auto-continue", "swarm"]) assert.equal(workAllows(agent, engine, ON), engines.includes(engine), `${mode} ${engine}`)
  }
})

test("WM-07: tools each mode hides; Investigate hides every writer but keeps the shell", () => {
  const deny = (mode) => {
    const agent = {}
    chooseWork(agent, mode)
    workForMessage(agent, "x", ON)
    return workDeny(agent, NAMES, ON)
  }
  assert.deepEqual(deny("quick").sort(), ["kriya_milestones", "kriya_swarm"])
  assert.deepEqual(deny("boost"), ["kriya_swarm"])
  assert.deepEqual(deny("marathon"), ["kriya_swarm"])
  assert.deepEqual(deny("swarm").filter((n) => n.startsWith("kriya_")).sort(), ["kriya_milestones", "kriya_plan", "kriya_step"])
  assert.ok(deny("swarm").includes("write") && deny("swarm").includes("edit"))
  const inv = deny("investigate")
  for (const name of ["write", "edit", "kriya_plan", "kriya_step", "kriya_milestones", "kriya_swarm", "kriya_memory_save", "repo_commit", "repo_push", "deploy_preview"]) assert.ok(inv.includes(name), name)
  for (const name of ["read", "bash", "grep", "kriya_verify", "repo_status", "browser_open", "mcp__mine__thing"]) assert.ok(!inv.includes(name), name)
  const lean = deny("lean")
  assert.ok(lean.includes("kriya_swarm") && lean.includes("kriya_milestones") && lean.includes("deploy_preview"))
  assert.ok(!lean.includes("read") && !lean.includes("mcp__mine__thing"))
  // Every denied name is one the agent has
  for (const mode of WORK_NAMES) for (const name of deny(mode)) assert.ok(NAMES.includes(name))
})

test("WM-08: effort per mode; the person's pick still wins", async () => {
  const effort = (mode, text) => {
    const agent = {}
    chooseWork(agent, mode)
    workForMessage(agent, text, ON)
    return workEffort(agent, ON)
  }
  // Quick: the request's own effort, never above medium
  assert.equal(effort("quick", "explain this regex"), effortFor("explain this regex"))
  assert.equal(effort("quick", "rename a label"), "medium")
  assert.equal(effort("quick", "design the architecture of the billing service"), "medium")
  assert.equal(effort("boost", "rename a label"), "high")
  assert.equal(effort("investigate", "x"), "high")
  assert.equal(effort("marathon", "build the app"), "medium")
  assert.equal(effort("marathon", "design the system architecture end to end"), "high")
  assert.equal(effort("swarm", "x"), "medium")
  assert.equal(effort("lean", "design the architecture"), "low")

  _resetEffort()
  const env = { ...ON, KRIYA_EFFORT_MODELS: "m" }
  const agent = { id: "a1", options: {}, session: { seq: 0 } }
  chooseWork(agent, "boost")
  workForMessage(agent, "rename a label", env)
  const listener = autoEffort(env)
  const config = await listener({ agent }, async () => ({ model: "m" }))
  assert.equal(config.reasoningEffort, "high")
  const picked = { ...agent, id: "a2", options: { reasoningEffort: "low" } }
  chooseWork(picked, "boost")
  workForMessage(picked, "x", env)
  assert.equal((await listener({ agent: picked }, async () => ({ model: "m" }))).reasoningEffort, undefined)
})

test("WM-09: /lean makes the session lean on any model; off, as before", () => {
  const agent = { options: { model: "frontier" } }
  chooseWork(agent, "lean")
  workForMessage(agent, "x", ON)
  assert.equal(leanAgent(agent, ON), true)
  assert.equal(leanAgent(agent, {}), false)
  assert.equal(leanAgent(agent, { ...ON, KRIYA_LEAN: "on" }), true)
})

test("WM-10: every mode has guidance, short enough for a late section", () => {
  for (const mode of WORK_NAMES) {
    const agent = {}
    chooseWork(agent, mode)
    workForMessage(agent, "x", ON)
    const text = workGuidance(agent, ON)
    assert.match(text, new RegExp(`^Work mode: ${WORK_MODES[mode].label}`))
    assert.ok(text.length < 1200, `${mode}: ${text.length}`)
  }
})

test("WM-11: mode commands record the choice and pass a task on as the person's message", () => {
  const sent = []
  const agent = { followup: (message) => sent.push(message) }
  const done = handleMode("boost", { agent, rawInput: "  fix the flaky upload test " })
  assert.equal(done.kind, "success")
  assert.equal(sent.length, 1)
  assert.equal(sent[0].source.kind, "user")
  assert.deepEqual(sent[0].content.at(-1), { type: "text", text: "fix the flaky upload test" })
  assert.equal(workForMessage(agent, "rename a label", ON), "boost")

  const quiet = { followup: () => assert.fail("no task, no message") }
  assert.match(handleMode("investigate", { agent: quiet, rawInput: "" }).text, /Holds until/)
  assert.equal(workForMessage(quiet, "fix it", ON), "investigate")

  assert.match(handleWork({ agent: quiet, rawInput: "" }).text, /Work mode: Investigate/)
  assert.equal(handleWork({ agent: quiet, rawInput: "turbo" }).kind, "error")
  assert.match(handleWork({ agent: quiet, rawInput: "auto" }).text, /picks the work mode per message again/)
  assert.equal(workForMessage(quiet, "rename a label", ON), "quick")
})

// ───────────────────────────── Swarm ─────────────────────────────

const part = (title, paths, extra = {}) => ({ title, task: `do ${title}`, done_when: "tests pass", paths, ...extra })

test("WM-SW-01: parts are checked: count, fields, paths inside the project and disjoint", () => {
  assert.throws(() => validateParts([part("a", ["a.js"])]), SwarmError)
  assert.throws(() => validateParts([1, 2, 3, 4, 5].map((n) => part(String(n), [`${n}.js`]))), SwarmError)
  assert.throws(() => validateParts([part("a", ["a.js"]), { title: "b", paths: ["b.js"] }]), /needs a title and a task/)
  assert.throws(() => validateParts([part("a", ["src"]), part("b", ["src/b.js"])]), /must not overlap/)
  assert.throws(() => validateParts([part("a", ["x.js"]), part("b", ["./x.js"])]), /must not overlap/)
  assert.throws(() => validateParts([part("a", ["../out.js"]), part("b", ["b.js"])]), SwarmError)
  assert.throws(() => validateParts([part("a", ["/etc/hosts"]), part("b", ["b.js"])]), SwarmError)
  assert.throws(() => validateParts([part("a", [".git/config"]), part("b", ["b.js"])]), SwarmError)
  assert.throws(() => validateParts([part("a", []), part("b", ["b.js"])]), SwarmError)
  assert.deepEqual(validateParts([part("a", ["src/a/", "src/a"]), part("b", ["src/ab.js"])]).map((p) => p.paths), [["src/a"], ["src/ab.js"]])
  assert.equal(cleanPath("lib//x/../y.js"), "lib/y.js")
  assert.match(partPrompt(validateParts([part("a", ["a.js"]), part("b", ["b.js"])])[0]), /Change only these paths: a\.js/)
})

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kriya-swarm-")))
  git(root, "init", "-q")
  writeFileSync(join(root, "a.js"), "a1\n")
  writeFileSync(join(root, "b.js"), "b1\n")
  writeFileSync(join(root, "c.js"), "c1\n")
  git(root, "add", "-A")
  git(root, "commit", "-qm", "base")
  mkdirSync(join(root, "node_modules"))
  return root
}

test("WM-SW-02: ready parts are applied; failed, empty and out-of-scope parts are not; worktrees are removed", async () => {
  const root = repo()
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kriya-swarm-home-")))
  // The person's uncommitted tracked change is the parts' starting point
  writeFileSync(join(root, "c.js"), "c2\n")
  const seen = []
  const run = async ({ cwd, prompt }) => {
    seen.push({ cwd, modules: existsSync(join(cwd, "node_modules")), c: readFileSync(join(cwd, "c.js"), "utf8") })
    if (prompt.startsWith("do A")) writeFileSync(join(cwd, "a.js"), "a2\n")
    if (prompt.startsWith("do B")) writeFileSync(join(cwd, "c.js"), "stray\n")
    if (prompt.startsWith("do D")) writeFileSync(join(cwd, "b.js"), "b2\n")
    return { code: prompt.startsWith("do D") ? 1 : 0, output: "done" }
  }
  const result = await runSwarm({ root, home, run, env: {}, parts: [part("A", ["a.js"]), part("B", ["b.js"]), part("C", ["new"]), part("D", ["lib", "b2.js"])] })
  assert.deepEqual(result.parts.map((p) => p.status), ["applied", "out of scope", "no change", "failed"])
  assert.deepEqual(result.parts[1].outside, ["c.js"])
  assert.equal(readFileSync(join(root, "a.js"), "utf8"), "a2\n")
  assert.equal(readFileSync(join(root, "b.js"), "utf8"), "b1\n")
  assert.equal(readFileSync(join(root, "c.js"), "utf8"), "c2\n")
  assert.equal(result.base, "your current tracked changes")
  for (const s of seen) {
    assert.equal(s.modules, true)
    assert.equal(s.c, "c2\n")
    assert.equal(existsSync(s.cwd), false)
  }
  assert.equal(git(root, "worktree", "list").trim().split("\n").length, 1)
  assert.equal(git(root, "stash", "list").trim(), "")
  const report = swarmReport(result)
  assert.match(report, /1 of 4 parts applied/)
  assert.match(report, /run kriya_verify/)
})

test("WM-SW-03: a part that no longer applies is a conflict, never forced", async () => {
  const root = repo()
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kriya-swarm-home-")))
  const run = async ({ cwd, prompt }) => {
    // While the part runs, the person edits the same file in their own tree
    if (prompt.startsWith("do A")) {
      writeFileSync(join(cwd, "a.js"), "swarm\n")
      writeFileSync(join(root, "a.js"), "person\n")
    }
    if (prompt.startsWith("do B")) writeFileSync(join(cwd, "b.js"), "b2\n")
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home, run, env: {}, parts: [part("A", ["a.js"]), part("B", ["b.js"])] })
  assert.deepEqual(result.parts.map((p) => p.status), ["conflict", "applied"])
  assert.equal(readFileSync(join(root, "a.js"), "utf8"), "person\n")
  assert.equal(readFileSync(join(root, "b.js"), "utf8"), "b2\n")
})

test("WM-SW-04: no git repository, no swarm", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kriya-swarm-nogit-")))
  await assert.rejects(runSwarm({ root, home: root, run: async () => ({ code: 0 }), env: {}, parts: [part("A", ["a.js"]), part("B", ["b.js"])] }), /needs a git repository/)
})

test("WM-12: in auto, a go-ahead keeps the task's mode; a new request is picked again", () => {
  const env = { KRIYA_WORK_MODES: "on" }
  const agent = {}
  assert.equal(workForMessage(agent, "Build the complete app end to end: orders, payments and the admin pages", env), "marathon")
  for (const reply of ["ok", "yes, go ahead", "Continue", "lgtm, proceed with milestone 2"]) assert.equal(workForMessage(agent, reply, env), "marathon", reply)
  // Not a go-ahead: a new question is picked on its own
  assert.equal(workForMessage(agent, "rename the Save button to Submit", env), "quick")
  // A go-ahead that asks for more is picked on what it asks
  workForMessage(agent, "fix the race condition in the job queue", env)
  assert.equal(workOf(agent), "boost")
  assert.equal(workForMessage(agent, "ok, now build the whole app end to end", env), "marathon")
  // The first message of a session has nothing to carry on
  assert.equal(workForMessage({}, "ok", env), "quick")
})

test("WM-SW-05: a builder runs where its parent runs: Standalone stays Standalone", () => {
  const off = childArgs("task", {})
  assert.ok(!off.includes("--standalone"))
  assert.deepEqual(off.slice(1, 4), ["run", "--mode", "auto"])
  const on = childArgs("task", { KRIYA_STANDALONE: "on" })
  assert.deepEqual(on.slice(1, 5), ["run", "--standalone", "--mode", "auto"])
  assert.equal(on.at(-1), "task")
})

test("WM-13: Explore's takes run only in Boost and Marathon; off, as before", () => {
  const env = { KRIYA_WORK_MODES: "on" }
  const allowed = Object.fromEntries(WORK_NAMES.map((m) => {
    const agent = {}
    chooseWork(agent, m)
    workForMessage(agent, "x", env)
    return [m, workAllows(agent, "explore", env)]
  }))
  assert.deepEqual(allowed, { quick: false, boost: true, investigate: false, marathon: true, swarm: false, lean: false })
  const agent = {}
  chooseWork(agent, "lean")
  workForMessage(agent, "x", env)
  assert.equal(workAllows(agent, "explore", {}), true)
})

test("WM-14: on a lean (local) model, /swarm and /marathon keep their own tool; other modes and builders don't see it", () => {
  const env = { KRIYA_WORK_MODES: "on" }
  const names = ["read", "edit", "kriya_plan", "kriya_swarm", "kriya_milestones", "browser_open"]
  const lean = names.filter((n) => !["read", "edit", "kriya_plan"].includes(n))
  // At creation the mode tools stay for the per-message mask; off, lean hides them as before
  assert.deepEqual(leanKeepsForModes(lean, env), ["browser_open"])
  assert.deepEqual(leanKeepsForModes(lean, {}), lean)
  const per = (mode) => {
    const agent = {}
    chooseWork(agent, mode)
    workForMessage(agent, "x", env)
    return leanModeDeny(agent, names, env)
  }
  assert.deepEqual(per("swarm"), ["kriya_milestones"])
  assert.deepEqual(per("marathon"), ["kriya_swarm"])
  for (const m of ["quick", "boost", "investigate", "lean"]) assert.deepEqual(per(m), ["kriya_swarm", "kriya_milestones"], m)
  assert.deepEqual([...ALL_MODE_TOOLS], ["kriya_swarm", "kriya_milestones"])
})

test("WM-15: in Swarm the lead splits first: writing and kriya_plan come back only after kriya_swarm answers", () => {
  const env = { KRIYA_WORK_MODES: "on" }
  const agent = {}
  chooseWork(agent, "swarm")
  workForMessage(agent, "split it", env)
  const names = ["read", "grep", "bash", "write", "edit", "multi_edit", "kriya_plan", "kriya_step", "kriya_swarm", "kriya_verify", "kriya_milestones"]
  assert.deepEqual(workDeny(agent, names, env), ["bash", "write", "edit", "multi_edit", "kriya_plan", "kriya_step", "kriya_milestones"])
  // Once kriya_swarm has answered, the lead may fix what's left
  assert.deepEqual(workDeny(agent, names, env, { swarmable: false }), ["kriya_milestones"])
})

test("WM-16: outside a git repository (no Swarm possible) the Swarm lead keeps its file-writing tools", async () => {
  const { inGitRepo } = await import("../plugins/loop/index.js")
  const env = { KRIYA_WORK_MODES: "on" }
  const agent = {}
  chooseWork(agent, "swarm")
  workForMessage(agent, "split it", env)
  assert.deepEqual(workDeny(agent, ["read", "write", "edit", "kriya_milestones"], env, { swarmable: false }), ["kriya_milestones"])
  assert.equal(inGitRepo(process.cwd()), true)
  assert.equal(inGitRepo(mkdtempSync(join(tmpdir(), "kriya-nogit-"))), false)
})

test("WM-SW-06: on this computer's model parts run one at a time; the person's setting still wins", () => {
  assert.equal(concurrency({}, true), 1)
  assert.equal(concurrency({}, false), 3)
  assert.equal(concurrency({ KRIYA_SWARM_CONCURRENCY: "2" }, true), 2)
})

test("WM-SW-07: an absolute path inside the project is taken as relative; outside, refused; done_when defaults to the check", () => {
  const root = mkdtempSync(join(tmpdir(), "kriya-sw7-"))
  const parts = validateParts([
    { title: "a", task: "do a", paths: [join(root, "src", "a.js")] },
    { title: "b", task: "do b", paths: ["src/b.js"], done_when: "b passes" },
  ], root)
  assert.deepEqual(parts.map((p) => [p.paths, p.doneWhen]), [[["src/a.js"], "the project's check passes"], [["src/b.js"], "b passes"]])
  assert.throws(() => validateParts([{ title: "a", task: "t", paths: ["/etc/passwd"] }, { title: "b", task: "t", paths: ["b"] }], root), SwarmError)
  assert.throws(() => validateParts([{ title: "a", task: "t", paths: [root] }, { title: "b", task: "t", paths: ["b"] }], root), SwarmError)
})
