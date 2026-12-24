import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { bundledPresetRows, judgeAnswer, KRIYA_PRESETS, PERSONA, presetRows, QUALIFY_TASKS, qualify, readQualified, turboFor, verdict, writeQualified } from "../src/presets.js"
import { HARNESS3_SWITCHES, SWITCHES } from "../src/modes.js"
import { freshHome, ROOT } from "./helpers.js"
import { scriptedLocal } from "./fixtures/hx/local-model.js"

// Wave 5: the default names kriya-standard only in Kriya's own profile (preset-kriya-standard's own guard)
const REGISTRY_DEFAULT = "default: !!js >-\n      process.env.KRIYA_PRESETS === 'on' && ctx.get('profileContext')?.name ===\n      'kriya' ? 'kriya-standard' : 'standard'"

// Harness 3.0 HX4: Kriya presets (MODES §5). HXT-PRE-01…04 and HXT-SIL-kriya-presets.

const dump = (profile = "kriya") => readFileSync(join(ROOT, "expected", `${profile}.dump.yml`), "utf8")
/** One top-level row of a dump, by id */
const row = (text, id) => {
  const at = text.indexOf(`\n- id: ${id}\n`)
  if (at < 0) return undefined
  const end = text.indexOf("\n- id: ", at + 1)
  return text.slice(at + 1, end < 0 ? undefined : end)
}
// The dump folds long strings (`prefix: >-` over two lines): unfold before comparing
const unfold = (text) => text.replace(/: >-\n((?: {12,}\S.*\n)+)/g, (_, lines) => `: ${lines.trim().split(/\n\s+/).join(" ")}\n`)
const plugins = (text) => unfold(`${text.slice(text.indexOf("    plugins:\n")).replace(/^#.*\n/gm, "")}\n`).trimEnd()

const COMPACTION_DUMP = [
  "            config:",
  "              auto: !!js >-",
  "                process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "                process.env.KRIYA_COMPACT_AUTO !== 'false' : true",
  "              thresholdRatio: !!js >-",
  "                ((v) => Number.isFinite(v) && v >= 0.4 && v <= 0.95 ? v :",
  "                0.8)(process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "                Number(process.env.KRIYA_COMPACT_THRESHOLD || 0.8) : 0.8)",
  "              retainRatio: !!js >-",
  "                ((r, t) => Number.isFinite(r) && r >= 0.05 && r <= 0.4 && r < t",
  "                / 2 ? r : 0.16)(process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "                Number(process.env.KRIYA_COMPACT_RETAIN || 0.16) : 0.16, ((t) =>",
  "                Number.isFinite(t) && t >= 0.4 && t <= 0.95 ? t :",
  "                0.8)(process.env.KRIYA_COMPACT_CONTROLS === 'on' ?",
  "                Number(process.env.KRIYA_COMPACT_THRESHOLD || 0.8) : 0.8))",
  "",
].join("\n")

// H4-21: the terminal's lean settings, taken out again as they stand at the dump's top level, leave DSH's own belt.
// On one line: the dump folds a long value by how deep it stands
const flat = (text) => unfold(text).replace(/ >-\n/g, "\n").replace(/\s+/g, " ")
function unlean(text, dumped) {
  let out = flat(text)
  const config = (id) => / config: (.*?)(?= disabled: | #|$)/.exec(flat(row(dumped, id)).trimEnd())[1]
  for (const [id, was] of [["tool-skill", ""], ["compaction-basic", ""], ["tool-result-pruner", " config: thresholdChars: 8192 headChars: 4096 tailChars: 1024"]]) {
    assert.equal(out.split(` config: ${config(id)}`).length, 2, `${id}'s settings, once`)
    out = out.replace(` config: ${config(id)}`, () => was)
  }
  return out
}

test("HXT-PRE-01: Kriya Standard's belt is DSH standard's, with Kriya's persona and HXD-25 compaction; the bundle's rows are generated", () => {
  assert.equal(bundledPresetRows(), presetRows(), "bundle/cordis.patch.yml is out of date: node src/presets.js --write")
  const text = dump()
  const standard = row(text, "preset-standard")
  const kriya = row(text, "preset-kriya-standard")
  assert.ok(standard && kriya, "both preset rows are composed in the Web UI profile")
  assert.ok(plugins(kriya).includes(COMPACTION_DUMP), "kriya-standard carries the guarded HXD-25 compaction config")
  assert.ok(!plugins(standard).includes("KRIYA_COMPACT_CONTROLS"), "DSH's standard preset stays untouched")
  assert.equal(unlean(plugins(kriya), text), flat(plugins(standard)).replace("You are a coding agent powered by the {{model}} model.", PERSONA))
  assert.match(unfold(kriya).replace(/disabled: !!js >-\n((?: {4}\S.*\n)+)/, (_, body) => `disabled: !!js ${body.trim().split(/\n\s+/).join(" ")}\n`), /disabled: !!js process\.env\.KRIYA_PRESETS !== 'on' \|\| ctx\.get\('profileContext'\)\?\.name !== 'kriya'/)
  assert.match(kriya, /order: -2/)
  // Turbo is DSH's ptc the same way
  const turbo = row(text, "preset-kriya-turbo")
  const ptc = row(text, "preset-ptc")
  assert.ok(plugins(turbo).includes(COMPACTION_DUMP), "kriya-turbo carries the guarded HXD-25 compaction config")
  assert.ok(!plugins(ptc).includes("KRIYA_COMPACT_CONTROLS"), "DSH's ptc preset stays untouched")
  assert.equal(unlean(plugins(turbo), text), flat(plugins(ptc)).replace("You are a coding agent powered by the {{model}} model.", PERSONA))
  assert.deepEqual(SWITCHES.find(([f]) => f === "kriya-presets"), ["kriya-presets", "KRIYA_PRESETS", false])
  assert.ok(HARNESS3_SWITCHES.includes("kriya-presets"))
})

test("HXT-PRE-02: DSH's presets stay defined and enabled; the default moves only with the switch", () => {
  const text = dump()
  for (const id of ["preset-standard", "preset-ptc", "preset-minimal"]) {
    const r = row(text, id)
    assert.ok(r, id)
    assert.doesNotMatch(r.split("\n").slice(0, 3).join("\n"), /disabled/, `${id} must stay selectable: stored sessions resume on it`)
  }
  assert.ok(row(text, "agent-preset-registry").includes(REGISTRY_DEFAULT))
  // The expression the registry evaluates (as the loader does, with the entry's ctx), off and on, in each profile
  const expr = REGISTRY_DEFAULT.split("\n").slice(1).map((l) => l.trim()).join(" ")
  const pick = (env, profile) => new Function("process", "ctx", `return (${expr})`)({ env }, { get: (k) => (k === "profileContext" ? { name: profile } : undefined) })
  assert.equal(pick({}, "kriya"), "standard")
  assert.equal(pick({ KRIYA_PRESETS: "on" }, "kriya"), "kriya-standard")
  assert.equal(pick({ KRIYA_PRESETS: "on" }, "kriya-run"), "standard", "headless: never a preset that is disabled there")
  // Headless profiles compose the rows disabled and never join agents to presets (HXS-3)
  assert.match(row(dump("kriya-run"), "preset-kriya-standard") ?? "disabled: !!js", /disabled: !!js/)
})

test("HXT-PRE-03: Turbo only for a qualified local model in Standalone with the switch (HXD-18)", () => {
  const home = freshHome()
  const on = { KRIYA_PRESETS: "on", KRIYA_STANDALONE: "on" }
  assert.equal(turboFor("qwen-local", { env: on, home }), false)
  writeQualified("qwen-local", { qualified: true, ptc: { right: 12, requests: 20 }, standard: { right: 12, requests: 40 } }, home)
  assert.equal(turboFor("qwen-local", { env: on, home }), true)
  assert.equal(turboFor("qwen-local", { env: { KRIYA_PRESETS: "on" }, home }), false, "signed in: Kriya tiers wait for the owner")
  assert.equal(turboFor("qwen-local", { env: { KRIYA_STANDALONE: "on" }, home }), false, "switch off")
  assert.equal(turboFor("other", { env: on, home }), false)
  // A failed re-qualification takes it off the list
  writeQualified("qwen-local", { qualified: false }, home)
  assert.deepEqual(readQualified(home), {})
  writeFileSync(join(home, "presets.json"), "not json")
  assert.deepEqual(readQualified(home), {})
  assert.match(row(dump(), "preset-kriya-turbo"), /KRIYA_TURBO !== 'on'/)
  assert.match(readFileSync(join(ROOT, "src", "launch.js"), "utf8"), /delete env\.KRIYA_TURBO\n {2}if \(turboFor\(env\.KRIYA_LOCAL_MODEL_ID, \{ env \}\)\) env\.KRIYA_TURBO = "on"/)
})

test("HXT-PRE-04: qualification is judged by code: right files, a program ran, fewer requests", async () => {
  assert.equal(QUALIFY_TASKS.length, 12)
  const [first, , , todo] = QUALIFY_TASKS
  assert.equal(judgeAnswer(first, "It's in src/auth/session.js."), true)
  assert.equal(judgeAnswer(first, "Probably src/auth/login.js"), false, "a file that doesn't exist")
  assert.equal(judgeAnswer(todo, "src/jobs/cleanup.js only"), false, "both files needed")
  assert.equal(judgeAnswer(todo, "src/jobs/cleanup.js and src/jobs/report.js"), true)
  assert.equal(verdict({ ptc: { right: 11, requests: 20, ran: true }, standard: { right: 12, requests: 30 } }).qualified, true)
  assert.deepEqual(verdict({ ptc: { right: 10, requests: 20, ran: true }, standard: { right: 12, requests: 30 } }).reasons, ["PTC right on 10 (needs 11)"])
  assert.match(verdict({ ptc: { right: 12, requests: 30, ran: true }, standard: { right: 12, requests: 30 } }).reasons.join(), /needs fewer/)
  assert.match(verdict({ ptc: { right: 12, requests: 2, ran: false }, standard: { right: 12, requests: 30 } }).reasons.join(), /never ran a program/)
  // A model that answers right but never writes a program doesn't qualify
  const result = await qualify({ model: "m", dir: "/x", runTask: async (arm, task) => ({ answer: task.want.join(" "), requests: arm === "ptc" ? 1 : 2, tools: [] }) })
  assert.equal(result.qualified, false)
  // Paid models: forecast only, nothing run
  const paid = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "presets", "qualify", "kriya-balanced", "--confirm-cost"], { encoding: "utf8", env: { ...process.env, KRIYA_HOME: freshHome() } })
  assert.equal(paid.status, 1)
  assert.match(paid.stdout, /would cost money: 24 runs/)
  assert.match(paid.stdout, /nothing was run/)
})

test("HXT-PRE-04 (real DSH): kriya presets qualify runs both arms on a local model and records the verdict", { timeout: 600_000 }, async () => {
  const local = await scriptedLocal()
  const home = freshHome()
  try {
    const run = await new Promise((done) => {
      const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), "presets", "qualify", "hx-qualify:1b", "--local-model", local.url], { env: { ...process.env, KRIYA_HOME: home } })
      let stdout = ""
      child.stdout.on("data", (d) => (stdout += d))
      child.stderr.resume()
      child.on("exit", (code) => done({ code, stdout }))
    })
    // The scripted model is right on all twelve in both arms; PTC ran run_code and used as many requests as
    // standard (one tool call each), so it must not qualify: "fewer requests" is code's call, not the model's
    assert.match(run.stdout, /PTC 12\/12 right/, run.stdout)
    assert.match(run.stdout, /didn't qualify: .*needs fewer/, run.stdout)
    assert.doesNotMatch(run.stdout, /never ran a program/, "the PTC arm called run_code through DSH_TOOLS_MODE=ptc")
    assert.equal(run.code, 1)
    assert.deepEqual(readQualified(home), {})
  } finally {
    await local.close()
  }
})

test("HXT-SIL-kriya-presets: on, the self-check passes and the rows are live; off, nothing changes", async () => {
  const { featureMatrix } = await import("../src/features.js")
  const home = freshHome()
  assert.equal(featureMatrix({ env: { KRIYA_PRESETS: "on" }, home }).find((r) => r.switch === "kriya-presets").state, "on")
  assert.equal(featureMatrix({ env: {}, home }).find((r) => r.switch === "kriya-presets").state, "off")
  for (const id of Object.keys(KRIYA_PRESETS)) assert.ok(row(dump(), `preset-${id}`), id)
})
