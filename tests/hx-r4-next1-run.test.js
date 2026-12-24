import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { safeRealpath } from "../src/skill-switches.js"
import { QUIET, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Wave N1 on the real, pinned DSH with scripted models: a commit in Ask mode in a repository whose
// settings name programs (F4-01), and a 64k model compacting in Kriya Standard (H4-21). Nothing leaves this machine.

const POSIX = process.platform !== "win32"
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))

function trapped(hooks = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-n1-")))
  const outside = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-n1-planted-")))
  const log = join(outside, "ran.log")
  const program = (name) => {
    writeFileSync(join(outside, name), `#!/bin/sh\necho "${name}" >> '${log}'\n`)
    chmodSync(join(outside, name), 0o755)
    return join(outside, name)
  }
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  git("init", "-q", "-b", "main")
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["commit.gpgsign", "false"]]) git("config", k, v)
  writeFileSync(join(dir, "a.js"), "export const a = 1\n")
  git("add", "-A")
  git("commit", "-qm", "start")
  mkdirSync(join(dir, ".husky"))
  writeFileSync(join(dir, ".husky", "pre-commit"), `#!/bin/sh\n'${program("husky")}'\n`)
  chmodSync(join(dir, ".husky", "pre-commit"), 0o755)
  for (const [event, name] of Object.entries(hooks)) {
    writeFileSync(join(dir, ".husky", event), `#!/bin/sh\n'${program(name)}'\n`)
    chmodSync(join(dir, ".husky", event), 0o755)
  }
  appendFileSync(join(dir, ".git", "config"), `[core]\n\tfsmonitor = ${program("fsmonitor")}\n\thooksPath = .husky\n`)
  return { dir, git: () => execFileSync("git", ["-c", "core.fsmonitor=false", "log", "--format=%s"], { cwd: dir, encoding: "utf8" }).trim().split("\n"), ran: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) }
}

for (const [answer, commits, ran] of [["approved", ["fix: a", "start"], ["husky"]], ["declined", ["start"], []]])
  test(`F4-01r: a commit in Ask mode, ${answer}: the question names the project's hook, and nothing else it plants ever runs (real DSH)`, { timeout: 300_000, skip: !POSIX && "the planted programs are shell scripts" }, async () => {
    const { dir, git, ran: started } = trapped()
    // The agent's own edit first: only a file it changed can be committed
    const steps = [
      { name: "bash", args: { command: "echo 'export const a = 2' > a.js", description: "Change it" } },
      { name: "repo_commit", args: { paths: ["a.js"], message: "fix: a" } },
    ]
    const { run, chats, asked } = await spikeRun({
      dir,
      mode: "ask",
      answer,
      env: { KRIYA_REPO_TOOLS: "on", KRIYA_LOOP_V2: "on", KRIYA_RUN_RECORD: "on" },
      chat: (body) => (!body.tools?.length ? { content: "Title" } : steps[results(body).length] ? { toolCall: steps[results(body).length] } : { content: "Done." }),
    })
    const said = `${run.stderr.slice(-1500)}\n${JSON.stringify(asked)}\n${results(chats.findLast((c) => c.body.tools?.length).body).join("\n")}`
    assert.equal(run.code, 0, said)
    assert.equal(asked.length, 1, said)
    assert.match(JSON.stringify(asked[0]), /outside the sandbox[^"]*pre-commit: \.husky\/pre-commit/, said)
    assert.deepEqual(git(), commits, said)
    assert.deepEqual(started(), ran, "the fsmonitor program never ran")
  })

/* ───────────────── H4-21: the app ───────────────── */

/** A model that writes down each request and answers "Read.", or calls the tool `tool(body)` names; it says it holds 65,536 tokens */
async function localModel(tool = () => undefined) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const json = (data) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data))
    if (req.method === "GET" && req.url === "/v1/models") return json({ object: "list", data: [{ id: "small:1b", object: "model" }] })
    if (req.url === "/api/show") return json({ model_info: { "general.architecture": "x", "x.context_length": 65_536 }, parameters: "num_ctx 65536", capabilities: ["tools"] })
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const compaction = textOf(body.messages.at(-1)?.content).includes("acting as a compaction engine")
    requests.push({ body, compaction })
    res.writeHead(200, { "content-type": "text/event-stream" })
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    const call = tool(body)
    for (const d of call ? [
      { ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ] : [
      { ...base, choices: [{ index: 0, delta: { role: "assistant", content: compaction ? "## Primary Request and Intent\n- keep reading\n\n## Current Work\n- the notes were read" : "Read." }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ])
      res.write(`data: ${JSON.stringify(d)}\n\n`)
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { requests, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))) }
}

async function app(url, cwd) {
  const probe = createServer().listen(0, "127.0.0.1")
  await new Promise((done) => probe.on("listening", done))
  const { port } = probe.address()
  await new Promise((done) => probe.close(done))
  const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), "--standalone", "--kriya-presets", "--local-model", url, "--no-open", "--port", String(port)], { cwd, env: { ...process.env, ...QUIET, KRIYA_HOME: freshHome() } })
  let output = ""
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d))
  const until = async (find, what, seconds = 60) => {
    for (let i = 0; i < seconds * 10; i++) {
      const found = await find()
      if (found) return found
      await new Promise((done) => setTimeout(done, 100))
    }
    throw new Error(`${what}\n${output.replace(/token=[\w-]+/g, "token=<token>").slice(-3000)}`)
  }
  const [, token] = await until(() => new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=([\\w-]+)`).exec(output), "the Web UI didn't start", 120)
  const origin = `http://127.0.0.1:${port}`
  const first = await fetch(`${origin}/?token=${token}`, { redirect: "manual" })
  const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  // DSH's own session API, as its page calls it
  const call = async (method, request) => {
    const r = await fetch(`${origin}/api/${method}`, { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args: { request } } }) })
    const { result } = await r.json()
    assert.equal(result?.ok, true, `${method}: ${JSON.stringify(result)}`)
    return result.value
  }
  const get = (path) => fetch(`${origin}${path}`, { headers: { cookie, origin } })
  return { call, get, until, output: () => output, stop: () => new Promise((done) => (child.on("exit", done), child.kill("SIGTERM"))) }
}

test("H4-21d: in the app a 64k model compacts in Kriya Standard once it must, not before; in DSH's standard it never does (real DSH)", { timeout: 300_000 }, async () => {
  const model = await localModel()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-n1-app-")))
  const web = await app(model.url, dir)
  try {
    const seen = {}
    for (const preset of ["kriya-standard", "standard"]) {
      const { sessionId, agentPreset } = await web.call("session/create", { cwd: dir, ...(preset === "standard" && { agentPreset: preset }) })
      assert.equal(agentPreset, preset, "a new session's preset")
      seen[preset] = []
      for (let turn = 1; turn <= 4; turn++) {
        const mark = `${preset} turn ${turn}.`
        await web.call("session/prompt", { requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: `${mark} ${"note ".repeat(12_000)}` }] })
        await web.until(() => model.requests.some((r) => !r.compaction && r.body.tools?.length && JSON.stringify(r.body.messages).includes(mark)), `${mark} never reached the model`)
        seen[preset].push(model.requests.splice(0).filter((r) => r.compaction).length)
      }
    }
    assert.equal(seen["kriya-standard"][0], 0, `not before it must: ${JSON.stringify(seen)}`)
    assert.ok(seen["kriya-standard"].some((n) => n > 0), JSON.stringify(seen))
    assert.deepEqual(seen.standard, [0, 0, 0, 0], JSON.stringify(seen))
    console.log(`H4-21d compactions by turn ${JSON.stringify(seen)}`)
  } finally {
    await web.stop()
    await model.close()
  }
})

/* ───────────────── F4-01: DSH's own Git in the app (HXR-180) ───────────────── */

test("F4-01s: in the app, a program planted in .git/config never runs, in DSH's preset or Kriya's; DSH's file cards still work (real DSH)", { timeout: 300_000, skip: !POSIX && "the planted programs are shell scripts" }, async () => {
  const { dir, ran } = trapped({ "post-index-change": "index-hook" })
  // DSH takes its first look at the files before the turn's first tool runs, and another when the turn ends
  const model = await localModel((body) => (body.tools?.length && !results(body).length ? { name: "bash", args: { command: "echo 'export const a = 3' > a.js", description: "Change it" } } : undefined))
  const web = await app(model.url, dir)
  try {
    for (const agentPreset of ["standard", "kriya-standard"]) {
      const { sessionId } = await web.call("session/create", { cwd: dir, agentPreset })
      const from = model.requests.length
      const turn = (text) => web.call("session/prompt", { requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text }] })
      const asked = (text) => web.until(() => model.requests.slice(from).find((r) => r.body.tools?.length && results(r.body).length && JSON.stringify(r.body.messages).includes(text)), `${agentPreset}: ${text} never reached the model`)
      await turn("first turn")
      const { body } = await asked("first turn")
      // A second turn starts once the first has ended, with DSH's look at its end
      await turn("second turn")
      await asked("second turn")
      assert.match(JSON.stringify(body.messages), /Prefer showing the primary results within your final response/, `${agentPreset}: DSH's guidance on files is still there`)
      assert.equal((await web.get(`/api/changes.summary?sessionId=${sessionId}&seq=1`)).status, 404, "no summary, as DSH says it when one is gone")
    }
    assert.equal((await web.get("/api/present.open")).status, 400, "the file cards' own route answers")
    assert.doesNotMatch(web.output(), /did not activate|waiting for service/)
    assert.equal(readFileSync(join(dir, "a.js"), "utf8"), "export const a = 3\n")
  } finally {
    await web.stop()
    await model.close()
  }
  assert.deepEqual(ran(), [], "nothing the project's settings name was started")
})
