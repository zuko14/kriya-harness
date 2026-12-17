import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// Work modes end to end on the real, pinned DSH (headless `kriya run --work`), WM-RUN-*:
// the mode's guidance reaches the model in its system prompt, its hidden tools aren't
// offered, Investigate runs in Read only, and without --work/--work-modes nothing changes.
// Nothing leaves this machine.

function kriya(args, cwd, env = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...process.env, KRIYA_LOOP_GUARD: "off", KRIYA_STRICT_LOOP: "off", KRIYA_DEFENSIVE: "off", KRIYA_RECON: "off", KRIYA_JIT_TOOLS: "off", KRIYA_ROUTER: "off", KRIYA_WORK_MODES: undefined, KRIYA_WORK: undefined, ...env } })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000)
    child.on("exit", (code) => {
      clearTimeout(timer)
      done({ code, stdout, stderr })
    })
  })
}

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-work-")))
  mkdirSync(join(dir, ".git"))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }))
  return dir
}

/** One run; what the model was offered on its first working request */
async function offered(args, job) {
  freshHome()
  const dir = fixture()
  let tools = []
  let system = ""
  const fake = await startFakeKriya({
    chat: (body) => {
      if (!body.tools?.length) return { content: "Work check" }
      tools = body.tools.map((t) => t.function?.name ?? t.name)
      system = JSON.stringify(body.messages.filter((m) => m.role === "system"))
      return { content: "Done." }
    },
  })
  const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)
  assert.equal(login.code, 0, login.stderr)
  const run = await kriya(["run", ...args, job], dir)
  await fake.close()
  assert.equal(run.code, 0, run.stderr.slice(-800))
  return { tools, system, stderr: run.stderr }
}

test("WM-RUN-01: --work investigate: its guidance and no writing tools", { timeout: 300_000 }, async () => {
  const { tools, system } = await offered(["--work", "investigate"], "Why does the build fail?")
  assert.match(system, /Work mode: Investigate/)
  for (const name of ["write", "edit", "kriya_plan", "kriya_step", "kriya_swarm"]) assert.ok(!tools.includes(name), `${name} in ${tools.join(",")}`)
  assert.ok(tools.includes("read") && tools.includes("kriya_verify"), tools.join(","))
})

test("WM-RUN-02: --work swarm offers kriya_swarm and its guidance; --work quick hides it", { timeout: 300_000 }, async () => {
  const swarm = await offered(["--work", "swarm"], "Add the three report pages")
  assert.match(swarm.system, /Work mode: Swarm/)
  assert.ok(swarm.tools.includes("kriya_swarm"), swarm.tools.join(","))
  assert.ok(!swarm.tools.includes("kriya_milestones"), swarm.tools.join(","))
  const quick = await offered(["--work", "quick"], "Rename the button")
  assert.match(quick.system, /Work mode: Quick/)
  assert.ok(!quick.tools.includes("kriya_swarm") && !quick.tools.includes("kriya_milestones"), quick.tools.join(","))
  assert.ok(quick.tools.includes("write"), quick.tools.join(","))
})

test("WM-RUN-03: --work-modes alone picks by code from the request", { timeout: 300_000 }, async () => {
  const { system } = await offered(["--work-modes"], "Fix the race condition in the job queue")
  assert.match(system, /Work mode: Boost/)
})

test("WM-RUN-04: without work modes, no guidance and no kriya_swarm (as before)", { timeout: 300_000 }, async () => {
  const { tools, system } = await offered([], "Fix the race condition in the job queue")
  assert.ok(!/Work mode:/.test(system))
  assert.ok(!tools.includes("kriya_swarm"), tools.join(","))
})

test("WM-RUN-05: an unknown --work is refused before anything runs", { timeout: 60_000 }, async () => {
  freshHome()
  const run = await kriya(["run", "--work", "turbo", "x"], fixture())
  assert.notEqual(run.code, 0)
  assert.match(run.stderr + run.stdout, /--work takes one of: auto, quick, boost, investigate, marathon, swarm, lean/)
})

test("WM-RUN-SW: a Swarm lead splits first: no writing, shell or kriya_plan offered; one nudge from code if it stops without kriya_swarm", { timeout: 300_000 }, async () => {
  freshHome()
  const dir = fixture()
  const seen = []
  const fake = await startFakeKriya({
    chat: (body) => {
      if (!body.tools?.length) return { content: "Work check" }
      seen.push({ tools: body.tools.map((t) => t.function?.name ?? t.name), said: JSON.stringify(body.messages.filter((m) => m.role === "user")) })
      return { content: "I can't write files here." }
    },
  })
  const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)
  assert.equal(login.code, 0, login.stderr)
  const run = await kriya(["run", "--work", "swarm", "--mode", "auto", "Implement a.js and b.js"], dir)
  await fake.close()
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const [first] = seen
  assert.ok(first.tools.includes("kriya_swarm"), first.tools.join(" "))
  for (const name of ["write", "edit", "bash", "kriya_plan", "kriya_step"]) assert.ok(!first.tools.includes(name), name)
  // Once, never a loop
  assert.equal(seen.filter((r) => r.said.includes("split this now with kriya_swarm")).length, seen.length - 1)
  assert.equal(seen.length, 2)
})
