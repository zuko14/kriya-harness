import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { withBestOfN } from "../plugins/loop/index.js"
import { bestOfNReport, candidateCount, candidatePrompt, countPassedGates, HAND_OFF_AT, latestGates, pickWinner, rank, runBestOfN } from "../src/best-of-n.js"
import { savePlan } from "../src/loop.js"
import { projectKey, readRecord, recordFile } from "../src/runrecord.js"
import { safeRealpath } from "../src/skill-switches.js"
import { MAX_ATTEMPTS } from "../src/verify.js"

// Harness 3.0 HX8: Best-of-N (HXD-08; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §4). Real git worktrees; each candidate's child run is a stand-in
// that writes files and exits like `kriya run --auto-check` would, so no model is called.

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "kriya-bon-")))
function repo() {
  const root = tmp()
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" })
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "t")
  writeFileSync(join(root, "app.js"), "export const x = 1\n")
  writeFileSync(join(root, "other.js"), "o\n")
  git("add", "-A")
  git("commit", "-qm", "init")
  return root
}
const worktrees = (root) => execFileSync("git", ["worktree", "list"], { cwd: root }).toString().trim().split("\n").length
/** A stand-in child: candidate k writes `writes[k]` and exits `codes[k]` */
const fake = (plan, seen = []) => async ({ cwd, prompt }) => {
  // The candidate's own number from its worktree folder (…/bon/<session>/<step>/<k>), so parallel order doesn't matter
  const k = Number(cwd.split(/[\\/]/).pop())
  seen.push(prompt)
  const p = plan[k] ?? { code: 1 }
  if (p.throws) throw new Error("crashed")
  for (const [f, body] of Object.entries(p.writes ?? {})) writeFileSync(join(cwd, f), body)
  return { code: p.code ?? 0, output: p.output ?? "" }
}

test("HXT-BON-01: candidates count inside MAX_ATTEMPTS = 4; Best-of-N never adds an attempt", () => {
  assert.equal(MAX_ATTEMPTS, 4)
  assert.equal(HAND_OFF_AT, 3)
  assert.equal(candidateCount(3), 2)
  assert.equal(candidateCount(4), 1)
  assert.equal(candidateCount(1, 3), 3)
  assert.equal(candidateCount(2, 9), 3)
  for (let a = 1; a <= 4; a++) for (let w = 1; w <= 5; w++) assert.ok(a - 1 + candidateCount(a, w) <= MAX_ATTEMPTS)
})

test("HXT-BON-02 / PT-BON-01: selection by code: passed, gates, fewer outside files, smaller diff, critic only on a tie, then k", () => {
  const c = (k, o) => ({ k, passed: true, gates: 0, outside: [], lines: 10, ...o })
  assert.equal(rank([c(1, { passed: false, gates: 9 }), c(2)])[0].k, 2)
  assert.equal(rank([c(1, { gates: 1 }), c(2, { gates: 3 })])[0].k, 2)
  assert.equal(rank([c(1, { outside: ["a"] }), c(2, { lines: 99 })])[0].k, 2)
  assert.equal(rank([c(1, { lines: 41 }), c(2, { lines: 12 })])[0].k, 2)
  assert.equal(rank([c(1), c(2)], (a, b) => (a.k === 2 ? -1 : 1))[0].k, 2)
  assert.equal(rank([c(2), c(1)])[0].k, 1)
  // PT-BON-01: whenever any candidate passes, the kept one passes (every ordering of a small space)
  let kept = 0
  let total = 0
  for (let mask = 1; mask < 8; mask++)
    for (let g = 0; g < 3; g++) {
      const set = [1, 2, 3].map((k) => c(k, { passed: Boolean(mask & (1 << (k - 1))), gates: (k * g) % 3, lines: (k * 7) % 5 }))
      total += 1
      if (rank(set)[0].passed) kept += 1
    }
  assert.equal(kept, total)
  assert.match(candidatePrompt("P", 2, ["check failed: TypeError"]), /different approach[\s\S]*TypeError/)
  assert.equal(candidatePrompt("P", 1, ["x"]), "P")
})

test("HXT-BON-05: sequential by default: stops at the first candidate that passes, applies it, removes every worktree", async () => {
  const root = repo()
  const home = tmp()
  const seen = []
  const result = await runBestOfN({ root, session: "s", step: 1, prompt: "P", n: 2, home, run: fake({ 1: { writes: { "app.js": "export const x = 2\n" } } }, seen) })
  assert.equal(seen.length, 1)
  assert.equal(result.winner, 1)
  assert.equal(result.applied, true)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 2\n")
  assert.equal(worktrees(root), 1)
  assert.ok(!existsSync(join(worktreeHome(home), "bon")) || readdirSync(join(worktreeHome(home), "bon"), { recursive: true, withFileTypes: true }).every((e) => !e.isFile()))
  assert.match(bestOfNReport(result), /kept candidate 1/)
})

test("HXT-BON-06: parallel when asked builds all N; the smaller passing diff wins", async () => {
  const root = repo()
  const seen = []
  const result = await runBestOfN({ root, session: "s", step: 2, prompt: "P", n: 2, home: tmp(), parallel: true, run: fake({ 1: { writes: { "app.js": "export const x = 3\n// a\n// b\n// c\n" } }, 2: { writes: { "app.js": "export const x = 3\n" } } }, seen) })
  assert.equal(seen.length, 2)
  assert.equal(result.candidates.length, 2)
  assert.equal(result.winner, 2)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 3\n")
})

test("HXT-BON-07: no candidate passes → nothing is applied, each candidate's failure is said", async () => {
  const root = repo()
  const result = await runBestOfN({ root, session: "s", step: 3, prompt: "P", n: 2, home: tmp(), run: fake({ 1: { code: 1, writes: { "app.js": "bad\n" } }, 2: { code: 0 } }) })
  assert.equal(result.winner, undefined)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 1\n")
  assert.deepEqual(result.candidates.map((c) => c.why), ["check failed (exit 1)", "changed nothing"])
  assert.match(bestOfNReport(result), /no candidate passed/)
})

test("HXT-BON-03: the winner is applied with git apply --check: one that no longer applies changes nothing", async () => {
  const root = repo()
  const run = async ({ cwd }) => {
    writeFileSync(join(cwd, "app.js"), "export const x = 9\n")
    // The person edits the same line meanwhile
    writeFileSync(join(root, "app.js"), "export const x = 'mine'\n")
    return { code: 0, output: "" }
  }
  const result = await runBestOfN({ root, session: "s", step: 4, prompt: "P", n: 2, home: tmp(), run })
  assert.equal(result.applied, false)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 'mine'\n")
  assert.equal(worktrees(root), 1)
})

test("HXT-BON-04: a crash mid-candidate still removes every worktree (finally)", async () => {
  const root = repo()
  const home = tmp()
  await assert.rejects(runBestOfN({ root, session: "s", step: 5, prompt: "P", n: 2, home, run: fake({ 1: { code: 1 }, 2: { throws: true } }) }), /crashed/)
  assert.equal(worktrees(root), 1)
  assert.ok(!existsSync(join(worktreeHome(home), "bon", "5")))
})

test("HXT-BON-08: outside git, or on untracked files, it is skipped and says why", async () => {
  const plain = tmp()
  assert.match((await runBestOfN({ root: plain, session: "s", step: 1, prompt: "P", n: 2, home: tmp(), run: fake({}) })).skipped, /git repository/)
  const root = repo()
  writeFileSync(join(root, "new.js"), "untracked\n")
  assert.match((await runBestOfN({ root, session: "s", step: 1, prompt: "P", n: 2, declared: ["new.js"], home: tmp(), run: fake({}) })).skipped, /untracked files \(new\.js\)/)
  assert.match((await runBestOfN({ root, session: "s", step: 1, prompt: "P", n: 1, home: tmp(), run: fake({}) })).skipped, /only 1 attempt left/)
})

test("HXT-BON-01 (hand-off) / HXT-SIL-best-of-n: attempts 1–2 build normally, 3 hands off to N = 2 candidates, 4 is consumed; total builders ≤ 4; engine and skip events recorded", async () => {
  const root = repo()
  const home = tmp()
  process.env.KRIYA_HOME = home
  const id = "agent-bon"
  savePlan(root, id, { goal: "g", steps: [{ title: "change x", done_when: "x is 5", files: ["app.js"] }] })
  const normal = []
  const host = { spawn: async (exec, prompt, label, live) => (normal.push(live.attempt), { output: [], stopReason: "completed" }), isBuilder: () => false }
  const seen = []
  const env = { KRIYA_RUN_RECORD: "on" }
  const wrapped = withBestOfN(host, { cwd: async () => root, run: fake({ 1: { code: 1 }, 2: { writes: { "app.js": "export const x = 5\n" } } }, seen), home, env })
  const exec = { agent: { id, session: { id: "sess-bon", header: { cwd: root } } }, signal: new AbortController().signal }
  for (const attempt of [1, 2, 3, 4]) await wrapped.spawn(exec, "build step 1", "Step 1", { n: 1, attempt, startedAt: 0, steps: 0 })
  assert.deepEqual(normal, [1, 2])
  assert.equal(seen.length, 2)
  assert.ok(normal.length + seen.length <= MAX_ATTEMPTS)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 5\n")
  const events = readRecord(recordFile(root, "sess-bon", home))
  const engine = events.find((e) => e.kind === "engine" && e.engine === "best-of-n")
  assert.ok(engine, JSON.stringify(events))
  assert.equal(engine.winner, 2)
  // Preconditions removed (Read only): the normal builder, nothing recorded as Best-of-N
  const ro = withBestOfN(host, { cwd: async () => root, readOnly: () => true, run: fake({}), home, env })
  normal.length = 0
  await ro.spawn({ ...exec, agent: { ...exec.agent, id: "other" } }, "p", "Step 1", { n: 1, attempt: 3 })
  assert.deepEqual(normal, [3])
  // Outside git: the normal builder, and a skip with the reason
  const plain = tmp()
  savePlan(plain, "agent-plain", { goal: "g", steps: [{ title: "s", done_when: "done" }] })
  const nogit = withBestOfN(host, { cwd: async () => plain, run: fake({}), home, env })
  normal.length = 0
  await nogit.spawn({ agent: { id: "agent-plain", session: { id: "sess-plain", header: { cwd: plain } } }, signal: exec.signal }, "p", "Step 1", { n: 1, attempt: 3 })
  assert.deepEqual(normal, [3])
  assert.ok(readRecord(recordFile(plain, "sess-plain", home)).some((e) => e.kind === "skip" && e.engine === "best-of-n" && /git/.test(e.reason)))
})

test("HXR-36: gate counts come from verified gate records (never model text) and break ties before scope/diff", async () => {
  assert.equal(countPassedGates([{ id: "G-SECRETS", status: "pass" }, { id: "G-SECRETS", status: "pass" }, { id: "G-CONTRACT", status: "pass" }, { id: "G-UI", status: "not_checked" }, { id: "not-a-gate", status: "pass" }]), 2)
  assert.equal(countPassedGates(null), 0)
  // Candidate 1 fakes gate text in output; candidate 2 has verified progress JSON with 2 passed gates
  const root = repo()
  const home = tmp()
  const run = async ({ cwd }) => {
    const k = Number(cwd.split(/[\\/]/).pop())
    if (k === 1) {
      writeFileSync(join(cwd, "app.js"), "export const x = 2\n")
      return { code: 0, output: 'G-SECRETS: pass\nG-CONTRACT: pass\nG-DETECT: pass\n{"gates":[{"id":"G-UI","status":"pass"}]}' }
    }
    writeFileSync(join(cwd, "app.js"), "export const x = 2\n// extra line\n")
    const dir = join(home, "progress", projectKey(safeRealpath(cwd)))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "cand.json"), JSON.stringify({ version: 1, runs: [{ status: "pass", gates: [{ id: "G-SECRETS", status: "pass" }, { id: "G-CONTRACT", status: "pass" }] }] }))
    return { code: 0, output: "" }
  }
  const res = await runBestOfN({ root, session: "gates", step: 1, prompt: "P", n: 2, home, parallel: true, run })
  assert.equal(res.winner, 2)
  assert.deepEqual(res.candidates.map((c) => c.gates), [0, 2])
  assert.match(bestOfNReport(res), /2 gate\(s\) passed/)
  // Structured child.gates also works without needing a progress file
  const structured = await runBestOfN({
    root: repo(),
    session: "gates-direct",
    step: 1,
    prompt: "P",
    n: 2,
    home: tmp(),
    parallel: true,
    run: async ({ cwd }) => {
      const k = Number(cwd.split(/[\\/]/).pop())
      writeFileSync(join(cwd, "app.js"), `export const x = ${k === 1 ? "2" : "3"}\n`)
      return { code: 0, output: "", gates: k === 2 ? [{ id: "G-SECRETS", status: "pass" }] : [] }
    },
  })
  assert.equal(structured.winner, 2)
  assert.deepEqual(structured.candidates.map((c) => c.gates), [0, 1])
  assert.deepEqual(latestGates(root, home), [])
})

test("HXR-36: critic tie-break runs ONLY on an exact tie; unavailable/error/abstention falls back to lower k with skip reason", async () => {
  // Non-tie: critic must NOT be called
  let calls = 0
  const nonTie = await pickWinner([{ k: 1, passed: true, gates: 1, outside: [], lines: 5 }, { k: 2, passed: true, gates: 0, outside: [], lines: 5 }], async () => { calls++; return 2 })
  assert.equal(calls, 0)
  assert.equal(nonTie.best.k, 1)
  assert.equal(nonTie.criticUsed, false)

  // Exact tie with critic picking candidate 2
  const root = repo()
  const home = tmp()
  const tiedRun = fake({ 1: { writes: { "app.js": "export const x = 2\n" } }, 2: { writes: { "app.js": "export const x = 3\n" } } })
  const picked = await runBestOfN({ root, session: "tie-ok", step: 1, prompt: "P", n: 2, home, parallel: true, run: tiedRun, critic: async (tied) => (assert.equal(tied.length, 2), { winner: 2 }) })
  assert.equal(picked.winner, 2)
  assert.equal(picked.criticUsed, true)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 3\n")
  assert.match(bestOfNReport(picked), /critic broke an exact tie/)

  // No critic configured -> lower k + skip reason
  const none = await runBestOfN({ root: repo(), session: "tie-none", step: 1, prompt: "P", n: 2, home: tmp(), parallel: true, run: tiedRun })
  assert.equal(none.winner, 1)
  assert.equal(none.criticUsed, undefined)
  assert.equal(none.criticSkip, "no critic configured")

  // Critic throws / abstains -> lower k + skip reason, recorded by withBestOfN
  const errRes = await pickWinner([{ k: 1, passed: true, gates: 0, outside: [], lines: 2 }, { k: 2, passed: true, gates: 0, outside: [], lines: 2 }], async () => { throw new Error("timeout") })
  assert.equal(errRes.best.k, 1)
  assert.match(errRes.criticSkip, /critic failed: timeout/)

  const abstained = await pickWinner([{ k: 1, passed: true, gates: 0, outside: [], lines: 2 }, { k: 2, passed: true, gates: 0, outside: [], lines: 2 }], async () => ({ winner: 99 }))
  assert.equal(abstained.best.k, 1)
  assert.equal(abstained.criticSkip, "critic abstained")

  // withBestOfN records critic skip in the run record on an exact tie
  const wRoot = repo()
  const wHome = tmp()
  process.env.KRIYA_HOME = wHome
  savePlan(wRoot, "agent-tie", { goal: "g", steps: [{ title: "t", done_when: "d", files: ["app.js"] }] })
  const wrapped = withBestOfN({ spawn: async () => ({ output: [] }), isBuilder: () => false }, { cwd: async () => wRoot, run: tiedRun, home: wHome, env: { KRIYA_RUN_RECORD: "on" }, parallel: true, critic: async () => ({ reason: "critic is off" }) })
  await wrapped.spawn({ agent: { id: "agent-tie", session: { id: "sess-tie", header: { cwd: wRoot } } }, signal: new AbortController().signal }, "p", "Step 1", { n: 1, attempt: 3 })
  const events = readRecord(recordFile(wRoot, "sess-tie", wHome))
  assert.ok(events.some((e) => e.kind === "skip" && e.engine === "best-of-n" && e.stage === "critic" && e.reason === "critic is off"))
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "best-of-n" && e.criticUsed === false && e.criticSkip === "critic is off"))
})

test("HXT-SIL-best-of-n (full scripted session): real DSH hands off attempt 3 to Best-of-N worktree candidates and records the engine event", { timeout: 240_000 }, async () => {
  const { recordedEvents } = await import("./fixtures/hx/silent.js")
  const { spikeRun } = await import("./fixtures/hx/spike.js")
  const root = repo()
  const check = `node -e "process.exit(require('fs').readFileSync('app.js','utf8').includes('= 5')?0:1)"`
  const chat = (body) => {
    const names = (body.tools ?? []).map((t) => t.function?.name ?? t.name)
    if (!names.length) return { content: "bon" }
    const userText = JSON.stringify((body.messages ?? []).filter((m) => m.role === "user").map((m) => m.content))
    const toolCount = (body.messages ?? []).filter((m) => m.role === "tool").length
    // Lead session: original prompt is "Do the task"
    if (userText.includes("Do the task") && names.includes("kriya_plan") && !userText.includes("set x to 5")) {
      if (toolCount === 0) return { toolCall: { name: "kriya_plan", args: { goal: "set x to 5", steps: [{ title: "set x to 5", done_when: "app.js exports 5", files: ["app.js"] }] } } }
      if (toolCount === 1) return { toolCall: { name: "kriya_step", args: { step: 1 } } }
      return { content: "Done." }
    }
    // Best-of-N candidate 2 gets "Take a different approach": read app.js, write x = 5 and verify (passes)
    if (userText.includes("Take a different approach")) {
      if (toolCount === 0) return { toolCall: { name: "read", args: { file_path: "app.js" } } }
      if (toolCount === 1) return { toolCall: { name: "write", args: { file_path: "app.js", content: "export const x = 5\n" } } }
      if (toolCount === 2) return { toolCall: { name: "kriya_verify", args: { step: "candidate 2" } } }
      return { content: "Updated app.js to 5." }
    }
    // First two in-process builders and Best-of-N candidate 1 read app.js, write x = 2 and verify (fails)
    if (toolCount === 0) return { toolCall: { name: "read", args: { file_path: "app.js" } } }
    if (toolCount === 1) return { toolCall: { name: "write", args: { file_path: "app.js", content: "export const x = 2\n" } } }
    if (toolCount === 2 && names.includes("kriya_verify")) return { toolCall: { name: "kriya_verify", args: { step: "candidate 1" } } }
    return { content: "Tried x = 2." }
  }
  const r = await spikeRun({
    dir: root,
    chat,
    env: { KRIYA_LOOP: "on", KRIYA_BEST_OF_N: "on", KRIYA_RUN_RECORD: "on", KRIYA_VERIFY_CHECK: check },
  })
  assert.equal(r.run.code, 0, r.run.stderr.slice(-1500))
  const events = recordedEvents(r.home)
  const engine = events.find((e) => e.kind === "engine" && e.engine === "best-of-n")
  assert.ok(engine, `no best-of-n engine event in ${JSON.stringify(events)}`)
  assert.equal(engine.winner, 2, `engine=${JSON.stringify(engine)} events=${JSON.stringify(events)}`)
  assert.equal(engine.applied, true)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 5\n")
  assert.equal(worktrees(root), 1)
})

test("HXR-57: unverified real edits (exit 0 without kriya_verify) are disqualified, never treated as verified-pass", async () => {
  const root = repo()
  const home = tmp()
  const res = await runBestOfN({
    root,
    session: "unverified",
    step: 1,
    prompt: "P",
    n: 2,
    home,
    requireVerify: true,
    run: fake({
      1: { code: 0, writes: { "app.js": "export const x = 7\n" } },
      2: { code: 0, writes: { "app.js": "export const x = 8\n" } },
    }),
  })
  assert.equal(res.winner, undefined)
  assert.equal(res.applied, undefined)
  assert.deepEqual(res.candidates.map((c) => [c.k, c.passed, c.unverified]), [[1, false, true], [2, false, true]])
  assert.match(res.candidates[0].why, /unverified.*kriya_verify did not run/)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 1\n")
  // A non-pass status such as "not configured" is also disqualified when verification is required
  const ncRoot = repo()
  const ncHome = tmp()
  const ncRes = await runBestOfN({
    root: ncRoot,
    session: "not-configured",
    step: 1,
    prompt: "P",
    n: 2,
    home: ncHome,
    requireVerify: true,
    run: async ({ cwd }) => {
      writeFileSync(join(cwd, "app.js"), "export const x = 9\n")
      const dir = join(ncHome, "progress", projectKey(safeRealpath(cwd)))
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "cand.json"), JSON.stringify({ version: 1, runs: [{ status: "not configured" }] }))
      return { code: 0, output: "" }
    },
  })
  assert.equal(ncRes.winner, undefined)
  assert.match(ncRes.candidates[0].why, /unverified.*not configured/)
  assert.equal(readFileSync(join(ncRoot, "app.js"), "utf8"), "export const x = 1\n")
})

test("HXR-57 (full scripted session): real Best-of-N candidates that edit and exit 0 without kriya_verify are disqualified", { timeout: 240_000 }, async () => {
  const { recordedEvents } = await import("./fixtures/hx/silent.js")
  const { spikeRun } = await import("./fixtures/hx/spike.js")
  const root = repo()
  const check = `node -e "process.exit(require('fs').readFileSync('app.js','utf8').includes('= 5')?0:1)"`
  const chat = (body) => {
    const names = (body.tools ?? []).map((t) => t.function?.name ?? t.name)
    if (!names.length) return { content: "bon-unverified" }
    const userText = JSON.stringify((body.messages ?? []).filter((m) => m.role === "user").map((m) => m.content))
    const toolCount = (body.messages ?? []).filter((m) => m.role === "tool").length
    if (userText.includes("Do the task") && names.includes("kriya_plan") && !userText.includes("set x to 5")) {
      if (toolCount === 0) return { toolCall: { name: "kriya_plan", args: { goal: "set x to 5", steps: [{ title: "set x to 5", done_when: "app.js exports 5", files: ["app.js"] }] } } }
      if (toolCount === 1) return { toolCall: { name: "kriya_step", args: { step: 1 } } }
      return { content: "Done." }
    }
    const sysText = JSON.stringify((body.messages ?? []).filter((m) => m.role === "system").map((m) => m.content))
    // Candidates run inside Best-of-N worktrees (kriya run --work quick): write the passing value and exit 0 WITHOUT calling kriya_verify
    if (sysText.includes("Work mode: Quick.")) {
      if (toolCount === 0) return { toolCall: { name: "read", args: { file_path: "app.js" } } }
      if (toolCount === 1) return { toolCall: { name: "write", args: { file_path: "app.js", content: "export const x = 5\n" } } }
      return { content: "Updated app.js without verifying." }
    }
    return { content: "Done." }
  }
  const r = await spikeRun({
    dir: root,
    chat,
    env: { KRIYA_LOOP: "on", KRIYA_BEST_OF_N: "on", KRIYA_RUN_RECORD: "on", KRIYA_VERIFY_CHECK: check },
  })
  assert.equal(r.run.code, 0, r.run.stderr.slice(-1500))
  const events = recordedEvents(r.home)
  const engine = events.find((e) => e.kind === "engine" && e.engine === "best-of-n")
  assert.ok(engine, `no best-of-n engine event in ${JSON.stringify(events)}`)
  assert.equal(engine.winner, null, `engine=${JSON.stringify(engine)} events=${JSON.stringify(events)}`)
  assert.equal(engine.applied, false)
  assert.equal(engine.passed, 0)
  assert.equal(readFileSync(join(root, "app.js"), "utf8"), "export const x = 1\n")
  assert.equal(worktrees(root), 1)
})
