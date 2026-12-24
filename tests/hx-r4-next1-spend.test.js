import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { startGatewayProxy } from "../src/gateway-proxy.js"
import { spendGuard } from "../src/spend.js"

// F4-03 (Harness 4.x Wave N1): a damaged count of the day's spending is not $0. As src/connector-spend.js does it.

const NOW = new Date(2026, 11, 23, 12)
const LIMIT = 2_000_000
const fileWith = (text) => {
  const file = join(mkdtempSync(join(tmpdir(), "kriya spend's-")), "own-spend.json")
  if (text !== undefined) writeFileSync(file, text)
  return file
}
const guardOf = (file, capMicroUsd = LIMIT) => spendGuard({ file, capMicroUsd, now: () => NOW })

test("F4-03a: no file, or another day's, is zero; today's is what it says", () => {
  for (const [text, used] of [
    [undefined, 0],
    ['{"day":"2026-12-22","microUsd":9000000,"unpriced":0}', 0],
    ['{"day":"2026-12-23","microUsd":1500000,"unpriced":2}', 1_500_000],
    ['{"day":"2026-12-23","microUsd":0}', 0],
  ]) {
    const guard = guardOf(fileWith(text))
    assert.equal(guard.refusal(), null, text)
    assert.equal(guard.today().microUsd, used, text)
    assert.ok(!guard.today().damaged)
  }
})

const DAMAGED = {
  "an empty file": "",
  "a file cut short": '{"day":"2026-12-23","microUsd":19',
  "text that isn't JSON": "spent a lot",
  "a list": "[]",
  "null": "null",
  "no day": '{"microUsd":5}',
  "a day that isn't one": '{"day":"today","microUsd":5}',
  "a negative amount": '{"day":"2026-12-23","microUsd":-1}',
  "a fraction": '{"day":"2026-12-23","microUsd":0.5}',
  "an amount in words": '{"day":"2026-12-23","microUsd":"5"}',
  "no amount": '{"day":"2026-12-23"}',
  "an amount past what a number holds": '{"day":"2026-12-23","microUsd":1e300}',
}
for (const [what, text] of Object.entries(DAMAGED))
  test(`F4-03b: ${what} refuses paid requests, names the file and the command, and is never written over`, () => {
    const file = fileWith(text)
    const guard = guardOf(file)
    assert.ok(guard.refusal().includes(file))
    assert.match(guard.refusal(), /can't read.*local model/s)
    assert.equal(guard.today().damaged, true)
    // An answer that was already on its way must not turn the file into a small, readable count
    guard.add({ provider: "openrouter", reportedCostMicroUsd: 10 })
    assert.equal(readFileSync(file, "utf8"), text)
    assert.ok(guard.refusal())
    // With no limit there is nothing to refuse
    assert.equal(guardOf(file, null).refusal(), null)
  })

test("F4-03c: a file this person may not read refuses too", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "file modes don't bind here" }, () => {
  const file = fileWith('{"day":"2026-12-23","microUsd":0}')
  chmodSync(file, 0)
  assert.ok(guardOf(file).refusal().includes(file))
  chmodSync(file, 0o600)
  assert.equal(guardOf(file).refusal(), null)
})

test("F4-03d: the command in the message works as it stands, and counting starts again at zero", () => {
  const file = fileWith("{ broken")
  const guard = guardOf(file)
  const command = guard.refusal().split("\n").at(-1).trim()
  if (process.platform === "win32") execFileSync("powershell.exe", ["-NoProfile", "-Command", command])
  else execFileSync("/bin/sh", ["-c", command])
  assert.equal(existsSync(file), false)
  assert.equal(readFileSync(`${file}.damaged`, "utf8"), "{ broken")
  assert.equal(guard.refusal(), null)
  guard.add({ provider: "openrouter", reportedCostMicroUsd: LIMIT })
  assert.match(guard.refusal(), /used up/)
})

test("F4-03e: through the relay: the paid model is refused before its provider hears of it, the local one answers", async () => {
  const hits = []
  const provider = createServer(async (req, res) => {
    for await (const _ of req);
    hits.push(req.url)
    res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"ok"}}]}')
  })
  await new Promise((done) => provider.listen(0, "127.0.0.1", done))
  const at = `http://127.0.0.1:${provider.address().port}`
  const file = fileWith('{"day":"20')
  const relay = await startGatewayProxy({
    target: null,
    offline: "offline",
    encode: false,
    spend: guardOf(file),
    routes: { "own-1": { url: `${at}/paid`, model: "m", key: "k", provider: "openrouter" }, "local-2": { url: `${at}/local`, model: "q", provider: "local" } },
  })
  const send = (model) => fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [] }) })
  try {
    const refused = await send("own-1")
    assert.equal(refused.status, 402)
    assert.ok((await refused.json()).error.message.includes(file))
    assert.equal((await send("local-2")).status, 200)
    assert.deepEqual(hits, ["/local/chat/completions"])
  } finally {
    await relay.close()
    await new Promise((done) => provider.close(done))
  }
})
