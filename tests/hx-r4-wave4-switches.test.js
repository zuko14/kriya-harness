import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { applyWorkforce, HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, mergedOn, RETIRED, retiredText, SAVED_SWITCHES, SET_BY_PERSON, STANDALONE_SWITCHES, SWITCHES, switchEnv, WORK_ENGINES, WORKFORCE_SWITCHES } from "../src/modes.js"
import { kriya } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-19: fewer switches, and no way back to more by accident.

/** One in, one out: a new switch needs an old one to graduate, merge or retire first (HXD-30). Lower it, never raise it */
const CEILING = 67
const flags = SWITCHES.map(([flag]) => flag)
const after = (args = [], env = {}, saved = {}) => {
  const retired = switchEnv(args, env, saved)
  return { env, retired }
}

test("H4-19a: there are at most 67 switches, each once, and none under a retired name", () => {
  assert.ok(flags.length <= CEILING, `${flags.length} switches: the ceiling is ${CEILING}. Graduate, merge or retire one before adding another (Kriya-Tavi, upgrade_4.0/FEATURES.md, H4-19).`)
  assert.equal(new Set(flags).size, flags.length)
  assert.equal(new Set(SWITCHES.map(([, name]) => name)).size, flags.length)
  for (const [flag, name, into] of RETIRED) {
    assert.ok(!flags.includes(flag) && !SWITCHES.some(([, n]) => n === name), flag)
    if (into) assert.ok(flags.includes(into), `${flag} is part of ${into}, which is a switch`)
  }
  // Nor may one hide in a list of its own
  for (const list of [HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, WORKFORCE_SWITCHES, STANDALONE_SWITCHES, SAVED_SWITCHES, WORK_ENGINES]) for (const flag of list) assert.ok(flags.includes(flag), flag)
})

test("H4-19b: what protects the person is still a switch of its own, with the default it had", () => {
  const was = { loop: true, budget: true, "loop-guard": true, defensive: true, "auto-safety": false, "shell-offline": false, edit: false, hooks: false, "hooks-v2": false, "web-browse": false, "github-write": false, "verify-at-end": false, automations: false, deploy: false }
  for (const [flag, on] of Object.entries(was)) assert.equal(SWITCHES.find(([f]) => f === flag)?.[2], on, flag)
})

test("H4-19c: what graduated is on for everyone as before; what merged follows the switch it is part of", () => {
  const { env, retired } = after()
  for (const [, name, into] of RETIRED) assert.equal(env[name], into ? undefined : "on", name)
  assert.deepEqual(retired, [])
  for (const [, name, into] of RETIRED.filter(([, , i]) => i)) {
    const parent = SWITCHES.find(([f]) => f === into)[1]
    assert.equal(mergedOn(name, {}), false, `${name}: signed in, off as before`)
    assert.equal(mergedOn(name, { [parent]: "on" }), true)
    assert.equal(mergedOn(name, { [parent]: "on", [name]: "off" }), false)
    assert.equal(mergedOn(name, { [name]: "on" }), true)
  }
  const standalone = after().env
  applyWorkforce(standalone, true, STANDALONE_SWITCHES)
  for (const [, name] of RETIRED) assert.ok(standalone[name] === "on" || mergedOn(name, standalone), `${name}: on in Standalone, as before`)
})

test("H4-19d: an old name still does what it did, by flag or variable, and says once that it is going", () => {
  for (const [flag, name, into] of RETIRED) {
    const args = ["run", `--no-${flag}`, "job"]
    const off = after(args)
    assert.deepEqual([args, off.env[name], off.retired], [["run", "job"], "off", [flag]], flag)
    assert.ok(off.env[SET_BY_PERSON].split(",").includes(flag))
    const on = after([`--${flag}`])
    assert.deepEqual([on.env[name], on.retired], ["on", [flag]])
    const shell = after([], { [name]: "off" })
    assert.deepEqual([shell.env[name], shell.retired], ["off", [flag]])
    // A part Kriya starts inherits the variables: the person didn't type them there
    assert.deepEqual(after([], { [name]: "on", [SET_BY_PERSON]: "" }).retired, [])
    assert.match(retiredText(flag), into ? new RegExp(`${flag}.*part of ${into}.*5\\.0`) : new RegExp(`${flag}.*always on.*5\\.0`))
  }
})

test("H4-19e: the terminal says it on stderr, one line a name, and does as asked", async () => {
  const home = freshHome()
  const cwd = mkdtempSync(join(tmpdir(), "kriya-switches-"))
  const env = Object.fromEntries(RETIRED.map(([, name]) => [name, undefined]))
  const old = await kriya(["doctor", "--features", "--no-recon", "--cc-compat"], cwd, { KRIYA_HOME: home, ...env })
  assert.equal(old.code, 0, old.stderr)
  assert.equal((old.stderr.match(/recon .*5\.0/g) ?? []).length, 1, old.stderr)
  assert.equal((old.stderr.match(/cc-compat .*5\.0/g) ?? []).length, 1)
  assert.doesNotMatch(old.stdout, /5\.0/)
  const quiet = await kriya(["doctor", "--features"], cwd, { KRIYA_HOME: home, ...env })
  assert.doesNotMatch(quiet.stderr, /5\.0/)
})

test("H4-19f: the help and the README offer no retired switch", () => {
  const help = execFileSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "--help"], { encoding: "utf8", env: { ...process.env, KRIYA_HOME: mkdtempSync(join(tmpdir(), "kriya-help-")) } })
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  for (const [flag] of RETIRED) for (const [name, text] of [["help", help], ["README", readme]]) assert.ok(!new RegExp(`--(?:no-)?${flag}(?![\\w-])`).test(text), `${name}: --${flag}`)
})
