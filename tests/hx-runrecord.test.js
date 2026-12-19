import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { recorder, toolEvent } from "../plugins/features/index.js"
import { recordVerdict } from "../plugins/loop/index.js"
import { MAX_PROJECT_BYTES, projectKey, readRecord, record, recordFile, rotate, runsDir } from "../src/runrecord.js"
import { projectRoot } from "../src/skill-switches.js"
import { folder } from "./fixtures/hx/spike.js"
import { recordedEvents, switchedRun } from "./fixtures/hx/silent.js"
import { freshHome } from "./helpers.js"

// Harness 3.0 HX2: the run record v3 (src/runrecord.js, plugins/features, the loop's
// verdict listener). HXT-RR-01…05 and HXT-SIL-00 (TEST_STRATEGY §2).

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
// A canary planted in fixtures: no record may ever contain it (HXT-SEC-03's search)
const CANARY = "sk-hxcanary0123456789abcdefCANARY"

test("HXT-RR-01: one JSON line per event, {v:3,t,kind}, under runs/<projectKey>/<session>.jsonl", () => {
  const home = freshHome()
  const dir = folder()
  assert.equal(record(dir, "s-1", "session", { model: "balanced", switches: ["run-record"] }, { home, now: 1000 }), true)
  assert.equal(record(dir, "s-1", "tool", { name: "read", ok: true, bytes: 12 }, { home, now: 1001 }), true)
  const file = recordFile(dir, "s-1", home)
  assert.equal(file, join(runsDir(home), projectKey(projectRoot(dir)), "s-1.jsonl"))
  assert.deepEqual(readFileSync(file, "utf8").split("\n"), [
    '{"v":3,"t":1000,"kind":"session","model":"balanced","switches":["run-record"]}',
    '{"v":3,"t":1001,"kind":"tool","name":"read","ok":true,"bytes":12}',
    "",
  ])
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600)
  // A field can't overwrite the envelope; a bad kind or session id writes nothing (and never throws)
  record(dir, "s-1", "tool", { v: 9, t: 0, kind: "x" }, { home, now: 1002 })
  assert.deepEqual(readRecord(file).at(-1), { v: 3, t: 1002, kind: "tool" })
  assert.equal(record(dir, "s-1", "Bad Kind", {}, { home }), false)
  assert.equal(record(dir, "../escape", "tool", {}, { home }), false)
  assert.equal(MAX_PROJECT_BYTES, 20 * 1024 * 1024)
})

test("HXT-RR-02: rotation keeps a project under its cap, oldest sessions first, never the one writing", () => {
  const home = freshHome()
  const dir = folder()
  const max = 4000
  const pad = "x".repeat(150)
  for (let s = 0; s < 12; s++) for (let i = 0; i < 5; i++) record(dir, `old-${String(s).padStart(2, "0")}`, "tool", { name: pad }, { home, now: s * 100 + i, max: Infinity })
  const project = join(runsDir(home), projectKey(projectRoot(dir)))
  // Ages by file time: old-00 oldest
  readdirSync(project)
    .sort()
    .forEach((f, i, all) => {
      const t = new Date(Date.now() - (all.length - i) * 60000)
      utimesSync(join(project, f), t, t)
    })
  record(dir, "current", "session", { model: "budget" }, { home, max })
  const left = readdirSync(project)
  const total = left.reduce((n, f) => n + statSync(join(project, f)).size, 0)
  assert.ok(total <= max, `${total} bytes left`)
  assert.ok(left.includes("current.jsonl"))
  assert.ok(!left.includes("old-00.jsonl") && left.includes("old-11.jsonl"), left.join(" "))
  // A project with only the session writing keeps it, even over the cap
  assert.deepEqual(rotate(project, 1, join(project, "current.jsonl")).filter((p) => p.endsWith("current.jsonl")), [])
})

test("HXT-RR-03: no file contents, commands or secrets: names, project paths, outcomes and sizes only", () => {
  const home = freshHome()
  const dir = folder({ "a.js": `const key = "${CANARY}"\n` })
  const session = { id: "s-3", header: { cwd: dir } }
  const agent = { id: "a-1", session }
  const written = []
  const r = recorder({ cwdOf: () => dir, write: (...a) => (written.push(a), record(...a, { home })) })
  // A read whose result holds the file's text
  r.result({ name: "read", arguments: { file_path: join(dir, "a.js") }, agent }, { isError: false, value: { content: `const key = "${CANARY}"` }, content: [{ type: "text", text: `const key = "${CANARY}"` }] })
  // A shell call whose command holds a secret
  r.result({ name: "bash", arguments: JSON.stringify({ command: `curl -H "Authorization: Bearer ${CANARY}" https://x` }), agent }, { isError: false, value: { exitCode: 0 }, content: [{ type: "text", text: CANARY }] })
  // A path outside the project names nobody
  r.result({ name: "read", arguments: { file_path: "/Users/someone/secret.txt" }, agent }, { isError: true, error: { code: "TOOL_FAILED" }, content: [] })
  // A field that does carry a secret-looking string is redacted
  record(dir, "s-3", "skip", { reason: `token=${CANARY}`, key: CANARY }, { home })
  const text = readFileSync(recordFile(dir, "s-3", home), "utf8")
  assert.doesNotMatch(text, /hxcanary|CANARY|curl|Authorization|const key|someone/)
  const events = readRecord(recordFile(dir, "s-3", home))
  assert.deepEqual(
    events.map(({ t: _t, ...e }) => e),
    [
      { v: 3, kind: "tool", agent: "a-1", name: "read", path: "a.js", ok: true, bytes: Buffer.byteLength(`const key = "${CANARY}"`) },
      { v: 3, kind: "tool", agent: "a-1", name: "bash", ok: true, exit: 0, bytes: CANARY.length },
      { v: 3, kind: "tool", agent: "a-1", name: "read", path: "<outside the project>", ok: false, code: "TOOL_FAILED", bytes: 0 },
      { v: 3, kind: "skip", reason: "token=***", key: "***" },
    ],
  )
  // The verdict listener: status, step and exit; never the check's output
  assert.equal(recordVerdict({ name: "kriya_verify", agent }, { isError: false, value: { status: "fail", step: "2 parser", exitCode: 1, output: CANARY, failure: "assertion" } }, (...a) => record(...a, { home })), true)
  assert.equal(recordVerdict({ name: "read", agent }, { isError: false, value: {} }), false)
  const verdict = readRecord(recordFile(dir, "s-3", home)).at(-1)
  assert.deepEqual({ ...verdict, t: 0 }, { v: 3, t: 0, kind: "verify", agent: "a-1", status: "fail", step: "2 parser", exit: 1, failure: "assertion" })
  assert.equal(toolEvent({ name: "x", arguments: "{not json" }, {}, dir).name, "x")
})

test("HXT-RR-04: crash-safe: concurrent appends stay whole lines; a torn last line is skipped, not fatal", async () => {
  const home = freshHome()
  const dir = folder()
  const file = recordFile(dir, "s-4", home)
  mkdirSync(join(file, ".."), { recursive: true })
  // Four processes appending at once
  const script = `import { record } from ${JSON.stringify(pathToFileURL(join(ROOT, "src", "runrecord.js")).href)}
for (let i = 0; i < 250; i++) record(${JSON.stringify(dir)}, "s-4", "tool", { name: "w" + process.argv[1], i, pad: "y".repeat(120) }, { home: ${JSON.stringify(home)} })`
  await Promise.all([1, 2, 3, 4].map((n) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, String(n)])))
  let events = readRecord(file)
  assert.equal(events.length, 1000)
  assert.equal(readFileSync(file, "utf8").split("\n").filter(Boolean).length, 1000)
  // A crash mid-write leaves a torn line; the next session's appends and every reader carry on
  appendFileSync(file, '{"v":3,"t":5,"kind":"to')
  appendFileSync(file, "\n")
  record(dir, "s-4", "session", { model: "budget" }, { home })
  events = readRecord(file)
  assert.equal(events.length, 1001)
  assert.equal(events.at(-1).kind, "session")
})

test("HXT-RR-05: reads older versions: v1 lines (no v) and v2 lines come back with their version", () => {
  const home = freshHome()
  const dir = folder()
  const file = recordFile(dir, "s-5", home)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, ['{"t":1,"kind":"session","model":"balanced"}', '{"v":2,"t":2,"kind":"tool","name":"read"}', '{"v":3,"t":3,"kind":"verify","status":"pass"}', '{"v":4,"t":4,"kind":"future","x":1}', "[1,2]", ""].join("\n"))
  assert.deepEqual(
    readRecord(file).map((e) => [e.v, e.kind]),
    [
      [1, "session"],
      [2, "tool"],
      [3, "verify"],
      [4, "future"],
    ],
  )
  assert.deepEqual(readRecord(join(home, "missing.jsonl")), [])
})

// The scripted model: read a file, run the check, answer
const script = (body) => {
  if (!body.tools?.length) return { content: "Spike check" }
  const tools = body.messages.filter((m) => m.role === "tool").length
  if (tools === 0) return { toolCall: { name: "read", args: { file_path: "package.json" } } }
  if (tools === 1) return { toolCall: { name: "kriya_verify", args: { step: "1 check" } } }
  return { content: "Done." }
}

test("HXT-SIL-00: run-record on, a real scripted session writes its session, usage, tool and verdict events", { timeout: 240000 }, async () => {
  const on = await switchedRun("run-record", { chat: script, files: { "package.json": JSON.stringify({ name: "hx", scripts: { test: "node -e 0" } }) } })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-1500))
  const kinds = new Set(on.events.map((e) => e.kind))
  for (const kind of ["session", "usage", "tool", "verify", "agent:start", "agent:idle"]) assert.ok(kinds.has(kind), `no ${kind} event: ${[...kinds].join(" ")}`)
  const session = on.events.find((e) => e.kind === "session")
  assert.ok(session.switches.includes("run-record"))
  assert.ok(on.events.some((e) => e.kind === "tool" && e.name === "read" && e.path === "package.json" && e.ok))
  assert.ok(on.events.some((e) => e.kind === "verify" && typeof e.status === "string"))
  assert.ok(on.events.every((e) => e.v === 3))
  // Nothing from the file's content
  assert.doesNotMatch(JSON.stringify(on.events), /node -e 0|"hx"/)

  // Off: no row, nothing written
  const off = await switchedRun("run-record", { chat: script, env: { KRIYA_RUN_RECORD: "off" }, record: false })
  assert.equal(off.run.code, 0, off.run.stderr.slice(-1500))
  assert.equal(existsSync(runsDir(off.home)), false)
  assert.deepEqual(recordedEvents(off.home), [])
})

test("HXR-26: Standalone kriya run --run-record flushes session, engine, tool, usage and turn-end events; off writes nothing", { timeout: 240000 }, async () => {
  const { kriya } = await import("./fixtures/hx/spike.js")
  const dir = folder({ "package.json": JSON.stringify({ name: "hx-standalone-rr", scripts: { test: "node -e 0" } }) })
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "hx-rr:1b", object: "model" }] }))
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const toolsSeen = (body.messages ?? []).filter((m) => m.role === "tool").length
    const reply = !body.tools?.length ? { content: "title" } : toolsSeen === 0 ? { name: "read", args: { file_path: "package.json" } } : { content: "No findings." }
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    res.writeHead(200, { "content-type": "text/event-stream" })
    const send = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    if (reply.name) {
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_rr", type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
    } else {
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: reply.content }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    }
    send({ ...base, choices: [], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  const url = `http://127.0.0.1:${server.address().port}/v1`
  try {
    const onHome = freshHome()
    const on = await kriya(["run", "--standalone", "--local-model", url, "--local-model-name", "hx-rr:1b", "--modes3", "--work", "review", "--run-record", "Review package.json"], dir, { KRIYA_HOME: onHome })
    assert.equal(on.code, 0, on.stderr.slice(-1500))
    const events = recordedEvents(onHome)
    const kinds = new Set(events.map((e) => e.kind))
    for (const kind of ["agent:start", "session", "engine", "tool", "usage", "turn-end", "agent:idle"]) assert.ok(kinds.has(kind), `missing ${kind}: ${[...kinds].join(" ")}`)
    assert.ok(events.some((e) => e.kind === "session" && e.standalone === true && e.switches.includes("run-record")))
    assert.ok(events.some((e) => e.kind === "engine" && e.engine === "modes3" && e.mode === "review"))
    assert.ok(events.some((e) => e.kind === "tool" && e.name === "read" && e.path === "package.json" && e.ok))
    assert.doesNotMatch(JSON.stringify(events), /hx-standalone-rr|node -e 0/)

    const offHome = freshHome()
    const off = await kriya(["run", "--standalone", "--no-run-record", "--local-model", url, "--local-model-name", "hx-rr:1b", "Read package.json"], dir, { KRIYA_HOME: offHome })
    assert.equal(off.code, 0, off.stderr.slice(-1500))
    assert.equal(existsSync(runsDir(offHome)), false)
    assert.deepEqual(recordedEvents(offHome), [])
  } finally {
    await new Promise((done) => server.close(done))
  }
})

test("--harness3 turns run-record on as the person's choice; their --no-run-record still wins", { timeout: 240000 }, async () => {
  const { spikeRun } = await import("./fixtures/hx/spike.js")
  const on = await spikeRun({ chat: script, args: ["--harness3"] })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-1500))
  assert.ok(recordedEvents(on.home).some((e) => e.kind === "session" && e.switches.includes("run-record")))
  const off = await spikeRun({ chat: script, args: ["--harness3", "--no-run-record"] })
  assert.equal(off.run.code, 0, off.run.stderr.slice(-1500))
  assert.deepEqual(recordedEvents(off.home), [])
})
