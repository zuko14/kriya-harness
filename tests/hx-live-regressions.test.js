import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply as applyBudget } from "../plugins/budget/index.js"
import { freshen } from "../plugins/fs-freshness/index.js"
import { presentStep as kriyaStepText, recheckHook, recordBase, shipGuard, unrunCommands, verifyTool } from "../plugins/loop/index.js"
import { blindReviewer, notice, WHOLE_ANSWER } from "../src/blind-review.js"
import { unrunCommand } from "../src/commands.js"
import { spikeRun } from "./fixtures/hx/spike.js"
import { repairArguments, repairingStream } from "../src/local-stream.js"
import { MAX_PLANS, runStep, savePlan, stepLabel, testsFolders, validatePlan } from "../src/loop.js"
import { bindPlan, saveMilestones, syncMilestones } from "../src/milestones.js"
import { tierFor } from "../src/orchestra.js"
import { DECLINED, HELPER, outwardGuard, sendsOut } from "../src/outward.js"
import { pickWork3 } from "../src/mode-catalog.js"
import { mayRun } from "../src/my-mcp.js"
import { checkPremortem, sentinel } from "../src/sentinel.js"
import { canonicalPath, projectRoot } from "../src/skill-switches.js"
import { parseFailures } from "../src/test-shape.js"
import { repairHook } from "../src/tool-repair.js"
import { confirmCheck, currentVerdict, readProgress, verdict, verifyStep, writeProgress } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// Bugs found by running free models through Kriya Harness (Kriya-Tavi docs/kriya-harness/live-tests/failures.md),
// each kept fixed here without a model.

test("LIVE-01: a failure the model named itself is settled by a later pass of the whole check under another name", () => {
  const run = (step, status, extra = {}) => ({ step, status, ...extra })
  const of = (runs, plan) => verdict({ runs, ...(plan && { plan: { steps: plan.map((title) => ({ title })) } }) }).status
  assert.equal(of([run("see what fails", "fail"), run("check the fix", "pass")]), "verified")
  // Order matters, and a pass that didn't run the whole check settles nothing
  assert.equal(of([run("check the fix", "pass"), run("one more look", "fail")]), "failed")
  assert.equal(of([run("a", "fail"), run("b", "pass", { scope: "targeted" })]), "failed")
  assert.equal(of([run("a", "fail"), run("b", "pass", { red: true })]), "failed")
  // Blocked stays blocked
  assert.equal(of([...Array(4).fill(run("a", "fail")), run("b", "pass")]), "blocked")
  // The step is still shown as it went
  const { steps } = verdict({ runs: [run("a", "fail"), run("b", "pass")] })
  assert.deepEqual(steps.map((s) => [s.step, s.status, s.settled]), [["a", "fail", true], ["b", "pass", undefined]])
})

test("LIVE-02: a check found from the repository's top runs there, also in a session opened in a package folder", async () => {
  const root = canonicalPath(mkdtempSync(join(tmpdir(), "live02-")))
  const saved = { home: process.env.KRIYA_HOME, auto: process.env.KRIYA_AUTO_CHECK }
  process.env.KRIYA_HOME = join(root, "home")
  process.env.KRIYA_AUTO_CHECK = "on"
  try {
    const repo = join(root, "repo")
    const ui = join(repo, "packages", "ui")
    mkdirSync(join(repo, ".git"), { recursive: true })
    mkdirSync(ui, { recursive: true })
    writeFileSync(join(ui, "package.json"), '{"scripts":{"test":"node --test"}}')
    const ran = []
    const run = async (command, limits) => (ran.push([command, limits?.workdir ?? ui]), { exitCode: 0, timedOut: false, output: "" })
    const once = (cwd) => verifyStep({ cwd, sessionId: "s1", run, tree: async () => undefined })
    assert.equal((await once(ui)).status, "pass")
    assert.deepEqual(ran.pop(), ["cd packages/ui && npm test", repo])
    // Picked by the person from Kriya's suggestions: the same
    confirmCheck(ui, "cd packages/ui && npm test")
    await once(ui)
    assert.deepEqual(ran.pop(), ["cd packages/ui && npm test", repo])
    // Typed by the person: in the session's folder, as before
    confirmCheck(ui, "npm test")
    await once(ui)
    assert.deepEqual(ran.pop(), ["npm test", ui])
  } finally {
    for (const [k, v] of [["KRIYA_HOME", saved.home], ["KRIYA_AUTO_CHECK", saved.auto]]) v === undefined ? delete process.env[k] : (process.env[k] = v)
    rmSync(root, { recursive: true, force: true })
  }
})

test("LIVE-03: Standalone takes a Kriya mode by name, as its switches already do; --no-modes3 still refuses", () => {
  const home = mkdtempSync(join(tmpdir(), "live03-"))
  try {
    const run = (...args) => spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "kriya.js"), "run", ...args], { encoding: "utf8", env: { ...process.env, KRIYA_HOME: home, HOME: home, DSH_AGENTS_HOME: home } }).stderr
    // No job given, so nothing starts: only the options are read
    assert.doesNotMatch(run("--standalone", "--work", "review"), /add --modes3/)
    assert.match(run("--standalone", "--no-modes3", "--work", "review"), /add --modes3/)
    assert.match(run("--standalone", "--work", "nonsense"), /--work takes one of/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("LIVE-04: a turn stopped at its limit says why on stderr", async (t) => {
  const saved = process.env.KRIYA_MAX_STEPS
  process.env.KRIYA_MAX_STEPS = "1"
  const said = []
  t.mock.method(process.stderr, "write", (text) => said.push(String(text)) > 0)
  try {
    const hooks = {}
    applyBudget({ logger: () => ({ warn() {} }), on: (name, fn) => (hooks[name] = fn) })
    const step = () => hooks["agent/pre-step"]({ agent, turn: 1 }, async () => ({ kind: "enter", messages: [] }))
    const agent = {}
    assert.equal((await step()).kind, "enter")
    assert.deepEqual(said, [])
    assert.equal((await step()).kind, "reject")
    assert.match(said.join(""), /stopped at this turn's limit \(1 steps\)/)
  } finally {
    saved === undefined ? delete process.env.KRIYA_MAX_STEPS : (process.env.KRIYA_MAX_STEPS = saved)
  }
})

test("LIVE-05: signed out, kriya automations tick runs under Standalone's default; turned off stays off", () => {
  const home = mkdtempSync(join(tmpdir(), "live05-"))
  try {
    const run = (env) => {
      const { KRIYA_AUTOMATIONS: _a, KRIYA_STANDALONE: _s, KRIYA_AGENT_SHELL: _g, ...rest } = process.env
      return spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "kriya.js"), "automations", "tick"], { encoding: "utf8", env: { ...rest, KRIYA_HOME: home, HOME: home, ...env } }).stdout
    }
    assert.match(run({}), /Nothing was due/)
    assert.match(run({ KRIYA_AUTOMATIONS: "off" }), /Nothing ran: off/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("LIVE-06: a test file that couldn't load keeps its real error and its own place in the shortened output", () => {
  const output = [
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/p/src/gone.js' imported from /p/test/b.test.js",
    "    at finalizeResolution (node:internal/modules/esm/resolve:272:11)",
    "✖ test/b.test.js (32.2ms)",
    "file:///p/test/a.test.js:2",
    "SyntaxError: Unexpected token '='",
    "✖ test/a.test.js (30.1ms)",
    "✔ fine (0.3ms)",
    "ℹ pass 1",
    "ℹ fail 2",
    "",
    "✖ failing tests:",
    "",
    "test at test/b.test.js:1:1",
    "✖ test/b.test.js (32.2ms)",
    "  'test failed'",
    "",
    "test at test/a.test.js:1:1",
    "✖ test/a.test.js (30.1ms)",
    "  'test failed'",
  ].join("\n")
  const { failures } = parseFailures("node", output)
  assert.deepEqual(failures, [
    { name: "test/b.test.js", assertion: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/p/src/gone.js' imported from /p/test/b.test.js", at: "test/b.test.js:1" },
    { name: "test/a.test.js", assertion: "SyntaxError: Unexpected token '='", at: "test/a.test.js:1" },
  ])
})

test("LIVE-07: signed out, the management commands follow Standalone's defaults, and a switch may stand before a command", () => {
  const home = mkdtempSync(join(tmpdir(), "live07-"))
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_")))
    const run = (args, extra = {}) => {
      const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "kriya.js"), ...args], { encoding: "utf8", env: { ...env, KRIYA_HOME: home, HOME: home, DSH_AGENTS_HOME: home, ...extra } })
      return r.stdout + r.stderr
    }
    assert.match(run(["mcp", "catalog"]), /huggingface/)
    assert.match(run(["hooks"]), /Hooks \(on\)/)
    // The person's own choice still wins
    assert.match(run(["mcp", "catalog"], { KRIYA_MCP_OAUTH: "off" }), /needs mcp-oauth/)
    assert.match(run(["--no-hooks", "hooks"]), /Hooks \(off/)
    // Signed in, nothing turns on by itself; the switch their message names now works
    writeFileSync(join(home, "device.json"), JSON.stringify({ url: "https://kriya.invalid", token: "krh_test", deviceId: "d1" }), { mode: 0o600 })
    assert.match(run(["hooks"]), /Hooks \(off/)
    assert.match(run(["mcp", "catalog"]), /needs mcp-oauth/)
    assert.match(run(["--mcp-oauth", "mcp", "catalog"]), /huggingface/)
    assert.match(run(["--nonsense", "mcp", "catalog"]), /Unknown option/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("LIVE-08: a read-only tool whose words changed asks first (HXC-08 has the rest)", async () => {
  const server = { id: "x", trust: "ask" }
  const tool = { name: "look", annotations: { readOnlyHint: true } }
  let asked = 0
  const ask = async () => (asked++, true)
  assert.equal(await mayRun({ server, tool, ask }), true)
  assert.equal(asked, 0)
  assert.equal(await mayRun({ server, tool, ask, changed: { why: "changed", readOnly: true } }), true)
  assert.equal(asked, 1)
})

test("LIVE-09: a connector's tool called before tool_search loaded it is loaded, and the call still doesn't run", async () => {
  const loaded = []
  const load = (name) => (name === "mcp__shop__find_order" ? (loaded.push(name), { type: "object", properties: { number: { type: "number" } } }) : undefined)
  const call = (name, names) => repairHook({ root: async () => undefined, schema: () => undefined, names: () => names, load })({ agent: {}, name, arguments: { order_id: "42" } }, { isError: true, content: [{ type: "text", text: `unknown tool "${name}"` }] }, async () => ({ kind: "accept", content: [] }))
  const text = JSON.stringify(await call("mcp__shop__find_order", ["read", "tool_search"]))
  assert.match(text, /wasn't loaded yet, so nothing ran.*call it again.*number/)
  // An agent that may not search gets nothing loaded; a name nobody offers stays an unknown tool
  assert.doesNotMatch(JSON.stringify(await call("mcp__shop__find_order", ["read"])), /loaded/)
  assert.doesNotMatch(JSON.stringify(await call("mcp__nope__x", ["read", "tool_search"])), /loaded/)
  assert.deepEqual(loaded, ["mcp__shop__find_order"])
})

test("LIVE-10: acting on a numbered pull request isn't a review; asking for one still is", () => {
  for (const text of ["Post this exact comment on pull request 7 of octo-org/app: thanks", "Now merge pull request 7 with gh_pr_write.", "Please reply on PR #12 that it's fixed", "close pr 3"]) assert.notEqual(pickWork3(text), "review", text)
  for (const text of ["Review PR #12", "Post a review of pull request 7", "Look over PR 7 before I merge it", "PR #12: anything wrong with it?"]) assert.equal(pickWork3(text), "review", text)
})

test("LIVE-11: every note Kriya adds after an answer asks for the whole answer again", async () => {
  assert.ok(notice([{ where: "a.js:1", fix: "x" }], false).endsWith(WHOLE_ANSWER))
  const said = []
  await recheckHook({ cwd: async () => "/p", verdict: async () => ({ stale: true }) })({ agent: { id: "a", steer: (m) => said.push(m.content[0].text) }, turn: 1 })
  assert.ok(said[0].endsWith(WHOLE_ANSWER))
})

// Not a bug: the one plugin the coverage table (live-tests/coverage.md) found without an offline test
test("COV-01: fs-freshness forgives a moved ctime alone; any change of content is still refused", async () => {
  const stat = (version) => freshen({ stat: async () => (version ? { version } : undefined) })
  const read = "1:42:120:1000:2000"
  const decide = async (now, intent = { kind: "replace", version: read }) => stat(now)("a.txt", {}, async () => intent)
  assert.deepEqual(await decide("1:42:120:1000:9999"), { kind: "replace", version: "1:42:120:1000:9999" })
  for (const changed of ["1:42:121:1000:9999", "1:42:120:1001:9999", "1:43:120:1000:9999"]) assert.equal((await decide(changed)).version, read, changed)
  assert.equal((await decide(undefined)).version, read, "a deleted file")
  const none = { kind: "create" }
  assert.equal(await decide("1:42:120:1000:9999", none), none, "nothing read before: DSH's own decision")
})

test("LIVE-12: the blind reviewer is told which writes were refused, and that it can't see the answer", async () => {
  let prompt
  const agent = { id: "a" }
  const r = blindReviewer({ wanted: () => true, cwd: async () => "/p", snapshot: async () => "t2", changes: async () => ["a.js", "b.js"].map((path) => ({ path, diff: "+x" })), verdict: async () => ({}), words: () => ["Write a.js, b.js and locked/c.js"], keep: () => {}, steer: () => {}, ask: async (_a, p) => ((prompt = p), []) })
  r.begin(agent)
  r.saved(agent, "t1")
  const write = (file_path, isError) => r.saw({ agent, name: "write", arguments: { file_path } }, { isError, content: [{ type: "text", text: isError ? "files in locked/ are frozen" : "ok" }] })
  r.saw({ agent, name: "kriya_verify" }, { value: { status: "verified" } })
  write("locked/c.js", true)
  await r.stopping({ agent })
  assert.match(prompt, /kriya_verify: verified\n/, "a refused write changes nothing, so an earlier check still counts")
  assert.match(prompt, /write locked\/c\.js: refused, so it isn't in the change[\s\S]*files in locked\/ are frozen/)
  assert.match(prompt, /You don't see what the person was told/)
})

test("LIVE-13: a pass that holds only with changed tests stays a failure, and says what to do when the person asked for the change", () => {
  const { output } = verifyTool({ cwd: async () => "/p", run: async () => ({}) })
  const [{ text }] = output.render({}, { status: "fail", step: "all", command: "npm test", exitCode: 1, attemptsLeft: 3, failure: "tests changed", weakened: ["test/a.test.js"], output: "…" })
  assert.match(text, /fails: .*Did the person ask.*If not, put them back and fix the code, not the tests\. If so, .*don't run it again and don't bend the code.*once they commit the changed tests/s)
})

test("LIVE-14: a command that arrives as text is said not to have run; other text and switched-off commands pass untouched", async () => {
  const on = { KRIYA_CLEAR_COMMAND: "on", KRIYA_SIDE: "on", KRIYA_WORK_MODES: "on" }
  assert.match(unrunCommand("/clear", on), /did not run: nothing was cleared.*never that it worked/)
  assert.match(unrunCommand("/btw what is 2+2?", on), /did not run/)
  assert.match(unrunCommand("/review my branch", on), /--work review/)
  for (const text of ["/clearly not", "see /clear", "/usr/bin/env", "/constructor x", "", undefined]) assert.equal(unrunCommand(text, on), undefined, String(text))
  assert.equal(unrunCommand("/clear", {}), undefined)
  const before = process.env.KRIYA_CLEAR_COMMAND
  process.env.KRIYA_CLEAR_COMMAND = "on"
  try {
    const message = (kind, text) => ({ role: "user", source: { kind }, content: [{ type: "text", text }] })
    const enter = (...messages) => unrunCommands({}, async () => ({ kind: "enter", messages }))
    const { messages } = await enter(message("user", "/clear"))
    assert.deepEqual(messages.map((m) => m.source.kind), ["user", "kriya-loop"])
    assert.equal((await enter(message("kriya-hooks", "/clear"))).messages.length, 1, "only the person's own words are commands")
  } finally {
    if (before === undefined) delete process.env.KRIYA_CLEAR_COMMAND
    else process.env.KRIYA_CLEAR_COMMAND = before
  }
})

test("LIVE-15: a request to build or fix something is never an audit; asking for a review or a check still is", () => {
  const audits = ["review", "security"]
  for (const text of [
    "Use kriya_plan with exactly these steps.\n1. role database: write migrations/2.sql with row level security by tenant\n2. role data: write pipeline.py",
    "Add row level security to the visits table", "Fix the SQL injection in src/login.js", "Implement CSRF protection for the form", "Please add security headers",
    "Fix the vulnerability npm audit found", "Harden the upload endpoint against path traversal", "Build a page that shows customer reviews", "Create a page of reviews",
    "Create an API route that lists product reviews", "Add a code review checklist to CONTRIBUTING.md", "Review PR 12 and fix what you find", "Check the API for SQL injection, then patch it",
  ]) assert.ok(!audits.includes(pickWork3(text)), `${text} → ${pickWork3(text)}`)
  for (const [text, mode] of [
    ["I changed the retry logic, can you review it?", "review"], ["Review my branch and write a summary", "review"], ["Review the diff and make sure it's right", "review"],
    ["Write a security review of the webhook receiver", "security"], ["Is it safe to add this cookie?", "security"], ["Audit src/login.js for injection. Don't change anything.", "security"],
  ]) assert.equal(pickWork3(text), mode, text)
})

test("LIVE-21: an agent that commits its own changed test isn't verified by it; the person's next message makes that commit count", { timeout: 300_000 }, async () => {
  const dir = canonicalPath(mkdtempSync(join(tmpdir(), "live21-")))
  const git = (...args) => spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8" })
  writeFileSync(join(dir, "package.json"), '{"type":"module","scripts":{"test":"node a.test.js"}}')
  writeFileSync(join(dir, "a.js"), "export const a = () => 2\n")
  const expecting = (n) => `import assert from "node:assert"\nimport { a } from "./a.js"\nassert.equal(a(), ${n})\n`
  writeFileSync(join(dir, "a.test.js"), expecting(1))
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("add", ".")
  git("commit", "-qm", "start")
  const calls = [
    { name: "read", args: { file_path: join(dir, "a.test.js") } },
    { name: "write", args: { file_path: join(dir, "a.test.js"), content: expecting(2) } },
    { name: "kriya_verify", args: { step: "one" } },
    { name: process.platform === "win32" ? "pwsh" : "bash", args: { command: "git -c user.email=t@example.com -c user.name=T commit -qam mine", description: "Commit" } },
    { name: "kriya_verify", args: { step: "two" } },
  ]
  let at = 0
  const { run, chats } = await spikeRun({
    dir,
    // Who committed is the subject here, not the sandbox; git inside DSH's Windows sandbox (low integrity) is unproven
    mode: "full",
    job: "Make the test pass",
    args: ["--loop", "--loop-v2"],
    // The shell filters GIT_CONFIG_KEY_n, so isolate the fixture from the host count too.
    env: { KRIYA_AUTO_CHECK: "on", GIT_CONFIG_COUNT: "0" },
    chat: (body) => (!body.tools?.length ? { content: "Title" } : at < calls.length ? { toolCall: calls[at++] } : { content: "Done." }),
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.match(git("log", "--oneline").stdout, /mine/, "the agent did commit")
  const results = chats.at(-1).body.messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
  assert.match(results[2], /passes only with changed tests/)
  assert.match(results[4], /passes only with changed tests.*a\.test\.js/s, "its own commit doesn't settle it")
  // The person has written since that commit: it's the starting point now
  const saved = process.env.KRIYA_AUTO_CHECK
  process.env.KRIYA_AUTO_CHECK = "on"
  try {
    const check = (since) => verifyStep({ cwd: dir, sessionId: "s21", v2: {}, since, run: async (command, { workdir = dir } = {}) => { const r = spawnSync(command, { cwd: workdir, shell: true, encoding: "utf8" }); return { exitCode: r.status, timedOut: false, output: r.stderr } } })
    assert.equal((await check(git("rev-parse", "HEAD~1").stdout.trim())).status, "fail")
    assert.equal((await check(git("rev-parse", "HEAD").stdout.trim())).status, "pass")
    // Work the agent was asked to commit, and checked: still verified when asked again, not stale
    writeFileSync(join(dir, "b.js"), "export const b = 1\n")
    const since = git("rev-parse", "HEAD").stdout.trim()
    git("add", ".")
    git("commit", "-qm", "as asked")
    assert.equal((await check(since)).verdict, "verified")
    assert.equal((await currentVerdict(dir, "s21")).status, "verified")
  } finally {
    saved === undefined ? delete process.env.KRIYA_AUTO_CHECK : (process.env.KRIYA_AUTO_CHECK = saved)
  }
})

test("LIVE-22: a script that scores a model on an amount may use floats; money code may not", () => {
  const rules = (rel, after) => sentinel([{ rel, before: "", after }]).map((f) => f.rule)
  // As a live run wrote it, and with a library
  assert.deepEqual(rules("split.py", "train_amounts.append(float(row['amount']))\nbaseline_mae = sum(abs(a - p) for a in test) / len(test)\n"), [])
  assert.deepEqual(rules("train.py", "from sklearn.linear_model import Ridge\nprice = float(row['price'])\n"), [])
  assert.deepEqual(rules("bill.py", "total = float(row['amount']) * 1.18\n"), ["financial precision"])
  assert.deepEqual(rules("bill.py", "# compared with the baseline of the last training week\nfee = amount * 0.02\n"), ["financial precision"])
  // The other rules still read such a file
  assert.deepEqual(rules("train.py", "from sklearn import svm\ndb.execute(f\"select {x}\")\n"), ["sql injection"])
})

test("LIVE-24: a call that arrived empty says so, and what to do instead of sending it again", async () => {
  const say = async (name, args, failure) => {
    const hook = repairHook({ root: async () => "/p", names: () => ["edit", "kriya_verify"], schema: () => ({ parameters: { properties: { file_path: {}, old_string: {}, new_string: {} } } }) })
    const decision = await hook({ name, arguments: args, agent: {} }, { isError: true, content: [{ type: "text", text: failure }] }, async () => ({ kind: "accept" }))
    return decision.content?.[0]?.text ?? ""
  }
  const missing = 'Error: invalid arguments: missing required property "file_path"; missing required property "old_string"'
  const text = await say("edit", {}, missing)
  assert.match(text, /arrived with no arguments.*wasn't complete JSON.*only `file_path`, `old_string`\..*don't repeat it: change the file another way/s)
  // Some arguments came through, or another failure: the tool's own words are enough
  assert.doesNotMatch(await say("edit", { file_path: "a.js" }, 'Error: invalid arguments: missing required property "old_string"'), /no arguments/)
  assert.doesNotMatch(await say("edit", {}, "Error: something else"), /no arguments/)
})

test("LIVE-25: a covered_by with a sentence after the file still names the file, and one with no file is refused at once", () => {
  const record = (...covers) =>
    checkPremortem({ failures: covers.map((covered_by, i) => ({ what: `it crashes in way number ${i}`, covered_by })), blast_radius: ["the invoice page and its export"], negatives: ["a null total or an empty cart"] }, 3)
  const named = (...covers) => record(...covers).premortem?.failures.map((f) => f.coveredBy)
  assert.deepEqual(named("test/expiry.test.js mocks Date.now so cases are deterministic", "infra/main.tf (all four flags true; checked by reading the file)"), ["test/expiry.test.js", "infra/main.tf"])
  assert.deepEqual(named("tests/test_a.py::test_null", "a new case in `my tests/b.test.js`, run by npm test"), ["tests/test_a.py", "my tests/b.test.js"])
  assert.deepEqual(named("Date.now is mocked in test/a.test.js.", "test/a.test.js:12"), ["test/a.test.js", "test/a.test.js"])
  assert.deepEqual(named("`npm test` runs test/ok.test.js", "`tests/a.test.js`"), ["test/ok.test.js", "tests/a.test.js"])
  // Only a path: kept as written
  assert.deepEqual(named("tests/a.test.js", ".github/workflows/ci.yml"), ["tests/a.test.js", ".github/workflows/ci.yml"])
  for (const no of ["the unit tests for this step", "`npm test` locally", "`terraform validate`, if it is installed"]) assert.match(record("tests/a.test.js", no).problem, /needs covered_by, the path of the test file/, no)
})

test("LIVE-28: a refused pre-mortem names everything that is missing and what was sent; swallowed fields are named", async () => {
  const problem = (premortem) => checkPremortem(premortem, 3).problem
  // What the live agent sent six times: two of the three parts
  const partial = problem({ blast_radius: ["the invoice page and its export"], negatives: ["a null total or an empty cart"] })
  assert.match(partial, /premortem\.failures: at least 2 .*\(you sent none\).*Its shape: \{"failures": \[\{"what"/)
  assert.doesNotMatch(partial, /premortem\.(blast_radius|negatives)/)
  assert.match(problem({ failures: [{ covered_by: "a.test.js" }, { covered_by: "b.test.js" }] }), /2 of the 2 you sent have no `what`.*premortem\.blast_radius.*premortem\.negatives/)
  assert.match(problem(undefined), /premortem\.failures.*premortem\.blast_radius.*premortem\.negatives/)

  const hook = repairHook({ root: async () => "/p", names: () => ["kriya_plan"], schema: () => undefined })
  const goal = 'Add it.</arg_value><arg_key>kind</arg_key>\t"feature_dag"</arg_value><arg_key>premortem</arg_key>\t{"failures": []}'
  const { content } = await hook({ name: "kriya_plan", arguments: { goal, steps: [] }, agent: {} }, { isError: true, content: [{ type: "text", text: partial }] }, async () => ({ kind: "accept" }))
  assert.match(content[0].text, /`kind`, `premortem` arrived as text inside `goal`.*each of those as its own field/s)
})

test("LIVE-29: in Ship, every way to open a pull request waits for the release check; comments and other modes don't", async () => {
  const guard = (mode, records) => shipGuard({ mode: () => mode, cwd: async () => import.meta.dirname, head: async () => "abc", state: () => ({ records }) })
  const ways = [["pr_create", { title: "t" }], ["gh_pr_write", { action: "create_draft_pr" }], ["bash", { command: "gh pr create --draft" }], ["pwsh", { command: "gh.exe pr create --draft" }], ["pwsh", { command: '& "C:\\Program Files\\GitHub CLI\\gh.exe" pr create' }]]
  for (const [name, args] of ways) {
    const exec = { name, agent: { id: "a" }, arguments: args }
    await assert.rejects(() => guard("ship", [])(exec, async () => "opened"), /release_check first/, name)
    await assert.rejects(() => guard("ship", [{ kind: "ready", commit: "older", ready: true }])(exec, async () => "opened"), /release_check first/, name)
    assert.equal(await guard("ship", [{ kind: "ready", commit: "abc", ready: true }])(exec, async () => "opened"), "opened", name)
    assert.equal(await guard("quick", [])(exec, async () => "opened"), "opened", name)
  }
  for (const [name, args] of [["gh_pr_write", { action: "post_pr_comment" }], ["bash", { command: "gh pr view 7" }]]) assert.equal(await guard("ship", [])({ name, agent: { id: "a" }, arguments: args }, async () => "ran"), "ran")
})

const gitProject = () => {
  const dir = canonicalPath(mkdtempSync(join(tmpdir(), "kriya-live-plan-")))
  const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd: dir })
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("commit", "-q", "--allow-empty", "-m", "start")
  return dir
}
const PLAN = (goal, title) => ({ goal, steps: [{ title, done_when: "the check passes", files: ["src/a.js"] }] })
const ranAll = (root, id, status = "pass") => {
  const progress = readProgress(root, id)
  writeProgress(root, id, { ...progress, runs: progress.plan.steps.map((_, i) => ({ step: stepLabel(progress.plan, i + 1), status, at: new Date().toISOString(), ...(status !== "pass" && { stalled: true }) })) })
}

test("LIVE-30: a milestone is done when its plan passes, also after the repository tools add the base commit to that plan", async () => {
  freshHome()
  const root = projectRoot(gitProject())
  await saveMilestones(root, [{ title: "one", done_when: "x" }, { title: "two", done_when: "y" }])
  savePlan(root, "s-ms", PLAN("first", "build one"))
  await bindPlan(root, "s-ms")
  assert.match(await recordBase(root, "s-ms"), /^[0-9a-f]{40}$/)
  confirmCheck(root, "npm test")
  const step = stepLabel(readProgress(root, "s-ms").plan, 1)
  await verifyStep({ cwd: root, sessionId: "s-ms", step, run: async () => ({ exitCode: 0, output: "", timedOut: false }) })
  assert.deepEqual((await syncMilestones(root, "s-ms")).milestones.map((m) => m.status), ["done", "todo"])
  assert.equal((await syncMilestones(root, "s-ms")).milestones[0].proof.runId, readProgress(root, "s-ms").runs.at(-1).runId)
  // Another plan is still another plan
  savePlan(root, "s-ms", PLAN("second", "build two"))
  ranAll(root, "s-ms")
  assert.deepEqual((await syncMilestones(root, "s-ms")).milestones.map((m) => m.status), ["done", "todo"])
})

test("LIVE-31: finished plans don't use up a session's plans; blocked ones still do", () => {
  freshHome()
  const root = projectRoot(gitProject())
  for (let i = 0; i < 2 * MAX_PLANS; i++) {
    savePlan(root, "s-long", PLAN(`part ${i}`, `part ${i}`))
    ranAll(root, "s-long")
  }
  for (let i = 0; i < MAX_PLANS; i++) {
    savePlan(root, "s-long", PLAN(`stuck ${i}`, `stuck ${i}`))
    ranAll(root, "s-long", "fail")
  }
  assert.throws(() => savePlan(root, "s-long", PLAN("again", "again")), /3 plans that didn't finish/)
})

test("LIVE-32: an answer cut at its length limit doesn't end a run without a word: the agent is asked once to go on, then the person is told", { timeout: 300_000 }, async () => {
  const run = (cut) => {
    let n = 0
    return spikeRun({ job: "Say hello", chat: (body) => (!body.tools?.length ? { content: "Title" } : n++ < cut ? { content: "half an ans", finish: "length" } : { content: "Hello." }) })
  }
  const once = await run(1)
  assert.equal(once.run.code, 0, once.run.stderr.slice(-600))
  assert.match(once.run.stdout, /Hello\./)
  assert.match(once.run.stderr, /cut off at its length limit, so nothing of it was used\. Asking it once/)
  assert.match(JSON.stringify(once.chats.at(-1).body.messages), /smaller step/)
  const always = await run(99)
  assert.notEqual(always.run.code, 0)
  assert.match(always.run.stderr, /cut off at its length limit again, so the work stopped here/)
  assert.equal(always.chats.filter((c) => c.body.tools?.length).length, 2, "asked again once, not for ever")
})

test("LIVE-33: fields that a provider left as markup inside another field are fields again; nothing else is touched", async () => {
  const swallowed = { goal: 'Four modules.</arg_value><arg_key>kind</arg_key>\t"feature_dag"</arg_value><arg_key>premortem</arg_key>\t{"failures": [{"what": "a", "covered_by": "t.js"}]}</arg_value><arg_key>note</arg_key><arg_value>as text', steps: [{ title: "one" }] }
  const whole = { goal: "Four modules.", steps: [{ title: "one" }], kind: "feature_dag", premortem: { failures: [{ what: "a", covered_by: "t.js" }] }, note: "as text" }
  assert.deepEqual(JSON.parse(repairArguments(JSON.stringify(swallowed))), whole)
  // The other form seen live: the closing tag twice
  assert.deepEqual(JSON.parse(repairArguments('{"goal":"g</arg_value><arg_key>premortem</arg_key></arg_key>{\\"failures\\": []}"}')), { goal: "g", premortem: { failures: [] } })

  const markup = "x</arg_value><arg_key>sandbox_permissions</arg_key><arg_value>danger-full-access"
  for (const same of [
    { file_path: "a.md", content: "x</arg_value><arg_key>file_path</arg_key>b.md" }, // a file about this very markup
    { command: `echo ${markup}` },
    { description: markup }, // never makes a call ask for more rights
    { goal: "a</arg_value><arg_key>kind</arg_key>\"bug\"", kind: "feature_dag" }, // the field arrived too: which one is meant?
    { goal: "about <arg_key> in general" },
  ]) assert.equal(repairArguments(JSON.stringify(same)), JSON.stringify(same))

  const pass = async (args) => {
    const text = JSON.stringify(args)
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: "c", choices: [{ index: 0, delta, finish_reason }] })}\n\n`
    const sent = [chunk({ tool_calls: [{ index: 0, id: "t", type: "function", function: { name: "kriya_plan", arguments: text.slice(0, 30) } }] }), chunk({ tool_calls: [{ index: 0, function: { arguments: text.slice(30) } }] }), chunk({}, "tool_calls"), "data: [DONE]\n\n"].join("")
    return { sent, got: await new Response(new Blob([sent]).stream().pipeThrough(repairingStream({ passthrough: true }))).text() }
  }
  const { got } = await pass(swallowed)
  const call = got.split("\n\n").filter((e) => e.includes('"tool_calls":[')).map((e) => JSON.parse(e.slice(6)).choices[0].delta.tool_calls[0].function.arguments).join("")
  assert.deepEqual(JSON.parse(call), whole)
  const plain = await pass(whole)
  assert.equal(plain.got, plain.sent, "a call without the markup goes on byte for byte")
})

test("LIVE-34: a worker whose provider fails before it changed anything is replaced by the lead's model at once; other cases stay as they were", async () => {
  const levels = { head: "lead", worker: "worker" }
  const step = async ({ orchestra = { ...levels, tier: (input) => tierFor({ orchestra: levels, ...input }) }, dies = () => true, tree = () => "same" } = {}) => {
    freshHome()
    const dir = projectRoot(gitProject())
    confirmCheck(dir, "npm test")
    savePlan(dir, "s", PLAN("g", "one"))
    const tiers = []
    const spawn = async (_prompt, _label, live) => (tiers.push(live.tier), dies(live.tier, tiers.length) ? { output: [], stopReason: "error" } : { output: [{ type: "text", text: "built" }] })
    const verify = (label) => verifyStep({ cwd: dir, sessionId: "s", step: label, run: async () => ({ exitCode: 0, timedOut: false, output: "" }) })
    const result = await runStep({ cwd: dir, sessionId: "s", n: 1, spawn, verify, orchestra, guard: { snapshot: async () => tree(tiers.length), restore: async () => undefined } })
    if (result.status === "pass") assert.match(readProgress(dir, "s").runs.at(-1).tree, /^[a-f0-9]{16}$/)
    return { result, tiers }
  }
  const saved = await step({ dies: (tier) => tier === "worker" })
  assert.deepEqual([saved.result.status, saved.result.attempts, saved.tiers], ["pass", 1, ["worker", "lead"]])
  assert.match(kriyaStepText(saved.result), /The worker model's provider gave an error .* so the lead's model built this step/)
  // The lead's provider is out as well: said as before, after one builder each
  const both = await step()
  assert.deepEqual([both.result.status, both.tiers], ["interrupted", ["worker", "lead"]])
  // One model for everything, a lead that never builds, a worker that had already changed files
  assert.deepEqual((await step({ orchestra: null })).tiers, [undefined])
  assert.deepEqual((await step({ orchestra: { ...levels, localLead: true, tier: () => "worker" } })).tiers, ["worker"])
  const changed = await step({ tree: (n) => `tree ${n}` })
  assert.deepEqual([changed.result.status, changed.tiers], ["pass", ["worker"]], "its files are checked, as before")
})

test("LIVE-35: an acceptance command that hands a folder to node --test is refused when the plan is made; working ones are kept", () => {
  freshHome()
  const root = projectRoot(gitProject())
  mkdirSync(join(root, "tests", "unit"), { recursive: true })
  writeFileSync(join(root, "tests", "unit", "a.test.mjs"), 'import { test } from "node:test"\ntest("a", () => {})\n')
  const runs = (...args) => spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }).status
  // The reason for the rule, on the Node this runs on: before 26.8 a folder can't pass, from there on it is searched (HXR-264)
  const [major, minor] = process.versions.node.split(".").map(Number)
  const takesFolders = major > 26 || (major === 26 && minor >= 8)
  assert.equal(testsFolders(), takesFolders)
  assert.equal(runs("--test", "tests/") === 0, takesFolders, "the reason for the rule")
  assert.equal(runs("--test"), 0, "what the message says to use")
  for (const [version, takes] of [["24.9.0", false], ["24.22.0", false], ["25.9.0", false], ["26.0.0", false], ["26.7.9", false], ["26.8.0", true], ["26.12.0", true], ["27.0.0", true], ["28.0.0-nightly2026", true]]) assert.equal(testsFolders(version), takes, version)
  let n = 0
  const planOn = (node) => (command) => savePlan(root, `s-acc-${++n}`, { ...PLAN("g", "one"), acceptance: [command] }, undefined, { strict: true, node }).acceptance
  const plan = planOn("24.9.0")
  for (const bad of ["node --test tests/", "node --test tests", 'node --test "tests/unit"', "npm run lint && node --test ./tests", "node --test --test-reporter=spec later/"]) assert.throws(() => plan(bad), /as one file, so this command fails whatever is built/, bad)
  for (const good of ["node --test", "node --test tests/unit/a.test.mjs", "node --test 'tests/**/*.test.mjs'", "node --test --test-reporter tests", "npm test -- tests/", "pytest tests/", "node --test && ls tests/"]) assert.deepEqual(plan(good), [good])
  // Where Node can run it, it isn't refused; without a version named, this Node's own answer holds
  for (const works of ["node --test tests/", "npm run lint && node --test ./tests"]) assert.deepEqual(planOn("26.8.0")(works), [works])
  if (takesFolders) assert.deepEqual(planOn(undefined)("node --test tests/"), ["node --test tests/"])
  else assert.throws(() => planOn(undefined)("node --test tests/"), /as one file/)
})

test("LIVE-36: a plan that forbids a file one of its own steps changes is refused when it is made", () => {
  const plan = (invariants, files) => validatePlan({ goal: "g", kind: "feature_dag", invariants, steps: [{ title: "a", done_when: "x", files: ["src/new.js"] }, { title: "b", done_when: "x", files }] }, { strict: true })
  assert.throws(() => plan(["src/crew.js"], ["src/crew.js"]), /src\/crew\.js is in invariants .* and in step 2's files/)
  assert.throws(() => plan(["src/*"], ["./src/crew.js"]), /in step 1's files/)
  assert.deepEqual(plan(["db/*", "src/crew.js"], ["src/crew.test.js"]).invariants, ["db/*", "src/crew.js"])
})

test("LIVE-37: a shell command that pushes or writes to GitHub is recognised, and one that only reads or talks about it isn't", () => {
  for (const out of [
    "git push", "git push -u origin kriya/a 2>&1", "git add . && git commit -m 'x' && git push", "git -C /tmp/a -c a.b=c --no-pager push origin", "GIT_SSH_COMMAND='ssh -i k' git push", "/usr/bin/git push;", "bash -c 'git push origin main'", "if true; then git push; fi",
    "git commit -m \"$(cat <<'EOF'\nfix\nEOF\n)\" && \\\n  git push",
    'gh pr create --draft --title "a" --body "b"', "gh pr merge 3 --squash", "gh -R a/b pr comment 3 --body x", "gh release create v1", "gh issue close 2", "gh workflow run ci.yml", "gh repo delete a/b --yes",
    "gh api repos/a/b/issues -f title=x", "gh api -X DELETE repos/a/b", "gh api --method=PATCH repos/a/b/pulls/3", "gh api graphql -f query='mutation { x }'",
  ]) assert.equal(sendsOut(out), true, out)
  for (const local of [
    "", undefined, "git status", "git stash push -m wip", "git commit -m 'explain git push; git push later'", 'echo "git push"', "git log --grep push", "npm run push", "# git push", "git subtree split --prefix=push", "cat > a.md <<'EOF'\ngit push\nEOF",
    "gh pr view 3 --json title", "gh pr list", "gh pr checks", "gh pr diff 3", "gh run watch", "gh pr create --help", "gh auth status", "gh api repos/a/b/pulls/3", "gh api -X GET search/issues -f q=x", "gh api graphql -f query='query { viewer { login } }'", "gh release download v1",
  ]) assert.equal(sendsOut(local), false, String(local))
  // PowerShell: a backslash is part of a path, a backtick escapes or goes on to the next line, names have any letter case
  for (const out of [
    "git push", "& git push", "Git.exe push", "C:\\Git\\cmd\\git.exe push origin main", ".\\tools\\gh.exe pr merge 3", '& "C:\\Program Files\\Git\\cmd\\git.exe" push', 'Set-Location "C:\\repo\\"; git push origin "main"', "git `\r\n  push",
    "cmd /c git push", 'cmd.exe /c "git push"', "pwsh -Command git push", 'powershell.exe -NoProfile -Command "git push"', "Invoke-Expression 'git push'", "iex 'gh pr create'", "$out = git push 2>&1", "if ($?) { git push }", "$body = @'\nIt's done\n'@\ngh pr create --body $body --title 'a'",
  ]) assert.equal(sendsOut(out, true), true, out)
  for (const local of ["git status", 'Write-Output "run `"git push`" later"', "git commit -m @'\nIt's for\ngit push\n'@", "Get-Content C:\\git\\push.md", "$env:GIT_DIR='x'; git log", "gh.exe pr view 3", 'Select-String -Path a.md -Pattern "git push"']) assert.equal(sendsOut(local, true), false, local)
})

test("LIVE-37: in Ask mode the person is asked before the shell sends anything out; a helper is refused and never asks; nothing changes where they chose not to be asked", async () => {
  const lead = { id: "lead", session: { id: "lead", header: {} } }
  const helper = { id: "h", session: { id: "h", header: { origin: "subagent", parentSession: "lead" } } }
  const lost = { id: "l", session: { id: "l", header: { origin: "subagent", parentSession: "gone" } } }
  const call = async ({ agent = lead, command = "git push", policy = "ask", answer = "allowed-once", name = "bash", field = "command", approvals = true }) => {
    const asked = []
    const approval = { effectivePolicy: (session) => (session.id === "lead" ? policy : "never"), request: async (r) => (asked.push(r.reason), answer) }
    const guard = outwardGuard({ approval: () => (approvals ? approval : undefined), agents: () => ({ get: (id) => ({ lead })[id] }) })
    return { got: await guard({ name, agent, arguments: { [field]: command } }, () => "ran"), asked }
  }
  const yes = await call({})
  assert.equal(yes.got, "ran")
  assert.match(yes.asked[0], /\ngit push$/, "the person sees the command itself")
  assert.equal((await call({ name: "terminal_send", field: "text" })).asked.length, 1, "typed into DSH's terminal")
  for (const answer of ["rejected", "cancelled", "unavailable"]) assert.deepEqual((await call({ answer })).got, { kind: "deny", reason: DECLINED }, answer)
  for (const agent of [helper, lost]) assert.deepEqual(await call({ agent }), { got: { kind: "deny", reason: HELPER }, asked: [] })
  for (const free of [{ policy: "never" }, { policy: "never", agent: helper }, { command: "git status" }, { name: "read" }, { approvals: false }]) assert.deepEqual(await call(free), { got: "ran", asked: [] })
})

test("LIVE-37: on the real DSH, in Ask mode a push from the shell needs the person's yes and a builder can't get one; in Auto it goes as before", { timeout: 300_000 }, async () => {
  const shell = process.platform === "win32" ? "pwsh" : "bash"
  // Whether the command ran is said by its second half: git's own push can't be counted on inside DSH's Windows sandbox
  const RAN = /kriya-ran/
  const push = { toolCall: { name: shell, args: { command: "git push origin HEAD:refs/heads/kriya/a; echo kriya-ran", description: "Push" } } }
  const run = async (mode, answer, viaBuilder) => {
    const dir = gitProject()
    // Inside the project, where Linux's sandbox can reach it (it gives each command its own empty /tmp), out of git's sight
    const origin = join(dir, ".git", "origin.git")
    spawnSync("git", ["init", "-q", "--bare", origin])
    spawnSync("git", ["remote", "add", "origin", origin], { cwd: dir })
    const script = viaBuilder ? [{ toolCall: { name: "kriya_plan", args: PLAN("ship it", "push") } }, { toolCall: { name: "kriya_step", args: { step: 1 } } }] : [push]
    let lead = 0
    let builder = 0
    const r = await spikeRun({
      dir, mode, answer, job: "Ship it", args: ["--repo-tools", "--loop"], env: { KRIYA_LOOP_V2: "on", GIT_CONFIG_COUNT: "0" },
      chat: (body) => {
        if (!body.tools?.length) return { content: "Title" }
        const built = JSON.stringify(body.messages).includes("Do only this step, then stop.")
        return built ? (builder++ ? { content: "Left the push to the lead." } : push) : (script[lead++] ?? { content: "Done." })
      },
    })
    const said = r.chats.flatMap((c) => c.body.messages).filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content)).join("\n")
    return { said, asked: r.asked.length, pushed: spawnSync("git", ["for-each-ref"], { cwd: origin, encoding: "utf8" }).stdout.trim(), err: r.run.stderr.slice(-600) }
  }
  const arrived = (r) => {
    assert.match(r.said, RAN, r.said + r.err)
    if (process.platform !== "win32") assert.match(r.pushed, /refs\/heads\/kriya\/a/, r.said + r.err)
  }
  const [no, yes, builder, auto, autoBuilder] = await Promise.all([run("ask", "declined"), run("ask", "approved"), run("ask", "approved", true), run("auto", "declined"), run("auto", "declined", true)])
  assert.deepEqual([no.asked, no.pushed], [1, ""], no.said)
  assert.match(no.said, /The person didn't approve it, or couldn't be asked/)
  assert.doesNotMatch(no.said, RAN)
  assert.equal(yes.asked, 1)
  arrived(yes)
  assert.deepEqual([builder.asked, builder.pushed], [0, ""], builder.said)
  assert.match(builder.said, /a helper or builder can't ask them\. It did not run/, builder.err)
  assert.doesNotMatch(builder.said, RAN)
  for (const free of [auto, autoBuilder]) {
    assert.equal(free.asked, 0)
    arrived(free)
  }
})
