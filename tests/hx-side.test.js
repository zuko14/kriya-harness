import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { btwHandler, sideRoute } from "../plugins/side/index.js"
import { buildDigest, DIGEST_CHARS } from "../src/digest.js"
import { appendSide, checkQuestion, LOG_MAX, newThread, READ_TOOLS, saveSideModel, sendMode, sideDeny, sideFile, sidePrompt, sideThread, TURN_CAP } from "../src/side.js"
import { filesContaining, normalized, spikeRun, toolNames } from "./fixtures/hx/spike.js"

// Harness 3.0 HX6: side questions (HXD-06; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §1–2). Unit tests on the pure parts, then the real pinned DSH with a
// scripted model: the side engine forks from inside the parent's turn, exactly as /btw does.

const home = () => mkdtempSync(join(tmpdir(), "kriya-side-"))

test("digest: built by code, ≤ 2,000 characters, last 10 calls, the last check", () => {
  const calls = Array.from({ length: 30 }, (_, i) => ({ name: "read", path: `src/f${i}.js`, ok: true, bytes: i }))
  const steps = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, title: "x".repeat(200), status: "pass", attempts: 1 }))
  const text = buildDigest({ mode: "boost", steps, calls, verdict: { status: "fail", command: "npm test" } })
  assert.ok(text.length <= DIGEST_CHARS, String(text.length))
  const small = buildDigest({ mode: "quick", calls, verdict: { status: "pass", command: "npm test" } })
  assert.match(small, /Mode: quick/)
  assert.match(small, /Last 10 tool call/)
  assert.ok(small.includes("src/f29.js") && !small.includes("src/f19.js "))
  assert.match(small, /Last check: pass \(`npm test`\)/)
  assert.match(buildDigest(), /Plan: none recorded[\s\S]*No tool calls yet[\s\S]*none run/)
})

test("HXT-SIDE-03/04 (pure): zero-tool masks every tool; read keeps only read, grep, glob, code_outline", () => {
  const names = ["read", "write", "edit", "bash", "grep", "glob", "code_outline", "kriya_verify", "kriya_memory_save"]
  assert.deepEqual(sideDeny(names, false), names)
  const kept = names.filter((n) => !sideDeny(names, true).includes(n))
  assert.deepEqual(kept.sort(), [...READ_TOOLS].sort())
  assert.match(sidePrompt({ digest: "D", question: "Q?" }), /no tools/)
  assert.match(sidePrompt({ digest: "D", question: "Q?", read: true }), /at most 6 steps/)
})

test("HXT-SIDE-07: 20 turns a thread, then a new thread; the log rotates past 5 MB", () => {
  const h = home()
  for (let i = 0; i < TURN_CAP; i++) {
    appendSide("s1", { kind: "question", text: `q${i}` }, h)
    appendSide("s1", { kind: "answer", text: `a${i}`, tokens: 3 }, h)
  }
  const full = sideThread("s1", h)
  assert.equal(full.turns, TURN_CAP)
  assert.equal(full.tokens, 3 * TURN_CAP)
  assert.throws(() => checkQuestion("one more?", full), /20 turns/)
  newThread("s1", h)
  assert.equal(sideThread("s1", h).turns, 0)
  assert.equal(checkQuestion("  fresh?  ", sideThread("s1", h)), "fresh?")
  assert.throws(() => checkQuestion("", sideThread("s1", h)), /Ask a question/)
  // Rotation: a file at the cap moves to .1.jsonl before the next line
  writeFileSync(sideFile("s2", h), `${"x".repeat(LOG_MAX - 10)}\n`)
  appendSide("s2", { kind: "question", text: "after rotation" }, h)
  assert.ok(existsSync(sideFile("s2", h).replace(/\.jsonl$/, ".1.jsonl")))
  assert.ok(statSync(sideFile("s2", h)).size < 1000)
  assert.throws(() => sideFile("../x", h), /Which session/)
})

test("HXT-SIDE-08: Send to main is the person's own prompt: queued when idle, steered only when running with steer on", () => {
  assert.equal(sendMode(false, {}), "queue")
  assert.equal(sendMode(true, {}), "queue")
  assert.equal(sendMode(true, { KRIYA_STEER: "on" }), "steer")
  assert.equal(sendMode(false, { KRIYA_STEER: "on" }), "queue")
})

test("/btw answers at once and never calls followup, steer or inject on the main agent", async () => {
  const touched = []
  const agent = { id: "a1", session: { id: "sess-btw", header: { cwd: tmpdir() } }, followup: () => touched.push("followup"), steer: () => touched.push("steer"), inject: () => touched.push("inject") }
  let asked
  const engine = { ask: (input) => ((asked = input), Promise.resolve({ text: "x" })) }
  const result = btwHandler(engine, false)({ agent, rawInput: "what does withUser do?" })
  assert.equal(result.kind, "success")
  assert.match(result.text, /doesn't see it/)
  assert.equal(asked.question, "what does withUser do?")
  assert.deepEqual(touched, [])
  assert.equal(btwHandler(engine, true)({ agent, rawInput: "" }).kind, "error")
})

test("the route: thread, new thread, refresh with a code-built digest, side model only from the picker's list", async () => {
  const h = home()
  appendSide("s3", { kind: "question", text: "q" }, h)
  const engine = { isRunning: () => true, digestOf: () => "DIGEST" }
  const env = { KRIYA_ALLOWED_TIERS: "budget,balanced", KRIYA_STEER: "on" }
  const route = sideRoute({ engine, leadOf: () => ({}), env, home: h })
  const get = await (await route(new Request("http://x/api/kriya.side?session=s3"))).json()
  assert.equal(get.turns, 1)
  assert.equal(get.send, "steer")
  const post = (body) => route(new Request("http://x/api/kriya.side?session=s3", { method: "POST", body: JSON.stringify(body) }))
  assert.equal((await (await post({ action: "refresh" })).json()).entries.at(-1).text, "DIGEST")
  assert.equal((await (await post({ action: "new" })).json()).turns, 0)
  assert.equal((await (await post({ action: "model", model: "budget" })).json()).settings.model, "budget")
  assert.equal((await post({ action: "model", model: "gpt-9" })).status, 400)
  assert.throws(() => saveSideModel("x", { home: h, env }), /isn't one Kriya offers/)
  assert.equal((await route(new Request("http://x/api/kriya.side?session=../../etc"))).status, 400)
})

const script = (body) => {
  const text = JSON.stringify(body.messages)
  if (text.includes("HXSIDE")) return body.tools?.length && !body.messages.some((m) => m.role === "tool") ? { toolCall: { name: "read", args: { path: "package.json" } } } : { content: "side says 4" }
  if (!body.tools?.length) return { content: "Spike check" }
  if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "hx_side", args: {} } }
  return { content: "Done." }
}
const parents = (r) => r.chats.filter((c) => toolNames(c.body).includes("hx_side"))

test("HXT-SIDE-01/02/03/05 (real DSH): the side child has no tools, the answer lands only in ~/.kriya/side, the main line is byte-identical", { timeout: 600_000 }, async () => {
  const side = await spikeRun({ spike: "side", chat: script, env: { KRIYA_RUN_RECORD: "on" } })
  const plain = await spikeRun({ spike: "side", chat: script, env: { HX_SPIKE_NOFORK: "1", KRIYA_RUN_RECORD: "on" } })
  assert.equal(side.run.code, 0, side.run.stderr.slice(-800))
  const asked = side.notes.find((n) => n.event === "side")
  assert.ok(asked, JSON.stringify(side.notes))
  assert.equal(asked.text, "side says 4")
  // 03: the child's first request carries no tools
  const child = side.chats.find((c) => JSON.stringify(c.body.messages).includes("HXSIDE"))
  assert.deepEqual(child.body.tools ?? [], [])
  // 01: the answer is in the side log (and the spike's own notes), in no DSH session file and no run-record text
  const holding = filesContaining(side.home, "side says 4").sort()
  assert.deepEqual(holding, [`side/${asked.session}.jsonl`, "spike.jsonl"].sort())
  // 02: the parent's requests are the same bytes with and without the side question
  assert.equal(parents(side).length, 2)
  for (const i of [0, 1]) assert.equal(normalized(side, parents(side)[i].body), normalized(plain, parents(plain)[i].body), `parent request ${i}`)
  // 05: a side answer is never evidence: no kriya_verify run, no receipt, recorded as kind "side" only
  assert.ok(!filesContaining(side.home, "receipt").some((f) => f.includes("receipts/")))
  const runs = readdirSync(join(side.home, "runs"), { recursive: true }).filter((f) => String(f).endsWith(".jsonl"))
  const events = runs.flatMap((f) => readFileSync(join(side.home, "runs", String(f)), "utf8").trim().split("\n").map((l) => JSON.parse(l)))
  const sideEvent = events.find((e) => e.kind === "side")
  assert.ok(sideEvent, events.map((e) => e.kind).join(","))
  assert.equal(sideEvent.via, "btw")
  assert.ok(!events.some((e) => e.kind === "verdict"))
})

test("HXT-SIDE-04 (real DSH): /btw-read's child sees only read, grep, glob, code_outline and its steps are capped", { timeout: 300_000 }, async () => {
  const side = await spikeRun({ spike: "side", chat: script, env: { HX_SIDE_READ: "1" }, dir: undefined })
  assert.equal(side.run.code, 0, side.run.stderr.slice(-800))
  const asked = side.notes.find((n) => n.event === "side")
  assert.ok(asked, JSON.stringify(side.notes))
  const childRequests = side.chats.filter((c) => JSON.stringify(c.body.messages).includes("HXSIDE"))
  assert.ok(childRequests.length >= 1 && childRequests.length <= 6)
  for (const c of childRequests) for (const n of toolNames(c.body)) assert.ok(READ_TOOLS.includes(n), n)
  assert.ok(toolNames(childRequests[0].body).length >= 1)
})

test("HXT-SIL-side: on → an engine event at session start; a missing seam throws at load with its name", { timeout: 300_000 }, async () => {
  const { switchedRun } = await import("./fixtures/hx/silent.js")
  const { apply } = await import("../plugins/side/index.js")
  const { run, engines } = await switchedRun("side", { chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.ok(engines.some((e) => e.engine === "side"), JSON.stringify(engines))
  assert.throws(() => apply({ tools: {}, on() {} }), /ctx\.commands is missing/)
})
