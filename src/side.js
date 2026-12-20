import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"
import { redact } from "./runrecord.js"

// Side questions and the Side tab (Harness 3.0 HX6, HXD-06; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/AGENTS_AND_PARALLELISM.md §1–2). Pure parts:
// the side thread store, the masks, the prompt and where "Send to main" goes.
// A side answer lives only in ~/.kriya/side/<session>.jsonl and the Side tab:
// it never enters the main session's history, never counts as evidence, and
// reaches the main agent only when the person sends it as their own message.

export const READ_TOOLS = Object.freeze(["read", "grep", "glob", "code_outline"])
export const READ_STEPS = 6
export const READ_MS = 60_000
export const ZERO_MS = 120_000
export const TURN_CAP = 20
export const LOG_MAX = 5 * 1024 * 1024
export const QUESTION_CHARS = 4000
export const ANSWER_CHARS = 20_000
// Earlier side turns carried into a follow-up's prompt (each side message is a fresh fork)
export const CARRY_TURNS = 6

export class SideError extends Error {}

const sessionKey = (id) => {
  const key = String(id ?? "")
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(key)) throw new SideError("Which session?")
  return key
}
export const sideDir = (home = kriyaHome()) => join(home, "side")
export const sideFile = (session, home = kriyaHome()) => join(sideDir(home), `${sessionKey(session)}.jsonl`)

/** Appends one entry; past LOG_MAX the file moves to .1.jsonl (replacing the older one) first */
export function appendSide(session, entry, home = kriyaHome()) {
  const file = sideFile(session, home)
  mkdirSync(sideDir(home), { recursive: true, mode: 0o700 })
  const text = `${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`
  let size = 0
  try {
    size = statSync(file).size
  } catch {}
  if (size && size + Buffer.byteLength(text) > LOG_MAX) renameSync(file, file.replace(/\.jsonl$/, ".1.jsonl"))
  appendFileSync(file, text, { mode: 0o600 })
}

/** Every entry of a session's current side log (oldest first); none when missing or broken lines */
export function readSide(session, home = kriyaHome()) {
  let text = ""
  try {
    text = readFileSync(sideFile(session, home), "utf8")
  } catch {
    return []
  }
  return text.split("\n").flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : []
    } catch {
      return []
    }
  })
}

/** The current thread: entries after the last `thread` marker, with its turn count and token total */
export function sideThread(session, home = kriyaHome()) {
  const all = readSide(session, home)
  const from = all.findLastIndex((e) => e.kind === "thread") + 1
  const entries = all.slice(from).filter((e) => e.kind === "question" || e.kind === "answer" || e.kind === "error" || e.kind === "refresh")
  const turns = entries.filter((e) => e.kind === "question").length
  const tokens = entries.reduce((n, e) => n + (Number.isSafeInteger(e.tokens) ? e.tokens : 0), 0)
  const refreshed = entries.findLast((e) => e.kind === "refresh")?.t ?? null
  return { entries, turns, tokens, full: turns >= TURN_CAP, refreshed }
}

export const newThread = (session, home = kriyaHome()) => appendSide(session, { kind: "thread" }, home)

/** A question the person may ask now, trimmed; throws a SideError the person can act on */
export function checkQuestion(question, thread) {
  const text = String(question ?? "").trim()
  if (!text) throw new SideError("Ask a question after /btw, e.g. /btw what does withUser do?")
  if (text.length > QUESTION_CHARS) throw new SideError(`A side question is at most ${QUESTION_CHARS} characters.`)
  if (thread?.full) throw new SideError(`This side thread has ${TURN_CAP} turns. Start a new side thread.`)
  return text
}

/** The tools a side child must not see: all of them, or all but the read tools with the person's toggle */
export const sideDeny = (names, read = false) => names.filter((n) => !(read && READ_TOOLS.includes(n)))

/** What the side child is asked: the digest, earlier side turns (as data) and the question */
export function sidePrompt({ digest, question, thread = [], read = false }) {
  const earlier = thread.filter((e) => e.kind === "question" || e.kind === "answer").slice(-CARRY_TURNS * 2)
  return [
    "You are answering a side question about this session. The main agent keeps working and never sees this exchange.",
    read ? `You may read files with ${READ_TOOLS.join(", ")} (at most ${READ_STEPS} steps); you change nothing.` : "You have no tools: answer from the conversation so far and the digest below.",
    "Answer briefly and plainly. Say when you don't know.",
    "",
    digest,
    ...(earlier.length ? ["", "Earlier in this side thread:", ...earlier.map((e) => `${e.kind === "question" ? "Q" : "A"}: ${String(e.text).slice(0, 1200)}`)] : []),
    "",
    `Side question: ${question}`,
  ].join("\n")
}

/** How "Send to main" delivers the person's text: queued for the next turn, or steered into a running one */
export const sendMode = (running, env = process.env) => (running && env.KRIYA_STEER === "on" ? "steer" : "queue")

const settingsFile = (home = kriyaHome()) => join(sideDir(home), "settings.json")

/** Settings → Side: the side model (a model id the picker offers), none = the session's own */
export function sideSettings(home = kriyaHome()) {
  try {
    const value = JSON.parse(readFileSync(settingsFile(home), "utf8"))
    return { model: typeof value?.model === "string" && value.model.length <= 120 ? value.model : null }
  } catch {
    return { model: null }
  }
}

/** The model ids a side model may be: the picker's (from the launcher, never the browser) */
export const offeredModels = (env = process.env) =>
  [...new Set([...(env.KRIYA_ALLOWED_TIERS ?? "").split(","), ...(env.KRIYA_OWN_MODEL_IDS ?? "").split(","), ...(env.KRIYA_LOCAL_MODEL_ID ? [env.KRIYA_LOCAL_MODEL_ID] : [])].filter((m) => m && m !== "none"))]

/**
 * The side picker's models, as the main chat's picker shows them: DSH's catalog of the kriya provider
 * (the same list and names, own and local models included). Without it, the launcher's ids, named from
 * KRIYA_MODEL_NAMES. Never from the browser.
 * @returns {Promise<{ id: string, name: string }[]>}
 */
export async function pickerModels(llm, env = process.env) {
  try {
    const listed = await llm?.listModels("kriya")
    if (Array.isArray(listed) && listed.length) return listed.map((m) => ({ id: String(m.id), name: String(m.name || m.id).slice(0, 120) }))
  } catch {
    // The launcher's list below
  }
  let names = {}
  try {
    names = JSON.parse(env.KRIYA_MODEL_NAMES || "{}") ?? {}
  } catch {
    names = {}
  }
  return offeredModels(env).map((id) => ({ id, name: typeof names[id] === "string" && names[id] ? names[id].slice(0, 120) : id }))
}

/** @param {{ home?: string, env?: NodeJS.ProcessEnv, offered?: string[] }} [options] offered: the ids the picker shows (default: the launcher's) */
export function saveSideModel(model, { home = kriyaHome(), env = process.env, offered = offeredModels(env) } = {}) {
  if (model !== null && !offered.includes(model)) throw new SideError("That model isn't one Kriya offers here.")
  mkdirSync(sideDir(home), { recursive: true, mode: 0o700 })
  writeFileSync(settingsFile(home), `${JSON.stringify({ model })}\n`, { mode: 0o600 })
  return { model }
}

/** A side answer as stored: redacted, capped */
export const storedAnswer = (text) => redact(String(text ?? "")).slice(0, ANSWER_CHARS)
