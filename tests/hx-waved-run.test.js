import assert from "node:assert/strict"
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { cacheTracker } from "../plugins/context/index.js"
import { waveDEngines } from "../plugins/loop/index.js"
import { confirmChecker } from "../src/diagnostics.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { folder, spikeRun, toolNames } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Wave D on the real pinned DSH with a scripted model (fake Kriya): PT-CTX-01, HXT-SIL for every wave D
// engine, and the context-engine + tool-search pair. Nothing leaves this machine.

const toolResults = (body) => body.messages.filter((m) => m.role === "tool").length
const compacting = (body) => JSON.stringify(body.messages.at(-1) ?? "").includes("acting as a compaction engine")
const systemOf = (body) => JSON.stringify(body.messages.filter((m) => m.role === "system"))
const has = (body, text) => JSON.stringify(body.messages).includes(text)
const RECORD = { KRIYA_RUN_RECORD: "on" }

const CONSTRAINTS = ["You must name the output file out-7731.txt.", "Never delete anything under keep/.", "Always use tabs for indentation."]

test("PT-CTX-01: after a compaction that forgets them, every quoted constraint is still in context (context-engine on); off, they are lost", { timeout: 600_000 }, async () => {
  const arm = async (env) => {
    let refused = false
    const big = "x".repeat(3000)
    const { run, chats } = await spikeRun({
      job: `Do the task. ${CONSTRAINTS.join(" ")}`,
      env,
      fake: {
        models: ["budget"],
        modelLimits: { budget: { contextWindow: 32768, maxOutputTokens: 16384 } },
      },
      chat: (body) => {
        if (compacting(body)) return { content: "## Primary Request and Intent\n- do the task\n\n## Current Work\n- echo commands ran" }
        if (!body.tools?.length) return { content: "Title" }
        if (toolResults(body) < 3) return { toolCall: { name: "bash", args: { command: `echo ${big}-${toolResults(body)}`, description: "Run it" } } }
        if (!refused) {
          refused = true
          return { error: { status: 400, error: "context_length_exceeded", message: "The conversation is longer than the model's context window." } }
        }
        return { content: "Finished." }
      },
    })
    const summary = chats.findIndex((c) => compacting(c.body))
    const after = chats.slice(summary + 1).filter((c) => c.body.tools?.length && !compacting(c.body))
    return { exit: run.code, stderr: run.stderr.slice(-400), compacted: summary >= 0, after: after.length, kept: CONSTRAINTS.map((c) => after.length > 0 && after.every((r) => has(r.body, c))) }
  }
  const off = await arm({ KRIYA_ANCHOR: "off" })
  const on = await arm({ KRIYA_ANCHOR: "off", KRIYA_CONTEXT_ENGINE: "on" })
  const report = JSON.stringify({ off, on })
  console.log(`PT-CTX-01 ${report}`)
  for (const r of [off, on]) {
    assert.equal(r.exit, 0, report)
    assert.ok(r.compacted && r.after > 0, report)
  }
  assert.deepEqual(on.kept, [true, true, true], report)
  assert.ok(off.kept.some((k) => !k), report)
})

test("HXT-SIL-context-engine: on → an engine event; a missing seam throws at load naming it", { timeout: 300_000 }, async () => {
  const { run, home } = await spikeRun({ env: { ...RECORD, KRIYA_CONTEXT_ENGINE: "on" }, chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.ok(recordedEvents(home).some((e) => e.kind === "engine" && e.engine === "context-engine"))
  assert.throws(() => waveDEngines({ on() {} }, { env: { KRIYA_CONTEXT_ENGINE: "on" } }), /ctx\.systemPrompt is missing; context-engine/)
  assert.throws(() => waveDEngines({ on() {} }, { env: { KRIYA_DIAGNOSTICS: "on" } }), /ctx\.shell is missing; diagnostics/)
  assert.throws(() => waveDEngines({ on() {} }, { env: { KRIYA_TOOL_REPAIR: "on" } }), /ctx\.tools is missing; tool-repair/)
  // All off: nothing registered
  const seen = []
  assert.deepEqual(waveDEngines({ on: (name) => seen.push(name) }, { env: {} }), {})
  assert.deepEqual(seen, [])
})

test("HXT-SIL-tool-repair: on → an engine event, and a near-miss tool name gets 'did you mean' in the next request", { timeout: 300_000 }, async () => {
  let next
  const { run, home } = await spikeRun({
    env: { ...RECORD, KRIYA_TOOL_REPAIR: "on" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "t" }
      if (toolResults(body) === 0) return { toolCall: { name: "Read", args: { file_path: "a.txt" } } }
      next ??= JSON.stringify(body.messages.at(-1))
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const events = recordedEvents(home)
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "tool-repair"), JSON.stringify(events))
  assert.match(next, /Did you mean `read`\?/)
  assert.ok(events.some((e) => e.kind === "repair" && e.tool === "Read"))
})

test("HXT-SIL-route-policy: on without orchestra levels → a skip with why; with them → an engine event", { timeout: 300_000 }, async () => {
  const chat = (body) => (body.tools?.length ? { content: "Done." } : { content: "t" })
  const a = await spikeRun({ env: { ...RECORD, KRIYA_ROUTE_POLICY: "on" }, chat })
  assert.equal(a.run.code, 0, a.run.stderr.slice(-800))
  const skip = recordedEvents(a.home).find((e) => e.kind === "skip" && e.engine === "route-policy")
  assert.match(skip?.reason ?? "", /no orchestra levels/)
  const b = await spikeRun({ env: { ...RECORD, KRIYA_ROUTE_POLICY: "on", KRIYA_ORCHESTRA: "on" }, fake: { models: ["budget", "balanced"], orchestra: { head: "balanced", worker: "budget" } }, chat })
  assert.equal(b.run.code, 0, b.run.stderr.slice(-800))
  assert.ok(recordedEvents(b.home).some((e) => e.kind === "engine" && e.engine === "route-policy"), JSON.stringify(recordedEvents(b.home)))
})

function mcpServer(count) {
  const dir = mkdtempSync(join(tmpdir(), "kriya-ts-run-"))
  writeFileSync(
    join(dir, "server.js"),
    `const tools = Array.from({ length: ${count} }, (_, i) => ({ name: "t" + i, description: i === 7 ? "Look up an order by its number." : "Tool number " + i + ".", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } }))
let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => {
  buf += d
  let i
  while ((i = buf.indexOf("\\n")) !== -1) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...o }) + "\\n")
    if (m.method === "initialize") send({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "f", version: "1" }, capabilities: { tools: {} } } })
    else if (m.method === "tools/list") send({ result: { tools } })
    else if (m.method === "tools/call") send({ result: { content: [{ type: "text", text: "order 42 shipped" }] } })
    else if (m.id !== undefined && m.method) send({ error: { code: -32601, message: "no" } })
  }
})`,
  )
  return { id: "shop", name: "Shop", transport: "stdio", command: process.execPath, args: [join(dir, "server.js")], trust: "allow" }
}

test("HXT-SIL-tool-search and the context-engine + tool-search pair: a deferred tool becoming callable is one cache:expose, never a cache:break", { timeout: 300_000 }, async () => {
  // Below the limits: a skip with why
  const small = freshHome()
  writeFileSync(join(small, "mcp-servers.json"), JSON.stringify({ servers: [mcpServer(3)] }))
  const a = await spikeRun({ home: small, env: { ...RECORD, KRIYA_TOOL_SEARCH: "on", KRIYA_CONTEXT_ENGINE: "on" }, chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }) })
  assert.equal(a.run.code, 0, a.run.stderr.slice(-800))
  assert.match(recordedEvents(small).find((e) => e.kind === "skip" && e.engine === "tool-search")?.reason ?? "", /below the limits \(3 tools/)
  // Past them: deferred, found, called
  const home = freshHome()
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [mcpServer(20)] }))
  const { run, chats } = await spikeRun({
    home,
    env: { ...RECORD, KRIYA_TOOL_SEARCH: "on", KRIYA_CONTEXT_ENGINE: "on" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "t" }
      const n = toolResults(body)
      if (n === 0) return { toolCall: { name: "tool_search", args: { query: "order number" } } }
      if (n === 1 && toolNames(body).includes("mcp__shop__t7")) return { toolCall: { name: "mcp__shop__t7", args: { q: "42" } } }
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const agent = chats.filter((c) => c.body.tools?.length)
  assert.ok(!toolNames(agent[0].body).some((t) => t.startsWith("mcp__shop__")), "deferred at first")
  assert.ok(toolNames(agent[0].body).includes("tool_search"))
  assert.ok(toolNames(agent[1].body).includes("mcp__shop__t7"), "callable on the next request")
  assert.ok(has(agent[2].body, "order 42 shipped"))
  const events = recordedEvents(home)
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "tool-search"))
  // One search exposed at most 5 tools, each recorded once as cache:expose (the best match among them)
  const cache = events.filter((e) => e.kind === "cache")
  assert.ok(cache.length >= 1 && cache.length <= 5 && cache.every((e) => e.event === "expose"), JSON.stringify(cache))
  assert.ok(cache.some((e) => e.tool === "mcp__shop__t7"))
  assert.equal(new Set(cache.map((e) => e.tool)).size, cache.length)
  // The break detector on the exact requests DSH sent: one expose per exposed tool, and tool_search's
  // shorter list in the same request counts as part of that exposure, never a break
  const seen = []
  const tracker = cacheTracker({ sections: new Map(), onEvent: (_id, e) => seen.push(e) })
  for (const c of agent) tracker.request("s", { messages: c.body.messages, tools: c.body.tools.map((t) => ({ name: t.function?.name ?? t.name, description: t.function?.description ?? t.description, parameters: t.function?.parameters ?? t.parameters })) })
  assert.ok(seen.some((e) => e.event === "expose" && e.tool === "mcp__shop__t7"), JSON.stringify(seen))
  assert.deepEqual(seen.filter((e) => e.event === "break"), [], JSON.stringify(seen))
})

test("HXR-40: waveDEngines records headless cache:break on stable section or tool changes, ignores volatile sections and exposes, skips web profile", async () => {
  const home = freshHome()
  const dir = folder()
  const prior = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  try {
    const makeCtx = (profileName) => {
      const listeners = new Map()
      return {
        listeners,
        get: (k) => (k === "profileContext" ? { name: profileName } : undefined),
        on: (event, fn) => listeners.set(event, [...(listeners.get(event) ?? []), fn]),
        systemPrompt: { section() {} },
      }
    }
    // Web profile (kriya): kriya-context owns cache tracking, so waveDEngines skips it
    const webCtx = makeCtx("kriya")
    waveDEngines(webCtx, { host: {}, folders: new WeakMap(), builders: new Set(), readOnly: () => false, env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_RUN_RECORD: "on" } })
    assert.equal(webCtx.listeners.has("system-prompt/assemble"), false)

    // Headless profile (kriya-run): registers system-prompt/assemble and writes cache:break to the run record
    const runCtx = makeCtx("kriya-run")
    waveDEngines(runCtx, { host: {}, folders: new WeakMap(), builders: new Set(), readOnly: () => false, env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_RUN_RECORD: "on" } })
    const emit = async (name, ...args) => {
      for (const fn of runCtx.listeners.get(name) ?? []) await fn(...args)
    }
    await emit("agent/created", { agent: { id: "a1", session: { id: "s-hxr40", header: { cwd: dir } } } })
    const long = "s".repeat(60)
    const assemble = (sections) => emit("system-prompt/assemble", {}, {}, async () => ({ sections }))
    const stream = (opts) => emit("llm/stream", { sessionId: "s-hxr40", ...opts }, () => {})
    const baseTool = { name: "read", description: "Read", parameters: {} }
    await assemble([{ name: "tool:bash", text: `Bash v1 ${long}` }, { name: "kriya:loop-state", text: `State v1 ${long}` }])
    await stream({ messages: [{ role: "system", content: `Bash v1 ${long}\nState v1 ${long}` }], tools: [baseTool] })
    // Volatile section change and tool addition (expose): neither writes cache:break or duplicate cache:expose
    await assemble([{ name: "tool:bash", text: `Bash v1 ${long}` }, { name: "kriya:loop-state", text: `State v2 ${long}` }])
    await stream({ messages: [{ role: "system", content: `Bash v1 ${long}\nState v2 ${long}` }], tools: [baseTool, { name: "mcp__a__x", description: "X", parameters: {} }] })
    assert.deepEqual(recordedEvents(home).filter((e) => e.kind === "cache"), [])
    // Stable section change: writes cache:break
    await assemble([{ name: "tool:bash", text: `Bash v2 ${long}` }, { name: "kriya:loop-state", text: `State v2 ${long}` }])
    await stream({ messages: [{ role: "system", content: `Bash v2 ${long}\nState v2 ${long}` }], tools: [baseTool, { name: "mcp__a__x", description: "X", parameters: {} }] })
    // Existing tool schema change: writes cache:break for tools
    await stream({ messages: [{ role: "system", content: `Bash v2 ${long}\nState v2 ${long}` }], tools: [{ ...baseTool, description: "Read changed" }, { name: "mcp__a__x", description: "X", parameters: {} }] })
    const breaks = recordedEvents(home).filter((e) => e.kind === "cache")
    assert.deepEqual(breaks.map((e) => [e.event, e.section, e.engine]), [
      ["break", "tool:bash", "context-engine"],
      ["break", "tools", "context-engine"],
    ])
  } finally {
    if (prior === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = prior
  }
})

test("HXT-SIL-diagnostics: unconfirmed → a skip; confirmed → the checker runs through ctx.shell and its output reaches the next request", { timeout: 300_000 }, async () => {
  const fixture = () => {
    const dir = folder({ "tsconfig.json": "{}" })
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true })
    mkdirSync(join(dir, "src"))
    const tsc = join(dir, "node_modules", ".bin", "tsc")
    writeFileSync(tsc, "#!/bin/sh\necho \"src/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\"\nexit 2\n")
    chmodSync(tsc, 0o755)
    if (process.platform === "win32") writeFileSync(`${tsc}.cmd`, "@echo off\r\necho src/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\r\nexit /b 2\r\n")
    return dir
  }
  const script = () => {
    let next
    return {
      chat: (body) => {
        if (!body.tools?.length) return { content: "t" }
        if (toolResults(body) === 0) return { toolCall: { name: "write", args: { file_path: "src/a.ts", content: "const n: number = 'x'\n" } } }
        next ??= JSON.stringify(body.messages.at(-1))
        return { content: "Done." }
      },
      next: () => next,
    }
  }
  const s1 = script()
  const h1 = freshHome()
  const r1 = await spikeRun({ home: h1, dir: fixture(), env: { ...RECORD, KRIYA_DIAGNOSTICS: "on" }, chat: s1.chat })
  assert.equal(r1.run.code, 0, r1.run.stderr.slice(-800))
  assert.ok(recordedEvents(h1).some((e) => e.kind === "skip" && e.engine === "diagnostics" && e.reason === "unconfirmed"))
  assert.doesNotMatch(s1.next(), /Diagnostics after this edit/)
  const s2 = script()
  const h2 = freshHome()
  const dir = fixture()
  confirmChecker(dir, ["tsc"], h2)
  const r2 = await spikeRun({ home: h2, dir, env: { ...RECORD, KRIYA_DIAGNOSTICS: "on" }, chat: s2.chat })
  assert.equal(r2.run.code, 0, r2.run.stderr.slice(-800))
  assert.match(s2.next(), /Diagnostics after this edit:\\nTypeScript \(tsc --noEmit\):\\nsrc\/a\.ts\(1,7\): error TS2322/)
  const ran = recordedEvents(h2).find((e) => e.kind === "engine" && e.engine === "diagnostics" && e.checker === "tsc")
  assert.ok(ran, JSON.stringify(recordedEvents(h2)))
  console.log(`PT-DIAG-02 sample (fake checker through ctx.shell): ${ran.ms} ms`)
})
