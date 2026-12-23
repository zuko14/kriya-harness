import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { signature } from "./failure.js"
import { kriyaHome } from "./paths.js"
import { projectRoot } from "./skill-switches.js"

// Kriya loop v2, R_{n+1} = R_n ⊕ rule(fail) (KRIYA_LOOP_V2.md): the same
// failure (command, class, first named line) seen twice becomes a proposed
// rule. Code writes the proposal from a fixed template; it reaches the
// agent only after the person confirms it (`kriya rules confirm`), and may
// be reworded then. Kept in ~/.kriya/rules/, never in the project, so the
// agent can't write a "confirmed" rule with its file tools and Read only
// stays read-only.

export const SEEN_TWICE = 2
const KEEP_SEEN = 200
export const RULE = 300
export const PROMPT_LIMIT = 2000

export class RulesError extends Error {}

const fileFor = (root) => join(kriyaHome(), "rules", `${createHash("sha256").update(root).digest("hex").slice(0, 16)}.json`)

function load(root) {
  try {
    const value = JSON.parse(readFileSync(fileFor(root), "utf8"))
    if (value && Array.isArray(value.proposed) && Array.isArray(value.confirmed)) return { seen: {}, dismissed: [], ...value }
  } catch {
    // None yet
  }
  return { version: 1, root, seen: {}, proposed: [], confirmed: [], dismissed: [] }
}

function store(root, value) {
  const file = fileFor(root)
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

const ADVICE = {
  syntax: "Code in this project has failed to parse; re-read each edited file for syntax before finishing a step.",
  type: "Check types, names and call signatures against their definitions before finishing a step.",
  assertion: "Read the failing test's expectation before changing code, and fix the code, not the test.",
  "tests changed": "Never change existing tests or the check's configuration to make the check pass; fix the code.",
  environment: "The check needs something the machine lacks; stop and tell the person instead of retrying.",
  timeout: "The check has timed out; keep changes small and look for loops that never end.",
  unknown: "Read the check's whole output before changing code.",
}

/** The proposed rule's text: a fixed sentence for the class, and the evidence */
export function ruleText(command, failure) {
  const line = signature(command, failure).split("\0")[2]
  return `${ADVICE[failure.kind] ?? ADVICE.unknown} (\`${command}\` failed twice this way${line ? `: ${line}` : ""})`.slice(0, RULE)
}

/**
 * Notes one failed check. On the SEEN_TWICE-th time a signature is seen, a
 * rule is proposed, once (not again after it's confirmed or dismissed).
 * @returns {undefined | { text: string }} the new proposal, if this made one
 */
export function noteFailure(root, command, failure, now = () => new Date()) {
  const key = projectRoot(root)
  const value = load(key)
  const sig = signature(command, failure)
  const count = (value.seen[sig]?.count ?? 0) + 1
  value.seen[sig] = { count, at: now().toISOString() }
  const entries = Object.entries(value.seen)
  if (entries.length > KEEP_SEEN) value.seen = Object.fromEntries(entries.sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, KEEP_SEEN))
  const known = [...value.proposed, ...value.confirmed].some((r) => r.sig === sig) || value.dismissed.includes(sig)
  let made
  if (count >= SEEN_TWICE && !known) {
    made = { sig, kind: failure.kind, text: ruleText(command, failure), at: now().toISOString() }
    value.proposed.push(made)
  }
  store(key, value)
  return made && { text: made.text }
}

/** The project's proposed and confirmed rules */
export function listRules(cwd) {
  const { proposed, confirmed } = load(projectRoot(cwd))
  return { proposed: proposed.map((r) => r.text), confirmed: confirmed.map((r) => r.text) }
}

function pick(value, n) {
  const at = Number(n) - 1
  if (!Number.isInteger(at) || at < 0 || at >= value.proposed.length) throw new RulesError(`There's no proposed rule ${n}; kriya rules lists them.`)
  return at
}

/**
 * The person confirms proposal n (CLI or the Memory page; no tool calls this), optionally in their own
 * words. Rules v2 (HX13): `scope` "personal" keeps it for every project (~/.kriya/rules/personal.json)
 */
export function confirmRule(cwd, n, text, now = () => new Date(), scope = "project") {
  if (scope !== "project" && scope !== "personal") throw new RulesError("A rule's scope is project or personal.")
  const root = projectRoot(cwd)
  const value = load(root)
  const at = pick(value, n)
  const [rule] = value.proposed.splice(at, 1)
  const words = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : ""
  if (words.length > RULE) throw new RulesError(`A rule is at most ${RULE} characters.`)
  const kept = { ...rule, text: words || rule.text, confirmedAt: now().toISOString() }
  if (scope === "personal") {
    const mine = loadPersonal()
    mine.confirmed.push({ ...kept, scope: "personal" })
    storePersonal(mine)
  } else value.confirmed.push(kept)
  store(root, value)
  return words || rule.text
}

/** Rules from a project pack the person accepted (src/pack.js); one that is confirmed already isn't added twice. No tool calls this */
export function adoptRules(cwd, texts, now = () => new Date()) {
  const root = projectRoot(cwd)
  const value = load(root)
  const at = now().toISOString()
  const fresh = texts.filter((text) => !value.confirmed.some((r) => r.text === text))
  value.confirmed.push(...fresh.map((text) => ({ sig: `pack\0${text}`, kind: "unknown", from: "pack", text, at, confirmedAt: at })))
  if (fresh.length) store(root, value)
  return fresh
}

/** The person dismisses proposal n: that failure is never proposed again */
export function dismissRule(cwd, n) {
  const root = projectRoot(cwd)
  const value = load(root)
  const [rule] = value.proposed.splice(pick(value, n), 1)
  value.dismissed.push(rule.sig)
  store(root, value)
  return rule.text
}

/** The person removes confirmed rule n */
export function forgetRule(cwd, n) {
  const root = projectRoot(cwd)
  const value = load(root)
  const at = Number(n) - 1
  if (!Number.isInteger(at) || at < 0 || at >= value.confirmed.length) throw new RulesError(`There's no confirmed rule ${n}; kriya rules lists them.`)
  const [rule] = value.confirmed.splice(at, 1)
  value.dismissed.push(rule.sig)
  store(root, value)
  return rule.text
}

/** The confirmed rules as prompt lines, newest kept when they don't all fit */
export function confirmedRules(cwd, env = process.env) {
  // Rules v2 (HX13): at most 12, relevant first, fixed for the session (the process)
  if (env.KRIYA_RULES2 === "on") return promptRules(cwd)
  const lines = []
  let size = 0
  for (const { text } of load(projectRoot(cwd)).confirmed.toReversed()) {
    if (size + text.length > PROMPT_LIMIT) break
    lines.unshift(`- ${text}`)
    size += text.length
  }
  return lines
}

// Rules v2 (Harness 3.0 HX13; Kriya-Tavi docs/kriya-harness/upgrade_3.0/LEARNING_AND_MEMORY.md §3), still
// proposal-only: a failure followed in the same session by a verified fix proposes the fix that passed;
// the person confirms it for the project or for every project; at most 12 confirmed rules reach a prompt
// (those matching the project's recent failure classes, then the newest), fixed for the session; one
// unused for 60 days is listed for review, never deleted. Behind KRIYA_RULES2; off, v1 exactly.
export const MAX_PROMPT_RULES = 12
export const REVIEW_DAYS = 60
const RECENT_DAYS = 30

const personalFile = () => join(kriyaHome(), "rules", "personal.json")
function loadPersonal() {
  try {
    const value = JSON.parse(readFileSync(personalFile(), "utf8"))
    if (Array.isArray(value?.confirmed)) return value
  } catch {}
  return { version: 2, confirmed: [] }
}
function storePersonal(value) {
  const file = personalFile()
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

/** The fixed text of a rule learned from a fix */
export function fixText({ command, kind, step, files = [] }) {
  const where = files.length ? ` (${files.slice(0, 5).join(", ")})` : ""
  return `When \`${command}\` fails (${kind ?? "unknown"}), the fix that passed was: ${step}${where}`.slice(0, RULE)
}

/**
 * Reads a session's ledger (src/verify.js progress): each step that failed and then passed proposes
 * its fix, once per (command, class, step). @returns {{ text: string }[]} the new proposals
 */
export function proposeFromProgress(root, progress, now = () => new Date()) {
  const key = projectRoot(root)
  const value = load(key)
  const made = []
  const failed = new Map()
  for (const run of progress?.runs ?? []) {
    if (run.status === "fail") failed.set(run.step, run)
    else if (run.status === "pass" && failed.has(run.step)) {
      const f = failed.get(run.step)
      failed.delete(run.step)
      const sig = `fix\0${f.command}\0${f.kind ?? "unknown"}\0${run.step}`
      if ([...value.proposed, ...value.confirmed].some((r) => r.sig === sig) || value.dismissed.includes(sig)) continue
      const rule = { sig, kind: f.kind ?? "unknown", from: "fix", text: fixText({ command: f.command, kind: f.kind, step: run.step, files: run.touched ?? [] }), at: now().toISOString() }
      value.proposed.push(rule)
      made.push({ text: rule.text })
    }
  }
  if (made.length) store(key, value)
  return made
}

/** The failure classes this project has seen recently (from the seen signatures) */
function recentKinds(value, now) {
  const since = now.getTime() - RECENT_DAYS * 86_400_000
  return new Set(Object.entries(value.seen ?? {}).filter(([, v]) => Date.parse(v.at) >= since).map(([sig]) => sig.split("\0")[1]))
}

const chosen = new Map()
/** The v2 prompt lines: ≤ 12, relevant first then newest; computed once per project in this process */
export function promptRules(cwd, now = () => new Date()) {
  const root = projectRoot(cwd)
  if (chosen.has(root)) return chosen.get(root)
  const value = load(root)
  const kinds = recentKinds(value, now())
  const all = [...value.confirmed, ...loadPersonal().confirmed]
  const ranked = all
    .map((r, i) => ({ r, i, hit: kinds.has(r.kind) ? 1 : 0, at: Date.parse(r.confirmedAt ?? r.at ?? 0) || 0 }))
    .sort((a, b) => b.hit - a.hit || b.at - a.at || b.i - a.i)
    .slice(0, MAX_PROMPT_RULES)
  const lines = ranked.map(({ r }) => `- ${r.text}`)
  // Used: they reached a prompt (for the 60-day review)
  const stamp = now().toISOString()
  let touched = false
  for (const { r } of ranked) if (r.scope !== "personal" && value.confirmed.includes(r)) ((r.usedAt = stamp), (touched = true))
  if (touched) store(root, value)
  const mine = loadPersonal()
  let personalTouched = false
  for (const p of mine.confirmed) if (ranked.some(({ r }) => r.sig === p.sig && r.scope === "personal")) ((p.usedAt = stamp), (personalTouched = true))
  if (personalTouched) storePersonal(mine)
  chosen.set(root, lines)
  if (chosen.size > 200) chosen.delete(chosen.keys().next().value)
  return lines
}

/** Confirmed rules unused for 60 days: listed for the person to review; nothing is deleted */
export function reviewRules(cwd, now = () => new Date()) {
  const since = now().getTime() - REVIEW_DAYS * 86_400_000
  const old = (r) => (Date.parse(r.usedAt ?? r.confirmedAt ?? r.at ?? 0) || 0) < since
  return [...load(projectRoot(cwd)).confirmed.filter(old).map((r) => ({ text: r.text, scope: "project" })), ...loadPersonal().confirmed.filter(old).map((r) => ({ text: r.text, scope: "personal" }))]
}

/** The personal rules (every project) */
export const personalRules = () => loadPersonal().confirmed.map((r) => r.text)
