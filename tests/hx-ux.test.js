import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { apply as applyChanges, LOOK_ROUTE, REWIND_ROUTE, rewindHandler } from "../plugins/changes/index.js"
import { ROUTES, uxRecorder, uxRoutes } from "../plugins/ux/index.js"
import { checkpoint, listCheckpoints } from "../src/checkpoints.js"
import { HARNESS3_SWITCHES, SAVED_SWITCHES, savedSwitches, switchEnv } from "../src/modes.js"
import { readRecord, recordFile } from "../src/runrecord.js"
import { sendMode } from "../src/side.js"
import { freshHome } from "./helpers.js"
import { approvePlan, checkpointBefore, diffCommentsMessage, diffLineNumbers, featuresPage, findingsOf, forkPoint, parsePlan, planCommentsMessage, planVersions, recordPlan, rewindTimeline, saveFeature, turnsFromEvents, UxError } from "../src/ux.js"

// Harness 3.0 HX16 (UX_SPEC §3–§12; status.md "Wave F plan"): the interface consolidation's logic and
// routes, without a browser (the browser pass is UX_SPEC §13, recorded in status.md).

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
// For the whole file: a test must never reach the person's own ~/.kriya
freshHome()

const tmp = (p) => mkdtempSync(join(tmpdir(), `kh-ux-${p}-`))
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
const repo = (files) => {
  const dir = tmp("repo")
  git(dir, "init", "-q")
  git(dir, "config", "core.autocrlf", "false")
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "init")
  return dir
}
const post = (url, body) => new Request(`http://kriya.test${url}`, { method: "POST", body: JSON.stringify(body) })
const get = (url) => new Request(`http://kriya.test${url}`)

const PLAN = (extra = "") => `# Goal
Add CSV export.
# Success criteria
- Exports match the table
# Changes
- src/export.js: the writer
- src/routes.js: the route
- src/ui.js: the button
- tests/export.test.js: the tests
# Data and API
GET /export.csv
# Edge cases
- Empty table
# Tests
- npm test
# Risks
- Large tables${extra}`

test("HXT-UX-01: steer off: kriya-ux row disabled by default and no Rewind route; on: the route", () => {
  for (const file of ["kriya.dump.yml", "kriya-run.dump.yml", "kriya-acp.dump.yml"]) {
    const dump = readFileSync(join(ROOT, "expected", file), "utf8")
    assert.match(dump, /- id: kriya-ux\n\s+name: '@kriya-ai\/harness-ux'\n\s+disabled: !!js process\.env\.KRIYA_STEER !== 'on'/, file)
  }
  const routes = (env) => {
    const paths = []
    applyChanges({ provide() {}, sessions: { get: () => undefined }, get: () => undefined, logger: () => ({ warn() {} }), effect: (fn) => fn(), connection: { fetch: { register: ({ path }) => paths.push(path) } } }, env)
    return paths
  }
  assert.deepEqual(routes({}), ["/api/kriya.changes", "/api/kriya.changes.diff"])
  // H4-04 adds its map beside Rewind, under the same switch
  assert.deepEqual(routes({ KRIYA_STEER: "on" }), ["/api/kriya.changes", "/api/kriya.changes.diff", LOOK_ROUTE, REWIND_ROUTE])
})

test("HXT-UX-02: the steer label shows only while the session runs; Side's Send to main steers with steer on", () => {
  const client = readFileSync(join(ROOT, "plugins", "ux", "client.js"), "utf8")
  assert.match(client, /if \(!data\?\.running\) return null/)
  assert.match(client, /queues ·/)
  assert.match(client, /"⌘↵" : "Ctrl\+Enter"/)
  assert.equal(sendMode(true, { KRIYA_STEER: "on" }), "steer")
  assert.equal(sendMode(true, {}), "queue")
  assert.equal(sendMode(false, { KRIYA_STEER: "on" }), "queue")
})

test("HXT-UX-03: a Design lead's whole plan is the next version; incomplete plans and other modes store nothing", () => {
  const home = tmp("home")
  const cwd = tmp("proj")
  const agent = { id: "a1", session: { id: "s1", header: { cwd } } }
  let mode = "design"
  const rec = uxRecorder({ home, env: {}, mode: () => mode })
  const say = (text, turn) => {
    rec.stream({ agent, frame: { type: "start" } })
    rec.stream({ agent, frame: { type: "chunk", chunk: { type: "text-delta", text } } })
    return rec.stopping({ agent, turn })
  }
  assert.deepEqual(say(PLAN(), 1), { plan: 1 })
  assert.deepEqual(say("# Goal\nonly a goal", 2), { plan: undefined })
  assert.deepEqual(say(PLAN("\n- Locks"), 3), { plan: 2 })
  mode = "quick"
  assert.equal(say(PLAN("\n- More"), 4), undefined)
  // a child agent (a builder or side child) never records
  mode = "design"
  const child = { id: "c", session: { id: "s1", header: { cwd, delegationDepth: 1 } } }
  rec.stream({ agent: child, frame: { type: "chunk", chunk: { type: "text-delta", text: PLAN("\n- child") } } })
  assert.equal(rec.stopping({ agent: child, turn: 5 }), undefined)
  assert.deepEqual(planVersions("s1", home).map((v) => v.v), [1, 2])
  assert.equal(recordPlan("s1", PLAN("\n- Locks"), { home }), undefined, "the same text again isn't a new version")
})

test("HXT-UX-04: plan sections in order, list items as steps, ids stable", () => {
  const a = parsePlan(PLAN())
  assert.deepEqual(a.map((s) => s.title), ["Goal", "Success criteria", "Changes", "Data and API", "Edge cases", "Tests", "Risks"])
  assert.deepEqual(a.find((s) => s.title === "Changes").steps.map((s) => s.id), ["s2.1", "s2.2", "s2.3", "s2.4"])
  assert.deepEqual(parsePlan(PLAN()), a)
})

test("HXT-UX-05: comments become one message quoting each section or step; none refused; length capped", () => {
  const v = { v: 2, text: PLAN() }
  const message = planCommentsMessage(v, [{ id: "s2.2", text: "Use the existing router" }, { id: "s6", text: "Add a size limit" }, { id: "nope", text: "ignored" }])
  assert.match(message, /^Comments on the plan \(v2\):/)
  assert.match(message, /- Changes: "src\/routes\.js: the route": Use the existing router/)
  assert.match(message, /- Risks: Add a size limit/)
  assert.doesNotMatch(message, /ignored/)
  assert.throws(() => planCommentsMessage(v, [{ id: "s1", text: "   " }]), UxError)
  assert.throws(() => planCommentsMessage(v, Array.from({ length: 12 }, (_, i) => ({ id: "all", text: `${i}${"x".repeat(990)}` }))), /too long/)
})

test("HXT-UX-06: Approve and build: a named building mode, else Marathon for ≥ 4 changes, else Quick", () => {
  assert.deepEqual(approvePlan({ v: 3, text: PLAN() }), { mode: "marathon", steps: 4, message: "Build the approved plan (v3)." })
  assert.equal(approvePlan({ v: 1, text: PLAN().replace(/- src\/ui\.js.*\n- tests.*\n/, "") }).mode, "quick")
  assert.equal(approvePlan({ v: 1, text: `**Mode:** refactor\n${PLAN()}` }).mode, "refactor")
  // a mode that builds nothing is never the build mode
  assert.equal(approvePlan({ v: 1, text: `Mode: review\n${PLAN()}` }).mode, "marathon")
})

test("HXT-UX-07/08: findings by code: valid ones ranked with context, the dropped counted, nothing outside the project", () => {
  const dir = repo({ "a.js": "const a = 1\nconst b = 2\neval(input)\nconst c = 3\n" })
  writeFileSync(join(dir, "a.js"), "const a = 1\nconst b = 2\neval(input)\nconst c = 4\n")
  const text = ["- [low] a.js:4: c changed; evidence: line 4; fix: none", "- [critical] a.js:3: eval of input; evidence: eval(input); fix: parse", "- [high] a.js:99: no such line", "- [high] ../outside.js:1: outside", "- [medium] missing.js:1: no such file"].join("\n")
  const r = findingsOf(dir, text)
  assert.equal(r.total, 5)
  assert.equal(r.dropped, 3)
  assert.deepEqual(r.findings.map((f) => `${f.severity}:${f.line}`), ["critical:3", "low:4"])
  assert.equal(r.findings[1].context.kind, "hunk")
  assert.match(r.findings[1].context.text, /\+const c = 4/)
  assert.equal(r.findings[0].context.kind, "hunk")
  // a Review lead's answer is stored; another mode's isn't
  const home = tmp("home")
  const agent = { id: "a", session: { id: "s2", header: { cwd: dir } } }
  for (const [mode, expected] of [["review", 2], ["quick", undefined]]) {
    const rec = uxRecorder({ home, env: {}, mode: () => mode })
    rec.stream({ agent, frame: { type: "chunk", chunk: { type: "text-delta", text } } })
    assert.equal(rec.stopping({ agent, turn: 1 })?.findings?.findings.length, expected)
  }
})

test("HXT-UX-09: diff comments: one message with path:line and the line's text; at most 50", () => {
  const m = diffCommentsMessage([{ path: "src/a.js", line: 12, code: "  return x", text: "Guard null" }, { path: "src/b.js", line: 3, text: "  " }])
  assert.equal(m, "Comments on the changes:\n- src/a.js:12 (`return x`): Guard null")
  assert.throws(() => diffCommentsMessage([]), UxError)
  assert.throws(() => diffCommentsMessage(Array.from({ length: 51 }, (_, i) => ({ path: "a", line: i, text: "x" }))), /At most 50/)
  assert.deepEqual(diffLineNumbers("diff --git a/x b/x\n@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d\n"), [undefined, undefined, 1, undefined, 2, 3, undefined])
})

test("HXT-UX-10/11/12: Rewind: timeline, an exact preview, restore keeps what it replaced, fork points, foreign refs refused", async () => {
  const dir = repo({ "f.txt": "one\n" })
  const start = Date.now() - 60_000
  const events = [
    { type: "turn/start", seq: 10, time: start + 1000, turn: 1 },
    { type: "user/message", seq: 11, time: start + 1001, text: "make it two" },
    { type: "turn/start", seq: 20, time: start + 30_000, turn: 2 },
    { type: "user/message", seq: 21, time: start + 30_001, text: "make it three" },
  ]
  const cp = await checkpoint(dir, "sess-1", "before step 1")
  writeFileSync(join(dir, "f.txt"), "two\n")
  const handler = rewindHandler(async (id) => (id === "sess-1" ? dir : undefined), async () => start)
  const timeline = await handler(post(REWIND_ROUTE, { action: "timeline", session: "sess-1", events }))
  assert.deepEqual(timeline.items.map((i) => i.kind), ["checkpoint", "turn", "turn"])
  const turn1 = timeline.items.find((i) => i.n === 1)
  assert.equal(turn1.forkAt, 19)
  assert.equal(timeline.items.find((i) => i.n === 2).forkAt, null)
  const preview = await handler(post(REWIND_ROUTE, { action: "preview", session: "sess-1", ref: cp.ref }))
  assert.deepEqual(preview.files.map((f) => f.path), ["f.txt"])
  const restored = await handler(post(REWIND_ROUTE, { action: "restore", session: "sess-1", ref: cp.ref }))
  assert.equal(restored.changed, 1)
  assert.equal(readFileSync(join(dir, "f.txt"), "utf8"), "one\n")
  assert.ok((await listCheckpoints(dir)).some((c) => c.ref === restored.kept && c.kind === "undone"), "what the rewind replaced is kept")
  await assert.rejects(handler(post(REWIND_ROUTE, { action: "restore", session: "sess-1", ref: "refs/heads/main" })), /isn't one of this session's/)
  await assert.rejects(handler(post(REWIND_ROUTE, { action: "timeline", session: "other" })), /isn't known/)
  // pure parts
  const turns = turnsFromEvents(events)
  assert.deepEqual(turns.map((t) => [t.n, t.seq, t.text]), [[1, 10, "make it two"], [2, 20, "make it three"]])
  assert.equal(forkPoint(turns, 1), 19)
  assert.equal(forkPoint(turns, 2), undefined)
  assert.equal(checkpointBefore([{ ref: "r", at: new Date(start + 2000).toISOString() }], turns, 1).ref, "r")
  assert.equal(rewindTimeline([], turns)[0].n, 2)
})

test("HXT-UX-13: the features payload: every 3.0 switch, state, who set it, saveable, this week's activations", () => {
  const home = tmp("home")
  const cwd = tmp("proj")
  const rec = uxRecorder({ home, env: { KRIYA_RUN_RECORD: "on" }, mode: () => undefined })
  rec.created({ agent: { id: "a", session: { id: "s9", header: { cwd } } } })
  const env = { KRIYA_STEER: "on", KRIYA_SIDE: "on", KRIYA_SWITCHES_SET: "steer", KRIYA_V3_OFFER: "side", KRIYA_RUN_RECORD: "on" }
  const page = featuresPage({ env, home })
  const row = (name) => page.switches.find((s) => s.switch === name)
  assert.equal(row("steer").state, "on")
  assert.equal(row("steer").setBy, "you")
  assert.equal(row("steer").activations, 1)
  assert.equal(row("side").setBy, "Kriya's offer")
  assert.equal(row("side").saveable, true)
  assert.equal(row("hooks").saveable, false)
  assert.equal(row("automations").state, "off")
  assert.equal(page.switches.length, HARNESS3_SWITCHES.length)
})

test("HXT-UX-14: only HXD-20's switches can be saved; a saved value applies at the next start, never over the person's flag", async () => {
  assert.deepEqual(SAVED_SWITCHES, ["repo-tools", "provider-tools", "side", "agents", "commands", "diagnostics", "context-engine", "tool-search", "local-memory", "recall", "activity-ui", "compact-controls", "inline-ui"])
  const home = tmp("home")
  for (const name of ["automations", "hooks", "route-policy", "steer", "repo-tools"]) assert.throws(() => saveFeature(name, true, home), UxError, name)
  saveFeature("side", true, home)
  saveFeature("recall", false, home)
  const saved = savedSwitches(join(home, "switches.json"))
  assert.deepEqual(saved, { side: true, recall: false })
  const env = {}
  switchEnv([], env, saved)
  assert.equal(env.KRIYA_SIDE, "on")
  assert.equal(env.KRIYA_RECALL, "off")
  const flagged = {}
  switchEnv(["--no-side"], flagged, saved)
  assert.equal(flagged.KRIYA_SIDE, "off")
  // the route
  const routes = uxRoutes({ home, env: {} })
  const refused = await routes[ROUTES.features](post(ROUTES.features, { switch: "hooks", on: true }))
  assert.equal(refused.status, 400)
  const ok = await (await routes[ROUTES.features](post(ROUTES.features, { switch: "agents", on: true }))).json()
  assert.equal(ok.saved.agents, true)
  assert.match(ok.note, /next time/)
})

test("HXT-UX-15: kriya acp --work: a missing or unknown mode refused; other options still refused", () => {
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "acp", ...args], { encoding: "utf8", env: { ...process.env, KRIYA_HOME: tmp("home") }, timeout: 30_000 })
  const missing = run("--work")
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /--work needs a work mode/)
  const unknown = run("--work", "nonsense")
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /--work takes one of/)
  const other = run("--bogus")
  assert.equal(other.status, 1)
  assert.match(other.stderr, /takes no options but --help and --work <mode>/)
  const help = run("--help")
  assert.equal(help.status, 0)
  assert.match(help.stdout, /kriya acp --work <mode>/)
})

test("HXT-UX-16: notifications carry a count only, opt-in per computer; the interface plugin adds none", () => {
  const mission = readFileSync(join(ROOT, "plugins", "mission", "client.js"), "utf8")
  const calls = [...mission.matchAll(/new Notification\(([^)]*\))/g)].map((m) => m[1])
  assert.equal(calls.length, 1)
  assert.match(calls[0], /body: `\$\{n - seenAttention\} item\$\{[^}]+\} waiting for you\.`/)
  assert.match(mission, /localStorage\.getItem\(NOTIFY_KEY\) === "on"/)
  assert.doesNotMatch(readFileSync(join(ROOT, "plugins", "ux", "client.js"), "utf8"), /Notification/)
})

test("HXT-SIL-steer: steer on → one engine event per session in the run record; the route answers", async () => {
  const home = tmp("home")
  const cwd = tmp("proj")
  const rec = uxRecorder({ home, env: { KRIYA_RUN_RECORD: "on" }, mode: () => undefined })
  const agent = { id: "a", session: { id: "s3", header: { cwd } } }
  rec.created({ agent })
  rec.created({ agent })
  const events = readRecord(recordFile(cwd, "s3", home)).filter((e) => e.kind === "engine")
  assert.deepEqual(events.map((e) => e.engine), ["steer"])
  const routes = uxRoutes({ home, env: {} })
  const body = await (await routes[ROUTES.ux](get(`${ROUTES.ux}?session=s3`))).json()
  assert.deepEqual(body.plans, [])
  assert.equal(body.findings, null)
  assert.equal((await routes[ROUTES.ux](get(ROUTES.ux))).status, 400)
})
