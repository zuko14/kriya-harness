import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { readSent } from "../src/egress.js"
import { addNever } from "../src/never-send.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"
import { spikeRun } from "./fixtures/hx/spike.js"

// Harness 4.0 Wave 2A on the real, pinned DSH with a scripted model. The fake provider keeps every request it gets, so
// what the record says can be held against what really arrived (H4-07), and what the shell ran against what CI runs (H4-10).

const win = process.platform === "win32"
const shell = win ? "pwsh" : "bash"
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: "ignore" })
const run = (command) => ({ name: shell, args: { command, description: "Run it" } })
function repo(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w2a-")))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  git(dir, "init", "-q")
  git(dir, "config", "core.autocrlf", "false")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

const PLAN = "The merger closes on the ninth of May.\nPIN 4417\n90z32\nOffer: 41 crore, final, ask Meera first\n"
const SECRET = ["The merger closes", "ninth of May", "PIN 4417", "90z32", "41 crore", "ask Meera", "nobody may see"]
// One line of each file that no other file has
const LINES = {
  "src/read.js": "export const wasReadByTheReadTool = 101",
  "src/found.js": "export const wasFoundByTheSearch = 202",
  "src/shell.js": "export const wasPrintedByTheShell = 303",
  "src/helper.js": "export const wasReadByTheHelper = 404",
  "src/globbed.txt": "this one was printed without being named",
  "src/unused.js": "export const wasNeverTouchedAtAll = 505",
}

test("H4-07q: every file text the provider got is on the record, and nothing of a never-send path got there: read, search, mention, shell, git, a program, a helper (real DSH)", { timeout: 300_000 }, async () => {
  const files = { ...Object.fromEntries(Object.entries(LINES).map(([f, l]) => [f, `${l}\n`])), "print.mjs": 'import { readFileSync, readdirSync } from "node:fs"\nfor (const f of readdirSync("src")) if (f.endsWith(".txt")) console.log(readFileSync(`src/${f}`, "utf8"))\ntry { console.log(readFileSync(["sec", "ret/plan.md"].join(""), "utf8")) } catch (e) { console.log("closed:", e.code) }\n' }
  const dir = repo({ ...files, "secret/plan.md": "An older plan that nobody may see\n" })
  writeFileSync(join(dir, "secret", "plan.md"), PLAN)
  git(dir, "commit", "-qam", "newer")
  const home = freshHome()
  addNever("secret", dir, home)
  const steps = [
    { name: "read", args: { file_path: join(dir, "src/read.js") } },
    { name: "read", args: { file_path: join(dir, "secret/plan.md") } },
    { name: "grep", args: { pattern: "wasFoundByTheSearch|^90|merger|^PI" } },
    run(win ? "Get-Content src/shell.js" : "cat src/shell.js"),
    run(win ? "Get-Content secret/plan.md" : "cat secret/plan.md"),
    run("git log -p --all"),
    run("node print.mjs"),
    ...(win ? [] : [run("grep -rn '' s*/ ; tail -n +1 */*.md")]),
    { name: "subagent", args: { description: "Read a file", prompt: "HELPER: read src/helper.js and the plan" } },
  ]
  const helper = [
    { name: "read", args: { file_path: join(dir, "src/helper.js") } },
    { name: "read", args: { file_path: join(dir, "secret/plan.md") } },
    run(win ? "Get-ChildItem -Recurse *.md | Get-Content" : "cat $(find . -name '*.md')"),
  ]
  const chat = (body) => {
    if (!body.tools?.length) return { content: "Title" }
    const mine = JSON.stringify(body.messages.find((m) => m.role === "user")?.content ?? "").includes("HELPER:") ? helper : steps
    const next = mine[results(body).length]
    return next ? { toolCall: next } : { content: "Done." }
  }
  const { run: done, chats } = await spikeRun({ home, dir, chat, job: "Look around. Start with @secret/plan.md and @src/read.js", env: { KRIYA_LOOP: "off" } })
  assert.equal(done.code, 0, done.stderr.slice(-1500))
  const got = chats.map((c) => JSON.stringify(c.body))
  const helped = chats.filter((c) => JSON.stringify(c.body.messages.find((m) => m.role === "user")?.content ?? "").includes("HELPER:"))
  assert.ok(helped.length >= helper.length, "the helper really ran")
  const lead = results(chats.findLast((c) => c.body.tools?.length && !helped.includes(c)).body)
  assert.equal(lead.length, steps.length, lead.join("\n----\n"))
  assert.match(lead[1], /never-send list/)
  assert.match(lead[4], /never-send list/)

  // Zero bytes of the listed folder
  for (const text of got) assert.deepEqual(SECRET.filter((s) => text.includes(s)), [])

  // Every file whose line arrived is on the record, under the place it went to, and no other source file is
  const arrived = Object.entries(LINES).filter(([, line]) => got.some((t) => t.includes(line))).map(([f]) => f)
  const records = readdirSync(join(home, "egress")).filter((f) => f !== "never.json").map((f) => readSent(f.slice(0, -5), home))
  assert.equal(records.length, 1, "a helper's requests are in its session's record")
  const { sent } = records[0]
  assert.deepEqual([...new Set(sent.map((e) => e.to))], ["Kriya"])
  const noted = new Set(sent.map((e) => e.path))
  assert.deepEqual(arrived.filter((f) => !noted.has(f)), [], "nothing arrived that isn't on the record")
  for (const f of ["src/read.js", "src/found.js", "src/shell.js", "src/helper.js", "src/globbed.txt"]) assert.ok(arrived.includes(f), `${f} arrived`)
  assert.ok(![...noted].some((p) => p.includes("secret")))
  assert.doesNotMatch(JSON.stringify(records), /wasRead|printed without/)
})

test("H4-07r: with full access the shell has no wall, and a program that prints the file still gets none of it to the provider (real DSH)", { timeout: 300_000 }, async () => {
  const dir = repo({ "secret/plan.md": PLAN, "print.mjs": 'import { readFileSync } from "node:fs"\nconsole.log("it says:", readFileSync(["sec", "ret/plan.md"].join(""), "utf8"))\n' })
  const home = freshHome()
  addNever("secret", dir, home)
  const { run: done, chats } = await spikeRun({ home, dir, mode: "full", chat: (body) => (!body.tools?.length ? { content: "Title" } : results(body).length ? { content: "Done." } : { toolCall: run("node print.mjs") }) })
  assert.equal(done.code, 0, done.stderr.slice(-1500))
  const [printed] = results(chats.findLast((c) => c.body.tools?.length).body)
  assert.match(printed, /it says: \[not sent: on your never-send list\]/, "the program itself read the file")
  for (const c of chats) assert.deepEqual(SECRET.filter((s) => JSON.stringify(c.body).includes(s)), [])
})

test("H4-10j: a command the agent ran counts as run here when CI runs it too, with its real result (real DSH)", { timeout: 300_000 }, async () => {
  const dir = repo({
    ".github/workflows/ci.yml": "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node ok.js\n      - run: node bad.js\n      - run: node never.js\n",
    "ok.js": "",
    "bad.js": "process.exit(3)\n",
    "never.js": "",
  })
  const steps = [run("node ok.js"), run("node bad.js"), run("node ok.js | cat")]
  const { run: done, chats, home } = await spikeRun({ dir, env: { KRIYA_REPO_TOOLS: "on" }, chat: (body) => (!body.tools?.length ? { content: "Title" } : steps[results(body).length] ? { toolCall: steps[results(body).length] } : { content: "Done." }) })
  assert.equal(done.code, 0, done.stderr.slice(-1500))
  assert.equal(results(chats.findLast((c) => c.body.tools?.length).body).length, 3)
  process.env.KRIYA_HOME = home
  const { ciDiff } = await import("../src/ci.js")
  assert.deepEqual((await ciDiff(dir)).commands.map((c) => [c.run, c.state]), [["node ok.js", "passed"], ["node bad.js", "failed"], ["node never.js", "never"]])
})
