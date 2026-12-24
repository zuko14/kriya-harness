import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { addServer, readServers } from "../src/my-mcp.js"
import { safeRealpath } from "../src/skill-switches.js"
import { USAGE, videoCommand } from "../src/video-cli.js"
import { bind, bindingOf, listBindings } from "../src/video-session.js"
import { addNote, addStyle, readKind, videoDir } from "../src/video-store.js"
import { startFakeKriya } from "./fake-kriya.js"
import { scriptedModel, textOf } from "./fixtures/hx/app.js"
import { kriya } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-42z (Harness 4.x Video): `kriya video`, and a session it starts, signed in and in Standalone Mode, on the pinned DSH
// with a stand-in for Kriya and for the model. Nothing leaves this machine.

const tmp = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-vcli-")))
function terminal(home) {
  const runs = []
  const command = async (...args) => {
    const said = []
    const real = process.stderr.write
    process.stderr.write = (t) => (said.push(String(t).trimEnd()), true)
    try {
      const code = await videoCommand(args, { say: (t) => said.push(t), run: async (...r) => (runs.push(r), 7), home, env: { PATH: home } })
      return { code, said: said.join("\n") }
    } finally {
      process.stderr.write = real
    }
  }
  return { command, runs }
}

test("H4-42z: a project from the first folder to its session, in a terminal", async () => {
  const home = freshHome()
  const { command, runs } = terminal(home)
  const ok = async (...args) => {
    const r = await command(...args)
    assert.equal(r.code, 0, `${args.join(" ")}: ${r.said}`)
    return r.said
  }
  const wrong = async (re, ...args) => {
    const r = await command(...args)
    assert.equal(r.code, 1, args.join(" "))
    assert.match(r.said, re)
  }
  const dir = tmp()
  writeFileSync(join(dir, "take.mov"), "x")
  assert.match(await ok(), /No projects yet/)
  await ok("add", join(dir, "film"), "--make", "--name", "Kyoto", "--format", "long")
  await ok("footage", "kyoto", join(dir, "take.mov"))
  assert.match(await ok("show", "Kyoto"), /Footage, for sessions to read only:[^]*footage\/take\.mov[^]*need ffprobe/)
  await ok("style", "new", "--from", "short", "--name", "House", "--set", "loudness=-16", "--set", "dos=Breathe; Room tone")
  const style = readKind("styles", home)[0]
  assert.deepEqual([style.loudness, style.dos, style.confirmed], [-16, ["Breathe", "Room tone"], true])
  await ok("use", "Kyoto", "House")
  assert.match(await ok("show", "Kyoto"), /Styles: House/)
  assert.match(await ok("style", "House"), /-16 LUFS/)
  await ok("note", "No whip pans", "--project", "Kyoto")
  assert.match(await ok("notes"), /No whip pans {2}\(only Kyoto\)/)
  assert.equal((await command("run", "Kyoto", "A", "reel", "--style", "House", "--mode", "read")).code, 7, "the session's own exit code")
  assert.equal((await command("run", "Kyoto", "A reel")).code, 7)
  const project = readKind("projects", home)[0]
  assert.deepEqual(runs, [[join(dir, "film"), `${project.id}:${style.id}`, "A reel", "read"], [join(dir, "film"), project.id, "A reel", undefined]])
  await bind({ project: project.id, tools: [], title: "A reel" }, home)
  assert.match(await ok("sessions"), /Kyoto: A reel/)
  await wrong(/full|ask, auto or read/, "run", "Kyoto", "A reel", "--mode", "full")
  await wrong(/Say what the video should be/, "run", "Kyoto")
  await wrong(/There is no project/, "show", "Osaka")
  await wrong(/no option/, "show", "Kyoto", "--force")
  await wrong(/no "dance"/, "dance")
  await wrong(/A style has no sparkle/, "style", "edit", "House", "--set", "sparkle=1")
  await ok("style", "copy", "House")
  await ok("style", "edit", "House copy", "--set", "name=House")
  await wrong(/2 styles are called House/, "use", "Kyoto", "House")
  await ok("remove", "Kyoto")
  assert.equal(readFileSync(join(dir, "film", "footage", "take.mov"), "utf8"), "x")
  assert.match(await ok("tools"), /missing +FFmpeg[^]*Install it yourself/)
})

test("H4-42z: what an agent wrote is confirmed by its id, after reading where that is asked; a damaged store stops the command", async () => {
  const home = freshHome()
  const { command } = terminal(home)
  const s = addStyle({ name: "Web look" }, { home, agent: { session: "s", untrusted: true } })
  const n = addNote({ text: "plain" }, { home, agent: { session: "s" } })
  await command("add", tmp())
  const project = readKind("projects", home)[0].id
  assert.match((await command("use", project, "Web look")).said, /isn't confirmed yet/)
  assert.match((await command("styles")).said, /not confirmed, written after reading the web or a connector/)
  assert.equal((await command("confirm", s.id)).code, 1)
  assert.equal((await command("confirm", s.id, "--read")).code, 0)
  assert.equal((await command("confirm", n.id)).code, 0)
  assert.equal((await command("pin", n.id)).code, 0)
  assert.equal((await command("forget", n.id)).code, 0)
  assert.equal((await command("confirm", "../x")).code, 1)
  for (const [kind, sub] of [["projects", "list"], ["styles", "styles"], ["notes", "notes"], ["guides", "guides"]]) {
    writeFileSync(join(videoDir(home), `${kind}.json`), "{")
    const r = await command(sub)
    assert.equal(r.code, 1, sub)
    assert.match(r.said, /can't be read/)
  }
})

test("H4-42z: a connector added here is Video's and asks; a folder is looked at before it is added", async () => {
  const home = freshHome()
  const { command } = terminal(home)
  const of = (id) => readServers(home).find((s) => s.id === id)
  await command("connect", "shots", "--", "node", "shots.js", "--flag")
  await command("connect", "stock", "--url", "https://stock.example/mcp")
  assert.deepEqual([of("shots").scope, of("shots").trust, of("shots").args], ["video", "ask", ["shots.js", "--flag"]])
  assert.deepEqual([of("stock").scope, of("stock").trust], ["video", "ask"])
  assert.equal((await command("connect", "bad", "--url", "http://stock.example/mcp")).code, 1)
  addServer({ id: "tickets", name: "tickets", transport: "http", url: "https://tickets.example/mcp", trust: "ask" }, home)
  assert.doesNotMatch((await command("connectors")).said, /tickets/)
  assert.equal((await command("unshare", "tickets")).code, 1)
  await command("share", "tickets")
  assert.equal(of("tickets").scope, "both")
  await command("unshare", "tickets")
  assert.ok(!of("tickets").scope)
  assert.equal((await command("unshare", "shots")).code, 1, "Video's own never becomes a coding one this way")
  const dir = tmp()
  mkdirSync(join(dir, "punchy"))
  writeFileSync(join(dir, "punchy", "SKILL.md"), "---\nname: punchy\ndescription: Punchy reels\n---\nCut on the verb.\n")
  const { said } = await command("guides", "look", dir)
  assert.match(said, /Nothing was added/)
  assert.equal(readKind("guides", home).length, 0)
  assert.equal((await command("guides", "add", dir)).code, 1)
  assert.equal((await command("guides", "add", dir, said.split(" ").at(-1))).code, 0)
  assert.equal((await command("guides", "remove", readKind("guides", home)[0].id)).code, 0)
  assert.equal((await command("guides", "look", "https://example.com/x")).code, 1)
  assert.match(USAGE, /asks before it acts/)
})

test("H4-42z: the whole command is the person's: a session's shell gets none of it", { timeout: 60_000 }, async () => {
  const home = freshHome()
  for (const args of [["video"], ["video", "styles"], ["video", "confirm", "s00000000", "--read"], ["video", "connect", "x", "--", "node"], ["video", "run", "x", "y"]]) {
    const r = await kriya(args, ROOT, { KRIYA_HOME: home, KRIYA_AGENT_SHELL: "1" })
    assert.equal(r.code, 1, args.join(" "))
    assert.match(r.stderr, /yours alone/)
  }
  assert.equal(readServers(home).length, 0)
  const help = await kriya(["video", "help"], ROOT, { KRIYA_HOME: home })
  assert.ok(help.stdout.includes("kriya video [list]"))
})

/** Both ways in, the same session: what it was told and what it could call */
async function started({ signedIn }) {
  const home = freshHome()
  const dir = tmp()
  mkdirSync(join(dir, "footage"))
  writeFileSync(join(dir, "footage", "clip.mp4"), "CLIP")
  addStyle({ name: "House", pacing: "STYLE-WORD" }, { home })
  const command = (args, env) => kriya(args, dir, { KRIYA_HOME: home, ...env })
  let model, fake
  try {
    let requests
    if (signedIn) {
      fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], chat: () => ({ content: "Cut." }) })
      assert.equal((await command(["login", "--url", fake.url, "--no-browser"])).code, 0)
      requests = () => fake.state.requests.filter((r) => r.path === "/chat/completions").map((r) => r.body)
    } else {
      model = await scriptedModel(() => "Cut.")
      requests = () => model.requests
    }
    const env = signedIn ? {} : { KRIYA_STANDALONE: "on", KRIYA_LOCAL_MODEL: model.url }
    assert.equal((await command(["video", "add", dir, "--name", "Kyoto"], env)).code, 0)
    const video = await command(["video", "run", "Kyoto", "CUT IT", "--style", "House"], env)
    const coding = await command(["run", ...(signedIn ? [] : ["--standalone"]), "FIX IT"], { ...env, KRIYA_VIDEO: readKind("projects", home)[0].id })
    const of = (words) => requests().find((b) => b.tools?.length && b.messages.some((m) => m.role === "user" && textOf(m.content).includes(words)))
    return { home, video, coding, sent: of("CUT IT"), plain: of("FIX IT") }
  } finally {
    await fake?.close()
    await model?.close()
  }
}
for (const signedIn of [true, false])
  test(`H4-42z: kriya video run is a Video session ${signedIn ? "signed in" : "in Standalone Mode"}, and kriya run in the same folder is not, whatever its environment says`, { timeout: 120_000 }, async () => {
    const { home, video, coding, sent, plain } = await started({ signedIn })
    assert.equal(video.code, 0, video.stderr.slice(-1500))
    assert.equal(coding.code, 0, coding.stderr.slice(-1500))
    const [told, other] = [sent, plain].map((b) => b.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOf(m.content)).join("\n"))
    assert.match(told, /# Video\n[^]*STYLE-WORD/)
    assert.doesNotMatch(other, /# Video\n|STYLE-WORD/)
    const [has, hasNot] = [sent, plain].map((b) => b.tools.map((t) => t.function.name))
    assert.ok(has.includes("kriya_video_note"), has.join(" "))
    assert.ok(!has.some((n) => n.startsWith("kriya_memory")), "coding memory isn't there")
    assert.ok(!hasNot.some((n) => n.startsWith("kriya_video")))
    const [b, ...more] = listBindings(home)
    assert.deepEqual([b.name, b.styles[0].name, more.length], ["Kyoto", "House", 0])
    assert.ok(bindingOf(b.session, home).text.includes("STYLE-WORD"))
  })
