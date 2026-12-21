import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply, COMMAND, compactRoute, compactWithFocus, ROUTE, SCOPE_NOTE } from "../plugins/compact-controls/index.js"
import { RESERVED_COMMANDS } from "../src/commands.js"
import { COMPACTION_AUTO_JS, COMPACTION_RETAIN_JS, COMPACTION_THRESHOLD_JS, CompactError, compactFile, compactionEnv, compactionOverrides, DSH_DEFAULTS, effectiveSettings, focusNote, projectKey, readCompact, sanitizeFocus, saveCompact, validateSettings } from "../src/compact-controls.js"
import { launchEnv } from "../src/launch.js"
import { HARNESS3_SWITCHES, HARNESS31_SWITCHES, SAVED_SWITCHES, STANDALONE_SWITCHES, SWITCHES, WORKFORCE_SWITCHES } from "../src/modes.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { privateFile, ROOT } from "./helpers.js"

// Harness 3.1, switch compact-controls (Kriya-Tavi REAUDIT HXR-67): settings validation and storage, the
// focus compaction through DSH's own compactNow, the route, the command, and the switch's off state.

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `kh-cc-${p}-`)))
const get = (path) => new Request(`http://kriya.test${path}`)
const post = (body) => new Request(`http://kriya.test${ROUTE}`, { method: "POST", body: JSON.stringify(body) })

test("every 3.1 switch defaults off in SWITCHES/workforce/harness3, is on in Standalone, and only UI-only ones join SAVED_SWITCHES", () => {
  assert.deepEqual(HARNESS31_SWITCHES, ["compact-controls", "settings-panel", "hooks-v2", "web-browse", "inline-ui", "github-write", "sidebar-more", "clear-command"])
  for (const flag of HARNESS31_SWITCHES) {
    const row = SWITCHES.find(([name]) => name === flag)
    assert.equal(row?.[2], false, flag)
    for (const list of [HARNESS3_SWITCHES, WORKFORCE_SWITCHES]) assert.ok(!list.includes(flag), flag)
    assert.ok(STANDALONE_SWITCHES.includes(flag), `standalone must include ${flag}`)
  }
  for (const flag of ["compact-controls", "inline-ui"]) assert.ok(SAVED_SWITCHES.includes(flag), flag)
  for (const flag of ["settings-panel", "hooks-v2", "web-browse", "github-write"]) assert.ok(!SAVED_SWITCHES.includes(flag), flag)
  for (const file of ["kriya.dump.yml", "kriya-run.dump.yml", "kriya-acp.dump.yml"]) {
    const dump = readFileSync(join(ROOT, "expected", file), "utf8")
    for (const [id, variable] of [["compact-controls", "KRIYA_COMPACT_CONTROLS"], ["settings-panel", "KRIYA_SETTINGS_PANEL"], ["web-browse", "KRIYA_WEB_BROWSE"], ["inline-ui", "KRIYA_INLINE_UI"], ["github-write", "KRIYA_GITHUB_WRITE"]])
      assert.match(dump, new RegExp(`- id: kriya-${id}\\n\\s+name: '@kriya-ai/harness-${id}'\\n\\s+disabled: !!js process\\.env\\.${variable} !== 'on'`), `${file} ${id}`)
  }
})

test("HXD-25: compactionEnv merges personal/project overrides safely and guarded !!js expressions fall back to DSH defaults", () => {
  const home = tmp("env-home")
  const repo = tmp("env-repo")
  mkdirSync(join(repo, ".git"))
  assert.deepEqual(compactionEnv(repo, home), {})
  saveCompact({ thresholdRatio: 0.9, retainRatio: 0.3 }, { home })
  assert.deepEqual(compactionEnv(repo, home), { KRIYA_COMPACT_THRESHOLD: "0.9", KRIYA_COMPACT_RETAIN: "0.3" })
  // Project threshold 0.5 makes personal retain 0.3 incompatible (0.3 >= 0.5/2), so retain is dropped
  saveCompact({ autoCompact: false, thresholdRatio: 0.5 }, { scope: "project", cwd: repo, home })
  assert.deepEqual(compactionEnv(repo, home), { KRIYA_COMPACT_AUTO: "false", KRIYA_COMPACT_THRESHOLD: "0.5" })
  // launchEnv strips shell-supplied KRIYA_COMPACT_* values when the switch is off
  const offEnv = launchEnv(null, { KRIYA_COMPACT_CONTROLS: "off", KRIYA_COMPACT_AUTO: "false", KRIYA_COMPACT_THRESHOLD: "0.5", KRIYA_COMPACT_RETAIN: "0.1" })
  assert.equal(offEnv.KRIYA_COMPACT_AUTO, undefined)
  assert.equal(offEnv.KRIYA_COMPACT_THRESHOLD, undefined)
  assert.equal(offEnv.KRIYA_COMPACT_RETAIN, undefined)
  // Evaluate the exact !!js expressions (auto unquoted from its YAML double-quotes)
  const evalCfg = (env) => ({
    auto: Function("process", `return (${JSON.parse(COMPACTION_AUTO_JS)})`)({ env }),
    thresholdRatio: Function("process", `return (${COMPACTION_THRESHOLD_JS})`)({ env }),
    retainRatio: Function("process", `return (${COMPACTION_RETAIN_JS})`)({ env }),
  })
  assert.deepEqual(evalCfg({ KRIYA_COMPACT_AUTO: "false", KRIYA_COMPACT_THRESHOLD: "0.5", KRIYA_COMPACT_RETAIN: "0.1" }), { auto: true, thresholdRatio: 0.8, retainRatio: 0.16 })
  assert.deepEqual(evalCfg({ KRIYA_COMPACT_CONTROLS: "on" }), { auto: true, thresholdRatio: 0.8, retainRatio: 0.16 })
  assert.deepEqual(evalCfg({ KRIYA_COMPACT_CONTROLS: "on", KRIYA_COMPACT_AUTO: "false", KRIYA_COMPACT_THRESHOLD: "0.65", KRIYA_COMPACT_RETAIN: "0.1" }), { auto: false, thresholdRatio: 0.65, retainRatio: 0.1 })
  assert.deepEqual(evalCfg({ KRIYA_COMPACT_CONTROLS: "on", KRIYA_COMPACT_THRESHOLD: "NaN", KRIYA_COMPACT_RETAIN: "bad" }), { auto: true, thresholdRatio: 0.8, retainRatio: 0.16 })
  assert.deepEqual(evalCfg({ KRIYA_COMPACT_CONTROLS: "on", KRIYA_COMPACT_THRESHOLD: "0.1", KRIYA_COMPACT_RETAIN: "0.9" }), { auto: true, thresholdRatio: 0.8, retainRatio: 0.16 })
  assert.deepEqual(evalCfg({ KRIYA_COMPACT_CONTROLS: "on", KRIYA_COMPACT_THRESHOLD: "0.5", KRIYA_COMPACT_RETAIN: "0.3" }), { auto: true, thresholdRatio: 0.5, retainRatio: 0.16 })
})

test("settings: unknown keys refused, ratios clamped and rounded, retain below half the threshold, focus sanitized", () => {
  assert.throws(() => validateSettings({ shell: "rm" }), CompactError)
  assert.throws(() => validateSettings([]), CompactError)
  assert.deepEqual(validateSettings({ thresholdRatio: 0.1 }), { thresholdRatio: 0.4 })
  assert.deepEqual(validateSettings({ thresholdRatio: 2 }), { thresholdRatio: 0.95 })
  assert.deepEqual(validateSettings({ thresholdRatio: "0.6543" }), { thresholdRatio: 0.65 })
  assert.throws(() => validateSettings({ thresholdRatio: Number.NaN }), /number/)
  assert.throws(() => validateSettings({ thresholdRatio: Infinity }), /number/)
  assert.throws(() => validateSettings({ autoCompact: "yes" }), /true or false/)
  assert.deepEqual(validateSettings({ thresholdRatio: 0.9, retainRatio: 0.3 }), { thresholdRatio: 0.9, retainRatio: 0.3 })
  // 0.4 isn't below half of DSH's 0.8
  assert.throws(() => validateSettings({ retainRatio: 0.4 }), /below half/)
  assert.throws(() => validateSettings({ thresholdRatio: 0.5, retainRatio: 0.25 }), /below half/)
  assert.equal(sanitizeFocus("  keep\u0000 the\u202E API\t\tnames  "), "keep the API names")
  assert.equal(sanitizeFocus(undefined), "")
  assert.throws(() => sanitizeFocus("x".repeat(501)), /at most 500/)
  assert.equal(sanitizeFocus("x".repeat(500)).length, 500)
  assert.throws(() => sanitizeFocus({}), CompactError)
})

test("storage: ~/.kriya/compact.json mode 0600, per-project blocks keyed by the canonical root, broken files never throw", () => {
  const home = tmp("home")
  const repo = tmp("repo")
  mkdirSync(join(repo, ".git"))
  mkdirSync(join(repo, "src"))
  // Unset: DSH's own defaults, and no overrides at all (byte-identical config)
  assert.deepEqual(effectiveSettings(repo, home).thresholdRatio, { value: DSH_DEFAULTS.thresholdRatio, from: "default" })
  assert.deepEqual(compactionOverrides(readCompact(home).personal), {})
  saveCompact({ thresholdRatio: 0.75, defaultFocus: "the API" }, { home })
  assert.ok(privateFile(compactFile(home)))
  saveCompact({ thresholdRatio: 0.65, autoCompact: false }, { scope: "project", cwd: join(repo, "src"), home })
  const file = JSON.parse(readFileSync(compactFile(home), "utf8"))
  assert.deepEqual(Object.keys(file.projects), [projectKey(repo)])
  const inProject = effectiveSettings(join(repo, "src"), home)
  assert.deepEqual(inProject.thresholdRatio, { value: 0.65, from: "project" })
  assert.deepEqual(inProject.autoCompact, { value: false, from: "project" })
  assert.deepEqual(inProject.defaultFocus, { value: "the API", from: "personal" })
  assert.deepEqual(compactionOverrides({ autoCompact: false, thresholdRatio: 0.65 }), { auto: false, thresholdRatio: 0.65 })
  // A symlink to the same project lands on the same block
  if (process.platform !== "win32") {
    const link = join(tmp("links"), "repo")
    symlinkSync(repo, link)
    assert.equal(effectiveSettings(link, home).thresholdRatio.value, 0.65)
  }
  assert.deepEqual(effectiveSettings(tmp("other"), home).thresholdRatio, { value: 0.75, from: "personal" })
  // Saving an empty project block removes it
  saveCompact({}, { scope: "project", cwd: repo, home })
  assert.deepEqual(JSON.parse(readFileSync(compactFile(home), "utf8")).projects, {})
  // Broken JSON and a refused block: no throw, the problem is named, defaults used
  writeFileSync(compactFile(home), "{nope")
  assert.match(readCompact(home).problem, /isn't valid JSON/)
  assert.equal(effectiveSettings(repo, home).thresholdRatio.from, "default")
  writeFileSync(compactFile(home), JSON.stringify({ personal: { retainRatio: 0.41 } }))
  assert.match(readCompact(home).problem, /refused/)
  assert.deepEqual(readCompact(home).personal, {})
  assert.throws(() => saveCompact({}, { scope: "everyone", home }), CompactError)
})

test("focus compaction: DSH's compactNow, then the focus as a note after the checkpoint; nothing added when there was nothing to compact", async () => {
  const injected = []
  const agent = { inject: (m) => injected.push(m) }
  const calls = []
  const compaction = { compactNow: async (...args) => (calls.push(args), { shadowedSeqs: [1, 2, 3], shadowedTokenCount: 900, summarySeq: 4 }) }
  const done = await compactWithFocus({ compaction, agent, focus: "keep the failing test names", commandId: "c1" })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], agent)
  assert.equal(calls[0][2], "c1")
  assert.equal(done.compacted, 3)
  assert.equal(done.focus, true)
  assert.equal(injected.length, 1)
  assert.match(JSON.stringify(injected[0]), /keep the failing test names/)
  assert.equal(JSON.stringify(injected[0]).includes(focusNote("keep the failing test names").slice(0, 20)), true)
  const empty = await compactWithFocus({ compaction: { compactNow: async () => null }, agent, focus: "x" })
  assert.equal(empty.focus, false)
  assert.equal(injected.length, 1)
  await assert.rejects(compactWithFocus({ compaction, agent: undefined, focus: "x" }), CompactError)
  await assert.rejects(compactWithFocus({ compaction, agent, focus: "y".repeat(600) }), /at most 500/)
})

test("route: GET settings with the honest scope note; POST save and compact; errors mapped, DSH's busy is 409", async () => {
  const home = tmp("home")
  const repo = tmp("repo")
  mkdirSync(join(repo, ".git"))
  const injected = []
  let busy = false
  const compaction = {
    compactNow: async () => {
      if (busy) throw Object.assign(new Error("busy"), { name: "ManualCompactionError", code: "busy" })
      return { shadowedSeqs: [1], shadowedTokenCount: 10 }
    },
  }
  const done = []
  const route = compactRoute({ home, cwdOf: (id) => (id === "s1" ? repo : undefined), agentOf: (id) => (id === "s1" ? { inject: (m) => injected.push(m) } : undefined), compaction, onDone: (id, e) => done.push([id, e]) })
  const got = await (await route(get(`${ROUTE}?session=s1`))).json()
  assert.equal(got.applied, true)
  assert.equal(got.scope, SCOPE_NOTE)
  assert.match(got.scope, /apply on next start/)
  assert.equal(got.project, true)
  assert.deepEqual(got.presets, [0.5, 0.65, 0.75, 0.85, 0.9])
  const saved = await route(post({ action: "save", scope: "project", session: "s1", settings: { thresholdRatio: 0.85 } }))
  assert.equal(saved.status, 200)
  assert.equal((await saved.json()).settings.thresholdRatio.from, "project")
  assert.equal((await route(post({ action: "save", scope: "project", session: "nope", settings: {} }))).status, 400)
  assert.equal((await route(post({ action: "save", settings: { bad: 1 } }))).status, 400)
  const compacted = await route(post({ action: "compact", session: "s1", focus: "the migration plan" }))
  assert.equal(compacted.status, 200)
  assert.equal(injected.length, 1)
  assert.deepEqual(done, [["s1", { compacted: 1, tokens: 10, focus: true }]])
  busy = true
  const refused = await route(post({ action: "compact", session: "s1", focus: "x" }))
  assert.equal(refused.status, 409)
  assert.match((await refused.json()).error, /idle/)
  assert.equal((await route(new Request(`http://kriya.test${ROUTE}`, { method: "POST", body: "{" }))).status, 400)
  assert.equal((await route(post({ action: "compact", session: "s2", focus: "x" }))).status, 400)
})

test("/compact-focus: its own name (DSH's /compact never shadowed); usage without a focus; the route registers on the web connection", async () => {
  assert.equal(COMMAND, "compact-focus")
  assert.notEqual(COMMAND, "compact")
  assert.ok(!RESERVED_COMMANDS.includes(COMMAND))
  const commands = []
  const routes = []
  const injected = []
  const agent = { session: { id: "s1", header: { cwd: tmp("cwd") } }, inject: (m) => injected.push(m) }
  const ctx = {
    commands: { register: (c) => commands.push(c) },
    on: () => {},
    get: (n) => (n === "compaction" ? { compactNow: async () => ({ shadowedSeqs: [1, 2], shadowedTokenCount: 50 }) } : undefined),
    inject: (_deps, fn) => fn({ effect: (f) => f(), connection: { fetch: { register: (r) => routes.push(r) } } }),
  }
  apply(ctx, {})
  assert.deepEqual(commands.map((c) => c.name), ["compact-focus"])
  assert.deepEqual(routes.map((r) => r.path), [ROUTE])
  const usage = await commands[0].handler({ agent, rawInput: "  ", signal: new AbortController().signal })
  assert.equal(usage.kind, "error")
  assert.match(usage.text, /Usage: \/compact-focus/)
  const ok = await commands[0].handler({ agent, rawInput: "keep the schema", signal: new AbortController().signal, commandId: "c" })
  assert.equal(ok.kind, "success")
  assert.match(ok.text, /Compacted 2 history items/)
  assert.equal(injected.length, 1)
  const tooLong = await commands[0].handler({ agent, rawInput: "z".repeat(501), signal: new AbortController().signal })
  assert.equal(tooLong.kind, "error")
  // A missing seam fails loudly, never quietly; with no compaction anywhere, the command says so
  assert.throws(() => apply({ ...ctx, commands: undefined }, {}), /ctx\.commands is missing/)
  const none = []
  apply({ ...ctx, compaction: undefined, get: () => undefined, commands: { register: (c) => none.push(c) } }, {})
  const missing = await none[0].handler({ agent, rawInput: "keep it", signal: new AbortController().signal })
  assert.equal(missing.kind, "error")
  assert.match(missing.text, /isn't loaded/)
  // The agent's own scope wins (the Web UI's presets)
  const scoped = []
  const own = { compactNow: async () => ({ shadowedSeqs: [9], shadowedTokenCount: 1 }) }
  apply({ ...ctx, get: () => undefined, commands: { register: (c) => scoped.push(c) } }, {})
  const viaAgent = await scoped[0].handler({ agent: { ...agent, ctx: { get: (n) => (n === "compaction" ? own : undefined) } }, rawInput: "keep it", signal: new AbortController().signal })
  assert.match(viaAgent.text, /Compacted 1 history item/)
})

test("HXT-SIL compact-controls (real DSH): on, the plugin loads in the pinned DSH and records its engine; off, nothing", { timeout: 300_000 }, async () => {
  const chat = (body) => (body.tools?.length ? { content: "Done." } : { content: "Title" })
  const on = await switchedRun("compact-controls", { chat })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-800))
  assert.ok(on.engines.some((e) => e.engine === "compact-controls" && e.applied === true), JSON.stringify(on.engines))
  const off = await switchedRun("run-record", { chat })
  assert.equal(off.run.code, 0, off.run.stderr.slice(-800))
  assert.ok(!off.events.some((e) => e.engine === "compact-controls"))
})

test("Web UI presets isolate compaction: DSH's own /compact runs it, the focus follows only a real compaction", async () => {
  const injected = []
  const agent = { inject: (m) => injected.push(m), session: { id: "s1" } }
  const lines = []
  const done = []
  const ran = (result) => async (a, signal) => {
    assert.equal(a, agent)
    assert.ok(signal instanceof AbortSignal)
    lines.push("/compact")
    return result && { commandId: "c1", result }
  }
  // Compacted (DSH points at its summary event): the focus note follows
  const ok = await compactWithFocus({ agent, focus: "Keep the API names.", runCompact: ran({ kind: "success", text: "Compacted 3 history items (~900 tokens).", sourceEventSeq: 12 }), onDone: (e) => done.push(e) })
  assert.equal(ok.compacted, true)
  assert.match(ok.text, /^Compacted 3 history items \(~900 tokens\)\. Your focus is kept/)
  assert.equal(injected.length, 1)
  assert.deepEqual(done.at(-1), { via: "command", compacted: true, focus: true })
  // Nothing to compact: no note, said so
  const none = await compactWithFocus({ agent, focus: "Keep it.", runCompact: ran({ kind: "success", text: "No compactable history yet." }), onDone: (e) => done.push(e) })
  assert.equal(none.compacted, false)
  assert.match(none.text, /No compactable history yet\. The focus wasn't added\./)
  assert.equal(injected.length, 1)
  // DSH's own error is passed on, never turned into success
  await assert.rejects(compactWithFocus({ agent, focus: "", runCompact: ran({ kind: "error", text: "Compaction cancelled." }) }), (e) => e instanceof CompactError && e.message === "Compaction cancelled.")
  // No /compact anywhere: said so
  await assert.rejects(compactWithFocus({ agent, focus: "", runCompact: ran(undefined) }), /has no \/compact/)
  assert.deepEqual(lines, ["/compact", "/compact", "/compact", "/compact"])
})

test("off, the Context tab sends no compaction request: the card is mounted only when the context answer says so", () => {
  const client = readFileSync(join(ROOT, "plugins", "context", "client.js"), "utf8")
  const index = readFileSync(join(ROOT, "plugins", "context", "index.js"), "utf8")
  assert.match(client, /data\.compactControls \? h\(Compaction, /)
  assert.match(index, /process\.env\.KRIYA_COMPACT_CONTROLS === "on" \? async \(request\) => \(\{ \.\.\.\(await route\(request\)\), compactControls: true \}\) : route/)
})
