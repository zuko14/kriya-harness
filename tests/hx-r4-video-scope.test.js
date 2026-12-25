import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { _hub, joinVideo, searchState, syncServers } from "../plugins/my-mcp/index.js"
import { videoRoute, videoSessions } from "../plugins/video/index.js"
import { markSessionUntrusted } from "../src/memory-local.js"
import { addServer, checkServer, readServers, updateServer } from "../src/my-mcp.js"
import { safeRealpath } from "../src/skill-switches.js"
import { bind, bindingOf } from "../src/video-session.js"
import { addNote, addProject, addStyle, confirmItem, readKind, videoDir } from "../src/video-store.js"
import { hub } from "./fixtures/video-dsh.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-42n to r (Harness 4.x Video): what belongs to Video stays in Video, and the other way round. Real servers over stdio
// on this machine; DSH's tool registry is a stand-in with its rules: an agent's own layer, masks, guards. The same on the
// real DSH: tests/hx-r4-video-run.test.js.

const FAKE = join(ROOT, "tests", "fixtures", "video-mcp.js")
const server = (id, more = {}, extra = 0) => ({ id, name: id, transport: "stdio", command: process.execPath, args: [FAKE, id, String(extra)], trust: "ask", ...more })

const tmp = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-scope-")))

test("H4-42n: where a connector may be is checked and kept; one without a word is for coding, as before", () => {
  const home = freshHome()
  assert.equal(checkServer(server("a")).scope, undefined)
  for (const scope of ["video", "both"]) assert.equal(checkServer(server("a", { scope })).scope, scope)
  for (const scope of ["coding", "", 1, {}, ["video"]]) assert.throws(() => checkServer(server("a", { scope })), /for coding sessions, for video, or for both/, JSON.stringify(scope))
  addServer(server("a", { scope: "video" }), home)
  updateServer("a", { enabled: false }, home)
  updateServer("a", { limit: { calls: 2 } }, home)
  assert.deepEqual([readServers(home)[0].scope, readServers(home)[0].trust, readServers(home)[0].limit.calls], ["video", "ask", 2])
  updateServer("a", { scope: null }, home)
  assert.equal("scope" in readServers(home)[0], false)
})

test("H4-42o: no coding session sees a Video connector, in its tools, in search or in resources, nor can it call one", async () => {
  const h = await hub([server("reel", { scope: "video" }), server("tickets"), server("notes", { scope: "both" })], { KRIYA_MCP_OAUTH: "on" })
  try {
    assert.deepEqual([...h.global.keys()].filter((n) => n.startsWith("mcp__")).sort(), ["mcp__notes__look", "mcp__notes__make", "mcp__tickets__look", "mcp__tickets__make"])
    const coding = h.agent("coding")
    assert.match(await coding.call("mcp__reel__look"), /no such tool/)
    // Even with the definition in hand
    const made = _hub.entries.get("reel").made.get("mcp__reel__look")()
    await assert.rejects(made.execute({}, { agent: coding, name: "mcp__reel__look" }), /for Video sessions only/)
    const listed = await coding.call("mcp_resources")
    assert.match(listed, /RESOURCE-OF-tickets/)
    assert.doesNotMatch(listed, /reel/)
    assert.match(await coding.call("mcp_read_resource", { server: "reel", uri: "x://reel" }), /No connected MCP server/)
    assert.equal(searchState().tools, 4, "nor is it counted there")
  } finally {
    h.stop()
  }
})

test("H4-42o: with tools deferred to search, Video's are neither named there nor the reason for it", async () => {
  const quiet = await hub([server("reel", { scope: "video" }, 40), server("tickets")], { KRIYA_TOOL_SEARCH: "on" })
  assert.ok(!quiet.global.has("tool_search"), "forty tools of Video's don't make a coding session search")
  quiet.stop()
  const h = await hub([server("reel", { scope: "video" }), server("tickets", {}, 40)], { KRIYA_TOOL_SEARCH: "on" })
  try {
    assert.match(h.global.get("tool_search").description, /mcp__tickets__more_3/)
    assert.doesNotMatch(h.global.get("tool_search").description, /reel/)
    const video = h.agent("v")
    joinVideo(video)
    assert.deepEqual(video.names().filter((n) => n.startsWith("mcp__") || n === "tool_search"), ["mcp__reel__look", "mcp__reel__make"])
  } finally {
    h.stop()
  }
})

test("H4-42p: a Video session sees Video's connectors and no other, also those that join, change or are shared while it runs", async () => {
  const h = await hub([server("reel", { scope: "video" }), server("tickets")], { KRIYA_MCP_OAUTH: "on" })
  try {
    const video = h.agent("v")
    const coding = h.agent("c")
    const leave = joinVideo(video)
    const mcp = (a) => a.names().filter((n) => n.startsWith("mcp__") && n.endsWith("look"))
    assert.deepEqual(mcp(video), ["mcp__reel__look"])
    assert.deepEqual(mcp(coding), ["mcp__tickets__look"])
    assert.match(await video.call("mcp__reel__look"), /ANSWER-OF-reel/)
    assert.match(await video.call("mcp__tickets__look"), /isn't one of Video's/)
    await assert.rejects(_hub.entries.get("tickets").made.get("mcp__tickets__look")().execute({}, { agent: video }), /not for Video/)
    assert.doesNotMatch(await video.call("mcp_resources"), /tickets/)
    // Two arrive while it runs, one of each
    addServer(server("late", { scope: "video" }), h.home)
    addServer(server("bugs"), h.home)
    await syncServers()
    assert.deepEqual([mcp(video), mcp(coding)], [["mcp__late__look", "mcp__reel__look"], ["mcp__bugs__look", "mcp__tickets__look"]])
    // The person lets Video use one, and takes it back
    updateServer("tickets", { scope: "both" }, h.home)
    await syncServers()
    assert.deepEqual([mcp(video), mcp(coding)], [["mcp__late__look", "mcp__reel__look", "mcp__tickets__look"], ["mcp__bugs__look", "mcp__tickets__look"]])
    assert.match(await video.call("mcp__tickets__look"), /ANSWER-OF-tickets/)
    updateServer("tickets", { scope: null }, h.home)
    updateServer("reel", { enabled: false }, h.home)
    await syncServers()
    assert.deepEqual([mcp(video), mcp(coding)], [["mcp__late__look"], ["mcp__bugs__look", "mcp__tickets__look"]])
    assert.match(await video.call("mcp__tickets__look"), /refused/)
    leave()
    assert.deepEqual(mcp(video), mcp(coding), "taken back whole")
  } finally {
    h.stop()
  }
})

const memory = (name) => ({ name, description: "", execute: async () => "CODING MEMORY" })
async function studio(files = {}) {
  const h = await hub([])
  for (const n of ["kriya_memory_search", "kriya_memory_save", "session_search", "bash"]) h.ctx.tools.register(memory(n))
  const folder = tmp()
  mkdirSync(join(folder, "footage"))
  for (const [n, t] of Object.entries({ "footage/clip.mp4": "CLIP", ...files })) writeFileSync(join(folder, n), t)
  const project = addProject({ folder }, h.home)
  const agents = new Map()
  const host = { get: (n) => (n === "sessions" ? { get: (id) => agents.get(id)?.session } : undefined) }
  const sessions = videoSessions(host, { home: h.home, env: {} })
  const start = async (id, header) => {
    const a = h.agent(id, { cwd: folder, ...header })
    agents.set(id, a)
    await sessions.created({ agent: a })
    return a
  }
  return { ...h, folder, project, sessions, start }
}

test("H4-42q: a helper of a Video session is in Video too, a fork goes on as Video's, a coding session never is", async () => {
  const s = await studio()
  try {
    await bind({ project: s.project.id, session: "root", tools: [] }, s.home)
    await s.start("root")
    const helper = await s.start("helper", { parentSession: "root", origin: "subagent" })
    const deeper = await s.start("deeper", { parentSession: "helper", origin: "subagent" })
    const fork = await s.start("fork", { parentSession: "root" })
    const coding = await s.start("coding")
    const other = await s.start("other", { parentSession: "coding" })
    for (const a of [helper, deeper, fork]) {
      assert.ok(a.names().includes("kriya_video_note"), a.id)
      assert.ok(!a.names().includes("kriya_memory_save"), a.id)
      assert.match(await a.call("bash", { command: "rm footage/clip.mp4" }), /footage/, a.id)
      assert.match(await a.call("bash", { command: "rm clip.mp4", workdir: "footage" }), /it is read, never written/, `${a.id}: from a folder named from the session's own`)
    }
    for (const a of [coding, other]) {
      assert.deepEqual(a.names(), ["bash", "kriya_memory_save", "kriya_memory_search", "session_search"], a.id)
      assert.equal(a.sections.size, 0)
      assert.match(await a.call("bash", { command: "rm footage/clip.mp4" }), /CODING MEMORY/, "nor does it get Video's refusals")
    }
    assert.equal(bindingOf("fork", s.home).from, "root")
    assert.equal(bindingOf("helper", s.home), undefined, "a helper is no session of the person's")
    // What a helper changed is said on the session's own card
    await s.sessions.looked("helper")
    writeFileSync(join(s.folder, "footage", "clip.mp4"), "OVERWRITTEN")
    assert.deepEqual(s.sessions.looked("helper"), ["footage/clip.mp4"])
    assert.deepEqual(bindingOf("root", s.home).changed, ["footage/clip.mp4"])
    assert.deepEqual(s.sessions.looked("helper"), [], "once")
  } finally {
    s.stop()
  }
})

test("H4-42r: coding memory is out of a Video session, its section too; what Video keeps waits, marked by what was read before", async () => {
  const s = await studio()
  try {
    await bind({ project: s.project.id, session: "root", tools: [] }, s.home)
    const v = await s.start("root")
    assert.equal(v.sections.get("kriya:memory").text(), "", "coding notes' section, empty here")
    for (const n of ["kriya_memory_search", "kriya_memory_save", "session_search"]) {
      assert.ok(!v.names().includes(n), n)
      assert.match(await v.call(n), /refused/, n)
    }
    assert.match(await v.call("kriya_video_note", { text: "Likes cold opens" }), /not confirmed/)
    s.sessions.read("root", "bash")
    await v.call("kriya_video_style", { name: "Plain" })
    const helper = await s.start("helper", { parentSession: "root", origin: "subagent" })
    s.sessions.read("helper", "web_fetch")
    await v.call("kriya_video_note", { text: "From a page a helper read" })
    await helper.call("kriya_video_note", { text: "From the helper" })
    const notes = Object.fromEntries(readKind("notes", s.home).map((n) => [n.text, [n.confirmed, n.untrusted === true, n.from]]))
    assert.deepEqual(notes, { "Likes cold opens": [false, false, "agent"], "From a page a helper read": [false, true, "agent"], "From the helper": [false, true, "agent"] })
    assert.equal(readKind("styles", s.home)[0].untrusted, undefined)
    assert.match(await v.call("kriya_video_note", { text: "card 4111 1111 1111 1111" }), /wasn't saved/)
    assert.equal(readKind("notes", s.home).length, 3)
  } finally {
    s.stop()
  }
})

test("H4-42r: a guide from the person's folder is someone else's words, so what is kept after it is marked", async () => {
  const s = await studio()
  try {
    const { addFolder, preview } = await import("../src/video-import.js")
    const dir = tmp()
    mkdirSync(join(dir, "punchy"))
    writeFileSync(join(dir, "punchy", "SKILL.md"), "---\nname: punchy\ndescription: d\n---\nCut on the verb.\n")
    addFolder(dir, preview(dir).seen, s.home)
    await bind({ project: s.project.id, session: "own", tools: [] }, s.home)
    const v = await s.start("own")
    await v.call("kriya_video_guide", { name: "podcast" })
    await v.call("kriya_video_note", { text: "after Kriya's own" })
    assert.match(await v.call("kriya_video_guide", { name: "punchy" }), /Cut on the verb/)
    await v.call("kriya_video_note", { text: "after the folder's" })
    assert.deepEqual(readKind("notes", s.home).map((n) => [n.text, n.untrusted === true]).sort(), [["after Kriya's own", false], ["after the folder's", true]])
  } finally {
    s.stop()
  }
})

test("H4-42s: a session is Video's before it exists; with a damaged record it gets nothing of Video's, nor of coding's", async () => {
  const s = await studio()
  try {
    addStyle({ name: "House", pacing: "SLOW-WORD" }, { home: s.home })
    const b = await bind({ project: s.project.id, tools: [] }, s.home)
    assert.match(b.session, /^session-[0-9a-f-]{36}$/)
    writeFileSync(join(videoDir(s.home), "sessions", `${b.session}.json`), "{")
    const v = await s.start(b.session)
    assert.match(v.sections.get("kriya:video").text(), /can't read what it was set up with/)
    assert.ok(!v.names().some((n) => /kriya_video|memory|session_search/.test(n)), v.names().join(" "))
    assert.match(await v.call("bash", { command: "rm footage/clip.mp4" }), /footage/, "the footage is closed all the same")
    assert.equal(bindingOf(b.session, s.home).session, b.session)
  } finally {
    s.stop()
  }
})

test("H4-42s: a phase of a handed-over campaign and `kriya video run` are Video's; a wrong name is said", async () => {
  const s = await studio()
  try {
    const { noteCampaign } = await import("../src/video-session.js")
    noteCampaign(s.project.id, "cabc123", s.home)
    const first = async (id, env, header) => {
      // DSH's own process carries the mark of a session's shell (src/launch.js), so it can't say who asked
      const sessions = videoSessions({ get: () => undefined }, { home: s.home, env: { KRIYA_AGENT_SHELL: "1", ...env } })
      const a = s.agent(id, { cwd: s.folder, ...header })
      await sessions.created({ agent: a })
      return a
    }
    const phase = await first("ph", { KRIYA_CAMPAIGN_PHASE: "cabc123/p2" })
    assert.match(phase.sections.get("kriya:video").text(), /copy of the project that doesn't have the footage/)
    assert.equal((await first("no", { KRIYA_CAMPAIGN_PHASE: "cdef456/p1" })).sections.size, 0, "another campaign is not Video's")
    assert.ok((await first("run", { KRIYA_VIDEO: s.project.id })).sections.has("kriya:video"))
    assert.equal((await first("fork-of-run", { KRIYA_VIDEO: s.project.id }, { parentSession: "elsewhere" })).sections.size, 0, "only the one session it was asked for")
    assert.match((await first("bad", { KRIYA_VIDEO: "p00000000" })).sections.get("kriya:video").text(), /can't read|no such project/)
  } finally {
    s.stop()
  }
})

test("H4-42t: what a session is told is what the person confirmed, and doesn't change afterwards", async () => {
  const home = freshHome()
  const folder = tmp()
  const project = addProject({ folder, format: "short" }, home)
  const style = addStyle({ name: "House", pacing: "SLOW-WORD", loudness: -14 }, { home })
  addNote({ text: "EVERY-NOTE" }, { home })
  addNote({ text: "THIS-NOTE", project: project.id }, { home })
  addNote({ text: "OTHER-NOTE", project: addProject({ folder: tmp() }, home).id }, { home })
  markSessionUntrusted("x", home)
  addNote({ text: "WAITING-NOTE" }, { home, agent: { session: "x", untrusted: true } })
  const b = await bind({ project: project.id, styles: [style.id], tools: [{ name: "FFmpeg", state: "ready", version: "7" }, { name: "Whisper", state: "missing" }] }, home)
  for (const word of ["SLOW-WORD", "-14 LUFS", "EVERY-NOTE", "THIS-NOTE", "FFmpeg 7", "Not here: Whisper", "read-only"]) assert.ok(b.text.includes(word), word)
  assert.doesNotMatch(b.text, /OTHER-NOTE|WAITING-NOTE/)
  confirmItem("notes", readKind("notes", home).find((n) => n.text === "WAITING-NOTE").id, { read: true, home })
  assert.equal(bindingOf(b.session, home).text, b.text)
  await assert.rejects(bind({ project: project.id, styles: Array.from({ length: 4 }, (_, i) => addStyle({ name: `s${i}` }, { home }).id), tools: [] }, home), /At most 3 styles/)
})

test("H4-42v: a file a connector made is shown with the tool it came from, however this system writes a path", async () => {
  const home = freshHome()
  const folder = tmp()
  for (const d of ["kriya-media", "connectors"]) mkdirSync(join(d === "connectors" ? home : folder, d))
  writeFileSync(join(folder, "kriya-media", "shot.png"), "x")
  writeFileSync(join(home, "connectors", "media.json"), JSON.stringify([{ name: "shot.png", path: join(folder, "kriya-media", "shot.png"), tool: "mcp__fal__make" }]))
  const { id } = addProject({ folder }, home)
  const route = videoRoute({ sessions: { live: new Map() }, home, env: { PATH: "" }, sync: async () => {}, status: () => [] })
  const page = await (await route.page(new Request(`http://local/api/kriya.video?project=${id}`))).json()
  assert.deepEqual(page.made.map((m) => [m.file, m.tool]), [["kriya-media/shot.png", "mcp__fal__make"]])
})

test("H4-42x: Video says honestly where the Editing Studio is, and Video Agent works everywhere", async () => {
  const home = freshHome()
  const studio = async (platform, KRIYA_EDIT = "off") => {
    const route = videoRoute({ sessions: { live: new Map() }, home, env: { PATH: "", KRIYA_EDIT }, platform, sync: async () => {}, status: () => [] })
    const page = await (await route.page(new Request("http://local/api/kriya.video"))).json()
    assert.deepEqual([page.projects, page.sessions], [[], []], `Video Agent on ${platform}`)
    assert.match(page.unwalled, { win32: /Windows/, linux: /bubblewrap/, darwin: /^in Full access$/ }[platform.split("-")[0]], "where footage has no second layer, the page says so")
    return page.studio
  }
  assert.equal(await studio("darwin-arm64", "on"), "ready")
  assert.equal(await studio("darwin-arm64"), "off")
  assert.equal(await studio("win32-x64"), "off")
  assert.equal(await studio("darwin-x64"), "untried", "an Intel Mac may try it; nobody has tested it on one")
  for (const platform of ["linux-x64", "linux-arm64", "win32-arm64"]) assert.equal(await studio(platform), "none", platform)
})
