import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { freshHome, ROOT } from "./helpers.js"
import { safeRealpath } from "../src/skill-switches.js"
import { onOriginals, confirmCheck, verifyStep, readProgress } from "../src/verify.js"
import { savePlan, runStep, planStatus } from "../src/loop.js"
import { workForMessage, workAllows, workDeny } from "../src/work.js"
import { selectCartridge } from "../src/cartridges.js"
import { syntaxEvidence, compareSyntax } from "../src/syntax-evidence.js"
import { leadBelt } from "../src/lean.js"
import { builderGuard, toolsToHide } from "../plugins/loop/index.js"
import { continueDecision, stopNotice } from "../src/continue.js"
import { joinRequests } from "../src/activity-stats.js"
import { fakeProvider, HOST, toFake, textOf } from "./fixtures/own-provider.js"
import { kriya } from "./fixtures/hx/spike.js"
import { saveKey, addModel } from "../src/own-models.js"

const env = { KRIYA_MODES3: "on", KRIYA_WORK_MODES: "on", KRIYA_CONTEXT_ENGINE: "on", KRIYA_TOOL_SEARCH: "on", KRIYA_JIT_TOOLS: "on" }
const prompt =
  "Implement P2-T04, P2-T05 and P2-T06 across packages. Run integration tests, python3 checks and supabase db reset && pnpm e2e"
const files = ["packages/pay/src/wages.ts", "packages/pay/package.json", "packages/pay/tsconfig.json", "packages/pay/src/wages.test.ts"]
const title = "Implement P2-T06 Labour Code wages node"
const plan = { goal: "Compute wages", steps: [{ title, files, done_when: "Wages pass golden tests" }] }
const roles = JSON.parse(readFileSync(join(ROOT, "cartridges/index.json"))).items
const route = (step) => selectCartridge(step, roles, { tuned: true })?.cartridge.role
const decide = (rows) => continueDecision({ stoppedBy: "150 steps", rows, cap: 3, used: 0 })

function workspace(t) {
  const prior = process.env.KRIYA_HOME
  const home = freshHome()
  const cwd = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-pay-")))
  t.after(() => {
    if (prior === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = prior
    for (const dir of [cwd, home]) rmSync(dir, { recursive: true, force: true })
  })
  const put = (path, body) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), body)
  }
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" })
  git("init", "-q")
  put("package.json", '{"private":true,"workspaces":["packages/*"]}')
  put("pnpm-workspace.yaml", "packages:\n  - packages/*\n")
  put("packages/dag/package.json", '{"name":"@demo/dag"}')
  put("packages/dag/src/base.test.ts", 'import { it, expect } from "vitest"; it("base",()=>expect(2).toBe(2))')
  git("add", ".")
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "fixture")
  put("packages/dag/package.json", '{"name":"@demo/dag","dependencies":{"@demo/pay":"workspace:*"}}')
  put("packages/dag/src/index.ts", 'import { wages } from "@demo/pay"; export const amount = wages(2)')
  put(files[0], "export const wages = (n: number) => n * 2")
  put(files[1], '{"name":"@demo/pay","types":"./src/wages.ts"}')
  put(files[2], '{"compilerOptions":{"strict":true}}')
  put(files[3], 'import { it, expect } from "vitest"; import { wages } from "./wages"; it("pay",()=>expect(wages(2)).toBe(4))')
  put("packages/pay/vitest.config.ts", "export default {}")
  return { cwd, home, put }
}

const missing = "src/index.ts(1,23): error TS2307: Cannot find module '@demo/pay' or its corresponding type declarations."
const failed = (output) => ({ exitCode: 2, timedOut: false, output })
test("HXR-341 a green tree followed by a broken originals build retains its real failure", async (t) => {
  const { cwd, put } = workspace(t)
  put("packages/dag/src/base.test.ts", readFileSync(join(cwd, "packages/dag/src/base.test.ts"), "utf8") + "\n")
  confirmCheck(cwd, "pnpm typecheck")
  for (const [kind, output] of [
    ["type", missing],
    ["syntax", "error TS1005: ',' expected"],
    ["runtime", "pnpm unavailable"],
  ]) {
    const run = async (_, { workdir = cwd } = {}) =>
      JSON.parse(readFileSync(join(workdir, "packages/dag/package.json"))).dependencies?.["@demo/pay"]
        ? { exitCode: 0, output: "", timedOut: false }
        : kind === "runtime"
          ? { kind, exitCode: null, timedOut: false, output }
          : failed(output)
    const r = await verifyStep({ cwd, sessionId: kind, run, v2: {}, guard: true })
    assert.equal(r.status, "fail")
    assert.equal(r.failure, kind)
    assert.equal(r.weakened, undefined)
    assert.ok(r.output.includes(output))
    assert.match(r.output, /original/i)
    assert.equal(readProgress(cwd, kind).runs.at(-1).kind, kind)
    assert.ok(existsSync(join(cwd, files[1])))
  }
})

test("HXR-342 unresolved local workspace dependency gets actionable evidence without installing", async (t) => {
  const { cwd } = workspace(t)
  confirmCheck(cwd, "pnpm typecheck")
  const consumer = createRequire(join(cwd, "packages/dag/src/index.ts"))
  assert.throws(() => consumer.resolve("@demo/pay/package.json"), { code: "MODULE_NOT_FOUND" })
  // A clean harness install has no TS/Vitest dev dependencies. To exercise the
  // live toolchain, point HXR_TEST_MODULES at an existing node_modules directory.
  const modules = process.env.HXR_TEST_MODULES
  const run = async () => {
    if (modules) {
      const r = spawnSync(
        process.execPath,
        [join(modules, "typescript/bin/tsc"), "--noEmit", "--module", "nodenext", "--skipLibCheck", "packages/dag/src/index.ts"],
        { cwd, encoding: "utf8" },
      )
      assert.equal(r.status, 2, r.stdout + r.stderr)
      return failed(r.stdout)
    }
    return failed(missing)
  }
  const r = await verifyStep({ cwd, sessionId: "link", run, v2: {}, guard: true })
  assert.equal(r.failure, "type")
  assert.match(r.output, /TS2307/)
  assert.match(r.output, /workspace.*pnpm install/i)
  assert.ok(!existsSync(join(cwd, "node_modules")))
  const unrelated = await verifyStep({
    cwd,
    sessionId: "other",
    run: async () => failed(missing.replace("@demo/pay", "@demo/other")),
    v2: {},
  })
  assert.doesNotMatch(unrelated.output, /pnpm install/)
  // Link only inside this fixture. The harness itself must never install.
  mkdirSync(join(cwd, "node_modules/@demo"), { recursive: true })
  symlinkSync(join(cwd, "packages/pay"), join(cwd, "node_modules/@demo/pay"), "junction")
  assert.equal(JSON.parse(readFileSync(consumer.resolve("@demo/pay/package.json"))).name, "@demo/pay")
  if (modules) {
    symlinkSync(join(modules, "vitest"), join(cwd, "node_modules/vitest"), "junction")
    execFileSync(
      process.execPath,
      [join(modules, "typescript/bin/tsc"), "--noEmit", "--module", "nodenext", "--skipLibCheck", "packages/dag/src/index.ts"],
      { cwd, stdio: "pipe" },
    )
    execFileSync(
      process.execPath,
      [join(modules, "vitest/vitest.mjs"), "run", "--no-cache", "--reporter=json", "--outputFile=results.json"],
      { cwd, stdio: "pipe" },
    )
    const report = JSON.parse(readFileSync(join(cwd, "results.json")))
    assert.equal(report.numPassedTests, 2)
    assert.equal(report.numFailedTests, 0)
  }
})

test("HXR-343 implementation scope wins over verification, without overriding test-only work", () => {
  for (const s of [prompt, "Execute **2 roadmap tasks** sequentially. Build the nodes. Never run integration/E2E tests on a dirty DB."]) {
    const agent = {}
    assert.equal(workForMessage(agent, s, env), "marathon")
    assert.ok(workAllows(agent, "auto-continue", env))
    assert.ok(workDeny(agent, ["todo_write", "kriya_plan", "kriya_step"], env).includes("todo_write"))
  }
  for (const s of ["Write integration tests for P2-T04 and P2-T05", "Implement unit tests for P2-T05 and P2-T06"])
    assert.equal(workForMessage({}, s, env), "test")
})

test("HXR-344 product files outrank accompanying tests across disciplines", () => {
  assert.equal(route({ title, files }), "backend")
  assert.equal(
    route({ title: "Implement P2-T05 earnings and LOP nodes", files: [files[0], files[3], "apps/worker/src/consumers/dag.ts"] }),
    "backend",
  )
  for (const [role, path] of [
    ["frontend", "src/Card.tsx"],
    ["database", "db/a.sql"],
    ["security", "src/auth/session.ts"],
    ["mobile", "ios/main.swift"],
    ["designer", "tokens.json"],
    ["backend", "src/api/order.ts"],
    ["fullstack", "src/trpc/orders.ts"],
    ["game", "game/main.gd"],
    ["devops", "Dockerfile"],
    ["cloud", "infra/main.tf"],
    ["systems", "main.rs"],
    ["data", "src/pipelines/data.py"],
    ["ml", "src/ml/weights.py"],
    ["graphics", "shaders/main.glsl"],
  ])
    assert.equal(route({ title: "Implement feature", files: [path, files[3], "src/a.spec.ts"] }), role)
  assert.equal(route({ title: "Golden cases", files: [files[3]] }), "qa")
  assert.equal(route({ title: "Write acceptance tests", files }), "qa")
  assert.equal(route({ title, files, specTests: true }), "qa")
  assert.equal(route({ title: "Build test harness", files: ["vitest.config.ts"] }), "sdet")
  for (const c of roles) assert.equal(route({ title, files, role: c.cartridge.role }), c.cartridge.role)
})

test("HXR-345 optional data access and object keys preserve assertion ownership", () => {
  const file = files[3]
  const source =
    'import { it, expect } from "vitest"; const db = connect({url: "local"}); const url = db.url; it("pay",async()=>{expect(rows[0]?.amount).toBe(2n); await db?.end()})'
  const r = syntaxEvidence(file, source)
  assert.equal(r.parseState, "parsed")
  assert.equal(r.assertions[0].testPath.length, 1)
  assert.equal(compareSyntax(file, source, source.replace("amount", "net")).unmatched.length, 1)
  assert.equal(syntaxEvidence(file, "assert.equal(cache?.puts, 2)").parseState, "parsed")
  for (const bad of ["expect(x)?.toBe(1)", "assert?.ok(x)", "process.env[k]", "const a = b; const b = process.env"])
    assert.equal(syntaxEvidence(file, bad).parseState, "unknown", bad)
})

test("HXR-346 verification commands and workspace paths do not open unrelated tools", () => {
  const names = ["browser_open", "web_browse_read", "supabase_projects", "session_search", "subagent_fork"]
  const belt = leadBelt(env)
  assert.deepEqual(belt.deny(names, prompt, { key: 1 }), names)
  assert.deepEqual(toolsToHide(names, { title, files: ["apps/worker/src/dag.ts"], doneWhen: "pnpm e2e" }, env), names)
  belt.reveal("session_search")
  assert.ok(!belt.deny(names, prompt, { key: 1 }).includes("session_search"))
  assert.deepEqual(belt.deny(names, "Use the browser and inspect Supabase migrations", { key: 2 }), names.slice(3))
})

test("HXR-347 terminal plan and budget agree about blocked, built and independent work", () => {
  const rows = ["pass", "pass", "blocked", "skipped"].map((status, i) => ({ n: i + 1, status }))
  assert.equal(decide(rows).go, false)
  assert.equal(decide([{ status: "built" }]).go, false)
  assert.equal(decide([{ status: "pass" }, { status: "fail" }]).go, true)
  assert.match(stopNotice("150 steps", rows), /open none.*blocked 3/i)
  assert.doesNotMatch(stopNotice("150 steps", rows), /continue/i)
  assert.equal(decide([...rows, { status: "built" }]).go, false)
  assert.equal(decide([...rows, { status: "not started", after: [] }]).go, true)
  assert.equal(decide([{ status: "blocked" }, { status: "not started" }]).go, false)
})

test("HXR-348 one stopped reviewer and one adjacent matching aborted relay are one unpriced attempt", () => {
  const a = { kind: "answer", id: "gen-abort", provider: "openrouter", model: "org/model", t: 1234, z: 0, outcome: "aborted", status: 200 }
  const r = {
    kind: "request",
    session: "s",
    helper: "h",
    role: "reviewer",
    where: "own",
    model: "OpenRouter · org/model",
    t: a.t,
    z: 0,
    ended: "stopped",
  }
  const joined = joinRequests([a, r])
  assert.equal(joined.length, 1)
  assert.equal(joined[0].kind, "uncounted")
  assert.equal(joined[0].session, "s")
  for (const extra of [
    { ...a, id: "other" },
    { ...r, session: "other" },
  ])
    assert.equal(joinRequests([extra, a, r]).length, 3)
  for (const change of [{ t: 1235 }, { model: "other" }, { provider: "other" }, { input: 1, output: 2, cost: 10 }, { outcome: "retry" }])
    assert.equal(joinRequests([{ ...a, ...change }, r]).length, 2)
})

test("HXR-349 runtime preflight stalls once in a workspace and never restores", async (t) => {
  const { cwd } = workspace(t)
  confirmCheck(cwd, "pnpm typecheck")
  savePlan(cwd, "s", plan, undefined, { v2: true })
  const restored = []
  const result = await runStep({
    cwd,
    sessionId: "s",
    n: 1,
    guard: true,
    spawn: async () => ({ output: [] }),
    verify: (step) =>
      verifyStep({
        cwd,
        sessionId: "s",
        step,
        v2: {},
        guard: true,
        run: async () => ({ exitCode: null, kind: "runtime", output: "missing pnpm", timedOut: false }),
      }),
    v2: { snapshot: async (label) => label, restore: async (tree) => restored.push(tree) },
  })
  assert.equal(result.status, "blocked")
  assert.equal(result.builders.length, 1)
  assert.deepEqual(restored, [])
  assert.equal(decide(planStatus(cwd, "s")).go, false)
})

test("HXR-350 a refused 41st pre-step is not a billed builder step", async (t) => {
  const { cwd } = workspace(t)
  savePlan(cwd, "s", plan, undefined, { v2: true })
  const guard = builderGuard({ maxSteps: 40, maxMinutes: 5 }, { message: (s) => s })
  const result = await runStep({
    cwd,
    sessionId: "s",
    n: 1,
    spawn: async (_, label, live) => {
      guard.start("b", live)
      for (let i = 0; i < 41; i++) {
        const d = await guard.preStep({ agent: { id: "b" } }, async () => ({ kind: "enter", messages: [] }))
        assert.equal(d.kind, i === 40 ? "reject" : "enter")
      }
      return { output: [], stopReason: "refusal" }
    },
    verify: async () => ({ status: "pass", attempts: 1 }),
  })
  assert.equal(result.builders[0].steps, 40)
  assert.equal(readProgress(cwd, "s").builders[0].steps, 40)
})

test("HXR-351 a replacement MCP host survives the previous host's disposal and repeated starts", async (t) => {
  const { home, cwd } = workspace(t)
  const { apply, searchState, syncServers } = await import("../plugins/my-mcp/index.js")
  const { readRecord, recordFile } = await import("../src/runrecord.js")
  for (const key of ["KRIYA_TOOL_SEARCH", "KRIYA_RUN_RECORD"]) {
    const old = process.env[key]
    process.env[key] = "on"
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  const server = join(home, "server.cjs")
  writeFileSync(
    server,
    `
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const {id,method} = JSON.parse(line)
      if(id===undefined)return
      const result = method==="initialize" ? {protocolVersion:"2025-06-18",serverInfo:{name:"f",version:"1"},capabilities:{tools:{}}}
        : {tools:Array.from({length:23},(_,i)=>({name:"tool"+i,inputSchema:{type:"object",properties:{}}}))}
      console.log(JSON.stringify({id,jsonrpc:"2.0",result}))
    })`,
  )
  writeFileSync(
    join(home, "mcp-servers.json"),
    JSON.stringify({
      servers: [{ id: "local", name: "Local", transport: "stdio", command: process.execPath, args: [server], trust: "allow" }],
    }),
  )
  const session = { id: "double", header: { cwd } }
  const start = async () => {
    const hooks = {},
      disposers = [],
      tools = new Map()
    apply({
      on: (k, f) => (hooks[k] = f),
      effect: (f) => disposers.push(f()),
      logger: () => ({ warn: () => {} }),
      tools: {
        register: (def) => {
          tools.set(def.name, def)
          return () => tools.delete(def.name)
        },
      },
    })
    const created = () => hooks["agent/created"]({ agent: { session } })
    await syncServers()
    await created()
    return { created, tools, stop: () => disposers.splice(0).forEach((f) => f?.()) }
  }
  const first = await start()
  t.after(first.stop)
  assert.equal(searchState().deferred, 23)
  const second = await start()
  t.after(second.stop)
  first.stop()
  await second.created()
  assert.equal(searchState().deferred, 23)
  assert.ok(second.tools.has("tool_search"))
  const starts = readRecord(recordFile(cwd, session.id)).filter((e) => e.engine === "tool-search")
  assert.deepEqual(
    starts.map((e) => e.deferred),
    [23, 23, 23],
  )
  assert.ok(!starts.some((e) => e.kind === "skip"))
  second.stop()
  writeFileSync(
    join(home, "mcp-servers.json"),
    JSON.stringify({
      servers: [{ id: "local", name: "Local", transport: "stdio", command: join(home, "missing-server"), args: [], trust: "allow" }],
    }),
  )
  const offline = await start()
  t.after(offline.stop)
  assert.match(readRecord(recordFile(cwd, session.id)).at(-1).reason, /catalogue not ready/)
})

test(
  "HXR-352 scripted DSH routes a workspace builder, restores a hidden tool and stops after terminal block",
  { timeout: 200000 },
  async (t) => {
    const { home, cwd } = workspace(t)
    const file = join(home, "own-models.json")
    const leads = [],
      builders = []
    const provider = await fakeProvider((b, entry) => {
      const first = textOf(b.messages?.find((m) => m.role === "user")?.content)
      if (entry.builder) {
        builders.push(first)
        return { content: "No edits." }
      }
      if (!b.tools?.length && !b.messages.some((m) => m.role === "tool")) return { content: "Title" }
      const names = (b.tools ?? []).map((t) => t.function.name)
      leads.push({ names, text: b.messages.map((m) => textOf(m.content)).join("\n") })
      const toolCall = [
        { name: "tool_search", args: { query: "session_search" } },
        { name: "kriya_plan", args: plan },
        { name: "kriya_step", args: { step: 1 } },
      ][leads.length - 1]
      return toolCall ? { toolCall } : { content: "Blocked." }
    })
    t.after(() => provider.close())
    saveKey("custom", "sk-test-own-0123456789abcdefgh", HOST + "/v1", file)
    addModel("custom", "fake/head", 65536, file)
    confirmCheck(cwd, 'node -e "process.exit(1)"')
    const result = await kriya(["run", "--standalone", "--mode", "auto", "--loop", "--loop-v2", "--cartridges", prompt], cwd, {
      ...env,
      ...toFake(provider),
      KRIYA_HOME: home,
      KRIYA_LOOP_GUARD: "on",
      KRIYA_CRITIC: "off",
      KRIYA_BLIND_REVIEW: "off",
      KRIYA_BROWSER: "on",
      KRIYA_WEB_BROWSE: "on",
    })
    assert.equal(result.code, 0, result.stderr.slice(-500))
    assert.match(leads[0].text, /Work mode: Marathon/)
    assert.ok(leads[0].names.includes("tool_search"))
    assert.ok(!leads[0].names.some((n) => /^(browser_|web_browse_|supabase_|session_search|subagent_fork|todo_write)/.test(n)))
    assert.ok(leads[1].names.includes("session_search"))
    assert.match(builders[0], /^Your role for this step: .*backend/i)
    assert.match(leads[3].text, /blocked after/i)
    assert.deepEqual(leads[3].names, [])
  },
)

test("HXR-353 red phase cannot count a missing package or a manifest-only failure as proof", async (t) => {
  const { cwd } = workspace(t)
  confirmCheck(cwd, "pnpm typecheck")
  const run = async () => (existsSync(join(cwd, files[1])) ? failed(missing) : { exitCode: 0, output: "", timedOut: false })
  const r = await verifyStep({ cwd, sessionId: "spec", expect: "red", guard: true, run })
  assert.equal(r.status, "fail")
  assert.equal(r.failure, "type")
  assert.equal(r.exitCode, 2)
  const configOnly = await verifyStep({
    cwd,
    sessionId: "config",
    expect: "red",
    guard: true,
    run: async () => (existsSync(join(cwd, files[1])) ? failed("AssertionError: old") : { exitCode: 0, output: "", timedOut: false }),
  })
  assert.equal(configOnly.status, "fail")
  assert.equal(configOnly.failure, "red for another reason")
})

test("HXR-354 a new test and dependency change cannot hide a replay failure or blame a bystander", async (t) => {
  const { cwd, put } = workspace(t)
  confirmCheck(cwd, "pnpm test")
  put("packages/dag/src/base.test.ts", readFileSync(join(cwd, "packages/dag/src/base.test.ts"), "utf8") + "\n")
  const run = async (_, { workdir = cwd } = {}) =>
    JSON.parse(readFileSync(join(workdir, "packages/dag/package.json"))).dependencies?.["@demo/pay"] ? { exitCode: 0, output: "", timedOut: false } : failed("AssertionError: original workspace missing")
  const r = await verifyStep({ cwd, sessionId: "assert", v2: {}, guard: true, run })
  assert.equal(r.status, "fail")
  assert.equal(r.failure, "assertion")
  assert.equal(r.weakened, undefined)
})

test("HXR-355 compiler 'expected' diagnostic is not an assertion for a debug exit", async (t) => {
  const { cwd, put } = workspace(t)
  const { turnStart, runExits } = await import("../src/exit-checks.js")
  confirmCheck(cwd, "pnpm typecheck")
  const start = await turnStart(cwd)
  put(files[0], "export const wages = (n: number)=>3*n")
  put("packages/pay/src/bonus.test.ts", "it('bonus',()=>expect(wages(1)).toBe(3))")
  const run = async (_, { workdir = cwd } = {}) =>
    existsSync(join(workdir, "packages/pay/src/bonus.test.ts"))
      ? failed("index.ts(3,2): error TS1005: ';' expected.")
      : { exitCode: 0, output: "", timedOut: false }
  const [r] = await runExits(["repro"], { cwd, start, run, sessionId: "exit", check: "pass" })
  assert.equal(r.state, "not checked")
  assert.match(r.why, /load/)
})

test("HXR-356 scope headings and general repository instructions do not request session history", () => {
  const text =
    "Supabase Postgres and Render\n## Session Scope: Complete TWO Roadmap Tasks\nFinish the previous handoff during this conversation.\n## Engineering workflow\nCheck browser UI, sub-agents, integration/E2E tests."
  const names = ["session_search", "subagent_fork", "browser_open", "web_browse_read", "supabase_projects"]
  assert.deepEqual(leadBelt(env).deny(names, text, { key: 1 }), names)
  assert.equal(workForMessage({}, text, env), "marathon")
  assert.equal(route({ title: "Run full verification and record evidence", files: ["docs/tasks/P2-T05.md", "STATUS.md"] }), "qa")
})

test("HXR-357 verification verbs and checklists cannot override the primary request", () => {
  assert.equal(workForMessage({}, "Write unit tests for P2-T04 and P2-T05. Run pnpm build.", env), "test")
  assert.equal(
    workForMessage(
      {},
      "Implement the payroll engine across three packages:\n1. Add earnings\n2. Build wages\n3. Wire the API\nRun integration tests.",
      env,
    ),
    "marathon",
  )
  assert.equal(route({ title: "Implement pricing with acceptance tests", files }), "backend")
})

test("HXR-358 repeatable originals failures never become false flake evidence", async (t) => {
  const { cwd } = workspace(t)
  confirmCheck(cwd, "pnpm typecheck")
  const run = async (_, { workdir = cwd } = {}) => (JSON.parse(readFileSync(join(workdir, "packages/dag/package.json"))).dependencies?.["@demo/pay"] ? { exitCode: 0, timedOut: false, output: "" } : failed(missing))
  for (let i = 0; i < 2; i++) {
    const r = await verifyStep({ cwd, sessionId: "replay", run, v2: {}, guard: true })
    assert.equal(r.failure, "type")
    assert.equal(r.flaky, undefined)
    assert.equal(r.proposed, undefined)
  }
  const { learnRuns, readNotes } = await import("../src/decisions.js")
  const { listRules, proposeFromProgress } = await import("../src/rules.js")
  await verifyStep({ cwd, sessionId: "replay", v2: {}, run: async () => ({ exitCode: 0, output: "", timedOut: false }) })
  const progress = readProgress(cwd, "replay")
  assert.deepEqual(progress.runs.map(r => Boolean(r.onOriginals)), [true, true, false])
  const notes = readNotes(join(cwd, "notes"))
  notes.files["unrelated.ts"] = { at: progress.runs.at(-1).at }
  learnRuns(notes, progress.runs)
  assert.ok(!notes.entries.some(e => e.fixed))
  assert.deepEqual(proposeFromProgress(cwd, progress), [])
  assert.deepEqual(listRules(cwd).proposed, [])
})

test("HXR-359 a v1 block survives the late context snapshot and refuses further builders", async (t) => {
  const { cwd } = workspace(t)
  const { loopStateText, stepLabel } = await import("../src/loop.js")
  const { writeProgress } = await import("../src/verify.js")
  const saved = savePlan(cwd, "blocked", { ...plan, steps: [...plan.steps, { title: "Release", done_when: "checked" }] })
  const progress = readProgress(cwd, "blocked")
  writeProgress(cwd, "blocked", {
    ...progress,
    runs: [
      {
        step: stepLabel(saved, 1),
        command: "pnpm typecheck",
        status: "fail",
        exitCode: 2,
        stalled: "repeat",
        at: new Date().toISOString(),
      },
    ],
  })
  assert.doesNotMatch(loopStateText(cwd, "blocked"), /Next: kriya_step/)
  const result = await runStep({ cwd, sessionId: "blocked", n: 2, spawn: async () => assert.fail("unexpected builder") })
  assert.equal(result.status, "skipped")
  assert.equal(planStatus(cwd, "blocked")[1].status, "skipped")
})

test("HXR-360 strict old-code proof cannot count an unloadable TypeScript package as a red test", async (t) => {
  const { cwd } = workspace(t)
  const { stepLabel } = await import("../src/loop.js")
  const saved = savePlan(cwd, "old", { ...plan, kind: "surgical_bugfix", acceptance: [], invariants: [] }, undefined, { strict: true })
  confirmCheck(cwd, "pnpm typecheck")
  const run = async (_, { workdir = cwd } = {}) => (existsSync(join(workdir, files[0])) ? { exitCode: 0, timedOut: false, output: "ok" } : failed(missing))
  const r = await verifyStep({ cwd, sessionId: "old", step: stepLabel(saved, 1), strict: {}, guard: true, run })
  assert.equal(r.status, "fail")
  assert.equal(r.failure, "no reproduction")
  assert.match(r.output, /TS2307/)
})

test("HXR-361 signed-in terminal handoff permits one inspection round and no further work", { timeout: 200000 }, async (t) => {
  const { cwd, home } = workspace(t)
  const { spikeRun } = await import("./fixtures/hx/spike.js")
  confirmCheck(cwd, 'node -e "process.exit(1)"')
  const calls = []
  const r = await spikeRun({
    dir: cwd,
    home,
    args: ["--loop", "--loop-v2"],
    env: { KRIYA_LOOP_GUARD: "on", KRIYA_BLIND_REVIEW: "off", KRIYA_CRITIC: "off" },
    chat(body) {
      if (!body.tools?.length && !body.messages.some((m) => m.role === "tool")) return { content: "Title" }
      if (textOf(body.messages.find((m) => m.role === "user")?.content).includes("Do only this step, then stop."))
        return { content: "No changes." }
      calls.push({
        names: (body.tools ?? []).map((t) => t.function.name),
        last: textOf(body.messages.findLast((m) => m.role === "tool")?.content),
      })
      const toolCall = [
        { name: "kriya_plan", args: plan },
        { name: "kriya_step", args: { step: 1 } },
        { name: "read", args: { file_path: join(cwd, files[0]) } },
      ][calls.length - 1]
      return toolCall && body.tools?.length ? { toolCall } : { content: "Blocked." }
    },
  })
  assert.equal(r.run.code, 0)
  assert.match(calls[2].last, /blocked after/)
  assert.deepEqual(calls[2].names, ["read"])
  assert.match(calls[3].last, /wages/)
  assert.deepEqual(calls[3].names, [])
})

test("HXR-362 pinned Node parsers accept typed tests and reject either altered builtin", async () => {
  const code = 'const n: number = 1; it("pay", () => expect(n).toBe(1))'
  assert.equal(syntaxEvidence(files[3], code).parseState, "parsed")
  for (const name of ["internal/deps/acorn/acorn/dist/acorn", "internal/deps/amaro/dist/index"]) {
    const module = await import("../src/syntax-evidence.js?probe=" + name)
    const binding = process.binding
    try {
      process.binding = key => {
        const originals = binding(key)
        return key === "natives" ? { ...originals, [name]: originals[name] + "\n" } : originals
      }
      assert.equal(module.syntaxEvidence(files[3], code).parseState, "unknown", name)
    } finally {
      process.binding = binding
    }
  }
})

test("originals keep a new workspace package buildable regardless of path order", async t => {
  const { cwd, put } = workspace(t)
  const paths = ["packages/foo/src/index.ts", "packages/foo/tsconfig.json", "packages/foo/package.json", "pnpm-lock.yaml"]
  put(paths[0], "export const value = 1")
  put(paths[1], '{"compilerOptions":{"noEmit":true}}')
  put(paths[2], '{"name":"foo","scripts":{"typecheck":"tsc"}}')
  put(paths[3], "importers:\n  packages/foo: {}")
  assert.equal(await onOriginals(cwd, paths, copy => {
    for (const path of [...paths, "pnpm-workspace.yaml"])
      assert.equal(readFileSync(join(copy, path), "utf8"), readFileSync(join(cwd, path), "utf8"))
    const modules = process.env.HXR_TEST_MODULES
    if (modules) execFileSync(process.execPath, [join(modules, "typescript/bin/tsc"), "--types", "node", "--typeRoots", join(modules, "@types"), "--skipLibCheck"], { cwd: join(copy, "packages/foo") })
    return true
  }), true)
})

test("originals keep internal pnpm links and drop broken and external package links", async t => {
  const { cwd, home, put } = workspace(t)
  const manifest = "packages/foo/package.json"
  put(manifest, '{"name":"foo"}')
  put("node_modules/.pnpm/dep/index.js", "module.exports = 42")
  const modules = "packages/foo/node_modules"
  mkdirSync(join(cwd, modules))
  const link = (name, target) => symlinkSync(target, join(cwd, modules, name), process.platform === "win32" ? "junction" : "dir")
  link("dep", process.platform === "win32" ? join(cwd, "node_modules/.pnpm/dep") : "../../../node_modules/.pnpm/dep")
  link("escape", home)
  link("broken", join(cwd, "missing"))
  assert.equal(await onOriginals(cwd, [manifest, modules + "/dep"], copy => {
    const dir = join(copy, modules)
    assert.ok(lstatSync(join(dir, "dep")).isSymbolicLink())
    assert.equal(readFileSync(join(dir, "dep/index.js"), "utf8"), "module.exports = 42")
    for (const name of ["escape", "broken"]) assert.equal(lstatSync(join(dir, name), { throwIfNoEntry: false }), undefined)
    return true
  }), true)
})
