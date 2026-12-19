import { createServer } from "node:http"

// A fake Kriya gateway with the harness API's rate limit (Harness 3.0 HX9 tests and the governor
// soak): at most `limit` chat requests in any `windowMs`, else a 429, like lib/harness/route.ts
// answers past harness.rpm. Records what reached it (URL, headers, body bytes); answers a tiny
// completion after `delayMs`. Loopback only; nothing leaves this machine.

export async function startFakeGateway({ limit = 60, windowMs = 60_000, delayMs = 20 } = {}) {
  const starts = []
  const state = { requests: [], ok: 0, limited: 0, inFlight: 0, maxInFlight: 0 }
  const server = createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const body = Buffer.concat(chunks)
      state.requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body })
      if (state.requests.length > 5000) state.requests.shift()
      if (!req.url.endsWith("/chat/completions")) {
        res.writeHead(200, { "content-type": "application/json" })
        return res.end(JSON.stringify({ models: ["balanced"] }))
      }
      const now = Date.now()
      while (starts.length && starts[0] <= now - windowMs) starts.shift()
      if (starts.length >= limit) {
        state.limited += 1
        res.writeHead(429, { "content-type": "application/json", "retry-after": "1" })
        return res.end(JSON.stringify({ error: { message: "rate limited", code: "rate_limited" } }))
      }
      starts.push(now)
      state.inFlight += 1
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight)
      setTimeout(() => {
        state.inFlight -= 1
        state.ok += 1
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }))
      }, delayMs)
    })
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  const { port } = server.address()
  return { url: `http://127.0.0.1:${port}`, state, close: () => new Promise((done) => (server.closeAllConnections?.(), server.close(() => done()))) }
}

/** One chat request through `relay` as a role (`main` = no prefix) */
export async function chat(relay, role = "main", body = { model: "balanced", messages: [{ role: "user", content: "hi" }] }) {
  const prefix = role === "main" ? "" : `/p/${role}`
  const response = await fetch(`${relay}${prefix}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t", "x-kriya-harness": "3.0.0" }, body: JSON.stringify(body) })
  await response.arrayBuffer()
  return response.status
}
