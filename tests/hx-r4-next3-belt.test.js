import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { toolsToHide } from "../plugins/loop/index.js"
import { ROUTES, handlers } from "../plugins/skills/index.js"
import { HEAVY_FAMILIES, heavyFamilies, leadBelt, smartDeny as deny } from "../src/lean.js"
import { editingSkills, noteEditing, offFor, readSwitches, safeRealpath, setSkillSwitch, switchProvider } from "../src/skill-switches.js"
import { startFakeKriya } from "./fake-kriya.js"
import { milestonesFile } from "../src/milestones.js"
import { app, compacting, textOf } from "./fixtures/hx/app.js"
import { kriya, toolNames } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-25 (Harness 4.x Wave N3): tools and skills that fit the job, on a belt that only grows until a compaction.

const ON = { KRIYA_CONTEXT_ENGINE: "on" }
const smartDeny = (names, text, options) => deny(names, text, { env: ON, ...options })
const NEW = ["workflow", "schedule_create", "schedule_update", "session_search", "session_event_search", "subagent_fork", "kriya_milestones"]
const PROMPTS = {
  workflow: {
    need: ["Write a workflow that reviews every module", "Run ten agents in parallel over the packages", "Audit the whole codebase for unsafe casts"],
    not: ["Fix the date parser in src/date.js", "What does the retry function return?", "Rename userId to accountId in this file"],
  },
  schedule_create: {
    need: ["Remind me tomorrow to check the logs", "Schedule a run of the tests every morning", "Check the build again in 20 minutes"],
    not: ["Fix the date parser in src/date.js", "Explain what this regex matches", "Add a null check to loadConfig"],
  },
  session_search: {
    need: ["What did we decide about caching last week?", "Continue where the previous session stopped", "You fixed this yesterday, find how"],
    not: ["Fix the date parser in src/date.js", "Add a null check to loadConfig", "Write a test for the queue"],
  },
  subagent_fork: {
    need: ["Fork a subagent to look into the flaky test", "Delegate the docs to a helper", "Try both ideas in parallel"],
    not: ["Fix the date parser in src/date.js", "Explain what this regex matches", "Write a test for the queue"],
  },
  kriya_milestones: {
    need: ["Split this into milestones", "Port the entire app from Express to Fastify", "Build a booking app from scratch"],
    not: ["Fix the date parser in src/date.js", "Explain what this regex matches", "Rename userId to accountId in this file"],
  },
}

test("H4-25a: each new family comes with three requests that need it and stays away from three that don't", () => {
  for (const [name, { need, not }] of Object.entries(PROMPTS)) {
    for (const text of need) assert.deepEqual(smartDeny([name], text), [], `${name}: ${text}`)
    for (const text of not) assert.deepEqual(smartDeny([name], text), [name], `${name}: ${text}`)
  }
  assert.deepEqual(smartDeny(NEW, "Fix the date parser in src/date.js"), NEW)
  // What a schedule or an earlier session is read or removed with isn't heavy
  assert.deepEqual(smartDeny(["schedule_list", "schedule_delete", "subagent", "read", "bash"], "Fix the date parser"), [])
  for (const name of NEW) assert.equal(heavyFamilies(ON).filter(([tool]) => tool.test(name)).length, 1, `${name} is in one family`)
  assert.deepEqual(smartDeny(NEW, "ఈ ఫైల్‌లోని లోపాన్ని సరిచేయి", { tuned: true }), [], "a script the words can't judge hides nothing")
})

test("H4-25b: ten messages in turn about the page and the code change the belt once; a compaction starts it over with what is in use", () => {
  const names = ["read", "browser_open", "browser_read", "workflow", "schedule_create", "gh_pr_write"]
  const belt = leadBelt(ON)
  const shown = (key, text) => names.filter((n) => !belt.deny(names, text, { key }).includes(n)).join()
  const seen = Array.from({ length: 10 }, (_, i) => shown("0:0", i % 2 ? "Open the page in the browser and look" : "Fix the date parser in src/date.js"))
  assert.equal(seen.filter((s, i) => i && s !== seen[i - 1]).length, 1, seen.join(" | "))
  assert.equal(seen.at(-1), "read,browser_open,browser_read")
  shown("0:0", "Remind me tomorrow")
  belt.used("browser_open")
  assert.equal(shown("0:1", "ok, go on"), "read,browser_open,browser_read", "what the work was using stays, the reminder goes")
  assert.equal(shown("0:2", "Fix the date parser"), "read", "nothing in use, nothing kept")
})

test("H4-25h: with the context engine off, the four old families, worked out again at every message, for the lead and for a builder", () => {
  assert.deepEqual(heavyFamilies({}), HEAVY_FAMILIES)
  assert.equal(HEAVY_FAMILIES.length, 5)
  assert.deepEqual(deny(NEW, "Fix the date parser", { env: {} }), [])
  const belt = leadBelt({})
  assert.deepEqual(belt.deny(["browser_open", ...NEW], "Open the page in the browser", { key: "0:0" }), [])
  belt.used("browser_open")
  assert.deepEqual(belt.deny(["browser_open", ...NEW], "Fix the date parser", { key: "0:0" }), ["browser_open"])
  const step = { title: "Fix the date parser", doneWhen: "npm test passes", files: ["src/date.js"] }
  assert.deepEqual(toolsToHide(["browser_open", ...NEW], step, {}), ["browser_open"])
  assert.deepEqual(toolsToHide(["browser_open", ...NEW], step, ON), ["browser_open", ...NEW])
})

test("H4-25c: Kriya's editing skills are left out of a project with no footage, said so, and one comes back by name", async () => {
  const home = freshHome()
  const on = { KRIYA_CONTEXT_ENGINE: "on", KRIYA_EDIT: "on" }
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-belt-")))
  const all = editingSkills()
  assert.equal(all.length, 18)
  assert.ok(all.every((n) => n.startsWith("kriya-edit-")))
  assert.deepEqual([...offFor(dir, on)], all.map((n) => [n, "auto"]))
  for (const env of [{}, { KRIYA_EDIT: "on" }, { KRIYA_CONTEXT_ENGINE: "on" }]) assert.deepEqual([...offFor(dir, env)], [], JSON.stringify(env))
  assert.deepEqual(readSwitches(), { everywhere: [], projects: {} }, "nothing was written for it")
  setSkillSwitch(dir, all[0], "on")
  assert.equal(offFor(dir, on).has(all[0]), false)
  assert.equal(offFor(dir, on).size, 17)
  setSkillSwitch(dir, all[0], "off-here")
  assert.equal(offFor(dir, on).get(all[0]), "here")
  // Footage in the project, a Studio project of it, or a request for a video: they are all there
  const film = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-film-")))
  mkdirSync(join(film, "raw"))
  writeFileSync(join(film, "raw", "take 1.MOV"), "")
  assert.equal(offFor(film, on).size, 0)
  const studio = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-studio-")))
  mkdirSync(join(home, "edit"), { recursive: true })
  writeFileSync(join(home, "edit", "projects.json"), JSON.stringify([{ id: "p", name: "Reel", file: join(studio, "reel.kriya-edit") }]))
  assert.equal(offFor(studio, on).size, 0)
  const asked = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-asked-")))
  noteEditing(asked, "Fix the date parser")
  assert.equal(offFor(asked, on).size, 18)
  noteEditing(asked, "Cut a 30 second reel from ~/Movies/trip.mp4")
  assert.equal(offFor(asked, on).size, 0)
  const telugu = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-te-")))
  noteEditing(telugu, "ఈ వీడియోను కత్తిరించు")
  assert.equal(offFor(telugu, on).size, 0)
  // node_modules isn't the person's footage
  const code = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-code-")))
  mkdirSync(join(code, "node_modules", "x"), { recursive: true })
  writeFileSync(join(code, "node_modules", "x", "demo.mp4"), "")
  assert.equal(offFor(code, on).size, 18)
  const said = await kriya(["skills"], code, { KRIYA_HOME: home, KRIYA_EDIT: "on" })
  assert.match(said.stdout, /18 kriya-edit skills are left out of this project: it has no video or audio\. kriya skills on <name> brings one back/)
  const back = await kriya(["skills", "on", all[1]], code, { KRIYA_HOME: home, KRIYA_EDIT: "on" })
  assert.match(back.stdout, /17 kriya-edit skills are left out/)
  assert.doesNotMatch((await kriya(["skills"], film, { KRIYA_HOME: home, KRIYA_EDIT: "on" })).stdout, /left out/)
})

test("H4-25d: the rank-0 provider reports them and the Skills page shows them as left out", async () => {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-belt-")))
  const before = { ...process.env }
  Object.assign(process.env, { KRIYA_CONTEXT_ENGINE: "on", KRIYA_EDIT: "on" })
  try {
    const rows = await switchProvider().list({ cwd: dir })
    assert.equal(rows.length, 18)
    assert.ok(rows.every((r) => r.rank === 0 && r.invocation.modelInvocable === false && /no video or audio/.test(r.description)))
    const [name] = editingSkills()
    const page = await handlers(() => dir, {}, { list: async () => [{ name, description: "Cuts", locator: { version: "1" } }], get: async () => undefined })[ROUTES.list](new Request("http://x/"))
    assert.equal(page.skills.find((s) => s.name === name).state, "off-auto")
  } finally {
    process.env = before
  }
  assert.match(readFileSync(join(ROOT, "plugins", "skills", "client.js"), "utf8"), /off-auto/)
})

const POSIX = { timeout: 300_000 }

test("H4-25e: hidden tools and skills are absent from the requests, the belt changes once in ten messages, a compaction starts it over (real DSH)", POSIX, async () => {
  const home = freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-belt-")))
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" })
  git("init", "-q")
  writeFileSync(join(dir, "a.js"), "export const a = 1\n")
  // Signed in, on a hosted tier: a model on this computer gets a small fixed belt whatever the message says
  const fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], chat: (body) => ({ content: compacting(body) ? "## Current Work\n- the page" : "Done." }) })
  const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })
  assert.equal(login.code, 0, login.stderr)
  const [cut] = editingSkills()
  fake.state.skills = [cut, "kriya-plain"].map((id) => ({ id, name: id, description: `About ${id}`, version: "1", body: `# ${id}\n` }))
  const requests = () => fake.state.requests.filter((r) => r.path === "/chat/completions").map((r) => r.body)
  const web = await app(undefined, dir, { home, args: ["--kriya-presets"], env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_LOOP: "on", KRIYA_EDIT: "on", KRIYA_RECALL: "on", KRIYA_MODES3: "on", KRIYA_MILESTONES: "on" } })
  try {
    const { sessionId } = await web.call("session/create", { cwd: dir, agentPreset: "kriya-standard" })
    const turn = async (text) => {
      const from = requests().length
      await web.say(sessionId, text)
      return web.until(() => requests().slice(from).find((b) => b.tools?.length && !compacting(b)), text)
    }
    const first = await turn("Fix the date parser in a.js")
    const names = toolNames(first)
    for (const name of NEW) assert.ok(!names.includes(name), `${name} was sent: ${names.join(" ")}`)
    const skills = first.messages.map((m) => textOf(m.content)).filter((t) => t.includes("<available_skills>")).join("\n")
    assert.match(skills, /`kriya-/)
    assert.doesNotMatch(skills, /kriya-edit-/)
    const belts = [names.join()]
    for (let i = 1; i < 10; i++) belts.push(toolNames(await turn(i % 2 ? "Open the page in the browser and look" : "Now fix the date parser again")).join())
    assert.equal(belts.filter((b, i) => i && b !== belts[i - 1]).length <= 1, true, belts.map((b) => b.split(",").length).join())
    const grown = toolNames(await turn("Remind me tomorrow, and run ten agents in parallel"))
    assert.ok(grown.includes("schedule_create") && grown.includes("workflow"), grown.join(" "))
    // Still there for a message that doesn't call for them; what the latest message needs would outlive the compaction
    assert.deepEqual(toolNames(await turn("Fix the date parser in a.js")), grown)
    await web.until(async () => (await web.command(sessionId, "/compact"))?.result?.kind === "success", "/compact", 20)
    const after = toolNames(await turn("Fix the date parser in a.js"))
    assert.ok(!after.includes("schedule_create") && !after.includes("workflow"), after.join(" "))
    const telugu = toolNames(await turn("ఈ ఫైల్‌లోని లోపాన్ని సరిచేయి"))
    const told = requests().at(-1).messages.map((m) => textOf(m.content)).join("\n")
    assert.ok(told.includes(`\`${cut}\``), "and the editing skills")
    // Quick, picked for a short message, leaves milestones out by its own rule (src/work.js)
    for (const name of NEW.filter((n) => n !== "kriya_milestones")) assert.ok(telugu.includes(name), `${name}: ${telugu.join(" ")}`)
    const long = toolNames(await turn("Port the entire app from Express to Fastify"))
    for (const name of NEW) assert.ok(long.includes(name), `${name}: ${long.join(" ")}`)
    const chars = (body) => JSON.stringify(body.tools).length
    const last = requests().filter((b) => b.tools?.length).at(-1)
    const heavy = last.tools.filter((t) => NEW.includes(t.function.name))
    console.log(`H4-25e characters: first request's tools ${chars(first)}; the seven alone ${JSON.stringify(heavy).length}`)
    console.log(`H4-25e tools: first ${names.length}, grown ${grown.length}, after a compaction ${after.length}, Telugu ${telugu.length}`)
  } finally {
    await web.stop()
    await fake.close()
  }
})

test("H4-25f: a mode that is built on a tool keeps it: Marathon and the modes whose guidance names kriya_milestones", async () => {
  const { modeNeeds } = await import("../src/work.js")
  const env = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }
  assert.deepEqual(modeNeeds("marathon", NEW, env), ["kriya_milestones"])
  assert.deepEqual(modeNeeds("refactor", NEW, env), ["kriya_milestones"])
  assert.deepEqual(modeNeeds("quick", NEW, env), [])
  assert.deepEqual(modeNeeds(undefined, NEW, env), [])
})

test("H4-25g: milestones once shown stay through short messages, an open list keeps its tool, and a restarted app keeps the belt (real DSH)", POSIX, async () => {
  const home = freshHome()
  process.env.KRIYA_HOME = home
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-belt-")))
  execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" })
  writeFileSync(join(dir, "a.js"), "export const a = 1\n")
  const fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], chat: () => ({ content: "Done." }) })
  assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })).code, 0)
  const options = { home, args: ["--kriya-presets"], env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_LOOP: "on", KRIYA_MODES3: "on", KRIYA_WORK_MODES: "on", KRIYA_MILESTONES: "on" } }
  let web = await app(undefined, dir, options)
  const requests = () => fake.state.requests.filter((r) => r.path === "/chat/completions" && r.body.tools?.length).map((r) => r.body)
  const session = async () => (await web.call("session/create", { cwd: dir, agentPreset: "kriya-standard" })).sessionId
  const turn = async (id, text) => {
    const from = requests().length
    await web.say(id, text)
    return toolNames(await web.until(() => requests()[from], text))
  }
  // Hard work without a word of the milestones' own
  const HARD = "Fix the race condition in a.js"
  try {
    const long = await session()
    const shown = await turn(long, "Port the entire app from Express to Fastify")
    assert.ok(shown.includes("kriya_milestones") && shown.includes("kriya_swarm"), shown.join(" "))
    assert.deepEqual(await turn(long, "Fix the typo in a.js"), shown, "Quick takes neither milestones nor Swarm away again")
    await web.stop()
    web = await app(undefined, dir, options)
    await web.call("session/resume", { sessionId: long }).catch(() => {})
    assert.ok((await turn(long, HARD)).includes("kriya_milestones"), "called for before the restart")
    assert.ok(!(await turn(await session(), HARD)).includes("kriya_milestones"), "nothing calls for it")
    const file = milestonesFile(dir)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, milestones: [{ title: "Routes", done_when: "they answer", status: "open" }] }))
    assert.ok((await turn(await session(), HARD)).includes("kriya_milestones"), "the list is open")
    rmSync(file)
  } finally {
    await web.stop()
    await fake.close()
  }
})
