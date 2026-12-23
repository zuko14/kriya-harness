// Harness 3.0 HX18 PT-ENG-04 kill drills: a Swarm or Best-of-N run killed mid-step (SIGKILL: no
// `finally`) leaves worktrees; the next start of kriya removes them, and never one whose owner lives.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { zstdDecompressSync } from "node:zlib"

import { readRecord, recordFile } from "../src/runrecord.js"
import { addWorktree, claimRunDir, sweepRunDirs } from "../src/swarm.js"

const SWARM = fileURLToPath(new URL("../src/swarm.js", import.meta.url))
const BIN = fileURLToPath(new URL("../bin/kriya.js", import.meta.url))

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hx-eng-repo-")))
  const g = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" }).toString()
  g("init", "-q")
  writeFileSync(join(root, "a.txt"), "a\n")
  g("add", "-A")
  g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
  return { root, worktrees: () => g("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length }
}

// Node 24.9.0's zstdDecompressSync stops after the first frame of a concatenated Zstd log;
// walk complete RFC 8878 frame boundaries and decompress each frame so every event is read.
const ZSTD_MAGIC = 0xfd2fb528
function decompressZstdFrames(buffer) {
  const parts = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4 || buffer.readUInt32LE(offset) !== ZSTD_MAGIC) break
    offset += 4
    if (offset >= buffer.length) break
    const descriptor = buffer.readUInt8(offset++)
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictFlag = descriptor & 3
    const dictBytes = dictFlag === 3 ? 4 : dictFlag
    const sizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    offset += (singleSegment ? 0 : 1) + dictBytes + sizeBytes
    let ok = offset <= buffer.length
    while (ok) {
      if (buffer.length - offset < 3) { ok = false; break }
      const header = buffer.readUIntLE(offset, 3)
      offset += 3
      const last = (header & 1) !== 0
      const type = (header >>> 1) & 3
      const size = header >>> 3
      if (type === 3) { ok = false; break }
      offset += type === 1 ? 1 : size
      if (offset > buffer.length) { ok = false; break }
      if (last) break
    }
    if (!ok) break
    if (checksum) {
      if (buffer.length - offset < 4) break
      offset += 4
    }
    parts.push(zstdDecompressSync(buffer.subarray(start, offset)))
  }
  return Buffer.concat(parts)
}

// A child that makes a claimed run folder with two worktrees, says so, then hangs mid-step
function crashingRun(home, root, kind) {
  const dir = kind === "swarm" ? join(home, "swarm", "abcd", "run1") : join(home, "bon", "sess", "3")
  const code = `import { addWorktree, claimRunDir } from ${JSON.stringify(pathToFileURL(SWARM).href)}
import { mkdirSync } from "node:fs"
mkdirSync(${JSON.stringify(dir)}, { recursive: true })
claimRunDir(${JSON.stringify(dir)})
await addWorktree(${JSON.stringify(root)}, ${JSON.stringify(join(dir, "1"))}, "HEAD")
await addWorktree(${JSON.stringify(root)}, ${JSON.stringify(join(dir, "2"))}, "HEAD")
console.log("mid-step")
setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] })
  let err = ""
  child.stderr.on("data", (d) => (err += d))
  return new Promise((resolve, reject) => {
    let settled = false
    child.stdout.on("data", (b) => {
      if (!settled && /mid-step/.test(b)) {
        settled = true
        resolve({ child, dir })
      }
    })
    child.once("exit", (code, sig) => {
      if (!settled) {
        settled = true
        reject(new Error(`crashingRun exited early (code=${code}, sig=${sig}): ${err.slice(-800)}`))
      }
    })
  })
}

test("HXT-ENG-04a: SIGKILL mid-step, then the sweep removes the worktrees and folders; a live owner's are kept", async () => {
  const home = mkdtempSync(join(tmpdir(), "hx-eng-home-"))
  const { root, worktrees } = repo()
  const swarm = await crashingRun(home, root, "swarm")
  const bon = await crashingRun(home, root, "bon")
  assert.equal(worktrees(), 5)
  // The owners are alive: nothing is touched
  let r = await sweepRunDirs(home)
  assert.equal(r.removed.length, 0)
  assert.equal(r.kept.length, 2)
  swarm.child.kill("SIGKILL")
  bon.child.kill("SIGKILL")
  await Promise.all([swarm, bon].map((x) => new Promise((done) => (x.child.exitCode !== null || x.child.signalCode ? done() : x.child.once("exit", done)))))
  r = await sweepRunDirs(home)
  assert.deepEqual(r.removed.sort(), [swarm.dir, bon.dir].sort())
  assert.equal(existsSync(swarm.dir) || existsSync(bon.dir), false)
  assert.equal(worktrees(), 1, "the repository still lists a worktree")
  assert.equal(existsSync(join(home, "swarm", "abcd")), false)
})

test("HXT-ENG-04b: a folder from before .owner is kept for an hour, then swept", async () => {
  const home = mkdtempSync(join(tmpdir(), "hx-eng-home-"))
  const { root, worktrees } = repo()
  const dir = join(home, "swarm", "old", "run")
  mkdirSync(dir, { recursive: true })
  await addWorktree(root, join(dir, "1"), "HEAD")
  assert.equal((await sweepRunDirs(home)).kept.length, 1)
  const past = new Date(Date.now() - 2 * 60 * 60_000)
  utimesSync(dir, past, past)
  assert.equal((await sweepRunDirs(home)).removed.length, 1)
  assert.equal(worktrees(), 1)
  // A folder whose owner pid is gone is swept at once
  const dead = join(home, "bon", "s", "1")
  mkdirSync(dead, { recursive: true })
  writeFileSync(join(dead, ".owner"), JSON.stringify({ pid: 2 ** 22 + 7, at: Date.now() }))
  assert.equal((await sweepRunDirs(home, { alive: () => false })).removed.length, 1)
  const mine = join(home, "bon", "s", "2")
  mkdirSync(mine, { recursive: true })
  claimRunDir(mine)
  assert.equal((await sweepRunDirs(home)).kept.length, 1)
})

test("HXT-ENG-04c: the next start of kriya sweeps a crashed run's worktrees by itself", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "hx-eng-home-"))
  const { root, worktrees } = repo()
  const run = await crashingRun(home, root, "bon")
  run.child.kill("SIGKILL")
  await new Promise((done) => (run.child.signalCode ? done() : run.child.once("exit", done)))
  assert.equal(worktrees(), 3)
  const host = spawn(process.execPath, [BIN, "--standalone", "--no-open", "--port", "6997"], { cwd: root, env: { ...process.env, KRIYA_HOME: home, KRIYA_LOCAL_MODEL: "off" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" })
  try {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && (existsSync(run.dir) || worktrees() !== 1)) await new Promise((r) => setTimeout(r, 250))
    assert.equal(existsSync(run.dir), false, "the run folder survived the start")
    assert.equal(worktrees(), 1)
  } finally {
    try {
      process.platform === "win32" ? host.kill() : process.kill(-host.pid, "SIGTERM")
    } catch {}
  }
})

test("HXT-ENG-doctor: kriya doctor --features on a clean signed-out home: Standalone, every switch's self-check", { timeout: 60_000 }, async () => {
  const { HARNESS3_SWITCHES, SWITCHES } = await import("../src/modes.js")
  const home = mkdtempSync(join(tmpdir(), "hx-eng-doctor-"))
  const deps = ["loop", "work-modes", "my-mcp", "orchestra", "repo-tools"]
  const on = Object.fromEntries(SWITCHES.filter(([n]) => HARNESS3_SWITCHES.includes(n) || deps.includes(n)).map(([, v]) => [v, "on"]))
  const env = { ...process.env, ...on, KRIYA_HOME: home, KRIYA_LOCAL_MODEL: "off" }
  delete env.KRIYA_STANDALONE
  const run = (extra = {}) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [BIN, "doctor", "--features"], { cwd: home, env: { ...env, ...extra }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
    } catch (error) {
      return { code: error.status, out: String(error.stdout) }
    }
  }
  const all = run()
  assert.equal(all.code, 0, all.out)
  assert.match(all.out, /on {10}local-memory {3}self-check passed/)
  // The 3.0 section only: Standalone starts the newer switches too, and those depend on this computer (R4-05)
  assert.equal((all.out.split("Kriya Harness 3.1 features")[0].match(/self-check passed/g) ?? []).length, HARNESS3_SWITCHES.length)
  // The person's own value still wins
  const said = run({ KRIYA_STANDALONE: "off" })
  assert.equal(said.code, 1)
  assert.match(said.out, /unavailable local-memory/)
})

test("HXT-ENG-04d (PT-ENG-04): SIGKILL mid-step then resume on the same KRIYA_HOME closes the interrupted turn and completes a follow-up turn", { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "hx-eng-resume-home-"))
  const { root, worktrees } = repo()
  const marker = join(root, "in-flight")
  let calls = 0
  let heldReq = null
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    if (req.method === "GET" && req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "hx-crash:1b", object: "model" }] }))
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model }
    const send = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
    if (!body.tools?.length) {
      res.writeHead(200, { "content-type": "text/event-stream" })
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "title" }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      send({ ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } })
      return res.end("data: [DONE]\n\n")
    }
    calls++
    if (calls === 1) {
      res.writeHead(200, { "content-type": "text/event-stream" })
      const tool = process.platform === "win32" ? "pwsh" : "bash"
      const cmd = process.platform === "win32" ? "Set-Content in-flight 1; Start-Sleep 60" : `echo holding > in-flight && sleep 60`
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_hang", type: "function", function: { name: tool, arguments: JSON.stringify({ command: cmd, description: "hold mid-step" }) } }] }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
      send({ ...base, choices: [], usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } })
      return res.end("data: [DONE]\n\n")
    }
    if (calls === 2) {
      // Keep the response open only briefly as a guard; fail fast if bash exited instead of holding
      heldReq = res
      res.writeHead(200, { "content-type": "text/event-stream" })
      return
    }
    res.writeHead(200, { "content-type": "text/event-stream" })
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "recovered-ok" }, finish_reason: null }] })
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    send({ ...base, choices: [], usage: { prompt_tokens: 15, completion_tokens: 3, total_tokens: 18 } })
    res.end("data: [DONE]\n\n")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  const url = `http://127.0.0.1:${server.address().port}/v1`
  const env = { ...process.env, KRIYA_HOME: home, KRIYA_LOCAL_MODEL: "off", KRIYA_RUN_RECORD: "on" }
  const killGroup = (child, sig) => {
    try {
      process.platform === "win32" ? child.kill(sig) : process.kill(-child.pid, sig)
    } catch {}
  }
  let first = null
  try {
    let sessionId = null
    let buf = ""
    let killed = false
    let eventsSeen = []
    first = spawn(process.execPath, [BIN, "run", "--standalone", "--mode", "auto", "--local-model", url, "--local-model-name", "hx-crash:1b", "--run-record", "--json", "Start holding step"], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    })
    first.stderr.resume()
    const exited = new Promise((done) => first.once("exit", (code, sig) => done({ code, sig })))
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error(`timed out waiting for in-flight tool call (sessionId=${sessionId}, calls=${calls}, events=${JSON.stringify(eventsSeen)})`)), 45_000)
      const check = () => {
        if (killed) return
        if (sessionId && existsSync(marker)) {
          killed = true
          clearTimeout(deadline)
          clearInterval(poll)
          killGroup(first, "SIGKILL")
          resolve()
        }
      }
      const poll = setInterval(check, 50)
      first.stdout.on("data", (d) => {
        buf += d
        const lines = buf.split("\n")
        buf = lines.pop() ?? ""
        for (const line of lines) {
          try {
            const ev = JSON.parse(line)
            eventsSeen.push(ev.type === "tool_result" ? ev : ev.type)
            if (ev.type === "session" && typeof ev.sessionId === "string") sessionId = ev.sessionId
            if (ev.type === "tool_result" && !killed) {
              clearTimeout(deadline)
              clearInterval(poll)
              killGroup(first, "SIGKILL")
              reject(new Error(`bash returned instead of holding: ${JSON.stringify(ev).slice(0, 400)}`))
            }
          } catch {}
        }
        check()
      })
      first.once("exit", () => {
        if (!killed) {
          clearTimeout(deadline)
          clearInterval(poll)
          reject(new Error(`first process exited before in-flight tool call (sessionId=${sessionId}, calls=${calls}, events=${JSON.stringify(eventsSeen)})`))
        }
      })
    })
    await exited
    first = null
    heldReq?.destroy()
    assert.ok(sessionId, "first run never emitted a sessionId")
    assert.equal(existsSync(join(root, ".git", "index.lock")), false)

    // Advance counter past the hold so the resumed turn receives an immediate answer
    calls = 2
    const resumed = await new Promise((done) => {
      const child = spawn(process.execPath, [BIN, "run", "--standalone", "--mode", "auto", "--local-model", url, "--local-model-name", "hx-crash:1b", "--run-record", "--json", "--session-id", sessionId, "Follow-up after crash"], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      })
      let out = ""
      let err = ""
      child.stdout.on("data", (d) => (out += d))
      child.stderr.on("data", (d) => (err += d))
      child.once("exit", (code) => done({ code, out, err }))
    })
    assert.equal(resumed.code, 0, resumed.err.slice(-1500))
    const stream = resumed.out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(stream.find((e) => e.type === "final")?.text, "recovered-ok")
    assert.equal(worktrees(), 1)
    assert.equal(existsSync(join(root, ".git", "index.lock")), false)

    // Run record stays valid JSONL across the crash and resume (no torn/corrupt lines)
    const rrFile = recordFile(root, sessionId, home)
    const rawLines = readFileSync(rrFile, "utf8").trim().split("\n").filter(Boolean)
    const parsedLines = rawLines.map((l) => JSON.parse(l))
    assert.equal(readRecord(rrFile).length, parsedLines.length)
    assert.ok(parsedLines.some((e) => e.kind === "agent:idle"))

    // DSH's persisted session log closed the interrupted turn with an interrupted turn/end
    const sessionFiles = readdirSync(home, { recursive: true }).map(String).filter((f) => f.includes(sessionId) && f.endsWith("session.v4.jsonl.zstd"))
    assert.ok(sessionFiles.length >= 1, `no session log found for ${sessionId} in ${readdirSync(home, { recursive: true }).slice(0, 30).join(", ")}`)
    const events = decompressZstdFrames(readFileSync(join(home, sessionFiles[0]))).toString("utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    assert.ok(events.some((e) => e.type === "turn/end" && e.data?.reason?.kind === "interrupted"), `no interrupted turn/end in ${JSON.stringify(events.filter((e) => e.type === "turn/end"))}`)
    const closed = events.find((e) => e.type === "tool/result" && e.data?.message?.toolCallId === "call_hang")
    assert.ok(closed, `interrupted tool call was never closed on resume: ${JSON.stringify(events.filter((e) => e.type === "tool/result"))}`)
    assert.equal(closed.data?.error?.code, "TOOL_OUTCOME_UNKNOWN")
    assert.equal(events.findLast((e) => e.type === "turn/end")?.data?.reason?.kind, "completed")
  } finally {
    if (first) killGroup(first, "SIGKILL")
    heldReq?.destroy()
    await new Promise((done) => server.close(done))
  }
})
