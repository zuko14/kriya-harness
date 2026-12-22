// The live digest (Harness 3.0 HX6, Kriya-Tavi docs/kriya-harness/upgrade_3.0/AGENTS_AND_PARALLELISM.md §1):
// where a session stands right now, built by code from the records the harness already keeps (the
// work mode, the plan's steps and their verdicts, the last tool calls, the last kriya_verify). A side
// question's fork child needs it because it sees only the parent's completed turns, never the one in
// flight (dsh-subagent-fork-in-process "Seed boundary"). Never file contents, never model text.

export const DIGEST_CHARS = 2000
export const DIGEST_CALLS = 10

const line = (value, max = 160) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max)

/**
 * @param {{ mode?: string, steps?: { n: number, title: string, status: string, attempts?: number }[], calls?: { name: string, path?: string, exit?: number, ok?: boolean, bytes?: number }[], verdict?: { status: string, command?: string } | null }} state
 * @returns {string} at most DIGEST_CHARS characters
 */
export function buildDigest({ mode, steps = [], calls = [], verdict = null } = {}) {
  const out = ["Where the main session stands (built by Kriya from its records, not the agent's words):"]
  if (mode) out.push(`Mode: ${line(mode, 40)}.`)
  if (steps.length) {
    out.push("Plan:")
    for (const s of steps.slice(0, 12)) out.push(`  ${s.n}. ${line(s.title, 90)}: ${line(s.status, 20)}${s.attempts ? ` (${s.attempts} run${s.attempts === 1 ? "" : "s"})` : ""}`)
    if (steps.length > 12) out.push(`  … ${steps.length - 12} more step(s)`)
  } else out.push("Plan: none recorded.")
  const recent = calls.slice(-DIGEST_CALLS)
  if (recent.length) {
    out.push(`Last ${recent.length} tool call(s):`)
    for (const c of recent) {
      const end = Number.isInteger(c.exit) ? `exit ${c.exit}` : c.ok === false ? "failed" : "ok"
      out.push(`  ${line(c.name, 40)}${c.path ? ` ${line(c.path, 80)}` : ""} → ${end}${Number.isInteger(c.bytes) ? `, ${c.bytes} B` : ""}`)
    }
  } else out.push("No tool calls yet.")
  out.push(verdict ? `Last check: ${line(verdict.status, 20)}${verdict.command ? ` (\`${line(verdict.command, 80)}\`)` : ""}.` : "Last check: none run.")
  let text = out.join("\n")
  // Cut from the middle of the tool list first would lose order; a plain cut at the cap keeps the head, which matters most
  if (text.length > DIGEST_CHARS) text = `${text.slice(0, DIGEST_CHARS - 2)} …`
  return text
}

// The structured digest at compaction (HX11, switch context-engine; PERFORMANCE_ENGINE §3.4): the
// person's constraints quoted word for word from their own messages (sentences with must, never,
// always, don't, do not, only…; at most 20), and after a compaction the plan ledger with verdicts,
// the files touched and the last failing check, all from Kriya's records. Built by code; it lives
// in a late system section, which compaction never condenses, so a summary that drops a constraint
// can't lose it (PT-CTX-01).

export const MAX_CONSTRAINTS = 20
export const MAX_CONSTRAINT_CHARS = 300
const CONSTRAINT = /\b(must|mustn'?t|never|always|don'?t|do not|only|should not|shouldn'?t|no more than|at most|at least)\b/i

/** The person's constraint sentences, verbatim, first seen first, without repeats */
export function constraintsOf(texts) {
  const out = []
  for (const text of texts)
    for (const line of String(text ?? "").split(/\n+/))
      for (const sentence of line.split(/(?<=[.!?])\s+/)) {
        const s = sentence.trim()
        const kept = s.slice(0, MAX_CONSTRAINT_CHARS)
        if (s && CONSTRAINT.test(s) && !out.includes(kept)) out.push(kept)
      }
  // Over the cap, the middle goes: the first ones frame the task, the newest refine it
  return out.length > MAX_CONSTRAINTS ? [...out.slice(0, 5), ...out.slice(5 - MAX_CONSTRAINTS)] : out
}

/**
 * @param {{ constraints?: string[], compacted?: boolean, steps?: { n: number, title: string, status: string }[], files?: string[], failing?: { command?: string, step?: string } | null }} state
 * @returns {string} empty when there is nothing to keep
 */
export function compactionDigest({ constraints = [], compacted = false, steps = [], files = [], failing = null } = {}) {
  const out = []
  if (constraints.length) out.push("The person's constraints, quoted from their own messages. They hold whatever any summary of the conversation says:", ...constraints.map((c) => `- ${c}`))
  if (compacted) {
    out.push("", "The conversation was condensed. Where the work stands, from Kriya's records (not the agent's words):")
    out.push(steps.length ? `Plan: ${steps.slice(0, 20).map((s) => `${s.n}. ${line(s.title, 80)} (${line(s.status, 20)})`).join("; ")}` : "Plan: none recorded.")
    if (files.length) out.push(`Files touched: ${files.slice(-30).map((f) => line(f, 120)).join(", ")}`)
    out.push(failing ? `Last failing check: ${failing.step ? `step ${line(failing.step, 60)}, ` : ""}\`${line(failing.command ?? "the confirmed check", 100)}\`.` : "Last failing check: none.")
  }
  return out.join("\n").trim()
}
