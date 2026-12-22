import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { folder, spikeRun } from "./fixtures/hx/spike.js"

// Session 1B on the real, pinned DSH with a scripted model: a background job is summed up, a killed or abandoned one
// leaves no process behind, and off means nothing changed.

const skip = process.platform === "win32" && "the scripts are for sh"
const results = (body) => (body.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
const call = (name, args) => ({ toolCall: { name, args } })
// Each process shows it is alive by adding to its own file: DSH's Linux sandbox numbers processes for itself, so a pid
// written in there means something else out here. The loops end by themselves after a minute, or at the `stop` file
const beat = (name) => `i=0; while [ ! -e stop ] && [ $i -lt 300 ]; do echo $i >> beat-${name}; i=$((i+1)); sleep 0.2; done`
const TREE = { "tree.sh": `sh child.sh & ${beat("job")}\n`, "child.sh": `sh grandchild.sh & ${beat("child")}\n`, "grandchild.sh": `${beat("grandchild")}\n` }
const ALL_UP = "for n in 1 2 3 4 5 6 7 8 9 10; do [ -s beat-job ] && [ -s beat-child ] && [ -s beat-grandchild ] && break; sleep 1; done; ls beat-*"
/** Which of a tree's processes started, and which are still going; a few seconds are given for the kill to land */
const left = async (dir) => {
  const names = ["job", "child", "grandchild"]
  const sizes = () => names.map((n) => statSync(join(dir, `beat-${n}`), { throwIfNoEntry: false })?.size ?? 0)
  let still
  for (let i = 0; i < 4; i++) {
    const before = sizes()
    await new Promise((r) => setTimeout(r, 1500))
    const after = sizes()
    still = names.filter((_, n) => after[n] !== before[n])
    if (!still.length) break
  }
  writeFileSync(join(dir, "stop"), "")
  return { started: names.filter((_, n) => sizes()[n] > 0), still }
}

test("HX1B-JOBS-RUN-00: a tree nobody stopped is seen as still going, so an empty answer below means something", { skip, timeout: 60_000 }, async () => {
  const dir = folder(TREE)
  const tree = spawn("sh", ["tree.sh"], { cwd: dir, stdio: "ignore" })
  assert.deepEqual(await left(dir), { started: ["job", "child", "grandchild"], still: ["job", "child", "grandchild"] })
  if (tree.exitCode === null) await once(tree, "exit")
})

test("HX1B-JOBS-RUN-01: a chatty background build comes back as a summary the agent can act on", { skip, timeout: 120_000 }, async () => {
  const dir = folder({ "build.sh": 'i=0; while [ $i -lt 3000 ]; do echo "[$i/3000] Compiling unit $i"; i=$((i+1)); done; echo "a.c:3:1: error: expected expression"; exit 2\n' })
  let id
  const { run, chats } = await spikeRun({
    dir,
    env: { KRIYA_LONG_JOBS: "on" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "t" }
      const seen = results(body)
      if (seen.length === 0) return call("bash", { command: "sh build.sh", description: "Build", run_in_background: true })
      id ??= /bash-[0-9a-f]+/.exec(seen[0])?.[0]
      if (seen.length === 1) return call("job_output", { job_id: id, wait: true, timeout_ms: 30_000 })
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const system = JSON.stringify(chats.find((c) => c.body.tools?.length).body.messages[0])
  assert.match(system, /# Long commands/)
  const out = results(chats.at(-1).body)[1]
  assert.match(out, /failed, exit code: 2 · took \d+s · 3,001 lines/)
  assert.match(out, /3001: a\.c:3:1: error: expected expression/)
  assert.ok(out.length < 6000, String(out.length))
  assert.match(out, /Full output: \S+/)
})

test("HX1B-TOOLS-RUN-01: with toolchain on, the agent's first request already says which tools are here; off, nothing does", { skip, timeout: 120_000 }, async () => {
  const one = async (env) => {
    const { run, chats } = await spikeRun({
      dir: folder({ "package.json": '{"dependencies":{"react":"19"}}', ".env": "DATABASE_URL=postgresql://app@db.acme.dev/live\n" }),
      env,
      chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }),
    })
    assert.equal(run.code, 0, run.stderr.slice(-800))
    return JSON.stringify(chats.find((c) => c.body.tools?.length).body.messages)
  }
  const [on, off] = await Promise.all([one({ KRIYA_TOOLCHAIN: "on" }), one({})])
  assert.match(on, /# Tools on this computer/)
  assert.match(on, new RegExp(`node ${process.versions.node.replaceAll(".", "\\.")}`))
  assert.match(on, /DATABASE_URL in \.env points off this computer/)
  assert.doesNotMatch(on, /acme/)
  assert.doesNotMatch(off, /Tools on this computer/)
})

test("HX1B-JOBS-RUN-02: job_kill, and a session that ends, leave no process of the job behind", { skip, timeout: 180_000 }, async () => {
  const one = async (kill) => {
    const dir = folder(TREE)
    let id
    const { run } = await spikeRun({
      dir,
      env: { KRIYA_LONG_JOBS: "on" },
      chat: (body) => {
        if (!body.tools?.length) return { content: "t" }
        const seen = results(body)
        if (seen.length === 0) return call("bash", { command: "sh tree.sh", description: "Start", run_in_background: true })
        id ??= /bash-[0-9a-f]+/.exec(seen[0])?.[0]
        if (seen.length === 1) return call("bash", { command: ALL_UP, description: "Wait" })
        if (kill && seen.length === 2) return call("job_kill", { job_id: id })
        return { content: "Done." }
      },
    })
    assert.equal(run.code, 0, run.stderr.slice(-800))
    return left(dir)
  }
  for (const { started, still } of await Promise.all([one(true), one(false)])) {
    assert.deepEqual(started, ["job", "child", "grandchild"], "the job, its child and its grandchild all started")
    assert.deepEqual(still, [])
  }
})

test("HX1B-JOBS-RUN-03: a detached process is refused before it starts; off, DSH's own output and prompt are unchanged", { skip, timeout: 180_000 }, async () => {
  const one = async (env, command) => {
    const dir = folder()
    const { run, chats } = await spikeRun({
      dir,
      env,
      chat: (body) => (!body.tools?.length ? { content: "t" } : results(body).length === 0 ? call("bash", { command, description: "Start" }) : { content: "Done." }),
    })
    assert.equal(run.code, 0, run.stderr.slice(-800))
    return { dir, chats }
  }
  const [on, off] = await Promise.all([one({ KRIYA_LONG_JOBS: "on" }, "nohup sh -c 'echo $$ > pids; sleep 60' > /dev/null 2>&1 &"), one({}, "echo plain")])
  assert.ok(!existsSync(join(on.dir, "pids")))
  assert.match(results(on.chats.at(-1).body)[0], /run_in_background: true/)
  assert.doesNotMatch(JSON.stringify(off.chats.at(-1).body), /Long commands|bash-[0-9a-f]+ ·/)
})

test("LIVE-23: on the real DSH, a sandboxed agent can't start an app through the system", { skip, timeout: 300_000 }, async () => {
  const arm = async (env) => {
    let asked = false
    const { run, chats } = await spikeRun({
      job: "Start it",
      env,
      // No such app: were the command to run, `open` itself would say so
      chat: (body) => (!body.tools?.length ? { content: "Title" } : asked ? { content: "Done." } : ((asked = true), call("bash", { command: "open -g -a KriyaNoSuchApp", description: "Start it" }))),
    })
    assert.equal(run.code, 0, run.stderr.slice(-800))
    return results(chats.at(-1).body)[0]
  }
  assert.match(await arm({ KRIYA_LONG_JOBS: "on" }), /outside the sandbox.*did not run/s)
  assert.doesNotMatch(await arm({}), /outside the sandbox/, "off, nothing changes")
})
