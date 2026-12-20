import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply, ROUTE, settingsRoute } from "../plugins/settings-panel/index.js"
import { compactFile, saveCompact } from "../src/compact-controls.js"
import { SAVED_SWITCHES, SWITCHES } from "../src/modes.js"
import { filterRows, GROUPS, projectSettings, PROPOSED_SAVED, RESET_WORD, resetSettings, saveSetting, SENSITIVE, settingsRows } from "../src/settings-panel.js"
import { safeRealpath } from "../src/skill-switches.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { ROOT } from "./helpers.js"

// Harness 3.1, switch settings-panel: every switch grouped, the HXD-20 boundary (sensitive switches never
// saved), search and chips, read-only per-project settings, and reset behind the typed word.

const tmp = (p) => safeRealpath(mkdtempSync(join(tmpdir(), `kh-st-${p}-`)))
const get = (q = "") => new Request(`http://kriya.test${ROUTE}${q}`)
const post = (body) => new Request(`http://kriya.test${ROUTE}`, { method: "POST", body: JSON.stringify(body) })

test("groups: every switch once; approved UI-only switches join SAVED_SWITCHES; HXD-20's sensitive switches never saveable", () => {
  const home = tmp("home")
  const rows = settingsRows({ env: {}, home })
  assert.deepEqual(rows.map((r) => r.switch), SWITCHES.map(([flag]) => flag))
  for (const r of rows) {
    assert.ok(GROUPS.some(([id]) => id === r.group), r.switch)
    assert.equal(r.state, "off", r.switch)
    assert.equal(r.command, `kriya --${r.switch}`)
  }
  for (const flag of SENSITIVE) {
    assert.equal(rows.find((r) => r.switch === flag).group, "sensitive", flag)
    assert.ok(!SAVED_SWITCHES.includes(flag), `${flag} must never be in SAVED_SWITCHES without the owner (HXD-20)`)
    assert.throws(() => saveSetting(flag, true, home), /never saved/)
  }
  for (const flag of ["hooks", "hooks-v2", "automations", "route-policy", "web-browse", "github-write"]) assert.ok(SENSITIVE.includes(flag))
  assert.deepEqual(PROPOSED_SAVED, [])
  for (const flag of ["activity-ui", "compact-controls", "inline-ui"]) {
    assert.ok(SAVED_SWITCHES.includes(flag), `${flag} approved for SAVED_SWITCHES (HXD-20, 2026-12-20)`)
    assert.equal(rows.find((r) => r.switch === flag).group, "saveable", flag)
  }
  for (const flag of SAVED_SWITCHES) assert.equal(rows.find((r) => r.switch === flag).group, "saveable")
  assert.ok(rows.filter((r) => r.era === "3.1").length === 6)
})

test("saving: a saveable switch saved for the next start shows 'needs restart'; bad values refused", () => {
  const home = tmp("home")
  const flag = SAVED_SWITCHES[0]
  const variable = SWITCHES.find(([f]) => f === flag)[1]
  assert.throws(() => saveSetting(flag, "yes", home), /On or off/)
  saveSetting(flag, true, home)
  const row = settingsRows({ env: {}, home }).find((r) => r.switch === flag)
  assert.equal(row.saved, true)
  assert.equal(row.setBy, "you (saved here)")
  assert.equal(row.needsRestart, true)
  assert.equal(settingsRows({ env: { [variable]: "on" }, home }).find((r) => r.switch === flag).needsRestart, false)
})

test("search and chips: name, variable and reason searched, case ignored; state chips on, off, unavailable, restart", () => {
  const rows = settingsRows({ env: { KRIYA_RUN_RECORD: "on" }, home: tmp("home") })
  assert.deepEqual(filterRows(rows, { q: "GITHUB" }).map((r) => r.switch), ["github-write"])
  assert.ok(filterRows(rows, { q: "KRIYA_WEB_BROWSE" }).some((r) => r.switch === "web-browse"))
  assert.deepEqual(filterRows(rows, { state: "on" }).map((r) => r.switch), ["run-record"])
  assert.equal(filterRows(rows, { state: "restart" }).length, 0)
  assert.equal(filterRows(rows, { state: "bogus" }).length, rows.length)
  assert.equal(filterRows(rows, { q: "zzz-nothing" }).length, 0)
})

test("project settings are read only, with each person-only action named; a part that can't be read is named, never hidden", () => {
  const home = tmp("home")
  process.env.KRIYA_HOME = home
  const repo = tmp("repo")
  mkdirSync(join(repo, ".git"))
  mkdirSync(join(repo, ".kriya"))
  writeFileSync(join(repo, ".kriya", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }))
  const before = readFileSync(join(repo, ".kriya", "hooks.json"), "utf8")
  const p = projectSettings(repo, { env: {}, home })
  assert.equal(p.root, repo)
  assert.equal(p.compaction.applied, false)
  assert.equal(projectSettings(repo, { env: { KRIYA_COMPACT_CONTROLS: "on" }, home }).compaction.applied, true)
  assert.deepEqual(p.hooks.files.map((f) => [f.scope, f.trusted, f.commands]), [["project", false, 1]])
  assert.match(p.hooks.action, /kriya hooks trust/)
  assert.match(p.mcp.action, /you add and trust servers yourself/)
  assert.match(p.skills.action, /kriya skills/)
  assert.deepEqual(p.problems, [])
  // Nothing written: no trust, no change
  assert.equal(readFileSync(join(repo, ".kriya", "hooks.json"), "utf8"), before)
  assert.ok(!existsSync(join(home, "trust.json")))
  assert.equal(projectSettings(undefined, { home }), null)
})

test("reset: only after the typed word; removes only switches.json and compact.json", () => {
  const home = tmp("home")
  saveSetting(SAVED_SWITCHES[0], true, home)
  saveCompact({ thresholdRatio: 0.7 }, { home })
  writeFileSync(join(home, "hooks.json"), "{}")
  writeFileSync(join(home, "mcp.json"), "{}")
  assert.throws(() => resetSettings("yes", home), new RegExp(`Type ${RESET_WORD}`))
  assert.ok(existsSync(compactFile(home)))
  const done = resetSettings(RESET_WORD, home)
  assert.deepEqual(done.removed.sort(), ["compact.json", "switches.json"])
  assert.ok(!existsSync(join(home, "switches.json")))
  assert.ok(!existsSync(compactFile(home)))
  assert.ok(existsSync(join(home, "hooks.json")))
  assert.ok(existsSync(join(home, "mcp.json")))
  assert.deepEqual(resetSettings(RESET_WORD, home).removed, [])
})

test("route: GET groups and the chosen project; POST save (saveable only) and reset (typed word); errors are 400", async () => {
  const home = tmp("home")
  const repo = tmp("repo")
  mkdirSync(join(repo, ".git"))
  const route = settingsRoute({ env: {}, home, projects: () => [{ id: "p1", title: "Repo", directory: repo }, { id: "p2", title: "No folder" }] })
  const all = await (await route(get())).json()
  assert.equal(all.total, SWITCHES.length)
  assert.deepEqual(all.projects, [{ id: "p1", title: "Repo" }])
  assert.equal(all.project.root, repo)
  const found = await (await route(get("?q=hooks&state=off"))).json()
  assert.ok(found.groups.flatMap((g) => g.rows).every((r) => /hooks/i.test(`${r.switch} ${r.variable} ${r.reason} ${r.why}`)))
  assert.equal((await route(post({ action: "save", switch: "github-write", on: true }))).status, 400)
  assert.equal((await route(post({ action: "save", switch: SAVED_SWITCHES[0], on: true }))).status, 200)
  assert.equal((await route(post({ action: "reset", confirm: "please" }))).status, 400)
  assert.equal((await route(post({ action: "reset", confirm: RESET_WORD }))).status, 200)
  assert.equal((await route(new Request(`http://kriya.test${ROUTE}`, { method: "POST", body: "{" }))).status, 400)
  assert.equal((await route(post({ action: "trust" }))).status, 400)
  // The route never touches trust or skills
  const code = readFileSync(join(ROOT, "plugins", "settings-panel", "index.js"), "utf8") + readFileSync(join(ROOT, "src", "settings-panel.js"), "utf8")
  assert.doesNotMatch(code, /\btrust\(|untrust\(|setSkill|writeSwitches|personOnly\s*[:=]\s*false/)
})

test("apply registers the route only through the web connection; the client page renders only when the route answers", () => {
  const routes = []
  apply({ on: () => {}, get: () => undefined, inject: (_d, fn) => fn({ effect: (f) => f(), connection: { fetch: { register: (r) => routes.push(r) } } }) }, {})
  assert.deepEqual(routes.map((r) => r.path), [ROUTE])
  const client = readFileSync(join(ROOT, "plugins", "settings-panel", "client.js"), "utf8")
  assert.match(client, /role: "alertdialog"/)
  assert.match(client, /Escape/)
})

test("HXT-SIL settings-panel (real DSH): on, it loads and records its engine; off, nothing", { timeout: 300_000 }, async () => {
  const chat = (body) => (body.tools?.length ? { content: "Done." } : { content: "Title" })
  const on = await switchedRun("settings-panel", { chat })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-800))
  assert.ok(on.engines.some((e) => e.engine === "settings-panel"), JSON.stringify(on.engines))
  const off = await switchedRun("run-record", { chat })
  assert.ok(!off.events.some((e) => e.engine === "settings-panel"))
})

test("project hooks are read with hooks-v2 when it's on: a prompt hook is listed, not refused", () => {
  const home = tmp("home")
  const repo = tmp("repo")
  mkdirSync(join(repo, ".git"))
  mkdirSync(join(repo, ".kriya"))
  writeFileSync(join(repo, ".kriya", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "prompt", prompt: "Block writes to secrets/." }] }] } }))
  assert.match(projectSettings(repo, { env: {}, home }).hooks.files[0].error, /only "type": "command"/)
  const v2 = projectSettings(repo, { env: { KRIYA_HOOKS_V2: "on" }, home }).hooks.files[0]
  assert.equal(v2.error, null)
  assert.equal(v2.commands, 1)
})
