import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { startGatewayProxy } from "../src/gateway-proxy.js"
import { chooseLocal, chosenLocal, describeOllama, ensureContext, findLocalModel, localModels, localPicks, localRoutes, localWorker, MIN_CONTEXT, ollamaInstall, pickLocal, startOllama } from "../src/local-model.js"
import { freshHome, ROOT } from "./helpers.js"

// LO-* (Kriya-Tavi docs/kriya-harness/LOCAL_MODELS.md §8): a free Ollama model,
// found, checked for tools, given a window the harness fits in, chosen, and
// used by the real DSH. Ollama itself isn't installed here: the fake below
// answers as Ollama's documented API does (/v1/models, /api/tags, /api/show
// with capabilities, model_info and parameters, /api/create with from and
// parameters, streamed chat completions with tools).

const OLLAMA_MODELS = {
  "gemma3:4b": { capabilities: ["completion", "vision"], arch: "gemma3", trained: 131072 },
  "llama3.2:3b": { capabilities: ["completion", "tools"], arch: "llama", trained: 131072 },
  "qwen2.5-coder:7b": { capabilities: ["completion", "tools", "insert"], arch: "qwen2", trained: 32768 },
}

async function fakeOllama(models = OLLAMA_MODELS) {
  const installed = new Map(Object.entries(models).map(([name, m]) => [name, { ...m, numCtx: m.numCtx ?? null }]))
  const seen = { creates: [], chats: [] }
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    const send = (status, value) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.method === "GET" && req.url === "/v1/models") return send(200, { object: "list", data: [...installed.keys()].map((id) => ({ id, object: "model", owned_by: "library" })) })
    if (req.method === "GET" && req.url === "/api/tags") return send(200, { models: [...installed.keys()].map((name) => ({ name, model: name })) })
    if (req.method === "POST" && req.url === "/api/show") {
      const m = installed.get(JSON.parse(body).model)
      if (!m) return send(404, { error: "model not found" })
      return send(200, { capabilities: m.capabilities, model_info: { "general.architecture": m.arch, [`${m.arch}.context_length`]: m.trained }, parameters: m.numCtx ? `num_ctx                        ${m.numCtx}\nstop "<|im_end|>"` : 'stop "<|im_end|>"' })
    }
    if (req.method === "POST" && req.url === "/api/create") {
      const ask = JSON.parse(body)
      seen.creates.push(ask)
      const from = installed.get(ask.from)
      if (!from) return send(404, { error: "from model not found" })
      installed.set(ask.model, { ...from, numCtx: ask.parameters?.num_ctx ?? null })
      return send(200, { status: "success" })
    }
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const chat = JSON.parse(body)
      seen.chats.push({ model: chat.model, tools: (chat.tools ?? []).length, auth: req.headers.authorization ?? null })
      const m = installed.get(chat.model)
      if (!m) return send(404, { error: { message: `model "${chat.model}" not found` } })
      // Ollama refuses tools for a model without the capability
      if (chat.tools?.length && !m.capabilities.includes("tools")) return send(400, { error: { message: `${chat.model} does not support tools` } })
      res.writeHead(200, { "content-type": "text/event-stream" })
      const base = { id: "c", object: "chat.completion.chunk", created: 1, model: chat.model }
      const event = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
      event({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: chat.tools?.length ? "Done, on a local model." : "Title" }, finish_reason: null }] })
      event({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      event({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })
      return res.end("data: [DONE]\n\n")
    }
    send(404, { error: "not found" })
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, installed, seen, close: () => new Promise((done) => server.close(done)) }
}

test("LO-01: each model's tools and window come from Ollama's own /api/show", () => {
  assert.deepEqual(describeOllama("qwen2.5-coder:7b", { capabilities: ["completion", "tools"], model_info: { "general.architecture": "qwen2", "qwen2.context_length": 32768 }, parameters: "num_ctx 8192\nstop x" }), { name: "qwen2.5-coder:7b", tools: true, vision: false, trained: 32768, numCtx: 8192 })
  // An older Ollama without capabilities: unknown, never guessed
  assert.deepEqual(describeOllama("m", {}), { name: "m", tools: null, vision: null, trained: null, numCtx: null })
})

test("LO-02: the pick: a tool-capable coder, never a model that can't call tools; plain words when none can", () => {
  const m = (name, tools, trained = 32768) => ({ name, tools, vision: false, trained, numCtx: null })
  assert.equal(pickLocal([m("gemma3:4b", false), m("llama3.2:3b", true), m("qwen2.5-coder:7b", true)], undefined, "Ollama").model.name, "qwen2.5-coder:7b")
  assert.equal(pickLocal([m("gemma3:4b", false), m("llama3.2:3b", true)], undefined, "Ollama").model.name, "llama3.2:3b")
  // Unknown tools (LM Studio, an old Ollama) are allowed after the known ones
  assert.equal(pickLocal([m("mystery", null), m("llama3.2:3b", true)], undefined, "x").model.name, "llama3.2:3b")
  assert.match(pickLocal([m("gemma3:4b", false)], undefined, "Ollama").error, /None of the models in Ollama can call tools.*ollama pull qwen2\.5-coder:7b/)
  assert.match(pickLocal([m("gemma3:4b", false)], "gemma3:4b", "Ollama").error, /gemma3:4b can't call tools/)
  assert.match(pickLocal([], undefined, "Ollama").error, /has no model yet.*ollama pull/)
  // Kriya's own variant isn't a choice of its own
  assert.equal(pickLocal([m("qwen2.5-coder:7b-kriya", true), m("qwen2.5-coder:7b", true)], undefined, "x").model.name, "qwen2.5-coder:7b")
})

test("LO-03: a window too small for the harness gets the -kriya variant once (same weights, from + parameters); a big enough one is used as is", async () => {
  const ollama = await fakeOllama()
  try {
    const { models } = await localModels(ollama.url)
    const coder = models.find((x) => x.name === "qwen2.5-coder:7b")
    const first = await ensureContext(ollama.url, coder, models)
    assert.deepEqual(first, { name: "qwen2.5-coder:7b-kriya", context: 32768, created: true })
    assert.deepEqual(ollama.seen.creates, [{ model: "qwen2.5-coder:7b-kriya", from: "qwen2.5-coder:7b", parameters: { num_ctx: 32768 }, stream: false }])
    // Next start: the variant exists with its window, nothing created again
    const again = await localModels(ollama.url)
    assert.deepEqual(await ensureContext(ollama.url, coder, again.models), { name: "qwen2.5-coder:7b-kriya", context: 32768, created: false })
    assert.equal(ollama.seen.creates.length, 1)
    // Already set large enough: used as is
    assert.deepEqual(await ensureContext(ollama.url, { name: "big", trained: 131072, numCtx: 65536 }, []), { name: "big", context: 65536, created: false })
    // Trained for less than the harness needs: said, nothing created
    const small = await ensureContext(ollama.url, { name: "tiny", trained: 8192, numCtx: null }, [])
    assert.match(small.warning, /trained for 8192 tokens only/)
    assert.equal(ollama.seen.creates.length, 1)
  } finally {
    await ollama.close()
  }
})

test("LO-04: findLocalModel on Ollama: the tool-capable coder, in its -kriya window; the person's choice wins and is kept privately", async () => {
  const home = freshHome()
  const ollama = await fakeOllama()
  try {
    const found = await findLocalModel({ url: ollama.url })
    // The pick, and every other model that can call tools (sized too); never the one that can't
    assert.deepEqual(found, { url: ollama.url, model: "qwen2.5-coder:7b-kriya", base: "qwen2.5-coder:7b", server: "your server", tools: true, context: 32768, created: true, others: [{ model: "llama3.2:3b-kriya", base: "llama3.2:3b", context: 32768, tools: true }] })
    chooseLocal("llama3.2:3b", home)
    assert.equal(statSync(join(home, "local-model.json")).mode & 0o777, 0o600)
    assert.deepEqual(chosenLocal(home), { name: "llama3.2:3b" })
    const chosen = await findLocalModel({ url: ollama.url, name: chosenLocal(home).name })
    assert.equal(chosen.model, "llama3.2:3b-kriya")
    assert.match((await findLocalModel({ url: ollama.url, name: "gemma3:4b" })).error, /can't call tools/)
    chooseLocal(null, home)
    assert.equal(chosenLocal(home), null)
    assert.throws(() => chooseLocal("bad name!", home), /isn't a model name/)
  } finally {
    await ollama.close()
  }
})

function kriya(args, cwd, extra) {
  return new Promise((done) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_") || k === "KRIYA_HOME"))
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...base, KRIYA_BROWSER: "off", KRIYA_ROUTER: "off", ...extra } })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 200_000)
    child.on("exit", (code) => (clearTimeout(timer), done({ code, stdout, stderr })))
  })
}

test("LO-RUN-01: a free Ollama model runs Kriya Harness on the real DSH, with no account and no API key: chosen, sized, sent tools", { timeout: 300_000 }, async () => {
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-ollama-")))
  mkdirSync(join(dir, ".git"))
  const ollama = await fakeOllama()
  try {
    const run = await kriya(["run", "--standalone", "--no-loop", "--local-model", ollama.url, "Say hello"], dir)
    const report = JSON.stringify({ exit: run.code, chats: ollama.seen.chats, creates: ollama.seen.creates, stderr: run.stderr.slice(-2000) }, null, 1)
    assert.equal(run.code, 0, report)
    assert.match(run.stderr, /qwen2\.5-coder:7b \(your server, .*\) runs on this computer/, report)
    assert.match(run.stderr, /Made qwen2\.5-coder:7b-kriya: the same model with a 32,768-token window/, report)
    // The work went to the local model, with the harness's tools, and no credential of any kind
    const work = ollama.seen.chats.filter((c) => c.tools > 0)
    assert.ok(work.length >= 1, report)
    assert.ok(work.every((c) => c.model === "qwen2.5-coder:7b-kriya" && c.auth === null), report)
    assert.ok(!ollama.seen.chats.some((c) => c.model === "gemma3:4b"), "the model without tools is never used")
  } finally {
    await ollama.close()
  }
})

test("LO-RUN-02: with Ollama on its usual port, Standalone with nothing set up finds it on its own (no flag)", { timeout: 300_000 }, async (t) => {
  const { createServer: net } = await import("node:net")
  const free = await new Promise((done) => {
    const s = net().once("error", () => done(false)).listen(11434, "127.0.0.1", () => s.close(() => done(true)))
  })
  if (!free) return t.skip("port 11434 is in use here (a real Ollama?): the automatic path is covered by LO-04's findLocalModel")
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-ollama-auto-")))
  mkdirSync(join(dir, ".git"))
  const ollama = await fakeOllama()
  // Ollama's usual address, forwarded to the fake
  const forward = createServer((req, res) => {
    const target = new URL(req.url, ollama.url.replace(/\/v1$/, ""))
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", async () => {
      const answer = await fetch(target, { method: req.method, headers: { "content-type": req.headers["content-type"] ?? "application/json" }, body: req.method === "GET" ? undefined : body })
      res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" })
      res.end(Buffer.from(await answer.arrayBuffer()))
    })
  })
  await new Promise((done) => forward.listen(11434, "127.0.0.1", done))
  try {
    const run = await kriya(["run", "--no-loop", "Say hello"], dir)
    const report = JSON.stringify({ exit: run.code, chats: ollama.seen.chats, stderr: run.stderr.slice(-2000) }, null, 1)
    assert.equal(run.code, 0, report)
    assert.match(run.stderr, /Standalone Mode/, report)
    assert.match(run.stderr, /qwen2\.5-coder:7b \(Ollama, http:\/\/127\.0\.0\.1:11434\/v1\) runs on this computer, found on its own/, report)
    assert.ok(ollama.seen.chats.some((c) => c.tools > 0 && c.model === "qwen2.5-coder:7b-kriya"), report)
    assert.doesNotMatch(run.stderr, /no model is set up yet/, report)
  } finally {
    await new Promise((done) => forward.close(done))
    await ollama.close()
  }
})

test("LO-05: the Developer tab lists each local model with its tools and window, and saves the person's choice", async () => {
  const home = freshHome()
  const ollama = await fakeOllama()
  const { handler } = await import("../plugins/cockpit/index.js")
  const h = handler({ folderOf: async () => undefined, localOn: () => true, home, localServers: [{ name: "Ollama", url: ollama.url }] })
  const act = async (body) => h.modelsAct(new Request("http://x/api/kriya.models", { method: "POST", body: JSON.stringify(body) }))
  try {
    const listed = (await act({ action: "local.list" })).local
    assert.deepEqual(listed.servers[0].models.map((m) => [m.name, m.tools, m.trained, m.small]), [
      ["gemma3:4b", false, 131072, false],
      ["llama3.2:3b", true, 131072, false],
      ["qwen2.5-coder:7b", true, 32768, false],
    ])
    assert.equal(listed.chosen, null)
    assert.equal((await act({ action: "local.choose", name: "llama3.2:3b" })).local.chosen, "llama3.2:3b")
    assert.deepEqual(JSON.parse(readFileSync(join(home, "local-model.json"), "utf8")), { name: "llama3.2:3b" })
    await assert.rejects(act({ action: "local.choose", name: "x y" }), /isn't a model name/)
    const off = handler({ folderOf: async () => undefined, localOn: () => false, home })
    await assert.rejects(off.modelsAct(new Request("http://x", { method: "POST", body: JSON.stringify({ action: "local.list" }) })), /aren't turned on/)
  } finally {
    await ollama.close()
  }
})

test("LO-06: MIN_CONTEXT leaves room for the harness's instructions and tools", () => {
  assert.ok(MIN_CONTEXT >= 16_384)
})

test("LO-07: Ollama installed but not running is found on each system and started; nothing else is ever started", async () => {
  const has = (...paths) => (p) => paths.includes(p)
  assert.deepEqual(ollamaInstall({ platform: "darwin", exists: has("/Applications/Ollama.app"), env: {}, home: "/Users/a" }), { how: "the Ollama app", command: "open", args: ["-g", "-a", "/Applications/Ollama.app"] })
  assert.deepEqual(ollamaInstall({ platform: "darwin", exists: has("/opt/homebrew/bin/ollama"), env: { PATH: "" }, home: "/Users/a" }), { how: "ollama serve", command: "/opt/homebrew/bin/ollama", args: ["serve"] })
  const appData = "C:\\Users\\a\\AppData\\Local"
  const winApp = join(appData, "Programs", "Ollama", "ollama app.exe")
  assert.equal(ollamaInstall({ platform: "win32", exists: has(winApp), env: { LOCALAPPDATA: appData } }).command, winApp)
  assert.deepEqual(ollamaInstall({ platform: "linux", exists: has("/usr/bin/ollama"), env: { PATH: "" } }), { how: "ollama serve", command: "/usr/bin/ollama", args: ["serve"] })
  assert.equal(ollamaInstall({ platform: "linux", exists: () => false, env: { PATH: "" } }), null)
  assert.equal(ollamaInstall({ platform: "win32", exists: () => false, env: {} }), null)

  // Already answering: nothing started
  const started = []
  const spawnImpl = (command, args, options) => (started.push({ command, args, detached: options.detached }), { on() {}, unref() {} })
  const upNow = async () => ({ ok: true })
  assert.deepEqual(await startOllama({ fetchImpl: upNow, spawnImpl, install: { how: "x", command: "x", args: [] } }), { started: false })
  assert.equal(started.length, 0)
  // Not installed: said, nothing started
  const down = async () => { throw new TypeError("fetch failed") }
  assert.deepEqual(await startOllama({ fetchImpl: down, spawnImpl, install: null }), { started: false, why: "not installed" })
  assert.equal(started.length, 0)
  // Installed and down: started detached, then answers
  let calls = 0
  const comesUp = async () => (++calls > 2 ? { ok: true } : Promise.reject(new TypeError("fetch failed")))
  assert.deepEqual(await startOllama({ fetchImpl: comesUp, spawnImpl, install: { how: "the Ollama app", command: "open", args: ["-a", "Ollama"] }, stepMs: 5, waitMs: 1000 }), { started: true, how: "the Ollama app" })
  assert.deepEqual(started, [{ command: "open", args: ["-a", "Ollama"], detached: true }])
  // Never answers: said plainly
  assert.deepEqual(await startOllama({ fetchImpl: down, spawnImpl, install: { how: "x", command: "x", args: [] }, stepMs: 5, waitMs: 20 }), { started: false, why: "didn't answer in time" })
  // localWorker starts it only when looking on this computer, never for an address the person gave
  const env = { KRIYA_LOCAL_MODEL: "http://192.168.1.9:11434/v1" }
  let asked = 0
  await localWorker(env, { offered: true, alone: true }, async () => ({ error: "x" }), async () => (asked++, { started: false }))
  assert.equal(asked, 0)
  await localWorker({ KRIYA_LOCAL_MODEL: "auto" }, { offered: true, alone: true }, async () => ({ error: "No local model server is running" }), async () => (asked++, { started: false }))
  assert.equal(asked, 1)
})

test("LO-08: every other local model is its own picker entry, routed to the same server under its sized name, with no credential", async () => {
  const local = { url: "", model: "qwen2.5-coder:7b-kriya", base: "qwen2.5-coder:7b", others: [{ model: "llama3.2:3b-kriya", base: "llama3.2:3b", context: 32768, tools: true }, { model: "mistral:7b", base: "mistral:7b", context: null, tools: null }] }
  assert.deepEqual(localPicks(local), [
    { id: "local-2", name: "Local · llama3.2:3b", contextWindow: 32768 },
    { id: "local-3", name: "Local · mistral:7b", contextWindow: 32768 },
  ])
  const seen = []
  const ollama = createServer(async (req, res) => {
    let body = ""
    for await (const c of req) body += c
    seen.push({ model: JSON.parse(body).model, auth: req.headers.authorization ?? null })
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" } }] }))
  })
  await new Promise((done) => ollama.listen(0, "127.0.0.1", done))
  local.url = `http://127.0.0.1:${ollama.address().port}/v1`
  const relay = await startGatewayProxy({ target: null, offline: "offline", encode: false, local: { url: local.url, model: local.model }, routes: localRoutes(local) })
  const send = (model) => fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer kriya-standalone" }, body: JSON.stringify({ model, messages: [{ role: "user", content: "x" }] }) })
  try {
    for (const id of ["local", "local-2", "local-3"]) assert.equal((await send(id)).status, 200, id)
    assert.deepEqual(seen, [
      { model: "qwen2.5-coder:7b-kriya", auth: null },
      { model: "llama3.2:3b-kriya", auth: null },
      { model: "mistral:7b", auth: null },
    ])
  } finally {
    await relay.close()
    await new Promise((done) => ollama.close(done))
  }
  // The profile lists them, sized, only with a local model running
  const dump = readFileSync(join(ROOT, "expected", "kriya.dump.yml"), "utf8")
  assert.match(dump, /KRIYA_LOCAL_MODELS/)
  assert.match(dump, /\^local-\\d\{1,2\}\$/)
})
