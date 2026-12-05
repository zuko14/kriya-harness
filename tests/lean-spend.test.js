import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { readHook } from "../plugins/loop/index.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { isLocalModel, LEAN_GUIDANCE, LEAN_READ_LINES, LEAN_TOOLS, leanAgent, leanDeny } from "../src/lean.js"
import { capFromEnv, spendGuard, usd } from "../src/spend.js"

// Lean mode and the daily limit (owner, 2026-12-03): a real run spent over a dollar
// before anything was built; a local 32K model must fit its tools and its work.

test("LEAN-01: an agent on a local model works lean; KRIYA_LEAN forces it on or off", () => {
  assert.equal(isLocalModel("local"), true)
  assert.equal(isLocalModel("local-3"), true)
  assert.equal(isLocalModel("own-1"), false)
  assert.equal(isLocalModel("localhost"), false)
  assert.equal(leanAgent({ options: { model: "local" } }, {}), true)
  assert.equal(leanAgent({ options: { model: "own-1" } }, {}), false)
  // No model of its own: the session's start tier
  assert.equal(leanAgent({ options: {} }, { KRIYA_START_TIER: "local" }), true)
  assert.equal(leanAgent({ options: { model: "own-1" } }, { KRIYA_LEAN: "on" }), true)
  assert.equal(leanAgent({ options: { model: "local" } }, { KRIYA_LEAN: "off" }), false)
})

test("LEAN-02: a lean agent loses only Kriya's extra tools this session has; the person's own MCP tools stay", () => {
  const names = ["read", "edit", "bash", "workflow", "schedule_create", "mcp__playwright__browser_click", "kriya_verify", "read_image", "browser_screenshot"]
  assert.deepEqual(leanDeny(names), ["workflow", "schedule_create", "read_image", "browser_screenshot"])
  for (const core of ["read", "write", "edit", "bash", "glob", "grep", "kriya_plan", "kriya_step", "kriya_verify", "skill"]) assert.ok(LEAN_TOOLS.includes(core), core)
  // A text-only local model gets no image tools
  for (const image of ["read_image", "browser_screenshot"]) assert.equal(LEAN_TOOLS.includes(image), false, image)
  assert.ok(LEAN_GUIDANCE.length < 500)
})

test("LEAN-03: a lean agent's long read comes back as a smaller page", async () => {
  const lines = Array.from({ length: 500 }, (_, i) => ({ number: i + 1, text: `line ${i + 1}` }))
  const result = { value: { path: "/p/a.js", offset: 1, lines, totalLines: 500 } }
  const page = async (model, env) => (await readHook(env)({ name: "read", agent: { options: { model } } }, result, async () => ({ kind: "accept" }))).content[0].text
  assert.match(await page("local", {}), new RegExp(`Showing lines 1-${LEAN_READ_LINES} of 500`))
  assert.match(await page("own-1", {}), /Showing lines 1-400 of 500/)
})

test("SPEND-01: the daily limit in integer micro-USD; unusable values are no limit", () => {
  assert.equal(capFromEnv({ KRIYA_DAILY_CAP_USD: "0.50" }), 500_000)
  assert.equal(capFromEnv({ KRIYA_DAILY_CAP_USD: " 2 " }), 2_000_000)
  assert.equal(capFromEnv({ KRIYA_DAILY_CAP_USD: "0.000001" }), 1)
  for (const bad of [undefined, "", "0", "-1", "1e3", "0.1234567", "abc", "99999"]) assert.equal(capFromEnv({ KRIYA_DAILY_CAP_USD: bad }), null, String(bad))
  assert.equal(usd(1_234_567), "$1.23")
  assert.equal(usd(0), "$0.00")
})

test("SPEND-02: reported costs add up per day; local is free; a new day starts at zero", () => {
  const file = join(mkdtempSync(join(tmpdir(), "kriya-spend-")), "own-spend.json")
  let day = new Date(2026, 11, 3, 23, 0)
  const g = spendGuard({ file, capMicroUsd: 500_000, now: () => day })
  assert.equal(g.refusal(), null)
  g.add({ provider: "openrouter", reportedCostMicroUsd: 300_000 })
  g.add({ provider: "local", reportedCostMicroUsd: 900_000 })
  g.add({ provider: "openrouter" })
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { day: "2026-12-03", microUsd: 300_000, unpriced: 1 })
  assert.equal(g.refusal(), null)
  g.add({ provider: "openrouter", reportedCostMicroUsd: 200_000 })
  assert.match(g.refusal(), /daily limit for your own paid models \(\$0\.50, KRIYA_DAILY_CAP_USD\) is used up: \$0\.50 today/)
  day = new Date(2026, 11, 4, 0, 1)
  assert.equal(g.refusal(), null)
  assert.equal(g.today().microUsd, 0)
  // No limit set: counted, never refused
  const free = spendGuard({ file, capMicroUsd: null, now: () => day })
  free.add({ provider: "openrouter", reportedCostMicroUsd: 99_000_000 })
  assert.equal(free.refusal(), null)
})

test("SPEND-03: the relay refuses a paid model past the limit before it reaches the provider; local still answers", async () => {
  const hits = []
  const provider = createServer(async (req, res) => {
    for await (const _ of req);
    hits.push(req.url)
    res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1,"cost":0.6}}')
  })
  await new Promise((done) => provider.listen(0, "127.0.0.1", done))
  const at = `http://127.0.0.1:${provider.address().port}`
  const file = join(mkdtempSync(join(tmpdir(), "kriya-spend-")), "own-spend.json")
  const spend = spendGuard({ file, capMicroUsd: 500_000 })
  const relay = await startGatewayProxy({
    target: null,
    offline: "offline",
    encode: false,
    spend,
    onUsage: spend.add,
    routes: { "own-1": { url: `${at}/paid`, model: "m", key: "k", provider: "openrouter" }, "local-2": { url: `${at}/local`, model: "q", provider: "local" } },
  })
  const send = (model) => fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [] }) })
  try {
    assert.equal((await (await send("own-1")).text()).includes('"ok"'), true)
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(spend.today().microUsd, 600_000)
    const refused = await send("own-1")
    assert.equal(refused.status, 402)
    assert.match((await refused.json()).error.message, /used up: \$0\.60 today/)
    assert.equal((await send("local-2")).status, 200)
    assert.deepEqual(hits, ["/paid/chat/completions", "/local/chat/completions"])
  } finally {
    await relay.close()
    await new Promise((done) => provider.close(done))
  }
})
