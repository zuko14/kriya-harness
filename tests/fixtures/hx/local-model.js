import { createServer } from "node:http"

import { QUALIFY_TASKS } from "../../../src/presets.js"

// A scripted OpenAI-compatible local model for HX4 qualification tests (no network beyond 127.0.0.1)
/** A scripted OpenAI-compatible local model: PTC arm writes a run_code program, standard arm greps */
export async function scriptedLocal() {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "hx-qualify:1b", object: "model" }] }))
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    // Kriya wraps the person's message; the task is somewhere in the user turns
    const ask = JSON.stringify(body.messages.filter((m) => m.role === "user").map((m) => m.content))
    const task = QUALIFY_TASKS.find((t) => ask.includes(t.ask))
    const ptc = body.tools?.some((t) => t.function?.name === "run_code")
    const toolsSeen = body.messages.filter((m) => m.role === "tool").length
    let reply
    if (!body.tools?.length) reply = { content: "ok" }
    else if (task && toolsSeen === 0) reply = ptc ? { name: "run_code", args: { code: "return 1", description: "look" } } : { name: "grep", args: { pattern: "export" } }
    else reply = { content: task ? `Files: ${task.want.join(", ")}` : "Done." }
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const event = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    if (reply.name) {
      event({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_q", type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] }, finish_reason: null }] })
      event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
    } else {
      event({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: reply.content }, finish_reason: null }] })
      event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    }
    event({ ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => server.close(done)) }
}

