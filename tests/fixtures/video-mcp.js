// A small MCP server over stdio for the Video tests: one tool that only reads and one that acts. Nothing leaves this machine.
import { createInterface } from "node:readline"

const id = process.argv[2] ?? "x"
const extra = Number(process.argv[3] ?? 0)
const tool = (name, readOnlyHint) => ({ name, description: `${name} of ${id}`, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint } })
const tools = [tool("look", true), tool("make", false), ...Array.from({ length: extra }, (_, i) => tool(`more_${i}`, true))]
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`)
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const result = {
    initialize: () => ({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: id, version: "1" } }),
    "tools/list": () => ({ tools }),
    "tools/call": () => ({ content: [{ type: "text", text: `ANSWER-OF-${id} ${m.params.name}` }] }),
    "resources/list": () => ({ resources: [{ uri: `x://${id}`, name: `RESOURCE-OF-${id}` }] }),
    "resources/read": () => ({ contents: [{ uri: m.params.uri, text: `TEXT-OF-${id}` }] }),
  }[m.method]
  send(result ? { id: m.id, result: result() } : { id: m.id, error: { code: -32601, message: "no" } })
})
