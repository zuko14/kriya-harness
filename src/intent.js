import { createRequire } from "node:module"
import { join } from "node:path"

import { PACKAGE_ROOT } from "./paths.js"

// The intent router's brief (plugins/router; Kriya-Tavi
// docs/kriya-harness/INTENT_ROUTER_AND_LONG_HORIZON.md): from the person's
// request, by code, which skills of the live catalog are likely to help
// (BM25 over each skill's name, description and when-to-use) and which tools
// to start with (fixed intent classes, naming only tools this agent has).
// It hides nothing and adds no tool: a short hint the model may ignore, so a
// weak model starts with the right skill and the project's check instead of
// guessing. Deterministic: the same request and catalog give the same brief.

const STOP = new Set(
  "a an and are as at be but by can could do does for from had has have how i if in into is it its me my of on one or our please should so tell that the their them then there these this to us was we were what when where which who why will with would you your".split(" ")
)

/** Lower-case word stems: letters and digits, simple plural and -ing/-ed endings dropped */
export function tokens(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => {
      const base = w.replace(/(ies)$/, "y")
      // "-es" only after s, x, z, ch, sh ("fixes" → "fix"); else just "-s" ("files" → "file", not "fil")
      const stem = base.replace(/(?:(?<=(?:s|x|z|ch|sh))es|ing|ed|s)$/, (m, _i, str) => (str.length - m.length >= 3 && !/ss$/.test(str) ? "" : m))
      // "debugging" → "debugg" → "debug", "running" → "run" (not "ll", "ss", "zz")
      return stem !== base && /(ing|ed)$/.test(base) && /([b-df-hj-km-np-rtv-y])\1$/.test(stem) ? stem.slice(0, -1) : stem
    })
}

/**
 * BM25 over the catalog (k1 1.2, b 0.75). A skill's name parts count twice:
 * a name is the most deliberate routing signal it has.
 * @param {string} query
 * @param {Array<{ name: string, description?: string, whenToUse?: string }>} skills
 * @returns {Array<{ name: string, score: number }>} positive scores, best first, ties by name
 */
export function rankSkills(query, skills) {
  const q = [...new Set(tokens(query))]
  if (!q.length || !skills.length) return []
  const docs = skills.map((s) => {
    const name = tokens(s.name.replace(/-/g, " "))
    return [...name, ...name, ...tokens(s.description), ...tokens(s.whenToUse)]
  })
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1
  const df = new Map(q.map((t) => [t, docs.filter((d) => d.includes(t)).length]))
  const N = docs.length
  return skills
    .map((s, i) => {
      const d = docs[i]
      let score = 0
      let matched = 0
      for (const t of q) {
        const f = d.filter((w) => w === t).length
        if (!f) continue
        matched++
        const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5))
        score += idf * ((f * 2.2) / (f + 1.2 * (1 - 0.75 + (0.75 * d.length) / avg)))
      }
      return { name: s.name, score: Math.round(score * 1000) / 1000, matched }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
}

// Intent classes: words that signal them, and the tools to start with (each
// tool listed only if this agent has it), in the order to use them
export const INTENTS = [
  { id: "fix", label: "fix a failure", words: ["bug", "error", "fail", "failing", "broken", "crash", "fix", "exception", "regression", "wrong", "doesn't", "not working", "issue"], tools: [["kriya_verify", "reproduce the failure first"], ["grep", "find where it happens"], ["read", "read the code"], ["edit", "fix the cause once"]], loop: "reproduce, find the cause, fix it once, re-run, check nothing else broke" },
  { id: "build", label: "build something new", words: ["add", "build", "implement", "create", "feature", "support", "new", "make"], tools: [["kriya_plan", "plan it if it has several parts"], ["glob", "see how the project is laid out"], ["read", "follow the existing patterns"], ["write", "add files"], ["edit", "change files"]], loop: "build the smallest working part, run it, test it, repair, re-test" },
  { id: "test", label: "tests", words: ["test", "tests", "coverage", "spec", "tdd", "unit"], tools: [["kriya_verify", "run the project's check"], ["read", "read the existing tests"]], loop: "write a test that fails for the right reason, make it pass, run them all" },
  { id: "refactor", label: "restructure code", words: ["refactor", "rename", "clean", "simplify", "migrate", "move", "split", "extract", "reorganize"], tools: [["grep", "find every caller first"], ["kriya_plan", "plan it in checkable steps"], ["edit", "change files"]], loop: "change one thing, run the check, then the next" },
  { id: "web", label: "a web page or UI", words: ["page", "ui", "button", "form", "css", "layout", "frontend", "browser", "localhost", "react", "component", "screen", "style", "html"], tools: [["browser_open", "open the running app"], ["browser_read", "see its text and elements"], ["browser_screenshot", "see its layout"], ["browser_console", "check for errors"]], loop: "render it, look at it, name what's wrong, fix that, look again; judge from the page, not the code" },
  { id: "review", label: "review", words: ["review", "pr", "pull request", "diff", "audit", "check my"], tools: [["bash", "git diff to see the change"], ["read", "read the connected code"]] },
  { id: "explain", label: "explain or find", words: ["explain", "what", "how", "why", "understand", "where", "find", "show", "describe", "overview"], tools: [["glob", "see the layout"], ["grep", "find the place"], ["read", "read it"]] },
  { id: "research", label: "research", words: ["research", "investigate", "compare", "sources", "evidence", "survey"], tools: [["grep", "search what's here first"], ["read", "read the primary source"]], loop: "split the question, read primary sources, cross-check each claim, then write; mark what stayed unverified" },
  { id: "data", label: "data analysis", words: ["analyze", "analyse", "dataset", "csv", "spreadsheet", "statistics", "aggregate"], tools: [["read", "inspect the data first"], ["bash", "compute, don't estimate"]], loop: "inspect the data, transform it, compute, sanity-check totals, then report" },
  { id: "git", label: "git", words: ["commit", "branch", "push", "merge", "rebase", "git", "stash", "cherry-pick"], tools: [["bash", "git status first; ask before commit or push"]] },
  { id: "security", label: "security", words: ["auth", "login", "password", "token", "secret", "injection", "xss", "csrf", "security", "permission", "vulnerab"], tools: [["grep", "find where untrusted input enters"], ["read", "follow it"]] },
]

// A request about a shipped artifact rather than source: words only this kind of work uses
const REVERSE = /\b(reverse[- ]engineer\w*|decompil\w*|disassembl\w*|deobfuscat\w*|binary analysis|ghidra|frida|apk|ipa|asar|dylib|mach-?o|pcap|firmware (image|dump)|what does this (binary|app)|how does (this|the) (binary|electron app))\b|\.(exe|dll|so|wasm|elf)\b/i

/** Whether a request is reverse-engineering work (plugins/rea) */
export const isReverseEngineering = (request) => REVERSE.test(String(request ?? ""))

const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// 3.1.x Wave 5 (only with modes3): a word's own forms, never any word start ("auth" matched "author", "form"
// "format", "diff" "different", "spec" "specific"). Words whose wanted forms aren't endings are spelled out
const WORD_FORMS = Object.freeze({
  auth: "auth(?:s|n|z|entication|enticat(?:e|es|ed|ing)|ori[sz]ation|ori[sz](?:e|es|ed|ing))?",
  form: "forms?",
  token: "(?<!design )tokens?",
  vulnerab: "vulnerab(?:le|ility|ilities)",
  screen: "screen(?:s|shots?)?",
})
/** The regex source for one intent word with modes3: short words and phrases whole (a phrase may take an "s"), a word with its endings */
export function wordForms(w) {
  if (WORD_FORMS[w]) return WORD_FORMS[w]
  if (w.length <= 3 || /[^a-z]/.test(w)) return w.length <= 3 ? esc(w) : `${esc(w)}s?`
  // "commit" → "committed", "split" → "splitting"
  const double = /[^aeiouy]$/.test(w) ? `${w.at(-1)}?` : ""
  const own = `${w}(?:s|es|d|ly|${double}(?:ed|ing|ers?|ations?|ions?|ments?|ures?))?`
  // "migrate" → "migrating", "migration"; "simplify" → "simplified"
  return /[ey]$/.test(w) ? `(?:${own}|${w.slice(0, -1)}(?:ing|ed|ers?|ations?|ions?|ures?|ied|ies))` : own
}
const tunedWord = new Map()
const wordRe = (w) => tunedWord.get(w) ?? tunedWord.set(w, new RegExp(`(?<![a-z])${wordForms(w)}(?![a-z])`)).get(w)

/** The request's intents, strongest first (at most two), by whole-word or phrase matches */
export function classify(request, tuned = process.env.KRIYA_MODES3 === "on") {
  const text = ` ${String(request ?? "").toLowerCase().replace(/\s+/g, " ")} `
  return INTENTS.map((intent) => ({
    intent,
    // Short words whole (so "pr" isn't "print"); longer ones as word starts ("fail" in "failing"); with modes3, a word's own forms
    score: intent.words.filter((w) => (tuned ? wordRe(w) : new RegExp(`[^a-z]${esc(w)}${w.length <= 3 ? "(?![a-z])" : ""}`)).test(text)).length,
  }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || INTENTS.indexOf(a.intent) - INTENTS.indexOf(b.intent))
    .slice(0, 2)
    .map((r) => r.intent)
}

const MAX_SKILLS = 4
export const MAX_BRIEF = 900
// A request this short, in one line, is rarely several parts
const SMALL = 160

/** The model-invocable skills of the catalog likely to help, best first (at most MAX_SKILLS) */
export function pickSkills(request, skills, intents = classify(request), mode) {
  const said = String(request ?? "").toLowerCase()
  const invocable = skills.filter((s) => s.invocation?.modelInvocable !== false)
  // Harness 3.0 (only with modes3): the turn's work mode (the person's pick or code's) names its skills
  // outright: first, and past the keyword gates (Frontend mode is the UI work the gates wait for). Only
  // skills the catalog has; off, the picks are as before (HXT-REG-02)
  const listed = new Set(invocable.map((s) => s.name))
  const forMode = process.env.KRIYA_MODES3 !== "on" ? [] : (MODE_SKILLS[mode] ?? []).filter((n) => listed.has(n))
  // 3.1.x Wave 5 (modes3): a phrase that names a gated skill's work ("looks off") opens its gate too
  const tuned = process.env.KRIYA_MODES3 === "on"
  const usable = invocable.filter((s) => gateOpen(s.name, said, tuned) || (tuned && (SKILL_PHRASES[s.name] ?? []).some((w) => phrase(w).test(said))))
  // The intents' own words join the query, so "it crashes" finds debugging skills
  const query = [request, ...intents.map((i) => i.label)].join(" ")
  // A skill whose own name the request says ("security", "review", "git") is offered first: the most deliberate signal
  const named = usable.filter((s) => {
    const phrase = s.name.replace(/^kriya-/, "").replace(/-/g, " ")
    return phrase.length >= 3 && new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(said)
  }).map((s) => s.name)
  // Harness 3.0 (HX3, only with modes3): the request's own intents and the phrases that name one skill's work outright (PT-SKL-01: "add tests for the
  // parser" ranked brainstorm above tdd on the words "add" and "new"); only skills the catalog has, still gated
  const have = new Set(usable.map((s) => s.name))
  const meant = process.env.KRIYA_MODES3 !== "on" ? [] : [...intents.map((i) => INTENT_SKILLS[i.id]), ...Object.entries(SKILL_PHRASES).filter(([, words]) => words.some((w) => phrase(w).test(said))).map(([name]) => name)].filter((n) => n && have.has(n))
  const ranked = rankSkills(query, usable).filter((r) => r.matched >= MIN_MATCHED).map((r) => r.name)
  return [...new Set([...forMode, ...named, ...meant, ...ranked])].slice(0, MAX_SKILLS)
}

// The shipped skills each work mode's job is (src/work.js and src/mode-catalog.js ids; 2026-12-20: in
// Learn mode the model loaded no skill at all, because "explain the codebase" shares no two words with
// one). Custom modes and Boost name none: the request's own words pick, as before
export const MODE_SKILLS = Object.freeze({
  quick: ["kriya-lean"],
  lean: ["kriya-lean"],
  investigate: ["kriya-debug", "kriya-research"],
  marathon: ["kriya-plan", "kriya-verify"],
  swarm: ["kriya-plan"],
  design: ["kriya-brainstorm", "kriya-plan"],
  review: ["kriya-review"],
  test: ["kriya-tdd"],
  refactor: ["kriya-lean", "kriya-verify"],
  migrate: ["kriya-migrate"],
  frontend: ["kriya-visual", "kriya-browser-test"],
  ship: ["kriya-verify", "kriya-git"],
  security: ["kriya-security"],
  learn: ["kriya-research"],
})

// The shipped skill each intent's work is (src/intent.js INTENTS ids); classify itself is unchanged
export const INTENT_SKILLS = Object.freeze({ fix: "kriya-debug", test: "kriya-tdd", review: "kriya-review", security: "kriya-security", git: "kriya-git", research: "kriya-research", web: "kriya-browser-test" })

// Phrases that name one shipped skill's work on their own, where one word isn't two shared words
export const SKILL_PHRASES = Object.freeze({
  "kriya-tdd": ["unit test", "unit tests", "regression test", "tests first", "test first", "test the", "tdd"],
  "kriya-migrate": ["migration", "backfill", "rollback", "schema change", "reversible"],
  "kriya-visual": ["visually", "looks wrong", "looks off", "look polished", "polish", "animation", "renders too", "3d scene", "typography"],
  "kriya-verify": ["make sure it works", "make sure everything", "prove the change", "prove it works", "passing now", "is it done", "is it finished", "everything is complete", "ready to ship", "verify the", "check that the tests pass"],
  "kriya-plan": ["implementation plan", "break down", "multi-step", "several files", "in steps"],
  "kriya-lean": ["least new code", "least code", "smallest change", "minimal code", "keep the code lean", "reuse"],
})
const phrase = (w) => new RegExp(`(?<![a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`, "i")

// Web and visual skills are for UI work only, gated the same way (2026-12-16: "write unit tests" and a REST
// endpoint were offered the browser-test skill)
const DOMAIN_GATED = ["kriya-browser-test", "kriya-visual"]

// Kriya's editing skills (kriya-skills/index.json, editing: true) are for video work only: one is offered
// only when the request says one of its own keywords (owner, 2026-12-05: the Context tab showed captions
// and handoff skills inlined into questions about package.json). Other skills are ungated.
const GATES = (() => {
  try {
    const { items } = createRequire(import.meta.url)("../kriya-skills/index.json")
    return new Map(items.filter((s) => (s.editing || DOMAIN_GATED.includes(s.id)) && Array.isArray(s.keywords) && s.keywords.length).map((s) => [s.id, s.keywords.map((k) => String(k).toLowerCase())]))
  } catch {
    // No index (a trimmed install): nothing gated
    return new Map()
  }
})()

// With modes3 (3.1.x Wave 5): whole keywords, an optional plural ("ui" was found in "build" and "suite", "form" in "format")
const keywordRe = (k) => new RegExp(`(?<![a-z0-9])${esc(k)}(?:s|es)?(?![a-z0-9])`, "i")

/** Whether a skill may be offered for this (lower-cased) request */
export const gateOpen = (name, said, tuned = process.env.KRIYA_MODES3 === "on") =>
  !GATES.has(name) || GATES.get(name).some((k) => (tuned ? keywordRe(k).test(said) : said.includes(k)))

// A skill is named (and maybe inlined) only when it shares at least two distinct words with the request
// (owner, 2026-12-05, the Context tab: "what does package.json define?" inlined a video-editing skill on
// the one word "package"). One shared word is how unrelated skills got in; two kept every real pick.
export const MIN_MATCHED = 2

// The best picks' bodies ride along in the router's section (owner, 2026-12-03: a real run named four
// skills and the model loaded none). Only small ones, whole: a cut skill misleads; larger ones stay named
export const INLINE_SKILLS = 2
export const MAX_INLINE_BODY = 1500

/** The inlined skills, as the section's tail: "" when none */
export function inlineSkills(bodies) {
  const kept = bodies.filter((b) => b && typeof b.content === "string" && b.content.trim() && b.content.length <= MAX_INLINE_BODY).slice(0, INLINE_SKILLS)
  return kept.map((b) => `\n\n<skill_content name="${String(b.name).replace(/[^\w.:-]/g, "")}">\n${b.content.trim()}\n</skill_content>`).join("")
}

// A request to give the agent itself a server, skill or plugin (the way Claude Code installs one):
// "mcp" anywhere, or install/add… skill|plugin|server… for yourself / Kriya
const MCP = /\b(mcp|model context protocol)\b/i
const SETUP_VERB = /\b(install|add|set ?up|connect|link|enable|give)\b/i
const SETUP_THING = /\b(skills?|plugins?|servers?|tools?)\b/i
const SETUP_FOR = /\b(yourself|for you|to you|your own|kriya|harness)\b/i

/** Whether the request asks to set up Kriya Harness itself (an MCP server, skills): in one sentence, any order */
export const isSetup = (request) => {
  const text = String(request ?? "")
  return MCP.test(text) || text.split(/[.!?\n]+/).some((part) => SETUP_VERB.test(part) && SETUP_THING.test(part) && SETUP_FOR.test(part))
}

const CLI = `"${process.execPath}" "${join(PACKAGE_ROOT, "bin", "kriya.js")}"`
export const SETUP_BRIEF = [
  "Setting up Kriya Harness itself: add an MCP server with `kriya mcp add playwright`, `kriya mcp add <name> -- <program> [args…]` or `kriya mcp add <name> --url https://…`, and skills with `kriya skills link <folder>`, in the shell. These write Kriya's own settings outside the project, so run each with sandbox_permissions `danger-full-access` and a one-line justification: the person approves that exact command.",
  "A new server's tools join on your next step; `kriya mcp` and `kriya skills` show what's there.",
  `If \`kriya\` isn't found, run ${CLI} in its place.`,
  "Keys and trust are the person's: never ask for, read or type a key.",
].join(" ")

/**
 * The brief for one request, or "" when nothing is worth saying.
 * @param {string} request the person's latest message
 * @param {Array<{ name: string, description?: string, whenToUse?: string, invocation?: { modelInvocable?: boolean } }>} skills the live catalog
 * @param {Iterable<string>} toolNames the tools this agent has
 * @param {string[]} [loaded] the picks whose bodies the router attaches after the brief
 */
export function brief(request, skills, toolNames, loaded = [], mode) {
  const have = new Set(toolNames)
  const intents = classify(request)
  const picked = pickSkills(request, skills, intents, mode)
  const seen = new Set()
  const tools = intents
    .flatMap((i) => i.tools)
    .filter(([name]) => have.has(name) && !seen.has(name) && seen.add(name))
    .slice(0, 5)
  const setup = (have.has("bash") || have.has("pwsh")) && isSetup(request)
  if (!picked.length && !tools.length && !setup) return ""
  const lines = ["Routing for this request, chosen by Kriya Harness from its words (a hint, not a rule):"]
  if (setup) lines.push(SETUP_BRIEF)
  // A long install path never cuts the setup text: its last sentence is the rule about keys
  const max = Math.max(MAX_BRIEF, setup ? lines.join("\n").length + 1 : 0)
  if (intents.length) lines.push(`Intent: ${intents.map((i) => i.label).join("; ")}.`)
  if (intents[0]?.loop) lines.push(`Way of working: ${intents[0].loop}.`)
  if (have.has("kriya_plan") && intents.length && request.length <= SMALL && !request.includes("\n")) lines.push("This reads as one small change: do it directly; kriya_plan is for several parts.")
  if (picked.length) {
    const inline = picked.filter((n) => loaded.includes(n))
    const rest = picked.length > inline.length && have.has("skill") ? ` Load the ${inline.length ? "others" : "ones"} that fit with the skill tool before you start.` : ""
    lines.push(`Skills likely to help: ${picked.join(", ")}.${inline.length ? ` ${inline.join(" and ")} ${inline.length > 1 ? "are" : "is"} loaded below: follow ${inline.length > 1 ? "them" : "it"} where ${inline.length > 1 ? "they fit" : "it fits"}.` : ""}${rest}`)
  }
  if (tools.length) lines.push(`Start with: ${tools.map(([name, why]) => `${name} (${why})`).join(", ")}.`)
  if (have.has("kriya_verify") && intents.some((i) => ["fix", "build", "test", "refactor"].includes(i.id))) lines.push("Finish with kriya_verify: only its result says the work passes.")
  const text = lines.join("\n")
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
