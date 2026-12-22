import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { addAutomation, applyEntry, automationArgs, AutomationError, automationsBlocked, automationsFile, checkAutomation, discardEntry, dueOccurrence, lastOccurrence, listQueue, loadAutomations, nextOccurrence, overview, parseSchedule, runAutomation, runAutomationChild, showEntry, tick } from "../src/automations.js"
import { automationsRoute } from "../plugins/automations/index.js"
import { safeRealpath } from "../src/skill-switches.js"
import { startFakeKriya } from "./fake-kriya.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { kriya, QUIET } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 3.0 HX10 (HXD-09): HXT-AUTO-01…08, HXT-SEC-05, HXT-SIL-automations, and a scheduled run on
// the fake Kriya with the real pinned DSH. Nothing is pushed; nothing leaves this machine.

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" })
function repo(files = { "a.txt": "one\n" }) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-auto-")))
  sh(dir, "init", "-q", "-b", "main")
  sh(dir, "config", "core.autocrlf", "false")
  sh(dir, "config", "user.email", "t@example.invalid")
  sh(dir, "config", "user.name", "T")
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  sh(dir, "add", "-A")
  sh(dir, "commit", "-q", "-m", "init")
  return dir
}
const def = (project, extra = {}) => ({ project, schedule: "daily 09:00", mode: "read", prompt: "Review the code.", ...extra })

test("HXT-AUTO-01: definitions are checked whole; cron strings, unknown fields, bad budgets and missing folders are refused", () => {
  const dir = repo()
  assert.equal(checkAutomation(def(dir)).budget, 20)
  assert.deepEqual(parseSchedule("weekly mon 07:30"), { day: 1, hour: 7, minute: 30 })
  for (const bad of [
    def(dir, { schedule: "0 9 * * *" }),
    def(dir, { schedule: "daily 25:00" }),
    def(dir, { extra: 1 }),
    def(dir, { budget: 0 }),
    def(dir, { budget: 121 }),
    def(dir, { budget: 1.5 }),
    def(dir, { prompt: "" }),
    def(dir, { prompt: "x".repeat(8001) }),
    def("/nope/never/here"),
    def("relative/path"),
    def(dir, { id: "Bad Id" }),
  ])
    assert.throws(() => checkAutomation(bad), AutomationError, JSON.stringify(bad).slice(0, 80))
})

test("HXT-AUTO-02 / HXT-SEC-05: Auto and Full access are refused at add, and a hand-edited file saying so never runs", async () => {
  const home = freshHome()
  const dir = repo()
  for (const mode of ["auto", "full", "plan", undefined]) assert.throws(() => addAutomation(def(dir, { mode }), home), /Read only or Ask/)
  for (const field of ["permission", "sandbox", "approval"]) assert.throws(() => addAutomation(def(dir, { [field]: "full" }), home), /can't have/)
  // A hand edit: refused at every load, listed, never run
  writeFileSync(automationsFile(home), JSON.stringify({ automations: [{ ...def(dir), id: "evil", mode: "full", created: "2020-01-01T00:00:00Z" }] }))
  const { automations, refused } = loadAutomations(home)
  assert.equal(automations.length, 0)
  assert.equal(refused[0].id, "evil")
  let ran = 0
  await tick({ home, env: { KRIYA_AUTOMATIONS: "on", KRIYA_STANDALONE: "on" }, run: async () => (ran++, { code: 0, output: "" }) })
  assert.equal(ran, 0)
  // And the command line itself can't be built for them
  assert.throws(() => automationArgs({ mode: "auto", prompt: "x" }), /Read only or Ask/)
  assert.deepEqual(automationArgs({ mode: "ask", prompt: "go" }, {}).slice(1), ["run", "--mode", "ask", "--", "go"])
  assert.deepEqual(automationArgs({ mode: "read", prompt: "go" }, { KRIYA_STANDALONE: "on" }).slice(1), ["run", "--standalone", "--mode", "read", "--", "go"])
})

test("HXT-AUTO-03: occurrences in local time; after downtime only the latest missed one runs, once", () => {
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi)
  const daily = { schedule: "daily 09:00", created: at(2026, 12, 1, 8, 0).toISOString() }
  assert.equal(lastOccurrence("daily 09:00", at(2026, 12, 19, 8, 59)).getTime(), at(2026, 12, 18, 9, 0).getTime())
  assert.equal(nextOccurrence("daily 09:00", at(2026, 12, 19, 9, 0)).getTime(), at(2026, 12, 20, 9, 0).getTime())
  // 2026-12-19 is a Saturday: the latest Monday 07:30 is the 14th
  assert.equal(lastOccurrence("weekly mon 07:30", at(2026, 12, 19, 12, 0)).getTime(), at(2026, 12, 14, 7, 30).getTime())
  // Down from the 10th to the 19th: one run, for the 19th's occurrence
  const missed = dueOccurrence(daily, at(2026, 12, 10, 9, 0).toISOString(), at(2026, 12, 19, 10, 0))
  assert.equal(missed, at(2026, 12, 19, 9, 0).toISOString())
  // Recorded: never again for that occurrence
  assert.equal(dueOccurrence(daily, missed, at(2026, 12, 19, 23, 0)), null)
  // Made after today's time: not due until tomorrow
  assert.equal(dueOccurrence({ ...daily, created: at(2026, 12, 19, 9, 30).toISOString() }, null, at(2026, 12, 19, 10, 0)), null)
})

test("HXT-AUTO-04 / 06: a run is a worktree from HEAD, a background child in its mode, a complete queue entry, and the worktree is removed", async () => {
  const home = freshHome()
  const dir = repo()
  writeFileSync(join(dir, "a.txt"), "the person's uncommitted change\n")
  const seen = {}
  const run = async ({ def: d, cwd, env }) => {
    seen.cwd = cwd
    seen.file = readFileSync(join(cwd, "a.txt"), "utf8")
    seen.args = automationArgs(d, env)
    writeFileSync(join(cwd, "b.txt"), "made by the run\n")
    return { code: 0, output: "Reviewed. token=sk-abcdefghijklmnopqrstuv" }
  }
  const stored = addAutomation(def(dir, { mode: "ask" }), home)
  const entry = await runAutomation(stored, { home, env: { KRIYA_STANDALONE: "on" }, run })
  assert.equal(seen.file, "one\n", "from HEAD, not the person's uncommitted change")
  assert.ok(seen.args.includes("ask") && !seen.args.includes("auto") && !seen.args.includes("full"))
  assert.ok(!existsSync(seen.cwd), "worktree removed")
  assert.equal(sh(dir, "worktree", "list").trim().split("\n").length, 1)
  for (const key of ["id", "automation", "occurrence", "report", "files", "verdict", "minutes", "status", "mode"]) assert.ok(key in entry, key)
  assert.deepEqual(entry.files, ["b.txt"])
  assert.equal(entry.verdict, "finished")
  assert.equal(entry.status, "review")
  assert.doesNotMatch(entry.report, /sk-abcdef/, "report redacted")
  assert.match(showEntry(entry.id, home).patch, /made by the run/)
  // The person's change is untouched
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "the person's uncommitted change\n")
})

test("HXT-AUTO-04: the child is paced as background work by the governor and never starts automations or swarms", async () => {
  const { EventEmitter } = await import("node:events")
  let seen
  const spawnImpl = (cmd, args, options) => {
    seen = { cmd, args, env: options.env, cwd: options.cwd }
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    setImmediate(() => child.emit("close", 0))
    return child
  }
  const env = { KRIYA_GOVERNOR: "on", KRIYA_GOVERNOR_RELAY: "http://127.0.0.1:4555", KRIYA_AUTOMATIONS: "on" }
  const result = await runAutomationChild({ def: { mode: "read", prompt: "Look", budget: 1 }, cwd: "/w", env, spawnImpl })
  assert.equal(result.code, 0)
  assert.equal(seen.env.KRIYA_GOVERNOR_URL, "http://127.0.0.1:4555/p/background")
  assert.equal(seen.env.KRIYA_AUTOMATION_CHILD, "1")
  assert.equal(seen.env.KRIYA_AUTOMATIONS, "off")
  assert.equal(seen.env.KRIYA_SWARM_CHILD, "1")
  assert.deepEqual(seen.args.slice(1), ["run", "--mode", "read", "--", "Look"])
  assert.ok(!seen.args.some((a) => /push|merge|deploy/.test(a)))
})

test("HXT-AUTO-07: apply makes a new branch kriya/auto-<id> from the run's base, leaves the current branch alone, and works once; discard deletes the patch", async () => {
  const home = freshHome()
  const dir = repo()
  const stored = addAutomation(def(dir), home)
  const make = (text) => async ({ cwd }) => (writeFileSync(join(cwd, "c.txt"), text), { code: 0, output: "ok" })
  const one = await runAutomation(stored, { home, env: {}, run: make("first\n") })
  const branch = await applyEntry(one.id, { home })
  assert.equal(branch, `kriya/auto-${one.id}`)
  assert.equal(sh(dir, "branch", "--show-current").trim(), "main")
  assert.ok(!existsSync(join(dir, "c.txt")), "the current branch's files are untouched")
  assert.equal(sh(dir, "show", `${branch}:c.txt`), "first\n")
  assert.equal(sh(dir, "remote").trim(), "", "nothing to push to, nothing pushed")
  await assert.rejects(applyEntry(one.id, { home }), /applied/)
  const two = await runAutomation(stored, { home, env: {}, run: make("second\n") })
  discardEntry(two.id, home)
  assert.equal(showEntry(two.id, home).status, "discarded")
  assert.equal(showEntry(two.id, home).patch, "")
  assert.throws(() => discardEntry(two.id, home), /discarded/)
  await assert.rejects(applyEntry(two.id, { home }), /discarded/)
})

test("HXT-AUTO-08: a run past its budget is stopped and says so", async () => {
  const home = freshHome()
  const dir = repo()
  const stored = addAutomation(def(dir), home)
  const entry = await runAutomation(stored, { home, env: {}, run: async () => ({ code: 143, output: "stopped", budget: true }) })
  assert.equal(entry.verdict, "stopped: budget")
  assert.equal(entry.status, "nothing to apply")
})

test("HXT-SIL-automations: engine when a due run starts; skip without the owner's offer (signed in) and without git", async () => {
  const home = freshHome()
  const dir = repo()
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString()
  writeFileSync(automationsFile(home), JSON.stringify({ automations: [{ ...def(dir), id: "daily", created: old }] }))
  // Signed in, no harness.v3Automations offer
  const env = { KRIYA_AUTOMATIONS: "on" }
  assert.match(automationsBlocked(env), /owner offer/)
  await tick({ home, env, run: async () => assert.fail("must not run") })
  await tick({ home, env, run: async () => assert.fail("must not run") })
  let events = recordedEvents(home)
  assert.equal(events.filter((e) => e.kind === "skip" && /owner offer/.test(e.reason)).length, 1, "once per occurrence")
  // With the offer: it runs, once
  let ran = 0
  const made = await tick({ home, env: { ...env, KRIYA_V3_OFFER: "modes,automations" }, run: async () => (ran++, { code: 0, output: "" }) })
  await tick({ home, env: { ...env, KRIYA_V3_OFFER: "automations" }, run: async () => (ran++, { code: 0, output: "" }) })
  assert.equal(ran, 1)
  assert.equal(made.length, 1)
  events = recordedEvents(home)
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "automations"))
  // No git: a skip with the reason
  const plain = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-auto-nogit-")))
  writeFileSync(automationsFile(home), JSON.stringify({ automations: [{ ...def(plain), id: "nogit", created: old }] }))
  await tick({ home, env: { ...env, KRIYA_STANDALONE: "on" }, run: async () => ({ code: 0, output: "" }) })
  assert.ok(recordedEvents(home).some((e) => e.kind === "skip" && /git/.test(e.reason)))
  // Inside an automation: never
  assert.match(automationsBlocked({ KRIYA_AUTOMATIONS: "on", KRIYA_STANDALONE: "on", KRIYA_AUTOMATION_CHILD: "1" }), /inside/)
  assert.equal(automationsBlocked({}), "off")
})

test("the Automations route: overview, add, refuse Auto, apply and discard are the person's clicks", async () => {
  const home = freshHome()
  const dir = repo()
  const route = automationsRoute({ home, env: { KRIYA_AUTOMATIONS: "on", KRIYA_STANDALONE: "on" }, run: async ({ cwd }) => (writeFileSync(join(cwd, "r.txt"), "r\n"), { code: 0, output: "" }) })
  const post = (body) => route(new Request("http://x/api/kriya.automations", { method: "POST", body: JSON.stringify(body) }))
  assert.equal((await post({ action: "add", ...def(dir), mode: "auto" })).status, 400)
  const added = await (await post({ action: "add", ...def(dir) })).json()
  assert.equal(added.added.mode, "read")
  assert.equal((await post({ action: "run", id: added.added.id })).status, 200)
  for (let i = 0; i < 100 && !listQueue(home).length; i++) await new Promise((r) => setTimeout(r, 100))
  const view = await (await route(new Request("http://x/api/kriya.automations"))).json()
  assert.equal(view.automations.length, 1)
  assert.equal(view.queue.length, 1)
  assert.ok(!("base" in view.queue[0]))
  const applied = await (await post({ action: "apply", id: view.queue[0].id })).json()
  assert.match(applied.branch, /^kriya\/auto-/)
  assert.equal(overview(home).queue[0].status, "applied")
})

test("scheduled run on the fake Kriya (real DSH, Ask): the change lands in the queue; an unanswered approval is never allowed", { timeout: 600_000 }, async () => {
  const home = freshHome()
  const dir = repo({ "README.md": "# app\n" })
  const MARK = join(tmpdir(), `kriya-auto-outside-${process.pid}`)
  let asked = 0
  const fake = await startFakeKriya({
    approveAfter: 0,
    // Nobody answers: the approval stays pending until the run's budget stops it
    onApproval: () => asked++,
    chat: (body) => {
      if (!body.tools?.length) return { content: "Automation" }
      const done = body.messages.filter((m) => m.role === "tool").length
      if (done === 0) return { toolCall: { name: "write", args: { file_path: "NOTES.md", content: "reviewed by the automation\n" } } }
      const shell = process.platform === "win32" ? "pwsh" : "bash"
      const cmd = process.platform === "win32" ? `Set-Content -LiteralPath '${MARK.replace(/'/g, "''")}' -Value x` : `echo x > ${MARK}`
      if (done === 1) return { toolCall: { name: shell, args: { description: "Write outside", command: cmd, sandbox_permissions: "danger-full-access", justification: "test" } } }
      return { content: "Done." }
    },
  })
  try {
    const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })
    assert.equal(login.code, 0, login.stderr)
    const old = new Date(Date.now() - 2 * 86_400_000).toISOString()
    writeFileSync(automationsFile(home), JSON.stringify({ automations: [{ id: "nightly", project: dir, schedule: "daily 00:01", mode: "ask", prompt: "Write review notes.", budget: 1, created: old }] }))
    const env = { ...process.env, ...QUIET, KRIYA_HOME: home, KRIYA_AUTOMATIONS: "on", KRIYA_V3_OFFER: "automations" }
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k]
    // The budget is one minute, counted here at 30 s: long past the approval, which is what must stay unanswered
    const made = await tick({ home, env, run: (o) => runAutomationChild({ ...o, minuteMs: 30_000 }) })
    assert.equal(made.length, 1, JSON.stringify(recordedEvents(home)))
    const [entry] = made
    assert.ok(asked >= 1, `the approval reached Kriya's existing path\n${entry.report}`)
    assert.ok(!existsSync(MARK), "the unanswered approval never allowed the command")
    assert.equal(entry.verdict, "stopped: budget", entry.report)
    assert.deepEqual(entry.files, ["NOTES.md"], entry.report)
    assert.match(showEntry(entry.id, home).patch, /reviewed by the automation/)
    // Nothing reached git remotes and the person's tree is unchanged
    assert.equal(sh(dir, "status", "--porcelain").trim(), "")
    const runs = fake.state.requests.filter((r) => r.path === "/chat/completions").length
    console.log(`AUTO scheduled run: ${JSON.stringify({ verdict: entry.verdict, files: entry.files, approvalsAsked: asked, modelRequests: runs, minutes: entry.minutes })}`)
  } finally {
    await fake.close()
  }
})
