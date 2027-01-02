import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createActivityStore, buildActivitySnapshot } from "../src/activity-ui.js"
import * as continuation from "../src/continue.js"
import { workForMessage, workDeny } from "../src/work.js"
import { syntaxEvidence } from "../src/syntax-evidence.js"
import { checkRunner } from "../src/verify.js"
import { cacheTracker } from "../src/cache-tracker.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { answerLedger } from "../src/activity-ledger.js"
import { selectCartridge } from "../src/cartridges.js"
import { safeRealpath, offFor } from "../src/skill-switches.js"
import { shapeShell } from "../src/shell-output.js"
import { ROOT } from "./helpers.js"

const originalHome = process.env.KRIYA_HOME
test.afterEach(() => {
  if (originalHome === undefined) delete process.env.KRIYA_HOME
  else process.env.KRIYA_HOME = originalHome
})

function temp(t) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-session-")))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const todos = [
  { content: "one", status: "completed" },
  { content: "two", status: "in_progress" },
]
test("HXR-312 composer dock does not intercept popup hits", () => {
  const css = readFileSync(join(ROOT, "plugins/activity-ui/client.js"), "utf8")
  assert.doesNotMatch(css.match(/\.kh-ac-dock \{[^}]+\}/)[0], /z-index:\s*[1-9]/)
  assert.match(css, /\[role="option"\][^{]*\{[^}]*min-height: 44px/)
})
test("HXR-313 terminal state stops all checklist activity", () => {
  for (const endReason of ["blocked", "aborted", "stopped", "completed"]) {
    const snapshot = buildActivitySnapshot("s", { running: false, endReason, todos })
    assert.equal(snapshot.stepCounts.active, 0)
    assert.match(snapshot.label, /Stopped|Paused/)
  }
})
test("HXR-314 failures outlive timeline eviction and include refusals once", async () => {
  const store = createActivityStore(),
    session = { id: "s" },
    agent = { session, id: "s" }
  store.sessionEvent(session, { type: "turn/start", data: { turn: 1 } })
  for (let i = 1; i <= 194; i++) {
    const exec = { agent, name: "bash", callId: String(i) }
    const isError = [21, 94, 103, 126].includes(i)
    store.preExecute(exec)
    if (i !== 94) store.toolResult(exec, { isError })
    store.sessionEvent(session, { type: "tool/result", data: { message: { toolCallId: exec.callId, isError } } })
  }
  const { telemetry } = await store.snapshot("s")
  assert.equal(telemetry.tools, 194)
  assert.equal(telemetry.failed, 4)
})
test("HXR-315 budget notice survives the idle transition", async () => {
  const store = createActivityStore(),
    session = { id: "s" }
  store.sessionEvent(session, { type: "turn/start" })
  store.sessionEvent(session, { type: "todo/write", data: { todos } })
  continuation.recordBudgetStop({ session }, "150 steps")
  store.sessionEvent(session, { type: "turn/end", data: { reason: { kind: "blocked" } } })
  assert.match((await store.snapshot("s")).stopNotice, /150 steps.*completed.*1.*open.*2.*continue/i)
  store.sessionEvent(session, { type: "turn/start" })
  assert.equal((await store.snapshot("s")).stopNotice, undefined)
})
test("HXR-316 multi-part Marathon coding uses the verified planner", () => {
  const agent = {},
    env = { KRIYA_WORK_MODES: "on", KRIYA_WORK: "marathon", KRIYA_LOOP: "on", KRIYA_MODES3: "on" }
  const names = ["kriya_plan", "kriya_step", "todo_write"]
  workForMessage(agent, "Implement these changes\n1. Fix API\n2. Add tests", env)
  assert.ok(workDeny(agent, names, env).includes("todo_write"))
  workForMessage(agent, "What is this?", env)
  assert.ok(!workDeny(agent, names, env).includes("todo_write"))
})
test("HXR-317 portable Vitest and node:test bindings retain real owners", () => {
  const code =
    'import assert from "node:assert/strict"; const api = (process.env.VITEST ? await import("vitest") : await import("node:test")) as TestApi; const test = api.test; test("works",()=>assert.ok(true))'
  const result = syntaxEvidence("a.test.ts", code)
  assert.equal(result.parseState, "parsed")
  assert.equal(result.assertions[0].testPath.length, 1)
  assert.equal(syntaxEvidence("a.test.ts", code.replace("vitest", "other")).parseState, "unknown")
})
test("HXR-318 missing pnpm on a mismatched project pin is diagnosed before launch", async (t) => {
  const root = temp(t)
  process.env.KRIYA_HOME = temp(t)
  const pin = process.versions.node.startsWith("22.") ? "24" : "22"
  writeFileSync(join(root, ".node-version"), pin + "\n")
  const env = { Path: temp(t) }
  let calls = 0
  const run = async () => {
    calls++
    return { exitCode: 127 }
  }
  const check = { root, command: "pnpm test" }
  const r = await checkRunner(root, run, check, env).runCheck()
  assert.equal(calls, 0)
  assert.match(r.output, new RegExp("fnm.*" + pin + ".*pnpm"))
  // When the pinned Node is older than Kriya needs (24.9+), never tell the person to start Kriya on it
  if (pin === "22") {
    assert.doesNotMatch(r.output, /start Kriya from a shell with that runtime/)
    assert.match(r.output, /Keep Kriya on Node /)
    assert.match(r.output, /kriya verify use "fnm exec --using=22 -- pnpm test"/)
    const chained = await checkRunner(root, run, { root, command: "pnpm run typecheck && pnpm run lint && pnpm run test" }, env).runCheck()
    assert.match(chained.output, /kriya verify use "fnm exec --using=22 -- pnpm run typecheck && fnm exec --using=22 -- pnpm run lint && fnm exec --using=22 -- pnpm run test"/)
    const mixed = await checkRunner(root, run, { root, command: "pnpm test && echo ok" }, env).runCheck()
    assert.match(mixed.output, /wrap each pnpm command with fnm exec --using=22 -- pnpm/)
    assert.doesNotMatch(mixed.output, /kriya verify use "/)
  }
  writeFileSync(join(root, ".node-version"), "26\n")
  const newer = await checkRunner(root, run, check, env).runCheck()
  assert.match(newer.output, /start Kriya from a shell with that runtime/)
  writeFileSync(join(root, ".node-version"), "22; echo unsafe")
  await checkRunner(root, run, check, env).runCheck()
  assert.equal(calls, 1)
})
test("HXR-319 compact large own windows in all three Kriya profiles", async () => {
  const { LARGE_WINDOW_PATCH, largeWindowPatch } = await import("../src/presets.js")
  const source = readFileSync(LARGE_WINDOW_PATCH, "utf8")
  assert.equal(source, largeWindowPatch())
  const rows = [...source.matchAll(/modelPolicies: !!js >-\n((?: +[.O][^\n]+\n)+)/g)]
  assert.equal(rows.length, 3)
  for (const [, js] of rows) {
    const env = { KRIYA_CONTEXT_ENGINE: "on", KRIYA_OWN_MODELS: JSON.stringify([{ id: "own-1", contextWindow: 1000000 }]) }
    const policy = () => Function("process", "return (" + js + ")")({ env })[0]
    assert.ok(policy().thresholdRatio <= 0.25)
    assert.ok(policy().retainRatio < policy().thresholdRatio / 2)
    env.KRIYA_COMPACT_CONTROLS = "on"
    env.KRIYA_COMPACT_THRESHOLD = "0.75"
    assert.equal(policy().thresholdRatio, undefined)
  }
})
test("HXR-320 dense file output cannot bypass shell limit", (t) => {
  const root = temp(t),
    text = ("a".repeat(180) + "\n").repeat(200)
  writeFileSync(join(root, "log.txt"), text)
  const r = shapeShell({
    tool: "bash",
    command: "cat log.txt",
    cwd: root,
    root,
    home: root,
    session: "session-test",
    stdout: text,
    text,
    seen: () => undefined,
  })
  assert.ok(r && r.text.length < 8000)
  assert.equal(readFileSync(r.path, "utf8"), text)
})
test("HXR-321 stable growing prefix with partial cache reuse differs from a schema change", () => {
  const meter = cacheTracker({ sections: new Map() })
  function ask(n, v) {
    meter.request("s", {
      model: "own-4",
      messages: Array.from({ length: n }, () => ({ role: "user", content: "same" })),
      tools: [{ name: "read", inputSchema: { v } }],
    })
    return meter.usage("s", { inputTokens: 40000, cacheReadTokens: 50000 })
  }
  ask(1, 1)
  assert.equal(ask(2, 1).cause, "provider")
  assert.equal(ask(3, 2).cause, "tools")
})
test("HXR-322 relay accounts for empty, failed and retried attempts without prices", async (t) => {
  process.env.KRIYA_HOME = temp(t)
  const rows = [],
    statuses = [204, 403, 400, 200]
  const relay = await startGatewayProxy({
    offline: "off",
    encode: false,
    routes: { "own-1": { provider: "openrouter", model: "a/b", url: "https://example.invalid/v1" } },
    onAnswer: answerLedger(() => {}, { write: (kind, row) => rows.push({ kind, ...row }) }),
    fetchImpl: async () => new Response(null, { status: statuses.shift() }),
  })
  t.after(() => relay.close())
  for (let i = 0; i < 3; i++)
    await (
      await fetch(relay.url + "/api/harness/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "own-1", messages: [], stream: true }),
      })
    ).text()
  assert.deepEqual(
    rows.map((r) => r.outcome),
    ["uncounted", "failed", "failed", "uncounted"],
  )
  assert.ok(rows.every((r) => r.cost === undefined))
})
test("HXR-323 repeated file references do not outvote distinct migration files", () => {
  const roles = JSON.parse(readFileSync(join(ROOT, "cartridges/index.json"))).items
  assert.equal(roles.length, 16)
  for (const c of roles) assert.equal(selectCartridge({ role: c.cartridge.role }, roles), c)
  assert.equal(selectCartridge({ files: ["a.test.ts", "./a.test.ts", "a.test.ts", "a.sql", "b.sql"] }, roles).cartridge.role, "database")
})
test("HXR-324 explicit lean coding excludes editing catalog even without Studio", (t) => {
  process.env.KRIYA_HOME = temp(t)
  assert.ok(offFor(temp(t), { KRIYA_CONTEXT_ENGINE: "on", KRIYA_LEAN: "on", KRIYA_EDIT: "off" }).size > 0)
})

test("HXR-325 real DSH keeps local coding lean and can restore hidden tools on demand", { timeout: 120000 }, async (t) => {
  const { fakeProvider, HOST, toFake } = await import("./fixtures/own-provider.js")
  const { kriya } = await import("./fixtures/hx/spike.js")
  const { saveKey, addModel } = await import("../src/own-models.js")
  const home = temp(t),
    dir = temp(t),
    file = join(home, "own-models.json")
  process.env.KRIYA_HOME = home
  const calls = []
  const provider = await fakeProvider((b) => {
    if (!b.tools?.length) return { content: "Title" }
    calls.push(b.tools.map((t) => t.function.name))
    return calls.length === 1 ? { toolCall: { name: "tool_search", args: { query: "deploy_preview" } } } : { content: "Finished" }
  })
  t.after(() => provider.close())
  saveKey("custom", "sk-test-own-0123456789abcdefgh", HOST + "/v1", file)
  addModel("custom", "fake/head", 65536, file)
  const run = await kriya(
    ["run", "--standalone", "--mode", "auto", "--loop", "Implement local SQL schema changes for production quality. Review the logic."],
    dir,
    {
      KRIYA_HOME: home,
      ...toFake(provider),
      KRIYA_WORK_MODES: "on",
      KRIYA_MODES3: "on",
      KRIYA_CONTEXT_ENGINE: "on",
      KRIYA_DEPLOY: "on",
      KRIYA_TOOL_SEARCH: "on",
      KRIYA_JIT_TOOLS: "on",
      KRIYA_CRITIC: "off",
      KRIYA_BLIND_REVIEW: "off",
    },
  )
  assert.equal(run.code, 0)
  assert.ok(calls[0].includes("tool_search"), calls[0].join(","))
  assert.ok(!calls[0].includes("web_search"), "HXR-460: no provider key")
  assert.ok(!calls[0].some((n) => /^(deploy_|render_(?!widget)|gh_pr_write|web_browse_)/.test(n)))
  assert.ok(calls[1].includes("deploy_preview"))
})
test("HXR-326 large skill catalogs retain every name and exact routing metadata", async () => {
  const { compactSkillCatalog } = await import("../src/local-skills.js")
  const entries = Array.from({ length: 114 }, (_, i) => ({
    name: "skill-" + i,
    description: "Distinct instructions for module " + i + " " + "detail ".repeat(18),
  }))
  const message = {
    source: { kind: "skill-catalog", entries },
    content: [{ type: "text", text: entries.map((e) => "- `" + e.name + "`: " + e.description).join("\n") }],
  }
  const compact = compactSkillCatalog(message, "skill-93")
  assert.equal(compact.source, message.source)
  assert.ok(compact.content[0].text.length < message.content[0].text.length * 0.7)
  for (const e of entries) assert.ok(compact.content[0].text.includes("`" + e.name + "`"))
  assert.ok(compact.content[0].text.includes(entries[93].description))
})
test("HXR-327 contract closure refuses lossy JSON number evidence", async (t) => {
  const { contractClosure } = await import("../src/contract-closure.js")
  const root = temp(t),
    provider = { root, path: "a.json" },
    consumer = { root, path: "b.json" }
  for (const [p, n] of [
    [provider, "9007199254740992"],
    [consumer, "9007199254740993"],
  ])
    writeFileSync(join(root, p.path), '{"op":{"type":"number","enum":[' + n + "]}}")
  assert.equal(contractClosure({ provider, consumer, operation: "get", direction: "response", pointer: "/op" }).state, "unknown")
})
test("HXR-328 connector access flags require affirmative evidence", { skip: process.platform === "win32" }, async (t) => {
  const { intents } = await import("../src/connector-intents.js")
  const { reviewCapability } = await import("../src/video-bridges.js")
  const identity = { server: "render", endpoint: "https://example.invalid", accountAlias: "one", tool: { name: "get_status" }, version: "1" }
  const cap = reviewCapability(identity, {
    connected: true,
    authenticated: true,
    permitted: true,
    reachable: true,
    expires: Date.now() + 60000,
    source: "contract",
    unit: "credits",
    maximum: "5",
  })
  const db = intents(temp(t))
  for (const key of ["permitted", "authenticated", "connected", "reachable", "priceEvidenced"]) {
    const x = {
      identity,
      cap: { ...cap, [key]: "false" },
      session: "s",
      project: "p",
      purpose: "test",
      args: {},
      assetHashes: [],
      caps: { account: "5", project: "5", session: "5" },
    }
    const row = db.draft(x)
    assert.throws(() => db.reserve(row.intent, x, row.approvalDigest), /access/)
  }
})

test("HXR-329 relay outcomes survive activity stats without inventing usage", async () => {
  const { readLine, joinRequests } = await import("../src/activity-stats.js")
  const { ledgerLine } = await import("../src/activity-ledger.js")
  const row = readLine(ledgerLine("answer", { provider: "custom", model: "fake", outcome: "aborted" }, 10))
  assert.equal(row.outcome, "aborted")
  assert.equal(joinRequests([row])[0].kind, "uncounted")
})
test("HXR-330 saving full output never replaces a surviving file across a gap", async (t) => {
  const { saveFull } = await import("../src/test-shape.js")
  const root = temp(t),
    one = saveFull("s", "one", root),
    two = saveFull("s", "two", root)
  rmSync(one)
  const three = saveFull("s", "three", root)
  assert.equal(readFileSync(two, "utf8"), "two")
  assert.notEqual(three, two)
  assert.throws(() => saveFull("..", "invalid", root))
})
test("HXR-331 exact repeated long shell output references its saved copy and resets on compaction", async (t) => {
  const { readDedup } = await import("../src/read-cache.js")
  const dedup = readDedup(),
    home = temp(t)
  const shape = (text) =>
    shapeShell({
      tool: "bash",
      command: "pnpm list",
      cwd: home,
      root: home,
      home,
      session: "s",
      text,
      repeat: (read) => dedup.check({ session: "s", ...read }),
    })
  const text = "module ".repeat(3000)
  assert.equal(shape(text).kind, "long")
  const repeated = shape(text)
  assert.equal(repeated.kind, "unchanged")
  assert.equal(readFileSync(repeated.path, "utf8"), text)
  assert.equal(shape(text + "changed").kind, "long")
  dedup.compacted("s")
  assert.equal(shape(text).kind, "long")
})
test("HXR-332 client disconnect after usage retains measured price once", async (t) => {
  process.env.KRIYA_HOME = temp(t)
  const rows = []
  const relay = await startGatewayProxy({
    offline: "off",
    encode: false,
    routes: { "own-1": { provider: "openrouter", model: "a/b", url: "https://example.invalid/v1" } },
    onAnswer: answerLedger(() => {}, { write: (kind, row) => rows.push({ kind, ...row }) }),
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"id":"a","usage":{"prompt_tokens":8,"completion_tokens":2,"cost":0.002}}\n\n'))
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  })
  t.after(() => relay.close())
  const response = await fetch(relay.url + "/api/harness/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "own-1", messages: [], stream: true }),
  })
  const reader = response.body.getReader()
  await reader.read()
  await reader.cancel()
  for (let i = 0; !rows.length && i < 100; i++) await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(
    rows.map((r) => [r.outcome, r.cost]),
    [["aborted", 2000]],
  )
  assert.equal(rows[0].transport, "aborted")
  assert.equal(rows[0].providerOutcome, "completed")
  assert.equal(rows[0].billing, "reported")
})
test("HXR-333 unfinished tools stop animating even when turn/end precedes idle", async () => {
  const store = createActivityStore(),
    session = { id: "s" },
    agent = { session, id: "s" }
  store.sessionEvent(session, { type: "turn/start" })
  store.preExecute({ agent, name: "bash", callId: "1" })
  store.sessionEvent(session, { type: "turn/end", data: { reason: { kind: "blocked" } } })
  store.status({ agent, status: "idle" })
  const s = await store.snapshot("s")
  assert.equal(s.activities[0].status, "stopped")
  assert.equal(s.label, "Stopped")
})
test("HXR-334 empty served guidance recovers only a matching shipped cartridge version", async () => {
  const { cartridgeSource } = await import("../src/cartridges.js")
  const c = { id: "kriya-role-qa", version: "1" }
  const source = cartridgeSource({
    device: () => ({}),
    request: async () => ({ ok: true, text: async () => "  " }),
    bundled: () => [{ ...c, body: "Test guidance" }],
  })
  assert.equal(await source.body(c), "Test guidance")
  assert.equal(await source.body({ ...c, version: "2" }), undefined)
})
test("HXR-335 context controls explain the large-window default and override", async () => {
  const { SCOPE_NOTE } = await import("../plugins/compact-controls/index.js")
  assert.match(SCOPE_NOTE, /240,000.*64,000.*override/i)
})
test("HXR-336 unpriced stream keeps its answer ID to avoid double counting", async (t) => {
  process.env.KRIYA_HOME = temp(t)
  const rows = []
  const relay = await startGatewayProxy({
    offline: "off",
    encode: false,
    routes: { "own-1": { provider: "openrouter", model: "a/b", url: "https://example.invalid/v1" } },
    onAnswer: answerLedger(() => {}, { write: (kind, row) => rows.push({ kind, ...row }) }),
    fetchImpl: async () =>
      new Response('data: {"id":"gen-99","choices":[]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } }),
  })
  t.after(() => relay.close())
  await (
    await fetch(relay.url + "/api/harness/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "own-1", messages: [], stream: true }),
    })
  ).text()
  assert.deepEqual(
    rows.map((r) => [r.id, r.outcome, r.cost]),
    [["gen-99", "uncounted", undefined]],
  )
  assert.equal(rows[0].providerOutcome, "completed")
  assert.equal(rows[0].billing, "unpriced")
  const { joinRequests } = await import("../src/activity-stats.js")
  const combined = joinRequests([
    { ...rows[0], t: 10, z: 0 },
    { kind: "request", t: 11, z: 0, id: "gen-99", input: 100, output: 10 },
  ])
  assert.equal(combined.length, 1)
  assert.equal(combined[0].input, 100)
})
test("HXR-337 refusals before tools/pre-execute count toward both totals", async () => {
  const store = createActivityStore(),
    session = { id: "s" }
  store.sessionEvent(session, { type: "turn/start", data: { turn: 1 } })
  store.sessionEvent(session, { type: "tool/result", data: { message: { toolCallId: "policy", isError: true } } })
  const s = await store.snapshot("s")
  assert.equal(s.telemetry.failed, 1)
  assert.equal(s.telemetry.tools, 1)
})

test("HXR-338 only large context-engine launches layer the compaction policy over the historical profile", async (t) => {
  const { dshArgs } = await import("../src/launch.js")
  const { ensureProfile, PROFILES } = await import("../src/profiles.js")
  const { spawnSync } = await import("node:child_process")
  const { DSH_BIN } = await import("../src/paths.js")
  const home = temp(t)
  process.env.KRIYA_HOME = home
  const env = { ...process.env, DSH_HOME: home, KRIYA_CONTEXT_ENGINE: "on", KRIYA_OWN_MODELS: JSON.stringify([{ id: "own-1", contextWindow: 1048576 }]) }
  const flags = ["--dump-config"]
  for (const profile of Object.keys(PROFILES)) {
    const dir = ensureProfile(profile)
    const original = [DSH_BIN, "--profile", profile, ...flags]
    const args = (overrides = {}) => dshArgs(profile, flags, { ...env, ...overrides })
    assert.deepEqual(args({ KRIYA_CONTEXT_ENGINE: "off" }), original)
    assert.deepEqual(args({ KRIYA_OWN_MODELS: '[{"id":"own-1","contextWindow":262144}]' }), original)
    assert.deepEqual(args({ KRIYA_COMPACT_CONTROLS: "on", KRIYA_COMPACT_THRESHOLD: "0.6" }), original)
    const dump = spawnSync(process.execPath, args(), { env, encoding: "utf8" })
    assert.equal(dump.status, 0, dump.stderr)
    const policy = /thresholdRatio: 60000\s*\/\s*l.headroomTokens/g
    assert.equal(dump.stdout.match(policy)?.length, 3)
    const expected = readFileSync(join(ROOT, "expected", profile + ".dump.yml"), "utf8")
    assert.equal(expected.match(policy), null)
    // Ignore only loader attribution comments and line wrapping. Every other config must stay intact.
    const flat = text => text.replace(/^#.*$/gm, "").replace(/\s+/g, " ").trim()
    const addition = flat(readFileSync(args()[4], "utf8")).match(/, \.\.\.\(process\.env\.KRIYA_CONTEXT_ENGINE .*? : \{\}\)/)[0]
    assert.equal(flat(dump.stdout).replaceAll(addition, ""), flat(expected))
    writeFileSync(join(dir, "cordis.patch.yml"), "- id: compaction-basic\n  config:\n    auto: false\n")
    assert.deepEqual(args(), original)
  }
})
