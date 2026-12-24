import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { campaignsRoute, ROUTE } from "../plugins/campaigns/index.js"
import { missionRoute } from "../plugins/mission/index.js"
import { activityDir } from "../src/activity-ledger.js"
import { campaignsDir, createCampaign, readCampaign, REASONS } from "../src/campaigns.js"
import { begin, ON, phases, repo } from "./fixtures/hx/campaign.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-41o, H4-41p: the Campaigns page drawn with a stand-in for React, and its route.

const awake = { state: () => ({ mode: "on", floor: 20, held: false, working: [], why: "Nothing is running.", plugged: null, percent: null, how: "caffeinate", limits: ["The screen may still go dark."] }), look() {} }
const route = (home, more = {}) => campaignsRoute({ home, env: ON, awake, ...more })
const ask = async (r, body, query = "") => {
  const response = await r(new Request(`http://127.0.0.1${ROUTE}${query}`, body && { method: "POST", body: JSON.stringify(body) }))
  return { status: response.status, ...(await response.json()) }
}

/** The page's module on a stand-in for React; every width is `width` */
function client({ width = 700, state = (v) => v } = {}) {
  const react = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (v) => [state(v === 0 ? width : typeof v === "function" ? v() : v), () => {}],
    useMemo: (f) => f(),
    useCallback: (f) => f,
    useRef: (current) => ({ current }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useSyncExternalStore: (_subscribe, get) => get(),
  }
  let made
  const window = { __ModuleLoader__: { load: (m) => (made = m.factory((id) => (id === "react" ? react : assert.fail(id)))) } }
  new Function("window", "localStorage", readFileSync(join(ROOT, "plugins", "campaigns", "client.js"), "utf8"))(window, { getItem: () => null })
  return made
}
function draw(node, out = { text: [], nodes: [] }) {
  if (Array.isArray(node)) node.forEach((n) => draw(n, out))
  else if (typeof node === "string" || typeof node === "number") out.text.push(String(node))
  else if (node && typeof node === "object") {
    const keys = node.children.filter((c) => c?.props?.key !== undefined).map((c) => String(c.props.key))
    assert.equal(new Set(keys).size, keys.length, `two share a key: ${keys.filter((k, i) => keys.indexOf(k) !== i).slice(0, 3)}`)
    if (typeof node.type === "function") draw(node.type({ ...node.props, children: node.children.length ? node.children : node.props.children }), out)
    else out.nodes.push(node), draw(node.children.length ? node.children : node.props.children, out)
  }
  return out
}
const said = (type, props) => {
  const out = draw({ type, props, children: [] })
  const text = out.text.join(" ")
  assert.doesNotMatch(text, /undefined|NaN|\[object|\bnull\b/)
  for (const n of out.nodes.filter((x) => x.type === "button")) assert.ok(draw(n).text.join("").trim() || n.props["aria-label"], "a button without a name")
  return { ...out, text }
}
/** A started campaign whose phases stand as `states` say */
async function standing(home, states, more = {}) {
  const c = await begin(home, repo({ "a/x": "", "b/x": "" }), states.map((s, i) => ({ files: [`f${i}`], ...(i > 1 && { after: ["1"] }) })))
  const file = join(campaignsDir(home), `${c.id}.json`)
  const s = JSON.parse(readFileSync(file, "utf8"))
  states.forEach((x, i) => Object.assign(s.phases[i], x))
  writeFileSync(file, JSON.stringify(Object.assign(s, more)))
  return s.id
}
const HASH = "a".repeat(64)

test("H4-41o: from a text to a started plan, through the route alone; what's wrong is said as a sentence", async () => {
  const home = freshHome()
  const root = repo()
  const poked = []
  const r = route(home, { poke: () => poked.push(1) })
  const { id } = await ask(r, { action: "create", project: root, text: "# T\n\n## Phase 1: A\nFiles: a.js\nDo a.\n\n## Phase 2: B\nFiles: b.js\nDo b." })
  let { one, campaigns } = await ask(r, null, `?id=${id}`)
  assert.equal(campaigns.length, 1)
  assert.deepEqual([one.status, one.plan.widest, one.phases.length], ["draft", 2, 2])
  const again = one.phases.map((p) => ({ ...p, after: p.id === "p2" ? ["1"] : [] }))
  await ask(r, { action: "save", id, phases: client().asSent(one.phases).map((p, i) => ({ ...p, after: again[i].after })) })
  one = (await ask(r, null, `?id=${id}`)).one
  assert.equal(one.plan.widest, 1)
  assert.equal((await ask(r, { action: "ready", id })).ready.some((x) => x.stop), false)
  assert.equal((await ask(r, { action: "start", id })).started, id)
  assert.ok(poked.length >= 2)
  assert.equal(readCampaign(id, home).status, "running")
  for (const [body, error] of [[{ action: "nope" }, /Unknown action/], [{ action: "constructor" }, /Unknown action/], [{ action: "start", id }, /has started/], [{ action: "pause", id: "../../x" }, /no campaign/], [{ action: "accept", id, phase: "p1", hash: HASH }, /isn't waiting/], [{ action: "create", project: "/", text: "x" }, /too wide|isn't a git/]]) {
    const out = await ask(r, body)
    assert.equal(out.status, 400, JSON.stringify(body))
    assert.match(out.error, error)
  }
  // Nothing of a plan is on the list the sidebar asks for: only names, states and counts
  assert.ok(!JSON.stringify(campaigns).includes("Do a."))
})

test("H4-41o: every reason a phase waits for has its words and a way on, and each state draws whole", async () => {
  const c = client()
  assert.deepEqual(Object.keys(c.REASON).sort(), [...REASONS].sort())
  for (const reason of REASONS) {
    const home = freshHome()
    const id = await standing(home, [{ state: "done", ended: 2, started: 1, runs: [{ n: 1, at: 1, end: 60_000, how: "done", launched: true }], result: { commit: "b".repeat(40), files: ["f0"], check: { command: "node check.js", ms: 900 } } }, { state: "needs", reason, since: 1, detail: "what was said", patch: { hash: HASH, files: ["f1"], bytes: 9 }, runs: [{ n: 1, at: 1, end: 9, how: reason, launched: true }], ...(reason === "money" && { micro: 5_000_000 }), ...(reason === "tokens" && { tokens: 5000 }), ...(reason === "yours" && { mine: true }) }, { state: "running", step: "checking", runs: [{ n: 1, at: Date.now() - 5000 }] }, { state: "skipped" }])
    const data = await ask(route(home), null, `?id=${id}`)
    const { text, nodes } = said(c.Campaign, { c: data.one, data })
    assert.ok(text.includes(c.REASON[reason][1]), reason)
    assert.match(text, reason === "yours" ? /It is done/ : /Try again/)
    assert.match(text, /Skip this phase/)
    // Joining something unread isn't offered: first the change, then the word
    if (["outside", "unchecked", "review"].includes(reason)) assert.ok(/Look at the change/.test(text) && !/Accept this change|Join this change/.test(text))
    assert.ok(nodes.some((n) => /kh-ca-node needs/.test(n.props.className ?? "")))
    const list = said(c.Overview, { data, projects: [] })
    assert.match(list.text, /Needs you/)
    assert.match(list.text, /1 of 4 phases done, 1 running, 1 waiting for you, 1 skipped/)
  }
})

test("H4-41o: Open beside a waiting phase opens that phase, not the first one that waits", async () => {
  const c = client()
  const home = freshHome()
  const id = await standing(home, [{ state: "needs", reason: "nothing", detail: "" }, { state: "needs", reason: "outside", detail: "x" }])
  const data = await ask(route(home), null, `?id=${id}`)
  const rows = said(c.Overview, { data, projects: [] }).nodes.filter((n) => n.type === "button" && /: Phase \d/.test(n.props["aria-label"] ?? ""))
  assert.equal(rows.length, 2)
  rows[1].props.onClick()
  assert.ok(said(c.Campaign, { c: data.one, data }).nodes.some((n) => n.props["aria-label"] === "Phase 2"))
  rows[0].props.onClick()
  assert.ok(said(c.Campaign, { c: data.one, data }).nodes.some((n) => n.props["aria-label"] === "Phase 1"))
})

test("H4-41o: drafts, plans being written, ended and empty ones, damaged records and a blocked runner each say what they are", async () => {
  const home = freshHome()
  const root = repo()
  const c = client()
  const empty = await ask(route(home))
  assert.match(said(c.Overview, { data: empty, projects: [] }).text, /No campaigns yet/)
  const draft = createCampaign({ project: root, title: "Draft", phases: phases({ files: ["a"] }, { files: ["b"] }) }, home)
  let data = await ask(route(home), null, `?id=${draft.id}`)
  assert.match(said(c.Campaign, { c: data.one, data }).text, /Before you start.*2 at once/s)
  const goal = createCampaign({ project: root, goalOnly: "Accounts for everyone" }, home)
  data = await ask(route(home), null, `?id=${goal.id}`)
  assert.match(said(c.Campaign, { c: data.one, data }).text, /writing the plan.*Accounts for everyone/s)
  const id = await standing(home, [{ state: "done", result: { said: "nothing to change" } }], { status: "finished", ended: Date.now(), final: { command: "npm test", ok: false, output: "2 failed" }, branch: { name: "kriya/campaign-x", commit: "b".repeat(40) } })
  data = await ask(route(home), null, `?id=${id}`)
  assert.match(said(c.Campaign, { c: data.one, data }).text, /check fails on the finished branch.*2 failed.*Ready to merge.*nothing was pushed/s)
  mkdirSync(campaignsDir(home), { recursive: true })
  writeFileSync(join(campaignsDir(home), "cbadbad.json"), "{")
  data = await ask(route(home, { env: { ...ON, KRIYA_AUTOMATIONS: "off" } }))
  const { text } = said(c.Overview, { data, projects: [] })
  assert.match(text, /don't run here now/)
  assert.match(text, /cbadbad is damaged/)
  assert.match(text, /Put it aside/)
})

test("H4-41p: the plan is drawn inside any width: nothing overlaps, every wait has its line", () => {
  const { place } = client()
  const stages = [["p1"], ["p2", "p3", "p4", "p5", "p6"], ["p7"], ["p8", "p9"]]
  const edges = [["p1", "p2"], ["p2", "p7"], ["p7", "p8"], ["p1", "p9"], ["p6", "p9"]].map(([from, to]) => ({ from, to }))
  for (const width of [240, 296, 328, 480, 700, 1040]) {
    const { at, paths, bands, height } = place(stages, edges, width)
    const boxes = Object.values(at)
    for (const b of boxes) assert.ok(b.x >= 0 && b.x + b.w <= width + 0.01 && b.y + b.h <= height && b.w >= 110 && b.h >= 44, `${width}: ${JSON.stringify(b)}`)
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y || b.y + b.h <= a.y, `${width}: two phases overlap`)
    for (const b of bands) assert.ok(b.x >= 0 && b.x + b.w <= width + 0.01)
    assert.equal(paths.length, edges.length)
    for (const p of paths) assert.doesNotMatch(p.d, /NaN|undefined/)
    // Cards in several rows: a line ends at their frame, never behind the cards above
    if (bands[0].h > 200) for (const id of ["p2", "p6"]) assert.deepEqual([at[id].top, at[id].foot], [bands[0].y, bands[0].y + bands[0].h])
  }
})

test("H4-41p: money is said as it is known, never added up across kinds; time and state in words", () => {
  const { spent, statusOf } = client()
  const none = { requests: 0, reported: 0, estimated: 0, reportedOf: 0, estimatedOf: 0, unpricedOf: 0, localOf: 0 }
  assert.deepEqual(spent(null), ["Not counted"])
  assert.deepEqual(spent(none), ["Nothing yet"])
  assert.deepEqual(spent({ ...none, requests: 5, reported: 1_200_000, reportedOf: 2, estimated: 300_000, estimatedOf: 2, unpricedOf: 1 }), ["$1.20", "about $0.30 estimated", "1 without a price"])
  assert.deepEqual(spent({ ...none, requests: 5, unpricedOf: 5 }), ["No price known"])
  assert.deepEqual(spent({ ...none, requests: 5, localOf: 5 }), ["On this computer"])
  assert.deepEqual(statusOf({ status: "running", phases: [{ state: "needs" }, { state: "waiting" }] }), ["wait", "Waiting for you"])
  assert.deepEqual(statusOf({ status: "running", phases: [{ state: "needs" }, { state: "running" }] }), ["run", "Running"])
})

test("H4-41p: a notification only after the person's yes, once for each new thing, without a name", () => {
  const shown = []
  const make = (on) => {
    class Notification { static permission = "granted"; constructor(title, o) { shown.push(o.body) } }
    let made
    new Function("window", "localStorage", "Notification", readFileSync(join(ROOT, "plugins", "campaigns", "client.js"), "utf8"))({ __ModuleLoader__: { load: (m) => (made = m.factory(() => ({ createElement() {} }))) } }, { getItem: () => (on ? "on" : null) }, Notification)
    return made.notify
  }
  const c = (attention, status = "running") => ({ campaigns: [{ id: "c1", title: "Secret plan", attention, status }] })
  for (const on of [false, true]) {
    const notify = make(on)
    for (const x of [c(1), c(1), c(2), c(2), c(1), c(0, "finished"), c(0, "finished")]) notify(x)
  }
  assert.deepEqual(shown, ["1 phase waiting for you.", "1 campaign finished."])
})

test("H4-41q: what each phase used is on its phase and its campaign, and the Run board says how many wait", async () => {
  const home = freshHome()
  const id = await standing(home, [{ state: "done", result: { said: "read; its report wasn't checked" } }, { state: "needs", reason: "check", detail: "" }])
  mkdirSync(activityDir(home), { recursive: true })
  const t = Date.now()
  const line = (n, phase, more) => `\n${JSON.stringify({ v: 1, t, z: 0, kind: "request", id: `gen${n}`, session: `s${n}`, turn: 1, project: "p", name: "n", mode: "build", role: "phase", where: "own", model: "OpenRouter · a/b", input: 1000, output: 100, phase, ...more })}\n${JSON.stringify({ v: 1, t, z: 0, kind: "answer", id: `gen${n}`, where: "own", model: "OpenRouter · a/b", cost: 40_000 })}\n`
  writeFileSync(join(activityDir(home), `${new Date(t).toISOString().slice(0, 7)}.jsonl`), line(1, `${id}/p1`) + line(2, `${id}/p2`) + line(3, `${id}/p2`) + line(4, "c999999/p1"))
  const { one, campaigns } = await ask(route(home), null, `?id=${id}`)
  assert.deepEqual(one.phases.map((p) => p.use.requests), [1, 2])
  assert.equal(one.use.requests, 3)
  assert.equal(campaigns[0].use.tokens, one.use.tokens)
  assert.ok(one.use.tokens >= 3300)
  assert.equal((await ask(route(home, { env: { ...ON, KRIYA_RUN_RECORD: "off" } }), null, `?id=${id}`)).one.use, null)

  const board = { view: () => [], queue: { next: () => null, list: () => [] } }
  const mission = async (env) => (await missionRoute({ home, env, board, projects: () => [] })(new Request("http://127.0.0.1/api/kriya.mission"))).json()
  assert.equal((await mission(ON)).campaigns, 1)
  assert.equal((await mission({ ...ON, KRIYA_AUTOMATIONS: "off" })).campaigns, 0)
})
