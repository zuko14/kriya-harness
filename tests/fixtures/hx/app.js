import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { join } from "node:path"

import { freshHome, ROOT, stopped } from "../../helpers.js"
import { QUIET } from "./spike.js"

// The Kriya app itself (`kriya --standalone` on the real, pinned DSH) with a scripted model beside it, driven as its
// page drives it. Nothing leaves this machine.

export const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
export const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
export const compacting = (body) => textOf(body.messages.at(-1)?.content).includes("acting as a compaction engine")

/** A model on this machine: `reply(body)` gives, or promises, `{ name, args }` for a tool call, or the text to answer with */
export async function scriptedModel(reply, contextLength = 1_000_000) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const json = (data) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data))
    if (req.method === "GET" && req.url === "/v1/models") return json({ object: "list", data: [{ id: "small:1b", object: "model" }] })
    if (req.url === "/api/show") return json({ model_info: { "general.architecture": "x", "x.context_length": contextLength }, parameters: `num_ctx ${contextLength}`, capabilities: ["tools"] })
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(body)
    const said = (body.tools?.length || compacting(body) ? await reply(body) : undefined) ?? "Title"
    const delta = typeof said === "string" ? { content: said } : { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: said.name, arguments: JSON.stringify(said.args) } }] }
    const chunk = (choice) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, ...choice }] })}\n\n`
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(`${chunk({ delta: { role: "assistant", ...delta }, finish_reason: null })}${chunk({ delta: {}, finish_reason: typeof said === "string" ? "stop" : "tool_calls" })}data: [DONE]\n\n`)
  })
  server.keepAliveTimeout = 120_000
  server.headersTimeout = 125_000
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { requests, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))) }
}

/** The app in `cwd`; the same `home` again resumes its sessions. Without Node's own mark, or a project's `node --test` would run nothing */
export async function app(url, cwd, { home = freshHome(), env = {}, args = ["--standalone", "--kriya-presets", "--local-model", url] } = {}) {
  let port, child, output, ended
  const start = async () => {
    const probe = createServer().listen(0, "127.0.0.1")
    await new Promise((done) => probe.on("listening", done))
    port = probe.address().port
    await new Promise((done) => probe.close(done))
    output = ""
    ended = false
    child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args, "--no-open", "--port", String(port)], { cwd, env: { ...process.env, ...QUIET, NODE_TEST_CONTEXT: undefined, KRIYA_HOME: home, ...env } })
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d))
    child.on("close", () => (ended = true))
    await until(() => ended || token(), "the Web UI didn't start", 120)
  }
  const token = () => new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=([\\w-]+)`).exec(output)?.[1]
  const until = async (find, what, seconds = 60) => {
    for (let i = 0; i < seconds * 10; i++) {
      const found = await find()
      if (found) return found
      await new Promise((done) => setTimeout(done, 100))
    }
    throw new Error(`${what}\n${output.replace(/token=[\w-]+/g, "token=<token>").slice(-3000)}`)
  }
  try {
    await start()
    // Another test took the port between the probe and the start
    for (let i = 0; i < 3 && ended && output.includes("EADDRINUSE"); i++) await start()
    assert.ok(!ended, `the app ended at its start\n${output.slice(-3000)}`)
  } catch (error) {
    await stopped(child)
    throw error
  }
  const origin = `http://127.0.0.1:${port}`
  const first = await fetch(`${origin}/?token=${token()}`, { redirect: "manual" })
  const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  // DSH's own session API, as its page calls it
  const rpc = async (method, args) => {
    const r = await fetch(`${origin}/api/${method}`, { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args } }) })
    const { result } = await r.json()
    assert.equal(result?.ok, true, `${method}: ${JSON.stringify(result)}`)
    return result.value
  }
  return {
    url: `${origin}/?token=${token()}`,
    until,
    output: () => output,
    call: (method, request) => rpc(method, { request }),
    get: (path) => fetch(`${origin}${path}`, { headers: { cookie, origin } }),
    say: (sessionId, text) => rpc("session/prompt", { request: { requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text }] } }),
    command: (agentId, line) => rpc("commands/execute", { agentId, line, submittedAttachments: [] }),
    stop: () => stopped(child),
  }
}
