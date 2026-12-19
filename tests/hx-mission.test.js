import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createContext, runInContext } from "node:vm"

import { missionBoard, missionRoute, projectsOf } from "../plugins/mission/index.js"
import { attention, canStart, checkTask, clampMax, remember, slotsUsed, stateOf, summary, taskQueue } from "../src/mission.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"
import { switchedRun } from "./fixtures/hx/silent.js"

// Harness 3.0 HX9: Mission Control (AGENTS_AND_PARALLELISM.md §6, UX_SPEC §6). Pure rules, the
// board fed by stand-in DSH events, and two real scripted sessions in two projects for isolation.

const agent = (session, cwd, id = `a-${session}`) => ({ id, session: { id: session, header: { cwd } }, options: { model: "balanced" } })

test("HXT-MC-02: the cap: 3 by default (1–6); a local model is one slot for every session on it; the queue is ordered and claimed once", () => {
  assert.equal(clampMax(undefined), 3)
  assert.equal(clampMax(7), 3)
  assert.equal(clampMax(6), 6)
  const run = (local = null) => ({ state: "running", local })
  assert.equal(slotsUsed([run(), run(), run("ollama"), run("ollama"), { state: "idle" }]), 3)
  assert.equal(canStart([run(), run(), run("ollama")], 3), false)
  assert.equal(canStart([run(), run(), run("ollama")], 3, "ollama"), true, "another session on the same local model shares its slot")
  assert.equal(canStart([run(), { state: "waiting for approval" }], 3), true)
  const q = taskQueue()
  const a = q.add({ prompt: "a", workspaceId: "w" })
  q.add({ prompt: "b", workspaceId: "w" })
  assert.equal(q.next(false), null)
  assert.equal(q.next(true).id, a.id)
  assert.equal(q.claim(a.id).prompt, "a")
  assert.equal(q.claim(a.id), null)
  for (let i = 0; i < 19; i++) q.add({ prompt: "x", workspaceId: "w" })
  assert.throws(() => q.add({ prompt: "y", workspaceId: "w" }), /already queued/)
})

test("HXT-MC-03: attention: approvals and questions from DSH's session feed, oldest first; states from status and the code's verdict", () => {
  let t = 1000
  const board = missionBoard({ now: () => t })
  const A = agent("sA", "/p/a")
  const B = agent("sB", "/p/b")
  board.created({ agent: A })
  board.created({ agent: B })
  board.event({ id: "sB" }, { type: "approval/asked" })
  t = 2000
  board.event({ id: "sA" }, { type: "question/asked" })
  const cards = board.view()
  assert.deepEqual(attention(cards).map((x) => [x.session, x.kind]), [["sB", "approval"], ["sA", "question"]])
  board.event({ id: "sB" }, { type: "approval/decided" })
  assert.deepEqual(attention(board.view()).map((x) => x.session), ["sA"])
  assert.equal(stateOf({ status: "running" }), "running")
  assert.equal(stateOf({ status: "idle", verdict: "pass" }), "verified")
  assert.equal(stateOf({ status: "idle", verdict: "blocked" }), "failed")
  assert.equal(stateOf({ status: "aborted" }), "stopped")
  assert.equal(summary(board.view(), 3, { rpm: 54 }).pacing, "pacing: 54 req/min")
})

test("HXT-MC-04: bounded: cards, maps and the queue never grow without limit", () => {
  const m = new Map()
  for (let i = 0; i < 500; i++) remember(m, `k${i}`, i)
  assert.equal(m.size, 200)
  assert.ok(!m.has("k0") && m.has("k499"))
  const board = missionBoard()
  for (let i = 0; i < 400; i++) board.created({ agent: agent(`s${i}`, "/p") })
  assert.ok(board.cards.size <= 200)
})

test("HXT-MC-05: the route: a task starts when a slot is free, else queues; projects, modes and settings are checked", async () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-mc-"))
  const board = missionBoard()
  const projects = () => [{ id: "w1", title: "alpha", directory: "/p/a" }]
  const route = missionRoute({ board, projects, env: { KRIYA_WORK_MODES: "on" }, home })
  const post = async (body) => (await route(new Request("http://x/api/kriya.mission", { method: "POST", body: JSON.stringify(body) }))).json()
  assert.deepEqual((await post({ action: "task", workspaceId: "w1", prompt: "fix it" })).start, { workspaceId: "w1", project: "alpha", mode: "auto", prompt: "fix it" })
  assert.match((await post({ action: "task", workspaceId: "nope", prompt: "x" })).error, /Pick a project/)
  assert.match((await post({ action: "task", workspaceId: "w1", mode: "ship-it", prompt: "x" })).error, /isn't a mode/)
  const fresh = missionBoard()
  const leads = ["s1", "s2", "s3"].map((s) => agent(s, "/p/a"))
  for (const l of leads) fresh.created({ agent: l })
  for (const l of leads) fresh.status({ agent: l, status: "running" })
  const full = missionRoute({ board: fresh, projects, env: {}, home })
  const queued = await (await full(new Request("http://x/", { method: "POST", body: JSON.stringify({ action: "task", workspaceId: "w1", prompt: "later" }) }))).json()
  assert.equal(queued.note, "Queued: starts when one finishes.")
  const view = await (await full(new Request("http://x/"))).json()
  assert.equal(view.summary.text, "Running 3 of 3")
  assert.equal(view.next, null)
  fresh.status({ agent: leads[0], status: "idle" })
  const after = await (await full(new Request("http://x/"))).json()
  assert.equal(after.next.id, queued.queued)
  assert.equal((await (await full(new Request("http://x/", { method: "POST", body: JSON.stringify({ action: "claim", id: queued.queued }) }))).json()).start.prompt, "later")
  assert.equal((await post({ action: "settings", maxSessions: 9 })).error !== undefined, true)
  assert.equal((await post({ action: "settings", maxSessions: 5, notifications: true })).settings.maxSessions, 5)
  assert.deepEqual(projectsOf({ list: () => [{ id: 1, title: "t", directory: "/d" }] }), [{ id: "1", title: "t", directory: "/d" }])
  assert.deepEqual(projectsOf({ list: () => { throw new Error("x") } }), [])
  assert.throws(() => checkTask({ workspaceId: "w1", prompt: "" }, projects()), /Write what/)
})

test("HXT-MC-06: no shared state: one session's events never change another's card; children get no card", () => {
  const board = missionBoard()
  const A = agent("sA", "/p/a")
  const B = agent("sB", "/p/b")
  board.created({ agent: A })
  board.created({ agent: B })
  const before = JSON.stringify(board.view().find((c) => c.session === "sA"))
  board.tool({ agent: B, name: "write" })
  board.usage("sB", { inputTokens: 100, outputTokens: 5 })
  board.event({ id: "sB" }, { type: "approval/asked" })
  board.status({ agent: B, status: "running" })
  const a = board.view().find((c) => c.session === "sA")
  assert.equal(JSON.stringify({ ...a, elapsed: 0 }), JSON.stringify({ ...JSON.parse(before), elapsed: 0 }))
  const child = agent("sChild", "/p/a", "child-1")
  board.created({ agent: child }, (x, lead) => x === child && lead === A)
  assert.ok(!board.cards.has("sChild"))
})

const snapshot = (dir) => {
  const out = {}
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      const s = statSync(p)
      if (s.isDirectory()) walk(p)
      else out[relative(dir, p)] = readFileSync(p, "utf8")
    }
  }
  walk(dir)
  return out
}

test("HXT-MC-01 / PT-MC-01 (real DSH): two sessions in two projects at once change nothing outside their own project", { timeout: 600_000 }, async () => {
  const a = folder({ "a.txt": "A\n" })
  const b = folder({ "b.txt": "B\n" })
  const before = { a: snapshot(a), b: snapshot(b) }
  const writer = (name) => (body) => {
    if (!body.tools?.length) return { content: "t" }
    if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "write", args: { file_path: `${name}-out.txt`, content: `${name}\n` } } }
    return { content: "Done." }
  }
  const env = { KRIYA_MISSION: "on", KRIYA_GOVERNOR: "on", KRIYA_RUN_RECORD: "on" }
  const [ra, rb] = await Promise.all([spikeRun({ chat: writer("a"), dir: a, env }), spikeRun({ chat: writer("b"), dir: b, env })])
  assert.equal(ra.run.code, 0, ra.run.stderr.slice(-600))
  assert.equal(rb.run.code, 0, rb.run.stderr.slice(-600))
  const after = { a: snapshot(a), b: snapshot(b) }
  const changed = (x, y) => Object.keys({ ...x, ...y }).filter((k) => x[k] !== y[k] && !k.startsWith(".git/"))
  assert.deepEqual(changed(before.a, after.a), ["a-out.txt"])
  assert.deepEqual(changed(before.b, after.b), ["b-out.txt"])
})

test("HXT-SIL-mission / HXT-SIL-governor: headless has no workspace registry (skip, with the reason); the governor says it has a relay", { timeout: 300_000 }, async () => {
  const { run, events } = await switchedRun("mission", { chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }), env: { KRIYA_GOVERNOR: "on" } })
  assert.equal(run.code, 0, run.stderr.slice(-600))
  assert.ok(events.some((e) => e.kind === "skip" && e.engine === "mission" && /workspace registry/.test(e.reason)), JSON.stringify(events))
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "governor"), JSON.stringify(events))
  const off = await switchedRun("mission", { chat: (body) => (body.tools?.length ? { content: "Done." } : { content: "t" }) })
  assert.ok(off.events.some((e) => e.kind === "skip" && e.engine === "mission"), JSON.stringify(off.events))
})

function loadMissionClient(boardData = null) {
  let loaded = null
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat().filter((c) => c !== null && c !== false && c !== undefined) })
  const react = {
    createElement: h,
    useCallback: (fn) => fn,
    useEffect: () => {},
    useState: (init) => [boardData !== undefined && init === null ? boardData : typeof init === "function" ? init() : init, () => {}],
  }
  const source = readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "..", "plugins", "mission", "client.js"), "utf8")
  const sandbox = {
    window: { __ModuleLoader__: { load: (m) => { loaded = m.factory((id) => (id === "react" ? react : null)) } } },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    Math,
    Number,
    String,
    Boolean,
    Date,
  }
  runInContext(source, createContext(sandbox))
  return loaded
}

const findNode = (node, pred) => {
  if (!node || typeof node !== "object") return null
  if (pred(node)) return node
  for (const child of node.children ?? []) {
    const hit = findNode(child, pred)
    if (hit) return hit
  }
  return null
}

test("HXR-35: Run board sidebar label, heading, and aria-label are distinct from Missions while PANEL_ID and route stay unchanged", () => {
  const registered = []
  const ctx = {
    slots: {
      inject: (_name, fn) => fn(),
      register: (meta, component) => registered.push({ meta, component }),
    },
    effect: () => {},
  }

  const idleClient = loadMissionClient(null)
  assert.equal(idleClient.LABEL, "Run board")
  assert.notEqual(idleClient.LABEL, "Missions")
  assert.notEqual(idleClient.LABEL, "Mission")
  assert.equal(idleClient.PANEL_ID, "kriya-mission")
  assert.equal(idleClient.API, "api/kriya.mission")

  idleClient.apply(ctx)
  const sidebar = registered.find((r) => r.meta.name === "sidebar.panellist")
  const main = registered.find((r) => r.meta.name === "main")
  assert.ok(sidebar && main)
  assert.equal(sidebar.meta.id, "kriya-mission")
  assert.equal(sidebar.meta.order, 5.6)
  assert.equal(sidebar.meta.label, "Run board")
  assert.equal(main.meta.key, "kriya-mission")

  const loadingHeading = findNode(idleClient.MissionPage(), (n) => n.type === "h1")
  assert.deepEqual(loadingHeading.children, ["Run board"])
  assert.equal(idleClient.MissionIcon({ size: 20 }).props["aria-label"], "Run board")

  const waitingClient = loadMissionClient({
    summary: { text: "Running 1 of 3", tokens: 1200, pacing: "pacing: 54 req/min", attention: 2, running: 1, max: 3 },
    attention: [{ session: "s1", project: "alpha", kind: "approval" }, { session: "s2", project: "beta", kind: "question" }],
    projects: [{ id: "w1", title: "alpha" }],
    modes: ["quick"],
    cards: [],
    queue: [],
    settings: { maxSessions: 3, notifications: false },
  })
  const loadedHeading = findNode(waitingClient.MissionPage(), (n) => n.type === "h1")
  assert.deepEqual(loadedHeading.children, ["Run board"])
  const waitingIcon = waitingClient.MissionIcon({ size: 20 })
  assert.equal(waitingIcon.props["aria-label"], "Run board, 2 waiting")
  assert.deepEqual(findNode(waitingIcon, (n) => n.props.className === "kh-mc-badge").children, ["2"])
})
