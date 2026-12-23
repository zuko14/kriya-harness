import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Session 1B (switch long-jobs): long commands. DSH already runs them (`run_in_background`, or a command that
// outlives its wait), confines them, lets only their session read or stop them, and ends them with it. What was
// missing is what the agent reads back: up to 256 KB of raw log. This turns a job's output into elapsed time,
// progress, metrics, errors and a bounded tail, by code. No new tool, so every guard on `bash` still applies.

const MAX_RAW = 2000
const MAX_LINE = 240
const TAIL = { running: 15, completed: 15, failed: 40, killed: 15, stopping: 15 }
const QUIET_MS = 5 * 60_000

export const GUIDANCE = `# Long commands
Start anything likely to take over a minute (training, container, native or mobile builds, full end-to-end runs, renders, simulations) with run_in_background: true, never with nohup, setsid or a trailing &. Keep working; you're told when it ends. job_output gives elapsed time, progress, metrics, errors and the last lines, with the full log's path: read that file only for a detail you need. Only the exit code says it passed. Don't start a second copy of a running job, and job_kill one that stopped mattering. A job ends with this session; only the person can keep one running after it (kriya jobs), so suggest it, never start it.`

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g
const METRIC = /\b((?:(?:train(?:ing)?|val(?:id(?:ation)?)?|test|eval)[_/ -])?(?:loss|acc(?:uracy)?|f1|auc|auroc|rmse|mae|mse|perplexity|ppl|reward|bleu|map|iou|psnr|fps|p95|p99|throughput))["']?\s*[:=]\s*([-+]?(?:\d+(?:\.\d+)?(?:e[-+]?\d+)?|nan|inf(?:inity)?))(?![\w.])/gi
const LOWER_IS_BETTER = /loss|rmse|mae|mse|perplexity|ppl|p95|p99/i
const PROGRESS = /\b(?:epoch|step|iter(?:ation)?|batch|stage|chunk|frame|shard)\b\s*[:#]?\s*\d+\s*(?:\/|of)\s*\d+|\[\s*\d+\s*\/\s*\d+\s*\]|\b\d{1,3}(?:\.\d+)?%/i
const TESTS = /\b\d+ (?:passed|failed|passing|failing)\b/i
const ERROR = /\berror\b[:[ ]|\berror$|\b(?:fatal|panic(?:ked)?|traceback|segmentation fault|out of memory|undefined reference|assertion failed|FAILED|\w+(?:Error|Exception))\b/i
const NOT_ERROR = /\b(?:0|no) (?:errors?|failed)\b|\berrors?["']?\s*[:=]\s*0\b/i
const MIGHT = /\d|error|fatal|panic|trace|segm|memory|undefined|assert|FAILED|Exception/i

/** What a job has printed so far, kept as counts, metrics and a few lines, never the whole of it */
export function tally() {
  const partial = { stdout: "", stderr: "" }
  const s = { lines: 0, bytes: 0, lastAt: undefined, progress: undefined, tests: undefined, metrics: new Map(), notFinite: undefined, errors: 0, first: [], last: [], lossy: false }
  const read = (raw, drawn, n = s.lines) => {
    const line = raw.slice(0, 2000).replace(ANSI, "")
    if (!MIGHT.test(line)) return
    const progress = PROGRESS.exec(line)?.[0]
    if (progress) s.progress = progress.replace(/\s+/g, " ")
    for (const [, name, value] of line.matchAll(METRIC)) {
      const key = name.toLowerCase()
      const number = Number(value)
      if (!Number.isFinite(number)) {
        s.notFinite ??= { name: key, value, line: n }
        continue
      }
      const m = s.metrics.get(key)
      if (!m) {
        if (s.metrics.size < 12) s.metrics.set(key, { first: number, last: number, best: number })
      } else {
        m.last = number
        m.best = LOWER_IS_BETTER.test(key) ? Math.min(m.best, number) : Math.max(m.best, number)
      }
    }
    if (drawn) return
    if (TESTS.test(line)) s.tests = line.trim().slice(0, MAX_LINE)
    if (ERROR.test(line) && !NOT_ERROR.test(line)) {
      s.errors++
      const entry = `${n}: ${line.trim().slice(0, MAX_LINE)}`
      if (s.first.length < 6) s.first.push(entry)
      else {
        s.last.push(entry)
        if (s.last.length > 3) s.last.shift()
      }
    }
  }
  return {
    state: s,
    push(text, { now = Date.now(), channel, lossy } = {}) {
      if (lossy) s.lossy = true
      if (!text) return
      s.bytes += Buffer.byteLength(text)
      s.lastAt = now
      const key = channel === "stderr" ? "stderr" : "stdout"
      const parts = (partial[key] + text).split("\n")
      partial[key] = parts.pop()
      for (const part of parts) {
        s.lines++
        // A bar redrawn with \r is one line; what it last showed is what counts
        const shown = part.replace(/\r+$/, "")
        read(shown.slice(shown.lastIndexOf("\r") + 1), false)
      }
      const cut = partial[key].lastIndexOf("\r")
      if (cut > 0) {
        read(partial[key].slice(partial[key].lastIndexOf("\r", cut - 1) + 1, cut), true)
        partial[key] = partial[key].slice(cut)
      }
      if (partial[key].length > 4000) partial[key] = partial[key].slice(0, 2000) + partial[key].slice(-1000)
    },
    /** The unfinished last lines too, for a job that has ended or is being read now */
    end() {
      for (const key of ["stdout", "stderr"]) {
        const rest = partial[key].slice(partial[key].lastIndexOf("\r") + 1)
        if (rest.trim()) read(rest, true, s.lines + 1)
      }
      return { ...s, lines: s.lines + (partial.stdout.trim() ? 1 : 0) + (partial.stderr.trim() ? 1 : 0) }
    },
  }
}

export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)]
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`
}
const round = (n) => String(Number(n.toPrecision(5)))
const size = (b) => (b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 ** 2).toFixed(1)} MB`)

/** DSH says `completed` for a command that ended on its own, whatever its exit code; a non-zero one failed */
const stateOf = (job) => (job.status === "completed" && /exit code: (?!0\b)/.test(job.detail ?? "") ? "failed" : job.status)

/** One line: which job, its state and exit code, how long, how much it printed */
function headline(s, job, now) {
  const running = job.finishedAt === undefined
  return `[${[
    job.id,
    `${stateOf(job)}${job.detail ? `, ${job.detail}` : ""}`,
    running ? span(now - job.startedAt) : `took ${span(job.finishedAt - job.startedAt)}`,
    `${s.lossy ? "at least " : ""}${s.lines.toLocaleString("en-US")} line${s.lines === 1 ? "" : "s"}${s.bytes > MAX_RAW ? ` (${size(s.bytes)})` : ""}`,
    running && s.lastAt && `last output ${span(now - s.lastAt)} ago`,
  ].filter(Boolean).join(" · ")}]`
}

const statusLine = (job) => `[status: ${stateOf(job)}${job.detail !== undefined ? `, ${job.detail}` : ""}]`

/** The lines a person would see: colours gone, each redrawn bar as it ended */
const seen = (text) => text.replace(ANSI, "").split("\n").map((l) => l.replace(/\r+$/, "")).map((l) => l.slice(l.lastIndexOf("\r") + 1))

/** A job's output in place of the raw log. `text`: what this read brought; `path`: where all of it is */
export function digest(t, job, { now = Date.now(), text = "", path } = {}) {
  const s = t.end()
  const lines = seen(text).filter((l) => l.trim())
  const tail = lines.slice(-(TAIL[stateOf(job)] ?? 15)).map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l))
  const running = job.finishedAt === undefined
  const quiet = now - (s.lastAt ?? job.startedAt)
  return [
    headline(s, job, now),
    `Command: ${job.label.replace(/\s+/g, " ").slice(0, 200)}`,
    s.progress && `Progress: ${s.progress}`,
    s.metrics.size && `Metrics: ${[...s.metrics].map(([name, m]) => (m.first === m.last && m.best === m.last ? `${name} ${round(m.last)}` : `${name} ${round(m.first)} → ${round(m.last)} (best ${round(m.best)})`)).join(" · ")}`,
    s.tests && `Tests: ${s.tests.replace(/^=+\s*|\s*=+$/g, "").replace(/^Tests:?\s*/i, "")}`,
    s.notFinite && `Warning: ${s.notFinite.name} became ${/nan/i.test(s.notFinite.value) ? "NaN" : "infinite"} at line ${s.notFinite.line}; the run is unlikely to recover.`,
    running && quiet > QUIET_MS && `No output for ${span(quiet)}: it may be stuck, or just quiet.`,
    s.errors && `Errors (${s.errors} line${s.errors === 1 ? "" : "s"}, with line numbers):\n${s.first.join("\n")}${s.errors > s.first.length + s.last.length ? "\n…" : ""}${s.last.length ? `\n${s.last.join("\n")}` : ""}`,
    tail.length && `Last ${tail.length} of ${lines.length} new lines:\n${tail.join("\n")}`,
    path && `Full output: ${path}`,
    statusLine(job),
  ].filter(Boolean).join("\n")
}

const MAX_SPILL = 64 * 1024 * 1024

/** A job printed faster than DSH's memory holds: count its complete files instead, when they can still be read */
function recount(t, paths) {
  try {
    if (!paths.length || paths.reduce((sum, p) => sum + statSync(p).size, 0) > MAX_SPILL) return t
    const whole = tally()
    for (const path of paths) whole.push(readFileSync(path, "utf8"), { now: t.state.lastAt, channel: /stderr/.test(path) ? "stderr" : "stdout" })
    return whole
  } catch {
    return t // The file is gone: what was followed still stands, marked "at least"
  }
}

const SHELL_JOBS = new Set(["bash", "pwsh"])

/**
 * tools/post-execute: job_output, and a bash call that became a job. Only shell jobs: a subagent's or a workflow's
 * report is its result and goes through whole. `keep(id, text)`: saves a text and returns its path.
 */
export function postExecute({ tallyOf, now = Date.now, keep, spillsOf = () => [], jobOf = () => undefined }) {
  return async (exec, result, next) => {
    const decision = await next()
    if (result?.isError || (decision?.kind && decision.kind !== "accept") || Object.hasOwn(decision ?? {}, "value")) return decision
    const value = result?.value
    const promoted = (exec.name === "bash" || exec.name === "pwsh") && value?.kind === "promoted"
    if (!promoted && exec.name !== "job_output") return decision
    const job = promoted ? jobOf(value.jobId, exec) : value?.job
    if (!job || !SHELL_JOBS.has(job.kind)) return decision
    const text = (promoted ? value.output : value.text) ?? ""
    const t = tallyOf(job.id)
    if (!t) return decision
    const as = (body) => ({ ...decision, kind: "accept", content: [{ type: "text", text: body }] })
    if (text.length <= MAX_RAW) {
      if (promoted) return decision
      return as(`${headline(t.end(), job, now())}\n${text ? `${text}${text.endsWith("\n") ? "" : "\n"}` : "(no new output)\n"}${statusLine(job)}`)
    }
    const spills = spillsOf(job.id, exec)
    const path = spills.join(", ") || keep(job.id, text)
    const body = digest(t.state.lossy ? recount(t, spills) : t, job, { now: now(), text, path })
    return as(promoted ? `${body}\nStill running: it moved to background job ${job.id}. You'll be told when it finishes; read it with job_output, stop it with job_kill.` : body)
  }
}

/** Private files for output a summary leaves out and DSH didn't keep; gone when the session's app ends */
export function logKeeper() {
  let dir
  let n = 0
  return {
    keep(id, text) {
      dir ??= mkdtempSync(join(tmpdir(), "kriya-jobs-"))
      const path = join(dir, `${id.replace(/[^\w-]/g, "_")}-${++n}.log`)
      writeFileSync(path, text, { mode: 0o600 })
      return path
    },
    dispose() {
      if (dir) rmSync(dir, { recursive: true, force: true })
      dir = undefined
    },
  }
}

export const DETACHED = "This would leave a process running that Kriya can't watch or stop. Run the same command without nohup, setsid, disown or the trailing &, with run_in_background: true."

export const LAUNCHED = "This starts an app or a service outside the sandbox, where Kriya can't confine or stop it, so it did not run. Do without it, or ask the person to start it themselves. To look at a page of this project, use the browser tools."

export const KEPT = "A job that outlives the session is the person's to start, stop or forget (kriya jobs, in their own terminal). Tell them the command; in this session, use run_in_background: true."
/** Whether a command starts, stops or forgets a kept job (src/kept-jobs.js): never the agent's */
export const keepsJob = (command) => /\bkriya(?:\.js)?\b[^|;&\n]*\bjobs["']?\s+["']?(?:start|stop|forget)\b|\bkept-job-runner\b/.test(String(command ?? "").replace(/\\\n/g, " "))

/**
 * Whether a command hands something to the system to start (LaunchServices, launchd, systemd, a desktop opener): that runs
 * outside DSH's shell sandbox. The container engine is the exception: the devenv guidance has the agent start it itself
 * (owner, 2026-12-03). shortcut: reads the command as written, not one inside another shell's quotes; the wall
 * itself would be DSH's profile refusing `lsopen`.
 */
export function launches(command) {
  const code = String(command ?? "").replace(/<<-?\s*(["']?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, " ").replace(/\\./g, "").replace(/'[^']*'|"[^"]*"/g, "S").replace(/(^|\s)#.*$/gm, "$1")
  const rest = code.replace(/\b(?:open\s+(?:-g\s+)?-a\s+(?:Docker|OrbStack)|systemctl\s+(?:--user\s+)?start\s+docker(?:\.service|-desktop)?)(?=\s*(?:$|[;&|)}\n\d>]))/g, "true")
  return /(?:^|[;&|({\n!]|\b(?:then|do|else|exec|command)\s)\s*(?:\w+=\S*\s+)*(?:\/usr\/bin\/|\/bin\/)?(?:(?:open|osascript|xdg-open|systemd-run)(?=\s+[^\s=(]|\s*$)|launchctl\s+(?:start|load|submit|bootstrap|kickstart|asuser)\b|systemctl\s+(?:--user\s+)?(?:re)?start\b|gio\s+open\b)/.test(rest)
}

/** Whether a command leaves a process behind: nohup, setsid or disown as a command, or one lone command sent away with & */
export function detaches(command) {
  const code = String(command ?? "").replace(/\\./g, "").replace(/'[^']*'|"[^"]*"/g, "S").replace(/(^|\s)#.*$/gm, "$1")
  if (/(^|[;&|(\n]|&&|\|\|)\s*(?:nohup|setsid|disown)\b/.test(code)) return true
  const body = code.replace(/\d?>&\d?|&>>?/g, " ").trimEnd()
  return /[^&]&$/.test(body)
}
