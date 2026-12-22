// Mission Control (Harness 3.0 HX9, Kriya-Tavi docs/kriya-harness/upgrade_3.0/AGENTS_AND_PARALLELISM.md §6,
// UX_SPEC §6): one board of sessions across every project open in Kriya Harness, an attention queue
// (approvals and questions, oldest first), new tasks in a project, and a cap on how many run at once
// (default 3, 1–6; a local model counts as one slot for every session using it). Pure: the plugin
// feeds it DSH's events and reads; it holds no state shared between sessions (HXF-17) and every map
// is bounded.

export const STATES = Object.freeze(["queued", "running", "waiting for approval", "waiting for you", "verified", "failed", "stopped", "idle"])
export const DEFAULT_MAX = 3
export const MAX_SESSIONS_CAP = 6
export const MAX_CARDS = 200
export const MAX_QUEUE = 20
export const PROMPT_CHARS = 8000

export class MissionError extends Error {}

export const clampMax = (n) => (Number.isInteger(n) && n >= 1 && n <= MAX_SESSIONS_CAP ? n : DEFAULT_MAX)

/** A board state from DSH's agent status and the session's last verdict (code-computed, never model text) */
export function stateOf({ status, verdict, waiting, error } = {}) {
  if (waiting === "approval") return "waiting for approval"
  if (waiting === "question") return "waiting for you"
  const s = String(status ?? "")
  if (/approv/i.test(s)) return "waiting for approval"
  if (/question|input|ask/i.test(s)) return "waiting for you"
  if (/abort|cancel|stop/i.test(s)) return "stopped"
  if (s && s !== "idle") return "running"
  if (error) return "failed"
  if (verdict === "pass" || verdict === "verified") return "verified"
  if (verdict === "fail" || verdict === "blocked") return "failed"
  return "idle"
}

/** Whether a session takes a slot: running or waiting on the person counts; idle and done don't */
export const takesSlot = (state) => state === "running" || state === "waiting for approval" || state === "waiting for you"

/**
 * Slots in use: remote sessions one each; every session on the same local model server shares one.
 * @param {{ state: string, local?: string | null }[]} cards
 */
export function slotsUsed(cards) {
  const locals = new Set()
  let remote = 0
  for (const c of cards) {
    if (!takesSlot(c.state)) continue
    if (c.local) locals.add(c.local)
    else remote += 1
  }
  return remote + locals.size
}

/** Whether a new task may start now, or waits in the queue */
export function canStart(cards, max, local = null) {
  if (local && cards.some((c) => takesSlot(c.state) && c.local === local)) return true
  return slotsUsed(cards) < clampMax(max)
}

/** The attention queue: what waits on the person across projects, oldest first */
export const attention = (cards) =>
  cards
    .filter((c) => c.state === "waiting for approval" || c.state === "waiting for you")
    .sort((a, b) => (a.since ?? 0) - (b.since ?? 0))
    .map((c) => ({ session: c.session, project: c.project, kind: c.state === "waiting for approval" ? "approval" : "question", since: c.since }))

/** A new task, checked: a project the registry holds, a mode name, a prompt */
export function checkTask({ workspaceId, mode = "auto", prompt }, projects, modes = []) {
  const project = projects.find((p) => p.id === workspaceId)
  if (!project) throw new MissionError("Pick a project that's open in Kriya Harness.")
  const text = String(prompt ?? "").trim()
  if (!text) throw new MissionError("Write what the task is.")
  if (text.length > PROMPT_CHARS) throw new MissionError(`A task is at most ${PROMPT_CHARS} characters.`)
  const m = String(mode ?? "auto")
  if (m !== "auto" && !modes.includes(m)) throw new MissionError(`"${m}" isn't a mode here.`)
  return { workspaceId: project.id, project: project.title, mode: m, prompt: text }
}

/**
 * The queue of tasks waiting for a slot, in order; each is claimed once by the browser that starts it.
 * @returns {{ add: Function, next: Function, claim: Function, list: Function }}
 */
export function taskQueue({ now = Date.now, max = MAX_QUEUE } = {}) {
  const items = []
  let seq = 0
  return {
    add(task) {
      if (items.length >= max) throw new MissionError(`${max} tasks are already queued; wait for one to start.`)
      const item = { id: `t${++seq}`, ...task, at: now(), claimed: false }
      items.push(item)
      return item
    },
    /** A claimed task that couldn't start, back in the queue with its reason; it waits for the person's Try again */
    putBack(task, error) {
      const item = { id: `t${++seq}`, ...task, at: now(), claimed: false, error: String(error || "It couldn't start.").slice(0, 300) }
      items.push(item)
      return item
    },
    retry(id) {
      const item = items.find((i) => i.id === id)
      if (item) delete item.error
      return Boolean(item)
    },
    /** The first unclaimed task, if a slot is free */
    next: (free) => (free ? items.find((i) => !i.claimed && !i.error) ?? null : null),
    claim(id) {
      const i = items.findIndex((x) => x.id === id && !x.claimed)
      if (i === -1) return null
      return items.splice(i, 1)[0]
    },
    list: () => items.map(({ prompt, ...i }) => ({ ...i, prompt: prompt.slice(0, 120) })),
  }
}

/** The top bar: "Running 2 of 3", the governor's pace, today's tokens */
export function summary(cards, max, governor = null) {
  const running = slotsUsed(cards)
  return {
    running,
    max: clampMax(max),
    text: `Running ${running} of ${clampMax(max)}`,
    pacing: governor && Number.isFinite(governor.rpm) ? `pacing: ${governor.rpm} req/min` : "pacing: off",
    tokens: cards.reduce((n, c) => n + (c.tokens ?? 0), 0),
    attention: attention(cards).length,
  }
}

/** A bounded Map: oldest key out first */
export function remember(map, key, value, cap = MAX_CARDS) {
  map.delete(key)
  map.set(key, value)
  while (map.size > cap) map.delete(map.keys().next().value)
  return value
}

// Insights (Harness 3.0 HX13, LEARNING_AND_MEMORY §5): outcome counts from run records v3, by code. Per
// (mode, model): sessions, delivered (the session's last kriya_verify passed) and average minutes. Counts
// only, never content.
export const MAX_INSIGHTS = 8

/** @param {Array<Array<{ kind: string, t: number, work?: string, model?: string, name?: string, status?: string }>>} sessions */
export function insights(sessions) {
  const groups = new Map()
  for (const events of sessions) {
    const start = events.find((e) => e.kind === "session")
    if (!start || events.length < 2) continue
    const verifies = events.filter((e) => e.kind === "tool" && e.name === "kriya_verify" && typeof e.status === "string")
    if (!verifies.length) continue
    const key = `${start.work ?? "auto"}\0${start.model ?? "?"}`
    const g = groups.get(key) ?? { mode: start.work ?? "auto", model: start.model ?? "?", runs: 0, delivered: 0, ms: 0 }
    g.runs++
    if (verifies.at(-1).status === "pass") g.delivered++
    g.ms += Math.max(0, events.at(-1).t - events[0].t)
    groups.set(key, g)
  }
  return [...groups.values()]
    .sort((a, b) => b.runs - a.runs)
    .slice(0, MAX_INSIGHTS)
    .map(({ ms, ...g }) => ({ ...g, minutes: Math.round(ms / g.runs / 6000) / 10, text: `${g.mode} on ${g.model}: ${g.delivered} of ${g.runs} delivered, about ${Math.max(1, Math.round(ms / g.runs / 60000))} min each` }))
}
