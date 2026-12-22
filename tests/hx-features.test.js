import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { test } from "node:test"

import { gateSelfTests } from "../src/doctor.js"
import { doctorFeatures, featureMatrix } from "../src/features.js"
import { HARNESS3_SWITCHES, SWITCHES } from "../src/modes.js"
import { listCheckpoints } from "../src/checkpoints.js"
import { verifyReceipt } from "../src/receipts.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 3.0 HX2: the feature self-check (HXT-FEAT-01/02), the gate self-tests'
// coverage (PT-GATE-01/02), 3.0's import boundaries (HXT-IMP-01) and old data still
// read (HXT-REG-08).

const H3 = SWITCHES.filter(([flag]) => HARNESS3_SWITCHES.includes(flag))
const cli = (args, { cwd = ROOT, env = {} } = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } })

test("HXT-FEAT-01: kriya doctor --features lists every 3.0 switch with on, off or unavailable and why", () => {
  const home = freshHome()
  const off = featureMatrix({ env: {}, home })
  assert.deepEqual(off.map((r) => r.switch), H3.map(([flag]) => flag))
  for (const row of off) {
    assert.equal(row.state, "off")
    assert.match(row.reason, new RegExp(`--${row.switch}`))
  }
  const on = featureMatrix({ env: { KRIYA_RUN_RECORD: "on" }, home })
  assert.deepEqual(on.find((r) => r.switch === "run-record"), { switch: "run-record", variable: "KRIYA_RUN_RECORD", state: "on", reason: "self-check passed" })
  // Every 3.0 switch has a self-check of its own
  assert.ok(on.every((r) => r.reason !== "no self-check yet"))

  const lines = []
  assert.equal(doctorFeatures({ env: {}, home, say: (l) => lines.push(l) }), true)
  assert.match(lines.join("\n"), /off\s+run-record/)
  const run = cli(["doctor", "--features"], { env: { KRIYA_HOME: home, KRIYA_RUN_RECORD: "on" } })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /on\s+run-record\s+self-check passed/)
})

test("HXT-FEAT-02: a switch that is on but can't work is 'unavailable' and the exit code is non-zero", () => {
  const home = freshHome()
  // The run-record folder can't be made: a file is in its place
  writeFileSync(join(home, "runs"), "not a folder")
  const row = featureMatrix({ env: { KRIYA_RUN_RECORD: "on" }, home }).find((r) => r.switch === "run-record")
  assert.equal(row.state, "unavailable")
  assert.match(row.reason, /can't write run records/)
  // Off, the same problem is only a note
  assert.equal(featureMatrix({ env: {}, home }).find((r) => r.switch === "run-record").state, "off")
  const run = cli(["doctor", "--features"], { env: { KRIYA_HOME: home, KRIYA_RUN_RECORD: "on" } })
  assert.equal(run.status, 1)
  assert.match(run.stdout, /unavailable\s+run-record/)
  // Plain `kriya doctor` doesn't take this path (its output is unchanged)
  assert.doesNotMatch(readFileSync(join(ROOT, "src", "doctor.js"), "utf8").match(/export async function doctor\([\s\S]*?\n}\n/)?.[0] ?? "", /features/)
})

test("PT-GATE-01/02: the gate self-tests kill every planted mutant and flag no clean code", async () => {
  const tests = await gateSelfTests()
  assert.ok(tests.length >= 3)
  const killed = tests.filter((t) => t.mutant).length / tests.length
  const falsePositives = tests.filter((t) => !t.clean).length / tests.length
  assert.equal(killed, 1, "PT-GATE-01: mutant kill rate 100%")
  assert.ok(falsePositives <= 0.01, "PT-GATE-02: false positives ≤ 1%")
})

/** 3.0's own modules (CHANGE_IMPACT §3 "new client files"), those that exist so far */
const H3_MODULES = [
  "src/runrecord.js",
  "src/features.js",
  // Wave B (HX3–HX5)
  "src/mode-catalog.js",
  "src/presets.js",
  "src/custom-modes.js",
  "src/commands.js",
  "plugins/work/client.js",
  // Wave C (HX6–HX9)
  "src/digest.js",
  "src/side.js",
  "src/agents.js",
  "src/best-of-n.js",
  "src/read-cache.js",
  "src/cache-tracker.js",
  "src/governor.js",
  "src/mission.js",
  // Wave D (HX11–HX12)
  "src/tool-repair.js",
  "src/forecast.js",
  "src/route-policy.js",
  "src/tool-search.js",
  "src/test-shape.js",
  "src/diagnostics.js",
  "src/repo-map.js",
  // Wave E (HX10, HX13–HX15)
  "src/automations.js",
  "src/memory-local.js",
  "src/recall.js",
  "src/skill-drafts.js",
  "src/hooks.js",
  "src/trust.js",
  "src/plugins-compat.js",
  "src/mcp-oauth.js",
  "src/mcp-extras.js",
  // Wave F (HX16, HX17)
  "src/ux.js",
  "src/activity-ui.js",
  // Harness 3.1 (default-off switches, HARNESS31_SWITCHES)
  "src/compact-controls.js",
  "src/settings-panel.js",
  "src/web-browse.js",
  "src/inline-ui.js",
  "src/github-write.js",
  // Session 1A (HARNESS32_SWITCHES)
  "src/decisions.js",
  "src/auto-safety.js",
  "src/blind-review.js",
  "src/shell-offline.js",
  // Session 1B (HARNESS33_SWITCHES)
  "src/toolchain.js",
  "src/long-jobs.js",
  ...["bench/v3"].flatMap((dir) => (existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`) : [])),
  ...["plugins/features", "plugins/side", "plugins/agents", "plugins/mission", "plugins/automations", "plugins/hooks", "plugins/memory", "plugins/review", "plugins/ux", "plugins/activity-ui", "plugins/compact-controls", "plugins/settings-panel", "plugins/web-browse", "plugins/inline-ui", "plugins/github-write", "plugins/auto-safety", "plugins/shell-offline", "plugins/toolchain", "plugins/long-jobs"].flatMap((dir) =>
    existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`) : [],
  ),
].filter((f) => existsSync(join(ROOT, f)))

test("HXT-IMP-01 (and HXT-REG-07): no 3.0 module imports src/edit, DSH internals, or login/api internals", () => {
  assert.ok(H3_MODULES.includes("src/runrecord.js") && H3_MODULES.includes("plugins/features/index.js"))
  for (const file of H3_MODULES) {
    const text = readFileSync(join(ROOT, file), "utf8")
    const specifiers = [...text.matchAll(/(?:import|export)\s[^"']*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2])
    for (const spec of specifiers) {
      const resolved = spec.startsWith(".") ? relative(ROOT, join(ROOT, file, "..", spec)).split("\\").join("/") : spec
      assert.ok(!resolved.startsWith("src/edit/"), `${file} imports ${spec}`)
      assert.ok(!/^@deepseek-ai\/[^/]+\/lib\//.test(spec), `${file} imports a DSH internal path ${spec}`)
      assert.ok(!["src/login.js", "src/api.js"].includes(resolved), `${file} imports ${spec}`)
    }
  }
})

const ENV = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }

test("HXT-REG-08: receipts and undo still read 2.6.0's data", async () => {
  const home = freshHome()
  // A receipt made by 2.6.0 and the ledger it names (tests/fixtures/hx/receipt-2.6.0)
  const fixture = join(ROOT, "tests", "fixtures", "hx", "receipt-2.6.0")
  const receipt = JSON.parse(readFileSync(join(fixture, "receipt.json"), "utf8"))
  assert.equal(receipt.client, "2.6.0")
  mkdirSync(join(home, "progress", receipt.project), { recursive: true })
  copyFileSync(join(fixture, "progress.json"), join(home, "progress", receipt.project, `${receipt.session}.json`))
  assert.deepEqual(verifyReceipt(readFileSync(join(fixture, "receipt.json"), "utf8")), { ok: true, problems: [] })
  const verified = cli(["receipt", "verify", join(fixture, "receipt.json")], { env: { KRIYA_HOME: home } })
  assert.equal(verified.status, 0, verified.stderr)

  // A checkpoint ref as 2.6.0 writes it (refs/kriya/checkpoints/<session>/<n>, a commit of the tree)
  const repo = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-hx-undo-")))
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...ENV } }).trim()
  git("init", "-q", "-b", "main")
  writeFileSync(join(repo, "a.js"), "1\n")
  git("add", "-A")
  git("commit", "-q", "-m", "chore: start")
  const commit = git("commit-tree", git("write-tree"), "-m", "before step 1")
  git("update-ref", "refs/kriya/checkpoints/hx-s1/000001", commit)
  const list = await listCheckpoints(repo)
  assert.deepEqual(
    list.map((c) => [c.ref, c.label, c.kind, c.session]),
    [["refs/kriya/checkpoints/hx-s1/000001", "before step 1", "checkpoint", "hx-s1"]],
  )
  const listed = cli(["undo", "--list"], { cwd: repo, env: { KRIYA_HOME: home } })
  assert.equal(listed.status, 0, listed.stderr)
  assert.match(listed.stdout, /before step 1/)
  assert.ok(statSync(join(repo, ".git")).isDirectory())
})
