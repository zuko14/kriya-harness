import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { showTool } from "../plugins/loop/index.js"
import { browserTarget } from "../src/browser.js"
import { mediaMeta } from "../src/connector-media.js"
import { safeRealpath } from "../src/skill-switches.js"
import { personRun } from "../src/starter.js"
import { confirmedCheck } from "../src/verify.js"
import { kriya } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-18: the two ways to a scenario, the terminal and the session's tool. The person agrees to the exact
// steps first; the answer is code's.

const noBrowser = browserTarget() ? false : "no Chrome or Chromium on this computer"
const git = (dir, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" }).trim()
function site() {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-scenario-ways-")))
  cpSync(join(ROOT, "tests", "fixtures", "scenario", "site"), dir, { recursive: true })
  git(dir, "init", "-q")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  writeFileSync(join(dir, "booking.js"), 'document.querySelector("h1").textContent = "Book your table"\n')
  return dir
}
const STEPS = ['see "Book your table"']

function session(dir, pick, { readOnly = false } = {}) {
  const asked = []
  const ran = []
  const host = {
    cwd: async () => dir,
    lead: () => true,
    readOnly: () => readOnly,
    run: (command, _exec, workdir, limits) => (ran.push(command), personRun(command, { ...limits, workdir })),
    questions: () => ({ ask: async ({ questions }) => (asked.push(questions[0]), { answers: [{ id: questions[0].id, selected: [pick(questions[0])] }] }) }),
  }
  const exec = { agent: { id: "a1" }, signal: new AbortController().signal, name: "show_it_works" }
  return { tool: showTool(host), exec, asked, ran, host }
}
const text = (tool, value) => tool.output.render({}, value)[0].text

test("H4-18i: the tool replays only what the person agreed to, and says what the browser did", { timeout: 120_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = site()
  const { tool, exec, asked } = session(dir, (q) => q.options[0].label)
  const value = await tool.execute({ name: "New title", steps: STEPS }, exec)
  assert.match(asked[0].detail, /1\. open "\/"\n2\. see "Book your table"/)
  assert.equal(value.outcome, "works now")
  assert.match(text(tool, value), /It works now, and didn't before[\s\S]*Before[^\n]*stopped at step 2 of 2[\s\S]*After[^\n]*all 2 steps/)
  // Agreed once: the same steps aren't asked again, other ones are
  await tool.execute({ name: "New title", steps: STEPS }, exec)
  assert.equal(asked.length, 1)
  await tool.execute({ name: "New title", steps: ['see "Book"'] }, exec)
  assert.equal(asked.length, 2)
  // Shown isn't kept
  assert.equal(confirmedCheck(dir), undefined)
})

test("H4-18i: without the person's yes nothing starts, and an app's command is shown to them word for word", async () => {
  freshHome()
  const dir = site()
  const app = "node server.js --port {port}"
  for (const s of [session(dir, (q) => q.options[1].label), session(dir, () => "something typed")]) {
    await assert.rejects(s.tool.execute({ name: "x", steps: STEPS, app }, s.exec), /didn't agree/)
    assert.match(s.asked[0].detail, /node server\.js --port \{port\}/)
    assert.deepEqual(s.ran, [])
  }
  const nobody = session(dir, () => "")
  nobody.host.questions = () => undefined
  await assert.rejects(nobody.tool.execute({ name: "x", steps: STEPS }, nobody.exec), /kriya verify scenario/)
  const readOnly = session(dir, (q) => q.options[0].label, { readOnly: true })
  await assert.rejects(readOnly.tool.execute({ name: "x", steps: STEPS }, readOnly.exec), /read-only/)
  assert.equal(readOnly.asked.length, 0)
})

test("H4-18i: with inline UI both pictures are shown in the chat", { timeout: 60_000, skip: noBrowser }, async () => {
  const home = freshHome()
  const dir = site()
  process.env.KRIYA_INLINE_UI = "on"
  try {
    const { tool, exec } = session(dir, (q) => q.options[0].label)
    const value = await tool.execute({ name: "New title", steps: STEPS }, exec)
    const meta = tool.output.presentationMeta({}, value)
    assert.equal(meta.files.length, 2)
    assert.match(meta.files[0], /^before-/)
    assert.match(meta.files[1], /^after-/)
    for (const f of meta.files) assert.ok(existsSync(join(dir, "kriya-media", f)))
    assert.doesNotMatch(git(dir, "status", "--porcelain"), /kriya-media/)
    assert.deepEqual(mediaMeta({ content: [{ text: text(tool, value) }] }).files, meta.files)
    // The card says what the browser did, in code's words, whatever the agent writes above it
    assert.match(meta.note, /^"New title": It works now, and didn't before\.\n {2}Before[^\n]*stopped[^\n]*\n {2}After[^\n]*all 2 steps$/)
    assert.ok(existsSync(join(home, "connectors", "media.json")))
  } finally {
    delete process.env.KRIYA_INLINE_UI
  }
})

test("H4-18j: in the terminal: replayed, replayed again by itself, kept by the person only", { timeout: 180_000, skip: noBrowser }, async () => {
  const home = freshHome()
  const dir = site()
  const go = (args, env = {}) => kriya(["verify", "scenario", ...args], dir, { KRIYA_HOME: home, ...env })
  const first = await go(["New title", ...STEPS])
  assert.equal(first.code, 0, first.stderr)
  assert.match(first.stdout, /It works now, and didn't before/)
  assert.match(first.stdout, /before\.png/)
  assert.match(first.stdout, /kriya verify scenario keep/)
  assert.match((await go([])).stdout, /"New title": It works now/)
  const agent = await go(["keep"], { KRIYA_AGENT_SHELL: "1" })
  assert.equal(agent.code, 1)
  assert.match(agent.stderr, /yours alone/)
  assert.equal(confirmedCheck(dir), undefined)
  const kept = await go(["keep"])
  assert.equal(kept.code, 0, kept.stderr)
  assert.match(kept.stdout, /starter check: 1 behaviour/)
  assert.equal(confirmedCheck(dir).starter.behaviours[0].name, "New title")
  writeFileSync(join(dir, "booking.js"), "\n")
  const broken = await go([])
  assert.equal(broken.code, 1)
  assert.match(broken.stdout, /doesn't work yet/)
  assert.match((await go(["x", "make it nice"])).stderr, /can't replay "make it nice"/)
})
