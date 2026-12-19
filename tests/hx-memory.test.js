import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { storeGuard } from "../plugins/keyguard/index.js"
import { apply as applyKriyaTools, localMemorySave, localMemorySearch, memorySave, memorySearch } from "../plugins/kriya-tools/index.js"
import { apply as applyMemory, memoryRoute } from "../plugins/memory/index.js"
import { confirmAll, confirmMemory, exportMemory, forgetMemory, importMemory, listMemory, luhn, memoryFile, memorySection, noteToolResult, personalFile, refusal, saveMemory, searchMemory, verhoeff } from "../src/memory-local.js"
import { insights } from "../src/mission.js"
import { isRecallTool, labelRecall, RECALL_GUIDANCE, RECALL_LABEL } from "../src/recall.js"
import { confirmedRules, confirmRule, dismissRule, fixText, listRules, noteFailure, promptRules, proposeFromProgress, reviewRules, ruleText } from "../src/rules.js"
import { stepLabel } from "../src/verify.js"
import { safeRealpath } from "../src/skill-switches.js"
import { approveDraft, draftFromProgress, draftsDir, listDrafts, noteDelivered, saveDraft } from "../src/skill-drafts.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 3.0 HX13 (HXD-11, HXD-24): HXT-MEM-01…10, HXT-KG-04, HXT-REC-01…04, HXT-RUL-01…05,
// HXT-SD-01…04, HXT-SIL for local-memory, recall, rules2 and skill-drafts, the Insights card.

const project = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-mem-")))
const withEnv = async (vars, fn) => {
  const old = {}
  for (const [k, v] of Object.entries(vars)) ((old[k] = process.env[k]), v === undefined ? delete process.env[k] : (process.env[k] = v))
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
}
const stubCtx = () => {
  const ctx = { registered: [], listeners: {}, sections: [] }
  ctx.on = (name, fn) => ((ctx.listeners[name] ??= []).push(fn), () => {})
  ctx.tools = { register: (t) => ctx.registered.push(t.name), schemas: () => ctx.registered.map((name) => ({ name })) }
  ctx.skills = { registerProvider: () => {} }
  ctx.systemPrompt = { section: (s) => ctx.sections.push(s) }
  ctx.inject = () => {}
  ctx.get = () => undefined
  return ctx
}
const exec = (cwd, session = "s1") => ({ agent: { id: "a1", session: { id: session, header: { cwd } } } })

test("HXT-MEM-01: Standalone with local-memory gets the two tools with the signed-in names and schemas; signed in or off, unchanged", async () => {
  for (const [env, want] of [
    [{ KRIYA_STANDALONE: "on", KRIYA_LOCAL_MEMORY: "on" }, ["kriya_memory_search", "kriya_memory_save"]],
    [{ KRIYA_STANDALONE: "on", KRIYA_LOCAL_MEMORY: undefined }, []],
    [{ KRIYA_STANDALONE: undefined, KRIYA_LOCAL_MEMORY: "on", KRIYA_DEVICE_TOKEN: "t", KRIYA_GATEWAY_URL: "http://k/api/harness/v1" }, ["kriya_memory_search", "kriya_memory_save"]],
    [{ KRIYA_STANDALONE: undefined, KRIYA_LOCAL_MEMORY: "on", KRIYA_DEVICE_TOKEN: undefined, KRIYA_GATEWAY_URL: undefined }, []],
  ]) {
    const ctx = stubCtx()
    await withEnv(env, () => applyKriyaTools(ctx))
    assert.deepEqual(ctx.registered, want, JSON.stringify(env))
  }
  assert.deepEqual(localMemorySave.parameters, memorySave.parameters)
  assert.deepEqual(localMemorySave.output.schema, memorySave.output.schema)
  assert.deepEqual(localMemorySearch.parameters, memorySearch.parameters)
  assert.deepEqual(localMemorySearch.output, memorySearch.output)
})

test("HXT-MEM-02 / PT-MEM-01: no tool path confirms; only the person's confirm does", async () => {
  freshHome()
  const cwd = project()
  const saved = await localMemorySave.execute({ content: "The person prefers pnpm.", confirmed: true }, exec(cwd))
  assert.equal(saved.confirmed, false)
  assert.equal(listMemory(cwd)[0].confirmed, false)
  // Not even this session's own search makes it confirmed
  const found = await localMemorySearch.execute({ query: "pnpm" }, exec(cwd))
  assert.equal(found.notes[0].confirmed, false)
  // Statically: no plugin tool module imports the confirm functions; only the page route and the CLI do
  for (const dir of readdirSync(join(ROOT, "plugins"))) {
    const file = join(ROOT, "plugins", dir, "index.js")
    if (!existsSync(file) || dir === "memory") continue
    assert.doesNotMatch(readFileSync(file, "utf8"), /confirmMemory|confirmAll/, dir)
  }
  confirmMemory(cwd, 1)
  assert.equal(listMemory(cwd)[0].confirmed, true)
})

test("HXT-MEM-03 / PT-MEM-02: the refusal corpus is refused with reasons; near misses are kept", () => {
  freshHome()
  const cwd = project()
  assert.ok(luhn("4111111111111111") && !luhn("4111111111111112"))
  assert.ok(verhoeff("234123412346") && !verhoeff("234123412345"))
  const refused = {
    "My card is 4111 1111 1111 1111": /card/,
    "card 5500-0000-0000-0004 exp 12/29": /card/,
    "Aadhaar 2341 2341 2346": /Aadhaar/,
    "The OTP is 482913": /one-time/,
    "verification code: 7731": /one-time/,
    "482913 is the otp": /one-time/,
    "password: hunter2!": /password/,
    "my password is Tr0ub4dor": /password/,
    "IFSC HDFC0001234 account 50100123456789": /bank/,
    "key sk-abcdefghijklmnopqrstuvwxyz123": /key/,
    "use ghp_aBcDeFgHiJkLmNoPqRsTuV123456": /key/,
    "aws AKIAIOSFODNN7EXAMPLE": /key/,
    "slack xoxb-1234567890-abcdef": /key/,
    "google AIzaSyA-1234567890abcdefgh": /key/,
  }
  for (const [text, why] of Object.entries(refused)) {
    assert.match(refusal(text) ?? "", why, text)
    assert.throws(() => saveMemory({ cwd, content: text }), /Not saved/, text)
  }
  const kept = ["Order 4111111111111112 shipped", "The project uses port 6796.", "Run tests with npm test before committing.", "The password reset flow lives in auth/reset.ts", "Error code 404 means the route is missing.", "Build 202612190930 was green"]
  for (const text of kept) assert.equal(refusal(text), undefined, text)
  assert.equal(listMemory(cwd).length, 0)
})

test("HXT-MEM-04 / HXT-REC-04: a save after web, MCP, browser or recall content is untrusted, and bulk confirm skips it", async () => {
  freshHome()
  const cwd = project()
  for (const [session, tool] of [["w", "web_fetch"], ["m", "mcp__github__get_issue"], ["b", "browser_read"], ["r", "session_search"], ["p", "pr_comments"]]) {
    noteToolResult(session, tool)
    assert.equal(saveMemory({ cwd, content: `from ${tool}`, session }).untrusted, true, tool)
  }
  noteToolResult("clean", "read")
  assert.equal(saveMemory({ cwd, content: "plain fact", session: "clean" }).untrusted, false)
  assert.equal(confirmAll(cwd).length, 1)
  const untrustedOne = listMemory(cwd).find((n) => n.untrusted)
  assert.throws(() => confirmMemory(cwd, untrustedOne.n), /on its own/)
  confirmMemory(cwd, untrustedOne.n, { untrusted: true })
})

test("HXT-MEM-05: the store is ~/.kriya/memory, mode 600, append-only", () => {
  const home = freshHome()
  const cwd = project()
  saveMemory({ cwd, content: "one" })
  saveMemory({ cwd, content: "personal one", scope: "personal" })
  const file = memoryFile(cwd)
  assert.ok(file.startsWith(join(home, "memory")))
  assert.ok(existsSync(personalFile()))
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600)
  const before = readFileSync(file, "utf8")
  forgetMemory(cwd, listMemory(cwd).find((n) => n.content === "one").n)
  assert.ok(readFileSync(file, "utf8").startsWith(before), "forget appends")
  assert.equal(listMemory(cwd).length, 1)
})

test("HXT-MEM-06: the prompt section holds confirmed notes only, project first, newest first, ≤ 2,000 characters", () => {
  freshHome()
  const cwd = project()
  saveMemory({ cwd, content: "personal fact", scope: "personal" })
  saveMemory({ cwd, content: "old project fact" })
  saveMemory({ cwd, content: "new project fact" })
  saveMemory({ cwd, content: "unconfirmed fact" })
  for (const n of listMemory(cwd).filter((x) => x.content !== "unconfirmed fact")) confirmMemory(cwd, n.id)
  const section = memorySection(cwd)
  assert.ok(section.indexOf("new project fact") < section.indexOf("old project fact"))
  assert.ok(section.indexOf("old project fact") < section.indexOf("personal fact"))
  assert.doesNotMatch(section, /unconfirmed fact/)
  for (let i = 0; i < 40; i++) saveMemory({ cwd, content: `fact ${i} ${"x".repeat(90)}` })
  confirmAll(cwd)
  assert.ok(memorySection(cwd).length <= 2000 + 60)
})

test("HXT-MEM-07: search returns confirmed notes and only this session's own unconfirmed ones", () => {
  freshHome()
  const cwd = project()
  saveMemory({ cwd, content: "deploys use render", session: "m7-a" })
  saveMemory({ cwd, content: "deploys need approval", session: "m7-b" })
  confirmMemory(cwd, listMemory(cwd).find((n) => n.content === "deploys need approval").n)
  saveMemory({ cwd, content: "deploys on fridays", session: "m7-c" })
  const mine = searchMemory({ cwd, query: "deploys", session: "m7-a" }).map((n) => n.content)
  assert.deepEqual(mine.sort(), ["deploys need approval", "deploys use render"])
  assert.ok(!mine.includes("deploys on fridays"))
})

test("HXT-MEM-08: export, and import re-checks each note and saves it unconfirmed and untrusted", () => {
  freshHome()
  const cwd = project()
  saveMemory({ cwd, content: "a" })
  const exported = exportMemory(cwd)
  assert.equal(exported.notes.length, 1)
  const other = project()
  const { saved, refused } = importMemory(other, { notes: [{ content: "imported fact" }, { content: "password: secret123" }] })
  assert.equal(saved, 1)
  assert.equal(refused.length, 1)
  assert.equal(listMemory(other)[0].confirmed, false)
  assert.equal(listMemory(other)[0].untrusted, true)
})

test("HXT-MEM-09: at most 1,000 characters a note", () => {
  freshHome()
  assert.throws(() => saveMemory({ cwd: project(), content: "x".repeat(1001) }), /1000/)
  assert.throws(() => saveMemory({ cwd: project(), content: "  " }), /empty/)
})

test("HXT-MEM-10: kriya memory lists, confirms, refuses an untrusted confirm without --untrusted, forgets and exports", () => {
  const home = freshHome()
  const cwd = project()
  saveMemory({ cwd, content: "trusted note" })
  noteToolResult("s", "web_search")
  saveMemory({ cwd, content: "outside note", session: "s" })
  const k = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "memory", ...args], { cwd, env: { ...process.env, KRIYA_HOME: home }, encoding: "utf8" })
  assert.match(k().stdout, /unconfirmed.*outside note/)
  assert.equal(k("confirm", "1").status, 1, "number 1 is the newest: the outside note")
  assert.match(k("confirm", "1", "--untrusted").stdout, /Confirmed: outside note/)
  assert.match(k("confirm", "2").stdout, /Confirmed: trusted note/)
  assert.equal(JSON.parse(k("export").stdout).notes.length, 2)
  assert.match(k("forget", "2").stdout, /Forgotten/)
})

test("HXT-KG-04 / HXT-SEC-02: keyguard refuses tool calls naming ~/.kriya/{memory,trust,side}; KG-01…03 unchanged", async () => {
  const home = "/Users/p/.kriya"
  for (const args of [{ file_path: `${home}/memory/abc.jsonl` }, { command: "cat ~/.kriya/trust/hooks.json" }, { pattern: "x", path: ".kriya/side" }, { file_path: "C:\\Users\\p\\.kriya\\memory\\a" }]) assert.ok(storeGuard({ arguments: args }, home), JSON.stringify(args))
  for (const args of [{ file_path: "src/sidebar.tsx" }, { file_path: "docs/memory.md" }, { file_path: ".kriya/modes/review.md" }]) assert.equal(storeGuard({ arguments: args }, home), undefined, JSON.stringify(args))
  const { fileGuard } = await import("../plugins/keyguard/index.js")
  assert.ok(fileGuard({ arguments: { file_path: "~/.kriya/mcp-secrets.json" } }))
})

test("HXT-REC-01: the recall rows are in every profile, off unless --recall", () => {
  for (const file of ["kriya.dump.yml", "kriya-run.dump.yml", "kriya-acp.dump.yml"]) {
    const dump = readFileSync(join(ROOT, "expected", file), "utf8")
    assert.match(dump, /- id: kriya-recall\n(?:.*\n)*?\s+disabled: !!js process\.env\.KRIYA_RECALL !== 'on'/, file)
  }
})

test("HXT-REC-02 / 03: recall results carry the earlier-session label; the guidance says whole words", async () => {
  assert.ok(isRecallTool("session_search") && !isRecallTool("read"))
  const decision = await labelRecall({ name: "session_search" }, { content: [{ type: "text", text: "Session search results (1)" }] }, async () => ({ kind: "accept" }))
  assert.equal(decision.content[0].text, RECALL_LABEL)
  const untouched = await labelRecall({ name: "read" }, { content: [] }, async () => ({ kind: "accept" }))
  assert.equal(untouched.content, undefined)
  assert.match(RECALL_GUIDANCE, /whole words/)
})

test("HXT-SIL-recall (real DSH): the session-search tools mount with --recall and the engine says so", { timeout: 300_000 }, async () => {
  let offered = []
  const { run, engines, skips } = await switchedRun("recall", { chat: (body) => (body.tools?.length ? ((offered = body.tools.map((t) => t.function?.name ?? t.name)), { content: "Done." }) : { content: "Title" }) })
  assert.equal(run.code, 0, run.stderr.slice(-600))
  assert.ok(offered.includes("session_search"), offered.join(","))
  assert.ok(engines.some((e) => e.engine === "recall"), JSON.stringify(skips))
})

test("HXT-SIL-local-memory (real DSH): signed in, a skip that says Kriya's memory is used", { timeout: 300_000 }, async () => {
  let offered = []
  const { run, skips } = await switchedRun("local-memory", { chat: (body) => (body.tools?.length ? ((offered = body.tools.map((t) => t.function?.name ?? t.name)), { content: "Done." }) : { content: "Title" }) })
  assert.equal(run.code, 0, run.stderr.slice(-600))
  assert.ok(skips.some((e) => e.engine === "local-memory" && /Kriya's memory/.test(e.reason)))
  assert.ok(offered.includes("kriya_memory_save"), "signed in: Kriya's own memory tools, unchanged")
})

test("HXT-SIL-local-memory: Standalone, the Memory section is registered and the engine event is written", async () => {
  const home = freshHome()
  const cwd = project()
  const ctx = stubCtx()
  applyMemory(ctx, { KRIYA_LOCAL_MEMORY: "on", KRIYA_STANDALONE: "on", KRIYA_RUN_RECORD: "on" })
  saveMemory({ cwd, content: "confirmed fact" })
  confirmMemory(cwd, 1)
  for (const fn of ctx.listeners["agent/created"]) fn({ agent: { id: "a", session: { id: "sess1", header: { cwd } } } })
  const section = ctx.sections.find((s) => s.name === "kriya:memory")
  assert.match(section.text({ scope: { session: { id: "sess1", header: { cwd } } } }), /confirmed fact/)
  // Fixed for the session
  saveMemory({ cwd, content: "later fact" })
  confirmMemory(cwd, 1)
  assert.doesNotMatch(section.text({ scope: { session: { id: "sess1", header: { cwd } } } }), /later fact/)
  const { recordedEvents } = await import("./fixtures/hx/silent.js")
  assert.ok(recordedEvents(home).some((e) => e.kind === "engine" && e.engine === "local-memory"))
})

const progress = (runs, steps = 3, goal = "Add the export button") => ({ plan: { goal, steps: Array.from({ length: steps }, (_, i) => ({ title: `Step ${i + 1}`, doneWhen: "tests pass", paths: ["src/export"] })) }, runs })
const passAll = (n, steps = 3) => Array.from({ length: n }, (_, i) => ({ step: stepLabel(progress([], steps).plan, i + 1), command: "npm test", status: "pass" }))

test("HXT-RUL-01: a failure followed by a verified fix proposes the fix that passed, once", () => {
  freshHome()
  const cwd = project()
  const p = { runs: [{ step: "1. Fix totals", command: "npm test", status: "fail", kind: "assertion" }, { step: "1. Fix totals", command: "npm test", status: "pass", touched: ["src/totals.test.js"] }] }
  const made = proposeFromProgress(cwd, p)
  assert.equal(made.length, 1)
  assert.equal(made[0].text, fixText({ command: "npm test", kind: "assertion", step: "1. Fix totals", files: ["src/totals.test.js"] }))
  assert.match(made[0].text, /^When `npm test` fails \(assertion\), the fix that passed was: 1\. Fix totals \(src\/totals\.test\.js\)/)
  assert.equal(proposeFromProgress(cwd, p).length, 0)
  assert.equal(listRules(cwd).proposed.length, 1)
})

test("HXT-RUL-02 / 03: personal scope reaches every project; at most 12 rules, matching failure class first", () => {
  freshHome()
  const a = project()
  const b = project()
  const failure = (k, i) => ({ kind: k, excerpt: `Error ${k} at file${i}.js:1` })
  for (let i = 0; i < 14; i++) {
    noteFailure(a, `cmd${i}`, failure(i === 13 ? "syntax" : "type", i))
    noteFailure(a, `cmd${i}`, failure(i === 13 ? "syntax" : "type", i))
  }
  // Confirm 13 for the project and 1 (the syntax one) for every project
  for (let i = 0; i < 13; i++) confirmRule(a, 1, undefined, () => new Date(Date.UTC(2026, 0, 1 + i)))
  confirmRule(a, 1, "Personal: re-read edited files for syntax.", undefined, "personal")
  const lines = promptRules(a)
  assert.equal(lines.length, 12)
  // Seen recently: syntax and type are both recent here, so the newest of them lead
  assert.ok(lines.includes("- Personal: re-read edited files for syntax."))
  // B sees the personal rule
  assert.ok(promptRules(b).includes("- Personal: re-read edited files for syntax."))
  // Off, v1 exactly
  assert.ok(confirmedRules(a, {}).every((l) => l.startsWith("- ")))
  assert.deepEqual(confirmedRules(a, { KRIYA_RULES2: "on" }), lines, "fixed for the session")
})

test("HXT-RUL-04: a confirmed rule unused for 60 days is listed for review and kept", () => {
  freshHome()
  const cwd = project()
  noteFailure(cwd, "npm test", { kind: "type", excerpt: "TS2322 at a.ts:1" })
  noteFailure(cwd, "npm test", { kind: "type", excerpt: "TS2322 at a.ts:1" })
  confirmRule(cwd, 1, undefined, () => new Date("2026-01-01T00:00:00Z"))
  assert.equal(reviewRules(cwd, () => new Date("2026-02-01T00:00:00Z")).length, 0)
  assert.equal(reviewRules(cwd, () => new Date("2026-03-15T00:00:00Z")).length, 1)
  assert.equal(listRules(cwd).confirmed.length, 1, "nothing deleted")
})

test("HXT-RUL-05: v1's template and its confirm/dismiss flow are unchanged", () => {
  freshHome()
  const cwd = project()
  const failure = { kind: "assertion", excerpt: "AssertionError at a.test.js:3" }
  assert.equal(noteFailure(cwd, "npm test", failure), undefined)
  assert.equal(noteFailure(cwd, "npm test", failure).text, ruleText("npm test", failure))
  assert.equal(dismissRule(cwd, 1), ruleText("npm test", failure))
  assert.equal(noteFailure(cwd, "npm test", failure), undefined, "dismissed: never again")
})

test("HXT-SD-01: a verified run with ≥ 3 plan steps drafts SKILL.md; fewer steps or unverified are refused", () => {
  const home = freshHome()
  const text = draftFromProgress(progress(passAll(3)), { name: "add-export", mode: "boost" })
  assert.match(text, /^---\nname: add-export\n/)
  assert.match(text, /## When to use it[\s\S]*## Steps[\s\S]*1\. Step 1: done when tests pass[\s\S]*## Checks that passed[\s\S]*`npm test`/)
  assert.throws(() => draftFromProgress(progress(passAll(2), 2), { name: "x" }), /at least 3 steps/)
  assert.throws(() => draftFromProgress(progress(passAll(2)), { name: "x" }), /verified/)
  const file = saveDraft("add-export", text, { home })
  assert.ok(file.startsWith(draftsDir(home)))
})

test("HXT-SD-02: three delivered runs with the same mode and area offer once per pattern", () => {
  const home = freshHome()
  assert.equal(noteDelivered({ mode: "boost", paths: ["src/api/a.ts"], session: "1" }, home), null)
  assert.equal(noteDelivered({ mode: "boost", paths: ["src/api/b.ts"], session: "2" }, home), null)
  assert.equal(noteDelivered({ mode: "boost", paths: ["src/api/b.ts"], session: "2" }, home), null, "same session counts once")
  assert.deepEqual(noteDelivered({ mode: "boost", paths: ["src/api/c.ts"], session: "3" }, home), { pattern: "boost:src/api", mode: "boost", area: "src/api" })
  assert.equal(noteDelivered({ mode: "boost", paths: ["src/api/d.ts"], session: "4" }, home), null, "offered once")
  assert.equal(noteDelivered({ mode: "quick", paths: ["src/api/d.ts"], session: "5" }, home), null)
})

test("HXT-SD-03 / 04: a draft is never in a skills root; approve moves it; names validated; never over a skill", () => {
  const home = freshHome()
  const skills = join(home, "skills")
  saveDraft("add-export", draftFromProgress(progress(passAll(3)), { name: "add-export" }), { home })
  assert.ok(!existsSync(join(skills, "add-export")), "drafts live outside ~/.kriya/skills")
  assert.equal(listDrafts(home).length, 1)
  assert.throws(() => saveDraft("Bad Name", "x", { home }), /skill name/)
  assert.throws(() => saveDraft("../escape", "x", { home }), /skill name/)
  const to = approveDraft("add-export", { home, skills, text: "---\nname: add-export\n---\nEdited by the person\n" })
  assert.match(readFileSync(join(to, "SKILL.md"), "utf8"), /Edited by the person/)
  assert.equal(listDrafts(home).length, 0)
  mkdirSync(join(skills, "taken"), { recursive: true })
  assert.throws(() => saveDraft("taken", "x", { home, skills }), /already a skill/)
})

test("the Memory route: only the person's clicks confirm, and a draft needs an eligible verified run", async () => {
  freshHome()
  const cwd = project()
  saveMemory({ cwd, content: "route note" })
  const route = memoryRoute({ projects: () => [{ id: "p1", title: "P", directory: cwd }], env: { KRIYA_LOCAL_MEMORY: "on", KRIYA_STANDALONE: "on" } })
  const post = (body) => route(new Request("http://x/api/kriya.memory", { method: "POST", body: JSON.stringify(body) }))
  const view = await (await route(new Request("http://x/api/kriya.memory"))).json()
  assert.equal(view.notes[0].content, "route note")
  assert.ok(!("session" in view.notes[0]))
  assert.equal((await post({ action: "confirm", project: "p1", n: view.notes[0].id })).status, 200)
  assert.equal(listMemory(cwd)[0].confirmed, true)
  assert.equal((await post({ action: "draft", session: "nope", name: "x" })).status, 400)
})

test("Insights: per mode and model, delivered of runs and minutes, from run records", () => {
  const s = (work, model, status, ms) => [{ kind: "session", t: 0, work, model }, { kind: "tool", t: ms, name: "kriya_verify", status }]
  const rows = insights([s("boost", "local", "pass", 240_000), s("boost", "local", "fail", 120_000), s("quick", "budget", "pass", 60_000), [{ kind: "session", t: 0 }]])
  assert.equal(rows[0].text, "boost on local: 1 of 2 delivered, about 3 min each")
  assert.equal(rows.length, 2)
})
