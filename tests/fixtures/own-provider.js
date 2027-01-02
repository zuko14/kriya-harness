import { createServer } from "node:http"
import { readFileSync } from "node:fs"

// A provider of the person's own, on this machine: scripted answers, one cost for each, and which builder asked. A
// preload sends the custom provider's https address to it, so no certificate tool is needed and it works on Windows too.

export const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
export const HOST = "https://provider.test"

export async function fakeProvider(script, cost = 0) {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
    const first = textOf(body.messages?.find((m) => m.role === "user")?.content)
    const entry = { model: body.model, builder: /Do only this step, then stop\./.test(first), step: Number(/^(\d+)\. .*<- your step/m.exec(first)?.[1] ?? 0) }
    seen.push(entry)
    const reply = script(body, entry, seen)
    if (reply.status) return res.writeHead(reply.status, { "content-type": "application/json", "retry-after": "0.05" }).end('{"error":{"message":"Rate limit exceeded","code":429}}')
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    const event = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    res.writeHead(200, { "content-type": "text/event-stream" })
    const delta = reply.toolCall ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${seen.length}`, type: "function", function: { name: reply.toolCall.name, arguments: JSON.stringify(reply.toolCall.args) } }] } : { role: "assistant", content: reply.content }
    event({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
    event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reply.toolCall ? "tool_calls" : "stop" }] })
    event({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, cost } })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  server.unref() // a test that fails before close() still ends the file
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) }
}

// Sandboxed child processes cannot read the harness package, including this fixture.
const preload = readFileSync(new URL("./to-provider.mjs", import.meta.url), "base64")

/** Sends the custom provider's https address to the loopback fake, in `kriya` and what it starts */
export const toFake = (provider) => ({ NODE_OPTIONS: `--import=data:text/javascript;base64,${preload}`, KRIYA_TEST_PROVIDER: `${HOST} ${provider.url}` })
