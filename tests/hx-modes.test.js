import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { modeEndHook, modeNotices, shipGuard } from "../plugins/loop/index.js"
import { apply as applyWork, chipState, handleMode } from "../plugins/work/index.js"
import { bundledCartridges, selectCartridge } from "../src/cartridges.js"
import { pickSkills } from "../src/intent.js"
import { CATALOG_NAMES, checkFindings, inScope, MODE_CATALOG, MODE_GROUPS, missingSections, parseFindings, PLAN_SECTIONS, pickWork3 } from "../src/mode-catalog.js"
import { HARNESS3_SWITCHES, SWITCHES } from "../src/modes.js"
import { VerifyError } from "../src/verify.js"
import { chooseWork, modeOf, parseWork, pickWork, readOnlyWork, WORK_MODES, WORK_NAMES, workDeny, workEffort, WorkError, workForMessage, workGuidance, workNames, workPolicy, workState, _resetWork } from "../src/work.js"
import { ROOT } from "./helpers.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { snapshot } from "./fixtures/hx/sessions.js"

// Harness 3.0 HX3: the Kriya mode catalogue (MODES §3), auto-pick (§7), turn-end verification
// and contracts (§4). HXT-MODE-01…12, HXT-MODE-AUTO, HXT-VER-01…06, HXT-REG-03, HXT-SIL-modes3,
// HXT-SIL-verify-at-end, PT-SKL-01, PT-CART-01.

const OFF = { KRIYA_WORK_MODES: "on" }
const ON = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }
const labelled = (name) => JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "hx", "labelled", `${name}.json`), "utf8")).items
const NAMES = ["read", "write", "edit", "multi_edit", "bash", "grep", "glob", "kriya_plan", "kriya_verify", "kriya_swarm", "kriya_milestones", "repo_status", "repo_commit", "repo_push", "pr_create", "deploy_preview", "release_check", "api_changes", "browser_open"]
const agent = (id = `s-${Math.random()}`) => ({ id, session: { id } })
const withEnv = (env, fn) => {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  try {
    return fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
}

test("HXT-MODE-01: off, the six modes are 2.6.0's and the nine don't exist", () => {
  assert.deepEqual(WORK_NAMES, ["quick", "boost", "investigate", "marathon", "swarm", "lean"])
  assert.deepEqual(workNames(OFF), WORK_NAMES)
  for (const name of CATALOG_NAMES) {
    assert.equal(modeOf(name, OFF), undefined, name)
    assert.throws(() => parseWork(name, OFF), /add --modes3/)
  }
  const a = agent()
  assert.equal(workForMessage(a, "review the auth module for bugs", OFF), pickWork("review the auth module for bugs"))
  assert.equal(workPolicy(a, OFF), undefined)
  for (const row of ["modes3", "verify-at-end"]) assert.deepEqual(SWITCHES.find(([f]) => f === row)?.[2], false)
  assert.ok(HARNESS3_SWITCHES.includes("modes3") && HARNESS3_SWITCHES.includes("verify-at-end"))
})

test("HXT-MODE-02: on, fifteen modes; the old six are the very same objects", () => {
  assert.equal(CATALOG_NAMES.length, 9)
  assert.deepEqual(CATALOG_NAMES, ["design", "review", "test", "refactor", "migrate", "frontend", "ship", "security", "learn"])
  assert.equal(workNames(ON).length, 15)
  for (const name of WORK_NAMES) assert.equal(modeOf(name, ON), WORK_MODES[name])
  // Every mode in exactly one picker group (UX_SPEC §3)
  const grouped = MODE_GROUPS.flatMap(([, names]) => names)
  assert.deepEqual([...grouped].sort(), [...workNames(ON)].sort())
})

test("HXT-MODE-03: read-only modes hide every write; Test and Refactor keep writes", () => {
  for (const name of ["design", "review", "security", "learn"]) {
    assert.ok(readOnlyWork(name, ON), name)
    const a = agent()
    chooseWork(a, name, ON)
    workForMessage(a, "go", ON)
    const hidden = workDeny(a, NAMES, ON)
    // bash stays, as in Investigate: kriya run starts these modes in Read only, the web asks per command
    for (const tool of ["write", "edit", "multi_edit", "kriya_plan", "repo_commit", "repo_push", "pr_create", "deploy_preview"]) assert.ok(hidden.includes(tool), `${name} keeps ${tool}`)
    for (const tool of ["read", "grep", "glob"]) assert.ok(!hidden.includes(tool), `${name} hides ${tool}`)
  }
  for (const name of ["test", "refactor", "frontend"]) {
    const a = agent()
    chooseWork(a, name, ON)
    workForMessage(a, "go", ON)
    assert.ok(!workDeny(a, NAMES, ON).includes("edit"), name)
  }
})

test("HXT-MODE-04: auto-pick never lands on Swarm, Lean or Ship", () => {
  for (const [text] of [...labelled("modes"), ...labelled("modes-heldout")]) assert.ok(!["swarm", "lean", "ship"].includes(pickWork3(text)), text)
  assert.equal(MODE_CATALOG.ship.autoPick, false)
  assert.equal(pickWork3("ship it: open the release PR now"), undefined)
})

test("HXT-MODE-05: pickWork3 is deterministic and falls back to today's rules when unsure", () => {
  for (const [text] of labelled("modes")) assert.equal(pickWork3(text), pickWork3(text))
  const a = agent()
  assert.equal(pickWork3("bump the copyright year in the footer"), undefined)
  assert.equal(workForMessage(a, "bump the copyright year in the footer", ON), pickWork("bump the copyright year in the footer"))
  assert.equal(pickWork3(""), undefined)
})

test("HXT-MODE-06: a go-ahead keeps the new mode", () => {
  const a = agent()
  assert.equal(workForMessage(a, "write unit tests for the date parser", ON), "test")
  assert.equal(workForMessage(a, "ok, continue", ON), "test")
})

test("HXT-MODE-07: every mode's guidance fits 1,500 characters and names its guarantee", () => {
  for (const [name, mode] of Object.entries(MODE_CATALOG)) {
    assert.ok(mode.guidance.length <= 1500, `${name}: ${mode.guidance.length}`)
    assert.ok(mode.guarantee && mode.what, name)
  }
  const a = agent()
  chooseWork(a, "review", ON)
  workForMessage(a, "look", ON)
  assert.equal(workGuidance(a, ON), MODE_CATALOG.review.guidance)
  assert.equal(workGuidance(a, OFF), "")
})

test("HXT-MODE-08: the nine commands exist only with modes3 and none takes a DSH name", () => {
  const register = (env) =>
    withEnv(env, () => {
      const names = []
      const routes = []
      applyWork({ effect: (fn) => fn(), commands: { register: (c) => names.push(c.name) }, connection: { fetch: { register: (r) => routes.push(r.path) } } })
      return { names, routes }
    })
  const off = register({ KRIYA_WORK_MODES: "on", KRIYA_MODES3: "off" })
  for (const name of CATALOG_NAMES) assert.ok(!off.names.includes(name), name)
  assert.deepEqual(off.routes, [])
  const on = register(ON)
  for (const name of CATALOG_NAMES) assert.ok(on.names.includes(name), name)
  // DSH's own commands (HXS-10): compact, export, feedback, goal, permission, plan
  for (const reserved of ["compact", "export", "feedback", "goal", "permission", "plan"]) assert.ok(!on.names.includes(reserved), reserved)
  for (const name of on.names) assert.match(name, /^[a-z][a-z0-9_-]*$/)
})

test("HXT-MODE-09: --work takes a Kriya mode only with modes3; read-only modes default kriya run to Read only", () => {
  assert.throws(() => parseWork("review", OFF), WorkError)
  assert.equal(parseWork("review", ON), "review")
  const cli = readFileSync(join(ROOT, "bin", "kriya.js"), "utf8")
  assert.match(cli, /readOnlyWork\(process\.env\.KRIYA_WORK\) \? "read"/)
  assert.match(cli, /args\.includes\("--modes3"\)/)
})

test("HXT-MODE-10: each mode's effort and engines come from the catalogue", () => {
  for (const [name, mode] of Object.entries(MODE_CATALOG)) {
    const a = agent()
    chooseWork(a, name, ON)
    workForMessage(a, "go", ON)
    assert.equal(workEffort(a, ON), mode.effort, name)
    assert.ok(Array.isArray(mode.engines), name)
  }
})

test("HXT-MODE-11: Ship opens a pull request only after G-RELEASE passed on HEAD", async () => {
  const exec = (name) => ({ name, agent: {}, signal: undefined })
  const ready = (commit) => ({ records: [{ kind: "ready", commit, ready: true }] })
  const guard = (mode, state, head = "abc") => shipGuard({ mode: () => mode, cwd: async () => "/repo", head: async () => head, state: () => state })
  await assert.rejects(guard("ship", { records: [] })(exec("pr_create"), async () => "opened"), VerifyError)
  await assert.rejects(guard("ship", ready("old"))(exec("pr_create"), async () => "opened"), /G-RELEASE/)
  assert.equal(await guard("ship", ready("abc"))(exec("pr_create"), async () => "opened"), "opened")
  // Other modes and other tools are untouched
  assert.equal(await guard("quick", { records: [] })(exec("pr_create"), async () => "opened"), "opened")
  assert.equal(await guard("ship", { records: [] })(exec("read"), async () => "read"), "read")
})

test("HXT-MODE-12: the chip's state route gives the session's mode and the groups", () => {
  const a = agent("chip-1")
  chooseWork(a, "review", ON)
  workForMessage(a, "look at the diff", ON)
  assert.deepEqual(workState("chip-1"), { chosen: "review", mode: "review" })
  const state = chipState("chip-1", ON)
  assert.equal(state.chosen, "review")
  assert.deepEqual(state.groups.map((g) => g.label), MODE_GROUPS.map(([label]) => label))
  assert.ok(state.groups.every((g) => g.modes.every((m) => m.id && m.label && m.what)))
  assert.deepEqual(workState("nobody"), { chosen: "auto", mode: undefined })
  assert.match(withEnv(ON, () => handleMode("review", { agent: a }).text), /Review/)
})

test("HXT-MODE-AUTO: auto-pick ≥ 90% on the labelled requests; misses on held-out are reported, not tuned", () => {
  const score = (items) => items.filter(([text, want]) => (pickWork3(text) ?? pickWork(text)) === want).length
  const set = labelled("modes")
  assert.equal(set.length, 150)
  const right = score(set)
  assert.ok(right / set.length >= 0.9, `${right}/150`)
  // A pick that hands write tools to a request meant read-only is the risky miss
  const READ = new Set(["review", "security", "learn", "design", "investigate"])
  const risky = set.filter(([text, want]) => READ.has(want) && !READ.has(pickWork3(text) ?? pickWork(text)))
  assert.deepEqual(risky, [])
  const held = labelled("modes-heldout")
  assert.ok(score(held) / held.length >= 0.9, `held-out ${score(held)}/${held.length}`)
  const heldRisky = held.filter(([text, want]) => READ.has(want) && !READ.has(pickWork3(text) ?? pickWork(text)))
  assert.deepEqual(heldRisky, [])
})

test("HXR-23: unseen security phrasing routes to Security; non-security controls do not", () => {
  const securityPrompts = [
    "Check our orders endpoint for IDOR vulnerabilities",
    "Is the billing route protected against broken object-level authorization?",
    "Audit the webhook handler for missing access control",
    "Can a user achieve authentication bypass via forged headers?",
    "Review the zip extractor for directory traversal",
    "Look for cross-tenant leaks in the invoice query",
    "Check whether JSON merge allows prototype pollution",
    "Check the OAuth callback for open redirect issues",
    "Check for hard-coded credentials in the config loader",
    "Can the XML endpoint be abused for XXE or RCE?",
  ]
  for (const prompt of securityPrompts) assert.equal(pickWork3(prompt) ?? pickWork(prompt), "security", prompt)
  // Review PR mentioning a security term stays Review
  assert.equal(pickWork3("Can you review my PR adding CSRF protection?") ?? pickWork("Can you review my PR adding CSRF protection?"), "review")
  // Non-security controls stay unchanged
  assert.equal(pickWork3("Rename the auth helper across the repo") ?? pickWork("Rename the auth helper across the repo"), "refactor")
  assert.equal(pickWork3("How should we structure multi-tenant billing?") ?? pickWork("How should we structure multi-tenant billing?"), "design")
  assert.equal(pickWork3("What test runner does this repo use?") ?? pickWork("What test runner does this repo use?"), "quick")
})

test("HXR-25: failing turn-end check records command, exit code, redacted summary and contract issues without leaking secrets or source lines", async () => {
  const secret = "sk-hxturnend0123456789abcdefSECRET"
  const t = fakeHost({
    policy: () => ({ mode: "test", verify: "required", contract: "test-scope" }),
    tree: async () => ({ fingerprint: "after", changed: ["tests/date.test.js", "src/date.js", "package.json"] }),
    start: () => ({ fingerprint: "before", changed: [] }),
    check: async () => ({
      status: "fail",
      command: "npm test",
      exitCode: 1,
      failure: "assertion",
      output: [
        "> 12 | const token = 'raw-source-line'",
        "  13 | export function parseDay() {}",
        "const leaked = 'should-not-appear'",
        `AssertionError: expected 200 to equal 401 with ${secret}`,
        "  at Object.<anonymous> (tests/date.test.js:12:5)",
      ].join("\n"),
    }),
  })
  await t.run()
  const end = t.notes.find((n) => n.kind === "turn-end")
  assert.equal(end.check, "fail")
  assert.equal(end.checkCommand, "npm test")
  assert.equal(end.checkExit, 1)
  assert.equal(end.checkFailure, "assertion")
  assert.match(end.checkSummary, /AssertionError: expected 200 to equal 401/)
  assert.doesNotMatch(end.checkSummary, /hxturnend|SECRET|raw-source-line|should-not-appear|at Object/)
  assert.deepEqual(end.issues, ["check:fail", "scope:outside"])
  assert.deepEqual(end.scopeOutside, ["src/date.js"])
  assert.equal(end.problems, 2)
  assert.match(t.steers[0], /AssertionError/)
  // Thrown check error is recorded as error with bounded summary, never masked as "not checked"
  const errored = fakeHost({
    policy: () => ({ mode: "test", verify: "required", contract: "none" }),
    tree: async () => ({ fingerprint: "after", changed: ["a.js"] }),
    check: async () => ({ status: "error", command: "npm test", output: `Error: spawn failed token=${secret}` }),
  })
  await errored.run()
  const errEnd = errored.notes.find((n) => n.kind === "turn-end")
  assert.equal(errEnd.check, "error")
  assert.equal(errEnd.checkCommand, "npm test")
  assert.match(errEnd.checkSummary, /Error: spawn failed token=\*\*\*/)
  assert.doesNotMatch(errEnd.checkSummary, /hxturnend|SECRET/)
  assert.deepEqual(errEnd.issues, ["check:error"])
  assert.equal(errEnd.problems, 1)
})

test("PT-SKL-01: the right skill in the top three for ≥ 95% of 150 labelled requests (with modes3)", async () => {
  const { shippedSkills } = await import("../plugins/kriya-tools/index.js")
  const skills = shippedSkills({}).map((s) => ({ name: s.id, description: s.description, whenToUse: (s.keywords ?? []).join(", ") }))
  const score = (items) => items.filter(([text, want]) => (want === null ? pickSkills(text, skills).length === 0 : pickSkills(text, skills).slice(0, 3).includes(want))).length
  const set = labelled("skills")
  assert.equal(set.length, 150)
  withEnv({ KRIYA_MODES3: "on" }, () => assert.ok(score(set) / 150 >= 0.95, `${score(set)}/150`))
  // Off: 2.6.0's router, unchanged (HXT-REG-02 holds the bytes)
  withEnv({ KRIYA_MODES3: "off" }, () => assert.ok(score(set) < 150))
})

test("PT-CART-01: the right role for ≥ 95% of 150 labelled steps, no role preferred to a wrong one (with modes3)", () => {
  const cartridges = bundledCartridges()
  const run = (items, tuned) => {
    let right = 0
    let wrong = 0
    for (const [title, files, role] of items) {
      const got = selectCartridge({ title, doneWhen: "tests pass", files }, cartridges, { tuned })?.cartridge.role ?? null
      if (got === role) right++
      else if (got !== null) wrong++
    }
    return { right, wrong }
  }
  const set = labelled("cartridges")
  assert.equal(set.length, 150)
  const on = run(set, true)
  assert.ok(on.right / 150 >= 0.95, `${on.right}/150`)
  assert.ok(on.wrong <= 150 - on.right)
  assert.ok(run(set, false).right < on.right)
})

// The turn-end hook with a fake host: code decides from data
function fakeHost(over = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kriya-hx3-")))
  writeFileSync(join(root, "a.js"), "export function a() {}\nconst x = 1\nconst y = 2\n")
  const notes = []
  const steers = []
  const host = {
    policy: () => ({ mode: "review", verify: "findings", contract: "findings" }),
    cwd: async () => root,
    tree: async () => ({ fingerprint: "same", changed: [] }),
    start: () => ({ fingerprint: "same", changed: [] }),
    verdict: async () => ({ status: "not checked" }),
    check: async () => ({ status: "pass" }),
    text: () => "",
    used: () => new Set(),
    has: () => false,
    baseline: () => undefined,
    headText: async () => null,
    record: (_a, _c, kind, fields) => notes.push({ kind, ...fields }),
    message: (text) => text,
    ...over,
  }
  const a = { id: "v", session: { id: "v" }, steer: (m) => steers.push(m) }
  return { root, host, notes, steers, a, run: (turn = 1) => modeEndHook(host)({ agent: a, turn }) }
}

test("HXT-VER-01: required: code runs the check when files changed; a pass sends nothing", async () => {
  let ran = 0
  const t = fakeHost({ policy: () => ({ mode: "test", verify: "required", contract: "none" }), tree: async () => ({ fingerprint: "after", changed: ["src/x.js"] }), check: async () => (ran++, { status: "pass" }) })
  await t.run()
  assert.equal(ran, 1)
  assert.deepEqual(t.steers, [])
  assert.equal(t.notes.find((n) => n.kind === "turn-end").check, "pass")
  // Nothing changed: no check, nothing said
  const same = fakeHost({ policy: () => ({ mode: "test", verify: "required", contract: "none" }), check: async () => assert.fail("ran") })
  await same.run()
  assert.deepEqual(same.steers, [])
  // A fresh pass already on record: not run again
  const fresh = fakeHost({ policy: () => ({ mode: "test", verify: "required", contract: "none" }), tree: async () => ({ fingerprint: "after", changed: [] }), verdict: async () => ({ status: "verified" }), check: async () => assert.fail("ran") })
  await fresh.run()
  assert.deepEqual(fresh.steers, [])
})

test("HXT-VER-02: a failing check sends one message, and never a second in the same turn", async () => {
  const t = fakeHost({ policy: () => ({ mode: "refactor", verify: "required", contract: "none" }), tree: async () => ({ fingerprint: "after", changed: ["a.js"] }), check: async () => ({ status: "fail", output: "1 failing" }) })
  const hook = modeEndHook(t.host)
  await hook({ agent: t.a, turn: 1 })
  await hook({ agent: t.a, turn: 1 })
  assert.equal(t.steers.length, 1)
  assert.match(t.steers[0], /1 failing/)
  await hook({ agent: t.a, turn: 2 })
  assert.equal(t.steers.length, 2)
  // No check configured: recorded as not checked, never as a pass
  const none = fakeHost({ policy: () => ({ mode: "test", verify: "required", contract: "none" }), tree: async () => ({ fingerprint: "after", changed: [] }), check: async () => ({ status: "not configured" }) })
  await none.run()
  assert.equal(none.notes.find((n) => n.kind === "turn-end").check, "not checked")
})

test("HXT-VER-03: findings that point at no real line are dropped and recorded; all bad → one message", async () => {
  const mixed = fakeHost({ text: () => "- [high] a.js:2: bad; evidence: x; fix: y\n- [low] nope.js:9: ghost" })
  await mixed.run()
  assert.deepEqual(mixed.steers, [])
  assert.deepEqual(mixed.notes.filter((n) => n.kind === "finding:invalid").map((n) => n.file), ["nope.js"])
  const bad = fakeHost({ text: () => "- [high] a.js:99: past the end\n- [low] ../etc/passwd:1: outside" })
  await bad.run()
  assert.equal(bad.steers.length, 1)
  assert.match(bad.steers[0], /a\.js:99/)
  const clean = fakeHost({ text: () => "I read everything. No findings." })
  await clean.run()
  assert.deepEqual(clean.steers, [])
  const silent = fakeHost({ text: () => "Looks fine to me." })
  await silent.run()
  assert.deepEqual(silent.steers, [modeNotices.noFindings])
  assert.deepEqual(checkFindings(bad.root, parseFindings("- [high] a.js:3: ok")).valid.length, 1)
})

test("HXT-VER-04: Test scope lists the changed files outside test paths, once", async () => {
  const t = fakeHost({
    policy: () => ({ mode: "test", verify: "required", contract: "test-scope" }),
    tree: async () => ({ fingerprint: "after", changed: ["tests/date.test.js", "src/date.js", "old.js"] }),
    start: () => ({ fingerprint: "before", changed: ["old.js"] }),
  })
  const hook = modeEndHook(t.host)
  await hook({ agent: t.a, turn: 1 })
  await hook({ agent: t.a, turn: 1 })
  assert.equal(t.steers.length, 1)
  assert.match(t.steers[0], /src\/date\.js/)
  assert.doesNotMatch(t.steers[0], /tests\/date|old\.js/)
  assert.ok(inScope("src/a.test.ts", ["*.test.ts"]))
})

test("HXT-VER-05: Refactor: a failing baseline, a changed test or a removed export is said", async () => {
  const base = { policy: () => ({ mode: "refactor", verify: "required", contract: "baseline" }), tree: async () => ({ fingerprint: "after", changed: ["a.js", "tests/a.test.js"] }), start: () => ({ fingerprint: "before", changed: [] }) }
  const t = fakeHost({ ...base, baseline: () => ({ status: "fail", output: "was red" }), headText: async (_root, rel) => (rel === "a.js" ? "export function a() {}\nexport function gone() {}\n" : null) })
  await t.run()
  assert.equal(t.steers.length, 1)
  for (const said of [/was red/, /tests\/a\.test\.js/, /a\.js: gone/]) assert.match(t.steers[0], said)
  // Green baseline, only the code changed, exports kept: nothing to say
  const ok = fakeHost({ ...base, tree: async () => ({ fingerprint: "after", changed: ["a.js"] }), baseline: () => ({ status: "pass" }), headText: async () => "export function a() {}\n" })
  await ok.run()
  assert.deepEqual(ok.steers, [])
})

test("HXT-VER-06: verify-at-end gives only the six modes that may write `required`", () => {
  const env = { KRIYA_WORK_MODES: "on", KRIYA_VERIFY_AT_END: "on" }
  for (const name of WORK_NAMES) {
    const a = agent()
    chooseWork(a, name, env)
    workForMessage(a, "go", env)
    assert.deepEqual(workPolicy(a, env), WORK_MODES[name].readOnly ? undefined : { mode: name, verify: "required", contract: "none" }, name)
    assert.equal(workPolicy(a, { KRIYA_WORK_MODES: "on" }), undefined)
    _resetWork(a)
  }
  // Design's plan contract: the seven sections
  assert.deepEqual(missingSections(PLAN_SECTIONS.map((s) => `## ${s}\nx`).join("\n")), [])
  assert.deepEqual(missingSections("## Goal\nx"), PLAN_SECTIONS.slice(1))
})

// The real pinned DSH with a scripted model
const REPO = { "package.json": JSON.stringify({ name: "hx3", scripts: { test: "node -e 0" } }), "a.js": "export function a() {}\nconst x = 1\n" }
const reviewer = (answer) => (body) => {
  if (!body.tools?.length) return { content: "Spike check" }
  return body.messages.some((m) => m.role === "tool") ? { content: answer } : { toolCall: { name: "read", args: { file_path: "a.js" } } }
}

test("HXT-SIL-modes3: on with work modes, a Review run records the engine and its turn-end verdict; off, nothing", { timeout: 240000 }, async () => {
  const on = await switchedRun("modes3", { chat: reviewer("- [low] a.js:2: unused constant; evidence: x is never read; fix: remove it"), files: REPO, args: ["--work", "review"], env: { KRIYA_LOOP: "on" } })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-1500))
  assert.ok(on.engines.some((e) => e.engine === "modes3" && e.mode === "review"), JSON.stringify(on.events.map((e) => e.kind)))
  const end = on.events.find((e) => e.kind === "turn-end")
  assert.equal(end?.mode, "review")
  assert.equal(end.findings, 1)
  assert.equal(end.invalid, 0)
  // On without work modes: says why, once
  const inert = await switchedRun("modes3", { chat: reviewer("Done."), files: REPO, env: { KRIYA_LOOP: "on", KRIYA_WORK_MODES: "off" } })
  assert.equal(inert.run.code, 0, inert.run.stderr.slice(-1500))
  assert.equal(inert.skips.filter((s) => s.engine === "modes3").length, 1)
})

test("HXT-SIL-verify-at-end: a Quick run that changed a file gets a code-run check recorded", { timeout: 240000 }, async () => {
  const chat = (body) => {
    if (!body.tools?.length) return { content: "Spike check" }
    const tools = body.messages.filter((m) => m.role === "tool").length
    if (tools === 0) return { toolCall: { name: "write", args: { file_path: "b.js", content: "export const b = 1\n" } } }
    return { content: "Wrote b.js." }
  }
  const on = await switchedRun("verify-at-end", { chat, files: REPO, args: ["--work", "quick"], env: { KRIYA_LOOP: "on" } })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-1500))
  assert.ok(on.engines.some((e) => e.engine === "verify-at-end" && e.verify === "required"), JSON.stringify(on.events.map((e) => e.kind)))
  const end = on.events.find((e) => e.kind === "turn-end")
  assert.equal(end?.changed, true)
  assert.ok(["pass", "passed earlier", "not checked", "fail", "blocked"].includes(end.check), end.check)
})

// Scripted real-DSH run of every new mode: the mode is applied and its policy recorded
for (const mode of CATALOG_NAMES) {
  test(`HX3 scripted run: --work ${mode}`, { timeout: 240000 }, async () => {
    const answer = { design: PLAN_SECTIONS.map((s) => `## ${s}\nx`).join("\n"), review: "No findings.", security: "No findings.", learn: "a() is defined at a.js:1." }[mode] ?? "Done."
    const r = await switchedRun("modes3", { chat: reviewer(answer), files: REPO, args: ["--work", mode], env: { KRIYA_LOOP: "on" } })
    assert.equal(r.run.code, 0, r.run.stderr.slice(-1500))
    const end = r.events.find((e) => e.kind === "turn-end")
    assert.equal(end?.mode, mode)
    assert.equal(end.verify, MODE_CATALOG[mode].verify)
    assert.equal(end.problems, 0, JSON.stringify(end))
  })
}

// HXT-REG-03: with modes3 on, the six old modes' first two requests are 2.6.0's
for (const name of ["quick", "boost", "investigate"]) {
  test(`HXT-REG-03: ${name} with modes3 on equals 2.6.0`, { timeout: 240000 }, async () => {
    // Windows uses pwsh rather than macOS's bash snapshot: verify modes3 on equals modes3 off verbatim
    const want = process.platform === "win32" ? await snapshot(name) : JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "hx", "snapshots", `${name}.json`), "utf8"))
    assert.deepEqual(await snapshot(name, { KRIYA_MODES3: "on" }), want)
  })
}
