import test from "node:test"
import assert from "node:assert/strict"
import { rolloutIsolation, rehearse, previewCleanup, cleanup } from "../src/gates/rollout.js"
import { runExits } from "../src/exit-checks.js"
const fixture = {
  engine: "sqlite",
  synthetic: true,
  confirmed: true,
  baseSchema: "CREATE TABLE demo(id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
  seed: "INSERT INTO demo VALUES(0,''),(99,'last')",
  up: "ALTER TABLE demo ADD COLUMN extra TEXT",
  down: "ALTER TABLE demo DROP COLUMN extra",
  oldOps: [
    { sql: "UPDATE demo SET label='last' WHERE id=99", changes: 1 },
    {
      sql: "SELECT id,label FROM demo ORDER BY id",
      rows: [
        [0, ""],
        [99, "last"],
      ],
    },
  ],
  newOps: [
    { sql: "UPDATE demo SET extra='x' WHERE id=99", changes: 1 },
    {
      sql: "SELECT id,extra FROM demo ORDER BY id",
      rows: [
        [0, null],
        [99, "x"],
      ],
    },
  ],
  invariants: { table: "demo", key: "id", columns: ["id", "label"] },
}
test("HXR-483 SQLite isolation is mandatory, including Node 24.9", async () => {
  const isolation = rolloutIsolation()
  if (process.versions.node === "24.9.0") assert.equal(isolation.supported, false)
  if (process.env.KRIYA_REQUIRE_ROLLOUT === "1") assert.equal(isolation.supported, true)
  if (!isolation.supported) {
    assert.throws(() => rehearse(fixture), { code: "UNSUPPORTED_SQLITE_ISOLATION" })
    const [result] = await runExits([], { rollout: fixture })
    assert.equal(result.state, "not checked")
    assert.equal(result.code, "UNSUPPORTED_SQLITE_ISOLATION")
    assert.equal(result.receipt, undefined)
  }
})
test("HXR-484 owner CLI emits a receipt and closes its instance or refuses isolation", async t => {
  const { spawnSync } = await import("node:child_process")
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = mkdtempSync(join(tmpdir(), "rollout-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "fixture.json")
  writeFileSync(file, JSON.stringify(fixture))
  for (const shell of ["1", "0"]) {
    const r = spawnSync(process.execPath, ["bin/kriya.js", "rollout", file, "--confirm-and-close"], {
      encoding: "utf8", env: { ...process.env, KRIYA_HOME: dir, KRIYA_AGENT_SHELL: shell },
    })
    const result = JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1))
    if (shell === "1") assert.match(result.why, /yours alone/)
    else if (rolloutIsolation().supported) {
      assert.equal(r.status, 0, r.stdout)
      assert.equal(result.receipt.state, "pass")
      assert.equal(result.cleanup.instance, result.receipt.instance)
      assert.equal(result.cleanup.closed, true)
    } else {
      assert.equal(r.status, 1)
      assert.equal(result.code, "UNSUPPORTED_SQLITE_ISOLATION")
    }
  }
})

const isolated = rolloutIsolation().supported ? test : (name, fn) => test(name, { skip: rolloutIsolation().reason }, fn)
function run(x) {
  const r = rehearse({ ...fixture, ...x })
  const preview = previewCleanup(r)
  assert.throws(() => cleanup(r, "wrong"))
  cleanup(r, preview.digest)
  return r
}
isolated("H41-03 rename breaks old writer", () => {
  const r = run({ up: "ALTER TABLE demo RENAME COLUMN label TO title" })
  assert.equal(r.phase, "repeat-old")
  assert.equal(r.operation, 0)
  assert.equal(r.state, "failed")
  assert.ok(r.quarantined)
})
isolated("H41-03 lossy down fails preservation", () => {
  assert.equal(run({ down: "DROP TABLE demo; CREATE TABLE demo(id INTEGER PRIMARY KEY, label TEXT NOT NULL)" }).state, "failed")
})
isolated("H41-03 additive change and unknown reversal", () => {
  assert.equal(run({}).state, "pass")
  assert.equal(run({ down: null }).reversibility, "unknown")
})
isolated("H41-03 refuse endpoints, callbacks, extensions and filesystem SQL", () => {
  for (const x of [{ endpoint: "postgres://host/db" }, { run: () => {} }, { engine: "postgres" }])
    assert.throws(() => rehearse({ ...fixture, ...x }))
  for (const up of ["ATTACH ':memory:' AS other", "SELECT load_extension('x')", "PRAGMA writable_schema=ON"])
    assert.equal(run({ up }).phase, "up")
})
isolated("H41-03 person-selected exit checks retain failed result", async () => {
  const [r] = await runExits([], { rollout: { ...fixture, down: fixture.down + "; DELETE FROM demo" } })
  assert.equal(r.state, "failed")
  assert.equal(r.name, "rollout")
  cleanup(r.receipt, previewCleanup(r.receipt).digest)
})
isolated("H41-03 repeat identical synthetic inserts without leaking baseline keys", () => {
  const oldOps = [
    { sql: "INSERT INTO demo(id,label) VALUES (10,'new')", changes: 1 },
    { sql: "SELECT label FROM demo WHERE id=10", rows: [["new"]] },
  ]
  const newOps = [fixture.newOps[0], { sql: "SELECT extra FROM demo WHERE id=99", rows: [["x"]] }]
  assert.equal(run({ oldOps, newOps }).state, "pass")
  assert.equal(run({ oldOps, newOps, up: fixture.up + "; UPDATE demo SET label='changed' WHERE id=0" }).state, "failed")
})

isolated("Audit H41-03 a composite primary key cannot masquerade as the declared single preservation key", () => {
  const baseSchema = "CREATE TABLE demo(id INTEGER, label TEXT NOT NULL, PRIMARY KEY(id,label))"
  assert.equal(run({ baseSchema }).state, "failed")
})
