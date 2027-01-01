import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createServer } from "node:https"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { addModel, saveKey } from "../src/own-models.js"
import { freshHome, ROOT } from "./helpers.js"

// TE-RUN-01 (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md §6): the real DSH, in
// Standalone Mode with no Kriya at all, on a scripted OpenAI-compatible model.
// The model calls web_search, then a read-only and an acting tool of the
// person's own MCP server (a real process). What the model got back is read
// from its next request: the tools reached it, ran, and answered. No network.

const KEY = "sk-test-tools-e2e-0123456789abcd"
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))

const SERVER = `
let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => {
  buf += d
  let i
  while ((i = buf.indexOf("\\n")) !== -1) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...o }) + "\\n")
    if (m.method === "initialize") send({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "notes", version: "1" }, capabilities: { tools: {} } } })
    else if (m.method === "tools/list") send({ result: { tools: [
      { name: "look", description: "Read a note", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { readOnlyHint: true } },
      { name: "write", description: "Write a note", inputSchema: { type: "object", properties: { text: { type: "string" } } }, annotations: { readOnlyHint: false } },
    ] } })
    else if (m.method === "tools/call") send({ result: { content: [{ type: "text", text: "TE-RESULT " + m.params.name + " " + JSON.stringify(m.params.arguments) }] } })
  }
})
`

function certificate(dir) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" })
  return { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")), ca: join(dir, "cert.pem") }
}

/** The model: web_search, then mcp__notes__look, then mcp__notes__write, then an answer. */
async function scriptedModel(tls) {
  const requests = []
  const script = [
    { name: "web_search", args: { queries: ["kriya harness"] } },
    { name: "mcp__notes__look", args: { id: "n1" } },
    { name: "mcp__notes__write", args: { text: "hello" } },
  ]
  const server = createServer({ key: tls.key, cert: tls.cert }, async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    requests.push(body)
    const results = body.messages.filter((m) => m.role === "tool")
    const next = body.tools?.length ? script[results.length] : undefined
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const event = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    if (next) {
      event({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${results.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: null }] })
      event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
    } else {
      event({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: body.tools?.length ? "Done." : "Title" }, finish_reason: null }] })
      event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    }
    event({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { requests, url: `https://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => server.close(done)) }
}

function kriya(args, cwd, extra) {
  return new Promise((done) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_") || k === "KRIYA_HOME"))
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...base, KRIYA_BROWSER: "off", KRIYA_ROUTER: "off", ...extra } })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 200_000)
    child.on("exit", (code) => (clearTimeout(timer), done({ code, stdout, stderr })))
  })
}

test("TE-RUN-01: standalone, the real DSH: web_search answers with its setup step, and the person's MCP tools run and answer", { timeout: 300_000 }, async () => {
  const home = freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-tools-e2e-")))
  mkdirSync(join(dir, ".git"))
  const tls = certificate(realpathSync(mkdtempSync(join(tmpdir(), "kriya-te-tls-"))))
  const model = await scriptedModel(tls)
  saveKey("custom", KEY, model.url, join(home, "own-models.json"))
  addModel("custom", "fake/model", 65_536, join(home, "own-models.json"))
  const serverDir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-te-mcp-")))
  writeFileSync(join(serverDir, "notes.js"), SERVER)
  // Trust "allow": a headless run can't ask, and the person allowed this server's actions
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [{ id: "notes", name: "Notes", transport: "stdio", command: process.execPath, args: [join(serverDir, "notes.js")], trust: "allow" }] }))

  const run = await kriya(["run", "--standalone", "--no-loop", "Look up kriya harness and keep a note"], dir, { NODE_EXTRA_CA_CERTS: tls.ca })
  await model.close()
  const chats = model.requests.filter((r) => r.tools?.length)
  const last = chats.at(-1)
  const tools = (last?.messages ?? []).filter((m) => m.role === "tool").map((m) => textOf(m.content))
  const report = JSON.stringify({ exit: run.code, offered: chats[0]?.tools?.map((t) => t.function?.name).filter((n) => /web_|mcp__/.test(n)), tools, stderr: run.stderr.slice(-2000) }, null, 1)
  assert.equal(run.code, 0, report)
  assert.match(JSON.stringify(chats[0].messages), /web_search is unconfigured/, "HXR-473: readiness before the first tool call")
  // Offered to the model: web_search and the person's two MCP tools
  const names = chats[0].tools.map((t) => t.function?.name)
  for (const name of ["web_search", "web_fetch", "mcp__notes__look", "mcp__notes__write"]) assert.ok(names.includes(name), `${name} offered\n${report}`)
  assert.equal(tools.length, 3, report)
  // web_search reached Kriya's provider: no key yet, so it says exactly what to do (no network was used)
  assert.match(tools[0], /add a Brave Search or Tavily API key on the MCP page/, report)
  // The MCP server really ran both tools, results marked untrusted
  assert.match(tools[1], /Untrusted content from an MCP server/, report)
  assert.match(tools[1], /TE-RESULT look \{"id":"n1"\}/, report)
  assert.match(tools[2], /TE-RESULT write \{"text":"hello"\}/, report)
  assert.ok(!JSON.stringify(model.requests).includes(KEY), "the person's key never reaches the model's context")
})
