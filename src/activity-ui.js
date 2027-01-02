import { sessionStops, stopNotice } from "./continue.js"
import { redact, recordedPath } from "./runrecord.js"

// Pure state, redaction, grouping and formatting for the Kriya Harness live step
// checklist and collapsible activity bar (switch `activity-ui`, KRIYA_ACTIVITY_UI).
// Zero DSH imports: plugins/activity-ui/index.js wires DSH events into the store
// and tests drive every function directly.
//
// Invariants:
// - Every step `pass` / `verified` / `fail` / `blocked` / `skipped` state comes
//   strictly from the code-recorded progress ledger (or unverified `todo/write`
//   fallback, never marked verified). Never from model prose.
// - All labels, summaries and failure excerpts pass through secret redaction,
//   ANSI stripping, control-char cleanup and length caps.
// - All per-session structures are bounded and cleared on session disposal.

export const MAX_SESSIONS = 100
export const MAX_ACTIVITIES = 80
export const MAX_SUBAGENTS = 24
export const MAX_LABEL_CHARS = 96
export const MAX_DETAIL_CHARS = 240
export const MAX_FAILURE_CHARS = 180
export const MAX_TODOS = 40
export const MAX_ATTEMPTS = 4
export const ACTIVE_TURN_RE = /^\d+$/
export const SHOW_RAW_STORAGE_KEY = "kriya.activity-ui.showRaw"

/**
 * Parse the persisted "Show raw steps" preference safely.
 * Defaults to false (quiet mode hides duplicate active-turn process rows).
 */
export function parseShowRaw(value) {
  return value === "1" || value === "true"
}

/**
 * Determine which chat turn (string integer) is currently active and safe to quiet.
 * Returns null when idle or when the last rendered turn is already closed (e.g.
 * during the brief pending-submission gap before a new turn's durable row mounts),
 * so completed historical turns never flicker hidden.
 */
export function detectActiveTurn({ hasRunning, turns = [], closedTurns = new Set() } = {}) {
  if (!hasRunning) return null
  let lastTurn = null
  for (let i = turns.length - 1; i >= 0; i--) {
    const raw = turns[i]
    const value = raw === null || raw === undefined ? "" : String(raw)
    if (ACTIVE_TURN_RE.test(value)) {
      lastTurn = value
      break
    }
  }
  if (lastTurn === null) return null
  if (closedTurns instanceof Set ? closedTurns.has(lastTurn) : Array.isArray(closedTurns) && closedTurns.includes(lastTurn)) {
    return null
  }
  return lastTurn
}

/**
 * Decide whether a flow row inside the active running turn should be collapsed to
 * zero in-flow height ("hide"), kept as a wrapper while hiding only safe duplicate
 * children ("hide-inner"), or left completely visible ("keep").
 *
 * Protected interactive/terminal rows (ask_user_question, errors, retries, user
 * prompts, steering, assistant responses, commands) are never hidden.
 */
export function classifyProcessRow({ turn = null, activeTurn = null, isRunningIndicator = false, isStepProcess = false, flowKind = "", groupPart = "", hasProtected = false } = {}) {
  if (isRunningIndicator) return "hide"
  if (activeTurn === null || activeTurn === "") return "keep"
  const turnKey = turn === null || turn === undefined ? "" : String(turn)
  if (turnKey !== String(activeTurn)) return "keep"
  if (isStepProcess) return hasProtected ? "hide-inner" : "hide"
  if (flowKind === "assistant-step" && groupPart === "reasoning") return "hide"
  if (flowKind === "tool-call" && !hasProtected) return "hide"
  return "keep"
}

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi
const EXTRA_SECRET_RE = /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|DSN|WEBHOOK)[A-Z0-9_]*\s*=\s*)("[^"]*"|'[^']*'|\S+)/g
const HOME_PATH_RE = /(?:\/(?:Users|home)\/[^/\s"'`]+|[A-Za-z]:\\Users\\[^\\\s"'`]+)/g
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g

/** A model server's error as a sentence: `500: {"message":"busy"}` → `busy (500)`; any other text as it is */
export function turnError(text) {
  const [, status, body] = /^(\d{3}):?\s*(\{[\s\S]*\})\s*$/.exec(String(text ?? "")) ?? []
  try {
    const { error, message } = JSON.parse(body)
    const said = error?.message ?? message ?? error
    return typeof said === "string" && said ? `${said} (${status})` : text
  } catch {
    return text
  }
}

/** Strip ANSI escapes, control chars, private-key blocks, home paths and secrets, then truncate cleanly. */
export function safeSummary(text, limit = MAX_DETAIL_CHARS) {
  const cleaned = String(text ?? "")
    .replace(ANSI_RE, "")
    .replace(CTRL_RE, " ")
    .replace(PRIVATE_KEY_RE, "***")
    .replace(EXTRA_SECRET_RE, "$1***")
    .replace(HOME_PATH_RE, "~")
  const redacted = redact(cleaned).replace(/\s+/g, " ").trim()
  if (!redacted) return ""
  return redacted.length > limit ? `${redacted.slice(0, Math.max(1, limit - 1)).trimEnd()}…` : redacted
}

/** Fallback check-failure summary if loop's summarizeCheckFailure isn't supplied. */
export function fallbackSummarizeFailure(output, limit = MAX_FAILURE_CHARS) {
  const raw = String(output ?? "").replace(ANSI_RE, "")
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^>?\s*\d+\s*\|/.test(l) && !/^\^+$/.test(l) && !/^at\s+/.test(l))
  if (!lines.length) return ""
  const preferred = lines.filter((l) => /^(?:[✖✗✕×]|FAIL\b|AssertionError|TypeError|SyntaxError|Error:|error\s+TS\d+|not ok\b|Expected|Received|ENOENT|EACCES|Cannot\b)|\b(?:failed|failing|assertion|timed out|exception)\b/i.test(l))
  return safeSummary((preferred.length ? preferred : [lines.at(-1)]).slice(0, 2).join(" | "), limit)
}

/** Format elapsed milliseconds as `0s`, `9s`, `1m 04s`, `3m 56s`, `1h 02m`. */
export function formatDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "0s"
  const totalSec = Math.floor(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const totalMin = Math.floor(totalSec / 60)
  if (totalMin < 60) return `${totalMin}m ${String(totalSec % 60).padStart(2, "0")}s`
  const hours = Math.floor(totalMin / 60)
  return `${hours}h ${String(totalMin % 60).padStart(2, "0")}m`
}

/** Format token counts compactly (`842 tok`, `22.1K tok`, `1.2M tok`); null when absent/zero. */
export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null
  if (n < 1000) return `${Math.round(n)} tok`
  if (n < 1_000_000) {
    const k = Math.round(n / 100) / 10
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K tok`
  }
  const m = Math.round(n / 100_000) / 10
  return `${Number.isInteger(m) ? m : m.toFixed(1)}M tok`
}

const READ_TOOLS = new Set(["read", "read_file", "view_file", "cat", "list_dir", "ls", "api_lookup", "api_changes", "api_version"])
const SEARCH_TOOLS = new Set(["grep", "glob", "search", "find", "code_outline", "code_impact", "web_search", "web_fetch", "tool_search"])
const EDIT_TOOLS = new Set(["edit", "write", "multi_edit", "apply_patch", "edit_file", "write_file", "delete_file"])
const SHELL_TOOLS = new Set(["bash", "pwsh", "run_code", "workflow", "shell"])
const VERIFY_TOOLS = new Set(["kriya_verify", "release_check"])
const PLAN_TOOLS = new Set(["kriya_plan", "kriya_milestones", "todo_write"])
const STEP_TOOLS = new Set(["kriya_step"])
const AGENT_TOOLS = new Set(["kriya_agent", "kriya_swarm", "subagent", "subagent_spawn", "subagent_fork", "agent"])

const PATH_KEYS = ["file_path", "path", "filePath", "target", "file"]

function parseArgs(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw
  if (typeof raw === "string" && raw.length <= 32_000) {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

function shortPath(cwd, rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return ""
  const safe = cwd ? recordedPath(cwd, rawPath.trim()) : rawPath.trim().split(/[\\/]/).filter(Boolean).slice(-2).join("/")
  if (!safe) return ""
  return safe === "<outside the project>" ? safe : safeSummary(safe, 64)
}

function commandPreview(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return ""
  const first = cmd.split(/\r?\n/)[0].split("<<")[0].trim()
  return safeSummary(first, 52)
}

/** Map a tool name + raw arguments into a redacted, human-readable activity descriptor. */
export function describeTool(toolName, rawArgs, cwd) {
  const name = String(toolName ?? "tool")
  const args = parseArgs(rawArgs)
  const rel = PATH_KEYS.map((k) => args[k]).find((v) => typeof v === "string" && v.trim())
  const pathText = rel ? shortPath(cwd, rel) : ""

  if (READ_TOOLS.has(name)) {
    return {
      category: "Read",
      activeLabel: pathText ? `Reading ${pathText}` : "Reading files",
      doneLabel: pathText ? `Read ${pathText}` : "Read files",
      detail: pathText || safeSummary(args.query ?? args.package ?? "", MAX_DETAIL_CHARS),
    }
  }
  if (SEARCH_TOOLS.has(name)) {
    const query = safeSummary(args.pattern ?? args.query ?? args.glob ?? "", 48)
    return {
      category: "Search",
      activeLabel: query ? `Searching ${query}` : pathText ? `Searching ${pathText}` : "Searching workspace",
      doneLabel: query ? `Searched ${query}` : pathText ? `Searched ${pathText}` : "Searched workspace",
      detail: query || pathText,
    }
  }
  if (EDIT_TOOLS.has(name)) {
    return {
      category: "Edit",
      activeLabel: pathText ? `Editing ${pathText}` : "Editing files",
      doneLabel: pathText ? `Edited ${pathText}` : "Edited files",
      detail: pathText,
    }
  }
  if (SHELL_TOOLS.has(name)) {
    const desc = typeof args.description === "string" && args.description.trim() ? safeSummary(args.description, 60) : commandPreview(args.command ?? args.cmd ?? "")
    return {
      category: "Shell",
      activeLabel: desc ? `Running ${desc}` : "Running command",
      doneLabel: desc ? `Ran ${desc}` : "Ran command",
      detail: desc,
    }
  }
  if (VERIFY_TOOLS.has(name)) {
    const step = typeof args.step === "string" && args.step.trim() ? safeSummary(args.step, 48) : ""
    return {
      category: "Verify",
      activeLabel: step ? `Checking · ${step}` : "Running check",
      doneLabel: step ? `Checked · ${step}` : "Ran check",
      detail: step,
    }
  }
  if (PLAN_TOOLS.has(name)) {
    return {
      category: "Plan",
      activeLabel: "Updating plan",
      doneLabel: "Updated plan",
      detail: typeof args.goal === "string" ? safeSummary(args.goal, 120) : "",
    }
  }
  if (STEP_TOOLS.has(name)) {
    const n = Number.isInteger(Number(args.step)) ? Number(args.step) : null
    return {
      category: "Step",
      activeLabel: n ? `Working on step ${n}` : "Working on step",
      doneLabel: n ? `Finished step ${n}` : "Finished step",
      detail: n ? `Step ${n}` : "",
    }
  }
  if (name === "kriya_swarm") {
    const n = Array.isArray(args.parts) ? args.parts.length : 0
    return { category: "Agent", activeLabel: n ? `Building ${n} parts` : "Building parts", doneLabel: n ? `Built ${n} parts` : "Built parts", detail: n ? safeSummary(args.parts.map((p) => p?.title).filter(Boolean).join(", "), MAX_DETAIL_CHARS) : "" }
  }
  if (AGENT_TOOLS.has(name)) {
    const who = safeSummary(args.name ?? args.agent ?? args.role ?? "", 32)
    return {
      category: "Agent",
      activeLabel: who ? `Running subagent · ${who}` : "Running subagent",
      doneLabel: who ? `Subagent finished · ${who}` : "Subagent finished",
      detail: who,
    }
  }
  const cleanName = safeSummary(name.replace(/[_-]+/g, " "), 36) || "tool"
  return {
    category: "Tool",
    activeLabel: `Running ${cleanName}`,
    doneLabel: `Ran ${cleanName}`,
    detail: pathText,
  }
}

/**
 * Group adjacent compatible completed activities (e.g. burst of Read or Search calls)
 * while preserving chronological order, running rows, errors, and Think/Verify boundaries.
 */
export function groupActivities(items) {
  const out = []
  for (const item of items) {
    if (!item || typeof item !== "object") continue
    const prev = out.at(-1)
    const canMerge =
      prev &&
      prev.status === "done" &&
      item.status === "done" &&
      prev.category === item.category &&
      ["Read", "Search", "Edit"].includes(item.category) &&
      (prev.turn ?? null) === (item.turn ?? null) &&
      (prev.details?.length ?? 1) < 12

    if (canMerge) {
      const nextCount = prev.count + 1
      const entryLabel = item.detail || item.label
      if (!prev.details) prev.details = [prev.detail || prev.label].filter(Boolean)
      if (entryLabel && !prev.details.includes(entryLabel)) prev.details.push(entryLabel)
      prev.count = nextCount
      prev.durationMs = (prev.durationMs ?? 0) + (item.durationMs ?? 0)
      prev.endedAt = item.endedAt ?? prev.endedAt
      const noun = item.category === "Read" ? "Read" : item.category === "Search" ? "Searched" : "Edited"
      prev.label = `${noun} ${nextCount} ${item.category === "Search" ? "queries" : "files"}`
      prev.detail = prev.details.join(", ")
      continue
    }
    out.push({
      id: item.id,
      category: item.category,
      label: item.label,
      detail: item.detail || "",
      details: item.detail ? [item.detail] : undefined,
      status: item.status,
      count: 1,
      durationMs: typeof item.durationMs === "number" && Number.isFinite(item.durationMs) ? Math.max(0, Math.round(item.durationMs)) : null,
      startedAt: item.startedAt,
      endedAt: item.endedAt ?? null,
      ...(item.turn !== undefined && { turn: item.turn }),
      ...(item.errorSummary && { errorSummary: item.errorSummary }),
    })
  }
  return out
}

/**
 * Derive honest, code-backed checklist rows.
 * - When `planRows` (from `planStatus`, i.e., verified ledger) is non-empty,
 *   `verified: true` is set ONLY when matching `progressRuns` actually contains `status === "pass"`.
 * - When no plan exists, `todoFallback` (from `todo/write`) is rendered honestly
 *   with `verified: false` and `status: "done"` (never green verified `pass`).
 */
export function deriveSteps({ planRows, plan, progressRuns = [], todoFallback = [], running, summarize = fallbackSummarizeFailure, labelForStep } = {}) {
  const runs = Array.isArray(progressRuns) ? progressRuns : []
  if (Array.isArray(planRows) && planRows.length > 0) {
    const firstOpen = planRows.find((r) => !["pass", "blocked", "skipped", "built"].includes(r.status))
    return planRows.map((row, idx) => {
      const label = labelForStep && plan ? labelForStep(plan, row.n) : `${row.n} ${row.title}`
      const stepRuns = runs.filter((r) => r && r.step === label)
      const hasPass = stepRuns.some((r) => r.status === "pass")
      const lastFail = [...stepRuns].reverse().find((r) => r.status === "fail" || r.status === "blocked")
      const durationSum = stepRuns.reduce((sum, r) => sum + (typeof r.durationMs === "number" && Number.isFinite(r.durationMs) ? r.durationMs : 0), 0)
      const ledgerStatus = row.status
      let status = "pending"
      if (ledgerStatus === "pass" && hasPass) status = "pass"
      else if (ledgerStatus === "pass") status = "built"
      else if (ledgerStatus === "blocked") status = "blocked"
      else if (ledgerStatus === "fail") status = "fail"
      else if (ledgerStatus === "skipped") status = "skipped"
      else if (ledgerStatus === "built") status = "built"
      else if (running && row.building) status = "in_progress"
      else if (running && row === firstOpen) status = "in_progress"
      else status = "pending"

      const isFailed = status === "fail" || status === "blocked"
      const failText = isFailed ? safeSummary(summarize(lastFail?.excerpt || lastFail?.kind || "Check failed", MAX_FAILURE_CHARS), MAX_FAILURE_CHARS) : ""
      return {
        n: row.n ?? idx + 1,
        title: safeSummary(row.title || `Step ${idx + 1}`, MAX_LABEL_CHARS),
        status,
        verified: status === "pass" && hasPass,
        attempts: Number.isInteger(row.attempts) ? row.attempts : 0,
        maxAttempts: MAX_ATTEMPTS,
        ...(durationSum > 0 && { durationMs: Math.round(durationSum) }),
        ...(row.building && {
          building: {
            attempt: row.building.attempt ?? (row.attempts || 0) + 1,
            steps: row.building.steps ?? 0,
            startedAt: row.building.startedAt ?? null,
            ...(row.building.last && { last: safeSummary(row.building.last, 40) }),
          },
        }),
        ...(isFailed && {
          failureSummary: failText || "Check failed",
          ...(Number.isInteger(lastFail?.exitCode) && { exitCode: lastFail.exitCode }),
          ...(lastFail?.timedOut && { timedOut: true }),
          ...(lastFail?.kind && { failureKind: safeSummary(lastFail.kind, 48) }),
        }),
        source: "plan",
      }
    })
  }

  if (Array.isArray(todoFallback) && todoFallback.length > 0) {
    return todoFallback
      .filter((t) => t && typeof t.content === "string" && t.content.trim())
      .slice(0, MAX_TODOS)
      .map((t, idx) => ({
        n: idx + 1,
        title: safeSummary(t.content, MAX_LABEL_CHARS),
        status: t.status === "completed" ? "done" : running !== false && t.status === "in_progress" ? "in_progress" : "pending",
        verified: false,
        attempts: 0,
        maxAttempts: MAX_ATTEMPTS,
        source: "todos",
      }))
  }

  return []
}

/** Sanitize a `todo/write` payload into bounded, redacted rows. */
export function sanitizeTodos(todos) {
  if (!Array.isArray(todos)) return []
  return todos
    .filter((t) => t && typeof t.content === "string" && t.content.trim())
    .slice(0, MAX_TODOS)
    .map((t) => ({
      content: safeSummary(t.content, MAX_LABEL_CHARS),
      status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending",
    }))
}

/** Compute compact telemetry; cacheHitPct is null unless reported by the provider. */
export function telemetrySummary(state) {
  const toolCount = Number.isInteger(state?.toolCount) ? state.toolCount : 0
  const input = Number.isFinite(state?.tokensIn) ? Math.max(0, state.tokensIn) : 0
  const output = Number.isFinite(state?.tokensOut) ? Math.max(0, state.tokensOut) : 0
  const total = input + output
  const failed = state?.failedCount ?? (state?.activities ?? []).filter((a) => a.status === "error" && a.turn === state.turn).length
  const cacheReported = Boolean(state?.cacheReported) && state?.cacheInput > 0
  const cacheHitPct = cacheReported ? Math.round((state.cacheRead / state.cacheInput) * 1000) / 10 : null
  return {
    tools: Math.max(toolCount, state?.resultCount ?? 0),
    ...(failed && { failed }),
    totalTokens: total,
    leadTokens: total - (state?.helperTokens ?? 0),
    leadLabel: formatTokens(total - (state?.helperTokens ?? 0)),
    tokensLabel: formatTokens(total),
    cacheHitPct,
  }
}

// A swarm part's state (src/swarm.js) as the Activity bar shows it
const PART_STATUS = { running: "running", retrying: "running", ready: "running", waiting: "queued", applied: "done", "no change": "done" }

/** Build the UI snapshot for one session. */
export function buildActivitySnapshot(sessionId, state, { planRows, plan, progressRuns = [], verdict, todoFallback, pendingInteraction, summarize, labelForStep, swarm, now = Date.now() } = {}) {
  const s = state ?? emptyState(now)
  const running = Boolean(s.running)
  const todos = Array.isArray(todoFallback) && todoFallback.length ? sanitizeTodos(todoFallback) : s.todos ?? []
  const steps = deriveSteps({ planRows, plan, progressRuns, todoFallback: todos, running, summarize, labelForStep })
  const stepCounts = {
    total: steps.length,
    done: steps.filter((x) => x.status === "pass" || x.status === "done").length,
    verified: steps.filter((x) => x.verified).length,
    active: steps.filter((x) => x.status === "in_progress").length,
    failed: steps.filter((x) => x.status === "fail").length,
    blocked: steps.filter((x) => x.status === "blocked").length,
    skipped: steps.filter((x) => x.status === "skipped").length,
    pending: steps.filter((x) => x.status === "pending" || x.status === "built").length,
  }

  const activities = groupActivities(s.activities ?? [])
  if (!running) for (const item of activities) {
    if (item.status === "running") item.status = "stopped"
  }
  const latestActive = [...activities].reverse().find((a) => a.status === "running")
  const latestAny = activities.at(-1)
  const subagents = [...(s.subagents?.values?.() ?? [])].slice(-MAX_SUBAGENTS).map((sub) => ({
    id: sub.id,
    label: sub.label,
    status: sub.status,
    elapsedMs: Math.max(0, (sub.endedAt ?? now) - sub.startedAt),
    ...(sub.last && { last: sub.last }),
  }))
  // This turn's swarm parts, beside its subagents
  const parts = swarm && swarm.at >= (s.turnStartedAt ?? 0) ? swarm.parts : []
  parts.forEach((p, i) =>
    subagents.push({
      id: `part-${i + 1}`,
      part: true,
      label: safeSummary(p.title, 40) || `Part ${i + 1}`,
      status: PART_STATUS[p.status] ?? "error",
      word: p.status === "ready" ? "checked" : p.status,
      elapsedMs: p.startedAt ? Math.max(0, (p.endedAt ?? now) - p.startedAt) : 0,
    }),
  )

  // How the turn ended decides, not its last tool call: agents often recover from one that failed
  const stoppedByError = !running && (s.endReason ? s.endReason === "error" : latestAny?.status === "error")

  let attention = null
  if (pendingInteraction?.kind) {
    const isQuestion = String(pendingInteraction.kind).toLowerCase().includes("question")
    attention = { kind: isQuestion ? "question" : "approval", text: "Needs you" }
  } else if (stepCounts.blocked > 0) {
    const b = steps.find((x) => x.status === "blocked")
    attention = { kind: "blocked", text: "Blocked", detail: b?.failureSummary || `Step ${b?.n ?? ""} blocked` }
  } else if (stepCounts.failed > 0) {
    const f = steps.find((x) => x.status === "fail")
    attention = { kind: "failed", text: "Failed", detail: f?.failureSummary || `Step ${f?.n ?? ""} failed` }
  } else if (stoppedByError) {
    attention = { kind: "failed", text: "Failed", detail: s.endError || latestAny?.errorSummary || latestAny?.label || "The turn stopped with an error." }
  }

  let status = "idle"
  if (attention?.kind === "approval" || attention?.kind === "question") status = "needs_you"
  else if (running) status = "running"
  else if (stepCounts.blocked > 0) status = "blocked"
  else if (stepCounts.failed > 0 || stoppedByError) status = "failed"
  else if (s.resultCount || activities.length > 0 || steps.length > 0) status = "done"

  const startedAt = s.turnStartedAt ?? s.startedAt ?? null
  const endedAt = running ? null : (s.turnEndedAt ?? null)
  // Opened again after a restart, a session at rest has no turn to time: no clock, never one that keeps running
  const elapsedMs = startedAt && (running || endedAt) ? Math.max(0, (endedAt ?? now) - startedAt) : 0

  let label = ""
  if (status === "needs_you") {
    label = attention.kind === "question" ? "Waiting for your answer" : "Waiting for your approval"
  } else if (running) {
    if (latestActive) label = latestActive.label
    else if (s.thinking) label = "Thinking"
    else if (steps.find((x) => x.status === "in_progress")) label = `Working on step ${steps.find((x) => x.status === "in_progress").n}`
    else label = "Working"
  } else if (status === "blocked") {
    const b = steps.find((x) => x.status === "blocked")
    label = b ? `Blocked · step ${b.n}` : "Blocked"
  } else if (status === "failed") {
    const f = steps.find((x) => x.status === "fail")
    label = f ? `Failed · step ${f.n}` : "Stopped with error"
  } else if (status === "done") {
    const noun = steps[0]?.source === "plan" ? "steps" : "to-dos"
    const stopped = ["aborted", "blocked", "stopped"].includes(s.endReason)
    const landed = parts.filter((p) => p.status === "applied").length
    if (!stepCounts.total) label = stopped ? "Stopped" : landed < parts.length ? `Finished · ${landed} of ${parts.length} parts applied` : "Done"
    else if (stepCounts.done === stepCounts.total) label = `Done · ${stepCounts.done} of ${stepCounts.total} ${noun}`
    else if (stepCounts.done === 0) label = `${stopped ? "Stopped" : "Planned"} · ${stepCounts.total} ${noun} to do`
    else label = `${stopped ? "Stopped" : "Paused"} · ${stepCounts.done} of ${stepCounts.total} ${noun} done`
  }

  const truncated = !running && s.endReason === "max-tokens"
  if (truncated && status !== "needs_you") {
    status = "blocked"
    label = "Answer cut off"
  }
  const notice = truncated ? "Generation stopped at max-tokens. Check any partial changes before continuing in a smaller step." : !running && s.stopReason ? stopNotice(s.stopReason, steps) : undefined
  const hasContent = Boolean(notice || s.resultCount) || steps.length > 0 || activities.length > 0 || running || Boolean(attention) || subagents.length > 0
  return {
    sessionId,
    status,
    running,
    label,
    ...(notice && { stopNotice: notice }),
    turn: s.turn ?? 0,
    startedAt,
    endedAt,
    elapsedMs,
    elapsedLabel: formatDuration(elapsedMs),
    attention,
    steps,
    stepCounts,
    verdict: verdict?.status ? { status: verdict.status, ...(verdict.stale && { stale: true }), ...(verdict.starter && { starter: verdict.starter }), ...(verdict.approved && { approved: verdict.approved }) } : null,
    activities,
    subagents,
    telemetry: telemetrySummary(s),
    hasContent,
  }
}

function countFailure(s, key) {
  if (key && s.failedCalls.has(key)) return
  s.failedCount++
  if (key) s.failedCalls.add(key)
  if (s.failedCalls.size > 1024) s.failedCalls.delete(s.failedCalls.values().next().value)
}

function emptyState(now) {
  return {
    leadId: null,
    cwd: null,
    running: false,
    thinking: false,
    turn: 0,
    startedAt: now,
    turnStartedAt: null,
    turnEndedAt: null,
    endReason: null,
    endError: "",
    toolCount: 0,
    resultCount: 0,
    resultIds: new Set(),
    helperTokens: 0,
    failedCount: 0,
    failedCalls: new Set(),
    tokensIn: 0,
    tokensOut: 0,
    cacheRead: 0,
    cacheInput: 0,
    cacheReported: false,
    seq: 0,
    activities: [],
    openTools: new Map(),
    activeThinkId: null,
    todos: [],
    subagents: new Map(),
  }
}

function touchLru(map, key, value, max) {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) map.delete(map.keys().next().value)
}

function pushActivity(state, entry) {
  state.activities.push(entry)
  if (state.activities.length > MAX_ACTIVITIES) state.activities.splice(0, state.activities.length - MAX_ACTIVITIES)
}

/**
 * Bounded per-session activity tracker driven by DSH events.
 * Observe-only: never mutates requests, prompts, tool results or approvals.
 */
export function createActivityStore({
  cwdOf = () => undefined,
  ownerOf = () => undefined,
  planOf = () => undefined,
  progressOf = () => ({ runs: [] }),
  verdictOf = async () => undefined,
  swarmOf = () => undefined,
  summarize = fallbackSummarizeFailure,
  labelForStep,
  recordEngine = () => {},
  env = process.env,
  now = Date.now,
} = {}) {
  const sessions = new Map()
  const told = new Set()
  // A subagent's own session id → its lead's: its usage counts there, never as an entry of its own
  const leadOfChild = new Map()
  let disposed = false

  const getOrCreate = (sessionId, cwd) => {
    if (disposed || !sessionId || typeof sessionId !== "string") return null
    let s = sessions.get(sessionId)
    if (!s) {
      s = emptyState(now())
      if (cwd) s.cwd = cwd
      touchLru(sessions, sessionId, s, MAX_SESSIONS)
    } else {
      if (cwd) s.cwd = cwd
      touchLru(sessions, sessionId, s, MAX_SESSIONS)
    }
    return s
  }

  const findLeadSession = (agent) => {
    const id = agent?.session?.id
    if (typeof id === "string" && !agent?.session?.header?.delegationDepth) return id
    const parentSession = agent?.session?.header?.parentSession
    if (typeof parentSession === "string" && sessions.has(parentSession)) return parentSession
    for (const [sid, s] of sessions) {
      if (s.leadId && ownerOf(agent?.id, s.leadId)) return sid
    }
    return undefined
  }

  return {
    sessions,
    created({ agent } = {}) {
      if (disposed || !agent) return
      const isChild = Boolean(agent.session?.header?.delegationDepth)
      const sid = findLeadSession(agent)
      if (!sid) return
      const cwd = agent.session?.header?.cwd ?? cwdOf(sid)
      const s = getOrCreate(sid, cwd)
      if (!s) return
      if (!isChild) {
        s.leadId = String(agent.id ?? "")
        if (cwd && !told.has(sid) && env.KRIYA_RUN_RECORD === "on") {
          told.add(sid)
          if (told.size > MAX_SESSIONS * 2) told.delete(told.values().next().value)
          recordEngine(cwd, sid)
        }
        return
      }
      const childSession = agent.session?.id
      if (typeof childSession === "string" && childSession !== sid) touchLru(leadOfChild, childSession, sid, MAX_SESSIONS * 4)
      const childId = String(agent.id ?? "")
      if (!childId) return
      const label = safeSummary(agent.label ?? agent.session?.header?.title ?? "Subagent", 40) || "Subagent"
      touchLru(s.subagents, childId, { id: childId, label, status: "running", startedAt: now(), endedAt: null, last: "" }, MAX_SUBAGENTS)
    },
    status({ agent, status } = {}) {
      if (disposed || !agent) return
      const isChild = Boolean(agent.session?.header?.delegationDepth)
      const sid = findLeadSession(agent)
      if (!sid) return
      const s = sessions.get(sid)
      if (!s) return
      const t = now()
      if (isChild) {
        const sub = s.subagents.get(String(agent.id ?? ""))
        if (sub) {
          sub.status = status === "idle" ? "done" : status === "error" ? "error" : "running"
          if (status === "idle" || status === "error") sub.endedAt = t
        }
        return
      }
      const nextRunning = !["idle", "blocked", "stopped", "error"].includes(status)
      if (nextRunning && !s.running) {
        s.running = true
        if (!s.turnStartedAt || s.turnEndedAt) {
          s.turnStartedAt = t
          s.turnEndedAt = null
        }
      } else if (!nextRunning && s.running) {
        s.running = false
        s.thinking = false
        s.activeThinkId = null
        s.turnEndedAt = t
        for (const a of s.activities) {
          if (a.status === "running") {
            a.status = "stopped"
            a.endedAt = t
            a.durationMs = Math.max(0, t - a.startedAt)
          }
        }
        s.openTools.clear()
      }
    },
    assistantStream({ agent, frame } = {}) {
      if (disposed || !agent || agent.session?.header?.delegationDepth) return
      const sid = agent.session?.id
      if (typeof sid !== "string") return
      const s = getOrCreate(sid, agent.session?.header?.cwd)
      if (!s) return
      const t = now()
      if (frame?.type === "start") {
        if (!s.running) {
          s.running = true
          s.turnStartedAt = s.turnStartedAt && !s.turnEndedAt ? s.turnStartedAt : t
          s.turnEndedAt = null
        }
        return
      }
      if (frame?.type === "chunk" && frame.chunk?.type === "reasoning-delta") {
        s.thinking = true
        if (!s.activeThinkId) {
          const id = `think-${++s.seq}`
          s.activeThinkId = id
          pushActivity(s, {
            id,
            category: "Think",
            label: "Thinking",
            detail: "",
            status: "running",
            startedAt: t,
            endedAt: null,
            durationMs: null,
            turn: s.turn,
          })
        }
        return
      }
      if ((frame?.type === "chunk" && frame.chunk?.type === "text-delta") || frame?.type === "end") {
        if (s.activeThinkId) {
          const entry = s.activities.find((a) => a.id === s.activeThinkId)
          if (entry && entry.status === "running") {
            entry.status = "done"
            entry.endedAt = t
            entry.durationMs = Math.max(0, t - entry.startedAt)
            entry.label = "Thought"
          }
          s.activeThinkId = null
        }
        if (frame?.type === "end") s.thinking = false
      }
    },
    preExecute(exec) {
      if (disposed || !exec?.agent) return
      const isChild = Boolean(exec.agent.session?.header?.delegationDepth)
      const sid = findLeadSession(exec.agent)
      if (!sid) return
      const cwd = exec.agent.session?.header?.cwd ?? cwdOf(sid)
      const s = getOrCreate(sid, cwd)
      if (!s) return
      const t = now()
      const desc = describeTool(exec.name, exec.arguments, cwd)
      if (isChild) {
        const sub = s.subagents.get(String(exec.agent.id ?? ""))
        if (sub) sub.last = desc.activeLabel
        if (exec.name === "kriya_verify" && sub) sub.status = "verifying"
        return
      }
      s.running = true
      if (!s.turnStartedAt || s.turnEndedAt) {
        s.turnStartedAt = t
        s.turnEndedAt = null
      }
      // Close any open thinking block before the tool starts
      if (s.activeThinkId) {
        const th = s.activities.find((a) => a.id === s.activeThinkId)
        if (th && th.status === "running") {
          th.status = "done"
          th.endedAt = t
          th.durationMs = Math.max(0, t - th.startedAt)
          th.label = "Thought"
        }
        s.activeThinkId = null
      }
      s.thinking = false
      s.toolCount += 1
      const callKey = String(exec.callId ?? `${exec.name}-${++s.seq}`)
      const entry = {
        id: `tool-${++s.seq}`,
        callKey,
        toolName: String(exec.name ?? ""),
        category: desc.category,
        label: desc.activeLabel,
        doneLabel: desc.doneLabel,
        detail: desc.detail,
        status: "running",
        startedAt: t,
        endedAt: null,
        durationMs: null,
        turn: s.turn,
      }
      s.openTools.set(callKey, entry)
      if (s.openTools.size > MAX_ACTIVITIES) s.openTools.delete(s.openTools.keys().next().value)
      pushActivity(s, entry)
    },
    toolResult(exec, result) {
      if (disposed || !exec?.agent) return
      const isChild = Boolean(exec.agent.session?.header?.delegationDepth)
      const sid = findLeadSession(exec.agent)
      if (!sid) return
      const s = sessions.get(sid)
      if (!s) return
      const t = now()
      if (isChild) {
        const sub = s.subagents.get(String(exec.agent.id ?? ""))
        if (sub && sub.status === "verifying") sub.status = "running"
        return
      }
      const callKey = exec.callId !== undefined ? String(exec.callId) : undefined
      let entry = callKey ? s.openTools.get(callKey) : undefined
      if (callKey) s.openTools.delete(callKey)
      if (!entry) entry = [...s.activities].reverse().find((a) => a.status === "running" && a.toolName === String(exec.name ?? ""))
      const value = result?.value && typeof result.value === "object" ? result.value : {}
      const failed = result?.isError === true || value.status === "fail" || value.status === "blocked"
      if (failed && (entry || callKey)) countFailure(s, callKey)
      if (!entry) return
      entry.status = failed ? "error" : "done"
      entry.endedAt = t
      entry.durationMs = Math.max(0, t - entry.startedAt)
      entry.label = failed ? `${entry.label} failed` : entry.doneLabel || entry.label
      if (failed) {
        const rawErr = result?.error?.message || value.output || value.failure || value.status || "Failed"
        entry.errorSummary = safeSummary(summarize(rawErr, MAX_FAILURE_CHARS) || rawErr, MAX_FAILURE_CHARS)
      }
      delete entry.doneLabel
      delete entry.callKey
    },
    usage(sessionId, usage, cwd) {
      if (disposed || !sessionId || !usage || typeof usage !== "object") return
      const lead = leadOfChild.get(String(sessionId))
      const s = lead ? sessions.get(lead) : getOrCreate(String(sessionId), cwd)
      if (!s) return
      const n = (v) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0)
      const input = n(usage.inputTokens) + n(usage.cacheReadTokens) + n(usage.cacheWriteTokens)
      if (lead) s.helperTokens += input + n(usage.outputTokens)
      s.tokensIn += input
      s.tokensOut += n(usage.outputTokens)
      if (Object.hasOwn(usage, "cacheReadTokens")) {
        s.cacheReported = true
        s.cacheRead += n(usage.cacheReadTokens)
        s.cacheInput += input
      }
    },
    sessionEvent(session, event) {
      if (disposed || !session?.id || !event) return
      if (session.header?.delegationDepth) return
      const sid = String(session.id)
      const s = getOrCreate(sid, session.header?.cwd)
      if (!s) return
      if (event.type === "tool/result") {
        const id = event.data?.message?.toolCallId ?? event.data?.toolCallId
        if (id != null && s.resultIds.has(String(id))) return
        if (id != null) s.resultIds.add(String(id))
        s.resultCount++
        if (!event.data?.message?.isError) return
        const key = event.data.message.toolCallId
        if (key != null) countFailure(s, String(key))
      } else if (event.type === "todo/write") {
        s.todos = sanitizeTodos(event.data?.todos)
      } else if (event.type === "turn/start") {
        s.stopReason = undefined
        s.resultIds.clear()
        s.failedCalls.clear()
        s.failedCount = s.toolCount = s.resultCount = 0
        s.turn = Number.isInteger(event.data?.turn) ? event.data.turn : s.turn + 1
        s.turnStartedAt = typeof event.time === "number" ? event.time : now()
        s.turnEndedAt = null
        s.endReason = null
        s.endError = ""
        s.running = true
      } else if (event.type === "turn/end") {
        s.turnEndedAt = typeof event.time === "number" ? event.time : now()
        s.running = false
        s.thinking = false
        s.activeThinkId = null
        s.endReason = event.data?.reason?.kind ?? null
        s.openTools.clear()
        s.stopReason = sessionStops.get(session)
        sessionStops.delete(session)
        s.endError = s.endReason === "error" ? safeSummary(turnError(event.data.reason.error?.message), MAX_FAILURE_CHARS) : ""
      }
    },
    disposed(session) {
      const sid = typeof session === "string" ? session : session?.id
      if (!sid) return
      sessions.delete(String(sid))
      told.delete(String(sid))
      leadOfChild.delete(String(sid))
    },
    async snapshot(sessionId, { cwd: knownCwd, pendingInteraction } = {}) {
      const s = sessions.get(sessionId)
      const cwd = knownCwd ?? s?.cwd ?? cwdOf(sessionId)
      if (!cwd && !s) return null
      const progress = cwd ? (safeCall(() => progressOf(cwd, sessionId)) ?? { runs: [] }) : { runs: [] }
      const planRows = cwd ? safeCall(() => planOf(cwd, sessionId)) : undefined
      const v = cwd && progress.runs?.length ? await verdictOf(cwd, sessionId).catch(() => undefined) : undefined
      return buildActivitySnapshot(sessionId, s, {
        planRows,
        plan: progress.plan,
        progressRuns: progress.runs ?? [],
        verdict: v,
        pendingInteraction,
        summarize,
        labelForStep,
        swarm: swarmOf(sessionId),
        now: now(),
      })
    },
    dispose() {
      disposed = true
      sessions.clear()
      told.clear()
    },
  }
}

function safeCall(fn) {
  try {
    return fn()
  } catch {
    return undefined
  }
}
