import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { coordinator, stalePhases } from "../src/campaign-fence.js"
import { decisionsFor } from "../src/campaign-cli.js"
import { cohort } from "../src/route-policy.js"
import { outage } from "../src/governor.js"
import { replay } from "../src/decision-replay.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
const fresh = () => mkdtempSync(join(tmpdir(), "w4-"))

test("H41-07 competing processes and returning stale epoch", () => {
  const home = fresh()
  const a = coordinator(home)
  assert.ok(a.mine())
  const child = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import {coordinator} from "./src/campaign-fence.js";process.exit(coordinator(${JSON.stringify(home)}).mine()?1:0)`,
  ])
  assert.equal(child.status, 0)
  a.leave()
  const b = coordinator(home)
  assert.ok(b.mine())
  assert.throws(() => a.assert(), /epoch/)
  assert.throws(() => a.beat())
  b.leave()
})
test("H41-07 crash before and after intent", () => {
  const home = fresh()
  for (const launch of [false, true]) {
    const r = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `import {coordinator} from "./src/campaign-fence.js";const a=coordinator(${JSON.stringify(home)});a.mine();if(${launch})a.intent("c","p","ref",{},{});process.kill(process.pid,"SIGKILL")`,
    ])
    assert.equal(r.signal, "SIGKILL")
    const b = coordinator(home)
    assert.ok(b.mine())
    assert.equal(Boolean(b.pending("c", "p")), launch)
    if (launch) assert.throws(() => b.intent("c", "p", "ref", {}, {}), /reconcil/i)
    b.leave()
  }
})
test("H41-07 schema invalidates only dependent proofs, separate clicks", () => {
  assert.deepEqual(stalePhases({ a: [], b: ["a"], c: [] }, { a: { schema: "old" }, c: {} }, { a: { schema: "new" }, c: {} }), ["a", "b"])
  const c = { id: "c", phases: ["a", "b"].map((id) => ({ id, state: "needs", reason: "review" })) }
  const d = decisionsFor(c)
  assert.notEqual(d[0].hash, d[1].hash)
  assert.equal(d[0].click(d[0].hash, false), "denied")
  assert.equal(d[1].click(d[0].hash, true), "ignored")
  assert.equal(d[1].click(d[1].hash, true), "dispatch")
})
test("H41-04 offline oracle ignores late consent and duplicate accounting", () => {
  for (const policyClass of ["campaign", "gateway", "tool", "ledger"]) {
    const rows = ["open", "grant", "final", "final", "grant"].map((event, i) => ({
      build: 1,
      seq: i + 1,
      delta: 1,
      event,
      policyClass,
      status: "ok",
      usageShape: "missing",
      opaqueCall: "a".repeat(32),
      expectedTransition: ["pending", "dispatch", policyClass === "ledger" ? "account" : "complete", "ignored", "ignored"][i],
    }))
    assert.equal(replay(rows).historyDivergence, null)
  }
})
test("H41-09 failed charges, distinct deliveries, fee-only, missing usage, collisions", () => {
  const a = {
    task: "a",
    attempt: "1",
    parent: null,
    request: "r",
    provider: "p",
    model: "m",
    usageSchema: "v1",
    kind: "reported",
    coverage: "total",
    unit: "USD",
    micros: "9007199254740993",
    verdictHash: "ok",
  }
  const b = { ...a, task: "b", request: "s", micros: "2", verdictHash: null }
  assert.deepEqual(cohort([a, a, b]).ratio, ["9007199254740995", 1])
  assert.equal(cohort([b]).ratio, null)
  assert.equal(cohort([a, { ...a, coverage: "fee-only", micros: "1" }]).ratio, null)
  assert.equal(cohort([a, { ...b, micros: undefined }]).ratio, null)
  assert.equal(cohort([a, { ...a, micros: "2" }]).collisions, 1)
})
test("H41-09 offline resume, denied transfer and interrupted effects", () => {
  const home = fresh()
  outage(home, "task").pause({ attempts: 1, backoff: 300, interrupted: true })
  const o = outage(home, "task")
  assert.throws(() => o.resume({ choice: "retry", confirmed: true }), /reconcil/i)
  assert.throws(() => o.resume({ choice: "transfer", confirmed: true, reconciled: true }))
  assert.ok(o.read())
  o.resume({ choice: "retry", confirmed: true, reconciled: true })
  assert.equal(o.read(), null)
})
test("H41-09 gateway pauses before second attempt", async (t) => {
  let calls = 0
  const proxy = await startGatewayProxy({
    target: "https://example.invalid",
    replayContext: { home: fresh(), session: "t" },
    fetchImpl: async () => {
      calls++
      return new Response("", { status: 429 })
    },
  })
  t.after(() => proxy.close())
  for (let i = 0; i < 2; i++) {
    const r = await fetch(proxy.url + "/api/harness/v1/chat/completions", { method: "POST", body: "{}" })
    assert.equal(r.status, 400)
    assert.match(await r.text(), /paused/i)
  }
  assert.equal(calls, 1)
})

test("H41-07 a changed external artifact is stale on wake and independent work survives", async (t) => {
  const { begin, repo, runner, at, put, stateOf } = await import("./fixtures/hx/campaign.js")
  const home = fresh(),
    project = repo({ "schema.json": "{}", "a/x": "", "b/x": "", "c/x": "" })
  const c = await begin(home, project, [{ files: ["a"] }, { files: ["b"], after: ["1"] }, { files: ["c"] }, { mine: true, after: ["2", "3"] }], {
    dependencies: { p1: { artifacts: ["schema.json"] } },
  })
  const first = runner(home, { any: ({ cwd, key }) => put(cwd, { [["a", "b", "c"][Number(key.at(-1)) - 1] + "/n"]: "1" }) })
  t.after(() => first.stop())
  await at(c.id, "p4", "needs", home)
  await first.stop()
  put(project, { "schema.json": '{"v":2}' })
  const next = runner(home, {})
  t.after(() => next.stop())
  assert.equal((await at(c.id, "p1", "needs", home)).stale, true)
  assert.equal(stateOf(c.id, "p2", home).stale, true)
  assert.equal(stateOf(c.id, "p3", home).state, "done")
  assert.equal(next.seen.length, 0)
})
test("H41-09 missing SSE usage, router fee and direct invoice stay separate", async () => {
  const { lineage } = await import("../src/activity-ledger.js")
  const { answerOf } = await import("../src/gateway-proxy.js")
  const context = { task: "t", attempt: "1", parent: null, verdictHash: "v" }
  const request = { where: "own", id: "r", model: "m" }
  const missing = lineage(request, answerOf("data: [DONE]\n\n"), context)
  assert.equal(missing.micros, null)
  const fee = lineage(request, { id: "r", provider: "router", model: "m", cost: 2, byok: true }, context)
  const direct = lineage(request, { id: "r", provider: "vendor", model: "m", cost: 8 }, context)
  const result = cohort([fee, direct, direct])
  assert.equal(result.ratio, null)
  assert.deepEqual(Object.values(result.totals), ["2", "8"])
})

test("H41-09 a queued governor admission cannot slip through after an outage", async (t) => {
  let calls = 0,
    unblock,
    queued
  const waiting = new Promise((resolve) => {
    queued = resolve
  })
  const governor = {
    count: 0,
    observe() {},
    async acquire() {
      if (++this.count === 2) {
        queued()
        await new Promise((resolve) => {
          unblock = resolve
        })
      }
      return () => {}
    },
  }
  const proxy = await startGatewayProxy({
    target: "https://example.invalid",
    replayContext: { home: fresh(), session: "q" },
    governor,
    fetchImpl: async () => {
      calls++
      await waiting
      return new Response("", { status: 503 })
    },
  })
  t.after(() => proxy.close())
  const send = () => fetch(proxy.url + "/api/harness/v1/chat/completions", { method: "POST", body: "{}" })
  const one = send(),
    two = send()
  await Promise.race([one, two])
  unblock()
  await Promise.all([one, two])
  assert.equal(calls, 1)
})

test("H41-09 task report includes helper, lead and failed turns and refuses partial ledgers", async () => {
  const { joinRequests, taskReport } = await import("../src/activity-stats.js")
  const asks = joinRequests(
    ["lead", "builder", "advisor"].flatMap((role, i) => {
      const id = String(i)
      return [
        { kind: "request", session: "s", turn: i === 2 ? 2 : 1, id, role, model: "m", where: "own", t: 1, input: 1, output: 1 },
        { kind: "answer", provider: "p", id, model: "m", cost: 2, input: 1, output: 1, t: 1 },
      ]
    }),
  )
  const turns = new Map([
    ["s\n1", { session: "s", turn: 1, how: "done", checks: [[1, 1, 1]] }],
    ["s\n2", { session: "s", turn: 2, how: "error", checks: [[1, 0, 1]] }],
  ])
  assert.deepEqual(taskReport({ asks, turns }).ratio, ["6", 1])
  assert.equal(taskReport({ asks, turns, health: { newer: 1 } }).ratio, null)
})

test("H41-09 exact minimized handoff has a separate one-use approval and rechecks hard bounds", () => {
  const gate = outage(fresh(), "tool")
  gate.pause({ attempts: 2, backoff: 400, interrupted: true, spend: "5" })
  const configured = { local: { tools: ["read"], context: 4096, privacy: ["public"], unit: "USD", remaining: "4", bound: "3", version: "v1" } }
  const request = { endpoint: "local", tools: ["read"], tokens: 128, privacy: "public", references: ["a".repeat(64)] }
  const plan = gate.preview(request, configured)
  const transfer = { choice: "transfer", reconciled: true, confirmed: true, approval: plan.hash, ...request }
  assert.throws(() => gate.resume({ ...transfer, approval: "wrong" }, configured))
  assert.throws(() => gate.resume({ ...transfer, tokens: 99999 }, configured))
  assert.throws(() => gate.resume(transfer, { local: { ...configured.local, remaining: "2" } }))
  assert.deepEqual(gate.resume(transfer, configured).references, request.references)
  assert.throws(() => gate.resume(transfer, configured))
  assert.ok(gate.read(), "offline transfer never unblocks automatic retry")
})

test("H41-07 simultaneous recoveries elect one owner before either process exits", async (t) => {
  const { spawn } = await import("node:child_process")
  const { once } = await import("node:events")
  const home = fresh()
  const source = `import {coordinator} from "./src/campaign-fence.js"
    const c=coordinator(${JSON.stringify(home)})
    process.on("message", action => {
      if(action==="claim") process.send(c.mine())
      else { c.leave(); process.exit(0) }
    })
    process.send("ready")`
  const runners = [0, 1].map(() => spawn(process.execPath, ["--input-type=module", "-e", source], { stdio: ["ignore", "ignore", "inherit", "ipc"] }))
  t.after(() => runners.forEach((r) => r.kill()))
  await Promise.all(runners.map((r) => once(r, "message")))
  const replies = runners.map((r) => once(r, "message"))
  runners.forEach((r) => r.send("claim"))
  assert.deepEqual((await Promise.all(replies)).map(([vote]) => vote).sort(), [false, true])
  const exits = runners.map((r) => once(r, "exit"))
  runners.forEach((r) => r.send("leave"))
  await Promise.all(exits)
})

test("H41-07 mapped H41-02 receipts are stable across wakes, read-only and scoped to dependencies", async () => {
  const { repo, put, g } = await import("./fixtures/hx/campaign.js")
  const { linkRepos, campaignInputs } = await import("../src/linked.js")
  const home = fresh()
  const files = {
    "api.json": JSON.stringify({ op: { $ref: "./leaf.json#" } }),
    "leaf.json": JSON.stringify({ type: "object", properties: { id: { type: "string" } }, required: ["id"] }),
  }
  const a = repo(files),
    b = repo(files)
  const heads = () => [a, b].map((d) => g(d, "rev-parse", "HEAD"))
  const before = heads()
  await linkRepos(
    a,
    b,
    {
      shares: "api.json=api.json",
      closures: [{ operation: "get", pointer: "/op", direction: "response", providerFiles: ["leaf.json"], consumerFiles: ["leaf.json"] }],
    },
    home,
  )
  const state = {
    project: a,
    plan: { needs: { p1: [] } },
    dependencies: { p1: { contracts: ["api.json"], siblings: [{ campaign: "other", phase: "p2" }] } },
  }
  const sibling = { phases: [{ id: "p2", state: "done", result: { check: "ok" } }] }
  const collect = () => campaignInputs(state, { id: "p1" }, () => sibling, home)
  const first = await collect()
  put(b, { "unrelated.txt": "no change to the contract" })
  assert.deepEqual(await collect(), first)
  put(b, { "leaf.json": files["leaf.json"] + "\n" })
  assert.notDeepEqual((await collect()).closure, first.closure)
  sibling.phases[0].stale = true
  await assert.rejects(collect(), /Sibling/)
  assert.deepEqual(heads(), before)
})

test("Audit H41-09 trailing slash requests cannot slip past a durable pause", async (t) => {
  const home = fresh()
  outage(home, "t").pause({ attempts: 1, backoff: 500, interrupted: false })
  let calls = 0
  const proxy = await startGatewayProxy({
    target: "https://example.invalid",
    replayContext: { home, session: "t" },
    fetchImpl: async () => {
      calls++
      return new Response("{}")
    },
  })
  t.after(() => proxy.close())
  const r = await fetch(proxy.url + "/api/harness/v1/chat/completions/?stream=true", { method: "POST", body: "{}" })
  assert.equal(calls, 0)
  assert.equal(r.status, 400)
})
