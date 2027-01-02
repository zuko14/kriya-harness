import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"

import { answer, handlers, ROUTES } from "../plugins/mcp-servers/index.js"
import { _call, _hub, apply as applyRuntime, serverStatus, syncServers } from "../plugins/my-mcp/index.js"
import { SWITCHES } from "../src/modes.js"
import { addServer, checkServer, keyStatus, keysOf, mayRun, offered, PRESETS, readServers, removeServer, secretsFor, serverEnv, ServersError, sessionFor, setServerKey, stdioSession, UNTRUSTED, updateServer } from "../src/my-mcp.js"
import { mcpSession } from "../src/mcp.js"
import { LINKED } from "../src/profiles.js"
import { clearSearchKey, KRIYA_SEARCH_ID, saveSearchKey, searchProvider, searchStatus, searchWeb } from "../src/web-search.js"
import { freshHome, privateFile, ROOT } from "./helpers.js"

// Your MCP servers and web search (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md),
// MS-*: what may be stored, what may run, a real stdio server process, the
// routes, the search providers and the page. No network: the search APIs are faked.

/* ─────────────────────── a tiny MCP server, as a process ─────────────────────── */

const SERVER = `
const tools = [
  { name: "look", description: "Reads", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "act", description: "Acts", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
  { name: "danger", description: "Never offered", inputSchema: { type: "object" } },
]
let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => {
  buf += d
  let i
  while ((i = buf.indexOf("\\n")) !== -1) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...o }) + "\\n")
    if (m.method === "initialize") {
      // The server pings the client first: the client must answer
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "ping" }) + "\\n")
      send({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "fake", version: "1" }, capabilities: { tools: {} } } })
    } else if (m.method === "tools/list") send({ result: { tools } })
    else if (m.method === "tools/call") {
      if (m.params.name === "crash") process.exit(3)
      send({ result: { content: [{ type: "text", text: "did " + m.params.name + " " + JSON.stringify(m.params.arguments) + " env:" + (process.env.SECRET_TOKEN ?? "none") }] } })
    } else if (m.id !== undefined && m.method) send({ error: { code: -32601, message: "no" } })
  }
})
`
function fakeServer() {
  const dir = mkdtempSync(join(tmpdir(), "kriya-mcp-fake-"))
  writeFileSync(join(dir, "server.js"), SERVER)
  return { id: "fake", name: "Fake", transport: "stdio", command: process.execPath, args: [join(dir, "server.js")], trust: "ask", exclude: ["danger"] }
}

/* ─────────────────────────────── storage ─────────────────────────────── */

test("MS-01: a server is a checked name, a program or an https address, a trust and nothing secret", () => {
  assert.deepEqual(checkServer({ id: "gh", transport: "stdio", command: "npx", args: ["-y", "x"] }), { id: "gh", name: "gh", trust: "ask", exclude: [], enabled: true, transport: "stdio", command: "npx", args: ["-y", "x"] })
  assert.equal(checkServer({ id: "w", transport: "http", url: "https://example.com/mcp" }).url, "https://example.com/mcp")
  assert.equal(checkServer({ id: "l", transport: "http", url: "http://127.0.0.1:3000/mcp" }).url, "http://127.0.0.1:3000/mcp")
  for (const [raw, why] of [
    [{ id: "Bad Name", transport: "stdio", command: "x" }, /lowercase/],
    [{ id: "kriya", transport: "stdio", command: "x" }, /reserved/],
    [{ id: "a", transport: "ftp" }, /program on this computer/],
    [{ id: "a", transport: "stdio" }, /Which program/],
    [{ id: "a", transport: "stdio", command: "x\nrm -rf /" }, /Which program/],
    [{ id: "a", transport: "stdio", command: "x", args: ["a\nb"] }, /one line/],
    [{ id: "a", transport: "http", url: "http://example.com/mcp" }, /https/],
    [{ id: "a", transport: "http", url: "https://user:pw@example.com" }, /no credentials/],
    [{ id: "a", transport: "stdio", command: "x", trust: "always" }, /ask or allow/],
  ])
    assert.throws(() => checkServer(raw), why, JSON.stringify(raw))
  // No secret can be stored: env and headers are dropped
  const stored = checkServer({ id: "a", transport: "stdio", command: "x", env: { GITHUB_TOKEN: "t" }, headers: { authorization: "b" } })
  assert.equal("env" in stored || "headers" in stored, false)
})

test("MS-02: add, change and remove are the person's; the file is private and survives a bad edit", () => {
  const home = freshHome()
  addServer({ preset: "playwright" }, home)
  const [pw] = readServers(home)
  assert.equal(pw.id, "playwright")
  assert.ok(pw.args.includes("--isolated") && pw.args.includes("--headless") && pw.args.some((a) => /^@playwright\/mcp@\d+\.\d+\.\d+$/.test(a)))
  assert.deepEqual(pw.exclude, ["browser_run_code_unsafe", "browser_file_upload"])
  assert.ok(privateFile(join(home, "mcp-servers.json")))
  assert.throws(() => addServer({ preset: "playwright" }, home), /already a server/)
  assert.throws(() => addServer({ preset: "nope" }, home), /no such preset/)
  assert.equal(updateServer("playwright", { trust: "allow" }, home)[0].trust, "allow")
  assert.equal(updateServer("playwright", { enabled: false }, home)[0].enabled, false)
  assert.throws(() => updateServer("missing", { enabled: true }, home), /No such server/)
  assert.deepEqual(removeServer("playwright", home), [])
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [{ id: "ok", transport: "stdio", command: "x" }, { id: "BAD", transport: "stdio", command: "x" }, { id: "ok", transport: "stdio", command: "y" }] }))
  assert.deepEqual(readServers(home).map((s) => [s.id, s.command]), [["ok", "x"]])
  writeFileSync(join(home, "mcp-servers.json"), "{")
  assert.deepEqual(readServers(home), [])
})

/* ─────────────────────────────── policy ─────────────────────────────── */

test("MS-03: read-only tools run; Read only mode refuses actions; ask asks; allow allows", async () => {
  const look = { name: "look", annotations: { readOnlyHint: true } }
  const act = { name: "act", annotations: { readOnlyHint: false } }
  const unmarked = { name: "x" }
  const never = async () => assert.fail("asked")
  assert.equal(await mayRun({ server: { trust: "ask" }, tool: look, readOnlyMode: true, ask: never }), true)
  assert.match(await mayRun({ server: { trust: "allow" }, tool: act, readOnlyMode: true, ask: never }), /Read only mode/)
  assert.equal(await mayRun({ server: { trust: "allow" }, tool: act, readOnlyMode: false, ask: never }), true)
  assert.equal(await mayRun({ server: { trust: "ask" }, tool: unmarked, readOnlyMode: false, ask: async () => true }), true)
  assert.match(await mayRun({ server: { trust: "ask" }, tool: act, readOnlyMode: false, ask: async () => false }), /didn't approve/)
  // Full access runs actions without asking (as the shell does); Read only still wins
  assert.equal(await mayRun({ server: { trust: "ask" }, tool: act, readOnlyMode: false, fullAccess: true, ask: never }), true)
  assert.match(await mayRun({ server: { trust: "ask" }, tool: act, readOnlyMode: true, fullAccess: true, ask: never }), /Read only mode/)
  // Excluded tools are never offered; names are namespaced
  assert.deepEqual(offered({ id: "s", exclude: ["danger"] }, [{ name: "look" }, { name: "danger" }, {}]).map((t) => t.name), ["mcp__s__look"])
  // A server never gets Kriya's variables or anything secret-looking
  const env = serverEnv({ PATH: "/bin", HOME: "/h", KRIYA_DEVICE_TOKEN: "t", OPENAI_API_KEY: "k", GITHUB_TOKEN: "g", DB_PASSWORD: "p", LANG: "en" })
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "PATH"])
})

/* ─────────────────────────────── a real process ─────────────────────────────── */

test("MS-04: a stdio server: initialize (answering its ping), list, call, and a crash fails the call clearly", async () => {
  const home = freshHome()
  const server = checkServer(fakeServer())
  const s = stdioSession(server, { home, env: { ...process.env, SECRET_TOKEN: "leak" } })
  await s.open()
  assert.deepEqual((await s.tools()).map((t) => t.name), ["look", "act", "danger"])
  const out = await s.call("look", { q: 1 })
  assert.equal(out.content[0].text, 'did look {"q":1} env:none', "the secret-looking variable never reached the server")
  assert.equal(s.running, true)
  await assert.rejects(s.call("crash", {}), /The server stopped \(exit 3\)/)
  assert.equal(s.running, false)
  s.close()
  // A program that doesn't exist
  const missing = stdioSession(checkServer({ id: "m", transport: "stdio", command: join(home, "no-such-program") }), { home })
  await assert.rejects(missing.open(), /didn't start|stopped/)
})

test("MS-05: the runtime registers tools live, asks before actions, refuses them in Read only, marks results untrusted, restarts a stopped server", async () => {
  const home = freshHome()
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [fakeServer()] }))
  const registered = new Map()
  const asked = []
  let mode = "workspace-write"
  let approve = true
  const ctx = {
    logger: () => ({ warn() {} }),
    effect: () => {},
    tools: { register: (def) => (registered.set(def.name, def), () => registered.delete(def.name)) },
    get: (name) =>
      name === "approval" ? { request: async (r) => (asked.push(r.reason), approve ? "allowed-once" : "rejected") } : name === "sandboxPolicy" ? { resolve: () => { if (mode === "broken") throw Error("policy offline"); return { mode } } } : undefined,
  }
  applyRuntime(ctx)
  await syncServers()
  assert.deepEqual([...registered.keys()].sort(), ["mcp__fake__act", "mcp__fake__look"], "the excluded tool is never registered")
  assert.ok(registered.get("mcp__fake__look").description === "Reads" && typeof registered.get("mcp__fake__look").execute === "function")
  assert.deepEqual(serverStatus().map((s) => [s.id, s.state, s.tools]), [["fake", "connected", 2]])
  const exec = { agent: { session: {} }, callId: "c1", name: "mcp__fake__act" }

  // Read-only: runs without asking; the result starts with the untrusted marker
  const look = await _call("fake", "look", { q: 1 }, exec)
  assert.equal(look.content[0].text, UNTRUSTED)
  assert.match(look.content[1].text, /did look/)
  assert.equal(asked.length, 0)
  mode = "broken"
  await assert.rejects(_call("fake", "act", {}, exec), /policy/i)
  assert.equal(asked.length, 0)
  mode = "workspace-write"
  // An action asks; approved it runs, declined it doesn't
  assert.match((await _call("fake", "act", {}, exec)).content[1].text, /did act/)
  assert.equal(asked.length, 1)
  approve = false
  await assert.rejects(_call("fake", "act", {}, exec), /didn't approve/)
  // Read only mode: no action, whatever the answer
  mode = "read-only"
  approve = true
  await assert.rejects(_call("fake", "act", {}, exec), /Read only mode/)
  // Full access: an action runs without asking
  mode = "danger-full-access"
  const before = asked.length
  assert.match((await _call("fake", "act", {}, exec)).content[1].text, /did act/)
  assert.equal(asked.length, before)
  mode = "workspace-write"

  // The server stops: the next call starts it again, once
  _hub.entries.get("fake").session.close()
  assert.match((await _call("fake", "look", {}, exec)).content[1].text, /did look/)

  // Removing the server disposes its tools at once
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [] }))
  await syncServers()
  assert.equal(registered.size, 0)
  assert.equal(_hub.entries.size, 0)
})

test("MS-06: a server that fails to start is reported with why, and nothing is registered", async () => {
  const home = freshHome()
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [{ id: "gone", transport: "stdio", command: join(home, "missing-program") }] }))
  const registered = new Map()
  applyRuntime({ logger: () => ({ warn() {} }), effect: () => {}, tools: { register: (d) => (registered.set(d.name, d), () => {}) }, get: () => undefined })
  await syncServers()
  const [status] = serverStatus()
  assert.equal(status.state, "failed")
  assert.match(status.error, /didn't start|stopped/)
  assert.equal(registered.size, 0)
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [] }))
  await syncServers()
})

/* ─────────────────────────────── routes ─────────────────────────────── */

const req = (body, type = "application/json") => new Request("http://x/api", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) })

test("MS-07: the routes add, change and remove servers and keep the search key private", async () => {
  const home = freshHome()
  let synced = 0
  const routes = handlers({ home, sync: async () => void synced++, status: () => [] })
  const listed = await routes.list()
  assert.deepEqual(listed.servers, [])
  assert.deepEqual(listed.presets.map((p) => [p.id, p.added, p.needsKey]), [["playwright", false, false], ["github", false, true]])
  assert.equal(listed.search, null)
  const added = await routes.add(req({ preset: "playwright" }))
  assert.deepEqual([added.servers[0].id, added.servers[0].status.state, added.presets[0].added, synced], ["playwright", "waiting", true, 1])
  assert.deepEqual(added.servers[0].keys, [], "Playwright needs no key")
  assert.equal((await routes.update(req({ id: "playwright", trust: "allow" }))).servers[0].trust, "allow")
  assert.equal((await answer(routes.add, req({ id: "x", transport: "http", url: "http://example.com" }))).status, 400)
  assert.equal((await answer(routes.add, req("x", "text/plain"))).status, 400)
  assert.deepEqual((await routes.remove(req({ id: "playwright" }))).servers, [])
  // The search key: saved, shown as its last four characters only, removable
  const saved = await routes.searchKey(req({ provider: "brave", key: "BSA-secret-key-1234" }))
  assert.deepEqual(saved.search, { provider: "brave", name: "Brave Search", last4: "1234" })
  assert.ok(!JSON.stringify(saved).includes("secret-key"))
  assert.equal((await answer(routes.searchKey, req({ provider: "google", key: "abcdefghij" }))).status, 400)
  assert.equal((await routes.searchClear(req({}))).search, null)
  assert.deepEqual(Object.keys(ROUTES).sort(), ["add", "list", "remove", "searchClear", "searchKey", "serverKey", "update"])
})

/* ─────────────────────────────── web search ─────────────────────────────── */

test("MS-08: web_search through Brave or Tavily with the person's key; without one it says what to do", async () => {
  const home = freshHome()
  await assert.rejects(searchWeb({ query: "x" }, { home, fetchImpl: () => assert.fail("no request without a key") }), /add a Brave Search or Tavily API key on the MCP page/)
  saveSearchKey("brave", "brave-key-0001", home)
  assert.ok(privateFile(join(home, "web-search.json")))
  assert.deepEqual(searchStatus(home), { provider: "brave", name: "Brave Search", last4: "0001" })
  const seen = []
  const brave = async (url, init) => {
    seen.push({ url: String(url), init })
    return Response.json({ web: { results: [{ title: "  Kriya  ", url: "https://kriya.example/a", description: "A <b>result</b>", page_age: "2026-11-01" }, { title: "bad", url: "javascript:alert(1)" }] } })
  }
  const r = await searchWeb({ query: "kriya harness", maxResults: 5 }, { home, fetchImpl: brave })
  assert.deepEqual(r, { sources: [{ url: "https://kriya.example/a", title: "Kriya", snippet: "A <b>result</b>", publishedAt: "2026-11-01" }], truncated: false })
  assert.match(seen[0].url, /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?q=kriya\+harness&count=5$/)
  assert.equal(seen[0].init.headers["x-subscription-token"], "brave-key-0001")
  assert.equal(seen[0].init.redirect, "error")
  // A refused key: said plainly, the key never in the message
  const refused = await searchWeb({ query: "x" }, { home, fetchImpl: async () => new Response("no", { status: 401 }) }).catch((e) => e)
  assert.match(refused.message, /refused the key \(401\)/)
  assert.ok(!refused.message.includes("brave-key-0001"))
  assert.match((await searchWeb({ query: "x" }, { home, fetchImpl: async () => new Response("", { status: 429 }) }).catch((e) => e)).message, /limit is reached/)

  saveSearchKey("tavily", "tvly-key-0002", home)
  const tavily = async (url, init) => {
    assert.equal(String(url), "https://api.tavily.com/search")
    assert.equal(init.headers.authorization, "Bearer tvly-key-0002")
    assert.deepEqual(JSON.parse(init.body), { query: "q", max_results: 3, include_answer: true })
    return Response.json({ answer: "An answer.", results: [{ title: "T", url: "https://t.example", content: "c", published_date: "2026-10-01" }] })
  }
  assert.deepEqual(await searchWeb({ query: "q", maxResults: 3 }, { home, fetchImpl: tavily }), { content: "An answer.", sources: [{ url: "https://t.example", title: "T", snippet: "c", publishedAt: "2026-10-01" }], truncated: false })
  // The ctx.web provider: always available, its errors wrapped as DSH's
  const provider = searchProvider((e) => Object.assign(new Error(e.message), { wrapped: e.code }), home)
  assert.equal(provider.id, KRIYA_SEARCH_ID)
  assert.equal(provider.available(), true)
  clearSearchKey(home)
  assert.equal((await provider.search({ query: "x" }).catch((e) => e)).wrapped, "WEB_PROVIDER_UNAVAILABLE")
  assert.throws(() => saveSearchKey("brave", "short", home), /doesn't look like an API key/)
})

/* ─────────────────────────────── mounting and page ─────────────────────────────── */

test("MS-09: on by default, every profile gets the runtime, the Web UI the page, the minimal bench arm neither; web_search is pinned", () => {
  assert.deepEqual(SWITCHES.find(([f]) => f === "my-mcp"), ["my-mcp", "KRIYA_MY_MCP", true])
  for (const name of ["@kriya-ai/harness-my-mcp", "@kriya-ai/harness-mcp-servers", "@kriya-ai/harness-web-search"]) assert.ok(LINKED[name], name)
  for (const profile of ["kriya", "kriya-run", "kriya-acp"]) {
    const dump = readFileSync(join(ROOT, "expected", `${profile}.dump.yml`), "utf8")
    assert.match(dump, /- id: kriya-my-mcp\n {2}name: '@kriya-ai\/harness-my-mcp'\n {2}disabled: !!js (>-\n {4})?process\.env\.KRIYA_MY_MCP !== 'on' \|\| process\.env\.KRIYA_MINIMAL === 'on'/)
    assert.match(dump, /- id: kriya-mcp-servers\n {2}name: '@kriya-ai\/harness-mcp-servers'/)
    assert.match(dump, /- id: web\n {2}name: '@deepseek-ai\/dsh-web'\n {2}config:\n {4}searchProvider: kriya-search\n {4}fetchProvider: http/)
    assert.match(dump, /- id: kriya-web-search\n {2}name: '@kriya-ai\/harness-web-search'/)
  }
  // Pinned experiment runs never pick up the person's servers
  assert.match(readFileSync(join(ROOT, "src", "daemon.js"), "utf8"), /env\.KRIYA_MY_MCP = "off"/)
})

const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  useState: (v) => [typeof v === "function" ? v() : v, () => {}],
  useEffect: () => {},
  useCallback: (f) => f,
}
const render = (node) => {
  if (Array.isArray(node)) return node.map(render)
  if (!node || typeof node !== "object") return node
  if (typeof node.type === "function") return render(node.type({ ...node.props, children: node.children }))
  return { ...node, children: node.children.map(render) }
}
const text = (node) => (node === null || node === undefined || node === false ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(text).join("") : text(node.children))

test("MS-10: the page shows each server's state, trust and tools, the Playwright card and the search key's last four only", () => {
  let spec
  const context = { window: { __ModuleLoader__: { load: (s) => (spec = s) } } }
  context.globalThis = context
  vm.runInNewContext(readFileSync(join(ROOT, "plugins", "mcp-servers", "client.js"), "utf8"), context)
  const C = spec.factory((name) => (name === "react" ? react : assert.fail(name)))
  const server = { ...checkServer({ ...PRESETS.playwright, preset: "playwright" }), status: { state: "connected", tools: 23, error: null, names: ["browser_navigate", "browser_snapshot"] } }
  const card = text(render(react.createElement(C.Server, { s: server, busy: false, act: () => {} })))
  assert.match(card, /Playwright browser/)
  assert.match(card, /✓ connected · 23 tools/)
  assert.match(card, /Never offered: browser_run_code_unsafe · browser_file_upload/)
  assert.match(card, /Its 2 tools/)
  assert.match(card, /Ask me first/)
  const failed = text(render(react.createElement(C.Server, { s: { ...server, status: { state: "failed", tools: 0, error: "npx not found", names: [] } }, busy: false, act: () => {} })))
  assert.match(failed, /× not connected/)
  assert.match(failed, /npx not found/)
  assert.match(C.CSS, /\.kh-mp button, \.kh-mp select, \.kh-mp input, \.kh-mp textarea \{ min-height: 44px; min-width: 44px;/)
  const seen = []
  C.apply({ effect() {}, slots: { inject: (_n, fn) => fn(), register: (where) => seen.push(where) } })
  assert.deepEqual(seen.map((s) => s.label ?? s.name), ["main", "MCP"])
})

test("MS-11: kriya mcp adds, trusts, turns off and removes servers in the same file as the page", async () => {
  const { spawnSync } = await import("node:child_process")
  const home = freshHome()
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "mcp", ...args], { env: { ...process.env, KRIYA_HOME: home }, encoding: "utf8" })
  assert.match(run().stdout, /No MCP servers yet/)
  assert.equal(run("add", "playwright", "--allow").status, 0)
  assert.equal(readServers(home)[0].trust, "allow")
  assert.equal(run("add", "local", "--", process.execPath, "server.js").status, 0)
  assert.deepEqual(readServers(home)[1], { id: "local", name: "local", trust: "ask", exclude: [], enabled: true, transport: "stdio", command: process.execPath, args: ["server.js"] })
  assert.equal(run("add", "remote", "--url", "https://example.com/mcp").status, 0)
  const bad = run("add", "remote2", "--url", "http://example.com/mcp")
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /https/)
  assert.equal(run("trust", "local", "allow").status, 0)
  assert.equal(run("off", "remote").status, 0)
  assert.deepEqual(readServers(home).map((s) => [s.id, s.trust, s.enabled]), [["playwright", "allow", true], ["local", "allow", true], ["remote", "ask", false]])
  assert.equal(run("remove", "remote").status, 0)
  assert.equal(run("trust", "nope", "allow").status, 1)
  assert.equal(run("frob").status, 1)
})

test("MS-12: keys: named for a program, a bearer token for an address; kept apart, shown as the last four, sent only to that server", async () => {
  const { createServer } = await import("node:http")
  const home = freshHome()
  // A program that declares the key it reads
  const local = { ...fakeServer(), id: "notes", env: ["NOTES_TOKEN"], trust: "allow" }
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [local] }))
  assert.deepEqual(keysOf(readServers(home)[0]), ["NOTES_TOKEN"])
  assert.throws(() => checkServer({ id: "a", transport: "stdio", command: "x", env: ["lower"] }), /capitals/)
  assert.throws(() => checkServer({ id: "a", transport: "stdio", command: "x", env: ["KRIYA_DEVICE_TOKEN"] }), /capitals/)
  // Not set: the session says so before anything starts
  await assert.rejects(sessionFor(readServers(home)[0], { home }).open(), /needs its key \(NOTES_TOKEN\)/)
  assert.deepEqual(setServerKey("notes", "NOTES_TOKEN", "  secret-value-9876  ", home), [{ name: "NOTES_TOKEN", set: true, last4: "9876" }])
  assert.ok(privateFile(join(home, "mcp-secrets.json")))
  assert.ok(!readFileSync(join(home, "mcp-servers.json"), "utf8").includes("secret-value"), "the server list never holds a key")
  assert.throws(() => setServerKey("notes", "OTHER", "x1234567", home), /doesn't use a key named OTHER/)
  assert.throws(() => setServerKey("notes", "NOTES_TOKEN", "has space in it", home), /one line, no spaces/)
  // The key reaches the server's process (the fake prints the variable it read), and nothing else secret-looking does
  const s = sessionFor(readServers(home)[0], { home })
  await s.open()
  s.close()
  const fake = readFileSync(local.args[0], "utf8").replace('process.env.SECRET_TOKEN ?? "none"', 'process.env.NOTES_TOKEN ?? "none"')
  writeFileSync(local.args[0], fake)
  const s2 = sessionFor(readServers(home)[0], { home })
  await s2.open()
  assert.match((await s2.call("look", {})).content[0].text, /env:secret-value-9876$/)
  s2.close()

  // An address with a bearer token: sent as Authorization to that address only
  const seen = []
  const http = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    seen.push({ auth: req.headers.authorization ?? null, method: JSON.parse(body).method })
    const m = JSON.parse(body)
    if (m.id === undefined) return res.writeHead(202).end()
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "tools/list" ? { tools: [{ name: "issues", inputSchema: { type: "object" } }] } : { protocolVersion: "2025-06-18" } }))
  })
  await new Promise((done) => http.listen(0, "127.0.0.1", done))
  const url = `http://127.0.0.1:${http.address().port}/mcp`
  addServer({ id: "gh", transport: "http", url, bearer: true }, home)
  const gh = readServers(home).find((x) => x.id === "gh")
  assert.deepEqual(keyStatus(gh, home), [{ name: "token", set: false, last4: null }])
  setServerKey("gh", "token", "ghp_example_0042", home)
  const session = sessionFor(gh, { home })
  await session.open()
  assert.deepEqual((await session.tools()).map((t) => t.name), ["issues"])
  assert.ok(seen.length >= 2 && seen.every((r) => r.auth === "Bearer ghp_example_0042"))
  // The owner's registry path still sends no credential at all
  seen.length = 0
  const registry = mcpSession(url)
  await registry.open()
  assert.ok(seen.every((r) => r.auth === null))
  await new Promise((done) => http.close(done))

  // Removing a server removes its keys; the GitHub preset is GitHub's own server with a token
  removeServer("gh", home)
  assert.deepEqual(secretsFor({ id: "gh", transport: "http", bearer: true }, home), {})
  assert.deepEqual([PRESETS.github.url, PRESETS.github.bearer, PRESETS.github.transport], ["https://api.githubcopilot.com/mcp/", true, "http"])
  addServer({ preset: "github" }, home)
  assert.deepEqual(keysOf(readServers(home).find((x) => x.id === "github")), ["token"])
})

test("MS-13: a changed key restarts its server; the page route sets it and never returns it", async () => {
  const home = freshHome()
  const local = { ...fakeServer(), id: "notes", env: ["NOTES_TOKEN"] }
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [local] }))
  const ctx = { logger: () => ({ warn() {} }), effect: () => {}, tools: { register: () => () => {} }, get: () => undefined }
  applyRuntime(ctx)
  await syncServers()
  assert.equal(serverStatus()[0].state, "needs-key", "no key yet: waiting, not failed")
  assert.match(serverStatus()[0].error, /needs its key/)
  const routes = handlers({ home })
  const page = await routes.serverKey(req({ id: "notes", name: "NOTES_TOKEN", value: "value-1111" }))
  assert.ok(!JSON.stringify(page).includes("value-1111"))
  assert.deepEqual(page.servers[0].keys, [{ name: "NOTES_TOKEN", set: true, last4: "1111" }])
  await syncServers()
  assert.equal(serverStatus()[0].state, "connected")
  const first = _hub.entries.get("notes")
  setServerKey("notes", "NOTES_TOKEN", "value-2222", home)
  await syncServers()
  assert.notEqual(_hub.entries.get("notes"), first, "restarted with the new key")
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [] }))
  await syncServers()
})
