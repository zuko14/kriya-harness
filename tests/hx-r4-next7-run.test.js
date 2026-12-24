import assert from "node:assert/strict"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

import { activityDir } from "../src/activity-ledger.js"
import { readLedger, report } from "../src/activity-stats.js"
import { addModel, ownFile, saveKey } from "../src/own-models.js"
import { app } from "./fixtures/hx/app.js"
import { folder, kriya } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// H4-40s (Harness 4.x Wave N7): the real app on the pinned DSH, with a provider on this machine that reports what each
// answer cost: the cost meets its session, task and project, and nothing said is kept. Nothing leaves this machine.

test("H4-40s: a real session's cost, as its provider reported it, is on the page, in kriya stats and in the ledger, without a word of it", { timeout: 180_000 }, async () => {
  const home = freshHome()
  const file = ownFile(home)
  saveKey("openrouter", "sk-or-test-0123456789", undefined, file)
  addModel("openrouter", "maker/model-x", undefined, file)
  let asked = 0
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    if (req.method !== "POST") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "maker/model-x" }] }))
    asked++
    const id = `gen-${asked}`
    const chunk = (o) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "maker/model-x", choices: [], ...o })}\n\n`
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(`${chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "SAID-BY-THE-MODEL" }, finish_reason: null }] })}${chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}${chunk({ usage: { prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020, cost: 0.001234, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens_details: { reasoning_tokens: 5 } } })}data: [DONE]\n\n`)
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  // OpenRouter's address answered from this machine, in the app's own processes
  const stand = join(folder(), "stand-in.mjs")
  writeFileSync(stand, `const real = globalThis.fetch
globalThis.fetch = (url, options) => real(String(url?.url ?? url).startsWith("https://openrouter.ai/api/v1") ? String(url?.url ?? url).replace("https://openrouter.ai/api/v1", "http://127.0.0.1:${server.address().port}/v1") : url, options)\n`)
  const cwd = folder()
  let run
  try {
    run = await app("", cwd, { home, args: ["--standalone", "--kriya-presets"], env: { NODE_OPTIONS: `--import ${pathToFileURL(stand).href}` } })
    const { sessionId } = await run.call("session/create", { cwd })
    await run.say(sessionId, "ASKED-BY-THE-PERSON")
    const get = async (query) => {
      const [, origin, token] = /^(http:\/\/[^/]+)\/\?token=(.+)$/.exec(run.url)
      const first = await fetch(`${origin}/?token=${token}`, { redirect: "manual" })
      const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
      return (await fetch(`${origin}/api/kriya.stats?${query}`, { headers: { cookie } })).json()
    }
    const page = await run.until(async () => {
      const r = await get("range=today")
      return r.by?.task?.rows.some((t) => t.key !== null && t.outcome === "unchecked") && r.totals.reportedOf === asked ? r : null
    }, "the page never showed the session's cost")
    assert.equal(page.totals.reported, asked * 1234)
    assert.equal(page.totals.read, asked * 600)
    assert.equal(page.totals.thinking, asked * 5)
    const [row] = page.by.session.rows
    assert.equal(row.key, sessionId)
    assert.equal(row.reported, asked * 1234, "nothing is left without its session")
    assert.equal(page.by.model.rows.length, 1)
    assert.equal(page.by.model.rows[0].name, "maker/model-x")
    assert.equal(page.by.project.rows[0].name, cwd.split(/[\\/]/).at(-1))
    // The page without the app's cookie is nobody's
    assert.equal((await fetch(`${new URL(run.url).origin}/api/kriya.stats`)).status, 401)
  } finally {
    await run?.stop()
    server.closeAllConnections()
    server.close()
  }
  const kept = readdirSync(activityDir(home)).map((f) => readFileSync(join(activityDir(home), f), "utf8")).join("")
  assert.doesNotMatch(kept, /ASKED-BY|SAID-BY|sk-or-/)
  assert.ok(!kept.includes(cwd))
  assert.equal(report(await readLedger(home), { range: "today" }).totals.reported, asked * 1234)
  const said = await kriya(["stats", "--range", "today", "--by", "model"], cwd, { KRIYA_HOME: home })
  assert.equal(said.code, 0)
  assert.match(said.stdout, /as your providers reported it/)
  assert.match(said.stdout, /maker\/model-x \(OpenRouter\)/)
})
