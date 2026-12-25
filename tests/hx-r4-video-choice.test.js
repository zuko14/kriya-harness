import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { _hub, syncServers } from "../plugins/my-mcp/index.js"
import { videoRoute, videoSessions } from "../plugins/video/index.js"
import { overLimit, tighter } from "../src/connector-spend.js"
import { updateServer } from "../src/my-mcp.js"
import { safeRealpath } from "../src/skill-switches.js"
import { adviceOn, capLine, homeOf, modeChoices, modelChoices, startsOn } from "../src/video-models.js"
import { bind, bindingOf } from "../src/video-session.js"
import { addProject, addStyle, confirmItem, one, videoDir } from "../src/video-store.js"
import { chosenWork, workNames } from "../src/work.js"
import { hub } from "./fixtures/video-dsh.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-43k to p (Harness 4.x Video, a new session): which model, way of working, connectors and limit a session gets, who
// checks it, and what is remembered. On stand-ins for DSH; the same on the real one: tests/hx-r4-video-run.test.js.

const FAKE = join(ROOT, "tests", "fixtures", "video-mcp.js")
const server = (id, more = {}) => ({ id, name: id, transport: "stdio", command: process.execPath, args: [FAKE, id], trust: "ask", scope: "video", ...more })
const MODES = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }
const tmp = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-choice-")))

/** DSH's model service with these: id → what it knows of it */
const llm = (known) => ({ listModels: async () => Object.keys(known).map((id) => ({ id, name: known[id].name ?? id })), resolveModelInfo: async (_p, id) => known[id] })
const MODELS = {
  balanced: { name: "Kriya Balanced", inputModalities: ["text"], context: { contextWindow: 1_000_000 }, reasoning: { efforts: [{ id: "high" }] } },
  "own-1": { name: "Seer", inputModalities: ["text", "image"], context: { contextWindow: 200_000 } },
  local: { name: "Small one", context: { contextWindow: 32_000 } },
}
const ENV = { PATH: "", KRIYA_OWN_MODEL_IDS: "own-1", ...MODES }

function route(home, env = ENV, known = MODELS) {
  const r = videoRoute({ sessions: { live: new Map() }, home, env, sync: async () => {}, status: () => [], look: () => null, llm: () => llm(known), defaults: () => ({ currentSelection: () => ({ provider: "kriya", model: "balanced" }) }) })
  return async (body) => {
    const a = await r.page(new Request("http://local/api/kriya.video", body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
    return { status: a.status, ...(await a.json()) }
  }
}
function desk(servers = []) {
  const home = freshHome()
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers }))
  const folder = tmp()
  mkdirSync(join(folder, "footage"))
  return { home, folder, project: addProject({ folder, name: "Kyoto" }, home) }
}

/** An agent of the stand-in with a log of its own, as DSH's sessions have one */
function logged(h, id, header) {
  const a = h.agent(id, header)
  const log = []
  Object.defineProperty(a.session, "seq", { get: () => log.length })
  Object.assign(a.session, { eventAt: (i) => log[i], append: (type, data) => void log.push({ type, data }), requestHeader: () => log.find((e) => e.type === "request")?.data, log })
  return a
}
/** Video's side of a session, on real connectors */
async function sessionsOn(servers) {
  const h = await hub(servers)
  const folder = tmp()
  mkdirSync(join(folder, "footage"))
  const agents = new Map()
  const sessions = videoSessions({ get: (n) => (n === "sessions" ? { get: (id) => agents.get(id)?.session } : undefined) }, { home: h.home, env: MODES })
  const start = async (id, header = {}) => {
    const a = logged(h, id, { cwd: folder, ...header })
    agents.set(id, a)
    await sessions.created({ agent: a })
    return a
  }
  return { ...h, folder, sessions, start, project: addProject({ folder }, h.home) }
}

test("H4-43k: what is said of a model is what DSH and the launcher know; what neither knows is said to be unknown", async () => {
  const [plan, own, local] = await modelChoices(llm(MODELS), ENV)
  assert.deepEqual([plan.home, plan.pictures, plan.window, plan.thinks], ["kriya", false, 1_000_000, true])
  assert.match(plan.advice, /never sees a frame/)
  assert.deepEqual([own.home, own.pictures, own.advice], ["own", true, undefined])
  assert.deepEqual([local.home, local.pictures], ["local", null], "it didn't say, so it isn't a no")
  assert.match(local.advice, /as far as Kriya knows.*not for a long edit/)
  assert.equal(homeOf("local-2"), "local")
  assert.equal(homeOf("mix", { KRIYA_CASCADE_PICK: "mix" }), "several")
  assert.equal(adviceOn({ pictures: true, home: "own" }), undefined)
  assert.equal((await modelChoices(llm({ balanced: {} }), { KRIYA_MODEL_IMAGES: "balanced" }))[0].pictures, true, "the launcher's own list")
  assert.equal(startsOn({ currentSelection: () => ({ provider: "kriya", model: "gone" }) }, [plan]), undefined)
  assert.equal(startsOn({ currentSelection: () => { throw new Error("not yet") } }, [plan]), undefined)
  const home = freshHome()
  assert.equal(capLine({ home, env: {} }), undefined, "no limit, no line")
  assert.match(capLine({ home, env: { KRIYA_DAILY_CAP_USD: "0.50" } }).text, /\$0(\.00)? of \$0\.50? today/)
  writeFileSync(join(home, "own-spend.json"), "{")
  assert.equal(capLine({ home, env: { KRIYA_DAILY_CAP_USD: "0.50" } }).used, true, "a count that can't be read stops the person's own models, and that is said")
})

test("H4-43l: a model, mode or connector that isn't offered here is refused by the server, and nothing is written", async () => {
  const d = desk([server("reel"), server("asleep", { enabled: false }), server("tickets", { scope: undefined })])
  const ask = route(d.home)
  const start = (more) => ask({ action: "session.start", project: d.project.id, title: "Cut", ...more })
  for (const [more, why] of [
    [{ model: "gpt-nobody" }, /isn't one Kriya offers here/],
    [{ model: { id: "balanced" } }, /isn't one Kriya offers here/],
    [{ mode: "yolo" }, /doesn't have that way of working/],
    [{ connectors: ["asleep"] }, /turned off/],
    [{ connectors: ["tickets"] }, /isn't in Video/],
    [{ connectors: "reel" }, /isn't in Video/],
    [{ connectors: ["reel"], limit: { calls: "many" } }, /./],
    [{ connectors: ["reel"], limit: { calls: -1 } }, /./],
  ]) {
    const r = await start(more)
    assert.equal(r.status, 400, JSON.stringify(more))
    assert.match(r.error, why)
  }
  const page = await ask()
  assert.deepEqual([page.sessions, page.projects[0].last], [[], undefined])
  assert.equal((await route(d.home, { PATH: "" })({ action: "session.start", project: d.project.id, mode: "boost" })).status, 400, "with work modes off there is none to choose")
  const ok = await start({ model: "own-1", mode: "boost", connectors: ["reel", "reel"], limit: { calls: "3" } })
  assert.equal(ok.status, 200, ok.error)
  const b = bindingOf(ok.session, d.home)
  assert.deepEqual([b.model, b.mode, b.connectors, b.limit], [{ id: "own-1", name: "Seer" }, { id: "boost", name: "Boost" }, ["reel"], { calls: 3 }])
})

test("H4-43m: a session and its helpers have the connectors chosen for it, also as others join; a damaged record gives none", async () => {
  const s = await sessionsOn([server("reel"), server("other")])
  try {
    const { session } = await bind({ project: s.project.id, connectors: ["reel"] }, s.home)
    const lead = await s.start(session)
    assert.deepEqual(lead.names().filter((n) => n.startsWith("mcp__")), ["mcp__reel__look", "mcp__reel__make"])
    assert.match(await lead.call("mcp__other__look"), /wasn't chosen for this session/)
    await assert.rejects(_hub.entries.get("other").made.get("mcp__other__look")().execute({}, { agent: lead }), /not one of the connectors chosen for this session/, "nor by the tool itself")
    const helper = await s.start("helper", { origin: "subagent", parentSession: session })
    assert.deepEqual(helper.names().filter((n) => n.startsWith("mcp__")), ["mcp__reel__look", "mcp__reel__make"])
    // One added later belongs to sessions that have all of Video's
    const all = await s.start((await bind({ project: s.project.id }, s.home)).session)
    writeFileSync(join(s.home, "mcp-servers.json"), JSON.stringify({ servers: [server("reel"), server("other"), server("late")] }))
    await syncServers()
    assert.ok(all.names().includes("mcp__late__look") && !lead.names().includes("mcp__late__look"))

    const broken = (await bind({ project: s.project.id, connectors: ["reel"] }, s.home)).session
    writeFileSync(join(videoDir(s.home), "sessions", `${broken}.json`), "{")
    assert.deepEqual((await s.start(broken)).names().filter((n) => n.startsWith("mcp__")), [])
    const odd = (await bind({ project: s.project.id }, s.home)).session
    writeFileSync(join(videoDir(s.home), "sessions", `${odd}.json`), JSON.stringify({ ...bindingOf(odd, s.home), connectors: "all" }))
    assert.ok(bindingOf(odd, s.home).damaged, "a list that is no list isn't read as no limit")
  } finally {
    s.stop()
  }
})

test("H4-43n: of two limits the tighter one holds, part for part, and a session can't raise either", async () => {
  assert.deepEqual(tighter({ calls: 5, micros: 2 }, { calls: 3 }), { calls: 3, micros: 2 })
  assert.deepEqual(tighter(undefined, { calls: 0 }), { calls: 0 })
  assert.equal(tighter(undefined, {}), undefined)
  const paid = { id: "p", name: "Paid", limit: { calls: 1 } }
  assert.match(overLimit({ ...paid, own: { calls: 1 } }, { calls: 1, micros: 0 }), /set when this session was started/)
  assert.match(overLimit(paid, { calls: 1, micros: 0 }), /The person can change it/)

  const s = await sessionsOn([server("paid", { spends: "coins", limit: { calls: 5 } })])
  try {
    const one = await s.start((await bind({ project: s.project.id, limit: { calls: 1 } }, s.home)).session)
    assert.match(await one.call("mcp__paid__make"), /ANSWER-OF-paid/)
    assert.equal(s.asked.length, 1, "and the person was asked first")
    assert.match(await one.call("mcp__paid__make"), /limit for paid is reached: 1 of at most 1 paid call/)
    // A looser one of its own doesn't widen the connector's
    updateServer("paid", { limit: { calls: 1 } }, s.home)
    const two = await s.start((await bind({ project: s.project.id, limit: { calls: 9 } }, s.home)).session)
    assert.match(await two.call("mcp__paid__make"), /ANSWER-OF-paid/)
    assert.match(await two.call("mcp__paid__make"), /at most 1 paid call/)
  } finally {
    s.stop()
  }
})

test("H4-43o: the last choice is kept on the project, its model and mode on the first style; a record that isn't one is damage", async () => {
  const d = desk([server("reel", { spends: "coins" })])
  const style = addStyle({ name: "Quiet", aspect: "16:9" }, { home: d.home })
  confirmItem("styles", style.id, { home: d.home })
  const ask = route(d.home)
  const start = async (more) => assert.equal((await ask({ action: "session.start", project: d.project.id, styles: [style.id], title: "Cut", ...more })).status, 200)
  await start({ model: "own-1", mode: "marathon", connectors: ["reel"], limit: { calls: 4 } })
  assert.deepEqual(one("projects", d.project.id, d.home).last, { model: "own-1", mode: "marathon", connectors: ["reel"], limit: { calls: 4 } })
  assert.deepEqual(one("styles", style.id, d.home).last, { model: "own-1", mode: "marathon" })
  await start({ model: "balanced", mode: "quick" })
  assert.deepEqual(one("projects", d.project.id, d.home).last, { model: "balanced", mode: "quick" }, "all of Video's again")
  await start({})
  assert.deepEqual(one("styles", style.id, d.home).last, { model: "balanced", mode: "quick" }, "no choice doesn't forget the last one")
  const file = join(videoDir(d.home), "projects.json")
  const kept = readFileSync(file, "utf8")
  assert.equal((await ask()).errors.projects, undefined)
  for (const bad of [{ model: 1 }, { connectors: "reel" }, { limit: { calls: -1 } }, [], "x"]) {
    const text = kept.replace(/"last":\s*\{[^}]*\}/, `"last": ${JSON.stringify(bad)}`)
    assert.notEqual(text, kept)
    writeFileSync(file, text)
    assert.ok((await ask()).errors.projects, JSON.stringify(bad))
  }
})

test("H4-43p: the ways of working are Kriya's own, each with a line for video; the model is put in once, for the first request", async () => {
  const modes = modeChoices(MODES)
  assert.deepEqual(modes.slice(0, 5).map((m) => m.id), ["auto", "quick", "boost", "marathon", "review"])
  assert.deepEqual(modes.map((m) => m.id).filter((id) => id !== "auto").sort(), [...workNames(MODES)].sort(), "all of them, once each")
  for (const m of modes) assert.ok(m.label && m.about, m.id)
  assert.match(modes.find((m) => m.id === "swarm").about, /footage usually isn't in it/)
  assert.ok(modes.find((m) => m.id === "review").reads)
  assert.deepEqual(modeChoices({}), [])

  const s = await sessionsOn([])
  try {
    const { session } = await bind({ project: s.project.id, model: { id: "own-1", name: "Seer" }, mode: { id: "boost", name: "Boost" } }, s.home)
    const a = await s.start(session)
    assert.equal(chosenWork(a), "boost")
    assert.deepEqual(a.session.log, [{ type: "model/selection", data: { provider: "kriya", model: "own-1" } }], "said where the picker reads it")
    const usual = { provider: "kriya", model: "balanced", reasoningEffort: "max", temperature: 1 }
    const send = (agent) => s.sessions.request({ agent }, async () => usual)
    assert.deepEqual(await send(a), { provider: "kriya", model: "own-1", temperature: 1 }, "without the effort meant for the other model")
    assert.equal((await s.sessions.assembled(a, async () => ({ sections: [], variables: { model: "balanced" } }))).variables.model, "own-1")
    // A helper picks its own model, as ever; so does a coding session
    const helper = await s.start("helper", { origin: "subagent", parentSession: session })
    assert.equal(await send(helper), usual)
    assert.deepEqual([chosenWork(helper), helper.session.log], [undefined, []], "nor is a way of working put on it")
    assert.equal(await send(logged(s, "coding")), usual)
    a.session.append("model/selection", { provider: "kriya", model: "balanced" })
    assert.equal(await send(a), usual, "what the person picks in the chat wins")
    const b = await s.start((await bind({ project: s.project.id, model: { id: "own-1", name: "Seer" } }, s.home)).session)
    b.session.append("request", { model: "own-1" })
    assert.equal(await send(b), usual, "after the first request DSH goes by the session's own log")
  } finally {
    s.stop()
  }
})
