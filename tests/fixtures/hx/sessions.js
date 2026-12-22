import { mkdtempSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, SWITCHES } from "../../../src/modes.js"
import { folder, normalized, QUIET, spikeRun } from "./spike.js"

// HXT-REG-02 (Harness 3.0, TEST_STRATEGY §1): five scripted sessions on the real,
// pinned DSH whose first two agent requests (system prompt, tool schemas, messages)
// were recorded on 2.6.0 at HX0 (tests/fixtures/hx/snapshots/*.json). Every 3.0
// phase re-runs them with all 3.0 switches off and compares bytes after
// normalizing what differs run to run: the folder, the home, ids, dates and times.

// Machine-dependent engines held fixed, so a snapshot means the same on every computer:
// the browser tools need Chrome, the Editing Studio is on by default on some platforms
// Every other engine at its shipped default (the spike runs' QUIET set undone), with every 3.0 and 3.1
// switch explicitly off so HXT-REG-02 always proves the 2.6.0 off-state even with Standalone 3.0/3.1 on (HXD-15).
const H3_OFF = Object.fromEntries(SWITCHES.filter(([flag]) => [...HARNESS3_SWITCHES, ...HARNESS31_SWITCHES, ...HARNESS32_SWITCHES, ...HARNESS33_SWITCHES].includes(flag)).map(([, variable]) => [variable, "off"]))
const FIXED = { ...Object.fromEntries(Object.keys(QUIET).map((k) => [k, undefined])), ...H3_OFF, KRIYA_BROWSER: "off", KRIYA_EDIT: "off" }
// The person's own shared skills and instructions (~/.agents, DSH's agents home) stay out too
const agentsHome = () => mkdtempSync(join(tmpdir(), "kriya-hx-agents-"))

const TASK = "Fix the failing date test in src/date.js"
const FILES = { "package.json": JSON.stringify({ name: "hx-fixture", scripts: { test: "node -e 0" } }), "AGENTS.md": "Use two spaces.\n" }

/** The scripted model: one tool call (read package.json), then a final answer */
const script = (body) => {
  if (!body.tools?.length) return { content: "Spike check" }
  return body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { toolCall: { name: "read", args: { file_path: "package.json" } } }
}

/** An OpenAI-compatible local model server (Standalone), scripted like the gateway */
async function localModel(seen) {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "hx-local:7b", object: "model" }] }))
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    seen.push({ body })
    const reply = script(body)
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const event = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    if (reply.toolCall) {
      event({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_local", type: "function", function: { name: reply.toolCall.name, arguments: JSON.stringify(reply.toolCall.args) } }] }, finish_reason: null }] })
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

export const SESSIONS = {
  plain: { args: [] },
  quick: { args: ["--work", "quick"] },
  boost: { args: ["--work", "boost"] },
  investigate: { args: ["--work", "investigate"] },
  standalone: { args: ["--standalone"], standalone: true },
}

/** Dates, times and durations the runtime context and DSH stamp into a request, plus the OS-specific Docker hint on Linux */
const DARWIN_DOCKER = "`open -g -a Docker` (or `open -g -a OrbStack` if that is what's installed)"
const LINUX_DOCKER = "`systemctl --user start docker-desktop`"
export const scrub = (text) => {
  let out = text
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/g, "<time>")
    .replace(/\d{4}-\d{2}-\d{2}/g, "<date>")
    .replace(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*day\b/g, "<weekday>")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "<clock>")
    .replace(/"(?:created|timestamp)":\d+/g, '"$1":0')
  if (process.platform === "linux") out = out.replaceAll(LINUX_DOCKER, DARWIN_DOCKER)
  return out
}

/** Runs one named session; @returns its first two agent requests, normalized */
export async function snapshot(name, env = {}) {
  const session = SESSIONS[name]
  const dir = folder(FILES)
  const seen = []
  const local = session.standalone ? await localModel(seen) : null
  try {
    const result = await spikeRun({
      dir,
      job: TASK,
      args: [...session.args, ...(local ? ["--local-model", local.url] : [])],
      env: { ...FIXED, DSH_AGENTS_HOME: agentsHome(), ...env },
      chat: script,
    })
    if (result.run.code !== 0) throw new Error(`${name}: exit ${result.run.code}\n${result.run.stderr.slice(-1500)}`)
    const bodies = (local ? seen.map((s) => s.body) : result.chats.map((c) => c.body)).filter((b) => b?.tools?.length)
    if (bodies.length < 2) throw new Error(`${name}: ${bodies.length} agent requests`)
    return bodies.slice(0, 2).map((body) => JSON.parse(scrub(normalized(result, body))))
  } finally {
    await local?.close()
  }
}
