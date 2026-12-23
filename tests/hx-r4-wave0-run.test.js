import assert from "node:assert/strict"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { mkdirSync, writeFileSync } from "node:fs"

import { projectHooksFile } from "../src/hooks.js"
import { addModel, saveKey, setDailyCap, setOrchestra } from "../src/own-models.js"
import { trust } from "../src/trust.js"
import { confirmCheck } from "../src/verify.js"
import { folder, kriya, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 Wave 0, R4-01 on the real, pinned DSH: signed out, the person's own orchestration, a worker whose
// provider answers 429. The provider is a loopback fake; a preload sends the custom provider's https address to it,
// so no certificate tool is needed and the test runs on Windows too.

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
const HOST = "https://provider.test"

async function fakeProvider(script, cost = 0) {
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

/** Sends the custom provider's https address to the loopback fake, in `kriya` and what it starts */
const toFake = (provider) => ({ NODE_OPTIONS: `--import=${pathToFileURL(join(ROOT, "tests", "fixtures", "to-provider.mjs")).href}`, KRIYA_TEST_PROVIDER: `${HOST} ${provider.url}` })

async function twoSteps(worker) {
  const home = freshHome()
  const dir = folder({ "package.json": JSON.stringify({ type: "commonjs", scripts: { test: "node check.js" } }), "check.js": 'console.log("ok")\n' })
  confirmCheck(dir, "npm test")
  const provider = await fakeProvider((body, entry, seen) => {
    if (!body.tools?.length) return { content: "Title" }
    if (entry.builder) return body.model === "fake/worker" ? worker(seen) : { content: "Built the step." }
    const results = body.messages.filter((m) => m.role === "tool")
    if (results.length === 0) return { toolCall: { name: "kriya_plan", args: { goal: "Two steps", steps: [{ title: "First", done_when: "npm test exits 0" }, { title: "Second", done_when: "npm test exits 0" }] } } }
    if (results.length <= 2) return { toolCall: { name: "kriya_step", args: { step: results.length } } }
    return { content: `Done. ${results.slice(1).map((r) => textOf(r.content)).join("\n---\n")}` }
  })
  const file = join(home, "own-models.json")
  saveKey("custom", "sk-test-own-0123456789abcdefgh", `${HOST}/v1`, file)
  addModel("custom", "fake/head", 65_536, file)
  addModel("custom", "fake/worker", 65_536, file)
  setOrchestra({ head: "own-1", worker: "own-2" }, file)
  const began = Date.now()
  const run = await kriya(["run", "--mode", "auto", "--loop", "Do two steps"], dir, { KRIYA_HOME: home, ...toFake(provider), KRIYA_LOOP_GUARD: "on", KRIYA_BROWSER: "off", KRIYA_CRITIC: "off", KRIYA_BLIND_REVIEW: "off", KRIYA_CARTRIDGES: "off" })
  await provider.close()
  const builders = provider.seen.filter((s) => s.builder)
  return { run, builders, ms: Date.now() - began, report: JSON.stringify({ code: run.code, builders, seen: provider.seen.length, stdout: run.stdout.slice(-2500), stderr: run.stderr.slice(-1500) }, null, 1) }
}

test("R4-01e: a worker that stays rate-limited is asked one round of 5, the lead builds, and the next step starts on the lead (real DSH)", { timeout: 300_000 }, async () => {
  const { run, builders, report } = await twoSteps(() => ({ status: 429 }))
  assert.equal(run.code, 0, report)
  const asked = builders.filter((b) => b.model === "fake/worker")
  assert.equal(asked.length, 5, report)
  assert.ok(asked.every((b) => b.step === 1), report)
  assert.deepEqual(builders.filter((b) => b.model === "fake/head").map((b) => b.step), [1, 2], report)
  assert.match(run.stdout, /Step 1 .*pass/, report)
  assert.match(run.stdout, /Step 2 .*pass/, report)
  assert.match(run.stdout, /worker model is still rate-limited/, report)
})

test("R4-01f: a short rate limit still recovers on the worker, which builds both steps (real DSH)", { timeout: 300_000 }, async () => {
  const { run, builders, report } = await twoSteps((seen) => (seen.filter((s) => s.model === "fake/worker").length <= 2 ? { status: 429 } : { content: "Built the step." }))
  assert.equal(run.code, 0, report)
  assert.deepEqual(builders.map((b) => `${b.model} ${b.step}`), ["fake/worker 1", "fake/worker 1", "fake/worker 1", "fake/worker 2"], report)
  assert.doesNotMatch(run.stdout, /rate-limited/, report)
})

test("R4-09: a hook's refusal says it covers this one call and the rest of the task goes on (real DSH)", { timeout: 300_000 }, async () => {
  const win = process.platform === "win32"
  const shell = win ? "pwsh" : "bash"
  const home = freshHome()
  const dir = folder()
  mkdirSync(join(dir, ".kriya"))
  const command = win ? "[Console]::Error.WriteLine('no pushes on Friday'); exit 2" : 'echo "no pushes on Friday" >&2; exit 2'
  writeFileSync(projectHooksFile(dir), JSON.stringify({ hooks: { PreToolUse: [{ matcher: win ? "pwsh" : "Bash", hooks: [{ type: "command", command }] }] } }))
  trust(projectHooksFile(dir), home)
  const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
  const { run, chats } = await spikeRun({
    home,
    dir,
    env: { KRIYA_HOOKS: "on" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      const n = results(body).length
      if (n === 0) return { toolCall: { name: shell, args: { command: "git push", description: "Push" } } }
      if (n === 1) return { toolCall: { name: "write", args: { file_path: "notes.txt", content: "done\n" } } }
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const [refused, wrote] = results(chats.findLast((c) => c.body.tools?.length).body)
  // The hook's own reason stays first
  assert.match(refused, /A hook of yours blocked this: no pushes on Friday/)
  assert.match(refused, new RegExp(`Only this ${shell} call was refused`))
  assert.match(refused, /rest of the task is still wanted/)
  assert.match(refused, /Don't repeat it or get around the rule another way/)
  assert.doesNotMatch(wrote, /refused/)
})

test("R4-10e: a saved daily limit stops the next paid request, and a start without one says so (real DSH)", { timeout: 300_000 }, async () => {
  const home = freshHome()
  const file = join(home, "own-models.json")
  // Each answer costs 60 cents
  const provider = await fakeProvider((body) => (body.tools?.length && !body.messages.some((m) => m.role === "tool") ? { toolCall: { name: "write", args: { file_path: "a.txt", content: "a\n" } } } : { content: "Done." }), 0.6)
  saveKey("custom", "sk-test-own-0123456789abcdefgh", `${HOST}/v1`, file)
  addModel("custom", "fake/only", 65_536, file)
  const run = (env = {}) => kriya(["run", "--mode", "auto", "Write a.txt"], folder(), { KRIYA_HOME: home, ...toFake(provider), KRIYA_LOCAL_MODEL: "off", KRIYA_BROWSER: "off", KRIYA_BLIND_REVIEW: "off", ...env })
  const free = await run()
  assert.equal(free.code, 0, free.stderr.slice(-1200))
  assert.match(free.stderr, /your own paid models have NO daily limit/)
  setDailyCap(500_000, file)
  const before = provider.seen.length
  const capped = await run()
  assert.match(capped.stderr, /your own paid models stop for today at \$0\.50 \(\$\d+\.\d\d used so far\)/)
  assert.match(capped.stdout + capped.stderr, /daily limit for your own paid models \(\$0\.50\) is used up/)
  assert.equal(provider.seen.length, before, "the provider was not asked again")
  // The shell's limit wins; one that isn't an amount is said, and the saved one holds
  const typo = await run({ KRIYA_DAILY_CAP_USD: "fifty cents" })
  await provider.close()
  assert.match(typo.stderr, /KRIYA_DAILY_CAP_USD isn't an amount Kriya can read/)
  assert.match(typo.stdout + typo.stderr, /is used up/)
})
