import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

import { changesInfra, gateCommands, readBaseline, writeCandidate } from "../gate-commands.js"
import { readTables, splitProblems, tableProblems } from "./tables.js"

// Harness 2.0 W6: the gates that run a command the person confirmed (`kriya
// gates use`): G-DATA, G-EVAL, G-SAN, G-IAC, G-SIM, G-SIM-HEADLESS
// (Kriya-Tavi docs/kriya-harness/upgrade_2.0/GATES.md §3). Commands run
// through the same sandboxed runner as the project's check; none is ever
// written by a model. Without a confirmed command: not_checked, never pass.

const tail = (s, n = 1500) => String(s ?? "").slice(-n)
// Optional: a gate nobody set up is a note, for a role that requires it too
const nc = (id, gate) => ({ id, status: "not_checked", optional: true, reason: `no command is confirmed for ${id} (kriya gates use ${gate} "<command>")` })
const ran = (r) => r.exitCode === 0 && !r.timedOut
/** Runs a confirmed command, under the person's own time limit when they set one (`--timeout-min`). */
const runner = (command, cfg) => (cfg.timeoutMin ? () => command(cfg.command, { timeoutMs: cfg.timeoutMin * 60_000 }) : () => command(cfg.command))

/** A content hash of a file or a folder (paths and bytes, sorted), and its line count; null if missing */
export function outputDigest(root, rel) {
  const abs = join(root, rel)
  if (!existsSync(abs)) return null
  const files = []
  const walk = (p) => {
    if (statSync(p).isDirectory()) for (const n of readdirSync(p).sort()) walk(join(p, n))
    else files.push(p)
  }
  walk(abs)
  const h = createHash("sha256")
  let lines = 0
  for (const f of files.slice(0, 2000)) {
    const bytes = readFileSync(f)
    h.update(relative(abs, f)).update("\0").update(bytes)
    lines += bytes.toString("utf8").split("\n").length - 1
  }
  return { sha: h.digest("hex").slice(0, 16), files: files.length, lines }
}

/** G-DATA: the pipeline twice on its fixture: both succeed, and the output is identical */
export async function dataGate({ root, command }) {
  const cfg = gateCommands(root).data
  if (!cfg) return nc("G-DATA", "data")
  const go = runner(command, cfg)
  const first = await go()
  if (!ran(first)) return { id: "G-DATA", status: "fail", kind: "gate", excerpt: `G-DATA: the pipeline failed (${first.timedOut ? "timed out" : `exit ${first.exitCode}`}):\n${tail(first.output)}` }
  const a = outputDigest(root, cfg.output)
  const second = await go()
  if (!ran(second)) return { id: "G-DATA", status: "fail", kind: "gate", excerpt: `G-DATA: the pipeline failed when run again (${second.timedOut ? "timed out" : `exit ${second.exitCode}`}):\n${tail(second.output)}` }
  const b = outputDigest(root, cfg.output)
  if (!a || !b) return { id: "G-DATA", status: "fail", kind: "gate", excerpt: `G-DATA: the pipeline wrote nothing at ${cfg.output}` }
  if (a.sha !== b.sha) return { id: "G-DATA", status: "fail", kind: "gate", excerpt: `G-DATA: running the pipeline twice changed its output at ${cfg.output} (${a.lines} → ${b.lines} lines): it isn't idempotent. Upsert or merge on a key, and replace partitions atomically.` }
  const declared = declaredProblems(root, cfg)
  if (declared.unreadable) return { id: "G-DATA", status: "not_checked", reason: declared.unreadable }
  if (declared.problems.length) return { id: "G-DATA", status: "fail", kind: "gate", excerpt: `G-DATA: the output breaks the rules set for it (values not shown):\n${declared.problems.slice(0, 12).map((p) => `- ${p}`).join("\n")}${declared.problems.length > 12 ? `\n- … and ${declared.problems.length - 12} more` : ""}` }
  return { id: "G-DATA", status: "pass", note: [`two runs, identical output (${b.files} file(s), ${b.lines} lines)`, ...declared.notes].join("; ") }
}

/** What the person declared about the data (`--key`, `--required`, `--no-pii`, `--train` …), checked on what the pipeline wrote */
function declaredProblems(root, cfg) {
  const { key, required, maxNull, minRows, noPii, train, test, label } = cfg
  if (!train && !key && !required && maxNull === undefined && minRows === undefined && !noPii) return { problems: [], notes: [] }
  const tables = (train ? [train, test] : [cfg.output]).map((rel) => [rel, readTables(root, rel)])
  const unreadable = tables.find(([, t]) => t.unreadable)?.[1].unreadable
  if (unreadable) return { unreadable }
  const problems = tables.flatMap(([rel, t]) => tableProblems(t, { key, required, maxNull, minRows, noPii }).problems.map((p) => (train ? `${rel}: ${p}` : p)))
  if (!train) return { problems, notes: [] }
  const split = splitProblems(tables[0][1], tables[1][1], { key, label })
  return { problems: [...problems, ...split.problems], notes: split.notes }
}

// The evaluation itself: a work that changes it can't be judged by it
export const EVAL_FILES = /(^|\/)(evals?|evaluation|benchmarks?)\/|(^|\/)(eval|evaluate|evaluation)[\w-]*\.(py|js|mjs|ts|ipynb|ya?ml|json)$/

/** G-EVAL: the confirmed evaluation; its metric must not regress past the confirmed baseline */
export async function evalGate({ root, command, changed = [], now = Date.now }) {
  const cfg = gateCommands(root).eval
  if (!cfg) return nc("G-EVAL", "eval")
  const touched = changed.filter((rel) => EVAL_FILES.test(rel) && rel !== cfg.metrics)
  if (touched.length) return { id: "G-EVAL", status: "not_checked", reason: `this work changed the evaluation itself (${touched.slice(0, 3).join(", ")}), so it can't judge the work; a person reviews evaluation changes` }
  const go = runner(command, cfg)
  const failed = (excerpt) => ({ id: "G-EVAL", status: "fail", kind: "gate", excerpt: `G-EVAL: ${excerpt}` })
  /** One run: its metrics, or why it doesn't count */
  const measure = async () => {
    const started = now()
    const out = await go()
    if (!ran(out)) return { problem: failed(`the evaluation failed (${out.timedOut ? "timed out" : `exit ${out.exitCode}`}):\n${tail(out.output)}`) }
    const file = join(root, cfg.metrics)
    if (!existsSync(file) || statSync(file).mtimeMs < started - 1000) return { problem: failed(`the evaluation didn't write ${cfg.metrics} in this run`) }
    let metrics
    try {
      metrics = JSON.parse(readFileSync(file, "utf8"))
    } catch {
      // Reported below
    }
    const absent = [cfg.metric, ...Object.keys(cfg.max ?? {}), ...Object.keys(cfg.min ?? {})].find((name) => !Number.isFinite(metrics?.[name]))
    return absent ? { problem: failed(`${cfg.metrics} has no number "${absent}"`) } : { metrics }
  }
  const { problem, metrics } = await measure()
  if (problem) return problem
  const value = metrics[cfg.metric]
  if (cfg.artifact && !(outputDigest(root, cfg.artifact)?.files && size(join(root, cfg.artifact)))) return failed(`${cfg.artifact} is missing or empty: the run left no model to ship`)
  for (const [name, limit] of Object.entries(cfg.max ?? {})) if (metrics[name] > limit) return failed(`${name} is ${metrics[name]}, over the limit ${limit}`)
  for (const [name, limit] of Object.entries(cfg.min ?? {})) if (metrics[name] < limit) return failed(`${name} is ${metrics[name]}, under the limit ${limit}`)
  if (cfg.repeat) {
    const again = await measure()
    if (again.problem) return again.problem
    const other = again.metrics[cfg.metric]
    if (Math.abs(other - value) > Math.max(cfg.margin, Math.abs(value) * 1e-6)) return failed(`two runs gave ${cfg.metric} ${value} and ${other}, further apart than the margin ${cfg.margin}: fix every seed (data split, initialisation, sampling), or the score means nothing`)
  }
  const baseline = readBaseline(root)
  if (!baseline || baseline.metric !== cfg.metric) {
    writeCandidate(root, { metric: cfg.metric, value, direction: cfg.direction, at: new Date().toISOString() })
    return { id: "G-EVAL", status: "not_checked", reason: `no confirmed baseline yet: ${cfg.metric} = ${value} recorded; kriya eval baseline confirm makes it the baseline` }
  }
  const worse = cfg.direction === "lower" ? value > baseline.value + cfg.margin : value < baseline.value - cfg.margin
  if (worse) return { id: "G-EVAL", status: "fail", kind: "gate", excerpt: `G-EVAL: ${cfg.metric} is ${value}, worse than the confirmed baseline ${baseline.value} (${cfg.direction} is better, margin ${cfg.margin}). A change ships only if it holds or beats the baseline.` }
  return { id: "G-EVAL", status: "pass", note: `${cfg.metric} ${value} vs baseline ${baseline.value}` }
}

/** Bytes in a file, or in a folder's files */
const size = (abs) => (statSync(abs).isDirectory() ? readdirSync(abs).reduce((n, f) => n + size(join(abs, f)), 0) : statSync(abs).size)

const SANITIZER = /==\d+==ERROR: (AddressSanitizer|LeakSanitizer)|WARNING: (Thread|Memory)Sanitizer|runtime error: |ERROR: AddressSanitizer|SUMMARY: (Address|Thread|Undefined|Leak|Memory)Sanitizer|WARNING: DATA RACE|error: Undefined Behavior|ERROR SUMMARY: [1-9]\d* errors/
const SANITIZED = /sanitiz|\basan\b|\btsan\b|\bubsan\b|\bmsan\b|-race\b|\bmiri\b|valgrind|ERROR SUMMARY/i
// What a crashed app leaves in its log, each in the exact form its platform prints
const CRASH = /\bFATAL EXCEPTION: |\bFatal signal \d+ \(SIG|\*\*\* Terminating app due to uncaught exception|\] Unhandled Exception: |\bANR in [\w.]+/

/** G-SAN, G-IAC, G-SIM: the confirmed command exits 0 (G-SAN also fails on any sanitizer report) */
export async function commandGate({ root, command, gate, id }) {
  const cfg = gateCommands(root)[gate]
  if (!cfg) return nc(id, gate)
  if (id === "G-IAC" && changesInfra(cfg.command)) return { id, status: "fail", kind: "gate", excerpt: `G-IAC: \`${cfg.command}\` changes real infrastructure, so it isn't run. Confirm one that only validates (kriya gates use iac "<command>").` }
  const out = await runner(command, cfg)()
  if (id === "G-SAN" && SANITIZER.test(out.output ?? "")) return { id, status: "fail", kind: "gate", excerpt: `G-SAN: a sanitizer reported a problem:\n${tail(String(out.output).split("\n").filter((l) => SANITIZER.test(l) || /^\s+#\d+ /.test(l)).slice(0, 30).join("\n"))}` }
  if (!ran(out)) return { id, status: "fail", kind: "gate", excerpt: `${id}: \`${cfg.command}\` ${out.timedOut ? "timed out" : `exited ${out.exitCode}`}:\n${tail(out.output)}` }
  const crash = id === "G-SIM" && String(out.output ?? "").split("\n").findIndex((l) => CRASH.test(l))
  if (id === "G-SIM" && crash !== -1) return { id, status: "fail", kind: "gate", excerpt: `G-SIM: the app crashed, though the command exited 0:\n${tail(String(out.output).split("\n").slice(crash, crash + 20).join("\n"))}` }
  if (id === "G-SAN" && !SANITIZED.test(`${cfg.command}\n${out.output ?? ""}`)) return { id, status: "pass", note: "no sign of a sanitizer in the command or its output; check that it is switched on" }
  return { id, status: "pass" }
}

const HASH = /^STATE-HASH:\s*([0-9a-fA-F]{8,128})\s*$/m
const FRAME = /^FRAME-MS-MEDIAN:\s*([\d.]+)\s*$/m
const FRAME_P95 = /^FRAME-MS-P95:\s*([\d.]+)\s*$/m

/** G-SIM-HEADLESS: the seeded simulation twice; the same STATE-HASH both times; the median frame time within budget if one is set */
export async function simHeadlessGate({ root, command }) {
  const cfg = gateCommands(root)["sim-headless"]
  if (!cfg) return nc("G-SIM-HEADLESS", "sim-headless")
  const go = runner(command, cfg)
  const runs = [await go(), await go()]
  const bad = runs.find((r) => !ran(r))
  if (bad) return { id: "G-SIM-HEADLESS", status: "fail", kind: "gate", excerpt: `G-SIM-HEADLESS: the simulation ${bad.timedOut ? "timed out" : `exited ${bad.exitCode}`}:\n${tail(bad.output)}` }
  const hashes = runs.map((r) => HASH.exec(r.output ?? "")?.[1])
  if (hashes.some((h) => !h)) return { id: "G-SIM-HEADLESS", status: "fail", kind: "gate", excerpt: "G-SIM-HEADLESS: the simulation must print STATE-HASH: <hex> of its final state" }
  if (hashes[0] !== hashes[1]) return { id: "G-SIM-HEADLESS", status: "fail", kind: "gate", excerpt: `G-SIM-HEADLESS: the same seed gave two different final states (${hashes[0]} vs ${hashes[1]}): the simulation isn't deterministic (wall clock, unseeded random, frame-rate-dependent steps)` }
  const frame = Number(FRAME.exec(runs[1].output ?? "")?.[1])
  if (cfg.frameBudgetMs && Number.isFinite(frame) && frame > cfg.frameBudgetMs) return { id: "G-SIM-HEADLESS", status: "fail", kind: "gate", excerpt: `G-SIM-HEADLESS: median frame time ${frame} ms is over the ${cfg.frameBudgetMs} ms budget` }
  if (cfg.frameP95Ms) {
    const p95 = Number(FRAME_P95.exec(runs[1].output ?? "")?.[1])
    if (!Number.isFinite(p95)) return { id: "G-SIM-HEADLESS", status: "fail", kind: "gate", excerpt: "G-SIM-HEADLESS: the simulation must print FRAME-MS-P95: <ms> for its frame budget" }
    if (p95 > cfg.frameP95Ms) return { id: "G-SIM-HEADLESS", status: "fail", kind: "gate", excerpt: `G-SIM-HEADLESS: 95th percentile frame time ${p95} ms is over the ${cfg.frameP95Ms} ms budget: the spikes are what a player feels` }
  }
  const unmeasured = cfg.frameBudgetMs && !Number.isFinite(frame) ? `; no FRAME-MS-MEDIAN line, so the ${cfg.frameBudgetMs} ms budget wasn't checked` : ""
  return { id: "G-SIM-HEADLESS", status: "pass", note: `deterministic (${hashes[0].slice(0, 12)})${Number.isFinite(frame) ? `, median frame ${frame} ms` : ""}${unmeasured}` }
}
