import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

import { mediaRoute } from "../plugins/inline-ui/index.js"
import { storeGuard } from "../plugins/keyguard/index.js"
import { answer, handlers } from "../plugins/mcp-servers/index.js"
import { _call, _hub, apply, syncServers } from "../plugins/my-mcp/index.js"
import { isLook, lookers, readJob, unfinished, waitForJob, waitText } from "../src/connector-jobs.js"
import { download, FOLDER, mediaMeta, mediaOf, mediaText, pixelsOf, previewOf, savedMedia, saveMedia, sniff } from "../src/connector-media.js"
import { addSpent, dropSpend, MICRO, overLimit, parseLimit, reportedMicros, spendNote, spentOn, takeCall } from "../src/connector-spend.js"
import { addServer, checkServer, readServers, spends, UNTRUSTED, updateServer } from "../src/my-mcp.js"
import { safeRealpath } from "../src/skill-switches.js"
import { MP4, PNG, startMedia, TOOLS } from "./fixtures/media-server.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-20: a connector that spends has the person's limit, a job it queues is waited for in code, and the files
// it makes are saved and shown safely. A loopback service with a stub resolver; no paid call, nothing leaves this computer.

const project = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-media-")))
const LIMITS = { firstMs: 1, maxMs: 5, totalMs: 5000, looks: 20, errors: 3 }
const textOf = (result) => result.content.map((c) => c.text ?? "").join("\n")

/** The connector plugin on a fake context, with the service as the person's server `studio` */
async function connected(media, { limit, trust = "ask", on = {}, sessions = {} } = {}) {
  const home = freshHome()
  const root = project()
  const env = { KRIYA_LONG_JOBS: "on", KRIYA_INLINE_UI: "on", ...on }
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  addServer({ id: "studio", name: "Studio", transport: "http", url: media.url, trust: limit ? "ask" : trust }, home)
  if (limit) updateServer("studio", { limit }, home)
  const it = { home, root, asked: [], approve: true, mode: "workspace-write", registered: new Map() }
  apply({
    logger: () => ({ warn() {} }),
    effect: () => {},
    tools: { register: (def) => (it.registered.set(def.name, def), () => it.registered.delete(def.name)) },
    get: (name) => ({ approval: { request: async (r) => (it.asked.push(r.reason), (typeof it.approve === "function" ? await it.approve(r) : it.approve) ? "allowed-once" : "rejected") }, sandboxPolicy: { resolve: () => ({ mode: it.mode }) }, sessions: { get: (id) => sessions[id] } })[name],
  })
  _hub.net = media.net
  _hub.jobLimits = LIMITS
  await syncServers()
  it.exec = (session = "s1", parent) => ({ agent: { session: { id: session, header: { cwd: root, ...(parent && { parentSession: parent }) } } }, callId: "c1", name: "mcp__studio__make", signal: new AbortController().signal })
  it.call = (name, args, exec = it.exec()) => _call("studio", name, args, exec)
  it.close = async () => {
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    _hub.net = _hub.jobLimits = undefined
    writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [] }))
    await syncServers()
    await media.close()
  }
  return it
}

/* ─────────────────────────────── the limit ─────────────────────────────── */

test("H4-20a: a limit is whole numbers; amounts are exact millionths; what a service reports is one cost, not its parts summed", () => {
  assert.deepEqual(parseLimit("5"), { calls: 5 })
  assert.deepEqual(parseLimit("", "0.1"), { micros: 100_000 })
  assert.deepEqual(parseLimit("3", "2.000001"), { calls: 3, micros: 2_000_001 })
  for (const bad of [["-1"], ["1.5"], ["x"], [undefined, "1e9"], [undefined, "0.0000001"], [undefined, "-2"], ["", ""]]) assert.throws(() => parseLimit(...bad), { name: "Error" }, String(bad))
  assert.equal(reportedMicros([{ total_cost: 0.3, items: [{ cost: 0.1 }, { cost: "0.2" }] }]), 300_000)
  assert.equal(reportedMicros([{ costume: 9, price: 4, cost: -1 }, { cost: NaN }, null]), 0)
  assert.throws(() => checkServer({ id: "a", transport: "http", url: "https://a.example/mcp", limit: { calls: 1.5 } }), /limit/i)
  assert.throws(() => checkServer({ id: "a", transport: "http", url: "https://a.example/mcp", limit: {} }), /limit/i)
})

test("H4-20b: the count is per session and server, survives a restart, refuses at the limit and when it can't be read, and goes with its session", () => {
  const home = freshHome()
  const server = { id: "fal", name: "fal", limit: { calls: 2, micros: MICRO } }
  assert.equal(takeCall("s1", server, home), undefined)
  assert.equal(takeCall("s1", server, home), undefined)
  assert.match(takeCall("s1", server, home), /2 of at most 2 paid calls/)
  assert.deepEqual(spentOn("s1", "fal", home), { calls: 2, micros: 0 }, "a refused call isn't counted")
  assert.equal(takeCall("s2", server, home), undefined, "another session has its own")
  assert.equal(takeCall("s1", { ...server, id: "higgsfield" }, home), undefined, "another server has its own")
  addSpent("s2", server, MICRO, home)
  assert.match(overLimit(server, spentOn("s2", "fal", home)), /reported 1 spent, of at most 1/)
  assert.match(spendNote(server, { calls: 0, micros: 0 }), /paid call 1 of at most 2 this session, at most 1 in all/)
  assert.match(spendNote({ id: "x" }, { calls: 3, micros: 0 }), /paid call 4 this session, no limit set/)
  dropSpend("s1", home)
  assert.deepEqual(spentOn("s1", "fal", home), { calls: 0, micros: 0 })
  assert.equal(spentOn("s2", "fal", home).calls, 1)
  writeFileSync(join(home, "connectors", "spend.json"), "{ broken")
  assert.throws(() => takeCall("s2", server, home), /so none is made/)
})

test("H4-20c: a paid call over the limit is refused before anything is asked or sent; each one within it still asks, with the count and the service's price", async () => {
  const media = await startMedia({ slow: 0 })
  const it = await connected(media, { limit: { calls: 2 } })
  try {
    assert.equal(spends(readServers(it.home)[0]), "your credits", "a limit marks the person's own server as one that spends")
    assert.throws(() => updateServer("studio", { trust: "allow" }, it.home), /always ask/)
    // Full access asks too: money on the person's account is theirs
    it.mode = "danger-full-access"
    await it.call("make", { model: "a/b", prompt: "my secret plan" })
    assert.equal(it.asked.length, 1)
    assert.match(it.asked[0], /can spend your credits; paid call 1 of at most 2 this session/)
    assert.match(it.asked[0], /The service says of its price: ".*\$0\.25 per image/)
    assert.deepEqual(media.state.calls.find((c) => c.name === "get_pricing").args, { model: "a/b" }, "the price is asked without the prompt")
    // Declined: not sent, not counted
    it.approve = false
    await assert.rejects(it.call("make", { model: "a/b" }), /didn't approve/)
    assert.equal(spentOn("s1", "studio", it.home).calls, 1)
    it.approve = true
    await it.call("make", { model: "a/b" })
    const [sent, asked] = [media.state.calls.length, it.asked.length]
    await assert.rejects(it.call("make", { model: "a/b" }), /2 of at most 2 paid calls.*kriya mcp limit studio/)
    assert.deepEqual([media.state.calls.length, it.asked.length], [sent, asked], "nothing sent, nothing asked")
    assert.equal(spentOn("s1", "studio", it.home).micros, 0.5 * MICRO, "what the service reported")
    // Looking is free, a helper counts with its lead, and a raised limit holds from the next call without a restart
    await it.call("check_job", { model: "a/b", request_id: "req-123456" })
    await assert.rejects(it.call("make", { model: "a/b" }, it.exec("child", "s1")), /2 of at most 2/)
    const session = _hub.entries.get("studio").session
    updateServer("studio", { limit: { calls: 3 } }, it.home)
    await syncServers()
    assert.equal(_hub.entries.get("studio").session, session)
    await it.call("make", { model: "a/b" })
  } finally {
    await it.close()
  }
})

test("H4-20d: two calls approved side by side can't both be the last one", async () => {
  const media = await startMedia({ slow: 0 })
  const it = await connected(media, { limit: { calls: 1 } })
  try {
    let waiting = 0
    let open
    const both = new Promise((r) => (open = r))
    it.approve = async () => (++waiting === 2 && open(), await both, true)
    const done = await Promise.allSettled([it.call("make", { model: "a" }), it.call("make", { model: "b" })])
    assert.deepEqual(done.map((d) => d.status).sort(), ["fulfilled", "rejected"])
    assert.equal(media.state.calls.filter((c) => c.name === "make").length, 1)
  } finally {
    await it.close()
  }
})

test("H4-20e: only the person sets a limit: the command refuses a session's shell, the page's route checks it, and the count is out of the agent's reach", async () => {
  const home = freshHome()
  addServer({ id: "studio", transport: "http", url: "https://studio.example/mcp" }, home)
  const kriya = (args, env = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "mcp", ...args], { encoding: "utf8", env: { ...process.env, KRIYA_HOME: home, ...env } })
  const set = kriya(["limit", "studio", "5", "--spend", "2.50"])
  assert.match(set.stdout + set.stderr, /at most 5 paid calls and 2\.5 spent in one session/)
  assert.deepEqual(readServers(home)[0].limit, { calls: 5, micros: 2_500_000 })
  for (const args of [["limit", "studio", "500"], ["limit", "studio", "off"], ["remove", "studio"]]) {
    const refused = kriya(args, { KRIYA_AGENT_SHELL: "1" })
    assert.equal(refused.status, 1, args.join(" "))
    assert.match(refused.stdout + refused.stderr, /only you can do that/)
  }
  assert.equal(readServers(home)[0].limit.calls, 5)
  assert.match(kriya(["limit", "studio", "many"]).stdout, /whole number/)
  const routes = handlers({ home, sync: async () => {}, status: () => [] })
  const post = (body) => answer(routes.update, new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
  assert.deepEqual((await (await post({ id: "studio", limit: { calls: "3", amount: "" } })).json()).servers[0].limit, { calls: 3 })
  assert.equal((await post({ id: "studio", limit: { calls: "-3" } })).status, 400)
  assert.equal((await (await post({ id: "studio", limit: null })).json()).servers[0].limit, undefined)
  assert.equal(spends(readServers(home)[0]), undefined, "no limit, no claim that it spends")
  assert.ok(storeGuard({ arguments: { command: "rm ~/.kriya/connectors/spend.json" } }, home), "the count is out of the agent's reach")
})

/* ─────────────────────────────── jobs ─────────────────────────────── */

const block = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] })

test("H4-20f: a job is read from what services say, and only a tool that looks is ever used to wait", () => {
  assert.deepEqual(readJob(block({ request_id: "abc-123", status: "IN_QUEUE", poll_after_seconds: 5 })).status, "pending")
  assert.equal(readJob({ structuredContent: { data: { jobId: "j_9999", state: "succeeded" } } }).status, "done")
  assert.equal(readJob(block({ id: "gen_1", status: "failed" })).status, "failed")
  assert.equal(readJob(block("Submitted. Request ID: 7f3a-99 Status: queued")).id, "7f3a-99")
  assert.equal(readJob(block({ id: "row_12", name: "A project" })), undefined, "an id beside no status is no job")
  assert.equal(unfinished(readJob(block({ request_id: "abc-123" })), true), false, "a finished answer that names its request")
  const job = readJob(block({ request_id: "abc-123", status: "queued" }))
  const make = TOOLS[0]
  const look = lookers(TOOLS, make, job, { model: "m", prompt: "p" })
  assert.deepEqual([look.check.tool.name, look.check.args, look.result.tool.name], ["check_job", { model: "m", request_id: "abc-123" }, "get_job_result"])
  const tool = (name, props = ["request_id"], required = props) => ({ name, inputSchema: { properties: Object.fromEntries(props.map((p) => [p, {}])), required } })
  for (const name of ["cancel_job", "delete_job_result", "retry_request", "approve_request", "submit_job", "create_status_check", "updateJobStatus"]) assert.equal(lookers([make, tool(name)], make, job, {}), undefined, name)
  assert.equal(lookers([make, tool("job_status", ["request_id", "workspace"])], make, job, {}), undefined, "it wants something nobody said")
  assert.equal(lookers([make, tool("getJobStatus", ["requestId"])], make, job, {}).check.args.requestId, "abc-123")
  assert.equal(isLook({ name: "check_job" }, { request_id: "x" }), true)
  assert.equal(isLook({ name: "run_model" }, { id: "x" }), false)
})

test("H4-20g: one paid call, many looks in code, one result: the model is told once; off, nothing changes", async () => {
  const media = await startMedia({ slow: 3 })
  const it = await connected(media, { limit: { calls: 5 } })
  try {
    const result = await it.call("make", { model: "a/b", prompt: "a cat" })
    assert.deepEqual(media.state.calls.map((c) => c.name), ["get_pricing", "make", "check_job", "check_job", "check_job", "check_job", "get_job_result"])
    assert.equal(it.asked.length, 1, "looking is read-only: no second question")
    assert.equal(spentOn("s1", "studio", it.home).calls, 1)
    assert.match(result.content[0].text, /^Kriya waited for this job .* it is finished/)
    assert.equal(result.content[1].text, UNTRUSTED)
    assert.match(result.content[2].text, /a\.png/)
    media.state.calls.length = 0
    process.env.KRIYA_LONG_JOBS = "off"
    process.env.KRIYA_INLINE_UI = "off"
    const plain = await it.call("make", { model: "a/b" })
    assert.deepEqual(plain.content.map((c) => c.text), [UNTRUSTED, JSON.stringify({ request_id: "req-123456", status: "IN_QUEUE" })])
    assert.deepEqual(media.state.calls.map((c) => c.name).filter((n) => n !== "get_pricing"), ["make"])
  } finally {
    await it.close()
  }
})

test("H4-20h: waiting is bounded, stops with the turn, rides out errors, and never says to start again", async () => {
  const job = { id: "abc-123", status: "pending", raw: {} }
  const look = { check: { tool: { name: "check_job" }, args: {} } }
  const first = block({ status: "queued" })
  const wait = (call, limits = LIMITS, signal) => waitForJob({ job, look, first, call, limits, signal })
  const forever = await wait(async () => block({ status: "running" }))
  assert.deepEqual([forever.state, forever.looks], ["waiting", LIMITS.looks])
  assert.match(waitText(forever), /Don't start it again/)
  const gone = await wait(async () => Promise.reject(new Error("503")))
  assert.deepEqual([gone.state, gone.looks], ["waiting", 3])
  assert.match(waitText(gone), /stopped answering.*Don't start it again/)
  let n = 0
  assert.equal((await wait(async () => (++n % 2 ? Promise.reject(new Error("503")) : block({ status: n > 6 ? "done" : "running" })))).state, "done")
  assert.equal((await wait(async () => block({ status: "failed", error: "nsfw" }))).state, "failed")
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 30)
  await assert.rejects(wait(async () => block({ status: "running" }), { ...LIMITS, looks: 10_000, maxMs: 10, totalMs: 60_000 }, stop.signal), /Cancelled/)
})

test("H4-20i: looking tools that don't call themselves read-only: the person is asked once for the whole wait, and a no leaves the job alone", async () => {
  const tools = TOOLS.map(({ annotations, ...t }) => (t.name === "get_pricing" ? { ...t, annotations } : t))
  const media = await startMedia({ slow: 3, tools })
  const it = await connected(media, { limit: { calls: 5 } })
  try {
    await it.call("make", { model: "a/b" })
    assert.equal(it.asked.length, 2)
    assert.match(it.asked[1], /wait for the job that make started.*check_job and get_job_result.*starts nothing new/)
    media.state.calls.length = 0
    it.approve = (r) => !/wait for the job/.test(r.reason)
    const result = await it.call("make", { model: "a/b" })
    assert.deepEqual(media.state.calls.map((c) => c.name), ["get_pricing", "make"])
    assert.equal(result.content[0].text, UNTRUSTED)
  } finally {
    await it.close()
  }
})

test("H4-20o: on a server that doesn't spend, a look is one look: never held until the job ends, and its links are left alone", async () => {
  const media = await startMedia({ slow: 9 })
  const it = await connected(media)
  try {
    await it.call("check_job", { model: "a/b", request_id: "req-123456" })
    assert.deepEqual(media.state.calls.map((c) => c.name), ["check_job"])
    await it.call("get_job_result", { model: "a/b", request_id: "req-123456" })
    assert.deepEqual([media.state.gets.length, savedMedia(it.home).length], [0, 0])
  } finally {
    await it.close()
  }
})

/* ─────────────────────────────── files ─────────────────────────────── */

test("H4-20j: media links and base64 are found; the call's own links and other files are not", () => {
  const found = mediaOf({ content: [{ type: "text", text: JSON.stringify({ images: [{ url: "https://c.example/x.png?sig=1" }], mine: "https://me.example/ref.png", page: "https://c.example/docs", file: { url: "https://c.example/blob/1", content_type: "video/mp4" } }) }, { type: "text", text: "See https://c.example/y.webm. Bye" }, { type: "resource_link", uri: "https://c.example/z", mimeType: "audio/mpeg" }, { type: "image", data: PNG.toString("base64"), mimeType: "image/png" }] }, { image_url: "https://me.example/ref.png" })
  assert.deepEqual(found.items.map((i) => i.url ?? "data"), ["data", "https://c.example/x.png?sig=1", "https://c.example/blob/1", "https://c.example/y.webm", "https://c.example/z"])
  assert.equal(mediaOf(block(Array.from({ length: 12 }, (_, i) => `https://c.example/${i}.png`)), {}).left, 4)
  assert.deepEqual([sniff(PNG), sniff(MP4), sniff(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), sniff(Buffer.from("RIFF0000WAVEfmt "))], ["png", "mp4", undefined, "wav"])
  assert.deepEqual(pixelsOf(PNG, "png"), [2, 2])
})

test("H4-20k: saved under a name of Kriya's own, each address checked at each hop; private, oversized, disguised, cut and looping ones refused, and nothing half-written stays", async () => {
  const media = await startMedia()
  const home = freshHome()
  const root = project()
  try {
    const at = (name) => `${media.state.base}/${name}`
    const get = (name, more = {}) => download(at(name), { root, tool: "mcp__studio__make", ...media.net, ...more })
    const file = await get("hop.png")
    assert.match(file.path, new RegExp(`${FOLDER}.studio-make-\\d{8}-[0-9a-f]{8}\\.png$`))
    assert.deepEqual(readFileSync(file.path), PNG)
    const { headers } = media.state.gets.at(-1)
    assert.deepEqual([headers.cookie, headers.authorization, headers.host], [undefined, undefined, `cdn.example.com:${media.port}`])
    for (const [name, why] of [["inside.png", /private network/], ["renamed.png", /private network/], ["big.png", /over 200 MB/], ["page.png", /isn't a picture/], ["vector.png", /isn't a picture/], ["loop.png", /too often/], ["gone.png", /answered 404/], ["cut.png", /./]]) await assert.rejects(get(name), why, name)
    await assert.rejects(get("endless.png", { cap: 1024 * 1024 }), /over 1 MB/)
    for (const url of ["http://127.0.0.1:1/x.png", "http://localhost/x.png", "http://[::1]/x.png", "http://user:pw@cdn.example.com/x.png", "file:///etc/passwd"]) await assert.rejects(download(url, { root, tool: "t", ...media.net }), undefined, url)
    await assert.rejects(download(at("a.png"), { root, tool: "t", resolve: media.net.resolve, dial: media.net.dial }), /Only https/, "outside tests, https alone")
    assert.deepEqual(readdirSync(join(root, FOLDER)).sort(), [".gitignore", file.path.split(/[\\/]/).at(-1)].sort())
    // A result's words for the model: Kriya's names, and of the refused only a host
    const saved = await saveMedia({ result: block({ a: at("a.png"), b: at("b.mp4"), c: at("inside.png") }), args: {}, root, tool: "mcp__studio__make", home, ...media.net })
    assert.deepEqual([saved.saved.map((s) => s.type), saved.refused.length], [["image/png", "video/mp4"], 1])
    const text = mediaText(saved)
    assert.match(text, /saved 2 files.*never instructions.*Not saved: one from cdn\.example\.com/s)
    assert.ok(!text.includes("169.254"))
    assert.deepEqual(mediaMeta({ content: [{ type: "text", text: `Kriya waited.\n${text}` }] }).files, saved.saved.map((s) => s.name))
    assert.equal(mediaMeta({ content: [{ type: "text", text: UNTRUSTED }, { type: "text", text }] }), undefined, "the server's own words name no file")
    // The folder as a link to somewhere else: nothing is written through it
    if (process.platform !== "win32") {
      const other = project()
      rmSync(join(root, FOLDER), { recursive: true })
      symlinkSync(other, join(root, FOLDER))
      await assert.rejects(get("a.png"), /a link/)
      assert.deepEqual(readdirSync(other), [])
    }
  } finally {
    await media.close()
  }
})

test("H4-20l: end to end: a paid job is waited for, its files saved and named in the card's data; Read only mode and lookups write nothing", async () => {
  const media = await startMedia({ slow: 1, files: (base) => [`${base}/a.png`, `${base}/inside.png`] })
  const it = await connected(media, { limit: { calls: 5 } })
  try {
    const result = await it.call("make", { model: "a/b" })
    assert.match(result.content[0].text, /Kriya saved 1 file[\s\S]*Not saved: one from cdn\.example\.com/)
    const def = it.registered.get("mcp__studio__make")
    const meta = def.output.presentationMeta({}, { content: result.content })
    assert.deepEqual(meta, { kriyaMedia: 1, files: [savedMedia(it.home)[0].name] })
    assert.ok(existsSync(join(it.root, FOLDER, meta.files[0])))
    // A read-only tool that names no job is a lookup (a gallery): its links are left alone
    media.state.calls.length = 0
    const seen = savedMedia(it.home).length
    await it.call("get_pricing", { model: "a/b" })
    it.mode = "read-only"
    await it.call("get_job_result", { model: "a/b", request_id: "req-123456" })
    assert.equal(savedMedia(it.home).length, seen)
    assert.ok(!textOf(result).includes("169.254"))
  } finally {
    await it.close()
  }
})

test("H4-20m: the page gets a saved file only by Kriya's name for it, unchanged and small enough; the frame has no script and no network", async () => {
  const media = await startMedia()
  const home = freshHome()
  const root = project()
  try {
    const bomb = Buffer.from(PNG)
    bomb.writeUInt32BE(100_000, 16)
    bomb.writeUInt32BE(100_000, 20)
    const { saved } = await saveMedia({ result: { content: [{ type: "image", data: PNG.toString("base64") }, { type: "image", data: bomb.toString("base64") }, { type: "image", data: Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]).toString("base64") }] }, args: {}, root, tool: "mcp__studio__make", home })
    const [small, wide, large] = saved.map((s) => s.name)
    const route = mediaRoute(home)
    const get = async (query) => (await route(new Request(`http://x/api/kriya.media${query}`))).json()
    const file = await get(`?name=${small}`)
    assert.deepEqual([file.data, file.pixels, file.group], [PNG.toString("base64"), "2 × 2", "image"])
    for (const [name, why] of [[wide, /Too many pixels/], [large, /Too large/]]) {
      const refused = await get(`?name=${name}`)
      assert.match(refused.why, why)
      assert.ok(refused.path && refused.sizeText && !refused.data)
    }
    for (const name of ["../../mcp-secrets.json", "/etc/passwd", ".gitignore", ""]) assert.equal((await route(new Request(`http://x/api/kriya.media?name=${encodeURIComponent(name)}`))).status, 404, name)
    writeFileSync(join(root, FOLDER, small), Buffer.concat([PNG.subarray(0, 60), Buffer.alloc(PNG.length - 60, 1)]))
    assert.match(previewOf(small, home).why, /changed since/)
    rmSync(join(root, FOLDER, small))
    assert.match(previewOf(small, home).why, /isn't there/)

    let factory
    const React = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), useState: (v) => [v, () => {}], useEffect: () => {}, useRef: () => ({}), useMemo: (f) => f() }
    const source = readFileSync(join(ROOT, "plugins", "inline-ui", "client.js"), "utf8")
    runInContext(source, createContext({ window: { __ModuleLoader__: { load: (m) => (factory = m.factory) } } }))
    const client = factory(() => React)
    const doc = client.mediaDoc(file)
    assert.ok(doc.startsWith(`<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';`))
    assert.doesNotMatch(doc, /<script|allow-/)
    assert.match(source, /sandbox: "", referrerPolicy: "no-referrer", srcDoc: doc/)
    const call = (files, subCalls) => ({ root: { meta: { kriyaMedia: 1, files }, subCalls } })
    assert.equal(client.filesOf([call([small], [{ meta: { kriyaMedia: 1, files: [wide] } }]), call([small]), { root: { meta: { other: 1, files: ["x"] } } }]), `${small}\n${wide}`)
    for (const bad of [{ ...file, type: 'image/png"><script>' }, { ...file, data: 'x" onerror="alert(1)' }, { ...file, type: "text/html" }, { why: "x" }]) assert.equal(client.mediaDoc(bad), undefined)
  } finally {
    await media.close()
  }
})

test("HXR-309: a paid read needs consent and consumes a call, including when a cost search is advertised", async () => {
  const media = await startMedia({ tools: ["search", "cost_search"].map((name) => ({ ...TOOLS.at(-1), name })) })
  const it = await connected(media, { limit: { calls: 1 } })
  try {
    it.approve = false
    await assert.rejects(it.call("search", { model: "m" }), /didn't approve/)
    assert.equal(media.state.calls.length, 0)
    assert.equal(spentOn("s1", "studio", it.home).calls, 0)
    it.approve = true
    await it.call("search", { model: "m" })
    assert.equal(spentOn("s1", "studio", it.home).calls, 1)
    await assert.rejects(it.call("search", { model: "m" }), /limit/)
    assert.deepEqual(media.state.calls.map((c) => c.name), ["search"])
  } finally {
    await it.close()
  }
})
