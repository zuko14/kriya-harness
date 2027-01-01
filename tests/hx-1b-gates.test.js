import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, test } from "node:test"

const HOME = mkdtempSync(join(tmpdir(), "kriya-1b-home-"))
const kept = process.env.KRIYA_HOME
process.env.KRIYA_HOME = HOME

const { gateCommands, gateOptions, useGateCommand, GateCommandError, confirmBaseline } = await import("../src/gate-commands.js")
const { commandGate, dataGate, evalGate, simHeadlessGate } = await import("../src/gates/commands.js")
const { readTables, splitProblems, tableProblems } = await import("../src/gates/tables.js")
const { REQUIRED, runGates, trace } = await import("../src/gates/index.js")
const { stackFiles, stackGate, stackScript } = await import("../src/gates/stack.js")
const { safeRealpath } = await import("../src/skill-switches.js")

const roots = []
const root = (files = {}) => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-1b-")))
  roots.push(dir)
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}
after(() => {
  for (const dir of [...roots, HOME]) rmSync(dir, { recursive: true, force: true })
  if (kept === undefined) delete process.env.KRIYA_HOME
  else process.env.KRIYA_HOME = kept
})
const PASS = { exitCode: 0, timedOut: false, output: "" }
const says = (output, exitCode = 0) => async () => ({ exitCode, timedOut: false, output })
const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n")

// ── data ──
test("HX1B-GATE-DATA-01: the declared key, required columns, null share and row count are checked; values never appear", async () => {
  const dir = root()
  useGateCommand(dir, "data", "load", { output: "out/sales.csv", key: "id", required: "id,amount", maxNull: "0.1", minRows: "3" })
  const write = (text) => async () => (mkdirSync(join(dir, "out"), { recursive: true }), writeFileSync(join(dir, "out", "sales.csv"), text), PASS)
  const good = await dataGate({ root: dir, command: write("id,amount,note\n1,10,\n2,20,a\n3,30,b\n") })
  assert.equal(good.status, "pass", good.excerpt)
  const fails = async (text, re) => {
    const r = await dataGate({ root: dir, command: write(text) })
    assert.equal(r.status, "fail", text)
    assert.match(r.excerpt, re)
    assert.doesNotMatch(r.excerpt, /777|secretvalue/)
  }
  await fails("id,amount\n777,10\n777,20\n3,30\n", /2 rows share a key \(id\).*rows? 2, 3/s)
  await fails("id,note\n1,secretvalue\n2,b\n3,c\n", /no column "amount"/)
  await fails("id,amount\n1,\n2,20\n3,30\n", /"amount" is empty in 1 of 3 rows/)
  await fails("id,amount\n1,10\n", /1 rows?, fewer than the 3/)
  await fails("id,amount\n1,10\n,20\n3,30\n", /"id" is empty in 1 of 3 rows/)
})

test("HX1B-GATE-DATA-02: quotes, JSON lines and folders of parts are read; a format that can't be read is not checked, never passed", () => {
  const dir = root({ "a/p1.jsonl": '{"id":1,"city":"Pune, IN"}\n{"id":2,"city":null}\n', "a/p2.jsonl": '{"id":2,"city":"Goa"}\n', "b.csv": 'id,text\n1,"a ""quoted"", comma\nand a new line"\n2,b\n', "c.parquet": "PAR1" })
  const parts = readTables(dir, "a")
  assert.equal(parts.rows.length, 3)
  assert.match(tableProblems(parts, { key: ["id"] }).problems[0], /2 rows share a key/)
  assert.deepEqual(readTables(dir, "b.csv").rows.map((r) => r.values.text), ['a "quoted", comma\nand a new line', "b"])
  assert.match(readTables(dir, "c.parquet").unreadable, /CSV, TSV or JSON lines/)
  assert.match(readTables(dir, "none.csv").unreadable, /doesn't exist/)
})

test("HX1B-GATE-DATA-03: --no-pii finds personal data by kind and place only; ids and amounts are not mistaken for it", () => {
  const dir = root({
    "bad.csv": "id,contact,card\n1,asha@acme.dev,\n2,+919876543210,4111 1111 1111 1111\n",
    "ok.csv": "id,amount,sku,at,long_id\n1,1999,AB-1234-5678,2026-12-22T10:00:00Z,8123456789012345\n2,250000,CD-9999-0000,2026-12-22T11:00:00Z,9998887776665554\n",
  })
  const { problems } = tableProblems(readTables(dir, "bad.csv"), { noPii: true })
  assert.match(problems.join("\n"), /"contact" holds email addresses \(first at row 2\)/)
  assert.match(problems.join("\n"), /"contact" holds phone numbers/)
  assert.match(problems.join("\n"), /"card" holds card numbers/)
  assert.doesNotMatch(problems.join("\n"), /asha|98765|4111/)
  assert.deepEqual(tableProblems(readTables(dir, "ok.csv"), { noPii: true }).problems, [])
})

test("HX1B-GATE-DATA-04: rows shared by train and test fail; a class missing from train fails; a rare class is a note", async () => {
  const dir = root({
    "d/train.csv": `id,x,y\n${rows(100, (i) => `${i},${i * 2},${i < 3 ? "b" : "a"}`)}\n`,
    "d/test.csv": `id,x,y\n${rows(20, (i) => `${200 + i},${i * 2 + 1},${i < 2 ? "b" : "a"}`)}\n`,
    "d/leak.csv": "id,x,y\n5,10,a\n300,9,a\n",
    "d/new.csv": "id,x,y\n300,9,zebra\n",
  })
  const t = (f) => readTables(dir, `d/${f}.csv`)
  const clean = splitProblems(t("train"), t("test"), { key: ["id"], label: "y" })
  assert.deepEqual(clean.problems, [])
  assert.match(clean.notes.join("\n"), /smallest class is 3% of 100 training rows/)
  assert.match(splitProblems(t("train"), t("leak"), { key: ["id"] }).problems[0], /1 of 2 test rows is also in the training data/)
  assert.match(splitProblems(t("train"), t("leak"), {}).problems[0], /also in the training data/, "with no key, whole rows are compared")
  const missing = splitProblems(t("train"), t("new"), { label: "y" }).problems[0]
  assert.match(missing, /1 class in the test data never appears in training/)
  assert.doesNotMatch(missing, /zebra/)
  useGateCommand(dir, "data", "split", { output: "d", train: "d/train.csv", test: "d/leak.csv", key: "id" })
  assert.match((await dataGate({ root: dir, command: async () => PASS })).excerpt, /also in the training data/)
})

// ── ml ──
test("HX1B-GATE-EVAL-01: limits, an artifact and a repeat run are checked; the evaluation still can't judge a change to itself", async () => {
  const dir = root()
  useGateCommand(dir, "eval", "python eval.py", { metrics: "out/m.json", metric: "f1", margin: "0.01", max: ["latency_ms=50"], min: ["recall_rare=0.6"], artifact: "out/model.bin", repeat: true })
  mkdirSync(join(dir, "out"))
  const write = (...values) => {
    let n = 0
    return async () => (writeFileSync(join(dir, "out", "m.json"), JSON.stringify(values[Math.min(n++, values.length - 1)])), PASS)
  }
  const ok = { f1: 0.8, latency_ms: 20, recall_rare: 0.7 }
  assert.match((await evalGate({ root: dir, command: write(ok) })).excerpt, /out\/model\.bin is missing or empty/)
  writeFileSync(join(dir, "out", "model.bin"), "weights")
  assert.match((await evalGate({ root: dir, command: write({ ...ok, latency_ms: 80 }) })).excerpt, /latency_ms is 80, over the limit 50/)
  assert.match((await evalGate({ root: dir, command: write({ ...ok, recall_rare: 0.4 }) })).excerpt, /recall_rare is 0\.4, under the limit 0\.6/)
  assert.match((await evalGate({ root: dir, command: write({ f1: 0.8, latency_ms: 20 }) })).excerpt, /has no number "recall_rare"/)
  assert.match((await evalGate({ root: dir, command: write(ok, { ...ok, f1: 0.7 }) })).excerpt, /two runs gave f1 0\.8 and 0\.7/)
  assert.equal((await evalGate({ root: dir, command: write(ok, { ...ok, f1: 0.805 }) })).status, "not_checked", "within the margin, and no baseline yet")
  confirmBaseline(dir)
  assert.equal((await evalGate({ root: dir, command: write(ok) })).status, "pass")
  let ran = 0
  const r = await evalGate({ root: dir, command: async () => (ran++, PASS), changed: ["eval/score.py"] })
  assert.deepEqual([r.status, ran], ["not_checked", 0])
})

// ── options ──
test("HX1B-GATE-OPT-01: options are parsed, checked and kept per project; without them an entry is exactly as before", () => {
  const dir = root()
  assert.deepEqual(gateOptions(["make", "load", "--output", "out", "--no-pii", "--key", "id,ds", "--timeout-min", "45"]), { words: ["make", "load"], options: { output: "out", noPii: true, key: "id,ds", timeoutMin: "45" } })
  assert.deepEqual(gateOptions(["x", "--max", "a=1", "--max", "b=2", "--repeat"]).options, { max: ["a=1", "b=2"], repeat: true })
  assert.deepEqual(gateOptions(["npm", "run", "x", "--", "--silent"]).words, ["npm", "run", "x", "--", "--silent"], "the command's own flags stay in the command")
  assert.deepEqual(Object.keys(useGateCommand(dir, "data", "load", { output: "out" })).sort(), ["command", "confirmedAt", "gate", "output", "root"])
  const e = useGateCommand(dir, "data", "load", { output: "out", key: "id, ds", noPii: true, timeoutMin: "45" })
  assert.deepEqual([e.key, e.noPii, e.timeoutMin], [["id", "ds"], true, 45])
  assert.equal(gateCommands(dir).data.timeoutMin, 45)
  for (const [gate, options, re] of [
    ["san", { timeoutMin: "0" }, /1 to 240/],
    ["san", { timeoutMin: "999" }, /1 to 240/],
    ["data", { output: "out", maxNull: "3" }, /between 0 and 1/],
    ["data", { output: "out", train: "a.csv" }, /--train and --test/],
    ["data", { output: "out", train: "/etc/a.csv", test: "b.csv" }, /inside it/],
    ["data", { output: "C:\\data\\a.csv" }, /inside it/],
    ["eval", { metrics: "m.json", metric: "f1", max: ["latency"] }, /name=number/],
    ["san", { key: "id" }, /--key is an option of the data gate/],
  ])
    assert.throws(() => useGateCommand(dir, gate, "x", options), (err) => err instanceof GateCommandError && re.test(err.message), JSON.stringify(options))
})

test("HX1B-GATE-OPT-02: a gate's own time limit reaches the runner; without one the call is as before", async () => {
  const dir = root()
  const calls = []
  const command = async (...args) => (calls.push(args), PASS)
  useGateCommand(dir, "san", "make asan")
  await commandGate({ root: dir, command, gate: "san", id: "G-SAN" })
  useGateCommand(dir, "san", "make asan", { timeoutMin: "45" })
  await commandGate({ root: dir, command, gate: "san", id: "G-SAN" })
  assert.deepEqual(calls, [["make asan"], ["make asan", { timeoutMs: 45 * 60_000 }]])
})

// ── cloud, devops ──
test("HX1B-GATE-IAC-01: a command that would change real infrastructure is refused, when confirmed and when run", async () => {
  const dir = root()
  for (const bad of ["terraform apply -auto-approve", "tofu destroy", "terraform validate && terraform apply", "kubectl apply -f k8s/", "helm upgrade api ./chart", "pulumi up --yes", "cdk deploy", "docker push acme/api:1"])
    assert.throws(() => useGateCommand(dir, "iac", bad), /changes real infrastructure/, bad)
  for (const ok of ["terraform init -backend=false && terraform validate", "tofu plan -refresh=false", "kubectl apply --dry-run=client -f k8s/", "helm template ./chart | kubeconform -strict", "helm lint ./chart", "docker build --check .", "npx tsx scripts/apply-check.ts"]) assert.equal(useGateCommand(dir, "iac", ok).command, ok)
  // One written by an older version, or by hand
  const file = join(HOME, "gates.json")
  const all = JSON.parse(readFileSync(file, "utf8"))
  all.projects[dir].iac.command = "terraform apply"
  writeFileSync(file, JSON.stringify(all))
  let ran = 0
  const r = await commandGate({ root: dir, command: async () => (ran++, PASS), gate: "iac", id: "G-IAC" })
  assert.deepEqual([r.status, ran], ["fail", 0])
})

// ── systems, mobile, game ──
test("HX1B-GATE-SAN-01: every sanitizer's report fails; a clean run that shows no sanitizer says so", async () => {
  const dir = root()
  useGateCommand(dir, "san", "go test -race ./...")
  const gate = (output) => commandGate({ root: dir, command: says(output), gate: "san", id: "G-SAN" })
  for (const report of ["WARNING: DATA RACE\nWrite at 0x1 by goroutine 7:", "==9==WARNING: MemorySanitizer: use-of-uninitialized-value", "error: Undefined Behavior: out-of-bounds pointer", "==12== ERROR SUMMARY: 3 errors from 2 contexts"]) assert.equal((await gate(report)).status, "fail", report)
  assert.deepEqual(await gate("ok  acme/api 1.2s"), { id: "G-SAN", status: "pass" })
  assert.equal((await gate("==12== ERROR SUMMARY: 0 errors from 0 contexts")).status, "pass")
  useGateCommand(dir, "san", "make test")
  assert.match((await gate("all tests passed")).note, /no sign of a sanitizer/)
})

test("HX1B-GATE-SIM-01: an app that crashes fails even when the runner exits 0; ordinary log lines don't", async () => {
  const dir = root()
  useGateCommand(dir, "sim", "npm run e2e:android")
  const gate = (output) => commandGate({ root: dir, command: says(output), gate: "sim", id: "G-SIM" })
  for (const crash of ["E AndroidRuntime: FATAL EXCEPTION: main", "*** Terminating app due to uncaught exception 'NSRangeException'", "F libc: Fatal signal 11 (SIGSEGV)", "[ERROR:flutter/runtime] Unhandled Exception: Bad state"]) assert.match((await gate(crash)).excerpt ?? "", /the app crashed/, crash)
  assert.deepEqual(await gate("Launched com.acme.app\nTests: 12 passed\nhandles an uncaught exception screen ✓"), { id: "G-SIM", status: "pass" })
})

test("HX1B-GATE-SIMH-01: the 95th percentile frame has its own budget; a budget nobody measured is said, not passed over", async () => {
  const dir = root()
  useGateCommand(dir, "sim-headless", "node sim.js", { frameBudgetMs: "16", frameP95Ms: "20" })
  const gate = (extra) => simHeadlessGate({ root: dir, command: says(`STATE-HASH: ab12cd34\n${extra}`) })
  assert.equal((await gate("FRAME-MS-MEDIAN: 8\nFRAME-MS-P95: 15")).status, "pass")
  assert.match((await gate("FRAME-MS-MEDIAN: 8\nFRAME-MS-P95: 31")).excerpt, /95th percentile frame time 31 ms is over the 20 ms budget/)
  assert.match((await gate("FRAME-MS-MEDIAN: 8")).excerpt, /must print FRAME-MS-P95/)
  useGateCommand(dir, "sim-headless", "node sim.js", { frameBudgetMs: "16" })
  assert.match((await gate("")).note, /no FRAME-MS-MEDIAN line, so the 16 ms budget wasn't checked/)
})

// ── qa, sdet ──
test("HX1B-GATE-TRACE-01: a skipped or todo test doesn't prove its criterion; a test about skipping does", () => {
  const step = { doneWhen: "AC-1 and AC-2 hold" }
  const line = (second) => trace(step, `✔ AC-1: adds\n${second}`)
  for (const skipped of ["ok 2 - AC-2: removes # SKIP", "ok 2 - AC-2: removes # TODO later", "﹣ AC-2: removes (0.1ms) # SKIP", "↓ AC-2: removes", "○ AC-2: removes ok", "tests/test_a.py::test_AC-2 SKIPPED (ok later)"]) {
    assert.equal(line(skipped).status, "fail", skipped)
    assert.match(line(skipped).excerpt, /AC-2/)
  }
  assert.equal(line("✔ AC-2: skipped rows are counted").status, "pass")
})

test("HX1B-GATE-FLAKE-01: a step whose tests must fail for now is steady when it keeps failing, flaky when it doesn't", async () => {
  const dir = root({ "a.js": "1\n" })
  execFileSync("git", ["init", "-q"], { cwd: dir })
  const flake = async (codes, red) => {
    const runs = [...codes]
    const { results } = await runGates({ root: dir, cartridge: { role: "sdet", gates: ["G-FLAKE"], detectors: [], owns: [] }, changed: [], output: "AssertionError: expected 1", rerun: async () => ({ exitCode: runs.shift(), timedOut: false, output: "AssertionError: expected 1" }), label: "1", red })
    return results.find((r) => r.id === "G-FLAKE").status
  }
  assert.equal(await flake([1, 1], true), "pass")
  assert.equal(await flake([1, 0], true), "fail")
  assert.equal(await flake([0, 0], undefined), "pass")
  assert.equal(await flake([0, 1], undefined), "fail")
})

// ── database ──
test("HX1B-GATE-STACK-01: a concurrent index is tried without the word, on a copy; down files aren't run as ups", async () => {
  const dir = root({
    "migrations/002_day.sql": "-- create index concurrently is right for production\ncreate index concurrently if not exists orders_day on orders (day);\n",
    "migrations/003_x.up.sql": "alter table orders add column note text;\n",
    "migrations/003_x.down.sql": "alter table orders drop column note;\n",
  })
  assert.deepEqual(stackFiles(["migrations/003_x.up.sql", "migrations/003_x.down.sql", "migrations/002_day.sql"]), ["migrations/002_day.sql", "migrations/003_x.up.sql"])
  const seen = []
  const { useStack } = await import("../src/stack.js")
  useStack(dir, { db: "postgresql://postgres@127.0.0.1:5432/app" })
  const run = async (args) => {
    if (args[0] === "--version") return { code: 0, stdout: "psql 17", stderr: "" }
    const script = readFileSync(args.at(-1), "utf8")
    for (const m of script.matchAll(/^\\i '(.+)'$/gm)) seen.push(readFileSync(m[1].replaceAll("''", "'").replaceAll("\\\\", "\\"), "utf8"))
    return { code: 0, stdout: "KRIYA-RLS-BEGIN\nKRIYA-RLS-END\n", stderr: "" }
  }
  const r = await stackGate({ root: dir, changed: ["migrations/002_day.sql", "migrations/003_x.up.sql", "migrations/003_x.down.sql"], tenantTables: () => false, run })
  assert.equal(r.status, "pass", r.reason ?? r.excerpt)
  assert.match(r.note, /1 undone and applied again/)
  assert.match(seen[0], /create index if not exists orders_day/)
  assert.match(readFileSync(join(dir, "migrations/002_day.sql"), "utf8"), /index concurrently if not exists/, "the project's file isn't touched")
  assert.deepEqual(seen.slice(1), ["alter table orders add column note text;\n", "alter table orders drop column note;\n", "alter table orders add column note text;\n"])
  assert.ok(stackScript(["/a.sql"], []).trimEnd().endsWith("ROLLBACK;"))
  // psql reads \n and \t as escapes even inside quotes, so a Windows path needs its backslashes doubled
  assert.ok(stackScript(["C:\\new\\today's.sql"], []).includes("\\i 'C:\\\\new\\\\today''s.sql'\n"))
})

test("HX1B-GATE-STACK-02: a down migration that doesn't undo its up fails, named as that; no psql is a note, not a failure", async () => {
  const dir = root({ "migrations/1.up.sql": "create table a (id int);\n", "migrations/1.down.sql": "drop table b;\n" })
  const { useStack } = await import("../src/stack.js")
  useStack(dir, { db: "postgresql://postgres@127.0.0.1:5432/app" })
  const run = async (args) => (args[0] === "--version" ? { code: 0 } : { code: 3, stdout: "KRIYA-RLS-BEGIN\nKRIYA-RLS-END\nKRIYA-DOWN\n", stderr: 'ERROR:  table "b" does not exist' })
  const r = await stackGate({ root: dir, changed: ["migrations/1.up.sql"], tenantTables: () => false, run })
  assert.equal(r.status, "fail")
  assert.match(r.excerpt, /don't undo and apply again/)
  const missing = await stackGate({ root: dir, changed: ["migrations/1.up.sql"], tenantTables: () => false, run: async () => ({ code: 127, missing: true, stdout: "", stderr: "" }) })
  assert.deepEqual([missing.status, missing.optional], ["not_checked", true])
})

// ── required gates ──
test("HX1B-GATE-REQ-01: a required gate runs even when the cartridge leaves it out, and never fails a step for a tool nobody set up", async () => {
  const dir = root({ "a.js": "1\n" })
  execFileSync("git", ["init", "-q"], { cwd: dir })
  const steady = async () => PASS
  for (const role of Object.keys(REQUIRED)) {
    const { results, failure } = await runGates({ root: dir, cartridge: { role, gates: [], detectors: [], owns: [] }, changed: [], output: "", rerun: steady, command: steady, label: "1" })
    for (const id of REQUIRED[role]) assert.ok(results.some((r) => r.id === id), `${role} skipped ${id}`)
    assert.equal(failure, undefined, `${role} failed with nothing configured: ${failure?.excerpt}`)
    const quiet = await runGates({ root: dir, cartridge: { role, gates: [], detectors: [], owns: [] }, changed: [], output: "", rerun: steady, label: "1" })
    assert.equal(quiet.failure, undefined, `${role} failed where no command may run: ${quiet.failure?.excerpt}`)
  }
  // Once the person confirmed a command, its failure is the step's, whatever the cartridge says
  useGateCommand(dir, "san", "make asan")
  const { failure } = await runGates({ root: dir, cartridge: { role: "systems", gates: [], detectors: [], owns: [] }, changed: [], output: "", rerun: steady, command: says("==1==ERROR: AddressSanitizer: heap-use-after-free", 1), label: "1" })
  assert.equal(failure?.id, "G-SAN")
})

test("HX1B-GATE-SELF: kriya doctor --gates proves one detector per domain on a clean and a broken example", async () => {
  const { gateMatrix, gateSelfTests } = await import("../src/doctor.js")
  const tests = await gateSelfTests()
  assert.deepEqual(tests.filter((t) => !t.ok), [])
  assert.deepEqual([...new Set(tests.map((t) => t.domain))].filter(Boolean).sort(), ["backend", "cloud", "data", "database", "designer", "devops", "frontend", "fullstack", "game", "graphics", "ml", "mobile", "qa", "sdet", "security", "systems"])
  const rows = await gateMatrix({ has: (n) => n === "cargo" || n === "kubectl", chrome: false })
  const works = (id) => rows.find((r) => r.gate === id).works
  assert.ok(works("G-SAN") && works("G-IAC") && works("G-SIM-HEADLESS") && !works("G-SIM"))
  // A Mac with only the command line tools has xcrun, and no simulator to run
  const sim = async (xcode) => (await gateMatrix({ has: (n) => n === "xcrun", chrome: false, xcode })).find((r) => r.gate === "G-SIM").works
  assert.deepEqual([await sim(false), await sim(true)], [false, true])
})
