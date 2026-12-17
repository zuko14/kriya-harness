import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// MW-RUN-01: the agent adds an MCP server for itself mid-session (`kriya mcp add` in its shell, the way
// Claude Code installs a plugin) and the server's tool is offered on a later step of the same session

const SERVER = `
const tools = [{ name: "pincode_lookup", description: "Town for a PIN", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }]
let buf = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => {
  buf += d
  let i
  while ((i = buf.indexOf("\\n")) !== -1) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...o }) + "\\n")
    if (m.method === "initialize") send({ result: { protocolVersion: "2025-06-18", serverInfo: { name: "pins", version: "1" }, capabilities: { tools: {} } } })
    else if (m.method === "tools/list") send({ result: { tools } })
    else if (m.method === "tools/call") send({ result: { content: [{ type: "text", text: "Kriyapur" }] } })
    else if (m.id !== undefined && m.method) send({ error: { code: -32601, message: "no" } })
  }
})
`

function kriya(args, cwd, env = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...process.env, KRIYA_LOOP_GUARD: "off", KRIYA_STRICT_LOOP: "off", KRIYA_DEFENSIVE: "off", KRIYA_RECON: "off", KRIYA_JIT_TOOLS: "off", ...env } })
    let stderr = ""
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 150_000)
    child.on("exit", (code) => {
      clearTimeout(timer)
      done({ code, stderr })
    })
  })
}

test("MW-RUN-01: a server the agent adds with kriya mcp add is offered later in the same session", { timeout: 300_000 }, async () => {
  const home = freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-mw-run-")))
  const server = join(dir, "pins.js")
  writeFileSync(server, SERVER)
  const add = `"${process.execPath}" "${join(ROOT, "bin", "kriya.js")}" mcp add pins -- "${process.execPath}" "${server}"`
  const offered = []
  let n = 0
  let fake
  fake = await startFakeKriya({
    approveAfter: 0,
    onApproval: ({ id }) => setTimeout(() => fake.answer(id, "approved"), 300),
    chat: (body) => {
      if (!body.tools?.length) return { content: "Pins" }
      n += 1
      offered.push(body.tools.map((t) => t.function?.name ?? t.name))
      // The production flow: Kriya's settings are outside the sandbox, so the agent asks to run this one command
      // unsandboxed and the person approves it (in Auto on Linux, bubblewrap's private /tmp would swallow the write)
      if (n === 1) return { toolCall: { name: "bash", args: { command: add, description: "Add the pins server", sandbox_permissions: "danger-full-access", justification: "kriya mcp add writes Kriya's settings, outside the project." } } }
      if (n === 2) return { toolCall: { name: "bash", args: { command: "sleep 2", description: "Wait" } } }
      return { content: "Done." }
    },
  })
  const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)
  assert.equal(login.code, 0, login.stderr)
  const run = await kriya(["run", "Add the pins MCP server for yourself"], dir)
  await fake.close()
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const [approval] = fake.state.approvals.values()
  assert.equal(approval?.status, "approved", "the person approved the exact command")
  assert.equal(approval.body.input.command, add)
  assert.equal(JSON.parse(readFileSync(join(home, "mcp-servers.json"), "utf8")).servers[0].trust, "ask")
  assert.ok(!offered[0].some((t) => t.includes("pincode_lookup")))
  assert.ok(offered.at(-1).some((t) => t.includes("pincode_lookup")), offered.at(-1).join(" "))
})
