// Cascade's scouts (owner's spec, 2026-12-05; Kriya-Tavi upgrade_2.0/ORCHESTRA.md §8). A real run
// spent over a dollar while a frontier lead made 47 reads before it planned. Here code does the
// looking first, for free: the dossier below is built from git and the files (no model, a few
// hundred milliseconds at most) and given to the head with the request. When it needs more, the
// head asks kriya_scout, which a bounded read-only child answers on the cheapest level (this
// computer's model). Both are facts to plan from, never evidence: only kriya_verify passes a step.

import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { basename, extname, join } from "node:path"

import { contextPack } from "./local-lead.js"
import { importGraph, outlineText } from "./recon.js"
import { confirmedCheck } from "./verify.js"

export const DOSSIER_CHARS = 6000
export const REPORT_CHARS = 3000
export const SCOUT_STEPS = 6
export const SCOUT_MINUTES = 2
export const SCOUT_CALLS = 8
const CANDIDATES = 6
const OUTLINE_SYMBOLS = 12
const GRAPH_FILES = 1500

// Never read, never named: secrets and key material
export const SECRET = /(^|\/)\.env(\.|$)|\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)(id_rsa|id_ed25519)|secret|credential/i
const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "have",
  "make",
  "need",
  "want",
  "should",
  "would",
  "could",
  "please",
  "also",
  "then",
  "them",
  "when",
  "what",
  "where",
  "which",
  "while",
  "each",
  "every",
  "file",
  "files",
  "code",
  "add",
  "fix",
  "use",
  "using",
  "implement",
  "build",
  "create",
  "update",
  "change",
  "work",
  "task",
  "level",
  "production",
  "end",
  "all",
  "new"
])

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The request's words worth matching against paths: lower case, 3+ letters, not common ones; camelCase split */
export function terms(request) {
  const words = String(request ?? "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w))
  // "holidays" also matches "holiday"
  return [...new Set(words.flatMap((w) => (w.length > 4 && w.endsWith("s") ? [w, w.slice(0, -1)] : [w])))].slice(0, 24)
}

const listed = (root) => {
  try {
    return execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 5000
    })
      .split("\n")
      .filter(Boolean)
  } catch {
    return []
  }
}

/** Files whose path names the request's words, best first; never secrets */
export function candidates(files, request, n = CANDIDATES) {
  const words = terms(request)
  if (!words.length) return []
  return files
    .filter((f) => !SECRET.test(f) && !/(^|\/)(node_modules|dist|build|\.next|coverage|vendor)\//.test(f))
    .map((f) => {
      const path = f.toLowerCase()
      const name = basename(path)
      const dirs = path.split("/").slice(0, -1)
      const score = words.reduce(
        (s, w) => s + (name.includes(w) ? 3 : dirs.includes(w) ? 2 : path.includes(w) ? 1 : 0),
        0
      )
      return { f, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.f.length - b.f.length || a.f.localeCompare(b.f))
    .slice(0, n)
    .map((x) => x.f)
}

const textOf = (root, rel) => {
  try {
    const file = join(root, rel)
    return statSync(file).size <= 400_000 ? readFileSync(file, "utf8") : ""
  } catch {
    return ""
  }
}

/**
 * What the head needs before it plans, by code and bounded (DOSSIER_CHARS): the project's context
 * pack (git, rules, scripts, tree), the confirmed check, the files the request names with their
 * symbol outlines and importers, and the contracts index. Reads only; runs only git.
 */
export function scoutDossier(root, request) {
  const parts = [contextPack(root)]
  const check = (() => {
    try {
      return confirmedCheck(root)?.command
    } catch {
      return undefined
    }
  })()
  parts.push(
    check
      ? `Confirmed check: \`${cut(check, 200)}\` (kriya_verify runs it; every step must pass it)`
      : "No check is confirmed for this project yet."
  )
  const files = listed(root)
  const found = candidates(files, request)
  if (found.length) {
    let graph
    try {
      graph = files.length <= GRAPH_FILES ? importGraph(root) : undefined
    } catch {
      graph = undefined
    }
    const lines = found.map((rel) => {
      const symbols = outlineText(textOf(root, rel), extname(rel))
        .slice(0, OUTLINE_SYMBOLS)
        .map((s) => `${s.name}:${s.line}`)
      const by = [...(graph?.importedBy.get(rel) ?? [])].slice(0, 4)
      return `- ${rel}${symbols.length ? ` — ${symbols.join(", ")}` : ""}${by.length ? ` (imported by ${by.join(", ")})` : ""}`
    })
    parts.push(`Files the request names (path matches; symbol:line):\n${lines.join("\n")}`)
  }
  try {
    const contracts = readdirSync(join(root, ".kriya", "contracts"))
      .filter((f) => !SECRET.test(f))
      .slice(0, 20)
    if (contracts.length) parts.push(`Contracts (.kriya/contracts/): ${contracts.join(", ")}`)
  } catch {
    // No contracts yet
  }
  return cut(`<scout_dossier>\n${parts.filter(Boolean).join("\n\n")}\n</scout_dossier>`, DOSSIER_CHARS)
}

/** What the scout child is told: find facts, change nothing, answer short and exact */
export const scoutPrompt = (question) =>
  [
    "You are a scout for a principal engineer who plans the work. Answer the question below by reading this project: use glob, grep, code_outline and read (only the lines you need). You can't change anything. Make independent searches in the same step.",
    `You have at most ${SCOUT_STEPS} steps. Then answer in at most 25 lines: exact paths with line numbers, symbol names, what you found, and what you couldn't confirm. No advice, no plan, no code beyond short quotes.`,
    "",
    "Question:",
    cut(String(question ?? "").trim(), 1500)
  ].join("\n")

export const CASCADE_GUIDANCE = [
  "This is a Cascade session: you are the head. You design; a cheaper coder model builds each step; this computer's model scouts for free. Work like this:",
  "- The <scout_dossier> below was built by code from this project for your request. Plan from it: don't re-read what it already says.",
  "- Need more facts? Ask kriya_scout one precise question (where is X, what calls Y, what does this error come from) instead of reading many files yourself. Read a file yourself only for a decision only you can make.",
  "- Then call kriya_plan once, with a blueprint per step (approach, exact files and symbols, edge cases, how to prove it), and contracts and UI design decided up front. Then run every step with kriya_step, in order.",
  "- You can't edit files or run commands yourself here: builders do, against the project's check. Report only what kriya_step and kriya_verify proved."
].join("\n")

// The lead's closing report (owner, 2026-12-05: "what was implemented, how, and what to do next",
// like Claude Code's): fixed headings, filled only from what kriya_step and kriya_verify proved
export const REPORT_GUIDANCE = [
  "Work of three or more steps without kriya_plan: keep a todo_write checklist, one item in progress, ticked as each finishes.",
  "End the turn with a short report in Markdown, under these headings, each only if it has content:",
  "**Done**: each change, one line each, with the files it touched; say which kriya_verify run proved it.",
  "**How**: the approach and the key decisions (patterns, data model, edge cases handled), a few bullets.",
  "**Not done or at risk**: what failed, was blocked or wasn't checked, and why.",
  "**Next**: the one or two concrete steps the person should take now (review, run, commit, deploy)."
].join("\n")
