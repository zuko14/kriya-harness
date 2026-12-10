import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"

import { KriyaError } from "../src/api.js"
import { createAsk } from "../src/edit/director/ask.js"
import { gatewaySend } from "../src/edit/director/gateway.js"
import { CLOUD_ONLY, localModels, NO_MODEL } from "../src/edit/director/local.js"
import { createGovernor } from "../src/edit/loop/governor.js"
import { bundledManifest, fetchFeatures, LOCAL_FEATURES, runtimeManifest } from "../src/edit/runtime/fetch.js"
import { manifestFrom } from "../src/edit/runtime/cli.js"
import { checkRuntime } from "../src/edit/runtime/doctor.js"
import { freshHome } from "./helpers.js"

// The Editing Studio in Standalone Mode: signed out, or Kriya unreachable (503 from a
// suspended host, a refused port), the Director's slots run on the person's own models
// (own-models.json) or a local OpenAI-compatible server; local features stay on; a Kriya
// that answers and refuses (401, 403, 426) is never worked around.

const KEY = "sk-test-edit-standalone-0123456789"

/** An OpenAI-compatible provider recording what it got; `refuse(body)` may answer 400 first */
async function provider({ refuse = () => false, reply = () => ({ ok: true }) } = {}) {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
    seen.push({ url: req.url, auth: req.headers.authorization, body })
    if (refuse(body)) return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `unknown field near ${KEY}` } }))
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply(body)) }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } }))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => server.close(done)) }
}

/** A Kriya answering every request with one status */
async function kriyaAnswering(status) {
  const hits = []
  const server = createServer((req, res) => {
    hits.push(req.url)
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: status === 401 ? "unauthorized" : "server_error", message: "Refused." }))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { hits, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) }
}

/** The person's setup as Settings → Models saves it (a custom provider at `url`) */
function ownSetup(home, url, { orchestra = null, models = ["vendor/head", "vendor/worker"] } = {}) {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, "own-models.json"), JSON.stringify({ version: 1, keys: { custom: { key: KEY, url } }, models: models.map((model, i) => ({ id: `own-${i + 1}`, provider: "custom", model, contextWindow: 131072 })), orchestra }))
  return join(home, "own-models.json")
}

const noLocal = async () => ({ error: "none" })
const chat = (model) => ({ model, messages: [{ role: "user", content: "hi" }], reasoning: { effort: "low" }, response_format: { type: "json_schema", json_schema: { name: "t", schema: { type: "object" } } } })

test("ES-01: signed out, the Director's call goes to the person's own model, with their key and its real name; never to Kriya", async () => {
  const home = freshHome()
  const p = await provider()
  try {
    const local = localModels({ file: ownSetup(home, p.url), find: noLocal })
    const send = gatewaySend({ device: () => null, local })
    const answer = await send(chat("budget"))
    assert.ok(Array.isArray(answer.choices))
    assert.equal(p.seen.length, 1)
    assert.equal(p.seen[0].url, "/v1/chat/completions")
    assert.equal(p.seen[0].auth, `Bearer ${KEY}`)
    assert.equal(p.seen[0].body.model, "vendor/head", "no orchestration: the first own model answers every tier")
    assert.equal(p.seen[0].body.stream, false)
  } finally {
    await p.close()
  }
})

test("ES-02: a suspended Kriya (503) or a refused port fall back to own models, and Kriya isn't asked again for a minute", async () => {
  const home = freshHome()
  const p = await provider()
  const down = await kriyaAnswering(503)
  try {
    const local = localModels({ file: ownSetup(home, p.url), find: noLocal })
    const send = gatewaySend({ device: () => ({ url: down.url, token: "t" }), local })
    await send(chat("balanced"))
    await send(chat("balanced"))
    assert.deepEqual(down.hits, ["/api/harness/v1/chat/completions"], "asked once, then remembered as down")
    assert.equal(p.seen.length, 2)
    const refused = localModels({ file: ownSetup(home, p.url), find: noLocal })
    await gatewaySend({ device: () => ({ url: "http://127.0.0.1:9", token: "t" }), local: refused })(chat("balanced"))
    assert.equal(p.seen.length, 3)
  } finally {
    await p.close()
    await down.close()
  }
})

test("ES-03 (security): a Kriya that answers 401 is never worked around: the refusal stands, the own provider is never called", async () => {
  const home = freshHome()
  const p = await provider()
  const refusing = await kriyaAnswering(401)
  try {
    const local = localModels({ file: ownSetup(home, p.url), find: noLocal })
    await assert.rejects(gatewaySend({ device: () => ({ url: refusing.url, token: "t" }), local })(chat("balanced")), (error) => error instanceof KriyaError && error.status === 401)
    assert.equal(p.seen.length, 0)
    assert.equal(local.isDown(), false)
  } finally {
    await p.close()
    await refusing.close()
  }
})

test("ES-04: the person's orchestration splits the tiers (head: balanced and escalation; worker: budget); a local server alone answers all", async () => {
  const home = freshHome()
  const p = await provider()
  try {
    const file = ownSetup(home, p.url, { orchestra: { head: "own-1", worker: "own-2" } })
    const routes = await localModels({ file, find: noLocal }).routes()
    assert.deepEqual(Object.fromEntries(Object.entries(routes).map(([t, r]) => [t, r.model])), { balanced: "vendor/head", escalation: "vendor/head", budget: "vendor/worker" })
    const localOnly = localModels({ file: join(home, "missing.json"), find: async () => ({ url: p.url, model: "qwen2.5-coder:7b", server: "Ollama" }) })
    const lr = await localOnly.routes()
    assert.deepEqual([lr.balanced.model, lr.budget.model, lr.escalation.model], ["qwen2.5-coder:7b", "qwen2.5-coder:7b", "qwen2.5-coder:7b"])
    await localOnly.send(chat("escalation"))
    assert.equal(p.seen.at(-1).auth, undefined, "a local server gets no key")
    // Own models plus a local server: the local one builds (budget)
    const mixed = await localModels({ file: ownSetup(join(home, "m"), p.url, { models: ["vendor/head"] }), find: async () => ({ url: p.url, model: "local-coder", server: "Ollama" }) }).routes()
    assert.deepEqual([mixed.balanced.model, mixed.budget.model], ["vendor/head", "local-coder"])
  } finally {
    await p.close()
  }
})

test("ES-05: no model at all says so plainly; the Studio's status names where the Director runs, never a key", async () => {
  const home = freshHome()
  const none = localModels({ file: join(home, "missing.json"), find: noLocal })
  await assert.rejects(none.send(chat("balanced")), (error) => error.code === "no_model" && error.message === NO_MODEL)
  assert.deepEqual(await none.status(null), { mode: "none", reason: "signed_out", message: NO_MODEL })
  const own = localModels({ file: ownSetup(home, "https://api.example.com/v1"), find: noLocal })
  const status = await own.status(null)
  assert.deepEqual(status, { mode: "own", reason: "signed_out", label: "Custom · vendor/head", level: "balanced", cloudOnly: CLOUD_ONLY })
  assert.ok(!JSON.stringify(status).includes(KEY))
  assert.deepEqual(await own.status({ url: "x", token: "t" }), { mode: "kriya" })
  own.markDown()
  assert.equal((await own.status({ url: "x", token: "t" })).reason, "server_unreachable")
})

test("ES-06: a provider that refuses Kriya's extras (reasoning, json_schema) gets them dropped in turn; its error never shows the key", async () => {
  const home = freshHome()
  const p = await provider({ refuse: (body) => "reasoning" in body || body.response_format?.type === "json_schema" })
  try {
    const local = localModels({ file: ownSetup(home, p.url), find: noLocal })
    await local.send(chat("balanced"))
    assert.deepEqual(p.seen.map((s) => [("reasoning" in s.body), s.body.response_format?.type ?? null]), [[true, "json_schema"], [false, "json_schema"], [false, "json_object"]])
    await local.send(chat("balanced"))
    assert.equal(p.seen.length, 4, "what worked is remembered: one call")
    const strict = await provider({ refuse: () => true })
    const failing = localModels({ file: ownSetup(join(home, "s"), strict.url), find: noLocal })
    await assert.rejects(failing.send({ model: "balanced", messages: [] }), (error) => error.status === 400 && !error.message.includes(KEY) && /Custom · vendor\/head answered 400/.test(error.message))
    await strict.close()
  } finally {
    await p.close()
  }
})

test("ES-07: a real Director slot through the Governor answers from the own model when signed out (source: model)", async () => {
  const home = freshHome()
  const p = await provider({ reply: () => ({ title: "Offline cut" }) })
  try {
    const local = localModels({ file: ownSetup(home, p.url), find: noLocal })
    const ask = createAsk({ governor: createGovernor({ send: gatewaySend({ device: () => null, local }), windowMs: 10 }) })
    const answer = await ask({ task: "title", schema: { type: "object", required: ["title"], properties: { title: { type: "string" } } }, view: "v", request: "Name this cut.", maxOutput: 200, fallback: () => ({ title: "Untitled" }) })
    assert.equal(answer.source, "model")
    assert.deepEqual(answer.value, { title: "Offline cut" })
  } finally {
    await p.close()
  }
})

test("ES-08: features: unreachable Kriya → this computer's own (no stock search, no phone orders); a refusal → all off", async () => {
  const down = await kriyaAnswering(503)
  const refusing = await kriyaAnswering(401)
  try {
    let marked = false
    const offline = await fetchFeatures({ url: down.url, token: "t" }, { onDown: () => (marked = true) })
    assert.deepEqual(offline, { ...LOCAL_FEATURES })
    assert.equal(marked, true)
    assert.equal(offline.mediaSearch, true, "Standalone looks up licensed pictures itself")
    assert.equal(offline.taviOrder, false)
    for (const on of ["visuals", "playbooks", "motion", "assembly", "directorLoop", "typeKit"]) assert.equal(offline[on], true, on)
    const off = await fetchFeatures({ url: refusing.url, token: "t" })
    assert.ok(Object.values(off).every((v) => v === false), "a refusal fails closed")
  } finally {
    await down.close()
    await refusing.close()
  }
})

test("ES-09: kriya edit setup --manifest takes a file or https only, and installs nothing that isn't signed by the trusted key", async () => {
  const home = freshHome()
  const file = join(home, "manifest.json")
  writeFileSync(file, JSON.stringify({ manifest: JSON.stringify({ version: "1" }), signature: "AAAA" }))
  await assert.rejects(manifestFrom(file), /isn't signed by a key this client trusts/)
  await assert.rejects(manifestFrom("http://example.com/m.json"), /a file or an https address/)
  await assert.rejects(manifestFrom(join(home, "nope.json")), /Can't read/)
  writeFileSync(file, "not json")
  await assert.rejects(manifestFrom(file), /not JSON/)
})

test("ES-10: kriya edit doctor with system FFmpeg and no Media Runtime says editing works on this FFmpeg", async () => {
  const answers = {
    "ffmpeg -version": "ffmpeg version 8.0.1 Copyright",
    "ffprobe -version": "ffprobe version 8.0.1 Copyright",
    "ffmpeg -hide_banner -encoders": "",
    "uv --version": "uv 0.13.1",
  }
  const lines = []
  const report = await checkRuntime({ home: freshHome(), platform: "darwin-arm64", run: async (c, a) => answers[[c, ...a].join(" ")] ?? Promise.reject(new Error("ENOENT")), free: () => 300e9, memory: 16 * 2 ** 30, cpu: "Apple M5", cwd: "/", say: (l) => lines.push(l) })
  assert.equal(report.editing, "local")
  assert.match(lines.join("\n"), /ok {4}editing on this FFmpeg 8\.0\.1: import, cutting, captions, grading and export work now/)
  assert.match(lines.join("\n"), /no Kriya account needed/)
})

test("ES-11: a fresh npm install gets the Media Runtime with no account: the signed manifest in the package, verified by the pinned key", async () => {
  const bundled = bundledManifest()
  assert.ok(bundled.data.platforms["darwin-arm64"], "the platform the Studio runs on by default")
  for (const a of bundled.data.platforms["darwin-arm64"].artifacts) assert.match(a.url, /^https:\/\//)
  // Not by any other key, and not a byte changed
  assert.throws(() => bundledManifest(["MCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE="]), /isn't signed by a key this client trusts/)
  const lines = []
  // Signed out
  assert.equal((await runtimeManifest(null, { say: (l) => lines.push(l) })).text, bundled.text)
  // Suspended (503) or a refused port: the bundled one, said plainly
  const suspended = await kriyaAnswering(503)
  try {
    assert.equal((await runtimeManifest({ url: suspended.url, token: "t" }, { say: (l) => lines.push(l) })).text, bundled.text)
  } finally {
    await suspended.close()
  }
  assert.equal((await runtimeManifest({ url: "http://127.0.0.1:9", token: "t" }, { say: (l) => lines.push(l) })).text, bundled.text)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /signed manifest in this package/)
  // A Kriya that answers and refuses stands: editing switched off (404), or the device refused (401).
  // One that sends a manifest it didn't sign is refused, never replaced
  for (const status of [404, 401]) {
    const refusing = await kriyaAnswering(status)
    try {
      await assert.rejects(runtimeManifest({ url: refusing.url, token: "t" }), status === 404 ? /isn't available on your Kriya/ : undefined)
    } finally {
      await refusing.close()
    }
  }
  const forged = async () => {
    throw new (await import("../src/edit/runtime/manifest.js")).RuntimeError("This runtime isn't signed by a key this client trusts, so it won't be installed.")
  }
  await assert.rejects(runtimeManifest({ url: "x", token: "t" }, { fetchImpl: forged }), /isn't signed/)
})
