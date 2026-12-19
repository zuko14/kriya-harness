#!/usr/bin/env node
// KriyaBench v3 (HX17). Free:
//   node bench/v3/cli.js list
//   node bench/v3/cli.js dry-run [--set core|small|long|parallel] [--out file.json]
//   node bench/v3/cli.js run --arm L-C --set small --local-model http://127.0.0.1:11434/v1 [--limit n] [--out file.json]
//   node bench/v3/cli.js compare base.json candidate.json
// Paid (owner's go-ahead, HXD-23): run --arm A|B0|C|B|F|V|B-<engine> --paid, KRIYA_BENCH_BUDGET_INR set,
// and --agent "<the command that picks the owner's model>" replacing `kriya` (arm flags are appended).
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ARMS, armCommand, checkArms } from "./arms.js"
import { commandAgent, dryRun, refuseOnServers, runTask, summarize } from "./run.js"
import { catalogue } from "./sets.js"
import { compareArms } from "./stats.js"

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)
  return i === -1 ? undefined : args[i + 1]
}
const pick = (sets) => (opt("--set") ? sets[opt("--set")] : Object.values(sets).flat())
const out = (data) => {
  const file = opt("--out")
  if (file) writeFileSync(file, JSON.stringify(data, null, 2) + "\n")
}

refuseOnServers()
const command = args[0]
if (command === "list") {
  const sets = catalogue()
  for (const [name, tasks] of Object.entries(sets)) {
    const by = {}
    for (const t of tasks) by[t.category] = (by[t.category] ?? 0) + 1
    console.log(`${name}: ${tasks.length} ${JSON.stringify(by)}`)
  }
} else if (command === "dry-run") {
  const tasks = pick(catalogue())
  const started = Date.now()
  const { rows, mismatches } = await dryRun(tasks)
  const byAgent = {}
  for (const r of rows) byAgent[r.agent] = (byAgent[r.agent] ?? 0) + 1
  const report = { kind: "kriyabench-v3-dry-run", tasks: tasks.length, runs: rows.length, byAgent, mismatches, seconds: Math.round((Date.now() - started) / 1000), node: process.version, platform: `${process.platform}-${process.arch}` }
  console.log(JSON.stringify({ ...report, mismatches: mismatches.length }))
  for (const m of mismatches) console.log(JSON.stringify(m).slice(0, 600))
  out({ ...report, rows })
  process.exitCode = mismatches.length ? 1 : 0
} else if (command === "run") {
  checkArms()
  const arm = opt("--arm")
  const agentArgv = opt("--agent")?.split(" ")
  const argv = armCommand(arm, { kriya: agentArgv ?? [process.execPath, new URL("../../bin/kriya.js", import.meta.url).pathname], localModel: opt("--local-model"), paid: args.includes("--paid") })
  let tasks = pick(catalogue())
  if (opt("--limit")) tasks = tasks.slice(0, Number(opt("--limit")))
  // A fresh KRIYA_HOME per arm (EVALUATION_PLAN §5 step 4); never the person's own
  const home = opt("--home") ?? mkdtempSync(join(tmpdir(), `kriya-bench3-home-${arm}-`))
  const env = { ...process.env, KRIYA_HOME: home, KRIYA_RUN_RECORD: "on" }
  const status = [process.execPath, new URL("../../bin/kriya.js", import.meta.url).pathname, "verify", "status", "--json"]
  const agent = commandAgent(argv, { env, status })
  const results = []
  const timeout = Number(opt("--minutes") ?? 10) * 60_000
  for (const task of tasks) {
    const r = await runTask(task, agent, { agentTimeoutMs: task.set === "long" ? timeout * 3 : timeout })
    results.push(r)
    console.log(JSON.stringify({ id: r.id, status: r.status, verdict: r.verdict, seconds: Math.round(r.durationMs / 1000), timedOut: r.agentTimedOut }))
  }
  const report = { kind: "kriyabench-v3-run", arm, about: ARMS[arm].about, command: argv.map((a) => (a.startsWith("/") ? a.split("/").at(-1) : a)), home: "fresh per arm", startedAt: new Date().toISOString(), results, summary: summarize(results) }
  console.log(JSON.stringify(report.summary))
  out(report)
} else if (command === "compare") {
  const [a, b] = await Promise.all(args.slice(1, 3).map(async (f) => (await import(new URL(f, `file://${process.cwd()}/`), { with: { type: "json" } })).default))
  const rows = (r) => r.results.filter((x) => x.status !== "invalid").map((x) => ({ id: x.id, delivered: x.status === "passed", cost: x.cost }))
  console.log(JSON.stringify(compareArms(rows(a), rows(b)), null, 2))
} else {
  console.log("node bench/v3/cli.js list | dry-run [--set s] [--out f] | run --arm <arm> [--set s] [--local-model url] [--limit n] [--out f] | compare a.json b.json")
  process.exitCode = command ? 1 : 0
}
