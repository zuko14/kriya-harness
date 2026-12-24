import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply as applyWork, chipState, handleCommand } from "../plugins/work/index.js"
import { commandProblems, dshBuiltFiles } from "../scripts/check-seams.js"
import { expandTemplate, loadCommands, planImport, registerCommands, RESERVED_COMMANDS } from "../src/commands.js"
import { loadCustomModes, MAX_BODY, narrow, parseModeFile } from "../src/custom-modes.js"
import { chooseWork, customModes, NEW_MODES, WORK_MODES, workDeny, workForMessage, workGuidance, workNames, workPolicy } from "../src/work.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 3.0 HX5: custom modes (MODES §6) and custom slash commands (§8).
// HXT-CM-01…08, HXT-CMD-01…05, HXT-SIL-custom-modes, HXT-SIL-commands.

const ON = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on", KRIYA_CUSTOM_MODES: "on" }
const builtIn = (name) => WORK_MODES[name] ?? NEW_MODES[name]
const NAMES = ["read", "write", "edit", "bash", "grep", "kriya_swarm", "kriya_milestones", "kriya_plan", "pr_create", "deploy_preview", "browser_open"]
const project = (files = {}) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-hx5-")))
  mkdirSync(join(dir, ".git"))
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
  return dir
}
const mode = (front, body = "Be careful.") => `---\n${Object.entries(front).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : v}`).join("\n")}\n---\n${body}\n`
const lead = (cwd, id = `s-${Math.random()}`) => ({ id, session: { id, header: { cwd } } })
const refusal = (front, body) => {
  try {
    narrow(builtIn(String(front.base)), parseModeFile(mode(front, body)))
    return undefined
  } catch (error) {
    return error.message
  }
}

test("HXT-CM-01: off, custom mode files are inert", () => {
  const dir = project({ ".kriya/modes/docs.md": mode({ id: "docs", base: "quick" }) })
  const a = lead(dir)
  for (const env of [{ KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on", KRIYA_CUSTOM_MODES: "off" }, { KRIYA_WORK_MODES: "on", KRIYA_CUSTOM_MODES: "on" }]) {
    assert.equal(customModes(a, env), undefined)
    assert.ok(!workNames(env, a).includes("docs"))
  }
  assert.ok(workNames(ON, lead(dir)).includes("docs"))
  // Part of modes3 since 4.0 (H4-19)
  assert.ok(workNames({ KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }, lead(dir)).includes("docs"))
})

test("HXT-CM-02: a custom mode hides more tools, never fewer than its base", () => {
  const custom = narrow(NEW_MODES.review, parseModeFile(mode({ id: "r2", base: "review", hide: ["browser_open"] })))
  const base = NEW_MODES.review.deny(NAMES)
  const mine = custom.deny(NAMES)
  for (const tool of base) assert.ok(mine.includes(tool), tool)
  assert.ok(mine.includes("browser_open"))
  // There is no field that shows a tool: "show" is an unknown field
  assert.match(refusal({ id: "x", base: "review", show: ["write"] }), /unknown field show/)
})

test("HXT-CM-03: verification gets stricter, never looser", () => {
  assert.equal(narrow(WORK_MODES.quick, parseModeFile(mode({ id: "q", base: "quick", verify: "required" }))).verify, "required")
  assert.match(refusal({ id: "t", base: "test", verify: "none" }), /looser than test's required/)
  assert.match(refusal({ id: "r", base: "review", verify: "none" }), /looser/)
  assert.match(refusal({ id: "r", base: "review", verify: "maybe" }), /verify must be one of/)
})

test("HXT-CM-04: engines stay within the base's, plus critic and best-of-n ≤ 2", () => {
  const base = NEW_MODES.refactor.engines
  assert.deepEqual([...narrow(NEW_MODES.refactor, parseModeFile(mode({ id: "p", base: "refactor", engines: [...base, "critic", "best-of-n:2"] }))).engines], [...base, "critic", "best-of-n:2"])
  assert.match(refusal({ id: "p", base: "refactor", engines: [...base, "swarm"] }), /swarm isn't in refactor/)
  assert.match(refusal({ id: "p", base: "refactor", engines: ["best-of-n:3"] }), /at most 2/)
})

test("HXT-CM-05: an unknown field refuses the whole file, with the reason", () => {
  for (const field of ["permission", "model", "mcp", "hooks", "gates", "approvals", "url"]) assert.match(refusal({ id: "x", base: "quick", [field]: "yes" }), new RegExp(`unknown field ${field}`), field)
  const dir = project({ ".kriya/modes/x.md": mode({ id: "x", base: "quick", model: "big" }), ".kriya/modes/ok.md": mode({ id: "ok", base: "quick" }) })
  const { modes, refused } = loadCustomModes(dir, builtIn, { home: freshHome() })
  assert.deepEqual(Object.keys(modes), ["ok"], "one bad file never hides the others")
  assert.match(refused[0].reason, /unknown field model/)
  // And kriya modes shows it, exiting non-zero
  const run = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "modes"], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: freshHome() } })
  assert.equal(run.status, 1)
  assert.match(run.stdout, /refused .*x\.md: unknown field model/)
})

test("HXT-CM-06: the body is guidance only, at most 1,500 characters, after the base's", () => {
  assert.match(refusal({ id: "x", base: "quick" }, "y".repeat(MAX_BODY + 1)), /1501 characters; the limit is 1500/)
  const m = narrow(WORK_MODES.quick, parseModeFile(mode({ id: "x", base: "quick" }, "Only docs.")))
  assert.ok(m.guidance.startsWith(WORK_MODES.quick.guidance))
  assert.match(m.guidance, /Only docs\.$/)
  // Base must be built in; ids must fit and not be built-in names
  assert.match(refusal({ id: "x", base: "nope" }), /not a built-in mode/)
  const dir = project({ ".kriya/modes/review.md": mode({ id: "review", base: "quick" }), ".kriya/modes/Bad.md": mode({ id: "Bad", base: "quick" }) })
  const { refused } = loadCustomModes(dir, builtIn, { home: freshHome(), reserved: RESERVED_COMMANDS })
  assert.deepEqual(refused.map((r) => r.reason).sort(), ["id must match ^[a-z][a-z0-9_-]*$", "review is a built-in name"].sort())
})

test("HXT-CM-07: read when the session starts, not mid-session; a new session sees the edit", () => {
  const dir = project({ ".kriya/modes/docs.md": mode({ id: "docs", base: "quick" }, "First.") })
  const a = lead(dir)
  chooseWork(a, "docs", ON)
  workForMessage(a, "go", ON)
  assert.match(workGuidance(a, ON), /First\.$/)
  // The agent edits the file to widen itself: nothing changes in this session
  writeFileSync(join(dir, ".kriya", "modes", "docs.md"), mode({ id: "docs", base: "quick", verify: "required" }, "Second."))
  assert.match(workGuidance(a, ON), /First\.$/)
  const b = lead(dir)
  chooseWork(b, "docs", ON)
  workForMessage(b, "go", ON)
  assert.match(workGuidance(b, ON), /Second\.$/)
  // An edit that tries to widen is still refused at the next start
  writeFileSync(join(dir, ".kriya", "modes", "docs.md"), mode({ id: "docs", base: "quick", permission: "full" }))
  assert.equal(customModes(lead(dir), ON).modes.docs, undefined)
})

test("HXT-CM-08: project beats personal; paths add the scope check; the picker's Yours group lists them", () => {
  const home = freshHome()
  mkdirSync(join(home, "modes"), { recursive: true })
  writeFileSync(join(home, "modes", "docs.md"), mode({ id: "docs", base: "quick", description: "personal" }))
  const dir = project({ ".kriya/modes/docs.md": mode({ id: "docs", base: "quick", description: "project", verify: "required", paths: ["docs/**", "*.md"] }) })
  const { modes, shadowed } = loadCustomModes(dir, builtIn, { home })
  assert.equal(modes.docs.what, "project")
  assert.equal(shadowed.length, 1)
  const a = lead(dir, "yours-1")
  chooseWork(a, "docs", ON)
  workForMessage(a, "fix the readme", ON)
  assert.deepEqual(workPolicy(a, ON), { mode: "docs", verify: "required", contract: "none", paths: ["docs/**", "*.md"] })
  assert.ok(workDeny(a, NAMES, ON).length >= WORK_MODES.quick.deny(NAMES).length)
  const saved = { ...process.env }
  Object.assign(process.env, ON)
  try {
    const groups = chipState("yours-1", ON).groups
    assert.equal(groups.at(-1).label, "Yours")
    assert.deepEqual(groups.at(-1).modes.map((m) => m.id), ["docs"])
  } finally {
    for (const k of Object.keys(ON)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  }
})

test("HX5 templates: Docs, Incident, Data, Performance, Debug and Resolve each load and narrow", () => {
  const files = readdirSync(join(ROOT, "kriya-modes")).sort()
  assert.deepEqual(files, ["contract.md", "data.md", "debug.md", "docs.md", "incident.md", "legacy.md", "performance.md", "resolve.md", "split.md"])
  const dir = project(Object.fromEntries(files.map((f) => [`.kriya/modes/${f}`, readFileSync(join(ROOT, "kriya-modes", f), "utf8")])))
  const { modes, refused } = loadCustomModes(dir, builtIn, { home: freshHome(), reserved: RESERVED_COMMANDS })
  assert.deepEqual(refused, [])
  assert.deepEqual(Object.keys(modes).sort(), ["contract", "data", "debug", "docs", "incident", "legacy", "performance", "resolve", "split"])
})

const cmd = (body, front = {}) => `${Object.keys(front).length ? `---\n${Object.entries(front).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n` : ""}${body}\n`

test("HXT-CMD-01: a reserved name is skipped as shadowed by a built-in", () => {
  const dir = project({ ".kriya/commands/plan.md": cmd("x"), ".kriya/commands/review.md": cmd("x"), ".kriya/commands/fixit.md": cmd("Fix $ARGUMENTS") })
  const { commands, skipped } = loadCommands(dir, { home: freshHome() })
  assert.deepEqual(commands.map((c) => c.name), ["fixit"])
  assert.deepEqual(skipped.map((s) => [s.name, s.reason]).sort(), [["plan", "shadowed by a built-in"], ["review", "shadowed by a built-in"]])
  for (const name of ["compact", "export", "feedback", "goal", "permission", "plan", "quick", "work", "btw", "best-of-n", "rewind"]) assert.ok(RESERVED_COMMANDS.includes(name), name)
})

test("HXT-CMD-02: an invalid name is skipped; folders join with '-'", () => {
  const dir = project({ ".kriya/commands/Fix It.md": cmd("x"), ".kriya/commands/1st.md": cmd("x"), ".kriya/commands/git/sync.md": cmd("Sync $1 to $2") })
  const { commands, skipped } = loadCommands(dir, { home: freshHome() })
  assert.deepEqual(commands.map((c) => c.name), ["git-sync"])
  assert.deepEqual(skipped.map((s) => s.reason), ["invalid name", "invalid name"])
  assert.equal(expandTemplate(commands[0].template, "main origin"), "Sync main to origin")
  assert.equal(expandTemplate("Do $ARGUMENTS now ($3)", "a b"), "Do a b now ()")
})

test("HXT-CMD-03: project beats personal for the same name; the loser is listed", () => {
  const home = freshHome()
  mkdirSync(join(home, "commands"), { recursive: true })
  writeFileSync(join(home, "commands", "ship-notes.md"), cmd("personal"))
  writeFileSync(join(home, "commands", "mine.md"), cmd("mine only"))
  const dir = project({ ".kriya/commands/ship-notes.md": cmd("project", { mode: "review", description: "Notes" }) })
  const { commands, skipped } = loadCommands(dir, { home })
  assert.deepEqual(commands.map((c) => [c.name, c.scope]), [["ship-notes", "project"], ["mine", "personal"]])
  assert.match(skipped[0].reason, /shadowed by .*ship-notes\.md/)
})

test("HXT-CMD-04: each registration in its own try; a command is only the person's message with its mode", () => {
  const names = []
  const registry = { register: ({ name }) => (name === "boom" ? (() => { throw new Error('command "boom" is already registered') })() : names.push(name)) }
  const { registered, failed } = registerCommands(registry, [{ name: "a", template: "x", description: "" }, { name: "boom", template: "x", description: "" }, { name: "b", template: "x", description: "" }], () => {})
  assert.deepEqual(registered, ["a", "b"])
  assert.match(failed[0].reason, /already registered/)
  // The handler sends text and sets the mode for that one message
  const sent = []
  const agent = { id: "c1", session: { id: "c1", header: { cwd: project() } }, followup: (m) => sent.push(m) }
  const saved = { ...process.env }
  Object.assign(process.env, ON)
  try {
    handleCommand({ name: "audit", template: "Audit $ARGUMENTS", mode: "review" }, { agent, rawInput: "src/auth" })
    assert.equal(sent[0].content.at(-1).text, "Audit src/auth")
    assert.equal(workForMessage(agent, "Audit src/auth", ON), "review")
    assert.notEqual(workForMessage(agent, "rename the button", ON), "review", "the mode holds for that message only")
  } finally {
    for (const k of Object.keys(ON)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  }
  // Off: no command registered at all
  const off = []
  applyWork({ effect: (f) => f(), commands: { register: (c) => off.push(c.name) }, connection: { fetch: { register: () => {} } } })
  assert.ok(!off.includes("fixit") && off.every((n) => RESERVED_COMMANDS.includes(n)))
})

test("HXT-CMD-05: check-seams fails when the pinned DSH registers a name missing from the reserved list", () => {
  assert.deepEqual(commandProblems(dshBuiltFiles()), [])
  const planted = [...dshBuiltFiles(), { name: "planted.js", code: 'ctx.commands.register({ definitionId: x, name: "hxnew", description: "d" })' }]
  assert.deepEqual(commandProblems(planted), ["DSH registers /hxnew, which isn't in src/commands.js RESERVED_COMMANDS: add it so a custom command can't take it"])
  const run = spawnSync(process.execPath, [join(ROOT, "scripts", "check-seams.js")], { encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
})

test("kriya commands import shows each Claude Code command and its dropped fields; writes only with --yes", () => {
  const dir = project({ ".claude/commands/review-pr.md": "---\ndescription: Review a PR\nallowed-tools: Bash(git:*)\nmodel: opus\n---\nReview PR $ARGUMENTS\n", ".claude/commands/plan.md": "plan it\n" })
  const plan = planImport(join(dir, ".claude", "commands"), join(dir, ".kriya", "commands"))
  const byName = Object.fromEntries(plan.map((p) => [p.name, p]))
  assert.deepEqual(byName["review-pr"].dropped, ["allowed-tools", "model"])
  assert.equal(byName["review-pr"].text, "---\ndescription: Review a PR\n---\nReview PR $ARGUMENTS\n")
  assert.equal(byName.plan.problem, "shadowed by a built-in")
  const show = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "commands", "import", "--from", ".claude/commands"], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: freshHome() } })
  assert.equal(show.status, 0, show.stderr)
  assert.match(show.stdout, /dropped \(Kriya doesn't support\): allowed-tools, model/)
  assert.match(show.stdout, /Nothing written/)
  const yes = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "commands", "import", "--from", ".claude/commands", "--yes"], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: freshHome() } })
  assert.equal(yes.status, 0, yes.stderr)
  assert.deepEqual(readdirSync(join(dir, ".kriya", "commands")), ["review-pr.md"])
})

test("HXT-SIL-custom-modes / HXT-SIL-commands: on but unable to act is unavailable, with the reason", async () => {
  const { featureMatrix } = await import("../src/features.js")
  const home = freshHome()
  const row = (env, name) => featureMatrix({ env, home }).find((r) => r.switch === name)
  // Custom modes have no row of their own since 4.0 (H4-19): modes3's says it for both
  assert.equal(row({ KRIYA_MODES3: "on" }, "modes3").state, "unavailable")
  assert.match(row({ KRIYA_MODES3: "on" }, "modes3").reason, /--work-modes/)
  // 3.1.x hardening Wave 2: both load in the kriya-work bundle row, which also needs the loop
  assert.equal(row({ KRIYA_MODES3: "on", KRIYA_WORK_MODES: "on" }, "modes3").state, "unavailable")
  assert.equal(row({ KRIYA_MODES3: "on", KRIYA_WORK_MODES: "on", KRIYA_LOOP: "on" }, "modes3").state, "on")
  assert.equal(row({ KRIYA_COMMANDS: "on" }, "commands").state, "unavailable")
  assert.equal(row({ KRIYA_COMMANDS: "on", KRIYA_WORK_MODES: "on" }, "commands").state, "unavailable")
  assert.equal(row({ KRIYA_COMMANDS: "on", KRIYA_WORK_MODES: "on", KRIYA_LOOP: "on" }, "commands").state, "on")
})

test("HX5 /work <custom id> replies with the mode's label and lists Yours", async () => {
  const { handleWork } = await import("../plugins/work/index.js")
  const dir = project({ ".kriya/modes/docs.md": mode({ id: "docs", label: "Docs", base: "quick", description: "Docs only" }) })
  const a = lead(dir, "summary-1")
  const saved = { ...process.env }
  Object.assign(process.env, ON)
  try {
    const reply = handleWork({ agent: a, rawInput: "docs" })
    assert.equal(reply.kind, "success")
    assert.match(reply.text, /Work mode: Docs/)
    assert.match(reply.text, /Yours:\n {2}\/work docs {2}Docs only/)
  } finally {
    for (const k of Object.keys(ON)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  }
})
