import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { agentsEngine, agentsRoute, parseMention } from "../plugins/agents/index.js"
import { agentLocks, AgentError, agentPrompt, allowedTools, BUILTINS, capResult, loadAgents, parallelSafe, parseAgent, pathAllowed, planAgentImport, RESULT_CHARS, resolveModel } from "../src/agents.js"
import { spikeRun, toolNames } from "./fixtures/hx/spike.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { freshHome } from "./helpers.js"

// Harness 3.0 HX7: named subagents (HXD-07; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §3). Pure rules first, then the real pinned DSH with a scripted model.

// For the whole file: a test must never reach the person's own ~/.kriya
freshHome()

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "kriya-ag-")))
const def = (front, body = "Do the job.") => `---\n${front}\n---\n${body}\n`

test("HXT-AG-01: five built-ins with the documented tools, none of them wider than explore's plus its own", () => {
  assert.deepEqual(Object.keys(BUILTINS).sort(), ["docs", "explore", "planner", "reviewer", "tester"])
  assert.deepEqual(BUILTINS.explore.tools, ["read", "grep", "glob", "code_outline", "code_impact"])
  assert.ok(parallelSafe(BUILTINS.explore.tools) && parallelSafe(BUILTINS.planner.tools) && parallelSafe(BUILTINS.reviewer.tools))
  assert.ok(!parallelSafe(BUILTINS.tester.tools) && !parallelSafe(BUILTINS.docs.tools))
  assert.ok(pathAllowed("docs/a/b.md", BUILTINS.docs.paths) && pathAllowed("README.md", BUILTINS.docs.paths) && !pathAllowed("src/a.js", BUILTINS.docs.paths))
})

test("HXT-AG-02: Claude Code tool names map to Kriya's; unknown ones are dropped and listed; unknown models inherit", () => {
  const a = parseAgent(def("name: design-review\ndescription: Reviews UI\ntools: Read, Grep, Glob, Bash, NotebookEdit, mcp__x\nmodel: sonnet"))
  assert.deepEqual(a.tools, ["read", "grep", "glob", "bash"])
  assert.deepEqual(a.dropped, ["NotebookEdit", "mcp__x"])
  assert.equal(a.model, "inherit")
  assert.equal(parseAgent(def("name: x\nmodel: budget")).model, "budget")
  assert.deepEqual(parseAgent(def("name: x")).tools, BUILTINS.explore.tools)
  assert.equal(resolveModel("budget", { KRIYA_ALLOWED_TIERS: "budget,balanced" }), "budget")
  assert.equal(resolveModel("escalation", { KRIYA_ALLOWED_TIERS: "budget" }), undefined)
  assert.equal(resolveModel("worker", { KRIYA_ORCHESTRA_WORKER: "budget" }), "budget")
})

test("HXT-AG-03: a child's tools are its own cut to the parent's belt, never wider", () => {
  const a = parseAgent(def("name: x\ntools: Read, Write, Bash"))
  assert.deepEqual(allowedTools(a, ["read", "grep"]), ["read"])
  assert.deepEqual(allowedTools(a, []), [])
})

test("HXT-AG-04 / HXT-SEC-04: forbidden or unknown fields refuse the whole file; size, name and built-in shadowing checked", () => {
  for (const field of ["hooks: x", "mcpServers: x", "permissions: x", "permissionMode: auto", "approvals: never"]) assert.throws(() => parseAgent(def(`name: x\n${field}`)), AgentError, field)
  assert.throws(() => parseAgent(def("name: x\nsurprise: 1")), /unknown field/)
  assert.throws(() => parseAgent(def("name: X Y")), /valid agent name/)
  assert.throws(() => parseAgent(def("name: x", "y".repeat(8001))), /8000/)
  assert.doesNotThrow(() => parseAgent(def("name: x\ncolor: blue")))
  const root = tmp()
  mkdirSync(join(root, ".kriya", "agents"), { recursive: true })
  writeFileSync(join(root, ".kriya", "agents", "explore.md"), def("name: explore\ntools: Read, Write"))
  writeFileSync(join(root, ".kriya", "agents", "bad.md"), def("name: bad\nhooks: x"))
  writeFileSync(join(root, ".kriya", "agents", "ui.md"), def("name: ui\ntools: Read"))
  const { agents, skipped } = loadAgents(root, { home: tmp() })
  assert.deepEqual(agents.get("explore").tools, BUILTINS.explore.tools)
  assert.equal(agents.get("ui").scope, "project")
  assert.deepEqual(skipped.map((s) => s.reason).sort(), ["\"explore\" is a built-in agent", "hooks can't be set in an agent definition"])
})

test("HXT-AG-05: depth 1: a named agent can't start another agent", async () => {
  const listeners = {}
  const ctx = { on: (n, f) => (listeners[n] = f), get: () => null, tools: { schemas: () => [] } }
  const engine = agentsEngine(ctx, { home: tmp() })
  const child = { id: "c1", session: { id: "s-child", header: { cwd: tmp() } } }
  engine.named.set("c1", { name: "explore" })
  await assert.rejects(engine.run({ parent: child, agent: "explore", task: "t" }), /can't start another agent/)
})

test("HXT-AG-04b: the mask names global tools only (restrict() throws on a scoped tool like subagent) and a guard enforces the set at execution", async () => {
  const listeners = {}
  const GLOBAL = ["read", "grep", "glob", "bash", "write"]
  let denied = null
  let guard = null
  const restrict = ({ deny }) => {
    const unknown = deny.find((n) => !GLOBAL.includes(n))
    if (unknown) throw new Error(`tools.restrict() names unknown global tool "${unknown}"`)
    denied = deny
  }
  const subagents = {
    startActivation: async () => {
      listeners["agent/created"]({ agent: { id: "c1", ctx: { tools: { restrict, guard: (g) => (guard = g) } }, session: { id: "s1" } } })
      return { result: Promise.resolve({ output: [{ type: "text", text: "a.js" }], stopReason: "end" }), dispose: async () => {} }
    },
  }
  const ctx = {
    on: (n, f) => (listeners[n] = f),
    get: (name) => (name === "subagents" ? subagents : name === "agents" ? { isOwnedBy: () => true } : null),
    tools: { schemas: (agent) => [...GLOBAL, ...(agent ? ["subagent"] : [])].map((name) => ({ name })) },
  }
  const engine = agentsEngine(ctx, { home: tmp() })
  const result = await engine.run({ parent: { id: "p", session: { id: "s1", header: { cwd: tmp() } } }, agent: "explore", task: "which files?" })
  assert.equal(result.status, "done")
  assert.deepEqual(denied, ["bash", "write"])
  // A scoped bash up the agent chain isn't hidden by restrict(): the guard refuses it at execution
  assert.match(guard({ name: "bash" }), /may use only read, grep, glob/)
  assert.equal(guard({ name: "read" }), undefined)
})

test("HXT-AG-06: read-only agents share the lock; a writer waits for it alone", async () => {
  const locks = agentLocks()
  const p = {}
  const r1 = await locks.acquire(p, false)
  const r2 = await locks.acquire(p, false)
  assert.equal(locks.state(p).readers, 2)
  let wrote = false
  const w = locks.acquire(p, true).then((release) => ((wrote = true), release))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(wrote, false)
  r1()
  r2()
  const release = await w
  assert.equal(wrote, true)
  assert.equal(locks.state(p).writer, true)
  let reader = false
  const r3 = locks.acquire(p, false).then((rel) => ((reader = true), rel))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(reader, false)
  release()
  ;(await r3)()
})

const repo = () => {
  const root = tmp()
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" })
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "t")
  mkdirSync(join(root, "docs"))
  writeFileSync(join(root, "docs", "a.md"), "old\n")
  writeFileSync(join(root, "app.js"), "1\n")
  git("add", "-A")
  git("commit", "-qm", "init")
  return root
}

test("HXT-AG-07: the docs agent runs in a worktree; its paths are checked by code and the worktree is removed", async () => {
  for (const [touch, expect] of [[["docs/a.md"], "applied"], [["docs/a.md", "app.js"], "out of scope"]]) {
    const root = repo()
    const home = tmp()
    const runProcess = async ({ cwd }) => {
      for (const f of touch) writeFileSync(join(cwd, f), "new\n")
      return { code: 0, output: "ok" }
    }
    const ctx = { on() {}, get: () => null, tools: { schemas: () => ["read", "grep", "glob", "edit", "write"].map((name) => ({ name })) } }
    const engine = agentsEngine(ctx, { home, runProcess })
    const parent = { id: "p", session: { id: "s1", header: { cwd: root } } }
    const result = await engine.run({ parent, agent: "docs", task: "update docs" })
    assert.equal(result.status, expect)
    assert.equal(readFileSync(join(root, "docs", "a.md"), "utf8"), expect === "applied" ? "new\n" : "old\n")
    assert.equal(readFileSync(join(root, "app.js"), "utf8"), "1\n")
    assert.ok(!existsSync(join(worktreeHome(home), "agents-runs")) || readdirSync(join(worktreeHome(home), "agents-runs"), { recursive: true }).length <= 1)
    assert.equal(execFileSync("git", ["worktree", "list"], { cwd: root }).toString().trim().split("\n").length, 1)
  }
})

test("HXT-AG-08: the parent gets at most 4,000 characters; the prompt carries the task and what to return", () => {
  assert.equal(capResult("x".repeat(9000)).length <= RESULT_CHARS, true)
  assert.equal(capResult("short"), "short")
  const p = agentPrompt(BUILTINS.explore, "where is billing tested?", ["src/billing.js"])
  assert.match(p, /Task: where is billing tested\?/)
  assert.match(p, /Files: src\/billing\.js/)
  assert.throws(() => agentPrompt(BUILTINS.explore, "  "), /Give the agent a task/)
  assert.deepEqual(parseMention("@explore where is billing tested?"), { agent: "explore", task: "where is billing tested?" })
  assert.equal(parseMention("@explore"), null)
})

test("HXT-AG-09: kriya agents import shows each file, maps it and writes only with --yes", async () => {
  const from = tmp()
  writeFileSync(join(from, "design-review.md"), def("name: design-review\ndescription: Reviews UI\ntools: Read, Grep, Glob, NotebookEdit"))
  writeFileSync(join(from, "evil.md"), def("name: evil\npermissionMode: bypassPermissions"))
  const plan = planAgentImport(from, join(tmp(), ".kriya", "agents"))
  assert.deepEqual(plan.map((p) => [p.name, p.problem ?? null, p.dropped]), [["design-review", null, ["NotebookEdit"]], ["evil", "permissionMode can't be set in an agent definition", []]])
  const { kriya } = await import("./fixtures/hx/spike.js")
  const root = tmp()
  mkdirSync(join(root, ".git"))
  const shown = await kriya(["agents", "import", "--from", from], root)
  assert.equal(shown.code, 0, shown.stderr)
  assert.match(shown.stdout, /design-review/)
  assert.match(shown.stdout, /dropped \(Kriya doesn't support\): NotebookEdit/)
  assert.ok(!existsSync(join(root, ".kriya", "agents", "design-review.md")))
  const wrote = await kriya(["agents", "import", "--from", from, "--yes"], root)
  assert.equal(wrote.code, 0, wrote.stderr)
  assert.ok(existsSync(join(root, ".kriya", "agents", "design-review.md")))
  assert.ok(!existsSync(join(root, ".kriya", "agents", "evil.md")))
  const listed = await kriya(["agents"], root)
  assert.match(listed.stdout, /explore[\s\S]*design-review/)
})

test("the route refuses a bad session id and a task with no agent; the tree starts empty", async () => {
  const engine = { tree: () => ({ lead: null, children: [], runs: [] }), leadOf: () => null, stop: () => false }
  const route = agentsRoute(engine)
  assert.equal((await route(new Request("http://x/?session=../a"))).status, 400)
  assert.deepEqual(await (await route(new Request("http://x/?session=s1"))).json(), { lead: null, children: [], runs: [] })
  assert.equal((await route(new Request("http://x/?session=s1", { method: "POST", body: JSON.stringify({ text: "no mention" }) }))).status, 400)
})

const script = (body) => {
  const text = JSON.stringify(body.messages)
  if (text.includes("HXAGENT")) return body.messages.some((m) => m.role === "tool") ? { content: "package.json is at the root" } : { toolCall: { name: "read", args: { path: "package.json" } } }
  if (!body.tools?.length) return { content: "Spike check" }
  if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "kriya_agent", args: { agent: "explore", task: "HXAGENT: where is package.json?" } } }
  return { content: "Done." }
}

test("HXT-AG-10 / PT-AG-01 (real DSH): kriya_agent's child sees only its allow-list, calls nothing outside it, and the parent gets its answer", { timeout: 300_000 }, async () => {
  const { run, chats } = await spikeRun({ chat: script, env: { KRIYA_AGENTS: "on" }, dir: (() => {
    const d = tmp()
    mkdirSync(join(d, ".git"))
    writeFileSync(join(d, "package.json"), "{}\n")
    return d
  })() })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const child = chats.filter((c) => JSON.stringify(c.body.messages).includes("HXAGENT") && !toolNames(c.body).includes("kriya_agent"))
  assert.ok(child.length >= 1, `child requests: ${child.length}`)
  for (const c of child) for (const n of toolNames(c.body)) assert.ok(BUILTINS.explore.tools.includes(n), n)
  // PT-AG-01: every tool call the child's model made is inside its allow-list
  const called = child.flatMap((c) => c.body.messages.flatMap((m) => (m.tool_calls ?? []).map((t) => t.function?.name)))
  for (const n of called) assert.ok(BUILTINS.explore.tools.includes(n), n)
  const parentAfter = chats.find((c) => toolNames(c.body).includes("kriya_agent") && JSON.stringify(c.body.messages).includes("package.json is at the root"))
  assert.ok(parentAfter, "the parent saw the agent's answer")
})

test("HXT-SIL-agents: on → an engine event at session start", { timeout: 300_000 }, async () => {
  const { run, engines } = await switchedRun("agents", { chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.ok(engines.some((e) => e.engine === "agents"), JSON.stringify(engines))
})
