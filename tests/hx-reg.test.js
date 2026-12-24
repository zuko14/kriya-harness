import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { planTiers } from "../src/launch.js"
import { applyWorkforce, HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, STANDALONE_SWITCHES, switchEnv, SWITCHES, WORKFORCE_SWITCHES } from "../src/modes.js"
import { startFakeKriya } from "./fake-kriya.js"
import { SESSIONS, snapshot } from "./fixtures/hx/sessions.js"

// Harness 3.0 regression core (TEST_STRATEGY §1, HXT-REG-01/02/04/05): with every 3.0
// switch off, 3.0 is invisible. The fixtures were recorded on 2.6.0 at HX0 and are
// never re-recorded by a 3.0 phase: a difference here is a regression, not a refresh.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const HX = join(ROOT, "tests", "fixtures", "hx")
const json = (path) => JSON.parse(readFileSync(path, "utf8"))

/** A dump's plugin rows, comment lines (group headers name their patchers) left out */
const rows = (yml) =>
  yml
    .split(/^(?=- id: )/m)
    .map((row) =>
      row
        .split("\n")
        .filter((line) => line && !line.startsWith("#"))
        .join("\n"),
    )
    .filter(Boolean)

// The two 2.6.0 values 3.0/3.1 may change (CHANGE_IMPACT §3, bundle rows; HX4 HXD-03, 3.1 HXD-25):
// 1. the preset registry's default, still naming DSH's `standard` with kriya-presets off;
// 2. top-level compaction-basic's auto/thresholdRatio/retainRatio, evaluating to DSH defaults (true, 0.8, 0.16) with compact-controls off.
const COMPACT_BLOCK = [
  "    auto: !!js >-",
  "      process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "      process.env.KRIYA_COMPACT_AUTO !== 'false' : true",
  "    thresholdRatio: !!js >-",
  "      ((v) => Number.isFinite(v) && v >= 0.4 && v <= 0.95 ? v :",
  "      0.8)(process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "      Number(process.env.KRIYA_COMPACT_THRESHOLD || 0.8) : 0.8)",
  "    retainRatio: !!js >-",
  "      ((r, t) => Number.isFinite(r) && r >= 0.05 && r <= 0.4 && r < t / 2 ? r :",
  "      0.16)(process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "      Number(process.env.KRIYA_COMPACT_RETAIN || 0.16) : 0.16, ((t) =>",
  "      Number.isFinite(t) && t >= 0.4 && t <= 0.95 ? t :",
  "      0.8)(process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "      Number(process.env.KRIYA_COMPACT_THRESHOLD || 0.8) : 0.8))",
  "",
].join("\n")
// 3. the picker's models expression gains one final map (3.1.x hardening Wave 2, vision): only ids the launcher lists in
// KRIYA_MODEL_IMAGES that have no `input` yet change, so 2.6.0's environment evaluates identically (hx-hardening-w2).
const VISION_BEFORE = [
  "          xhigh: 'xhigh' }, compat: { thinkingFormat: 'openrouter' } } : m))",
  "          ((() => { try { return JSON.parse(process.env.KRIYA_MODEL_NAMES ||",
].join("\n")
const VISION_AFTER = [
  "          xhigh: 'xhigh' }, compat: { thinkingFormat: 'openrouter' } } : m)",
  "          .map((m) => !m.input && (process.env.KRIYA_MODEL_IMAGES ||",
  "          '').split(',').includes(m.id) ? { ...m, input: ['text', 'image'] } :",
  "          m)) ((() => { try { return JSON.parse(process.env.KRIYA_MODEL_NAMES ||",
].join("\n")
// 4. DSH's workspace-changes is off (owner, 2026-12-23, HXR-180): it started the programs a project's .git/config names.
// Signed in too, until DSH ships a fix.
const CHANGED_FILES = "- id: workspace-changes\n  name: '@deepseek-ai/dsh-workspace-changes'"
const ALLOWED = [
  // Wave 5: only in Kriya's own profile (preset-kriya-standard's guard); still `standard` with the switch off
  ["    default: standard", "    default: !!js >-\n      process.env.KRIYA_PRESETS === 'on' && ctx.get('profileContext')?.name ===\n      'kriya' ? 'kriya-standard' : 'standard'"],
  ["", COMPACT_BLOCK],
  [VISION_BEFORE, VISION_AFTER],
  [CHANGED_FILES, `${CHANGED_FILES}\n  disabled: true`],
]
// The dump folds a long `disabled` expression over lines (`!!js >-`); read it as the one line it is
const unfold = (row) => row.replace(/disabled: !!js >-\n((?:[ ]{4,}.*(?:\n|$))+)/, (_, body) => `disabled: !!js ${body.split("\n").map((l) => l.trim()).filter(Boolean).join(" ")}\n`)
const allowed = (row) => ALLOWED.reduce((r, [before, after]) => r.replace(after, before), row)

test("HXT-REG-01: every profile keeps 2.6.0's composed config; new rows only, each disabled", () => {
  for (const file of readdirSync(join(HX, "dumps-2.6.0"))) {
    const before = rows(readFileSync(join(HX, "dumps-2.6.0", file), "utf8"))
    const after = rows(readFileSync(join(ROOT, "expected", file), "utf8")).map(allowed)
    let at = 0
    for (const row of after) {
      if (row === before[at]) at++
      // Off under the default environment: disabled outright or by a Kriya switch that defaults off
      // (Wave E: a row several default-off switches share joins them with &&: still off unless one is on)
      else assert.match(unfold(row), /^\s+disabled: (?:true|!!js process\.env\.KRIYA_[A-Z0-9_]+ !== 'on'(?: && process\.env\.KRIYA_[A-Z0-9_]+ !== 'on')*)$/m, `${file}: a new row must be disabled by default:\n${row}`)
    }
    assert.equal(at, before.length, `${file}: 2.6.0 row changed or removed:\n${before[at]}`)
  }
})

// Session 1B (2026-12-22): the owner's brief rewrites all 13 non-editing skills, and Standalone puts the best picks'
// bodies in the prompt. So an inlined body may differ from 2.6.0's only by being, word for word, the one this package
// ships; which skills are picked, their order and everything around them must still be 2.6.0's. Snapshots unedited.
const SHIPPED = Object.fromEntries(json(join(ROOT, "kriya-skills", "index.json")).items.filter((s) => !s.editing).map((s) => [s.id, s.body.trim()]))
const skillText = (requests, sameAs) =>
  JSON.parse(JSON.stringify(requests), (_key, value) =>
    typeof value === "string" ? value.replace(/<skill_content name="([\w.:-]+)">\n([\s\S]*?)\n<\/skill_content>/g, (whole, id, body) => (SHIPPED[id] && sameAs(id, body) ? `<skill ${id}>` : whole)) : value,
  )

test("HXT-REG-02: only a skill's shipped text is excused; another text, another pick or anything around it still fails", () => {
  const same = (id, body) => body === SHIPPED[id]
  const prompt = (id, body, rest = "") => [{ messages: [{ role: "system", content: `Before\n<skill_content name="${id}">\n${body}\n</skill_content>\nAfter${rest}` }] }]
  const recorded = skillText(prompt("kriya-tdd", "2.6.0's text"), () => true)
  assert.deepEqual(skillText(prompt("kriya-tdd", SHIPPED["kriya-tdd"]), same), recorded)
  assert.notDeepEqual(skillText(prompt("kriya-tdd", `${SHIPPED["kriya-tdd"]} more`), same), recorded)
  assert.notDeepEqual(skillText(prompt("kriya-lean", SHIPPED["kriya-lean"]), same), recorded)
  assert.notDeepEqual(skillText(prompt("kriya-tdd", SHIPPED["kriya-tdd"], "!"), same), recorded)
  assert.equal(SHIPPED["kriya-edit-core"], undefined)
})

// The real pinned DSH with a scripted model; 2.6.0 snapshots were recorded on macOS (bash vs pwsh on Windows)
for (const name of Object.keys(SESSIONS)) {
  test(`HXT-REG-02: ${name}: the first two agent requests equal 2.6.0's`, { timeout: 240000, skip: process.platform === "win32" && "2.6.0 snapshots were recorded on macOS (bash vs pwsh); HXT-REG-03 verifies modes3 parity on Windows" }, async () => {
    assert.deepEqual(skillText(await snapshot(name), (id, body) => body === SHIPPED[id]), skillText(json(join(HX, "snapshots", `${name}.json`)), () => true))
  })
}

// 2.6.0's environment, plus each 3.0 switch's variable set to "off" (and nothing else new)
const H3 = SWITCHES.filter(([flag]) => HARNESS3_SWITCHES.includes(flag)).map(([, variable]) => variable)
// Harness 3.1: each switch variable "off" by default, in every mode
const H31 = SWITCHES.filter(([flag]) => HARNESS31_SWITCHES.includes(flag)).map(([, variable]) => variable)
// Session 1A's switches: off by default in every mode; Standalone turns on only the two that can't refuse a command
const OPT_IN = ["shell-offline", "auto-safety"]
const H32 = SWITCHES.filter(([flag]) => HARNESS32_SWITCHES.includes(flag)).map(([, variable]) => variable)
// Session 1B's: off by default in every mode, both on in Standalone
const H33 = SWITCHES.filter(([flag]) => HARNESS33_SWITCHES.includes(flag)).map(([, variable]) => variable)
const envOf = (list, advertised) => {
  const env = {}
  switchEnv([], env, {})
  applyWorkforce(env, advertised, list)
  for (const variable of [...H3, ...H31, ...H32, ...H33]) {
    assert.equal(env[variable], "off", variable)
    delete env[variable]
  }
  return env
}

test("HXT-REG-04/05: signed-in workforce list keeps no 3.0/3.1 switch; Standalone turns all 3.0 + 3.1 switches on (HXD-15)", () => {
  for (const flag of HARNESS3_SWITCHES) {
    assert.ok(!WORKFORCE_SWITCHES.includes(flag), `workforce must not include ${flag}`)
    assert.ok(STANDALONE_SWITCHES.includes(flag), `standalone must include ${flag}`)
  }
  for (const flag of HARNESS31_SWITCHES) {
    assert.ok(!HARNESS3_SWITCHES.includes(flag), `harness3 must not include ${flag}`)
    assert.ok(!WORKFORCE_SWITCHES.includes(flag), `workforce must not include ${flag}`)
    assert.ok(STANDALONE_SWITCHES.includes(flag), `standalone must include ${flag}`)
  }
  for (const flag of HARNESS32_SWITCHES) {
    assert.ok(![...HARNESS3_SWITCHES, ...HARNESS31_SWITCHES, ...WORKFORCE_SWITCHES].includes(flag), `only in its own list: ${flag}`)
    assert.equal(STANDALONE_SWITCHES.includes(flag), !OPT_IN.includes(flag), flag)
    assert.equal(SWITCHES.find(([name]) => name === flag)[2], false, `${flag} is off by default`)
  }
  for (const flag of HARNESS33_SWITCHES) {
    assert.ok(![...HARNESS3_SWITCHES, ...HARNESS31_SWITCHES, ...HARNESS32_SWITCHES, ...WORKFORCE_SWITCHES].includes(flag), `only in its own list: ${flag}`)
    assert.ok(STANDALONE_SWITCHES.includes(flag), flag)
    assert.equal(SWITCHES.find(([name]) => name === flag)[2], false, `${flag} is off by default`)
  }
  const byDefaultOff = new Set(SWITCHES.filter(([flag, , byDefault]) => (HARNESS3_SWITCHES.includes(flag) || HARNESS31_SWITCHES.includes(flag)) && !byDefault).map(([flag]) => flag))
  assert.equal(byDefaultOff.size, HARNESS3_SWITCHES.length + HARNESS31_SWITCHES.length, "every 3.0 and 3.1 switch stays default false in SWITCHES")
})

test("HXT-REG-04: Standalone defaults equal 2.6.0's plus every Harness 3.0 and 3.1 switch (HXD-15, 2026-12-20)", () => {
  const env = {}
  switchEnv([], env, {})
  applyWorkforce(env, true, STANDALONE_SWITCHES)
  for (const variable of [...H3, ...H31, ...H33]) {
    assert.equal(env[variable], "on", variable)
    delete env[variable]
  }
  for (const variable of H32) {
    assert.equal(env[variable], ["KRIYA_SHELL_OFFLINE", "KRIYA_AUTO_SAFETY"].includes(variable) ? "off" : "on", variable)
    delete env[variable]
  }
  assert.deepEqual(env, json(join(HX, "switches-2.6.0.json")).standalone)
  // Every 3.0 and 3.1 switch still yields to the person's explicit --no-<name>
  const declined = {}
  switchEnv(["--no-hooks", "--no-automations", "--no-activity-ui", "--no-compact-controls", "--no-web-browse", "--no-github-write", "--no-decisions", "--no-auto-safety", "--no-blind-review", "--no-toolchain", "--no-long-jobs"], declined, {})
  applyWorkforce(declined, true, STANDALONE_SWITCHES)
  assert.equal(declined.KRIYA_HOOKS, "off")
  assert.equal(declined.KRIYA_AUTOMATIONS, "off")
  assert.equal(declined.KRIYA_ACTIVITY_UI, "off")
  assert.equal(declined.KRIYA_COMPACT_CONTROLS, "off")
  assert.equal(declined.KRIYA_WEB_BROWSE, "off")
  assert.equal(declined.KRIYA_GITHUB_WRITE, "off")
  for (const variable of [...H32, ...H33]) assert.equal(declined[variable], "off", variable)
  // The variable set to off in the shell counts the same, and the opt-in ones are the person's to turn on
  const chosen = { KRIYA_DECISIONS: "off", KRIYA_AUTO_SAFETY: "on", KRIYA_SHELL_OFFLINE: "on" }
  switchEnv([], chosen, {})
  applyWorkforce(chosen, true, STANDALONE_SWITCHES)
  assert.equal(chosen.KRIYA_DECISIONS, "off")
  assert.equal(chosen.KRIYA_AUTO_SAFETY, "on")
  assert.equal(chosen.KRIYA_SHELL_OFFLINE, "on")
})

test("HXT-REG-05: signed-in defaults are 2.6.0's; GET /models without v3 turns nothing new on", async (t) => {
  const recorded = json(join(HX, "switches-2.6.0.json"))
  assert.deepEqual(envOf(WORKFORCE_SWITCHES, false), recorded.signedIn)
  assert.deepEqual(envOf(WORKFORCE_SWITCHES, true), recorded.workforce)

  const fake = await startFakeKriya({})
  t.after(() => fake.close())
  fake.state.tokens.add("hx")
  // HXT-SRV-01 (client side): the fake gateway still answers what 2.6.0 recorded
  const answer = await (await fetch(`${fake.url}/api/harness/v1/models`, { headers: { authorization: "Bearer hx", "x-kriya-harness": "2.6.0" } })).json()
  assert.deepEqual(answer, json(join(HX, "fake-models-2.6.0.json")))
  const tiers = await planTiers({ url: fake.url, token: "hx" })
  assert.equal(tiers.workforce, undefined)
  assert.equal("v3" in tiers, false)
})
