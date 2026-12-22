import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { DETECTORS } from "../src/gates/detectors.js"
import { changedFiles, detect, inProject } from "../src/gates/index.js"
import { DATA_ML_3D } from "./fixtures/detectors/data-ml-3d.js"
import { file } from "./fixtures/detectors/file.js"
import { OLDER } from "./fixtures/detectors/older.js"
import { PIPE_TO_SHELL } from "./fixtures/detectors/pipe-to-shell.js"
import { EDGES, SECRETS_INFRA } from "./fixtures/detectors/secrets-infra.js"
import { SWEPT } from "./fixtures/detectors/swept.js"
import { OPS_DB_BACKEND } from "./fixtures/detectors/ops-db-backend.js"
import { SYSTEMS_MOBILE_UI_QA } from "./fixtures/detectors/systems-mobile-ui-qa.js"

const hits = (id, f) => (DETECTORS[id].files(f.path) ? DETECTORS[id].find(f) : [])

for (const [id, bad, good] of [...DATA_ML_3D, ...SYSTEMS_MOBILE_UI_QA, ...OPS_DB_BACKEND, ...OLDER, ...SECRETS_INFRA, ...PIPE_TO_SHELL])
  test(`HX1B-DET ${id}: finds the defect, stays quiet on idiomatic code`, () => {
    assert.ok(DETECTORS[id], `${id} isn't built`)
    for (const f of bad) assert.ok(hits(id, f).length > 0, `${id} missed: ${f.content}`)
    for (const f of good) assert.deepEqual(hits(id, f), [], `${id} fired on clean code: ${f.content}`)
  })

test("HX1B-DET-SWEEP: false findings met in real code stay gone", () => {
  assert.deepEqual(SWEPT.filter(([id, f]) => hits(id, f).length).map(([id, f]) => `${id}: ${f.content}`), [])
})

test("HX1B-DET-EDGES: credential and infrastructure checks judge the value, not the words around it", () => {
  assert.deepEqual(EDGES.filter(([id, fires, path, code]) => hits(id, file(path, code)).length > 0 !== fires).map(([id, fires, , code]) => `${id} should ${fires ? "fire" : "stay quiet"}: ${code}`), [])
})

test("HX1B-DET-STRINGS: a test written inside a string isn't a test", () => {
  assert.deepEqual(hits("QA-NO-ASSERT", file("tests/a.test.js", `writeFileSync(path, "test('AC-1', () => {})\\n")`)), [])
})

// A detector runs in the person's own session: no line may make a pattern backtrack for seconds
test("HX1B-DET-PERF: every detector stays fast on hostile lines and on a 300 KB file", { timeout: 60_000 }, () => {
  const hostile = ['log("' + "\\\\a".repeat(40), "a ".repeat(900), "x".repeat(1900), "{".repeat(900), "(".repeat(900), "<a ".repeat(600), "await db.".repeat(200), "create policy ".repeat(130), "amount_".repeat(250), "s.map((".repeat(250), "' \" ` ".repeat(300)]
  // Many block comments and no directive: a real package file hung here for over a minute
  const comments = "/** @type {x} */ // y\n/* a */\n".repeat(400) + "x"
  const big = "const row = await load({ id: item.id, name: 'x' }) // it's here\n".repeat(4600)
  for (const [id, d] of Object.entries(DETECTORS))
    for (const path of ["src/a.tsx", "src/a.css", "pipelines/a.py", "db/migrations/1.sql", "tests/a.test.ts", "tests/test_a.py", "src/a.rs", "src/a.c", "cmd/a.go", "android/A.kt", "Dockerfile", ".github/workflows/a.yml", "k8s/a.yaml", "infra/a.tf", "scripts/a.sh"]) {
      if (!d.files(path)) continue
      for (const [name, text] of [["hostile", hostile.join("\n")], ["big", big], ["commented", comments]]) {
        const start = performance.now()
        d.find(file(path, text, { isNew: false }))
        const ms = performance.now() - start
        assert.ok(ms < 1500, `${id} took ${Math.round(ms)} ms on the ${name} ${path}`)
      }
    }
})

test("HX1B-DET-RUN: detect() skips generated lines and answers 'is it anywhere in the project?' from git", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx1b-"))
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: dir, stdio: "ignore" })
  try {
    git("init", "-q")
    writeFileSync(join(dir, "hero.css"), ".hero { animation: float 4s infinite; }\n")
    const run = async (...paths) => detect(await changedFiles(dir, paths), [{ id: "FE-REDUCED-MOTION", severity: "warn" }, { id: "FE-TINY-TEXT", severity: "warn" }], { inProject: inProject(dir) }).map((h) => h.id)
    assert.deepEqual(await run("hero.css"), ["FE-REDUCED-MOTION"])
    writeFileSync(join(dir, "globals.css"), "@media (prefers-reduced-motion: reduce) { * { animation: none !important } }\n")
    assert.deepEqual(await run("hero.css"), [], "a global rule, even one not committed yet, counts")
    writeFileSync(join(dir, "bundle.css"), `.a{font-size:9px}${"x".repeat(3000)}\n`)
    assert.deepEqual(await run("bundle.css"), [], "a minified line isn't judged")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
