import { createServer } from "node:http"

// A hosted media service in small, for H4-20: an MCP server over http on loopback whose `make` queues a job, whose
// `check_job` says it isn't done yet `slow` times, and which serves the file it made. It counts every call. Nothing is paid.

export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64")
/** The smallest mp4 a sniffer takes for one */
export const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)])

const id = (names) => ({ type: "object", properties: Object.fromEntries(names.map((n) => [n, { type: "string" }])), required: names })
export const TOOLS = [
  { name: "make", description: "Makes a picture (paid)", inputSchema: { type: "object", properties: { model: { type: "string" }, prompt: { type: "string" } }, required: ["model"] } },
  { name: "check_job", description: "Looks at a job", inputSchema: id(["model", "request_id"]), annotations: { readOnlyHint: true } },
  { name: "get_job_result", description: "A finished job's result", inputSchema: id(["model", "request_id"]), annotations: { readOnlyHint: true } },
  { name: "cancel_job", description: "Cancels a job", inputSchema: id(["request_id"]) },
  { name: "get_pricing", description: "What a model costs", inputSchema: id(["model"]), annotations: { readOnlyHint: true } },
]

/** @param {{ slow?: number, host?: string, files?: (base: string) => string[], cost?: number, tools?: any[], result?: (name: string, args: any, state: any) => any }} [options] */
export async function startMedia({ slow = 2, host = "cdn.example.com", files, cost = 0.25, tools = TOOLS, result } = {}) {
  const state = { calls: [], gets: [], looks: 0, slow }
  const json = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
  const answer = (name, args) => {
    state.calls.push({ name, args })
    const own = result?.(name, args, state)
    if (own) return own
    if (name === "make") return json({ request_id: "req-123456", status: "IN_QUEUE" })
    if (name === "check_job") return json({ request_id: args.request_id, status: ++state.looks > state.slow ? "COMPLETED" : "IN_PROGRESS" })
    if (name === "get_job_result") return json({ images: (files?.(state.base) ?? [`${state.base}/a.png`]).map((url) => ({ url })), cost })
    if (name === "get_pricing") return json({ model: args.model, price: "$0.25 per image" })
    return json({ ok: true })
  }
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    if (req.method === "GET") {
      state.gets.push({ url: req.url, headers: req.headers })
      const file = (type, bytes, more = {}) => res.writeHead(200, { "content-type": type, "content-length": bytes.length, ...more }).end(bytes)
      if (req.url === "/a.png") return file("image/png", PNG)
      if (req.url === "/b.mp4") return file("video/mp4", MP4)
      if (req.url === "/page.png") return file("image/png", Buffer.from("<!DOCTYPE html><script>alert(1)</script>"))
      if (req.url === "/vector.png") return file("image/png", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"))
      if (req.url === "/hop.png") return res.writeHead(302, { location: "/a.png" }).end()
      if (req.url === "/loop.png") return res.writeHead(302, { location: "/loop.png" }).end()
      if (req.url === "/inside.png") return res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/x.png" }).end()
      if (req.url === "/renamed.png") return res.writeHead(302, { location: "http://intranet.example.com/x.png" }).end()
      if (req.url === "/big.png") return res.writeHead(200, { "content-type": "image/png", "content-length": 900 * 1024 * 1024 }).end()
      if (req.url === "/endless.png") {
        // No length said: only counting the bytes stops it
        res.writeHead(200, { "content-type": "image/png" })
        res.write(PNG)
        const more = setInterval(() => res.write(Buffer.alloc(64 * 1024)), 1)
        return res.on("close", () => clearInterval(more))
      }
      if (req.url === "/cut.png") {
        res.writeHead(200, { "content-type": "image/png", "content-length": 5000 })
        res.write(PNG)
        return setTimeout(() => res.destroy(), 30)
      }
      return res.writeHead(404).end()
    }
    const m = JSON.parse(body || "{}")
    const send = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: value }))
    if (m.method === "initialize") return send({ protocolVersion: "2025-06-18", serverInfo: { name: "media", version: "1" }, capabilities: { tools: {} } })
    if (m.method === "tools/list") return send({ tools })
    if (m.method === "tools/call") return send(answer(m.params.name, m.params.arguments ?? {}))
    return res.writeHead(202).end()
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  const { port } = server.address()
  state.base = `http://${host}:${port}`
  return {
    state,
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    /** The names this service's files live under, on loopback; `intranet` is a public name with a private address */
    net: { schemes: ["https:", "http:"], resolve: async (h) => (h === "intranet.example.com" ? ["10.0.0.7"] : ["93.184.216.34"]), dial: (_address, p) => ({ host: "127.0.0.1", port: p }) },
    close: () => (server.closeAllConnections(), new Promise((done) => server.close(done))),
  }
}
