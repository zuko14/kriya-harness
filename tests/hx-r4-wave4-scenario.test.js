import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { browserTarget } from "../src/browser.js"
import { beforeAndAfter, comparison, keepScenario, parseSteps, readScenario, replay, ScenarioError, scenarioOf } from "../src/scenario.js"
import { safeRealpath } from "../src/skill-switches.js"
import { describe, personRun } from "../src/starter.js"
import { confirmCheck, confirmedCheck, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-18: show me it works (src/scenario.js). The person's own scenario, in plain words, replayed by code on
// the version before and the one after.

const noBrowser = browserTarget() ? false : "no Chrome or Chromium on this computer"
const FIXTURES = join(ROOT, "tests", "fixtures", "scenario")
const git = (dir, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" }).trim()
function project(name) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-scenario-")))
  cpSync(join(FIXTURES, name), dir, { recursive: true })
  git(dir, "init", "-q")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}
const WORKS = `document.querySelector("#booking").addEventListener("submit", (event) => {
  event.preventDefault()
  const f = event.target
  const answer = document.querySelector("#answer")
  answer.textContent = "Booked for " + f.name.value + " on " + f.date.value + ", " + f.table.value + (f.news.checked ? ", with news" : "")
  answer.hidden = false
})
`
const STEPS = ['open "index.html"', 'type "Asha" into "Name"', 'pick "2031-05-04" in "Date"', 'pick "Garden" in "Table"', 'tick "Send me news"', 'press "Book"', 'see "Booked for Asha on 2031-05-04, Garden, with news"', 'don\'t see "Error"']
const host = { run: personRun, waitMs: 3000 }

test("H4-18a: steps are read by code from plain words; anything else is refused with the words that work", () => {
  assert.deepEqual(parseSteps(STEPS), [
    { do: "open", path: "/index.html" },
    { do: "type", text: "Asha", into: "Name" },
    { do: "pick", text: "2031-05-04", into: "Date" },
    { do: "pick", text: "Garden", into: "Table" },
    { do: "tick", what: "Send me news" },
    { do: "press", what: "Book" },
    { do: "see", what: "Booked for Asha on 2031-05-04, Garden, with news" },
    { do: "not see", what: "Error" },
  ])
  // What a person types on a phone or pastes from a document: curly quotes, another verb, a full stop
  assert.deepEqual(parseSteps(["Go to /", "Click “Book”.", "I should see 'Thanks'", "do not see “Oops”"]), [{ do: "open", path: "/" }, { do: "press", what: "Book" }, { do: "see", what: "Thanks" }, { do: "not see", what: "Oops" }])
  // Without an address the scenario starts at the front page
  assert.deepEqual(parseSteps(['see "Hi"'])[0], { do: "open", path: "/" })
  assert.throws(() => parseSteps(["make sure it works"]), (e) => e instanceof ScenarioError && /make sure it works/.test(e.message) && /press "Book"/.test(e.message))
  assert.throws(() => parseSteps(["open https://example.com/"]), /this project's own/)
  assert.throws(() => parseSteps(["open //example.com/"]), /this project's own/)
  // Without anything to see there is nothing to decide
  assert.throws(() => parseSteps(["open /", 'press "Book"']), /see/)
  assert.throws(() => parseSteps([]), ScenarioError)
  assert.throws(() => parseSteps(Array(41).fill('see "x"')), /40/)
})

test("H4-18b: fails before, works after, fails again when the change is taken back", { timeout: 180_000, skip: noBrowser }, async () => {
  const home = freshHome()
  const dir = project("site")
  const first = readFileSync(join(dir, "booking.js"), "utf8")
  writeFileSync(join(dir, "booking.js"), WORKS)
  const scenario = scenarioOf({ name: "Book a table", steps: STEPS })

  const worked = await beforeAndAfter(dir, scenario, host)
  assert.equal(worked.before.ok, false)
  assert.match(worked.before.steps.at(-1).text, /^see "Booked for Asha/)
  assert.equal(worked.after.ok, true, JSON.stringify(worked.after))
  assert.equal(worked.outcome, "works now")
  const said = comparison(worked)
  assert.match(said, /Before[^\n]*stopped at step 7 of 8/)
  assert.match(said, /After[^\n]*all 8 steps/)
  // Both can be looked at, and neither is in the project
  for (const side of ["before", "after"]) assert.deepEqual([...readFileSync(worked[side].picture).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
  assert.equal(git(dir, "status", "--porcelain"), "M booking.js")
  assert.deepEqual(git(dir, "worktree", "list").split("\n").length, 1)
  assert.deepEqual(readdirSync(join(worktreeHome(home), "swarm")).flatMap((d) => readdirSync(join(worktreeHome(home), "swarm", d))), [])

  writeFileSync(join(dir, "booking.js"), first)
  const back = await beforeAndAfter(dir, scenario, { ...host, before: "HEAD" })
  assert.equal(back.after.ok, false)
  assert.equal(back.outcome, "doesn't work yet")
})

test("H4-18c: twenty replays give one identical result, on the version that works and on the one that doesn't", { timeout: 280_000, skip: noBrowser }, async () => {
  freshHome()
  const all = async (dir) => {
    const seen = new Set()
    for (let i = 0; i < 20; i++) {
      const { picture: _picture, ...result } = await replay(scenarioOf({ name: "Book", steps: STEPS }), { root: dir, ...host, waitMs: 2000 })
      seen.add(JSON.stringify(result))
    }
    return [...seen]
  }
  const [first, second] = [project("site"), project("site")]
  writeFileSync(join(second, "booking.js"), WORKS)
  const [broken, works] = await Promise.all([all(first), all(second)])
  assert.equal(broken.length, 1, broken.join("\n"))
  assert.equal(JSON.parse(broken[0]).ok, false)
  assert.equal(works.length, 1, works.join("\n"))
  assert.equal(JSON.parse(works[0]).ok, true)
})

test("H4-18l: a page that is busy for a moment is waited for; a button that works is never called covered or gone", { timeout: 60_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("site")
  writeFileSync(join(dir, "booking.js"), `${WORKS}document.querySelector("[name=news]").addEventListener("change", () => setTimeout(() => { for (const end = Date.now() + 1500; Date.now() < end; ); }, 0))\n`)
  const r = await replay(scenarioOf({ name: "Book", steps: STEPS }), { root: dir, ...host, waitMs: 700 })
  assert.equal(r.ok, true, JSON.stringify(r))
})

test("H4-18d: an app is started on a free port for each side and stopped again", { timeout: 180_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("app")
  writeFileSync(join(dir, "page.html"), readFileSync(join(dir, "page.html"), "utf8").replace("Pressed 0 times", "Pressed once"))
  const ports = []
  const run = (command, limits) => {
    ports.push(JSON.parse(Buffer.from(command.split(" ").at(-1), "base64url").toString()).port)
    return personRun(command, limits)
  }
  const result = await beforeAndAfter(dir, scenarioOf({ name: "Press", app: "node server.js", steps: ["open /", 'press "Press me"', 'see "Pressed once"'] }), { run })
  assert.equal(result.outcome, "works now", JSON.stringify(result))
  assert.equal(ports.length, 2)
  for (const port of ports) await assert.rejects(fetch(`http://127.0.0.1:${port}/`))

  // One that never answers is a reason, not a failed step
  const never = await replay(scenarioOf({ name: "Never", app: "node -e 0", steps: ['see "x"'] }), { root: dir, ...host })
  assert.equal(never.ok, undefined)
  assert.match(never.problem, /didn't start/)
})

test("H4-18e: what isn't there, is there twice, or can't be shown before is said, never guessed", { timeout: 180_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("site")
  const go = (steps) => replay(scenarioOf({ name: "x", steps }), { root: dir, ...host, waitMs: 700 })
  assert.match((await go(['press "Order"', 'see "x"'])).steps.at(-1).why, /nothing to press called "Order"/)
  writeFileSync(join(dir, "two.html"), "<button>Book</button><button>Book</button><p hidden>Secret</p>")
  assert.match((await go(["open two.html", 'press "Book"', 'see "x"'])).steps.at(-1).why, /2 things called "Book"/)
  // Hidden text isn't something a person sees
  assert.equal((await go(["open two.html", 'see "Secret"'])).ok, false)
  assert.equal((await go(["open two.html", 'don\'t see "Secret"'])).ok, true)
  assert.match((await go(["open nowhere.html", 'see "x"'])).steps.at(-1).why, /404/)

  // The page is only on the new side
  const both = await beforeAndAfter(dir, scenarioOf({ name: "two", steps: ["open two.html", 'don\'t see "Secret"'] }), host)
  assert.equal(both.outcome, "works now")
  assert.match(both.before.steps[0].why, /404/)

  // No earlier version at all: said, and "works now" isn't claimed as this change's doing
  const bare = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-scenario-bare-")))
  cpSync(join(FIXTURES, "site"), bare, { recursive: true })
  const alone = await beforeAndAfter(bare, scenarioOf({ name: "bare", steps: ['see "Book a table"'] }), host)
  assert.equal(alone.outcome, "works, nothing to compare with")
  assert.match(comparison(alone), /no earlier version/)

  // Worked already: the change isn't what makes it work
  const same = await beforeAndAfter(dir, scenarioOf({ name: "title", steps: ['see "Book a table"'] }), host)
  assert.equal(same.outcome, "worked already")
  assert.match(comparison(same), /worked before this change too/)
})

test("H4-18f: a page can't leave this computer", { timeout: 60_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("site")
  writeFileSync(join(dir, "out.html"), '<a href="https://example.com/">Away</a>')
  const r = await replay(scenarioOf({ name: "x", steps: ["open out.html", 'press "Away"', 'see "Example Domain"'] }), { root: dir, ...host, waitMs: 700 })
  assert.equal(r.ok, false)
})

test("H4-18g: kept by the person, it joins the starter check, which then fails when the scenario breaks", { timeout: 180_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("site")
  writeFileSync(join(dir, "booking.js"), WORKS)
  await beforeAndAfter(dir, scenarioOf({ name: "Book a table", steps: STEPS }), host)
  assert.equal(readScenario(dir).name, "Book a table")
  // Replayed isn't kept
  assert.equal(confirmedCheck(dir), undefined)
  await keepScenario(dir, undefined, host)
  const check = confirmedCheck(dir)
  assert.equal(check.starter.behaviours.length, 1)
  assert.match(describe(check.starter.behaviours[0]), /"Book a table": open "\/index\.html", type "Asha"/)
  const verify = (step) => verifyStep({ cwd: dir, sessionId: "s1", step, run: (command, limits) => personRun(command, { workdir: dir, ...limits }) })
  const pass = await verify("one")
  assert.equal(pass.status, "pass", pass.output)
  writeFileSync(join(dir, "booking.js"), WORKS.replace("Booked for", "Booking"))
  const fail = await verify("two")
  assert.equal(fail.status, "fail")
  assert.match(fail.output, /Book a table.*stopped at step 7/s)
  // Broken now, so it can't be kept; and keeping it twice doesn't hold it twice
  await assert.rejects(keepScenario(dir, undefined, host), /step 7/)
  writeFileSync(join(dir, "booking.js"), WORKS)
  await keepScenario(dir, "Book a table", host)
  assert.equal(confirmedCheck(dir).starter.behaviours.length, 1)
})

test("H4-18h: a project's own check is never replaced by a scenario", { timeout: 60_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("site")
  writeFileSync(join(dir, "booking.js"), WORKS)
  await beforeAndAfter(dir, scenarioOf({ name: "Book", steps: STEPS }), host)
  confirmCheck(dir, "npm test")
  await assert.rejects(keepScenario(dir, undefined, host), /npm test.*a check of its own/s)
  assert.equal(confirmedCheck(dir).command, "npm test")
  assert.ok(!existsSync(join(dir, ".kriya")))
})
