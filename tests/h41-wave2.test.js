import test from "node:test"
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const trace = ["open", "cancel", "grant", "open", "grant", "final", "final"].map((event, i) => ({
  build: 1,
  seq: i + 1,
  delta: i,
  event,
  opaqueCall: (i < 3 ? "a" : "b").repeat(32),
  policyClass: i < 3 ? "tool" : "ledger",
  status: "ok",
  usageShape: "none",
  expectedTransition: ["pending", "cancelled", "ignored", "pending", "dispatch", "account", "ignored"][i],
}))
test("H41-04 cancellation, duplicate finals, virtual time and independent history", async () => {
  const { replay } = await import("../src/decision-replay.js")
  const old = process.env.TZ
  try {
    process.env.TZ = "Asia/Kolkata"
    const out = replay(trace)
    process.env.TZ = "America/Chicago"
    assert.deepEqual(replay(trace), out)
    assert.deepEqual(
      out.transitions.map((x) => x.transition),
      trace.map((x) => x.expectedTransition)
    )
    assert.equal(out.transitions.at(-1).at, 21)
    assert.equal(out.policyDivergence, null)
    assert.equal(out.historyDivergence, null)
    const changed = structuredClone(trace)
    changed[2].expectedTransition = "dispatch"
    assert.equal(replay(changed).historyDivergence.seq, 3)
    assert.equal(replay(changed).policyDivergence, null)
  } finally {
    if (old === undefined) delete process.env.TZ
    else process.env.TZ = old
  }
})
test("H41-04 refuses adapters, bad sequences, unsupported builds and unmatched calls", async () => {
  const { replay } = await import("../src/decision-replay.js")
  for (const name of ["shell", "network", "file"]) assert.throws(() => replay(trace, { adapters: { [name]: () => assert.fail() } }), /adapter/)
  for (const change of [{ seq: undefined }, { build: 2 }, { opaqueCall: "c".repeat(32) }]) {
    const bad = structuredClone(trace)
    Object.assign(bad[1], change)
    assert.throws(() => replay(bad))
  }
})
test("H41-04 protected opt-in metadata only and explicit deletion", async (t) => {
  const { capture, replay, deleteCapture, readCapture } = await import("../src/decision-replay.js")
  const home = mkdtempSync(join(tmpdir(), "capture-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const opts = { home, cwd: process.cwd(), session: "secret-session", env: {} }
  assert.equal(capture(opts), null)
  opts.env.KRIYA_RUN_RECORD = "on"

  const log = capture(opts)
  log("open", "secret-id", { headers: "secret" })
  log("grant", "secret-id", { command: "secret" })
  const rows = readCapture(opts)
  assert.doesNotMatch(JSON.stringify(rows) + readdirSync(home, { recursive: true }), /secret/)
  assert.equal(replay(rows).transitions[1].transition, "dispatch")
  deleteCapture(opts)
  assert.deepEqual(readCapture(opts), [])
  if (process.platform === "win32") return
  chmodSync(home, 0o777)
  assert.equal(capture(opts), null)
})
const lines = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i).padStart(3, "0") + "\n").join("")
test("H41-06 union, history, changed line, compaction and UTF-8 CRLF parity", async () => {
  const { resultOverlap } = await import("../src/result-overlap.js")
  const m = resultOverlap()
  const read = (id, text) => m.shape({ id, text, tool: "read", version: "v1" })
  const request = (...items) => m.request(items.map(([id, text]) => ({ id, text })))
  const a = lines(1, 100),
    b = lines(51, 150)
  read("a", a)
  assert.equal(request(["a", a]).freshRepeatBytes, 0)
  read("b", b)
  const second = request(["a", a], ["a", a], ["b", b])
  assert.equal(second.freshRepeatBytes, 50 * 4)
  assert.equal(second.historyBytes, 400)
  assert.equal(request(["b", b]).historyBytes, 400)
  assert.equal(request().historyBytes, 0)
  const changed = b.replace("075", "XXY").replaceAll("\n", "\r\n")
  read("c", changed)
  assert.equal(request(["c", changed]).freshRepeatBytes, 99 * 4)
  read("d", "é\n")
  request(["d", "é\n"])
  read("e", "é\r\n")
  assert.equal(request(["e", "é\r\n"]).freshRepeatBytes, 3)
})
test("H41-06 only totals leave the meter, secret tools and evictions reduce coverage", async () => {
  const { resultOverlap } = await import("../src/result-overlap.js")
  const m = resultOverlap({ maxResults: 1 })
  for (const id of ["a", "b"]) m.shape({ id, tool: "read", text: "secret text" })
  m.shape({ id: "c", tool: "bash", text: "secret text" })
  const r = m.request([{ id: "c", text: "secret text" }])
  assert.equal(r.coverage, "partial")
  assert.equal(r.freshRepeatBytes, 0)
  assert.deepEqual(Object.keys(r).sort(), ["class", "coverage", "freshRepeatBytes", "historyBytes", "omittedBytes", "requestOrdinal"])
})
test("H41-04 a disconnected relay releases a late grant without sending", { timeout: 5000 }, async (t) => {
  const { startGatewayProxy } = await import("../src/gateway-proxy.js")
  const { BASE_PATH } = await import("../src/api.js")
  const ready = Promise.withResolvers(),
    cancelled = Promise.withResolvers(),
    grant = Promise.withResolvers(),
    released = Promise.withResolvers()
  let sent = 0
  const gateway = await startGatewayProxy({
    target: "https://invalid.example",
    encode: false,
    replayContext: { env: {} },
    governor: {
      acquire({ signal }) {
        ready.resolve()
        signal.addEventListener("abort", () => cancelled.resolve())
        return grant.promise
      },
    },
    fetchImpl: () => {
      sent++
      return new Response("{}")
    },
  })
  t.after(() => gateway.close())
  const abort = new AbortController()
  const request = fetch(gateway.url + BASE_PATH + "/chat/completions", { method: "POST", body: "{}", signal: abort.signal }).catch(() => {})
  await ready.promise
  abort.abort()
  await cancelled.promise
  grant.resolve(() => released.resolve())
  await released.promise
  await request
  await new Promise((r) => setImmediate(r))
  assert.equal(sent, 0)
})
test("H41-04 duplicate finish chunks write one request", async () => {
  const { activityRecorder } = await import("../src/activity-ledger.js")
  const writes = []
  const recorder = activityRecorder({ headerOf: () => ({}), ledger: { write: (...args) => writes.push(args) }, env: {} })
  const source = async function* () {
    yield { type: "usage", usage: { inputTokens: 4 } }
    for (const responseId of ["first", "second"]) yield { type: "finish", replayState: { response: { responseId } } }
  }
  await Array.fromAsync(recorder.stream({ sessionId: "s", model: "test" }, source))
  assert.equal(writes.length, 1)
  assert.equal(writes[0][1].id, "first")
})
test("H41-06 composed read and grep overlap stays local and separated by project", async () => {
  const { waveDEngines } = await import("../plugins/loop/index.js")
  const { overlapTotals } = await import("../src/activity-stats.js")
  const hooks = {}
  waveDEngines(
    {
      on: (k, fn) => {
        hooks[k] = fn
      },
      systemPrompt: { section() {} },
    },
    { host: {}, env: { KRIYA_CONTEXT_ENGINE: "on" } }
  )
  const session = { id: "overlap", header: { cwd: process.cwd() } }
  const messages = []
  for (const [id, name] of [
    ["1", "read"],
    ["2", "grep"],
  ]) {
    const content = [{ type: "text", text: "α\nβ\n" }]
    const accepted = { kind: "accept" }
    assert.equal(await hooks["tools/post-execute"]({ name, agent: { session }, toolCallId: id }, { content }, async () => accepted), accepted)
    messages.push({ role: "tool", toolCallId: id, content })
    hooks["llm/stream"]({ sessionId: session.id, messages }, () => {})
  }
  const rows = overlapTotals(process.cwd(), session.id)
  assert.equal(rows.at(-1).freshRepeatBytes, 6)
  assert.equal(rows.at(-1).historyBytes, 6)
  assert.deepEqual(overlapTotals("/other", session.id), [])
})
test("H41-06 equal lines use source offsets, omitted bytes and evictions are explicit", async () => {
  const { resultOverlap } = await import("../src/result-overlap.js")
  const m = resultOverlap({ maxResults: 2 })
  const text = "x\n".repeat(100)
  for (const [id, offset] of [
    ["a", 1],
    ["b", 51],
  ])
    m.shape({ id, text, tool: "read", source: "log", version: "1", offset })
  assert.equal(
    m.request([
      { id: "a", text },
      { id: "b", text },
    ]).freshRepeatBytes,
    100
  )
  m.shape({ id: "c", text: "hi", originalBytes: 111, tool: "read" })
  const r = m.request([{ id: "c", text: "hi" }])
  assert.equal(r.coverage, "partial")
  assert.equal(r.omittedBytes, 109)
})
test("H41-04 offline adapters all fail on use", async () => {
  const { offlineAdapters } = await import("../src/decision-replay.js")
  for (const kind of ["shell", "network", "file"]) assert.throws(() => offlineAdapters[kind](), /adapters/)
})
test("H41-06 secret file reads do not enter the comparison index", async () => {
  const { resultOverlap } = await import("../src/result-overlap.js")
  const meter = resultOverlap()
  const text = "same\n"
  meter.shape({ id: "key", text, tool: "read", source: "config/.env.local" })
  assert.equal(meter.request([{ id: "key", text }]).coverage, "partial")
  meter.shape({ id: "normal", text, tool: "read", source: "log.txt" })
  assert.equal(meter.request([{ id: "normal", text }]).freshRepeatBytes, 0)
})

test("Audit H41-04 ignored late denial cannot erase an already granted accounting event", async () => {
  const { replay } = await import("../src/decision-replay.js")
  const rows = ["open", "grant", "deny", "final"].map((event, i) => ({
    event,
    build: 1,
    seq: i + 1,
    delta: 0,
    opaqueCall: "a".repeat(32),
    policyClass: "ledger",
    status: "ok",
    usageShape: "none",
    expectedTransition: ["pending", "dispatch", "ignored", "account"][i],
  }))
  assert.equal(replay(rows).policyDivergence, null)
})

test("Audit H41-06 a reused call ID from a secret read never counts as public history", async () => {
  const { resultOverlap } = await import("../src/result-overlap.js")
  const m = resultOverlap()
  m.shape({ id: "x", tool: "read", source: "index.js", text: "abc" })
  m.request([{ id: "x", text: "abc" }])
  m.shape({ id: "x", tool: "read", source: ".env", text: "sensitive" })
  const row = m.request([{ id: "x", text: "sensitive" }])
  assert.equal(row.historyBytes, 0)
  assert.equal(row.coverage, "partial")
})

test("tool replay records one final status on each exit", async t => {
  const { waveDEngines } = await import("../plugins/loop/index.js")
  const { readCapture, replay } = await import("../src/decision-replay.js")
  const home = mkdtempSync(join(tmpdir(), "tool-replay-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const hooks = {}
  const env = { KRIYA_RUN_RECORD: "on" }
  waveDEngines({ on: (name, fn) => { hooks[name] = fn } }, { home, env })
  for (const kind of ["ok", "reject", "block", "error", "abort"]) {
    const session = { id: kind, header: { cwd: process.cwd() } }
    const controller = new AbortController()
    const call = hooks["tools/pre-execute"]({ agent: { session }, signal: controller.signal }, async () => {
      if (kind === "error") throw Error("failed")
      if (kind === "abort") controller.abort()
      return { kind }
    })
    if (kind === "error") await assert.rejects(call, /failed/)
    else assert.equal((await call).kind, kind === "abort" ? "reject" : kind)
    const rows = readCapture({ home, env, session: kind, cwd: session.header.cwd })
    if (kind === "abort") assert.deepEqual([rows.at(-2).event, rows.at(-2).expectedTransition, rows.at(-1).status], ["grant", "ignored", "stopped"])
    assert.equal(rows.at(-1).event, "final")
    assert.deepEqual(rows.filter(r => r.event === "final").map(r => r.status), [kind === "ok" || kind === "error" ? kind : "stopped"])
    assert.equal(replay(rows).historyDivergence, null)
  }
})
