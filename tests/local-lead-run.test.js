import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { confirmCheck } from "../src/verify.js"
import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// Local lead end to end on the real, pinned DSH (`kriya run --loop --orchestra
// --local-model`, KRIYA_LOCAL_LEAD=on): the session and every builder run on a
// fake local model; Kriya's head (escalation) only answers two tool-less calls,
// the plan refinement and one diagnosis. The check fails twice, then passes.
// Nothing leaves this machine.

function kriya(args, cwd, env = {}) {
  return new Promise((done) => {
    const off = { KRIYA_LOOP_GUARD: "off", KRIYA_STRICT_LOOP: "off", KRIYA_DEFENSIVE: "off", KRIYA_RECON: "off", KRIYA_JIT_TOOLS: "off", KRIYA_ROUTER: "off", KRIYA_LOOP: "off", KRIYA_LOOP_V2: "off", KRIYA_BUDGET: "off", KRIYA_ANCHOR: "off", KRIYA_BROWSER: "off", KRIYA_CARTRIDGES: "off", KRIYA_ORCHESTRA: "off" }
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_LOCAL")))
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...base, ...off, ...env } })
    let stderr = ""
    child.stdout.on("data", () => {})
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 200_000)
    child.on("exit", (code) => {
      clearTimeout(timer)
      done({ code, stderr })
    })
  })
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))

/** A stand-in for Ollama: the lead plans and runs step 1; a builder says it built */
async function fakeLocal(model) {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: model, object: "model" }] }))
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const first = textOf(body.messages.find((m) => m.role === "user")?.content)
    const builder = first.includes("Do only this step, then stop.")
    const results = body.messages.filter((m) => m.role === "tool").length
    seen.push({ builder, refined: first.includes("Pass the check"), tools: body.tools?.length ?? 0, think: body.reasoning_effort, retry: first.includes("The previous attempt failed"), diagnosis: first.includes("A stronger model read this failure"), auth: req.headers.authorization })
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const event = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`)
    const call = (name, args) => event({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `t${seen.length}`, type: "function", function: { name, arguments: args } }] }, finish_reason: null }] })
    if (!body.tools?.length) event({ ...base, choices: [{ index: 0, delta: { content: "Title" }, finish_reason: null }] })
    else if (builder) event({ ...base, choices: [{ index: 0, delta: { content: "Built the step locally." }, finish_reason: null }] })
    // The lead's draft, with a trailing comma a small model might write: the relay repairs it
    else if (results === 0) call("kriya_plan", '{"goal": "Make the check pass", "steps": [{"title": "draft", "done_when": "npm test exits 0"}],}')
    else if (results === 1) call("kriya_step", "{step: 1}")
    else event({ ...base, choices: [{ index: 0, delta: { content: "Done." }, finish_reason: null }] })
    event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => server.close(done)) }
}

test("LL-RUN-01: Local lead: the session and every builder on the local model; the head only refines the plan and diagnoses once (real DSH)", { timeout: 300_000 }, async () => {
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-ll-run-")))
  mkdirSync(join(dir, ".git"))
  writeFileSync(join(dir, "check.js"), 'const fs = require("node:fs")\nconst n = Number(fs.existsSync(".runs") ? fs.readFileSync(".runs", "utf8") : 0) + 1\nfs.writeFileSync(".runs", String(n))\nif (n < 3) { console.error("LL-CHECK: not yet, run " + n); process.exit(1) }\nconsole.log("LL-CHECK: ok")\n')
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "commonjs", scripts: { test: "node check.js" } }))
  confirmCheck(dir, "npm test")
  const local = await fakeLocal("mimo-test:9b")
  const head = []
  const fake = await startFakeKriya({
    approveAfter: 0,
    orchestra: { head: "escalation", worker: "budget" },
    localModels: true,
    chat: (body) => {
      head.push({ model: body.model, stream: Boolean(body.stream), tools: body.tools?.length ?? 0, prompt: textOf(body.messages.at(-1)?.content) })
      if (/drafted this plan/.test(textOf(body.messages.at(-1)?.content)))
        return { content: '{"goal":"Make the check pass","steps":[{"title":"Pass the check","done_when":"npm test exits 0","files":["check.js"]}]}' }
      if (/keeps failing/.test(textOf(body.messages.at(-1)?.content))) return { content: "Root cause: the check needs a third run; build again." }
      return { content: "Title" }
    },
  })
  try {
    const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)
    assert.equal(login.code, 0, login.stderr)
    const run = await kriya(["run", "--loop", "--orchestra", "--local-model", local.url, "Make the check pass"], dir, { KRIYA_LOCAL_LEAD: "on", KRIYA_ESCALATE_AFTER: "2" })
    const headCalls = head.filter((h) => !/^Title$/.test(h.prompt) && (h.prompt.includes("drafted this plan") || h.prompt.includes("keeps failing")))
    const report = JSON.stringify({ exit: run.code, head, local: local.seen, stderr: run.stderr.slice(-1500) }, null, 1)
    assert.equal(run.code, 0, report)
    // The head: exactly the plan refinement and one diagnosis, each non-streamed and without tools
    assert.deepEqual(headCalls.map((h) => (h.prompt.includes("drafted") ? "plan" : "diagnosis")), ["plan", "diagnosis"], report)
    assert.ok(headCalls.every((h) => h.model === "escalation" && !h.stream && h.tools === 0), report)
    assert.ok(head.every((h) => !h.stream || h.tools === 0), "the head never ran an agent turn with tools")
    // The local model: the lead and three builders; the first build without thinking, the retries with it
    const builders = local.seen.filter((s) => s.builder && s.tools > 0)
    assert.equal(builders.length, 3, report)
    assert.equal(builders[0].think, "none", report)
    assert.ok(builders.slice(1).every((b) => b.think === undefined && b.retry), report)
    assert.equal(builders[2].diagnosis, true, "the third builder read the head's diagnosis")
    assert.ok(local.seen.every((s) => s.auth === undefined), "no token reaches the local server")
    // The lead is lean: far fewer tools than a full belt
    const lead = local.seen.find((s) => !s.builder && s.tools > 0)
    assert.ok(lead.tools <= 35, `${lead.tools} tools`)
    // The refined plan is the one that ran: its step's title, not the draft's
    assert.ok(builders.every((b) => b.refined), report)
    assert.match(run.stderr, /Local lead · mimo-test:9b \+ escalation: the session and its builders run on this computer; the frontier model only refines plans and diagnoses stuck steps, at most 8 calls a session\. Sessions start on it\./, report)
    if (process.env.LL_DEBUG) console.log(report)
  } finally {
    await fake.close()
    await local.close()
  }
})
