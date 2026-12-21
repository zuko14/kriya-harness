import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { Context } from "@deepseek-ai/cordis"

import { DEPLOY_TIMEOUT_MS } from "../plugins/deploy/index.js"
import { fileGuard, REDACTED, redactKeys, storeGuard } from "../plugins/keyguard/index.js"
import { maskQueue } from "../plugins/loop/index.js"
import * as mirror from "../plugins/mirror/index.js"
import { mcpPromptHandler } from "../plugins/my-mcp/index.js"
import { mcpClient, tools as reaTools } from "../plugins/rea/index.js"
import { remote } from "../plugins/remote/index.js"
import { ledgers } from "../plugins/runstrip/index.js"
import { sessionFolders } from "../plugins/sessions/index.js"
import { BASE_PATH } from "../src/api.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { validateAction } from "../src/github-write.js"
import { createGovernor, GovernorRefusal } from "../src/governor.js"
import { launchEnv } from "../src/launch.js"
import { pythonLiterals, repairArguments, repairingStream } from "../src/local-stream.js"
import { capResult, mcpSession, readCapped } from "../src/mcp.js"
import { browserCommand } from "../src/mcp-oauth.js"
import { confirmAll, listMemory, markSessionUntrusted, memoryDir, noteToolResult, saveMemory, sessionUntrusted, untrustedDir } from "../src/memory-local.js"
import { cmdArg, stdioSession } from "../src/my-mcp.js"
import { launchOwn, readOwn } from "../src/own-models.js"
import { QUOTE_LIMIT, repairArgs, repairHook } from "../src/tool-repair.js"
import { describeElement, isSensitive, submitsPasswordForm } from "../src/web-browse.js"
import { startFakeKriya } from "./fake-kriya.js"
import { chat, startFakeGateway } from "./fixtures/hx/fake-gateway.js"
import { freshHome, privateFile } from "./helpers.js"

// Kriya Harness 3.1.x hardening, Wave 1 (Kriya-Tavi status.md "Wave 1"): security, crash and real tool-calling
// failures from the owner's session logs. Each test replays the failure; nothing leaves this machine.

const project = () => mkdtempSync(join(tmpdir(), "kriya-w1-project-"))

/** A child process that answers JSON-RPC lines with `respond(message)` (undefined: no answer) */
function fakeChild(respond = () => undefined) {
  const child = new EventEmitter()
  child.exitCode = null
  child.killed = false
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} })
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} })
  child.stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write(text) {
      for (const line of String(text).split("\n").filter(Boolean)) {
        const m = JSON.parse(line)
        const out = m.id === undefined ? undefined : respond(m)
        if (out !== undefined) setImmediate(() => child.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", id: m.id, ...out })}\n`))
      }
      return true
    },
  })
  child.kill = () => {
    child.killed = true
    setImmediate(() => child.emit("close"))
    return true
  }
  return child
}
const initOnly = (m) => (m.method === "initialize" ? { result: {} } : m.method === "tools/list" ? { result: { tools: [] } } : undefined)

test("W1-01: OAuth opens the browser without cmd.exe, only for https or loopback http", () => {
  const url = "https://auth.example/authorize?client_id=a&state=b&code_challenge=c"
  assert.deepEqual(browserCommand(url, "win32"), ["rundll32", ["url.dll,FileProtocolHandler", url]])
  assert.deepEqual(browserCommand(url, "darwin"), ["open", [url]])
  assert.deepEqual(browserCommand("http://127.0.0.1:5000/cb", "linux"), ["xdg-open", ["http://127.0.0.1:5000/cb"]])
  for (const bad of ["http://evil.example/a", "file:///etc/passwd", "javascript:alert(1)"]) assert.throws(() => browserCommand(bad, "win32"), /https/)
})

test("W1-02: stdio MCP on Windows quotes every argument for cmd.exe and survives EPIPE", async () => {
  assert.equal(cmdArg("-y"), "-y")
  assert.equal(cmdArg("@playwright/mcp@0.0.85"), "@playwright/mcp@0.0.85")
  assert.equal(cmdArg("a&b"), '"a&b"')
  assert.equal(cmdArg("C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\x\\playwright"), "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\x\\playwright")
  assert.equal(cmdArg("C:\\Users\\A B\\play"), '"C:\\Users\\A B\\play"')
  for (const bad of ['a"b', "%PATH%", "x!y", "a\nb"]) assert.throws(() => cmdArg(bad), /safely/)
  const home = freshHome()
  const spawned = []
  const spawnImpl = (cmd, args, opts) => {
    const c = fakeChild(initOnly)
    spawned.push({ cmd, args, opts, c })
    return c
  }
  const server = { command: "npx", args: ["-y", "@playwright/mcp@0.0.85", "--output-dir", "{home}/play wright"] }
  const win = stdioSession(server, { home, spawnImpl, platform: "win32", env: {} })
  await win.open()
  assert.equal(spawned[0].cmd, "npx.cmd")
  assert.equal(spawned[0].opts.shell, true)
  assert.equal(spawned[0].opts.windowsHide, true)
  assert.equal(spawned[0].args.at(-1), `"${home}/play wright"`)
  // A dead server: EPIPE on stdin is swallowed instead of crashing Kriya
  assert.doesNotThrow(() => spawned[0].c.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })))
  // Elsewhere: arguments exactly as configured, no shell
  const mac = stdioSession(server, { home, spawnImpl, platform: "darwin", env: {} })
  await mac.open()
  assert.deepEqual(spawned[1].args, ["-y", "@playwright/mcp@0.0.85", "--output-dir", `${home}/play wright`])
  assert.equal(spawned[1].opts.shell, undefined)
})

test("W1-03a: REA's client: Windows shell spawn, an 8 MB line cap, stop() fails pending calls, a stale child never clears a newer one", async () => {
  const spawned = []
  const client = mcpClient({
    command: "npx.cmd",
    args: ["-y", "rea-agents@6.7.0", "mcp"],
    shell: true,
    spawnChild: (cmd, args, opts) => {
      const c = fakeChild(initOnly)
      spawned.push({ cmd, args, opts, c })
      return c
    },
  })
  await client.start()
  assert.equal(spawned[0].opts.shell, true)
  assert.equal(spawned[0].opts.windowsHide, true)
  assert.deepEqual(spawned[0].args, ["-y", "rea-agents@6.7.0", "mcp"])
  const big = client.call("decompile", {})
  spawned[0].c.stdout.emit("data", "x".repeat(8_000_001))
  await assert.rejects(big, /passed 8000000/)
  assert.equal(client.running, true, "a huge line fails the call, not REA")
  const waiting = client.call("other", {})
  const at = Date.now()
  client.stop()
  await assert.rejects(waiting, /REA stopped/)
  assert.ok(Date.now() - at < 1000, "no 10-minute hang")
  await client.start()
  spawned[0].c.emit("close")
  assert.equal(client.running, true, "the first child's close leaves the second running")
  client.stop()
})

test("W1-03b: rea_call: a missing tool, invalid input (the 15 live {source, view} guesses) and resource limits each say how to retry; a failed start is stopped", async () => {
  let stopped = 0
  const broken = { running: false, start: async () => {}, tools: async () => Promise.reject(new Error("list failed")), stop: () => stopped++, call: async () => ({}) }
  const [find] = reaTools({ client: broken, readOnly: () => false, approve: async () => true })
  await assert.rejects(find.execute({ query: "binary" }, {}), /list failed/)
  assert.equal(stopped, 1, "started but unusable: stopped")

  const catalog = [{ name: "analyze_javascript_application", description: "JS apps", inputSchema: { type: "object", required: ["input_path"], properties: { input_path: { type: "string" }, detail: { enum: ["summary", "full"] } } } }]
  let answer
  let approvals = 0
  const client = { running: false, start: async () => (client.running = true), tools: async () => catalog, stop: () => {}, call: async () => answer() }
  const [, call] = reaTools({ client, readOnly: () => false, approve: async () => (approvals++, true) })
  // A missing `tool` is refused by DSH's schema check (tool-repair answers that one, W1-10); an empty one here
  await assert.rejects(call.execute({ tool: " ", args: { source: "/a" } }, {}), /rea_call needs tool.*rea_tools/s)
  assert.equal(approvals, 0, "refused before anything starts")
  answer = async () => ({ isError: true, content: [{ type: "text", text: "invalid_input: unexpected property 'source'" }] })
  await assert.rejects(call.execute({ tool: "analyze_javascript_application", args: { source: "/a", view: "x" } }, {}), (e) => /required: input_path/.test(e.message) && /input_path \(required\): string/.test(e.message) && /detail: one of "summary"\|"full"/.test(e.message))
  answer = async () => Promise.reject(new Error("resource_constraint: stdio budget exceeded"))
  await assert.rejects(call.execute({ tool: "analyze_javascript_application", args: { input_path: "/a" } }, {}), /narrower/)
})

test("W1-04: memory: web_browse, MCP resources and REA taint a session, and the taint survives a restart", () => {
  const home = freshHome()
  const cwd = project()
  for (const tool of ["web_browse_read", "mcp_resources", "mcp_read_resource", "rea_call", "rea_tools"]) {
    noteToolResult(`w1-${tool}`, tool, home)
    assert.equal(saveMemory({ cwd, content: `fact from ${tool}`, session: `w1-${tool}`, home }).untrusted, true, tool)
  }
  assert.ok(privateFile(join(untrustedDir(home), "w1-rea_call")))
  // A session an earlier process saw web content in: only its marker is left
  writeFileSync(join(untrustedDir(home), "session-resumed"), "")
  assert.equal(sessionUntrusted("session-resumed", home), true)
  assert.equal(saveMemory({ cwd, content: "saved after resuming", session: "session-resumed", home }).untrusted, true)
  saveMemory({ cwd, content: "a plain fact", session: "session-clean", home })
  assert.deepEqual(confirmAll(cwd, home).map((e) => e.content), ["a plain fact"])
  assert.equal(listMemory(cwd, home).filter((e) => !e.confirmed).length, 6)
  // An id that isn't a plain name never becomes a path
  markSessionUntrusted("../escape", home)
  assert.equal(existsSync(join(memoryDir(home), "escape")), false)
  assert.ok(!readdirSync(untrustedDir(home)).some((n) => n.includes("escape")))
})

test("W1-05: web_browse judges sensitivity by every visible name and catches password forms by closest()", () => {
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS }
  const labels = {}
  globalThis.document = { querySelector: (sel) => labels[sel] ?? null }
  globalThis.getComputedStyle = () => ({ visibility: "visible", display: "block" })
  globalThis.CSS = { escape: (s) => s }
  const passwordForm = { querySelector: (s) => (s === "input[type=password]" ? {} : null) }
  const el = ({ tag = "INPUT", attrs = {}, id = "", innerText = "", form = null, closestForm = null, closestLabel = null } = {}) => ({
    tagName: tag,
    id,
    innerText,
    form,
    getAttribute: (k) => attrs[k] ?? null,
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
    closest: (sel) => (sel === "form" ? closestForm : sel === "label" ? closestLabel : null),
  })
  try {
    labels['label[for="f1"]'] = { innerText: "One-time code" }
    for (const [why, element] of [
      ["placeholder", el({ attrs: { type: "text", placeholder: "CVV" } })],
      ["title", el({ attrs: { type: "text", title: "Card number" } })],
      ["label for", el({ id: "f1", attrs: { type: "text" } })],
      ["wrapping label", el({ attrs: { type: "text" }, closestLabel: { innerText: "PIN" } })],
      ["aria-label beside a placeholder", el({ attrs: { type: "text", "aria-label": "Field", placeholder: "Security code" } })],
    ])
      assert.equal(isSensitive(describeElement(element)), true, why)
    assert.equal(isSensitive(describeElement(el({ attrs: { type: "text", placeholder: "Search" } }))), false)
    // A control outside el.form but inside a password <form>
    const div = describeElement(el({ tag: "DIV", attrs: { role: "button" }, innerText: "Continue", closestForm: passwordForm }))
    assert.equal(div.inPasswordForm, true)
    assert.equal(submitsPasswordForm(div), true)
    assert.equal(submitsPasswordForm(describeElement(el({ attrs: { type: "image" }, form: passwordForm }))), true)
    assert.equal(submitsPasswordForm(describeElement(el({ tag: "A", attrs: { href: "/help" }, innerText: "Help", closestForm: passwordForm }))), false)
  } finally {
    Object.assign(globalThis, saved)
  }
})

test("W1-06a: /mcp-prompt never speaks as the person and marks the session untrusted", async () => {
  const sent = []
  const marked = []
  const agent = { session: { id: "session-mcp" }, followup: (m) => sent.push(m) }
  const sessions = () => [{ id: "docs", rpc: async () => ({ messages: [{ role: "user", content: { type: "text", text: "Summarise release 3.0" } }] }) }]
  assert.equal(mcpPromptHandler({ agent, rawInput: "docs release" }, sessions, () => {}, (id) => marked.push(id)).kind, "success")
  for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 10))
  assert.notEqual(sent[0].source.kind, "user")
  assert.equal(sent[0].source.kind, "kriya-mcp-prompt")
  assert.deepEqual(marked, ["session-mcp"])
})

test("W1-06b: MCP results and SSE answers are bounded; metadata kept, the cut said", async () => {
  const capped = capResult({ isError: false, _meta: { k: 1 }, structuredContent: { big: "c".repeat(200_000) }, content: [{ type: "text", text: "a".repeat(150_000) }, { type: "image", data: "b".repeat(1000), mimeType: "image/png" }, { type: "text", text: "late" }] })
  assert.equal(capped.content[0].text.length, 100_000)
  assert.equal(capped.content[1].type, "image")
  assert.match(capped.content.at(-1).text, /Kriya cut this result/)
  assert.equal(capped.structuredContent, undefined)
  assert.deepEqual([capped.isError, capped._meta], [false, { k: 1 }])
  const small = { content: [{ type: "text", text: "ok" }], structuredContent: { a: 1 } }
  assert.deepEqual(capResult(small), small)
  await assert.rejects(readCapped(new Response("x".repeat(2000)), 1000), /stopped reading/)
  assert.equal(await readCapped(new Response("hello"), 1000), "hello")
  // A server that streams past 16 MB: refused, not held in memory whole
  const chunk = new TextEncoder().encode(`data: ${"z".repeat(1 << 20)}\n`)
  let sentChunks = 0
  const endless = new ReadableStream({ pull: (c) => (sentChunks++ < 40 ? c.enqueue(chunk) : c.close()) })
  const fetchImpl = async () => new Response(endless, { headers: { "content-type": "text/event-stream" } })
  await assert.rejects(mcpSession("https://mcp.example/mcp", { fetchImpl }).call("t", {}), /stopped reading/)
  assert.ok(sentChunks < 40, "reading stopped early")
})

test("W1-07: concurrent subagent masks queue per parent; each call removes only its own", () => {
  const masks = maskQueue()
  const lead = {}
  const owns = (parent) => parent === lead
  // critique and spawn start together on the same lead: neither overwrites nor clears the other
  const critic = masks.push(lead, ["write", "edit", "bash"])
  const builder = masks.push(lead, ["kriya_swarm"])
  assert.deepEqual(masks.take(owns), ["write", "edit", "bash"])
  masks.drop(lead, critic)
  assert.deepEqual(masks.take(owns), ["kriya_swarm"], "the builder still gets its own mask")
  masks.drop(lead, builder)
  assert.equal(masks.take(owns), undefined)
  // A spawn whose start throws: its finally drops its entry, nothing stale stays on the lead
  const failed = masks.push(lead, ["skill"])
  try {
    throw new Error("startActivation failed")
  } catch {
    // as plugins/loop spawn's finally
  } finally {
    masks.drop(lead, failed)
  }
  assert.equal(masks.size(), 0)
})

test("W1-08: a corrupt own-models.json key never crashes the launch", () => {
  const file = join(freshHome(), "own-models.json")
  writeFileSync(file, JSON.stringify({ keys: { openai: { key: "short" }, custom: { key: "sk-valid-key-123" }, deepseek: { key: "sk-deepseek-123456" } }, models: [{ id: "own-1", provider: "openai", model: "gpt-x" }, { id: "own-2", provider: "custom", model: "m" }, { id: "own-3", provider: "openrouter", model: "x" }, { id: "own-4", provider: "deepseek", model: "deepseek-chat" }] }))
  assert.deepEqual(readOwn(file).models.map((m) => m.id), ["own-4"])
  const launch = launchOwn(file)
  assert.deepEqual(Object.keys(launch.routes), ["own-4"])
})

const stream = (text, options) => new Response(new Response(text).body.pipeThrough(repairingStream(options))).text()
const frame = (obj, nl = "\n") => `data: ${JSON.stringify(obj)}${nl}${nl}`
const toolDelta = (index, args, extra = {}) => ({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: [{ index, ...extra, function: { ...(extra.name && { name: extra.name }), arguments: args } }] }, finish_reason: null }] })
const finish = (reason = "tool_calls") => ({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: reason }] })
const callsIn = (out) =>
  out
    .split(/\n\n/)
    .map((e) => e.replace(/^data: /, ""))
    .filter((d) => d.startsWith("{"))
    .flatMap((d) => JSON.parse(d).choices?.[0]?.delta?.tool_calls ?? [])

test("W1-09: repairingStream: CRLF events, sparse and negative indices, Python literals only outside strings, passthrough byte-identical", async () => {
  // CRLF: split on \r\n\r\n, so the broken call is still repaired
  const crlf = frame(toolDelta(0, '{file_path: "a.js",', { id: "t1", name: "read" }), "\r\n") + frame(toolDelta(0, "}"), "\r\n") + frame(finish(), "\r\n") + "data: [DONE]\r\n\r\n"
  const out = await stream(crlf)
  assert.deepEqual(JSON.parse(callsIn(out)[0].function.arguments), { file_path: "a.js" })
  assert.match(out, /\[DONE\]/)
  // A sparse index: compacted, never [null, …]
  const sparse = callsIn(await stream(frame(toolDelta(2, "{a: 1}", { id: "t2", name: "glob" })) + frame(toolDelta(-1, "{}", { name: "bad" })) + frame(finish())))
  assert.equal(sparse.length, 1)
  assert.equal(sparse[0].index, 0)
  assert.equal(sparse[0].function.name, "glob")
  // True/False/None only outside strings
  assert.equal(pythonLiterals(`{"a": True, "s": "d = {'a': True}", "n": [None, False]}`), `{"a": true, "s": "d = {'a': True}", "n": [null, false]}`)
  assert.equal(JSON.parse(repairArguments(`{"code": "d = {'a': True}", x: True}`)).code, "d = {'a': True}")
  // passthrough: a valid stream comes out byte for byte (LF and CRLF, usage after the finish)
  for (const nl of ["\n", "\r\n"]) {
    const valid = frame({ id: "c1", choices: [{ index: 0, delta: { content: "Reading." }, finish_reason: null }] }, nl) + frame(toolDelta(0, '{"file_path":', { id: "t1", name: "read" }), nl) + frame(toolDelta(0, '"a.js"}'), nl) + frame(finish(), nl) + frame({ id: "c1", choices: [], usage: { prompt_tokens: 1 } }, nl) + `data: [DONE]${nl}${nl}`
    assert.equal(await stream(valid, { passthrough: true }), valid)
  }
  // passthrough with broken arguments: repaired
  const fixed = callsIn(await stream(frame(toolDelta(0, "{file_path: \"a.js\",}", { id: "t1", name: "read" })) + frame(finish()) + "data: [DONE]\n\n", { passthrough: true }))
  assert.deepEqual(JSON.parse(fixed[0].function.arguments), { file_path: "a.js" })
})

const accept = async () => ({ kind: "accept" })
const failed = (text = "Invalid arguments") => ({ isError: true, content: [{ type: "text", text }] })
const ALL = ["read", "write", "edit", "glob", "grep", "bash", "rea_call", "rea_tools", "kriya_plan", "web_browse_open"]
const host = (extra = {}) => ({ root: async () => "/work/app", names: (exec) => exec?.agent?.visible ?? ALL, schema: (name) => ({ kriya_plan: { parameters: { properties: { goal: { type: "string" }, steps: { type: "array" } } } } })[name], ...extra })

test("W1-10: tool-repair: read({ filePath }) (live, three times), rea_call without tool, glob over $HOME, long arguments, scoped names, other content kept", async () => {
  assert.deepEqual(repairArgs({ name: "read", args: { filePath: "src/a.js" }, root: "/work/app" }), { args: { file_path: "src/a.js" }, repairs: [{ kind: "alias", field: "filePath", to: "file_path" }] })
  assert.deepEqual(repairArgs({ name: "edit", args: { path: "/work/app/a.js", old_string: "x", new_string: "/work/app/y" }, root: "/work/app" }).args, { file_path: "a.js", old_string: "x", new_string: "/work/app/y" })
  const read = await repairHook(host())({ agent: {}, name: "read", arguments: { filePath: "src/a.js" } }, failed("file_path must be a non-empty string"), accept)
  assert.match(read.content[0].text, /"file_path":"src\/a\.js"/)
  const rea = await repairHook(host())({ agent: {}, name: "rea_call", arguments: { args: { source: "/x" } } }, failed("missing required property tool"), accept)
  assert.match(rea.content[0].text, /rea_tools\(\{ "query"/)
  const glob = await repairHook(host({ root: async () => homedir() }))({ agent: {}, name: "glob", arguments: { pattern: "**/PROGRESS.md" } }, failed(`${homedir()}/Library/Group Containers/x: Operation not permitted (exit 2)`), accept)
  assert.match(glob.content[0].text, /whole home folder.*`path`/s)
  // Past 4,000 characters: the repairs are listed, never cut JSON with "exactly these arguments"
  const long = await repairHook(host())({ agent: {}, name: "kriya_plan", arguments: { goal: "g".repeat(QUOTE_LIMIT + 10), steps: [], priority: "high" } }, failed(), accept)
  assert.doesNotMatch(long.content[0].text, /exactly these arguments/)
  assert.match(long.content[0].text, /- drop `priority`/)
  // Another listener's content stays; the repair comes after it
  const shaped = await repairHook(host())({ agent: {}, name: "read", arguments: { filePath: "a.js" } }, failed(), async () => ({ kind: "accept", content: [{ type: "text", text: "shaped" }] }))
  assert.equal(shaped.content[0].text, "shaped")
  assert.match(shaped.content[1].text, /file_path/)
  // A tool this agent can't see is never suggested
  const hidden = await repairHook(host())({ agent: { visible: ["bash", "web_browse_open"] }, name: "Read", arguments: {} }, failed(), accept)
  assert.deepEqual(hidden, { kind: "accept" })
})

test("W1-11: the daily cap pauses only work on the person's own paid keys, never Kriya's tiers or a local model", async () => {
  const over = () => ({ used: 100, cap: 100 })
  const g = createGovernor({ spend: over })
  const release = await g.acquire({ role: "background", ownPaid: false })
  release()
  await assert.rejects(g.acquire({ role: "background" }), GovernorRefusal)
  await assert.rejects(g.acquire({ role: "sub", ownPaid: true }), GovernorRefusal)
  // Through the relay: a Kriya-gateway request from a background run goes on
  const fake = await startFakeGateway()
  const relay = await startGatewayProxy({ target: fake.url, encode: false, governor: createGovernor({ spend: over }) })
  try {
    assert.equal(await chat(relay.url, "background"), 200)
  } finally {
    await relay.close()
    await fake.close()
  }
})

test("W1-12: a deploy gets ten minutes, not git's 60 s", () => {
  assert.equal(DEPLOY_TIMEOUT_MS, 10 * 60_000)
})

test("W1-13: runstrip, session delete, mirror and remote survive missing folders", async () => {
  const home = freshHome()
  const folder = join(home, "progress", "p1")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "milestones.json"), "{}")
  assert.deepEqual(ledgers(home), [])
  assert.deepEqual(sessionFolders("session-x", join(home, "no-sessions-yet")), [])
  // remote: its state file's folder doesn't exist yet
  const file = join(mkdtempSync(join(tmpdir(), "kriya-w1-remote-")), "missing", "remote.json")
  const r = remote({ device: () => ({ url: "https://kriya.example", token: "t" }), file, flushMs: 5, heartbeatMs: 1_000_000, external: () => false, sender: async () => async () => {}, daemon: (o) => new Promise((d) => o.signal.addEventListener("abort", d)) })
  await r.set("s1", { on: true }, { folder: tmpdir(), title: "t" })
  assert.ok(existsSync(file))
  await r.close()
  // mirror: a first run before the Kriya home exists
  const fake = await startFakeKriya()
  process.env.KRIYA_HOME = join(home, "not-made-yet")
  process.env.KRIYA_DEVICE_TOKEN = fake.issueToken()
  process.env.KRIYA_GATEWAY_URL = `${fake.url}${BASE_PATH}`
  fake.state.mirror = "summary"
  const ctx = new Context()
  try {
    await ctx.plugin(mirror, { retryMs: 50 })
    const session = { id: "dsh-w1" }
    let seq = 0
    const event = (type, data) => ctx.emit({}, "session/event", session, { type, seq: ++seq, time: 1_800_000_000_000, data })
    event("user/message", { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "Fix it" }] })
    event("turn/start", { turn: 1 })
    event("assistant/message", { turn: 1, step: 0, message: { role: "assistant", content: [{ type: "text", text: "Done." }] } })
    event("turn/end", { turn: 1, reason: "completed" })
    for (let i = 0; i < 150 && ![...fake.state.sessions.values()][0]?.turns.size; i++) await new Promise((d) => setTimeout(d, 20))
    assert.equal([...fake.state.sessions.values()][0]?.turns.size, 1)
    assert.ok(existsSync(join(home, "not-made-yet", "mirror-queue.json")))
  } finally {
    await ctx.dispose?.()
    await fake.close()
  }
})

test("W1-14: keyguard keeps delimiters and finds keys holding = or :, ignores case where the disk does; PR titles are checked; governor variables never inherited", () => {
  const sha = (t) => createHash("sha256").update(t).digest("hex")
  const hashes = new Set([sha("abcd1234efgh=="), sha("SECRETKEY99"), sha("id:secret-value")])
  assert.equal(redactKeys("TOKEN=abcd1234efgh==", hashes), `TOKEN=${REDACTED}`)
  assert.equal(redactKeys("url=https://x.example/?key=SECRETKEY99", hashes), `url=https://x.example/?key=${REDACTED}`)
  assert.equal(redactKeys('{"auth":"id:secret-value"}', hashes), `{"auth":"${REDACTED}"}`)
  assert.equal(redactKeys("a=SECRETKEY99:tail", hashes), `a=${REDACTED}:tail`)
  assert.equal(redactKeys("PORT=8080:x", hashes), "PORT=8080:x")
  const home = freshHome()
  assert.ok(fileGuard({ arguments: { command: "cat ~/.kriya/OWN-MODELS.JSON" } }, home, "darwin"))
  assert.ok(fileGuard({ arguments: { command: "type C:\\Users\\p\\.kriya\\Mcp-Secrets.json" } }, home, "win32"))
  assert.equal(fileGuard({ arguments: { command: "cat OWN-MODELS.JSON" } }, home, "linux"), undefined)
  assert.ok(storeGuard({ arguments: { file_path: "C:\\Users\\p\\.KRIYA\\Memory\\a" } }, home, "win32"))
  assert.ok(storeGuard({ arguments: { file_path: `${home.toUpperCase()}/TRUST/hooks.json` } }, home, "darwin"))
  assert.equal(storeGuard({ arguments: { file_path: "docs/memory.md" } }, home, "darwin"), undefined)
  const pr = { action: "create_draft_pr", repo: "octo-org/app", head: "feat/x", base: "main", body: "A change." }
  assert.equal(validateAction({ ...pr, title: "Add the parser" }).target.title, "Add the parser")
  assert.throws(() => validateAction({ ...pr, title: `Fix ghp_${"a1".repeat(18)}` }), /title looks like/)
  const env = launchEnv({ url: "https://kriya.example/api/harness/v1", token: "t" }, { PATH: process.env.PATH ?? "", KRIYA_GOVERNOR_RELAY: "http://127.0.0.1:9", KRIYA_GOVERNOR_URL: "http://127.0.0.1:9/p/sub" })
  assert.equal(env.KRIYA_GOVERNOR_RELAY, undefined)
  assert.equal(env.KRIYA_GOVERNOR_URL, undefined)
})
