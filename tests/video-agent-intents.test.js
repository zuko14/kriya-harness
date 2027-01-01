import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { spawn } from "node:child_process"
import { registerHooks } from "node:module"
import { intents, preview } from "../src/connector-intents.js"
import { reviewCapability } from "../src/video-bridges.js"
const fresh = () => mkdtempSync(join(tmpdir(), "intents-"))
const spec = () => {
  const identity = {
    server: "render",
    endpoint: "https://example.invalid",
    accountAlias: "one",
    tool: { name: "get_status", annotations: { readOnlyHint: true } },
    version: "1",
  }
  const cap = reviewCapability(identity, {
    connected: true,
    authenticated: true,
    permitted: true,
    reachable: true,
    expires: Date.now() + 60000,
    source: "contract",
    unit: "credits",
    maximum: "5",
  })
  return {
    identity,
    cap,
    session: "s",
    project: "p",
    args: { prompt: "secret words" },
    assetHashes: [],
    purpose: "render",
    caps: { account: "5", project: "5", session: "5" },
  }
}
const draft = (db, x) => db.draft(x)
test("V41-05 final slot across processes", async () => {
  const home = fresh()
  const results = await Promise.all(
    [1, 2].map(
      (i) =>
        new Promise((resolve) => {
          const x = spec()
          x.args.prompt += i
          const child = spawn(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              `import {intents} from "./src/connector-intents.js";const db=intents(${JSON.stringify(home)}),x=${JSON.stringify(x)},d=db.draft(x);try{db.reserve(d.intent,x,d.approvalDigest)}catch(e){process.exit(/cap/.test(e.message)?2:3)}`,
            ],
            { stdio: "inherit" },
          )
          child.on("exit", resolve)
        }),
    ),
  )
  assert.deepEqual(results.sort(), [0, 2])
})
test("V41-05 rename, expired credential/quote, no free by name, read-only", () => {
  const db = intents(fresh())
  for (const change of [
    (x) => (x.identity.tool.name = "list"),
    (x) => (x.cap.authenticated = false),
    (x) => (x.cap.expires = 1),
    (x) => delete x.cap.maximum,
    (x) => (x.readOnly = true),
  ]) {
    const x = spec(),
      d = draft(db, x)
    change(x)
    assert.throws(() => db.reserve(d.intent, x, d.approvalDigest))
  }
})
test("V41-05 lost ack survives restart, duplicate blocked, no secrets, corrupt ledger", () => {
  const home = fresh(),
    db = intents(home),
    x = spec(),
    d = draft(db, x)
  assert.deepEqual(preview(x).leaving, ["prompt"])
  db.reserve(d.intent, x, d.approvalDigest)
  let calls = 0
  for (let i = 0; i < 2; i++)
    try {
      db.sending(d.intent, x)
      calls++
    } catch {}
  assert.equal(calls, 1)
  const again = intents(home)
  assert.equal(again.get(d.intent).state, "Unknown submission")
  x.session = "other"
  const next = again.draft(x)
  assert.throws(() => again.reserve(next.intent, x, next.approvalDigest), /outstanding/)
  assert.doesNotMatch(readFileSync(db.file, "utf8"), /secret words|prompt|https:/)
  writeFileSync(db.file, "{}")
  assert.throws(() => again.get(d.intent))
})
test("V41-05 explicit job, no polling on stop, missing liability, duplicate completion and dispute", () => {
  const db = intents(fresh()),
    x = spec(),
    d = draft(db, x),
    id = d.intent
  db.reserve(id, x, d.approvalDigest)
  db.sending(id, x)
  db.receipt(id, { job: "sensitive" })
  assert.equal(db.get(id).state, "Known job")
  assert.throws(() => db.sending(id, x))
  for (let i = 0; i < 2; i++) db.receipt(id, { artifacts: ["bytes"] })
  assert.equal(db.get(id).state, "Result received")
  assert.throws(() => db.settle(id, {}))
  assert.equal(db.settle(id, { verified: true, unit: "credits", micros: "6" }).state, "Disputed")
  x.args.prompt += "!"
  const other = draft(db, x)
  assert.throws(() => db.reserve(other.intent, x, other.approvalDigest), /dispute/i)
})
test("V41-05 Video dispatch unavailable offline without Studio", async (t) => {
  const hook = registerHooks({
    resolve(s, c, next) {
      if (/studio/i.test(s)) throw Error("Unavailable")
      return next(s, c)
    },
  })
  t.after(() => hook.deregister())
  const { guardVideo } = await import("../plugins/my-mcp/index.js")
  assert.throws(() => guardVideo(spec()), /offline/i)
})

test("V41-05 bounded offline dispatch, stopped status and authentication failure never replay", async () => {
  const { guardVideo } = await import("../plugins/my-mcp/index.js")
  const home = fresh(),
    x = spec(),
    db = intents(home),
    d = db.draft(x)
  db.reserve(d.intent, x, d.approvalDigest)
  const stop = AbortSignal.abort()
  assert.throws(() => guardVideo({ home, id: d.intent, x, simulation: "status", signal: stop }))
  assert.equal(db.get(d.intent).state, "Reserved")
  assert.equal(guardVideo({ home, id: d.intent, x, simulation: "401" }).state, "Unknown submission")
  assert.throws(() => guardVideo({ home, id: d.intent, x, simulation: "401" }))
  assert.throws(() => db.receipt(d.intent, { job: "bogus" }))
})
test("V41-05 no liability released until verified settlement, then only the unused amount", () => {
  const db = intents(fresh()),
    x = spec(),
    d = db.draft(x)
  db.reserve(d.intent, x, d.approvalDigest)
  db.sending(d.intent, x)
  db.receipt(d.intent, { artifacts: ["a"] })
  const y = spec()
  y.args.prompt += "b"
  y.cap.maximum = "2"
  const b = db.draft(y)
  assert.throws(() => db.reserve(b.intent, y, b.approvalDigest), /cap/)
  for (let i = 0; i < 2; i++) assert.equal(db.settle(d.intent, { verified: true, micros: "3", unit: "credits" }).state, "Settled")
  db.reserve(b.intent, y, b.approvalDigest)
  db.release(b.intent)
  assert.throws(() => db.sending(b.intent, y))
})

test("V41-05 stale epoch, unproved zero, and read-only effects are denied", () => {
  const db = intents(fresh()),
    x = spec()
  const d = db.draft(x)
  db.reserve(d.intent, x, d.approvalDigest)
  assert.throws(() => db.sending(d.intent, x, d.epoch + 1))
  const z = spec()
  z.args.prompt = "status"
  z.cap.maximum = "0"
  z.readOnly = true
  const free = db.draft(z)
  assert.throws(() => db.reserve(free.intent, z, free.approvalDigest))
})

test("V41-05 a metered server cannot escape the guard through coding metadata", async () => {
  const { freeRead } = await import("../src/my-mcp.js")
  for (const name of ["balance", "list_models", "get_pricing", "check_job", "get_job_result"]) {
    assert.equal(freeRead({ spends: "credits" }, { name, annotations: { readOnlyHint: true } }), false)
  }
})

test("V41-05 no advisory pricing probe and one approved free lookup for exact arguments", async () => {
  const { priceOf } = await import("../src/connector-spend.js")
  const { digest } = await import("../src/local-transaction.js")
  let calls = 0
  await priceOf({
    tools: [{ name: "get_pricing", annotations: { readOnlyHint: true }, inputSchema: { required: ["model"] } }],
    tool: { name: "make" },
    args: { model: "one" },
    call: () => calls++,
  })
  assert.equal(calls, 0)
  const x = spec(),
    db = intents(fresh())
  x.args = { job: "one" }
  x.cap = reviewCapability(x.identity, { ...x.cap, maximum: "0", lookup: true, argsDigest: digest(x.args) })
  x.readOnly = true
  x.caps.calls = { account: "1" }
  const d = db.draft(x)
  db.reserve(d.intent, x, d.approvalDigest)
  db.sending(d.intent, x, d.epoch)
  db.receipt(d.intent, { artifacts: ["ok"] })
  db.settle(d.intent, { verified: true, unit: x.cap.unit, micros: "0" })
  const b = db.draft(x)
  assert.throws(() => db.reserve(b.intent, x, b.approvalDigest), /cap/)
  x.args.job = "two"
  x.caps.calls.account = "3"
  const c = db.draft(x)
  assert.throws(() => db.reserve(c.intent, x, c.approvalDigest), /evidence/)
})

test("Audit V41-05 changing units cannot reopen the last reserved call slot", () => {
  const db = intents(fresh()),
    x = spec()
  x.caps.calls = { account: "1" }
  const one = db.draft(x)
  db.reserve(one.intent, x, one.approvalDigest)
  x.cap.unit = "USD"
  x.args.prompt = "another request"
  const two = db.draft(x)
  assert.throws(() => db.reserve(two.intent, x, two.approvalDigest), /cap|unit/)
})
