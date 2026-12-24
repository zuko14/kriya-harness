import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { handlers } from "../plugins/mcp-servers/index.js"
import { _hub, apply as applyMcp, pingServer, serverStatus, syncServers, toolsOf } from "../plugins/my-mcp/index.js"
import { videoRoute } from "../plugins/video/index.js"
import { takeCall } from "../src/connector-spend.js"
import { addServer, CATALOG, MAX_SERVERS, officialOf, readServers, updateServer } from "../src/my-mcp.js"
import { BRIDGES, bridgeOf, CATEGORIES, findApp, GROUPS, hub, RECIPES, serverFor, spentBy, stateOf, STATES, TIERS } from "../src/video-bridges.js"
import { FORMATS } from "../src/video-store.js"
import { workNames } from "../src/work.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-43a to j (Harness 4.x Video, the connector hub): what is official and says so, what isn't and says that, how a
// connector is, and that looking at one never uses it. Real servers over stdio and HTTP on this machine; nothing leaves it.

const ON = { KRIYA_MCP_OAUTH: "on" }
const FAKE = join(ROOT, "tests", "fixtures", "video-mcp.js")
const server = (id, more = {}) => ({ id, name: id, transport: "stdio", command: process.execPath, args: [FAKE, id], trust: "ask", ...more })
const forVideo = CATALOG.filter((c) => c.domain === "video")
const nowhere = () => null
process.env.KRIYA_MCP_OAUTH = "on"
/** A catalogue entry as it is stored when the person adds it */
const added = (id) => addServer({ preset: id }, freshHome())[0]
const LEFT_OUT = /purchase|top_up|billing|checkout|api_key|execute_blender_code_for_cli/

/** Kriya's connector plugin with these servers, on a stand-in for DSH's registry that counts every tool call */
async function running(servers) {
  const home = freshHome()
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers }))
  const undo = []
  applyMcp({ logger: () => ({ warn() {} }), effect: (fn) => undo.push(fn()), get: () => undefined, tools: { register: () => () => {} } })
  await syncServers()
  return { home, stop: () => undo.forEach((d) => d?.()) }
}
const settled = async (home, id) => {
  for (let i = 0; i < 100; i++) {
    const s = serverStatus(home).find((x) => x.id === id)
    if (!["connecting", "waiting"].includes(s?.state)) return s
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(`${id} never settled`)
}
/** An address on this machine that answers everything the same way */
async function answers(status, headers = {}) {
  const s = createServer((_q, r) => r.writeHead(status, headers).end("{}"))
  await new Promise((done) => s.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${s.address().port}/mcp`, close: () => new Promise((done) => (s.closeAllConnections(), s.close(done))) }
}
const route = (home, env = ON, more = {}) => {
  const r = videoRoute({ sessions: { live: new Map() }, home, env: { PATH: "", ...env }, sync: async () => {}, status: () => [], look: nowhere, ...more })
  return async (body) => {
    const a = await r.page(new Request("http://local/api/kriya.video", body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
    return { status: a.status, ...(await a.json()) }
  }
}

test("H4-43a: every connector for video in the catalogue has a source, a day, a place, an exact pin, and says what it can spend", () => {
  assert.equal(forVideo.length, 17)
  for (const c of forVideo) {
    assert.ok(Object.hasOwn(CATEGORIES, c.category), `${c.id}: ${c.category}`)
    assert.match(c.source, /^https:\/\//, c.id)
    assert.match(c.checked, /^\d{4}-\d{2}-\d{2}$/, c.id)
    if (c.server.url) assert.ok(c.server.url.startsWith("https://"), c.id)
    else assert.match(c.server.args.join(" "), /@\d+\.\d+\.\d+$|@[0-9a-f]{40}#subdirectory=\w+ /, `${c.id} is pinned`)
    assert.ok(c.spends || c.id === "blender", `${c.id} says what it can spend`)
    for (const t of c.server.exclude ?? []) assert.match(t, LEFT_OUT, `${c.id} leaves out ${t}`)
  }
  // What buys, bills or hands out keys is nobody's but the person's
  assert.deepEqual(Object.fromEntries(forVideo.filter((c) => c.server.exclude).map((c) => [c.id, c.server.exclude.length])), { blender: 1, tella: 1, scriptivox: 5 })
  for (const c of CATALOG.filter((x) => x.domain === "media")) assert.equal(c.category, "assets", c.id)
  assert.equal(CATALOG.find((c) => c.id === "riverside"), undefined, "it says which programs may sign in, and Kriya isn't one")
  // Track E rule 8: neither is offered, by whatever way
  const offered = JSON.stringify([CATALOG, BRIDGES, RECIPES]).toLowerCase()
  assert.ok(!/remotion|gsap/.test(offered))
  for (const b of hub([])) for (const f of ["name", "about", "source", "checked"]) assert.ok(b[f], `${b.id} has no ${f}`)
})

test("H4-43b: one for video is Video's from every way in, always asks, and the coding page doesn't offer it", async () => {
  const home = freshHome()
  for (const c of forVideo) {
    // As `kriya mcp add <id>` and the page do it: neither says where it belongs
    const s = added(c.id)
    assert.deepEqual([s.scope, s.trust], ["video", "ask"], c.id)
  }
  const listed = JSON.stringify((await handlers({ home, sync: async () => {}, status: () => [] }).list()).presets)
  for (const c of forVideo) assert.ok(!listed.includes(`"${c.id}"`), `${c.id} is on the coding page`)
  assert.ok(listed.includes('"higgsfield"'), "what was there stays")
  delete process.env.KRIYA_MCP_OAUTH
  try {
    assert.throws(() => added("descript"), undefined, "the catalogue is behind its own switch")
  } finally {
    process.env.KRIYA_MCP_OAUTH = "on"
  }
})

test("H4-43c: only the exact address or program is called official; a name, a path beside it or one more argument isn't", () => {
  const [descript, blender] = [added("descript"), added("blender")]
  assert.equal(officialOf(descript)?.id, "descript")
  assert.deepEqual(bridgeOf(descript, nowhere), { id: "descript", tier: "official" })
  assert.deepEqual(bridgeOf(blender, nowhere), { id: "blender", tier: "official" })
  for (const url of ["https://api.descript.com/v2/mcp/x", "https://api.descript.com/v2/mcp?to=elsewhere", "https://api.descript.com.evil.example/v2/mcp", "http://api.descript.com/v2/mcp"])
    assert.equal(bridgeOf({ ...descript, url, preset: "descript" }, nowhere).tier, "custom", url)
  assert.equal(bridgeOf({ ...blender, args: [...blender.args, "--unsafe"] }, nowhere).tier, "custom")
  assert.equal(bridgeOf({ ...blender, args: blender.args.map((a) => a.replace("2cea8d56", "deadbeef")) }, nowhere).tier, "custom")
  // A community one keeps its place in the list and never gets more than "custom"
  assert.deepEqual(bridgeOf(server("premiere-pro"), nowhere), { id: "premiere-pro", tier: "custom" })
  for (const b of BRIDGES.filter((x) => x.tier === "community")) assert.match(`${TIERS[b.tier][0]} ${b.name}`, /^Unofficial .*, by /, `${b.id} says whose it is`)
})

test("H4-43d: one word for how a connector is, from what Kriya's own client met", async () => {
  const [locked, gone, busy, shut] = [await answers(401), await answers(404), await answers(503), await answers(200)]
  await shut.close()
  const all = [server("fine"), server("absent", { command: "kriya-no-such-program", args: [] }), server("dies", { args: ["-e", "process.exit(3)"] }), server("asleep", { enabled: false }), ...[["locked", locked], ["gone", gone], ["busy", busy], ["shut", shut]].map(([id, a]) => ({ id, name: id, transport: "http", url: a.url, trust: "ask" }))].map((s) => ({ ...s, scope: "video" }))
  const h = await running(all)
  try {
    const is = async (id) => stateOf(readServers(h.home).find((s) => s.id === id), id === "asleep" ? {} : await settled(h.home, id))
    assert.equal(await is("fine"), "ready")
    assert.equal(await is("absent"), "no-app")
    assert.equal(await is("dies"), "error")
    assert.equal(await is("asleep"), "off")
    assert.equal(await is("locked"), "sign-in")
    assert.equal(await is("gone"), "error", "something answers there, and it is no MCP server")
    assert.equal(await is("busy"), "unreachable")
    assert.equal(await is("shut"), "no-app", "a program of this computer that isn't running")
  } finally {
    h.stop()
    await Promise.all([locked, gone, busy].map((x) => x.close()))
  }
  const up = { state: "connected" }
  const on = server("x", { enabled: true })
  assert.equal(stateOf(on, up, { app: { there: false } }), "no-app")
  assert.equal(stateOf(on, up, { spent: { over: true } }), "over")
  assert.equal(stateOf(on, { state: "needs-key" }), "sign-in")
  assert.equal(stateOf(on, { ...up, pinged: { at: 1, error: "It didn't answer within 20 s." } }), "error", "a test that failed counts until it answers again")
  assert.deepEqual(Object.keys(STATES).sort(), ["connecting", "error", "no-app", "off", "over", "ready", "sign-in", "unreachable"])
})

test("H4-43e: a test asks for the list of tools and calls none; what was down is opened by it, and what is slow is given up", async () => {
  const log = join(mkdtempSync(join(tmpdir(), "kriya-ping-")), "asked")
  const flag = `${log}.up`
  // The fixture, writing down what it is asked; it stays down until the flag is there
  const wrapped = `import { appendFileSync, existsSync } from "node:fs"
if (!existsSync(${JSON.stringify(flag)})) process.exit(4)
process.stdin.on("data", (d) => appendFileSync(${JSON.stringify(log)}, d))
await import(${JSON.stringify(`file://${FAKE}`)})`
  const program = `${log}.mjs`
  writeFileSync(program, wrapped)
  const h = await running([server("reel", { scope: "video", args: [program, "reel"] })])
  try {
    assert.equal((await settled(h.home, "reel")).state, "failed")
    assert.match((await pingServer("reel")).error, /stopped/)
    writeFileSync(flag, "")
    const answered = await pingServer("reel")
    assert.ok(answered.ms >= 0 && !answered.error, JSON.stringify(answered))
    assert.equal(serverStatus(h.home)[0].pinged.at, answered.at)
    assert.ok(!(await pingServer("reel")).error, "again, on the one that is up")
    const asked = readFileSync(log, "utf8")
    assert.ok(asked.includes("tools/list") && !asked.includes("tools/call"), asked)
    assert.deepEqual(toolsOf("reel").map((t) => [t.name, t.reads]), [["look", true], ["make", false]])
    _hub.entries.get("reel").session.tools = () => new Promise(() => {})
    assert.match((await pingServer("reel", 60)).error, /didn't answer/)
    assert.equal(await pingServer("nobody"), undefined)
  } finally {
    h.stop()
  }
})

test("H4-43f: what is on this computer is looked for where it is installed, on each system, and never started", () => {
  const on = (platform, there, dirs = {}, bins = []) => (id) => findApp(id, { platform, env: { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, exists: (p) => there.includes(p), list: (d) => dirs[d] ?? assert.fail(new Error("ENOENT")), which: (b) => (bins.includes(b) ? `/bin/${b}` : undefined) })
  const mac = on("darwin", ["/Applications/Blender.app"], { "/Applications": ["Adobe Premiere Pro 2026"] }, ["git"])
  assert.deepEqual(mac("blender"), { name: "Blender", there: true, path: "/Applications/Blender.app", missing: ["uvx"] })
  assert.equal(mac("premiere").path, "/Applications/Adobe Premiere Pro 2026")
  assert.equal(mac("aftereffects").there, false)
  assert.equal(mac("resolve").there, false, "the free edition has no such program, so it isn't found")
  const win = on("win32", ["C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\ResolveMCP.exe"], { "C:\\Program Files\\Adobe": ["Adobe After Effects 2026"] })
  assert.equal(win("resolve").there, true)
  assert.equal(win("aftereffects").path, "C:\\Program Files\\Adobe\\Adobe After Effects 2026")
  assert.equal(win("finalcut"), null, "it doesn't exist for Windows")
  const linux = on("linux", ["/opt/resolve/bin/ResolveMCP"], {}, ["blender", "uvx", "git"])
  assert.equal(linux("resolve").path, "/opt/resolve/bin/ResolveMCP")
  assert.deepEqual(linux("blender"), { name: "Blender", there: true, path: "/bin/blender", missing: [] })
  assert.equal(linux("capcut"), null)
})

test("H4-43g: a starting point is only that: a blank is refused, Resolve needs its own program, and everything asks first", async () => {
  const home = freshHome()
  const ask = route(home)
  const add = (body) => ask({ action: "connector.add", ...body })
  for (const b of BRIDGES.filter((x) => x.form?.line.includes("<"))) {
    const [command, ...args] = [...b.form.line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2])
    const r = await add({ bridge: b.id, server: { id: b.form.id, name: b.name, transport: "stdio", command, args } })
    assert.deepEqual([r.status, /Put your own folder where it says <folder>/.test(r.error)], [400, true], b.id)
  }
  const none = await add({ bridge: "davinci-resolve" })
  assert.deepEqual([none.status, /doesn't find DaVinci Resolve Studio/.test(none.error)], [400, true])
  assert.equal((await add({ bridge: "ffmpeg", server: server("ffmpeg") })).status, 400, "a program Video runs itself is no connector")
  assert.deepEqual(readServers(home), [], "nothing was written")

  const path = "/opt/resolve/bin/ResolveMCP"
  const there = route(home, ON, { look: (id) => (id === "resolve" ? { name: "DaVinci Resolve Studio", there: true, path, missing: [] } : null) })
  const made = await there({ action: "connector.add", bridge: "davinci-resolve", server: { command: "/tmp/other", trust: "allow" } })
  const resolve = made.connectors.servers[0]
  assert.deepEqual([resolve.command, resolve.trust, resolve.scope, resolve.bridge.tier], [path, "ask", "video", "hand"], "the program that was found, whatever was sent")

  // What the page sends can't take away what Kriya leaves out, nor that it costs money
  const voice = serverFor("elevenlabs", { ...server("elevenlabs"), exclude: [], spends: undefined })
  assert.ok(voice.exclude.includes("voice_clone") && voice.exclude.includes("make_outbound_call") && voice.spends)
  const own = await add({ server: { ...server("mine"), trust: "allow", scope: "both", limit: { calls: 3 } } })
  const mine = own.connectors.servers.find((s) => s.id === "mine")
  assert.deepEqual([mine.trust, mine.scope, mine.bridge.tier, mine.limit.calls], ["ask", "video", "custom", 3])
  assert.match((await ask({ action: "connector.share", id: "mine" })).error, /Video's own/, "it never gets into a coding session")
})

test("H4-43h: the checklists and the groups name only what there is", () => {
  const all = new Map(hub([]).map((b) => [b.id, b]))
  assert.equal(all.size, hub([]).length, "each once")
  const modes = workNames({ KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" })
  for (const r of RECIPES) {
    assert.ok(modes.includes(r.mode), `${r.id}: ${r.mode}`)
    assert.ok(r.format === null || Object.hasOwn(FORMATS, r.format), `${r.id}: ${r.format}`)
    for (const id of r.steps.flatMap((s) => s.any)) assert.ok(all.has(id), `${r.id}: ${id}`)
    assert.ok(r.steps.some((s) => !s.optional && s.any.some((id) => ["cli", "official"].includes(all.get(id).tier))), `${r.id} works without an unofficial one`)
  }
  assert.deepEqual(GROUPS.flatMap((g) => g.categories).sort(), Object.keys(CATEGORIES).sort())
  for (const b of all.values()) assert.ok(Object.hasOwn(TIERS, b.tier) && Object.hasOwn(CATEGORIES, b.category), b.id)
})

test("H4-43i: twelve for coding and twelve for Video, counted apart, on the way in and when the file is read", () => {
  const home = freshHome()
  for (let i = 0; i < MAX_SERVERS; i++) addServer(server(`c${i}`), home), addServer(server(`v${i}`, { scope: "video" }), home)
  assert.equal(readServers(home).length, 2 * MAX_SERVERS)
  assert.throws(() => addServer(server("one-more"), home), /At most 12 servers\.$/)
  assert.throws(() => addServer(server("one-more", { scope: "video" }), home), /At most 12 servers for Video/)
  const many = Array.from({ length: 30 }, (_, i) => server(`x${i}`, i % 2 ? { scope: "video" } : {}))
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: many }))
  assert.deepEqual(["video", undefined].map((k) => readServers(home).filter((s) => s.scope === k).length), [12, 12])
})

test("H4-43j: what each session has sent is shown, and a connector is over its limit when the last one has no call left", async () => {
  const home = freshHome()
  const paid = { ...server("paid", { scope: "video", limit: { calls: 2 } }) }
  addServer(paid, home)
  const stored = readServers(home)[0]
  assert.deepEqual([stored.spends, stored.trust], ["your credits", "ask"], "a limit given while it is added counts from the first call")
  assert.equal(spentBy(server("free"), new Map(), home), null, "one that costs nothing has no such line")
  assert.deepEqual([takeCall("s1", stored, home), takeCall("s1", stored, home)], [undefined, undefined])
  assert.match(takeCall("s1", stored, home), /limit for paid is reached/)
  let s = spentBy(stored, new Map([["s1", "Market reel"]]), home)
  assert.deepEqual([s.calls, s.over, s.sessions[0].title], [2, true, "Market reel"])
  const [line] = (await route(home)()).connectors.servers
  assert.equal(line.spent.calls, 2)
  takeCall("s2", stored, home)
  s = spentBy(stored, new Map(), home)
  assert.deepEqual([s.calls, s.over, s.sessions.map((x) => x.session)], [3, false, ["s2", "s1"]], "another session counts from zero")
  updateServer("paid", { limit: { calls: 1 } }, home)
  assert.equal(spentBy(readServers(home)[0], new Map(), home).over, true)
  writeFileSync(join(home, "connectors", "spend.json"), "{")
  const broken = (await route(home)()).connectors
  assert.match(broken.servers[0].spent.error, /can't read its count/, "a damaged count is said, and doesn't take the page away")
})
