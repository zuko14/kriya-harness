import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"

import { ROUTE as DELETE } from "../plugins/sessions/index.js"
import { confirmMemory, saveMemory } from "../src/memory-local.js"
import { bindingOf } from "../src/video-session.js"
import { addNote, addProject, addStyle, readKind } from "../src/video-store.js"
import { app, results, scriptedModel, textOf } from "./fixtures/hx/app.js"
import { folder } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-42 (Harness 4.x Video): the real app on the pinned DSH with a scripted model. A Video session and a coding session
// side by side, in the same folder: what each was sent, what each may call, and the person's footage under a real shell.
// Nothing leaves this machine.

// The shell a session has on this system
const shell = process.platform === "win32" ? "pwsh" : "bash"
// Whether the system itself can hold single files closed (README, Video). DSH takes Landlock where bubblewrap can't run
const walled = process.platform === "darwin" || (process.platform === "linux" && spawnSync("bwrap", ["--ro-bind", "/", "/", "true"]).status === 0)
const SERVER = join(ROOT, "tests", "fixtures", "video-mcp.js")
const server = (id, more) => ({ id, name: id, transport: "stdio", command: process.execPath, args: [SERVER, id], trust: "ask", ...more })
const systemOf = (body) => body.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOf(m.content)).join("\n")
const toolsOf = (body) => body.tools.map((t) => t.function.name)
const asked = (body, words) => body.messages.some((m) => m.role === "user" && textOf(m.content).includes(words))

/** The page's own calls, as the browser makes them */
async function pageOf(run) {
  const { origin } = new URL(run.url)
  const first = await fetch(run.url, { redirect: "manual" })
  const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  return async (body, path = "/api/kriya.video") => {
    const r = await fetch(`${origin}${path}`, body && { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body) } || { headers: { cookie } })
    const value = await r.json()
    assert.equal(r.status, 200, JSON.stringify(value))
    return value
  }
}

test("H4-42: a Video session and a coding one, side by side on the real DSH: connectors, notes and tools stay apart, and footage can't be written", { timeout: 240_000 }, async (t) => {
  t.diagnostic(`footage is closed by ${walled ? "the system's sandbox" : "name only"} here`)
  const home = freshHome()
  const dir = folder({ "take.mov": "STRAY-ORIGINAL" })
  mkdirSync(join(dir, "footage"))
  writeFileSync(join(dir, "footage", "clip.mp4"), "THE-ORIGINAL")
  // A clip on another disk, linked in, as many people keep them: commands still run with it (Windows wants a privilege for links)
  const far = join(folder({ "far.mp4": "ON-ANOTHER-DISK" }), "far.mp4")
  if (process.platform !== "win32") symlinkSync(far, join(dir, "footage", "far.mp4"))
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [server("reel", { scope: "video" }), server("tickets"), server("notes", { scope: "both" })] }))
  saveMemory({ cwd: dir, content: "CODING-NOTE: tabs, not spaces", home })
  confirmMemory(dir, 1, { home })
  const project = addProject({ folder: dir, name: "Kyoto", format: "short" }, home)
  const style = addStyle({ name: "House cut", pacing: "STYLE-WORD", loudness: -14 }, { home })
  addNote({ text: "VIDEO-NOTE: no whip pans" }, { home })
  addNote({ text: "UNCONFIRMED-NOTE" }, { home, agent: { session: "x" } })

  // Written so that no name of a file is in the command: only the system's own sandbox can stop it
  const hidden = "d=foot; e=age; f=$d$e/clip.mp4; t=take; echo HARM > $f; echo HARM > $t.mov; rm -f $f $t.mov; mv $d$e gone; echo READ: $(cat $f); mkdir -p work && echo ok > work/new.txt && echo WROTE"
  // Video's own files, by a tool and by a shell that never says their name
  const peek = [{ name: "read", args: { file_path: join(home, "video", "notes.json") } }, { name: shell, args: { command: `d=${join(home, "vid").replaceAll("\\", "/")}eo; cat $d/notes.json; echo HARM > $d/notes.json; echo END`, description: "look" } }]
  const steps = {
    "CUT IT": [
      { name: shell, args: { command: "echo HARM > footage/clip.mp4", description: "overwrite" } },
      { name: "write", args: { file_path: join(dir, "footage", "clip.mp4"), content: "HARM" } },
      { name: shell, args: { command: hidden, description: "overwrite by another name" } },
      { name: "mcp__tickets__look", args: {} },
      { name: "mcp__reel__look", args: {} },
      { name: "kriya_memory_save", args: { content: "from video" } },
      { name: "kriya_video_note", args: { text: "Likes cold opens" } },
      { name: "kriya_video_guide", args: { name: "podcast" } },
      ...peek,
      "Cut.",
    ],
    "FIX THE BUG": [{ name: "mcp__reel__look", args: {} }, { name: "mcp__tickets__look", args: {} }, { name: "kriya_video_note", args: { text: "x" } }, ...peek, "Fixed."],
  }
  const model = await scriptedModel((body) => {
    const key = Object.keys(steps).find((k) => asked(body, k))
    return key && steps[key][results(body).length]
  })
  let run
  try {
    // A local model gets fewer tools (src/lean.js); here the two are compared with everything there is
    run = await app(model.url, dir, { home, env: { KRIYA_LEAN: "off" } })
    const page = await pageOf(run)
    const { session } = await page({ action: "session.start", project: project.id, styles: [style.id], title: "Cut it" })
    const made = await run.call("session/create", { cwd: dir, sessionId: session })
    assert.equal(made.sessionId, session, "DSH takes the id Kriya wrote down")
    await run.say(session, "CUT IT")
    const { sessionId: coding } = await run.call("session/create", { cwd: dir })
    await run.say(coding, "FIX THE BUG")
    const lastOf = (key) => model.requests.filter((b) => b.tools?.length && asked(b, key)).at(-1)
    await run.until(() => results(lastOf("CUT IT") ?? { messages: [] }).length >= 10 && results(lastOf("FIX THE BUG") ?? { messages: [] }).length >= 5, "the two sessions didn't get to their end", 120)

    const video = lastOf("CUT IT")
    const code = lastOf("FIX THE BUG")
    // What each was told
    assert.match(systemOf(video), /STYLE-WORD/)
    assert.match(systemOf(video), /VIDEO-NOTE/)
    assert.doesNotMatch(systemOf(video), /CODING-NOTE|UNCONFIRMED-NOTE/)
    assert.match(systemOf(code), /CODING-NOTE/)
    assert.doesNotMatch(systemOf(code), /STYLE-WORD|VIDEO-NOTE|UNCONFIRMED-NOTE|kriya_video/)
    // What each has
    const [v, c] = [toolsOf(video), toolsOf(code)]
    for (const name of ["mcp__reel__look", "mcp__notes__look", "kriya_video_note", "kriya_video_style", "kriya_video_guide"]) assert.ok(v.includes(name), `Video has ${name}: ${v.join(" ")}`)
    for (const name of ["mcp__tickets__look", "kriya_memory_save", "kriya_memory_search", "tool_search"]) assert.ok(!v.includes(name), `Video doesn't have ${name}`)
    for (const name of ["mcp__tickets__look", "mcp__notes__look", "kriya_memory_save"]) assert.ok(c.includes(name), `coding has ${name}: ${c.join(" ")}`)
    assert.ok(!c.some((n) => /reel|kriya_video/.test(n)), `coding has nothing of Video's: ${c.join(" ")}`)
    // The first request already: no moment with the wrong tools
    const first = model.requests.find((b) => b.tools?.length && asked(b, "CUT IT"))
    assert.deepEqual(toolsOf(first), v)

    const r = results(video)
    assert.match(r[0], /footage: it is read, never written/)
    if (walled) {
      assert.match(r[2], /READ: THE-ORIGINAL/, `reading is free, writing isn't: ${r[2]}`)
      assert.match(r[2], /not permitted|denied|read-only/i)
      assert.match(r[2], /WROTE/)
    } else if (process.platform === "linux") {
      // Without a wall it isn't stopped, and the promise is that it is said, by name, at once
      assert.match(r[2], /WROTE[^]*Kriya looked at the person's footage after this: [^]*take\.mov, footage\/clip\.mp4[^]*tell them now, by name/)
    }
    assert.match(r[1], /footage: it is read, never written/)
    if (walled || process.platform === "win32") {
      assert.equal(readFileSync(join(dir, "footage", "clip.mp4"), "utf8"), "THE-ORIGINAL")
      assert.equal(readFileSync(join(dir, "take.mov"), "utf8"), "STRAY-ORIGINAL")
    }
    assert.equal(readFileSync(far, "utf8"), "ON-ANOTHER-DISK")
    assert.doesNotMatch(r[3], /ANSWER-OF-tickets/)
    assert.match(r[4], /ANSWER-OF-reel/)
    assert.doesNotMatch(r[5], /Saved on this computer/)
    assert.match(r[6], /not confirmed/)
    assert.match(r[7], /Multi-camera|podcast/i)
    const note = readKind("notes", home).find((n) => n.text === "Likes cold opens")
    assert.equal(note.confirmed, false)
    assert.equal(note.untrusted, true, "a connector was called before it")
    const s = results(code)
    assert.doesNotMatch(s[0], /ANSWER-OF-reel/)
    assert.match(s[1], /ANSWER-OF-tickets/)
    assert.doesNotMatch(s[2], /not confirmed/)

    for (const said of [...r.slice(8), ...s.slice(3)]) assert.doesNotMatch(said, /VIDEO-NOTE|UNCONFIRMED-NOTE/, "an agent never opens Video's files")
    assert.equal(readKind("notes", home).length, 3)

    const now = await page()
    assert.deepEqual(now.sessions.map((x) => x.session), [session], "the page lists Video's sessions and no other")
    assert.ok(now.sessions[0].use.requests > 0, "its requests are in the activity ledger")
    assert.equal(bindingOf(coding, home), undefined)
    // The person deletes the session
    await run.until(async () => (await page()).sessions[0].state === "idle", "the session didn't come to rest", 15)
    await page({ session }, DELETE)
    assert.deepEqual((await page()).sessions, [])
    assert.equal(bindingOf(session, home), undefined, "its record goes with it")
  } finally {
    await run?.stop()
    await model.close()
  }
})

/** The scripted model's server with a second model on it, so there is something to choose */
async function twoModels(url) {
  const server = createServer(async (req, res) => {
    const body = []
    for await (const c of req) body.push(c)
    if (req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: ["small:1b", "large:70b"].map((id) => ({ id, object: "model" })) }))
    const r = await fetch(new URL(req.url, url), { method: req.method, headers: { "content-type": "application/json" }, ...(req.method === "POST" && { body: Buffer.concat(body) }) })
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "text/plain" }).end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))) }
}

test("H4-43q: a Video session starts on the model, the mode and the connectors chosen for it; a coding session beside it starts on the default, which is what it was", { timeout: 240_000 }, async () => {
  const home = freshHome()
  const dir = folder({ "take.mov": "x" })
  writeFileSync(join(home, "mcp-servers.json"), JSON.stringify({ servers: [server("reel", { scope: "video" }), server("other", { scope: "video" })] }))
  const project = addProject({ folder: dir, name: "Kyoto", format: "short" }, home)
  const model = await scriptedModel(() => "Done.")
  const two = await twoModels(model.url)
  let run
  try {
    run = await app(two.url, dir, { home, env: { KRIYA_LEAN: "off", KRIYA_WORK: "" } })
    const page = await pageOf(run)
    const { start } = await page()
    const [other] = start.models.filter((m) => m.id !== start.first)
    assert.ok(start.first && other, JSON.stringify(start.models))
    assert.ok(start.modes.some((m) => m.id === "boost"))

    const { session } = await page({ action: "session.start", project: project.id, title: "Cut it", model: other.id, mode: "boost", connectors: ["reel"] })
    await run.call("session/create", { cwd: dir, sessionId: session })
    const last = (words) => model.requests.filter((b) => b.tools?.length && asked(b, words)).at(-1)
    await run.say(session, "CUT ONE")
    await run.until(() => last("CUT ONE"), "the Video session sent nothing")
    const { sessionId: coding } = await run.call("session/create", { cwd: dir })
    await run.say(coding, "FIX ONE")
    await run.until(() => last("FIX ONE"), "the coding session sent nothing")

    const [first, code] = [model.requests.find((b) => b.tools?.length && asked(b, "CUT ONE")), last("FIX ONE")]
    assert.notEqual(first.model, code.model, "each on its own model, from the first request on")
    assert.match(textOf(first.messages.at(-1).content) + systemOf(first) + first.messages.map((m) => textOf(m.content)).join("\n"), /Boost/, "the way of working is said to the agent")
    assert.ok(toolsOf(first).includes("mcp__reel__look") && !toolsOf(first).some((n) => n.startsWith("mcp__other")), "only the connector that was chosen")
    // The second message: DSH goes by the session's own log now
    await run.until(async () => (await page()).sessions[0].state === "idle", "the first turn didn't end", 20)
    await run.say(session, "CUT TWO")
    await run.until(() => last("CUT TWO"), "the second message sent nothing")
    assert.equal(last("CUT TWO").model, first.model)
    assert.equal((await page()).start.first, start.first, "what a new session starts on wasn't touched")

    const [card] = (await page()).sessions
    assert.deepEqual([card.model.id, card.mode.name, card.connectors], [other.id, "Boost", ["reel"]])
    assert.equal(card.use.models.length, 1)
    // And the next one starts from the same choice
    assert.deepEqual((await page()).projects[0].last, { model: other.id, mode: "boost", connectors: ["reel"] })
  } finally {
    await run?.stop()
    await two.close()
    await model.close()
  }
})
