import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { test } from "node:test"

import { startGatewayProxy } from "../src/gateway-proxy.js"
import { createGovernor, GovernorRefusal, governorSettings, saveGovernorSettings, START_RPM, stripRole } from "../src/governor.js"
import { governorEnv } from "../src/swarm.js"
import { chat, startFakeGateway } from "./fixtures/hx/fake-gateway.js"

// Harness 3.0 HX9: the governor (HXD-21; AGENTS_AND_PARALLELISM.md §6.1). A fake clock for the
// pure rules; a fake rate-limited gateway behind the real relay for the wire. No model is called.

const clock = (t = 0) => {
  const timers = []
  return {
    now: () => t,
    setTimer: (fn, ms) => (timers.push({ at: t + ms, fn }), timers.at(-1)),
    clearTimer: (x) => timers.splice(timers.indexOf(x), 1),
    advance(ms) {
      t += ms
      for (const x of timers.filter((x) => x.at <= t)) {
        timers.splice(timers.indexOf(x), 1)
        x.fn()
      }
    },
  }
}

test("HXT-GOV-01: AIMD: starts at 54 a minute, halves on a 429, adds one back per quiet minute, never above where it started", () => {
  const c = clock()
  const g = createGovernor({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer })
  assert.equal(START_RPM, 54)
  assert.equal(g.state().rpm, 54)
  g.observe(200)
  assert.equal(g.state().rpm, 54)
  g.observe(429)
  assert.equal(g.state().rpm, 27)
  g.observe(429)
  assert.equal(g.state().rpm, 13)
  c.advance(60_000)
  assert.equal(g.state().rpm, 14)
  c.advance(10 * 60_000)
  assert.equal(g.state().rpm, 24)
  c.advance(60 * 60_000)
  assert.equal(g.state().rpm, 54)
  for (let i = 0; i < 20; i++) g.observe(429)
  assert.equal(g.state().rpm, 1)
})

test("HXT-GOV-03 / HXT-SIDE-06: priority main > side > sub > background; a waiting main request goes first", async () => {
  const g = createGovernor({ remote: 1, rpm: 1000 })
  const order = []
  const first = await g.acquire({ role: "main" })
  const waits = ["background", "sub", "side", "main"].map((role) => g.acquire({ role }).then((release) => (order.push(role), setTimeout(release, 1))))
  assert.deepEqual(g.state().queued, { main: 1, side: 1, sub: 1, background: 1 })
  first()
  await Promise.all(waits)
  assert.deepEqual(order, ["main", "side", "sub", "background"])
})

test("HXT-GOV-04: concurrency: 4 remote slots; 1 per local model server, each server its own", async () => {
  const g = createGovernor({ rpm: 1000 })
  const held = await Promise.all([1, 2, 3, 4].map(() => g.acquire({ role: "main" })))
  let fifth = false
  const p5 = g.acquire({ role: "main" }).then((r) => ((fifth = true), r))
  const l1 = await g.acquire({ local: "http://127.0.0.1:11434/v1" })
  const l2 = await g.acquire({ local: "http://127.0.0.1:1234/v1" })
  let local2 = false
  const l1b = g.acquire({ local: "http://127.0.0.1:11434/v1" }).then((r) => ((local2 = true), r))
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(fifth, false)
  assert.equal(local2, false)
  held[0]()
  l1()
  ;(await p5)()
  ;(await l1b)()
  assert.equal(fifth && local2, true)
  for (const r of held.slice(1)) r()
  l2()
})

test("HXT-GOV-06: spend window: background stops at 80 %, subagents at 95 %, main never", async () => {
  let used = 0
  const g = createGovernor({ rpm: 1000, spend: () => ({ used, cap: 100 }) })
  used = 81
  await assert.rejects(g.acquire({ role: "background" }), GovernorRefusal)
  ;(await g.acquire({ role: "sub" }))()
  used = 96
  await assert.rejects(g.acquire({ role: "sub" }), /subagent work/)
  ;(await g.acquire({ role: "side" }))()
  used = 1000
  ;(await g.acquire({ role: "main" }))()
  assert.equal(g.state().refused, 2)
})

test("HXT-GOV-05: role paths: /p/<role> is stripped; child runs get the host's relay with role sub, only with the governor on", () => {
  assert.deepEqual(stripRole("/p/sub/api/harness/v1/chat/completions"), { role: "sub", url: "/api/harness/v1/chat/completions", tagged: true })
  assert.deepEqual(stripRole("/api/harness/v1/models?x=1"), { role: "main", url: "/api/harness/v1/models?x=1", tagged: false })
  assert.equal(stripRole("/p/evil/api").role, "main")
  assert.deepEqual(governorEnv({ KRIYA_GOVERNOR: "on", KRIYA_GOVERNOR_RELAY: "http://127.0.0.1:5000" }), { KRIYA_GOVERNOR_URL: "http://127.0.0.1:5000/p/sub" })
  assert.deepEqual(governorEnv({ KRIYA_GOVERNOR_RELAY: "http://127.0.0.1:5000" }), {})
  assert.deepEqual(governorEnv({ KRIYA_GOVERNOR: "on", KRIYA_GOVERNOR_RELAY: "http://evil.example:5000" }), {})
  const home = mkdtempSync(join(tmpdir(), "kriya-gov-"))
  assert.deepEqual(governorSettings(home), { rpm: 54, remote: 4, maxSessions: 3, notifications: false })
  assert.equal(saveGovernorSettings({ maxSessions: 6 }, home).maxSessions, 6)
  assert.throws(() => saveGovernorSettings({ maxSessions: 7 }, home), /maxSessions/)
  assert.throws(() => saveGovernorSettings({ secret: 1 }, home), /isn't a governor setting/)
})

const capture = async (encode, governor) => {
  const fake = await startFakeGateway({ limit: 1000 })
  const relay = await startGatewayProxy({ target: fake.url, encode, ...(governor && { governor }) })
  const body = { model: "balanced", stream: false, messages: [{ role: "user", content: "rm -rf <html> test" }] }
  const status = await chat(relay.url, governor ? "sub" : "main", body)
  await relay.close()
  await fake.close()
  const r = fake.state.requests.find((x) => x.url.endsWith("/chat/completions"))
  const { host, ...headers } = r.headers
  return { status, url: r.url, headers, body: r.body }
}

test("HXT-GOV-02: on or off, what the relay forwards upstream is the same bytes (plain and gzip+base64)", async () => {
  for (const encode of [false, true]) {
    const off = await capture(encode, null)
    const on = await capture(encode, createGovernor())
    assert.equal(on.status, 200)
    assert.equal(on.url, off.url)
    assert.deepEqual(on.headers, off.headers)
    assert.ok(on.body.equals(off.body), `body differs (encode ${encode})`)
    if (encode) assert.match(gunzipSync(Buffer.from(on.body.toString("ascii"), "base64")).toString(), /rm -rf/)
  }
})

test("HXT-GOV-07: a governor that fails is bypassed: the request still goes, recorded as governor:bypassed", async () => {
  const fake = await startFakeGateway()
  const logs = []
  let bypassed = 0
  const broken = { acquire: () => Promise.reject(new Error("broken")), observe() {}, bypassed: () => bypassed++ }
  const relay = await startGatewayProxy({ target: fake.url, encode: false, governor: broken, log: (t) => logs.push(t) })
  assert.equal(await chat(relay.url, "side"), 200)
  await relay.close()
  await fake.close()
  assert.equal(bypassed, 1)
  assert.ok(logs.some((l) => l.includes("governor:bypassed")), logs.join("\n"))
})

test("HXT-GOV-08 / PT-GOV-01: a fake gateway's rate limit: 3 sessions + a 4-part Swarm get zero 429s through the governor; without it, 429s", { timeout: 120_000 }, async () => {
  // A minute scaled to 4 s: the gateway takes 10 a window, the governor paces at 9 (its 54/60 ratio). The
  // governor counts at admission and the gateway at arrival, so the window must dwarf event-loop jitter
  // under a loaded test run (2 s once let 11 arrivals land in one window)
  const windowMs = 4000
  const load = async (governor) => {
    const fake = await startFakeGateway({ limit: 10, windowMs, delayMs: 30 })
    const relay = await startGatewayProxy({ target: fake.url, encode: false, ...(governor && { governor }) })
    const roles = ["main", "main", "main", "sub", "sub", "sub", "sub"]
    const statuses = (await Promise.all(roles.map(async (role) => {
      const out = []
      for (let i = 0; i < 5; i++) out.push(await chat(relay.url, role))
      return out
    }))).flat()
    await relay.close()
    await fake.close()
    return { statuses, limited: fake.state.limited, maxInFlight: fake.state.maxInFlight }
  }
  const paced = await load(createGovernor({ rpm: 9, windowMs }))
  assert.equal(paced.limited, 0)
  assert.ok(paced.statuses.every((s) => s === 200))
  assert.ok(paced.maxInFlight <= 4)
  const raw = await load(null)
  assert.ok(raw.limited > 0, "the fake limit bites without the governor")
})
