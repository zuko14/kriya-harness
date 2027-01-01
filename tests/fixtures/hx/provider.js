import { createServer } from "node:http"

import { addModel, ownFile, saveKey } from "../../../src/own-models.js"
import { textOf } from "./app.js"

// OpenRouter's address answered from this machine, with a price on every answer, in every process the app starts. A
// session does what `script(prompt)` lists: { name, args } calls a tool, a text ends it, a function is asked when its
// turn comes; { status } is what the provider refuses with. Nothing leaves this machine.

export async function paidProvider(home, script, { pace = 0, cost = 1234, port = 0 } = {}) {
  const file = ownFile(home)
  saveKey("openrouter", "sk-or-test-0123456789", undefined, file)
  addModel("openrouter", "maker/model-x", undefined, file)
  let asked = 0
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    if (req.method !== "POST") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "maker/model-x" }] }))
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const id = `gen-${process.pid}-${++asked}`
    const users = body.messages.filter((m) => m.role === "user").map((m) => textOf(m.content)).join("\n")
    const steps = body.tools?.length ? script(users) : ["Title"]
    const done = body.messages.filter((m) => m.role === "tool").length
    let step = steps[Math.min(done, steps.length - 1)] ?? "Done."
    if (typeof step === "function") step = await step(body)
    requests.push({ users, step })
    if (pace && body.tools?.length) await new Promise((r) => setTimeout(r, pace))
    if (step.status) return res.writeHead(step.status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: step.message ?? "Too many requests", code: step.status } }))
    const text = typeof step === "string"
    const delta = text ? { content: step } : { tool_calls: [{ index: 0, id: `call_${asked}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] }
    const chunk = (o) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "maker/model-x", choices: [], ...o })}\n\n`
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(`${chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] })}${chunk({ choices: [{ index: 0, delta: {}, finish_reason: text ? "stop" : "tool_calls" }] })}${chunk({ usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, cost: cost / 1e6 } })}data: [DONE]\n\n`)
  })
  server.keepAliveTimeout = 120_000
  server.headersTimeout = 125_000
  await new Promise((done) => server.listen(port, "127.0.0.1", done))
  // As a data: URL, not a file: a sandboxed check on Linux has a /tmp of its own and inherits NODE_OPTIONS
  const stand = `const real = globalThis.fetch
globalThis.fetch = (url, options) => real(String(url?.url ?? url).startsWith("https://openrouter.ai/api/v1") ? String(url?.url ?? url).replace("https://openrouter.ai/api/v1", "http://127.0.0.1:${server.address().port}/v1") : url, options)`
  return { requests, env: { NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(stand)}` }, close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))) }
}

/** One of the app's own routes, as its page calls it */
export async function pageOf(run, path) {
  const [, origin, token] = /^(http:\/\/[^/]+)\/\?token=(.+)$/.exec(run.url)
  const first = await fetch(`${origin}/?token=${token}`, { redirect: "manual" })
  const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  return async (query = "", body) => (await fetch(`${origin}/api/${path}${query}`, { ...(body && { method: "POST", body: JSON.stringify(body) }), headers: { cookie, origin, "content-type": "application/json" } })).json()
}
