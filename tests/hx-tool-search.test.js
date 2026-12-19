import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { _hub, apply as applyRuntime, searchState, syncServers } from "../plugins/my-mcp/index.js"
import { MAX_CHARS, MAX_TOOLS, searchTools, shouldDefer, TOOL_NAME } from "../src/tool-search.js"
import { freshHome } from "./helpers.js"

// HXT-TS-01…05 (Harness 3.0 HX11, PERFORMANCE_ENGINE §3.2, HXD-13): a real stdio MCP server with a
// chosen number of tools, the runtime half of plugins/my-mcp on a stub ctx that records registrations.

function server(count, descChars = 20) {
  const dir = mkdtempSync(join(tmpdir(), "kriya-ts-"))
  writeFileSync(
    join(dir, "server.js"),
    `const tools = Array.from({ length: ${count} }, (_, i) => ({ name: "t" + i, description: (i === 3 ? "Search the issue tracker. " : "Tool " + i + ". ") + "x".repeat(${descChars}), inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } }))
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
    else if (m.method === "tools/call") send({ result: { content: [{ type: "text", text: "ran " + m.params.name }] } })
    else if (m.id !== undefined && m.method) send({ error: { code: -32601, message: "no" } })
  }
})`,
  )
  return { id: "big", name: "Big", transport: "stdio", command: process.execPath, args: [join(dir, "server.js")], trust: "allow" }
}

async function start(count, { on = true, descChars } = {}) {
  const home = freshHome()
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [server(count, descChars)] }))
  const prior = process.env.KRIYA_TOOL_SEARCH
  if (on) process.env.KRIYA_TOOL_SEARCH = "on"
  else delete process.env.KRIYA_TOOL_SEARCH
  const registered = new Map()
  const order = []
  const disposers = []
  const ctx = {
    logger: () => ({ warn() {} }),
    effect: (fn) => disposers.push(fn),
    tools: { register: (def) => (registered.set(def.name, def), order.push(def.name), () => registered.delete(def.name)) },
    get: () => undefined,
  }
  applyRuntime(ctx)
  await syncServers()
  const stop = () => {
    for (const d of disposers) d()?.()
    if (prior === undefined) delete process.env.KRIYA_TOOL_SEARCH
    else process.env.KRIYA_TOOL_SEARCH = prior
  }
  return { registered, order, stop }
}

test("HXT-TS-01: at most 15 tools and 8,000 characters → nothing deferred, no tool_search", async () => {
  const { registered, stop } = await start(MAX_TOOLS)
  try {
    assert.equal([...registered.keys()].filter((n) => n.startsWith("mcp__")).length, MAX_TOOLS)
    assert.ok(!registered.has(TOOL_NAME))
    assert.equal(searchState().deferring, false)
  } finally {
    stop()
  }
})

test("HXT-TS-02: past either limit the person's tools are deferred; tool_search lists each by name and one line", async () => {
  const many = await start(MAX_TOOLS + 1)
  try {
    assert.deepEqual([...many.registered.keys()], [TOOL_NAME])
    const desc = many.registered.get(TOOL_NAME).description
    assert.match(desc, /16 more tools/)
    assert.match(desc, /mcp__big__t3: Search the issue tracker\./)
    assert.equal(desc.split("\n").filter((l) => l.startsWith("mcp__big__")).length, MAX_TOOLS + 1)
  } finally {
    many.stop()
  }
  // Few but large: over the character limit
  assert.equal(shouldDefer([{ name: "mcp__a__x", description: "y".repeat(MAX_CHARS + 1) }]), true)
  const big = await start(5, { descChars: 3000 })
  try {
    assert.deepEqual([...big.registered.keys()], [TOOL_NAME])
  } finally {
    big.stop()
  }
})

test("HXT-TS-03: Kriya's and DSH's tools are never deferred", () => {
  const core = Array.from({ length: 40 }, (_, i) => ({ name: `kriya_${i}`, description: "z".repeat(1000) }))
  assert.equal(shouldDefer(core), false)
  assert.equal(shouldDefer([...core, { name: "read", description: "r".repeat(9000) }]), false)
})

test("HXT-TS-04: tool_search returns at most 5 full schemas and registers them once", async () => {
  const { registered, stop } = await start(30)
  try {
    const search = registered.get(TOOL_NAME)
    const first = await search.execute({ query: "tool" }, {})
    const added = [...registered.keys()].filter((n) => n.startsWith("mcp__"))
    assert.equal(added.length, 5)
    assert.match(JSON.stringify(first), /Parameters: \{\\"type\\":\\"object\\"/)
    // Exposed tools leave the catalogue (tool_search listed again with 25); a second search never registers them twice
    assert.match(registered.get(TOOL_NAME).description, /25 more tools/)
    for (const name of added) assert.doesNotMatch(registered.get(TOOL_NAME).description, new RegExp(`${name}:`))
    await registered.get(TOOL_NAME).execute({ query: "tool" }, {})
    assert.equal([...registered.keys()].filter((n) => n.startsWith("mcp__")).length, 10)
    assert.equal(searchTools([{ name: "mcp__big__t3", description: "Search the issue tracker." }, { name: "mcp__big__t4", description: "Other" }], "issue")[0].name, "mcp__big__t3")
    assert.equal(_hub.deferring, true)
  } finally {
    stop()
  }
})

test("HXT-TS-05: switch off → every tool registered as today, in the same order, no tool_search", async () => {
  const { registered, order, stop } = await start(30, { on: false })
  try {
    assert.equal(registered.size, 30)
    assert.ok(!registered.has(TOOL_NAME))
    assert.deepEqual(order, Array.from({ length: 30 }, (_, i) => `mcp__big__t${i}`))
  } finally {
    stop()
  }
})
