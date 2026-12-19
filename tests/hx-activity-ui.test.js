import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { createContext, runInContext } from "node:vm"
import { activityRoutes, apply as applyActivity } from "../plugins/activity-ui/index.js"
import {
  buildActivitySnapshot,
  classifyProcessRow,
  createActivityStore,
  deriveSteps,
  describeTool,
  detectActiveTurn,
  formatDuration,
  formatTokens,
  groupActivities,
  MAX_ACTIVITIES,
  MAX_SESSIONS,
  MAX_SUBAGENTS,
  parseShowRaw,
  safeSummary,
  SHOW_RAW_STORAGE_KEY,
  telemetrySummary,
} from "../src/activity-ui.js"
import { HARNESS3_SWITCHES, SAVED_SWITCHES, STANDALONE_SWITCHES, SWITCHES, WORKFORCE_SWITCHES } from "../src/modes.js"
import { readRecord, recordFile } from "../src/runrecord.js"
import { planStatus, stepLabel } from "../src/loop.js"
import { projectRoot } from "../src/skill-switches.js"
import { readProgress } from "../src/verify.js"

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `kh-act-${p}-`)))
const get = (path) => new Request(`http://kriya.test${path}`)
const post = (path) => new Request(`http://kriya.test${path}`, { method: "POST" })

test("activity-ui switch defaults off, is in HARNESS3_SWITCHES and STANDALONE_SWITCHES (HXD-15), and bundle rows stay disabled", () => {
  const row = SWITCHES.find(([flag]) => flag === "activity-ui")
  assert.deepEqual(row, ["activity-ui", "KRIYA_ACTIVITY_UI", false])
  assert.ok(HARNESS3_SWITCHES.includes("activity-ui"))
  assert.ok(!WORKFORCE_SWITCHES.includes("activity-ui"))
  assert.ok(STANDALONE_SWITCHES.includes("activity-ui"))
  assert.ok(!SAVED_SWITCHES.includes("activity-ui"))
  for (const file of ["kriya.dump.yml", "kriya-run.dump.yml", "kriya-acp.dump.yml"]) {
    const dump = readFileSync(join(ROOT, "expected", file), "utf8")
    assert.match(dump, /- id: kriya-activity-ui\n\s+name: '@kriya-ai\/harness-activity-ui'\n\s+disabled: !!js process\.env\.KRIYA_ACTIVITY_UI !== 'on'/, file)
  }
})

test("activity-ui formatting helpers handle duration and tokens cleanly without fake values", () => {
  assert.equal(formatDuration(-5), "0s")
  assert.equal(formatDuration(Number.NaN), "0s")
  assert.equal(formatDuration(0), "0s")
  assert.equal(formatDuration(9400), "9s")
  assert.equal(formatDuration(64_000), "1m 04s")
  assert.equal(formatDuration(236_000), "3m 56s")
  assert.equal(formatDuration(3_720_000), "1h 02m")

  assert.equal(formatTokens(0), null)
  assert.equal(formatTokens(-10), null)
  assert.equal(formatTokens(undefined), null)
  assert.equal(formatTokens(842), "842 tok")
  assert.equal(formatTokens(2000), "2K tok")
  assert.equal(formatTokens(22_140), "22.1K tok")
  assert.equal(formatTokens(1_250_000), "1.3M tok")
})

test("safeSummary and describeTool redact secrets, private keys, URL creds, ANSI, and outside paths", () => {
  const secretInput = "\x1b[31mBearer eyJhbGciOiJIUzI1NiJ9.abc.def\x1b[0m OPENAI_API_KEY=sk-proj1234567890abcdef https://user:hunter2@example.com/repo password=topsecret"
  const clean = safeSummary(secretInput, 200)
  assert.doesNotMatch(clean, /eyJhbGciOiJIUzI1NiJ9|sk-proj1234567890abcdef|hunter2|topsecret|\x1b/)
  assert.match(clean, /Bearer \*\*\*/)
  assert.match(clean, /OPENAI_API_KEY=\*\*\*/)
  assert.match(clean, /\/\/user:\*\*\*@example\.com/)

  const pk = safeSummary("before -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY----- after")
  assert.doesNotMatch(pk, /MIIEowIBAAK|PRIVATE KEY/)

  const homeLeak = safeSummary('cannot read "/Users/alice/Documents/secret-proj/app.js": not found')
  assert.doesNotMatch(homeLeak, /alice|\/Users\//)
  assert.match(homeLeak, /~\/Documents\/secret-proj\/app\.js/)

  const cwd = tmp("proj")
  const outside = describeTool("read", { file_path: "/etc/passwd" }, cwd)
  assert.equal(outside.category, "Read")
  assert.equal(outside.activeLabel, "Reading <outside the project>")

  const inside = describeTool("edit", { file_path: join(cwd, "src/app.js") }, cwd)
  assert.equal(inside.category, "Edit")
  assert.equal(inside.activeLabel, "Editing src/app.js")

  const bash = describeTool("bash", { command: "curl -H 'Authorization: Bearer tok_secret_123456' https://a:b@api.test/x\nrm -rf secret" }, cwd)
  assert.equal(bash.category, "Shell")
  assert.doesNotMatch(bash.activeLabel, /tok_secret_123456|:b@|rm -rf/)

  const verify = describeTool("kriya_verify", { step: "2 fix tests" }, cwd)
  assert.equal(verify.category, "Verify")
  assert.equal(verify.activeLabel, "Checking · 2 fix tests")

  assert.doesNotMatch(describeTool("read", {}, cwd).activeLabel, /deep diving/i)
})

test("groupActivities merges adjacent completed read/search/edit bursts and preserves errors/running/think", () => {
  const grouped = groupActivities([
    { id: "1", category: "Read", label: "Read a.js", detail: "a.js", status: "done", durationMs: 20, startedAt: 1, endedAt: 21, turn: 1 },
    { id: "2", category: "Read", label: "Read b.js", detail: "b.js", status: "done", durationMs: 30, startedAt: 22, endedAt: 52, turn: 1 },
    { id: "3", category: "Read", label: "Read c.js", detail: "c.js", status: "done", durationMs: 50, startedAt: 53, endedAt: 103, turn: 1 },
    { id: "4", category: "Think", label: "Thought", detail: "", status: "done", durationMs: 200, startedAt: 110, endedAt: 310, turn: 1 },
    { id: "5", category: "Shell", label: "Ran npm test", detail: "npm test", status: "error", durationMs: 400, startedAt: 320, endedAt: 720, turn: 1, errorSummary: "exit 1" },
    { id: "6", category: "Read", label: "Reading d.js", detail: "d.js", status: "running", durationMs: null, startedAt: 730, endedAt: null, turn: 1 },
  ])
  assert.equal(grouped.length, 4)
  assert.equal(grouped[0].label, "Read 3 files")
  assert.equal(grouped[0].durationMs, 100)
  assert.deepEqual(grouped[0].details, ["a.js", "b.js", "c.js"])
  assert.equal(grouped[1].category, "Think")
  assert.equal(grouped[2].status, "error")
  assert.equal(grouped[3].status, "running")
})

test("deriveSteps enforces proof honesty: pass only from real passing run; todo fallback never verified", () => {
  const plan = {
    steps: [
      { title: "Add parser" },
      { title: "Wire route" },
      { title: "Fake pass" },
      { title: "Broken check" },
    ],
  }
  const labelForStep = (_p, n) => `step-${n}`
  const rows = [
    { n: 1, title: "Add parser", status: "pass", attempts: 1 },
    { n: 2, title: "Wire route", status: "not started", attempts: 0 },
    { n: 3, title: "Fake pass", status: "pass", attempts: 1 },
    { n: 4, title: "Broken check", status: "fail", attempts: 2 },
  ]
  const runs = [
    { step: "step-1", status: "pass", durationMs: 1200, exitCode: 0 },
    { step: "step-4", status: "fail", durationMs: 800, exitCode: 1, kind: "test fail", excerpt: "Error: token=abc123 Assertion failed" },
  ]
  const derived = deriveSteps({ planRows: rows, plan, progressRuns: runs, running: true, labelForStep })
  assert.equal(derived[0].status, "pass")
  assert.equal(derived[0].verified, true)
  assert.equal(derived[0].durationMs, 1200)
  assert.equal(derived[1].status, "in_progress")
  assert.equal(derived[1].verified, false)
  // Ledger said pass without a matching passing run -> downgraded to unchecked built!
  assert.equal(derived[2].status, "built")
  assert.equal(derived[2].verified, false)
  assert.equal(derived[3].status, "fail")
  assert.equal(derived[3].attempts, 2)
  assert.equal(derived[3].exitCode, 1)
  assert.doesNotMatch(derived[3].failureSummary, /abc123/)
  assert.match(derived[3].failureSummary, /Assertion failed/)

  // Todo fallback is NEVER marked verified
  const fallback = deriveSteps({ todoFallback: [{ content: "Check docs", status: "completed" }, { content: "Edit code", status: "in_progress" }] })
  assert.equal(fallback[0].source, "todos")
  assert.equal(fallback[0].status, "done")
  assert.equal(fallback[0].verified, false)
  assert.equal(fallback[1].status, "in_progress")

  // Empty stays empty
  assert.deepEqual(deriveSteps({}), [])
})

test("telemetrySummary omits unreported cache hit % and computes exact % when reported", () => {
  const noCache = telemetrySummary({ toolCount: 3, tokensIn: 1000, tokensOut: 200, cacheReported: false, cacheRead: 0, cacheInput: 0 })
  assert.equal(noCache.tools, 3)
  assert.equal(noCache.tokensLabel, "1.2K tok")
  assert.equal(noCache.cacheHitPct, null)

  const withCache = telemetrySummary({ toolCount: 5, tokensIn: 10000, tokensOut: 2000, cacheReported: true, cacheRead: 7500, cacheInput: 10000 })
  assert.equal(withCache.cacheHitPct, 75)
  assert.equal("cost" in withCache, false)
})

test("createActivityStore tracks lifecycle, thinking, tools, subagents, bounds, disposal and routes", async () => {
  let clock = 1000
  const recorded = []
  const cwd = tmp("store")
  const store = createActivityStore({
    cwdOf: (id) => (id === "s1" ? cwd : undefined),
    ownerOf: (child, lead) => child === "c1" && lead === "a1",
    recordEngine: (d, sid) => recorded.push([d, sid]),
    env: { KRIYA_RUN_RECORD: "on" },
    now: () => clock,
  })
  const lead = { id: "a1", session: { id: "s1", header: { cwd } } }
  const child = { id: "c1", label: "Explore", session: { id: "cs1", header: { cwd, delegationDepth: 1, parentSession: "s1" } } }

  store.created({ agent: lead })
  store.created({ agent: lead })
  assert.equal(recorded.length, 1, "engine event emitted once per lead session")

  store.sessionEvent(lead.session, { type: "turn/start", time: clock, data: { turn: 1 } })
  store.status({ agent: lead, status: "running" })
  store.assistantStream({ agent: lead, frame: { type: "chunk", chunk: { type: "reasoning-delta", text: "secret thinking" } } })
  let snap = await store.snapshot("s1")
  assert.equal(snap.status, "running")
  assert.equal(snap.label, "Thinking")
  assert.doesNotMatch(JSON.stringify(snap), /secret thinking/)

  clock = 3000
  store.preExecute({ agent: lead, name: "read", callId: "t1", arguments: { file_path: join(cwd, "README.md") } })
  store.created({ agent: child })
  store.preExecute({ agent: child, name: "kriya_verify", callId: "ct1", arguments: { step: "check" } })
  snap = await store.snapshot("s1")
  assert.equal(snap.label, "Reading README.md")
  assert.equal(snap.subagents.length, 1)
  assert.equal(snap.subagents[0].status, "verifying")
  assert.equal(snap.elapsedLabel, "2s")

  clock = 5000
  store.toolResult({ agent: lead, name: "read", callId: "t1" }, { isError: false, content: [{ type: "text", text: "RAW FILE CONTENT SECRET" }] })
  assert.doesNotMatch(JSON.stringify(await store.snapshot("s1")), /RAW FILE CONTENT SECRET/)
  store.usage("s1", { inputTokens: 1500, outputTokens: 500, cacheReadTokens: 1000 }, cwd)
  store.status({ agent: child, status: "idle" })
  store.status({ agent: lead, status: "idle" })

  snap = await store.snapshot("s1")
  assert.equal(snap.status, "done")
  assert.equal(snap.running, false)
  assert.equal(snap.telemetry.tokensLabel, "3K tok")
  assert.equal(snap.telemetry.cacheHitPct, 40)
  assert.equal(snap.subagents[0].status, "done")
  assert.equal(snap.elapsedLabel, "4s")

  // Routes validation
  const routes = activityRoutes({ store, folderOf: async (id) => (id === "s1" ? cwd : undefined) })
  assert.equal((await routes["/api/kriya.activity"](post("/api/kriya.activity?session=s1"))).status, 405)
  assert.equal((await routes["/api/kriya.activity"](get("/api/kriya.activity?session=../bad"))).status, 400)
  assert.equal((await routes["/api/kriya.activity"](get("/api/kriya.activity?session=missing"))).status, 404)
  const okRes = await routes["/api/kriya.activity"](get("/api/kriya.activity?session=s1"))
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers.get("cache-control"), "no-store")
  assert.equal((await okRes.json()).status, "done")

  // Bounds check
  for (let i = 0; i < MAX_ACTIVITIES + 20; i++) {
    store.preExecute({ agent: lead, name: "read", callId: `b${i}`, arguments: { file_path: `f${i}.js` } })
  }
  assert.ok(store.sessions.get("s1").activities.length <= MAX_ACTIVITIES)
  for (let i = 0; i < MAX_SUBAGENTS + 10; i++) {
    store.created({ agent: { id: `sub-${i}`, label: `S${i}`, session: { id: `cs-${i}`, header: { cwd, delegationDepth: 1, parentSession: "s1" } } } })
  }
  assert.ok(store.sessions.get("s1").subagents.size <= MAX_SUBAGENTS)
  for (let i = 0; i < MAX_SESSIONS + 20; i++) {
    store.created({ agent: { id: `lead-${i}`, session: { id: `sess-${i}`, header: { cwd } } } })
  }
  assert.ok(store.sessions.size <= MAX_SESSIONS)

  // Disposal clears session immediately
  store.disposed("sess-119")
  assert.equal(store.sessions.has("sess-119"), false)
  store.dispose()
  assert.equal(store.sessions.size, 0)
})

test("apply wires listeners safely without breaking tool execution and exposes snapshot via buildActivitySnapshot", async () => {
  const handlers = {}
  const effects = []
  const registered = []
  const ctx = {
    on: (name, fn) => {
      handlers[name] = fn
    },
    inject: (_deps, fn) => fn({ effect: (f) => f(), connection: { fetch: { register: (r) => registered.push(r) } } }),
    effect: (fn) => effects.push(fn()),
    get: () => undefined,
  }
  applyActivity(ctx, {})
  assert.equal(registered.length, 1)
  assert.equal(registered[0].path, "/api/kriya.activity")
  assert.deepEqual(registered[0].methods, ["GET"])
  const sentinel = { ok: true }
  const out = await handlers["tools/pre-execute"]({ agent: { id: "a", session: { id: "s" } }, name: "read", arguments: {} }, async () => sentinel)
  assert.equal(out, sentinel, "tools/pre-execute must pass next() unchanged")
  const snap = buildActivitySnapshot("s", undefined, { pendingInteraction: { kind: "approval" } })
  assert.equal(snap.status, "needs_you")
  assert.equal(snap.attention.text, "Needs you")
  for (const d of effects) if (typeof d === "function") d()
})

test("HXT-SIL-activity-ui: real DSH scripted session with --activity-ui records engine event and completes", { timeout: 120_000 }, async (t) => {
  const home = tmp("home")
  const dir = tmp("repo")
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: gitEnv })
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "act-fx", scripts: { test: "node check.js" } }))
  writeFileSync(join(dir, "state.txt"), "bad\n")
  writeFileSync(join(dir, "check.js"), 'const fs=require("fs");if(!fs.readFileSync("state.txt","utf8").includes("ok")){console.error("FAIL state missing ok");process.exit(1)}console.log("ok")\n')
  execFileSync("git", ["add", "-A"], { cwd: dir, env: gitEnv })
  execFileSync("git", ["commit", "-qm", "init"], { cwd: dir, env: gitEnv })

  let step = 0
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    if (req.method === "GET" && req.url === "/v1/models") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "act-local:7b", object: "model" }] }))
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const base = { id: `c${step}`, object: "chat.completion.chunk", created: 1, model: body.model }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const emit = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    const call = (name, args) => {
      emit({ ...base, choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Planning next action." }, finish_reason: null }] })
      emit({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${step}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })
      emit({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
    }
    if (!body.tools?.length) {
      emit({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "activity test" }, finish_reason: null }] })
      emit({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    } else {
      step++
      if (step === 1) call("kriya_plan", { goal: "Fix state.txt so check passes", kind: "feature_dag", premortem: { failures: [{ what: "state.txt is missing the ok marker line", covered_by: "tests/state.test.js" }, { what: "state.txt is completely empty on disk", covered_by: "tests/empty.test.js" }], blast_radius: ["state.txt and check.js verification"], negatives: ["empty file content and trailing whitespace"] }, steps: [{ title: "Inspect and fail check", done_when: "state checked", files: ["state.txt"] }, { title: "Fix state and verify", done_when: "check passes", files: ["state.txt"] }] })
      else if (step === 2) call("read", { file_path: "state.txt" })
      else if (step === 3) call("kriya_verify", { step: "1 Inspect and fail check" })
      else if (step === 4) call("write", { file_path: "state.txt", content: "ok\n" })
      else if (step === 5) call("kriya_verify", { step: "2 Fix state and verify" })
      else {
        emit({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "verified-done" }, finish_reason: null }] })
        emit({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      }
    }
    emit({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 50 } } })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => new Promise((done) => server.close(done)))
  const url = `http://127.0.0.1:${server.address().port}/v1`

  const confirm = await new Promise((resolve) => {
    const p = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), "verify", "use", "node check.js"], { cwd: dir, env: { ...process.env, KRIYA_HOME: home } })
    let out = ""
    p.stdout.on("data", (d) => (out += d))
    p.stderr.on("data", (d) => (out += d))
    p.on("close", (code) => resolve({ code, out }))
  })
  assert.equal(confirm.code, 0, confirm.out)

  const run = await new Promise((resolve) => {
    const p = spawn(
      process.execPath,
      [join(ROOT, "bin", "kriya.js"), "run", "--standalone", "--mode", "auto", "--local-model", url, "--activity-ui", "--run-record", "--loop", "--json", "Fix state.txt"],
      { cwd: dir, env: { ...process.env, KRIYA_HOME: home, DSH_AGENTS_HOME: tmp("agents"), KRIYA_BROWSER: "off", KRIYA_EDIT: "off" } },
    )
    let out = ""
    let err = ""
    p.stdout.on("data", (d) => (out += d))
    p.stderr.on("data", (d) => (err += d))
    p.on("close", (code) => resolve({ code, out, err }))
  })
  assert.equal(run.code, 0, run.err || run.out)
  const lines = run.out.trim().split("\n").map((l) => JSON.parse(l))
  const sessionEvt = lines.find((e) => e.type === "session")
  const finalEvt = lines.find((e) => e.type === "final")
  assert.ok(sessionEvt?.sessionId, `missing session line in ${run.out}`)
  assert.equal(finalEvt?.text, "verified-done")
  const events = readRecord(recordFile(dir, sessionEvt.sessionId, home))
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "activity-ui"), `expected engine activity-ui event in ${JSON.stringify(events.filter((e) => e.kind === "engine"))}`)
  assert.ok(events.some((e) => e.kind === "verify" && e.status === "fail"), `expected real fail verify event in ${JSON.stringify(events.filter((e) => e.kind === "verify"))}`)
  assert.ok(events.some((e) => e.kind === "verify" && e.status === "pass"), `expected real pass verify event in ${JSON.stringify(events.filter((e) => e.kind === "verify" || e.kind === "tool"))}`)
  // Verify deriveSteps reads the real ledger written by kriya_plan / kriya_verify cleanly
  const prevHome = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  try {
    const progress = readProgress(projectRoot(dir), sessionEvt.sessionId)
    const rows = planStatus(dir, sessionEvt.sessionId)
    const steps = deriveSteps({ planRows: rows, plan: progress.plan, progressRuns: progress.runs, labelForStep: stepLabel })
    assert.equal(steps.length, 2)
    assert.equal(steps[0].status, "fail")
    assert.equal(steps[0].verified, false)
    assert.match(steps[0].failureSummary, /FAIL state missing ok|assertion/i)
    assert.equal(steps[1].status, "pass")
    assert.equal(steps[1].verified, true)
  } finally {
    if (prevHome === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = prevHome
  }
})

test("Option 1A quiet mode helpers protect completed turns, answers, errors, and ask_user_question", () => {
  assert.equal(SHOW_RAW_STORAGE_KEY, "kriya.activity-ui.showRaw")
  assert.equal(parseShowRaw(null), false)
  assert.equal(parseShowRaw(undefined), false)
  assert.equal(parseShowRaw("0"), false)
  assert.equal(parseShowRaw("false"), false)
  assert.equal(parseShowRaw("1"), true)
  assert.equal(parseShowRaw("true"), true)

  // detectActiveTurn
  assert.equal(detectActiveTurn({ hasRunning: false, turns: ["1", "2"] }), null)
  assert.equal(detectActiveTurn({ hasRunning: true, turns: [null, undefined] }), null)
  assert.equal(detectActiveTurn({ hasRunning: true, turns: ["0", null] }), "0")
  assert.equal(detectActiveTurn({ hasRunning: true, turns: ["1", "2", null] }), "2")
  assert.equal(detectActiveTurn({ hasRunning: true, turns: ["1", null], closedTurns: new Set(["1"]) }), null)
  assert.equal(detectActiveTurn({ hasRunning: true, turns: ["1", "2", null], closedTurns: new Set(["1"]) }), "2")
  assert.equal(detectActiveTurn({ hasRunning: true, turns: ["1", "invalid"] }), "1")

  // classifyProcessRow
  assert.equal(classifyProcessRow({ isRunningIndicator: true, activeTurn: null }), "hide")
  assert.equal(classifyProcessRow({ isRunningIndicator: true, activeTurn: "2" }), "hide")
  assert.equal(classifyProcessRow({ turn: "1", activeTurn: "2", isStepProcess: true }), "keep")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: null, isStepProcess: true }), "keep")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", isStepProcess: true, hasProtected: false }), "hide")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", isStepProcess: true, hasProtected: true }), "hide-inner")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "assistant-step", groupPart: "reasoning" }), "hide")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "assistant-step", groupPart: "response" }), "keep")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "assistant-step", groupPart: "" }), "keep")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "tool-call", hasProtected: false }), "hide")
  assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "tool-call", hasProtected: true }), "keep")
  for (const kind of ["user", "steering", "turn-trigger", "turn-process", "turn-tail", "turn-error", "turn-max-tokens", "model-retry", "question-reply", "command-input", "workflow-run", "command", "compaction"]) {
    assert.equal(classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: kind }), "keep", kind)
  }
})

test("client.js Option 1A syncQuietFlow matches server helpers, uses zero hashed classes, and clears cleanly", () => {
  const source = readFileSync(join(ROOT, "plugins/activity-ui/client.js"), "utf8")
  // Zero DSH hashed CSS module classes in quiet-mode stylesheet
  assert.doesNotMatch(source, /\.(EvIC1a|wSkVaW|Sixlwa|xzv4MW|o3BgMG|fsXYAq|hWmORq)_/)
  assert.doesNotMatch(source, /display\s*:\s*none\s*!important/)

  let loaded = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          loaded = spec.factory(() => ({ createElement: () => null, useCallback: (f) => f, useEffect: () => {}, useId: () => "id", useMemo: (f) => f(), useRef: (v) => ({ current: v }), useState: (v) => [typeof v === "function" ? v() : v, () => {}] }))
        },
      },
    },
    URLSearchParams,
    Date,
    Number,
    String,
    Boolean,
    Set,
    Array,
    Math,
    Object,
  }
  runInContext(source, createContext(sandbox))
  assert.ok(loaded, "client module loaded")
  assert.equal(loaded.SHOW_RAW_STORAGE_KEY, SHOW_RAW_STORAGE_KEY)
  assert.equal(loaded.parseShowRaw("1"), true)
  assert.equal(loaded.parseShowRaw("0"), false)
  assert.equal(loaded.detectActiveTurn({ hasRunning: true, turns: ["1", "2", null], closedTurns: new Set(["1"]) }), "2")
  assert.equal(loaded.classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "assistant-step", groupPart: "reasoning" }), "hide")
  assert.equal(loaded.classifyProcessRow({ turn: "2", activeTurn: "2", flowKind: "assistant-step", groupPart: "response" }), "keep")

  // Minimal DOM mock representing Turn 1 (closed), Turn 2 (running), ask_user_question inside a group, and RunningStatus
  const makeEl = (attrs = {}, children = []) => {
    const map = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]))
    const el = {
      children,
      hasAttribute: (k) => map.has(k),
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
      matches: (sel) => sel.split(",").some((s) => matchesOne(el, s.trim())),
      querySelector: (sel) => findAll(el, sel, false)[0] ?? null,
      querySelectorAll: (sel) => findAll(el, sel, false),
    }
    return el
  }
  const matchesOne = (el, sel) => {
    const m = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(sel)
    if (!m) return false
    if (!el.hasAttribute(m[1])) return false
    return m[2] === undefined || el.getAttribute(m[1]) === m[2]
  }
  const findAll = (root, sel, directOnly) => {
    const parts = sel.split(",").map((s) => s.trim())
    const out = []
    const walk = (node, depth) => {
      for (const ch of node.children) {
        if ((!directOnly || depth === 0) && parts.some((p) => matchesOne(ch, p.replace(/^:scope\s*>\s*/, "")))) out.push(ch)
        if (!directOnly) walk(ch, depth + 1)
      }
    }
    walk(root, 0)
    return out
  }

  const t1ClosedCtrl = makeEl({ "data-turn-process": "1" })
  const t1Summary = makeEl({ "data-chat-turn": "1", "data-chat-flow-kind": "turn-process" }, [t1ClosedCtrl])
  const t1Reply = makeEl({ "data-chat-turn": "1", "data-chat-flow-kind": "assistant-step", "data-chat-group-part": "response" })
  const t2User = makeEl({ "data-chat-turn": "2", "data-chat-flow-kind": "user" })
  const t2CleanGroup = makeEl({ "data-chat-turn": "2", "data-step-process": "true" })
  const t2InnerThink = makeEl({ "data-chat-flow-kind": "assistant-step", "data-chat-group-part": "reasoning" })
  const t2InnerRead = makeEl({ "data-chat-flow-kind": "tool-call" })
  const t2AskChild = makeEl({ "data-tool": "ask_user_question" })
  const t2InnerAsk = makeEl({ "data-chat-flow-kind": "tool-call" }, [t2AskChild])
  const t2ProtectedContent = makeEl({ "data-step-process-content": "true" }, [t2InnerThink, t2InnerRead, t2InnerAsk])
  const t2ProtectedGroup = makeEl({ "data-chat-turn": "2", "data-step-process": "true" }, [t2ProtectedContent])
  const t2Reply = makeEl({ "data-chat-turn": "2", "data-chat-flow-kind": "assistant-step", "data-chat-group-part": "response" })
  const t2Running = makeEl({ "data-chat-running": "true" })
  const flow = makeEl({ "data-slot": "conversation.chat.flow" }, [t1Summary, t1Reply, t2User, t2CleanGroup, t2ProtectedGroup, t2Reply, t2Running])
  const root = makeEl({ "data-conversation-content": "" }, [flow])

  assert.equal(loaded.syncQuietFlow(root), "2")
  assert.equal(t1Summary.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t1Reply.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2User.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2CleanGroup.getAttribute("data-kh-ac-hide-process"), "true")
  assert.equal(t2ProtectedGroup.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2InnerThink.getAttribute("data-kh-ac-hide-process"), "true")
  assert.equal(t2InnerRead.getAttribute("data-kh-ac-hide-process"), "true")
  assert.equal(t2InnerAsk.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2Reply.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2Running.getAttribute("data-kh-ac-hide-process"), "true")

  // Once the turn finishes ([data-chat-running] unmounts), every hide mark is removed cleanly
  flow.children.pop()
  assert.equal(loaded.syncQuietFlow(root), null)
  assert.equal(t2CleanGroup.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2InnerThink.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(t2InnerRead.getAttribute("data-kh-ac-hide-process"), null)

  // Pending gap between closed Turn 1 and Turn 2 keeps Turn 1 visible while hiding RunningStatus
  const gapFlow = makeEl({ "data-slot": "conversation.chat.flow" }, [t1Summary, t1Reply, makeEl({ "data-chat-running": "true" })])
  const gapRoot = makeEl({ "data-conversation-content": "" }, [gapFlow])
  assert.equal(loaded.syncQuietFlow(gapRoot), null)
  assert.equal(t1Summary.getAttribute("data-kh-ac-hide-process"), null)
  assert.equal(gapFlow.children[2].getAttribute("data-kh-ac-hide-process"), "true")

  // clearQuietMarks wipes anything remaining
  loaded.syncQuietFlow(makeEl({ "data-conversation-content": "" }, [makeEl({ "data-slot": "conversation.chat.flow" }, [t2CleanGroup, t2Running])]))
  loaded.clearQuietMarks(root)
  assert.equal(root.querySelectorAll("[data-kh-ac-hide-process]").length, 0)
})
