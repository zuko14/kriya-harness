import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { turnStart } from "../src/exit-checks.js"
import { EXIT_CHECKS } from "../src/mode-catalog.js"
import { confirmCheck } from "../src/verify.js"
import { narrow, parseModeFile } from "../src/custom-modes.js"
import { chooseWork, NEW_MODES, WORK_MODES, workForMessage, workPolicy } from "../src/work.js"
import { git, look, put, repo, run } from "./fixtures/hx/exits.js"

// Harness 4.x Wave N4, H4-38: the exit checks a mode can name (src/exit-checks.js). Each check has a pass, a planted
// break and a "can't run" case, on real Git repositories; what can't run is never a pass.

const SUM = { bad: "export const sum = (a, b) => a - b\n", good: "export const sum = (a, b) => a + b\n" }
const testOf = (a, b, want) => `import { test } from "node:test"\nimport assert from "node:assert/strict"\nimport { sum } from "../src/sum.js"\ntest("sum ${a} ${b}", () => assert.equal(sum(${a}, ${b}), ${want}))\n`
const PKG = JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } })
function project(files = {}) {
  const dir = repo({ "package.json": PKG, "src/sum.js": SUM.bad, "test/zero.test.js": testOf(2, 0, 2), ...files })
  confirmCheck(dir, "node --test")
  return dir
}

/* ───────────────────────────── the field ───────────────────────────── */

const mode = (front) => parseModeFile(`---\n${Object.entries({ id: "x", ...front }).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\nGo.\n`)

test("H4-38a: exit takes names from the fixed list; an unknown or unbuilt one refuses the file", () => {
  assert.deepEqual(EXIT_CHECKS, ["cited", "compatible", "measured", "pins", "repro", "resolved", "same-tree"])
  assert.deepEqual([...narrow(WORK_MODES.boost, mode({ base: "boost", exit: "[repro, pins, repro]" })).exit], ["repro", "pins"])
  for (const name of ["same_tree", "compat", "none", "toString", "Repro"]) assert.throws(() => narrow(WORK_MODES.boost, mode({ base: "boost", exit: `["${name}", repro]` })), new RegExp(`unknown exit check ${name}\\b.*cited, compatible, measured, pins, repro, resolved, same-tree`), name)
  assert.throws(() => narrow(WORK_MODES.boost, mode({ base: "boost", exit: "repro" })), /exit must be a \[list\]/)
})

test("H4-38b: a file adds to its base's contract and exit checks and can take none away", () => {
  for (const [name, base] of Object.entries({ ...WORK_MODES, ...NEW_MODES })) {
    for (const exit of ["[]", "[repro]"]) {
      const m = narrow(base, mode({ base: name, exit }))
      assert.equal(m.contract, base.contract ?? "none", name)
      assert.equal(m.verify, base.verify ?? "none", name)
      for (const kept of base.exit ?? []) assert.ok(m.exit.includes(kept), `${name} lost ${kept}`)
    }
  }
  assert.deepEqual([...NEW_MODES.migrate.exit], ["cited"])
  assert.deepEqual([...narrow(NEW_MODES.migrate, mode({ base: "migrate", exit: "[]" })).exit], ["cited"])
})

test("H4-38c: the policy names the checks only where a mode has some", () => {
  const env = { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }
  const dir = repo({ ".kriya/modes/fix.md": "---\nid: fix\nbase: boost\nexit: [repro]\n---\nx\n", ".kriya/modes/plain.md": "---\nid: plain\nbase: boost\nverify: required\n---\nx\n" })
  const policy = (name) => {
    const a = { id: name, session: { id: name, header: { cwd: dir } } }
    chooseWork(a, name, env)
    workForMessage(a, "go", env)
    return workPolicy(a, env)
  }
  // `verify` left out: the checks alone are reason enough for a policy
  assert.deepEqual(policy("fix"), { mode: "fix", verify: "none", contract: "none", paths: [], exit: ["repro"] })
  assert.deepEqual(policy("plain"), { mode: "plain", verify: "required", contract: "none", paths: [] })
  assert.deepEqual(policy("migrate"), { mode: "migrate", verify: "required", contract: "migrate", exit: ["cited"] })
  assert.deepEqual(policy("refactor"), { mode: "refactor", verify: "required", contract: "baseline" })
})

/* ───────────────────────────── repro ───────────────────────────── */

test("H4-38 repro, pass: the new test fails on the code as it was and passes now; every file is put back", async () => {
  const dir = project()
  const start = await turnStart(dir)
  put(dir, { "src/sum.js": SUM.good, "test/sum.test.js": testOf(2, 3, 5) })
  const { repro } = await look(dir, ["repro"], start)
  assert.equal(repro.state, "pass", repro.why)
  assert.match(repro.why, /test\/sum\.test\.js/)
  assert.equal(readFileSync(join(dir, "src/sum.js"), "utf8"), SUM.good)
  assert.equal(readFileSync(join(dir, "test/sum.test.js"), "utf8"), testOf(2, 3, 5))
})

test("H4-38 repro, failed: a fix with no test, and a test that passes on the old code too", async () => {
  const none = project()
  const start = await turnStart(none)
  put(none, { "src/sum.js": SUM.good })
  const without = (await look(none, ["repro"], start)).repro
  assert.equal(without.state, "failed")
  assert.match(without.why, /no reproduction/)
  const weak = project()
  const from = await turnStart(weak)
  put(weak, { "src/sum.js": SUM.good, "test/sum.test.js": testOf(7, 0, 7) })
  const both = (await look(weak, ["repro"], from)).repro
  assert.equal(both.state, "failed")
  assert.match(both.why, /no reproduction/)
})

test("H4-38 repro: a failing test the project already had is a reproduction; a check that failed for another reason isn't", async () => {
  const dir = project({ "test/sum.test.js": testOf(2, 3, 5) })
  const start = await turnStart(dir)
  put(dir, { "src/sum.js": SUM.good })
  const { repro } = await look(dir, ["repro"], start)
  assert.equal(repro.state, "pass", repro.why)
  assert.match(repro.why, /already/)
  // The old check failed on a lint rule, no test: that shows no bug
  const lint = project({ "lint.mjs": 'import { readFileSync } from "node:fs"\nif (/a - b/.test(readFileSync("src/sum.js", "utf8"))) { console.error("style: no minus"); process.exit(1) }\n' })
  confirmCheck(lint, "node lint.mjs")
  const from = await turnStart(lint)
  put(lint, { "src/sum.js": SUM.good })
  assert.equal((await look(lint, ["repro"], from)).repro.state, "failed")
})

test("H4-38 repro, not checked: no check, a test that can't load on the old code, no Git, nothing changed, the check can't start", async () => {
  const dir = project()
  const start = await turnStart(dir)
  const idle = (await look(dir, ["repro"], start)).repro
  assert.equal(idle.state, "not checked")
  assert.match(idle.why, /no reproduction/)
  put(dir, { "src/sum.js": SUM.good, "src/helper.js": "export const helper = () => 1\n", "test/helper.test.js": 'import { test } from "node:test"\nimport { helper } from "../src/helper.js"\ntest("h", () => helper())\n' })
  const unloaded = (await look(dir, ["repro"], start)).repro
  assert.equal(unloaded.state, "not checked", unloaded.why)
  assert.match(unloaded.why, /couldn't load/)
  assert.equal((await look(dir, ["repro"], start, { check: "not checked" })).repro.state, "not checked")
  assert.equal((await look(dir, ["repro"], undefined)).repro.state, "not checked")
  assert.equal((await look(dir, ["repro"], start, { run: async () => ({ exitCode: 127, timedOut: false, output: "node: command not found" }) })).repro.state, "not checked")
  assert.equal((await look(dir, ["repro"], start, { run: async () => ({ exitCode: null, timedOut: true, output: "" }) })).repro.state, "not checked")
  assert.equal((await look(dir, ["repro"], start, { run: async () => { throw new Error("spawn EPERM") } })).repro.state, "not checked")
  assert.equal(readFileSync(join(dir, "src/sum.js"), "utf8"), SUM.good, "put back after an error too")
  // A tree Git no longer has: the old files can't be told from files that weren't there
  assert.equal((await look(dir, ["repro"], { ...start, tree: "1".repeat(40) })).repro.state, "not checked")
  // The turn's own check fails: said as that, not as a missing test
  assert.match((await look(dir, ["repro"], start, { check: "fail" })).repro.why, /doesn't pass/)
})

test("H4-38 repro: a commit in the turn and the person's own open edits don't move what the old code is", async () => {
  const dir = project()
  put(dir, { "src/other.js": "export const mine = 1\n" })
  const start = await turnStart(dir)
  put(dir, { "src/sum.js": SUM.good, "test/sum.test.js": testOf(2, 3, 5) })
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "fix")
  assert.equal((await look(dir, ["repro"], start)).repro.state, "pass")
  assert.ok(existsSync(join(dir, "src/other.js")))
})

/* ───────────────────────────── pins ───────────────────────────── */

test("H4-38 pins: new tests hold on the old code, even where it looks wrong; one that doesn't fails; none written fails", async () => {
  const dir = project()
  const start = await turnStart(dir)
  put(dir, { "test/pin.test.js": testOf(5, 3, 2) })
  assert.equal((await look(dir, ["pins"], start)).pins.state, "pass")
  // The code moved too: the tests are run on the code as it was
  put(dir, { "src/sum.js": "export const sum = (a, b) => -(b - a)\n" })
  assert.equal((await look(dir, ["pins"], start)).pins.state, "pass")
  // The code was "corrected" and the test follows the new behaviour: it pins nothing
  put(dir, { "src/sum.js": SUM.good, "test/pin.test.js": testOf(5, 3, 8) })
  const moved = (await look(dir, ["pins"], start)).pins
  assert.equal(moved.state, "failed")
  assert.match(moved.why, /as it was/)
  put(dir, { "test/pin.test.js": null })
  assert.match((await look(dir, ["pins"], start)).pins.why, /no test/)
})

test("H4-38 pins, not checked: nothing changed, no check, a check that can't start", async () => {
  const dir = project()
  const start = await turnStart(dir)
  assert.equal((await look(dir, ["pins"], start)).pins.state, "not checked")
  put(dir, { "test/pin.test.js": testOf(5, 3, 2), "src/sum.js": SUM.good })
  assert.equal((await look(dir, ["pins"], start, { check: "not checked" })).pins.state, "not checked")
  assert.equal((await look(dir, ["pins"], start, { run: async () => ({ exitCode: 127, timedOut: false, output: "" }) })).pins.state, "not checked")
})

/* ───────────────────────────── cited ───────────────────────────── */

const manifest = (deps) => JSON.stringify({ name: "p", dependencies: deps }, null, 2)
const lock = (deps) => JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "p" }, ...Object.fromEntries(Object.entries(deps).map(([k, version]) => [`node_modules/${k}`, { version }])) } }, null, 2)

test("H4-38 cited: every package whose version moved was asked about; one of two isn't enough", async () => {
  const dir = repo({ "package.json": manifest({ react: "^18.0.0", zod: "^3.0.0", left: "1.0.0" }) })
  const start = await turnStart(dir)
  put(dir, { "package.json": manifest({ react: "^19.0.0", zod: "^4.0.0", left: "1.0.0", brandnew: "1.0.0" }) })
  const one = (await look(dir, ["cited"], start, { asked: new Set(["react"]) })).cited
  assert.equal(one.state, "failed")
  assert.match(one.why, /\bzod\b/)
  assert.doesNotMatch(one.why, /\breact\b|\bleft\b|brandnew/)
  assert.equal((await look(dir, ["cited"], start, { asked: new Set(["react", "zod"]) })).cited.state, "pass")
})

test("H4-38 cited: a package that moved only in the lockfile counts when the project declares it; the ones below it are counted, not asked for", async () => {
  const deps = { "@s/ui": "^1.0.0" }
  const dir = repo({ "package.json": manifest(deps), "package-lock.json": lock({ "@s/ui": "1.0.0", deep: "1.0.0", "x/node_modules/@s/ui": "0.1.0" }) })
  const start = await turnStart(dir)
  put(dir, { "package-lock.json": lock({ "@s/ui": "1.4.0", deep: "2.0.0", "x/node_modules/@s/ui": "0.2.0" }) })
  const { cited } = await look(dir, ["cited"], start)
  assert.equal(cited.state, "failed")
  assert.match(cited.why, /@s\/ui/)
  const asked = (await look(dir, ["cited"], start, { asked: new Set(["@s/ui"]) })).cited
  assert.equal(asked.state, "pass")
  assert.match(asked.why, /1 more/)
})

test("H4-38 cited: pnpm, yarn, bun and Python files, with Windows line ends too", async () => {
  const cases = {
    "pnpm-lock.yaml": (v) => `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@s/ui':\n        specifier: ^1.0.0\n        version: ${v}(react@19.0.0)\n`,
    "yarn.lock": (v) => `# yarn lockfile v1\n\n\n"@s/ui@^1.0.0":\n  version "${v}"\n  resolved "x"\n`,
    "bun.lock": (v) => `{\n  "lockfileVersion": 1,\n  "packages": {\n    "@s/ui": ["@s/ui@${v}", "", {}, "sha"],\n  }\n}\n`,
  }
  for (const [name, text] of Object.entries(cases))
    for (const eol of ["\n", "\r\n"]) {
      const dir = repo({ "package.json": manifest({ "@s/ui": "^1.0.0" }), [name]: text("1.0.0").replaceAll("\n", eol) })
      const start = await turnStart(dir)
      put(dir, { [name]: text("1.9.0").replaceAll("\n", eol) })
      const { cited } = await look(dir, ["cited"], start)
      assert.equal(cited.state, "failed", `${name}: ${cited.why}`)
      assert.match(cited.why, /@s\/ui/, name)
    }
  const python = {
    "requirements.txt": (v) => `# pins\nrequests[socks]==${v} ; python_version > "3"\n-r other.txt\n`,
    "pyproject.toml": (v) => `[project]\nname = "p"\nversion = "1"\ndependencies = [\n  "Requests>=${v}",\n]\n`,
    Pipfile: (v) => `[packages]\nrequests = "==${v}"\n`,
  }
  for (const [name, text] of Object.entries(python)) {
    const dir = repo({ [name]: text("2.0.0") })
    const start = await turnStart(dir)
    put(dir, { [name]: text("3.0.0").replaceAll("\n", "\r\n") })
    assert.match((await look(dir, ["cited"], start)).cited.why, /requests/, name)
    assert.equal((await look(dir, ["cited"], start, { asked: new Set(["Requests"]) })).cited.state, "pass", name)
  }
  const poetry = (v) => `[[package]]\nname = "requests"\nversion = "${v}"\n\n[[package]]\nname = "urllib3"\nversion = "${v}"\n`
  const dir = repo({ "pyproject.toml": '[tool.poetry.dependencies]\npython = "^3.11"\nrequests = "^2"\n', "poetry.lock": poetry("2.0.0") })
  const start = await turnStart(dir)
  put(dir, { "poetry.lock": poetry("2.1.0") })
  const { cited } = await look(dir, ["cited"], start)
  assert.match(cited.why, /requests/)
  assert.doesNotMatch(cited.why, /urllib3/)
})

test("H4-38 cited, not checked: api_changes isn't offered, a file Kriya can't read, no Git; nothing moved is said as that", async () => {
  const dir = repo({ "package.json": manifest({ react: "^18.0.0" }), "Cargo.toml": '[dependencies]\nserde = "1.0"\n', "a.sql": "select 1;\n" })
  const start = await turnStart(dir)
  put(dir, { "a.sql": "select 2;\n" })
  const still = (await look(dir, ["cited"], start)).cited
  assert.equal(still.state, "pass")
  assert.match(still.why, /no package/)
  put(dir, { "package.json": manifest({ react: "^19.0.0" }) })
  assert.equal((await look(dir, ["cited"], start, { offered: false })).cited.state, "not checked")
  assert.equal((await look(dir, ["cited"], undefined)).cited.state, "not checked")
  // Asked about what it could read, and still no pass while one file can't be read
  put(dir, { "Cargo.toml": '[dependencies]\nserde = "2.0"\n' })
  const rust = (await look(dir, ["cited"], start, { asked: new Set(["react"]) })).cited
  assert.equal(rust.state, "not checked")
  assert.match(rust.why, /Cargo\.toml/)
  put(dir, { "Cargo.toml": '[dependencies]\nserde = "1.0"\n', "package.json": "{ broken" })
  assert.equal((await look(dir, ["cited"], start)).cited.state, "not checked")
})

/* ───────────────────────────── measured ───────────────────────────── */

const SLOW = "export const work = () => [1].pop()\n"
const FAST = "export const work = () => 1\n"
const BENCH = 'import { work } from "../src/work.js"\nwork()\n'
const bench = () => repo({ "package.json": PKG, "src/work.js": SLOW, "bench/run.js": BENCH, "src/fast.js": FAST })
const NAMED = { text: "Faster now.\n\nMeasure: `node bench/run.js`", shell: new Set(["node bench/run.js"]) }

test("H4-38 measured, pass: the same command, five times on each version, a gain larger than the spread; files put back", { timeout: 60_000 }, async () => {
  const dir = bench()
  const start = await turnStart(dir)
  put(dir, { "src/work.js": FAST })
  const ran = []
  let at = 0
  const { measured } = await look(dir, ["measured"], start, {
    ...NAMED,
    clock: () => at,
    run: (command, { workdir = dir } = {}) => {
      const version = readFileSync(join(workdir, "src/work.js"), "utf8") === FAST ? "new" : "old"
      ran.push(version)
      at += version === "new" ? 100 : 300
      return run(command, workdir)
    },
  })
  assert.equal(measured.state, "pass", measured.why)
  assert.match(measured.why, /faster/)
  // One run first on each version that isn't timed, then five
  assert.deepEqual([ran.filter((v) => v === "new").length, ran.filter((v) => v === "old").length], [6, 6])
  assert.equal(readFileSync(join(dir, "src/work.js"), "utf8"), FAST)
})

/** A clock and a shell of the test's own, so the times are exact: `times.new` and `times.old`, the first of each untimed */
const clocked = (dir, isNew, times) => {
  let at = 0
  const left = { new: [...times.new], old: [...times.old] }
  return { ...NAMED, clock: () => at, run: async (_, { workdir = dir } = {}) => ((at += left[isNew(workdir) ? "new" : "old"].shift()), { exitCode: 0, timedOut: false, output: "" }) }
}
const newer = (dir) => readFileSync(join(dir, "src/work.js"), "utf8") !== SLOW

test("H4-38 measured, failed: slower, unchanged, or a difference inside the noise; and no command named", async () => {
  const dir = bench()
  const start = await turnStart(dir)
  put(dir, { "src/work.js": `${SLOW}// moved\n` })
  const at = async (times) => (await look(dir, ["measured"], start, clocked(dir, newer, times))).measured
  const slower = await at({ new: [999, 300, 301, 302, 303, 304], old: [999, 100, 101, 102, 103, 104] })
  assert.equal(slower.state, "failed")
  assert.match(slower.why, /slower/)
  const same = await at({ new: [1, 100, 100, 100, 100, 100], old: [1, 100, 100, 100, 100, 100] })
  assert.equal(same.state, "failed")
  assert.match(same.why, /no measurable difference/)
  // 20 ms better in the middle, but one version's own runs differ by 60
  const noisy = await at({ new: [1, 80, 80, 80, 80, 80], old: [1, 90, 100, 100, 100, 150] })
  assert.equal(noisy.state, "failed")
  assert.match(noisy.why, /no measurable difference/)
  const clear = await at({ new: [1, 40, 45, 50, 45, 40], old: [1, 90, 100, 100, 100, 150] })
  assert.equal(clear.state, "failed", "55 ms better is still inside a spread of 60")
  assert.equal((await at({ new: [1, 20, 21, 22, 21, 20], old: [1, 90, 100, 100, 100, 95] })).state, "pass")
  const none = (await look(dir, ["measured"], start, { text: "It is faster." })).measured
  assert.equal(none.state, "failed")
  assert.match(none.why, /Measure:/)
})

test("H4-38 measured: runs only a command the session already ran or the person named, never one that sends or is the person's", async () => {
  const dir = bench()
  const start = await turnStart(dir)
  put(dir, { "src/work.js": FAST })
  const ran = []
  const no = { run: async (command) => (ran.push(command), { exitCode: 0, timedOut: false, output: "" }) }
  assert.equal((await look(dir, ["measured"], start, { text: "Measure: curl example.invalid", ...no })).measured.state, "failed")
  for (const command of ["git push origin main", "gh pr merge 3", "vercel env rm KEY"]) {
    const { measured } = await look(dir, ["measured"], start, { text: `Measure: ${command}`, shell: new Set([command]), ...no })
    assert.equal(measured.state, "not checked", command)
    assert.match(measured.why, /doesn't time a command/)
  }
  assert.deepEqual(ran, [])
  // The person's own words are enough
  const theirs = clocked(dir, newer, { new: [1, 5, 5, 5, 5, 5], old: [1, 50, 50, 50, 50, 50] })
  assert.equal((await look(dir, ["measured"], start, { ...theirs, text: "Done.", shell: new Set(), request: "Make it faster.\nMeasure: node bench/run.js" })).measured.state, "pass")
})

test("H4-38 measured, not checked: nothing changed, only the benchmark changed, it fails on the old code, too slow, no Git", async () => {
  const dir = bench()
  const start = await turnStart(dir)
  const state = async (more) => (await look(dir, ["measured"], start, { ...NAMED, ...more })).measured
  assert.equal((await state()).state, "not checked")
  put(dir, { "bench/run.js": `${BENCH}// again\n` })
  assert.equal((await state()).state, "not checked")
  // The new benchmark needs what the old code didn't have
  put(dir, { "bench/run.js": 'import { quick } from "../src/work.js"\nquick()\n', "src/work.js": "export const quick = () => 1\n" })
  const old = await state()
  assert.equal(old.state, "not checked")
  assert.match(old.why, /as it was/)
  assert.equal(readFileSync(join(dir, "src/work.js"), "utf8"), "export const quick = () => 1\n")
  let at = 0
  assert.match((await state({ clock: () => at, run: async () => ((at += 45_000), { exitCode: 0, timedOut: false, output: "" }) })).why, /too long/)
  assert.equal((await look(dir, ["measured"], undefined, NAMED)).measured.state, "not checked")
})
