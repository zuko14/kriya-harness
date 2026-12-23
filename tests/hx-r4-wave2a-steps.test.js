import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"

import { deployTools, personsOnlyGuard, planSteps } from "../plugins/deploy/index.js"
import { runner } from "../plugins/repo/repo.js"
import { savePlan } from "../src/loop.js"
import { makeReceipt } from "../src/receipts.js"
import { checkSteps, dropStep, forPerson, openStepsText, personsOnly, personSteps, prepareStep, readState, sayDone, waitingText } from "../src/release.js"
import { safeRealpath } from "../src/skill-switches.js"
import { kriya } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Harness 4.0 H4-09: what only the person may do is a list of steps with a read-only check after each. Kriya never
// runs one of their commands: every program a test here starts is logged, and the log is searched for them.

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, encoding: "utf8" }).trim()

function project(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-steps-")))
  git(dir, "init", "-q", "-b", "main")
  for (const [name, body] of Object.entries({ "a.txt": "a\n", ...files })) {
    mkdirSync(join(dir, name, ".."), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

/** The hosted side of a project, as its read-only commands show it; every call is logged */
function host(state) {
  const log = []
  const real = runner()
  const out = (stdout, code = 0) => ({ code, stdout, stderr: code ? stdout : "" })
  const run = async (file, args, cwd) => {
    log.push([file, ...args].join(" "))
    if (file === "git" && args[0] !== "ls-remote") return real(file, args, cwd)
    if (state.down) return { code: 1, stdout: "", stderr: "not signed in" }
    if (file === "git") return out(state.remote ? `${state.remote}\t${args.at(-1)}\n` : "")
    if (file === "gh") return out(JSON.stringify({ state: state.pr ?? "OPEN" }))
    if (file === "vercel") return out(` name               value               environments\n${(state.env ?? []).map((n) => ` ${n}         Encrypted           Production\n`).join("")}`)
    if (file === "fly") return out(`NAME\tDIGEST\n${(state.fly ?? []).map((n) => `${n}\tabc123\n`).join("")}`)
    if (file === "wrangler") return out(JSON.stringify((state.wrangler ?? []).map((name) => ({ name, type: "secret_text" }))))
    if (file === "supabase") return out(`   Local          | Remote         | Time (UTC)\n  ----------------|----------------|-----\n${state.migrations.map((v) => `   ${v} | ${state.applied?.includes(v) ? v : "              "} | 2026-12-01 \n`).join("")}`)
    return { code: 1, stdout: "", stderr: "", missing: true }
  }
  return { log, run, resolve: async (name, type) => state.dns?.[`${type} ${name}`] ?? [] }
}
const refuse = (dir, command) => forPerson(dir, command, personsOnly(command))
const COMMANDS = ["supabase db push", "vercel env add STRIPE_KEY production", "vercel dns add example.com app CNAME cname.vercel-dns.com", "gh pr merge 12 --squash"]

test("H4-09a: skip one step and the work stays open; do it and the check closes it", async () => {
  freshHome()
  const dir = project({ "supabase/migrations/20260101000000_users.sql": "create table u();\n", "supabase/migrations/20260202000000_bills.sql": "create table b();\n" })
  const state = { migrations: ["20260101000000", "20260202000000"], applied: ["20260101000000"] }
  const h = host(state)
  for (const c of COMMANDS) await prepareStep(dir, refuse(dir, c).id, h)
  const steps = personSteps(dir)
  assert.deepEqual(steps.map((s) => s.command), COMMANDS, "in the order they came up")
  for (const s of steps) assert.ok(s.why && s.before && s.after, s.command)
  assert.equal(waitingText(steps), "waiting for you: 4 of 4")

  // The person does three of the four
  Object.assign(state, { applied: state.migrations, env: ["STRIPE_KEY"], pr: "MERGED" })
  const now = await checkSteps(dir, h)
  assert.deepEqual(now.map((s) => s.state), ["verified", "verified", "open", "verified"])
  assert.equal(waitingText(now), "waiting for you: 1 of 4")
  assert.match(now[2].note, /app\.example\.com has no CNAME record/)

  state.dns = { "CNAME app.example.com": ["cname.vercel-dns.com"] }
  assert.equal(waitingText(await checkSteps(dir, h)), "your steps: all 4 done and checked")
  for (const line of h.log) {
    assert.ok(!COMMANDS.includes(line), line)
    assert.equal(personsOnly(line), undefined, line)
  }
})

test("H4-09b: said to be done and it isn't: the step stays open, never verified", async () => {
  freshHome()
  const dir = project()
  refuse(dir, "gh pr merge 12")
  await assert.rejects(sayDone(dir, 1, host({ pr: "OPEN" })), /pull request 12 is open/i)
  assert.equal(personSteps(dir)[0].state, "open")
  // The check can't run: the person's word is taken, and is called that
  await sayDone(dir, 1, host({ down: true }))
  const [step] = personSteps(dir)
  assert.equal(step.state, "said")
  assert.equal(waitingText([step]), "your steps: all 1 done, 1 on your word")
  // Seen later by the check: then it is checked
  assert.equal((await checkSteps(dir, host({ pr: "MERGED" })))[0].state, "verified")
})

test("H4-09c: with no read-only check a step can only read `you said it's done`", async () => {
  freshHome()
  const dir = project()
  const h = host({})
  const commands = ["npx prisma migrate deploy", "netlify env:set KEY value", "vercel rollback", "fly apps destroy demo", "supabase db push --db-url postgresql://u@db.example.com/x"]
  for (const c of commands) forPerson(dir, c, "changes something")
  assert.deepEqual((await checkSteps(dir, h)).map((s) => s.state), commands.map(() => "open"))
  assert.equal(h.log.length, 0, "nothing to run")
  for (let n = 1; n <= commands.length; n++) await sayDone(dir, n, h)
  assert.equal(openStepsText(dir), "")
  freshHome()
  savePlan(dir, "s1", { goal: "Ship", steps: [{ title: "Ship", done_when: "live" }] })
  forPerson(dir, "vercel rollback", "rolls back")
  await sayDone(dir, 1, h)
  const section = makeReceipt(dir, "s1").markdown.split("### For you to run")[1]
  assert.match(section, /you said it's done/)
  assert.doesNotMatch(section, /verified|checked/)
})

test("H4-09d: a name that was there before the step can't prove the step was done, and no value is kept", async () => {
  freshHome()
  const dir = project()
  const h = host({ env: ["STRIPE_KEY"], fly: [], wrangler: ["TOKEN"] })
  await prepareStep(dir, refuse(dir, "vercel env add STRIPE_KEY production").id, h)
  await prepareStep(dir, refuse(dir, "fly secrets set DB_PASS=made-up-value -a demo").id, h)
  await prepareStep(dir, refuse(dir, "wrangler secret put TOKEN").id, h)
  const [vercel, fly, wrangler] = await checkSteps(dir, h)
  assert.equal(vercel.state, "open")
  assert.match(vercel.note, /was there before/)
  assert.match(wrangler.note, /was there before/)
  assert.match(fly.note, /DB_PASS isn't there/)
  assert.equal(fly.command, "fly secrets set DB_PASS=<value> -a demo")
  assert.ok(!JSON.stringify(readState(dir)).includes("made-up"))
  // Not prepared (Kriya stopped in between): the same, not a guess
  refuse(dir, "vercel env add OTHER production")
  assert.equal((await checkSteps(dir, host({ env: ["OTHER"] }))).at(-1).state, "open")
})

test("H4-09e: a push and a local merge are checked against what the branch held when it was refused", async () => {
  freshHome()
  const dir = project()
  const tip = git(dir, "rev-parse", "HEAD")
  const state = { remote: "0".repeat(40) }
  const h = host(state)
  await prepareStep(dir, refuse(dir, "git push origin main").id, h)
  git(dir, "switch", "-qc", "feature")
  writeFileSync(join(dir, "b.txt"), "b\n")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "b")
  git(dir, "switch", "-q", "main")
  await prepareStep(dir, refuse(dir, "git merge feature").id, h)
  assert.deepEqual((await checkSteps(dir, h)).map((s) => s.state), ["open", "open"])
  state.remote = tip
  git(dir, "merge", "-q", "feature")
  assert.deepEqual((await checkSteps(dir, h)).map((s) => s.state), ["verified", "verified"])
})

test("H4-09f: the list outlives the session, holds each command once, and starts over when all of it is done", async () => {
  const home = freshHome()
  const dir = project()
  refuse(dir, "gh pr merge 12")
  refuse(dir, "vercel domains add app.example.com")
  refuse(dir, "gh pr merge 12")
  assert.equal(personSteps(dir).length, 2)
  // Another process, as a later session is
  const elsewhere = await kriya(["steps"], dir, { KRIYA_HOME: home })
  assert.match(elsewhere.stdout, /waiting for you: 2 of 2/i)
  assert.match(elsewhere.stdout, /1\. gh pr merge 12[\s\S]*Before:[\s\S]*After:[\s\S]*2\. vercel domains add/)
  dropStep(dir, 1)
  await sayDone(dir, 1, host({}))
  assert.equal(waitingText(personSteps(dir)), "your steps: all 1 done, 1 on your word")
  refuse(dir, "gh pr merge 13")
  assert.deepEqual(personSteps(dir).map((s) => s.command), ["gh pr merge 13"])
  // An entry as 3.2.0 wrote it
  const [name] = readdirSync(join(home, "releases"))
  writeFileSync(join(home, "releases", name), JSON.stringify({ records: [], forPerson: [{ command: "gh pr merge 9", why: "merges", at: "2026-12-01T00:00:00.000Z" }] }))
  assert.equal(waitingText(personSteps(dir)), "waiting for you: 1 of 1")
})

test("H4-09g: a step appears only for a refused command or one the plan names, never for talk about it", () => {
  freshHome()
  const dir = project()
  const guard = personsOnlyGuard((command, why) => forPerson(dir, command, why))
  for (const command of ["npm test", "vercel deploy --yes", "supabase start", "git push -u origin kriya/x"]) guard({ name: "bash", arguments: { command } })
  assert.deepEqual(personSteps(dir), [])
  // git's plumbing that only compares is no merge
  for (const command of ["git merge-base origin/main HEAD", "git merge-tree main feature"]) assert.equal(personsOnly(command), undefined, command)
  assert.ok(personsOnly("git merge feature") && personsOnly("git merge"))
  const plan = { goal: "Ship", steps: [{ title: "Add the table", done_when: "tests pass; never run `supabase db push` here" }, { title: "Release", done_when: "the person ran `supabase db push` and `vercel env add KEY production`, and `npm test` passes" }] }
  assert.deepEqual(planSteps(plan), ["supabase db push", "vercel env add KEY production"])
  guard({ name: "bash", arguments: { command: "npm run build && supabase db push && gh pr merge 3" } })
  assert.deepEqual(personSteps(dir).map((s) => s.command), ["supabase db push", "gh pr merge 3"], "two of the person's commands are two steps")
})

test("H4-09h: the agent is told what still waits, and only then; saying a step is done is the person's alone", async () => {
  const home = freshHome()
  const dir = project()
  assert.equal(openStepsText(dir), "")
  refuse(dir, "gh pr merge 12")
  assert.match(openStepsText(dir), /waiting for you: 1 of 1[\s\S]*gh pr merge 12[\s\S]*Don't say/i)
  for (const args of [["steps", "done", "1"], ["steps", "drop", "1"]]) {
    const run = await kriya(args, dir, { KRIYA_HOME: home, KRIYA_AGENT_SHELL: "1" })
    assert.notEqual(run.code, 0)
    assert.match(run.stderr + run.stdout, /yours alone/)
  }
  assert.equal(personSteps(dir)[0].state, "open")
  const tools = deployTools({ cwd: async () => dir, readOnly: () => false, approve: async () => true, runCli: host({ pr: "MERGED" }).run })
  const status = await tools.find((t) => t.name === "release_status").execute({}, { agent: { id: "s" } })
  assert.equal(status.forPerson[0].state, "verified")
  assert.equal(status.waiting, "your steps: all 1 done and checked")
})

test("H4-09j: a command-line tool installed with npm is found, on Windows too, where it is a .cmd file", async () => {
  const home = freshHome()
  const dir = project()
  const bin = mkdtempSync(join(tmpdir(), "kriya-steps-npm-"))
  writeFileSync(join(bin, "vercel"), '#!/bin/sh\necho " OTHER_KEY   Encrypted   Production"\n', { mode: 0o755 })
  writeFileSync(join(bin, "vercel.cmd"), "@echo  OTHER_KEY   Encrypted   Production\r\n")
  refuse(dir, "vercel env add STRIPE_KEY production")
  const key = Object.keys(process.env).find((k) => /^path$/i.test(k))
  const { stdout, stderr } = await kriya(["steps", "check"], dir, { KRIYA_HOME: home, [key]: `${bin}${delimiter}${process.env[key]}` })
  assert.match(stdout, /Last look: STRIPE_KEY isn't there yet/, stdout + stderr)
})

test("H4-09i: the process log of the programs Kriya really starts holds none of the commands", { skip: process.platform === "win32" && "the stand-in programs are shell scripts" }, async () => {
  const home = freshHome()
  const dir = project()
  const bin = mkdtempSync(join(tmpdir(), "kriya-bin-"))
  const log = join(bin, "log.txt")
  for (const name of ["gh", "vercel", "supabase", "fly", "wrangler", "prisma", "npx", "netlify"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n[ "${name}" = gh ] && echo '{"state":"MERGED"}'\nexit 0\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const all = [...COMMANDS, "npx prisma migrate deploy", "vercel rollback", "wrangler secret put A", "fly secrets set A=1", "netlify env:set A b"].filter((c) => !c.startsWith("vercel dns"))
  for (const c of all) forPerson(dir, c, "changes something")
  const env = { KRIYA_HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}` }
  assert.equal((await kriya(["steps", "check"], dir, env)).code, 1, "some still wait")
  for (let n = all.length; n > 0; n--) await kriya(["steps", "done", String(n)], dir, env)
  const ran = readFileSync(log, "utf8").trim().split("\n")
  assert.ok(ran.includes("gh pr view 12 --json state"), ran.join("\n"))
  for (const line of ran) {
    assert.equal(personsOnly(line), undefined, line)
    assert.ok(!all.includes(line), line)
  }
})
