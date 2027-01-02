import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { browserTarget } from "../src/browser.js"
import { receiptFrom, receiptMarkdown } from "../src/receipts.js"
import { stepsProof } from "../src/proof.js"
import { safeRealpath } from "../src/skill-switches.js"
import { appCommand, runApp, addStarter, describe, dropStarter, findingsNow, personRun, proposeStarter, readDraft, runStarter, STARTER_COMMAND, toldBy, useStarter } from "../src/starter.js"
import { confirmedCheck, currentVerdict, progressFiles, readProgress, sessionReport, verdict, verdictText, verifyStep } from "../src/verify.js"
import { planTool, starterOffer, verifyTool } from "../plugins/loop/index.js"
import { snapshot } from "../src/checkpoints.js"
import { freshHome, privateFile, ROOT } from "./helpers.js"
import { kriya } from "./fixtures/hx/spike.js"

// Harness 4.0 H4-01: a starter check for a project that has none (src/starter.js). Every fixture under
// tests/fixtures/starter has no tests; its proposed check must pass on the original and fail on each planted break.

const FIXTURES = join(ROOT, "tests", "fixtures", "starter")
const noBrowser = browserTarget() ? false : "no Chrome or Chromium on this computer"
const has = (tool) => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}
const python = process.platform === "win32" ? "python" : "python3"

function project(name) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-starter-")))
  cpSync(join(FIXTURES, name), dir, { recursive: true })
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, stdio: "ignore" })
  git("init", "-q")
  git("add", "-A")
  git("commit", "-qm", "start")
  return dir
}
const edit = (dir, file, from, to) => {
  const text = readFileSync(join(dir, file), "utf8")
  assert.ok(text.includes(from), `${file} has no ${from}`)
  writeFileSync(join(dir, file), text.replace(from, to))
  return () => writeFileSync(join(dir, file), text)
}
const shown = (draft) => draft.behaviours.map(describe)
const verify = (dir, step = "one") => verifyStep({ cwd: dir, sessionId: "s1", step, run: (command, limits) => personRun(command, { workdir: dir, ...limits }) })

/** Proposes for a fixture, confirms it, and holds it to its original and to each planted break */
async function held(dir, breaks) {
  assert.equal((await verify(dir, "before")).status, "not configured")
  const draft = await proposeStarter({ cwd: dir, run: personRun })
  assert.ok(draft.behaviours.length, `nothing proposed: ${JSON.stringify(draft.skipped)}`)
  // Proposed isn't confirmed: nothing passes yet
  assert.equal((await verify(dir, "still")).status, "not configured")
  useStarter(dir)
  const first = await verify(dir)
  assert.equal(first.status, "pass", first.output)
  for (const [file, from, to, pattern] of breaks) {
    const undo = edit(dir, file, from, to)
    const broken = await verify(dir, `broken ${file} ${from.slice(0, 20)}`)
    assert.equal(broken.status, "fail", `not caught: ${file}: ${from} → ${to}`)
    assert.match(broken.output, pattern)
    undo()
  }
  const again = await verify(dir, "again")
  assert.equal(again.status, "pass", again.output)
  return draft
}

/* ───────────── a proposal that catches its planted break ───────────── */

test("H4-01a: a script's output is held, with what the README runs it on", { timeout: 60_000 }, async () => {
  freshHome()
  const draft = await held(project("scripts"), [
    ["lib/totals.js", "+ Number(amount)", "+ Number(amount) + 1", /report\.js sales\.csv.*printed something else.*Pune: 200.*Pune: 202/s],
    ["report.js", 'require("./lib/totals.js")', 'require("./lib/total.js")', /report\.js.*exited 1/s],
  ])
  assert.deepEqual(draft.behaviours.map((b) => b.command), ["node report.js sales.csv"])
})

test("H4-01a: a Python script's too", { timeout: 60_000, skip: has(python) ? false : "no Python" }, async () => {
  freshHome()
  await held(project("python"), [["count_words.py", ".lower()", "", /the 2|the 3/]])
})

test("H4-01b: a static site's pages open, show something, and have no console error or missing file", { timeout: 120_000, skip: noBrowser }, async () => {
  freshHome()
  const draft = await held(project("site"), [
    ["menu.js", "function showMenu(", "function renderMenu(", /index\.html.*showMenu is not defined/s],
    ["about.html", 'href="style.css"', 'href="styles.css"', /about\.html.*404 \/styles\.css/s],
    ["about.html", "<h1>About us</h1>\n    <p>Bread since 1998.</p>", "", /about\.html.*shows nothing/s],
  ])
  assert.deepEqual(draft.behaviours.map((b) => b.path), ["index.html", "about.html"])
})

test("H4-01c: a small server's answers are held: what changes by itself by its shape, the rest word for word", { timeout: 120_000 }, async () => {
  freshHome()
  const draft = await held(project("server"), [
    ["server.js", "ok: true", "healthy: true", /\/health.*fields: healthy, startedAt, not ok, startedAt/],
    ["server.js", "dal: 7", "dal: 6", /\/stock.*"dal":7.*"dal":6/s],
    ["server.js", 'req.url === "/stock"', 'req.url === "/stocks"', /\/stock.*answered 404, not 200/],
    ["server.js", ".listen(", ".listne(", /node server\.js.*(?:stopped|didn't start)/s],
  ])
  assert.deepEqual(draft.behaviours.map((b) => [b.path, b.status, b.body !== undefined]), [["/health", 200, false], ["/stock", 200, true]])
})

test("H4-01d: legacy code: the person adds what it does today, errors it already has included, and a refactor is held to it", { timeout: 120_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("legacy")
  await addStarter(dir, { command: "node js/invoice.js 28" }, { run: personRun })
  await addStarter(dir, { page: "old.html" }, { run: personRun })
  const { behaviours } = readDraft(dir)
  assert.match(describe(behaviours[1]), /no new console errors/)
  useStarter(dir)
  assert.equal((await verify(dir)).status, "pass")
  const undo = edit(dir, "js/invoice.js", "Math.round(sum * parseInt(arg)) / 100", "Math.floor((sum * parseInt(arg)) / 100)")
  assert.match((await verify(dir, "two")).output, /GST 28%/)
  undo()
  edit(dir, "old.html", 'getElementById("total")', 'getElementById("sum")')
  const broken = await verify(dir, "three")
  assert.equal(broken.status, "fail")
  assert.match(broken.output, /old\.html/)
})

/* ───────────── what is never proposed ───────────── */

test("H4-01e: a script that writes, starts programs, needs a package or prints the date isn't run or proposed", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("unsafe")
  const draft = await proposeStarter({ cwd: dir, run: personRun })
  assert.deepEqual(draft.behaviours, [])
  assert.deepEqual(draft.skipped.map((s) => s.what).sort(), ["deploy.js", "export.js", "rows.js", "today.js"])
  assert.ok(!existsSync(join(dir, "ran-deploy.txt")) && !existsSync(join(dir, "ran-export.txt")))
  assert.throws(() => useStarter(dir), /nothing to confirm/i)
  // A page a build tool makes isn't one a plain server can show
  const built = await proposeStarter({ cwd: project("built"), run: personRun, browser: () => assert.fail("no page to open") })
  assert.deepEqual(built.behaviours, [])
  assert.match(built.skipped[0].why, /vite/)
  // The person's own command runs because they typed it, and still has to say the same twice
  await assert.rejects(addStarter(dir, { command: "node today.js" }, { run: personRun }), /today's date/)
  await assert.rejects(addStarter(dir, { command: 'node -e "console.log(process.hrtime.bigint())"' }, { run: personRun }), /something else each time/)
  await assert.rejects(addStarter(dir, { command: 'node -e "0"' }, { run: personRun }), /prints nothing/)
})

test("H4-01e: an app that may reach a hosted database is never started, when proposing or later", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("server")
  const env = join(dir, ".env")
  writeFileSync(env, "DATABASE_URL=postgres://u:hunter2secret@db.example.com/live\n")
  const run = async () => assert.fail("nothing may run")
  const draft = await proposeStarter({ cwd: dir, run })
  assert.deepEqual(draft.behaviours, [])
  assert.match(draft.skipped[0].why, /DATABASE_URL in \.env isn't on this computer/)
  assert.doesNotMatch(JSON.stringify(draft), /hunter2secret/)
  const result = await runStarter({ behaviours: [{ kind: "endpoint", start: "node server.js", path: "/", status: 200 }] }, { root: dir, run })
  assert.equal(result.exitCode, 1)
  assert.match(result.output, /DATABASE_URL/)
})

test("H4-01e: a browser that can't be started is a failed check that says so, never a pass", async () => {
  const dir = project("site")
  const result = await runStarter({ behaviours: [{ kind: "page", site: ".", path: "index.html", errors: [], failed: [] }] }, { root: dir, run: personRun, browser: async () => ({ unavailable: "no Chrome here" }) })
  assert.equal(result.exitCode, 1)
  assert.match(result.output, /couldn't be opened: no Chrome here/)
})

/* ───────────── the person edits and confirms; the label ───────────── */

test("H4-01f: listed, dropped, added and confirmed in the terminal; the agent's shell can't confirm", { timeout: 120_000 }, async () => {
  const home = freshHome()
  const dir = project("scripts")
  const env = { KRIYA_HOME: home }
  const list = await kriya(["verify", "starter"], dir, env)
  assert.equal(list.code, 0, list.stderr)
  assert.match(list.stdout, /1\. `node report\.js sales\.csv` prints .*2 lines/)
  assert.match(list.stdout, /not a check yet/i)
  const add = await kriya(["verify", "starter", "add", "node report.js"], dir, env)
  assert.equal(add.code, 0, add.stderr)
  assert.equal(readDraft(dir).behaviours.length, 2)
  assert.equal((await kriya(["verify", "starter", "drop", "1"], dir, env)).code, 0)
  assert.deepEqual(readDraft(dir).behaviours.map((b) => b.command), ["node report.js"])
  const refused = await kriya(["verify", "starter", "use"], dir, { ...env, KRIYA_AGENT_SHELL: "1" })
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /yours alone/)
  assert.equal(confirmedCheck(dir), undefined)
  const use = await kriya(["verify", "starter", "use"], dir, env)
  assert.equal(use.code, 0, use.stderr)
  assert.match(use.stdout, /starter check: 1 behaviour/)
  assert.equal(confirmedCheck(dir).command, STARTER_COMMAND)
  const run = await kriya(["verify", "starter", "run"], dir, env)
  assert.equal(run.code, 0, run.stdout)
  edit(dir, "lib/totals.js", "+ Number(amount)", "- Number(amount)")
  assert.equal((await kriya(["verify", "starter", "run"], dir, env)).code, 1)
  const shownNow = await kriya(["verify"], dir, env)
  assert.match(shownNow.stdout, /starter check: 1 behaviour/)
  assert.equal((await kriya(["verify", "clear"], dir, env)).code, 0)
  assert.equal(confirmedCheck(dir), undefined)
  // A project that defines checks is pointed at them
  writeFileSync(join(dir, "package.json"), '{"scripts":{"test":"node --test"}}')
  assert.match((await kriya(["verify", "starter"], dir, env)).stdout, /defines .*kriya verify/s)
  if (process.platform !== "win32") privateFile(join(home, "verify.json"))
})

test("H4-01g: wherever a verdict is put in words it says starter check, never verified", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("scripts")
  await proposeStarter({ cwd: dir, run: personRun })
  await addStarter(dir, { command: "node report.js" }, { run: personRun })
  useStarter(dir)
  const passed = await verify(dir)
  assert.equal(passed.status, "pass", passed.output)
  assert.equal(passed.verdict, "starter check: 2 behaviours")
  const v = await currentVerdict(dir, "s1")
  assert.deepEqual([v.status, v.starter], ["verified", 2], "the rules of the verdict are what they were")
  assert.equal(verdictText(v), "starter check: 2 behaviours")
  const progress = readProgress(dir, "s1")
  const md = readFileSync(progressFiles(dir, "s1").md, "utf8")
  assert.match(md, /Verdict: starter check: 2 behaviours/)
  assert.doesNotMatch(md, /verified/)
  const receipt = receiptFrom(progress, { project: "p", session: "s1", client: "t" })
  assert.equal(receipt.verdict, "starter check: 2 behaviours")
  assert.doesNotMatch(receiptMarkdown(receipt), /\*\*verified/)
  assert.equal((await sessionReport(dir, "s1")).starter, 2)
  const status = await kriya(["verify", "status"], dir, { KRIYA_HOME: process.env.KRIYA_HOME })
  assert.equal(status.code, 0)
  assert.match(status.stdout, /Verdict: starter check: 2 behaviours/)
  // Kriya's server has no word for it, so it's left out there
  const proof = stepsProof({ ...progress, plan: { goal: "g", steps: [{ title: "one" }] }, runs: progress.runs.map((r) => ({ ...r, step: "1 one" })) })
  assert.ok(proof.steps.length === 1 && !("verdict" in proof))
  // A real check later is verified again, in the same session
  const real = { ...progress, runs: [...progress.runs, { ...progress.runs[0], command: "npm test", starter: undefined }] }
  assert.equal(verdictText(verdict(real)), "verified")
  // A failure is a failure, whatever the check
  assert.equal(verdictText({ status: "failed", starter: 2 }), "failed")
})

/** The loop's offer with a person who answers `selected`; undefined: nobody is there */
function session(dir, selected) {
  const asked = []
  const host = {
    cwd: async () => dir,
    run: (command, _exec, workdir, limits) => personRun(command, { workdir, ...limits }),
    questions: () => ({
      ask: async ({ questions }) => {
        asked.push(questions[0])
        if (!selected) throw new Error("no user-questions answerer")
        return { answers: [{ id: questions[0].id, selected: selected(questions[0].options.map((o) => o.label)) }] }
      },
    }),
  }
  host.starter = starterOffer(host)
  return { host, asked, exec: { agent: { id: "s1" }, signal: new AbortController().signal } }
}

test("H4-01h: the person ticks what must stay true, once, before the first step; unticking edits it", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("scripts")
  await addStarter(dir, { command: "node report.js" }, { run: personRun })
  const { host, asked, exec } = session(dir, (labels) => [labels[1]])
  await host.starter.before(exec, dir)
  assert.equal(confirmedCheck(dir), undefined, "seen isn't confirmed")
  const result = await verifyTool(host).execute({ step: "one" }, exec)
  assert.equal(result.status, "pass", result.output)
  assert.equal(result.verdict, "starter check: 1 behaviour")
  assert.equal(asked.length, 1)
  assert.equal(asked[0].multiSelect, true)
  assert.match(asked[0].options[0].description, /prints what it prints today/)
  assert.equal(confirmedCheck(dir).starter.behaviours.length, 1)
})

test("H4-01h: a plan asks before its first step, so the steps are built with a check", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("scripts")
  const { host, asked, exec } = session(dir, (labels) => [labels[0]])
  host.isBuilder = () => false
  await host.starter.before(exec, dir)
  const planned = await planTool(host).execute({ goal: "Totals", steps: [{ title: "Add a column", done_when: "it prints it" }] }, exec)
  assert.equal(asked.length, 1)
  assert.equal(planned.unchecked, undefined)
  assert.ok(confirmedCheck(dir).starter)
})

test("H4-01b: a page never reaches a service off this computer, and one that calls it isn't proposed", { timeout: 60_000, skip: noBrowser }, async () => {
  freshHome()
  const dir = project("site")
  const page = (script) => `<!doctype html><title>x</title><h1>Orders</h1><script>${script}</script>`
  writeFileSync(join(dir, "about.html"), page('fetch("https://api.kriya.invalid/orders", { method: "POST" }).catch(() => {}); new WebSocket("wss://live.kriya.invalid")'))
  const { behaviours, skipped } = await proposeStarter({ cwd: dir, run: personRun })
  assert.deepEqual(behaviours.map((b) => b.path), ["index.html"])
  assert.match(skipped.find((s) => s.what === "about.html").why, /calls api\.kriya\.invalid.*live\.kriya\.invalid.*isn't on this computer/)
  // Added later by the agent, the failure says why it fails here
  writeFileSync(join(dir, "index.html"), page('fetch("https://api.kriya.invalid/orders").then((r) => r.json())'))
  const { exitCode, output } = await runStarter({ behaviours }, { root: dir, run: personRun })
  assert.equal(exitCode, 1)
  assert.match(output, /index\.html.*Kriya blocked its call to api\.kriya\.invalid/s)
})

test("H4-01h: not now is remembered; with nobody there nothing is confirmed; changed code isn't what the project did", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("scripts")
  const no = session(dir, () => ["Not now"])
  await no.host.starter.before(no.exec, dir)
  assert.equal((await verifyTool(no.host).execute({}, no.exec)).status, "not configured")
  const later = session(dir, () => assert.fail("asked again"))
  await later.host.starter.before(later.exec, dir)
  assert.equal((await verifyTool(later.host).execute({}, later.exec)).starter, undefined)
  assert.equal(confirmedCheck(dir), undefined)

  const alone = project("scripts")
  const nobody = session(alone)
  await nobody.host.starter.before(nobody.exec, alone)
  const result = await verifyTool(nobody.host).execute({}, nobody.exec)
  assert.deepEqual([result.status, result.starter], ["not configured", 1])
  assert.equal(confirmedCheck(alone), undefined)

  const changed = project("scripts")
  const late = session(changed, () => assert.fail("offered from changed code"))
  late.host.starter.saw(late.exec, await snapshot(changed))
  edit(changed, "sales.csv", "Pune,80", "Pune,90")
  await late.host.starter.before(late.exec, changed)
  assert.equal((await verifyTool(late.host).execute({}, late.exec)).starter, undefined)
})

test("H4-01h: until a check is confirmed, what the detectors see is told, as no pass and no fail", async () => {
  freshHome()
  const dir = project("scripts")
  writeFileSync(join(dir, "config.js"), `exports.key = "ghp_${"a1B2".repeat(9)}"\n`)
  const { host, exec } = session(dir)
  host.findings = (cwd) => findingsNow(cwd)
  const tool = verifyTool(host)
  const result = await tool.execute({}, exec)
  assert.equal(result.status, "not configured")
  const [{ text }] = tool.output.render({}, result)
  assert.match(text, /detectors found.*no pass and no fail.*config\.js:1/s)
  assert.doesNotMatch(text, /a1B2a1B2/)
})

test("H4-01h: a proposal is made again from today's files, keeping what the person added", { timeout: 60_000 }, async () => {
  freshHome()
  const dir = project("scripts")
  await proposeStarter({ cwd: dir, run: personRun })
  await addStarter(dir, { command: "node report.js" }, { run: personRun })
  edit(dir, "sales.csv", "Pune,80", "Pune,90")
  const draft = await proposeStarter({ cwd: dir, run: personRun })
  assert.deepEqual(shown(draft).length, 2)
  assert.ok(draft.behaviours.every((b) => /Pune: 210/.test(b.output)))
  assert.throws(() => dropStarter(dir, 5), /no behaviour 5/)
})

test("H4-01i: a chain of commands runs in the person's own terminal too, where Windows PowerShell has no &&", async () => {
  const workdir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-starter-")))
  const ran = await personRun("node -v && node -v", { workdir })
  assert.equal(ran.exitCode, 0, ran.output)
  assert.deepEqual(ran.output.trim().split(/\r?\n/), [process.version, process.version])
  const failed = await personRun("node missing.js && node -v", { workdir })
  assert.notEqual(failed.exitCode, 0)
  assert.ok(!failed.output.split(/\r?\n/).includes(process.version), "the chain stops at what failed")
})

test("H4-01k: an app's runner that crashed is told by its error", () => {
  assert.deepEqual(toldBy({ output: "\nError: spawn EPERM\n    at x (node:internal/y:1:1)\n\nNode.js v24.9.0\n" }), { error: "Error: spawn EPERM" })
  assert.deepEqual(toldBy({ output: "Node.js v24.9.0" }), { error: "no answer" })
  assert.deepEqual(toldBy({ output: 'x\nkriya-starter:{"answers":{}}\n' }), { answers: {} })
})

test("starter commands stay short and reject a replaced workspace helper", async () => {
  const app = { start: "node server.js", paths: ["/", "/hi", "/health"] }
  assert.ok(appCommand(app).length < 1024)
  const workdir = project("server")
  let path
  const result = await runApp((command, options) => {
    assert.ok(command.length < 1024)
    path = join(workdir, command.match(/\.kriya-starter-[a-f0-9-]+/)[0])
    writeFileSync(path, "process.exit(0)")
    return personRun(command, options)
  }, app, { workdir })
  assert.match(result.output, /Starter helper changed/)
  assert.equal(existsSync(path), false)
})
