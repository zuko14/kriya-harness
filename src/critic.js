import { Ajv2020 } from "ajv/dist/2020.js"
import { createHash } from "node:crypto"

import { SECRET_RULES } from "./gates/detectors.js"

// Harness 2.0 W6, the critic (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// ARCHITECTURE.md §4, WD-13). After a step passes every hard gate, a fresh,
// read-only child on the head level judges the work against the role's
// judgement items (taste code can't measure). It answers with JSON defects
// only. It never decides pass, fail or done: a major defect earns one polish
// attempt, which the loop keeps only if every check and gate still passes.

export const MAX_DEFECTS = 12
export const CRITIC_MS = 90_000

// Bound activation as well as completion. Disposal need not resolve result.
export async function boundedReview(start, ms = CRITIC_MS) {
  let active, timer, expired = false
  const dispose = () => Promise.resolve().then(() => active?.dispose()).catch(() => {})
  const answer = async () => {
    active = await start()
    if (expired) { dispose(); return }
    return active.result
  }
  try {
    return await Promise.race([answer(), new Promise(resolve => {
      timer = setTimeout(() => {
        expired = true
        if (active) dispose()
        resolve(undefined)
      }, ms)
    })])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

export const incompleteDiff = text => /more characters not shown|more files? changed; read them|diff unavailable or truncated/.test(text)
// The change itself, in the critic's prompt, so it judges the work instead of spending its time
// reading files: hunks only, secrets replaced by a hash, at most DIFF_CHARS in all
export const DIFF_CHARS = 9000
const FILE_DIFF_CHARS = 3000
const MIN_PIECE = 500

// Every role's reviewer also audits these, whatever the cartridge's own items say
export const ROOT_CAUSE_STANDARDS = Object.freeze([
  "root-cause: The change fixes the cause, not a symptom; no special case that only makes this check pass (major)",
  "no-silent-failure: No swallowed error, empty catch, ignored promise or default that hides a failure (major)",
  "no-fake-path: No hard-coded, mocked or stubbed result left on a production path; no test-only branch in shipped code (major)",
  "edge-cases: Empty, null, boundary, concurrent and error inputs behave; the tests cover at least one of them (major)",
  "callers-intact: Every caller and contract of a changed function or type still holds (major)",
  "tests-honest: No test was weakened, skipped or rewritten to match wrong output (major)",
])

const SCHEMA = {
  type: "object",
  required: ["defects"],
  additionalProperties: false,
  properties: {
    defects: {
      type: "array",
      maxItems: MAX_DEFECTS,
      items: {
        type: "object",
        required: ["severity", "where", "fix"],
        additionalProperties: false,
        properties: {
          id: { type: "string", maxLength: 60 },
          severity: { enum: ["major", "minor"] },
          where: { type: "string", minLength: 1, maxLength: 200 },
          fix: { type: "string", minLength: 1, maxLength: 300 },
        },
      },
    },
  },
}
const validate = new Ajv2020({ strict: false, allErrors: false }).compile(SCHEMA)

const SECRET_ASSIGN = /\b\w*(secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key)\w*["']?\s*[:=]\s*["']?([^"'\s]{12,})["']?/i
const ENV_FILE = /(^|\/)(\.env(\.[\w.-]+)?|\.envrc|[\w.-]+\.env)$/
const KEY_FILE = /\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i
// To the end of the text when the end line isn't in the diff: too much hidden beats a key shown
const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]*:)([^\s/@]+)(?=@)/gi
const hashOf = (value) => createHash("sha256").update(value).digest("hex").slice(0, 10)
const hidden = (value) => `[redacted sha256:${hashOf(value)}]`

/**
 * One diff line with every secret replaced by `[redacted sha256:…]`: the known key shapes
 * G-SECRETS knows, any `secret=`/`token:`-style assignment, and the values of this process's
 * own secret-named environment variables. The value itself never reaches the prompt.
 */
export function redactLine(line, env = process.env) {
  let out = String(line)
  for (const [, re] of SECRET_RULES) out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`), hidden)
  out = out.replace(URL_PASSWORD, (_m, head, value) => `${head}${hidden(value)}`)
  // The last place the value stands: it can be part of the name before it too
  out = out.replace(new RegExp(SECRET_ASSIGN.source, "gi"), (m, _k, value) => {
    const at = m.lastIndexOf(value)
    return value.startsWith("[redacted") ? m : `${m.slice(0, at)}${hidden(value)}${m.slice(at + value.length)}`
  })
  for (const [name, value] of Object.entries(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name) && typeof value === "string" && value.length >= 12) out = out.split(value).join(hidden(value))
  return out
}

/** Any text of several lines, redacted as a diff is */
export const redactText = (text, env = process.env) => String(text).replace(KEY_BLOCK, hidden).split("\n").map((l) => redactLine(l, env)).join("\n")

/** A text as a quoted block it can't end itself: the fence is longer than any run of backticks in it */
export function fenced(text, lang = "") {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)))
  return [`${fence}${lang}`, text, fence]
}

export const ANSWER_RULE = `Answer with JSON only, no other text: {"defects":[{"id":"<standard id>","severity":"major"|"minor","where":"<file:line or screen>","fix":"<one sentence>"}]}, at most ${MAX_DEFECTS}. Use major only for what a principal would block the step for, and name the line. No defects: {"defects":[]}.`

/**
 * The change as the critic sees it: each file's unified diff, secrets redacted, an environment
 * file never shown, each file cut to FILE_DIFF_CHARS and the whole to `limit`.
 * @param {Array<{ path: string, diff: string }>} files
 */
export function diffExcerpt(files, limit = DIFF_CHARS, env = process.env) {
  const parts = []
  let used = 0
  let left = 0
  for (const { path, diff } of files) {
    const kind = /\.(example|sample|template)$/.test(path) ? null : ENV_FILE.test(path) ? "an environment file" : KEY_FILE.test(path) ? "a key file" : null
    const body = kind ? `--- ${path}: ${kind}; its contents aren't shown` : redactText(diff, env).trim()
    if (!body) continue
    // Cut to the room left, so one large change is shown in part rather than not at all
    const room = Math.min(FILE_DIFF_CHARS, limit - used)
    if (body.length > room && room < MIN_PIECE) {
      left++
      continue
    }
    const piece = body.length > room ? `${body.slice(0, room)}\n… (${path}: ${body.length - room} more characters not shown)` : body
    parts.push(piece)
    used += piece.length + 1
  }
  if (left) parts.push(`… (${left} more file${left === 1 ? "" : "s"} changed; read them if they matter)`)
  return parts.join("\n")
}

/** What the critic is told: the role's judgement items, the step, what changed (with the diff) and what the gates noted. */
export function critiquePrompt({ role, judgement = [], plan, n, changed = [], notes = [], diff = "", advisory = false }) {
  const step = plan?.steps?.[n - 1]
  return [
    `You are reviewing one finished step as the best ${role ?? "engineer"} you know would. You can read files; you change nothing and run nothing.`,
    "Every automatic check already passed. Judge only what they can't: the standards below. Read a file only when the diff below doesn't show enough.",
    ...(advisory ? ["This step used its last attempt, so nothing will be changed now: your findings are recorded for the person as advice."] : []),
    "",
    ...(plan ? [`Goal of the task: ${plan.goal}`] : []),
    ...(step ? [`The step: ${n}. ${step.title}`, `It is done when: ${step.doneWhen}`] : []),
    ...(changed.length ? ["", `Files the work changed: ${changed.slice(0, 40).join(", ")}`] : []),
    ...(diff ? ["", "The change (unified diff; secrets are replaced by a hash):", ...fenced(diff, "diff")] : []),
    ...(notes.length ? ["", "What the checks noted (warnings, not failures):", ...notes.slice(0, 12).map((x) => `- ${x}`)] : []),
    "",
    "Standards for this role:",
    ...(judgement.length ? judgement.map((j) => `- ${j.id ? `${j.id}: ` : ""}${j.ask} (${j.severity})`) : ["- The result is what a person asking for it would be proud to ship."]),
    "",
    "Standards for every step:",
    ...ROOT_CAUSE_STANDARDS.map((x) => `- ${x}`),
    "",
    ANSWER_RULE,
  ].join("\n")
}

const MAX_ANSWER = 40_000

/** The critic's defects from its answer, or undefined when no part of it is exactly the schema: that review didn't happen */
export function readDefects(text) {
  const s = String(text ?? "").slice(-MAX_ANSWER)
  for (const from of s.matchAll(/\{\s*"defects"/g))
    for (const to of s.slice(from.index).matchAll(/\]\s*\}/g))
      try {
        const value = JSON.parse(s.slice(from.index, from.index + to.index + to[0].length))
        if (validate(value)) return value.defects
        break
      } catch {
        // A "]}" inside a sentence: the object ends further on
      }
  return undefined
}

/** The critic's defects from its answer; anything that isn't exactly the schema counts as none. */
export const parseDefects = (text) => readDefects(text) ?? []

const count = (defects, severity) => (defects ?? []).filter((d) => d.severity === severity).length

/** One review as the progress file keeps it: a reviewer that gave no usable answer is `unavailable`, never a clean review */
export const reviewEntry = (step, defects, extra = {}) => ({ step, major: count(defects, "major"), minor: count(defects, "minor"), ...(!defects && { unavailable: true }), ...extra })

/** Explore's takes, best first: fewest major defects, then fewest at all; one the reviewer didn't judge comes after those it did */
export const takesInOrder = (takes) =>
  [...takes]
    .sort((a, b) => Number(!a.defects) - Number(!b.defects) || count(a.defects, "major") - count(b.defects, "major") || (a.defects?.length ?? 0) - (b.defects?.length ?? 0) || a.v - b.v)
    .map((t) => t.v)

/** The lines a polish builder gets about the defects. */
export function polishSection(defects) {
  return [
    "",
    "This step already passes every check. A reviewer judged it against this role's standards and found these major defects:",
    ...defects.map((d) => `- ${d.where}: ${d.fix}${d.id ? ` (${d.id})` : ""}`),
    "Fix them without changing behaviour the checks cover. The harness keeps your change only if every check and gate still passes; otherwise it puts the files back as they were.",
  ]
}
