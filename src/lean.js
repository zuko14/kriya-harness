// Lean mode (owner, 2026-12-03): a real run on a paid head sent ~33K tokens of
// tool schemas and prompt before any work, on every step, and a local 9B model
// with a 32K window would spend half its window on them. An agent on a local
// model (or every agent, KRIYA_LEAN=on) sees only the tools coding work uses,
// reads a smaller page at a time, and is told to work in few, batched steps.
// KRIYA_LEAN=off: every agent as before.

import { LOCAL_WORKER } from "./local-model.js"
import { otherScript } from "./words.js"
import { workModesOn, workOf } from "./work.js"

// The tools a lean agent keeps, when this session has them; the rest are hidden, not removed
export const LEAN_TOOLS = Object.freeze([
  "read", "write", "edit", "bash", "pwsh", "glob", "grep", "skill", "todo_write", "ask_user_question", "exit_plan_mode", "working_directory",
  "job_output", "job_list", "job_kill",
  "kriya_plan", "kriya_step", "kriya_verify", "kriya_advise", "code_outline", "code_impact",
  "browser_open", "browser_read", "browser_console", "browser_click", "browser_type", "browser_press", "browser_network",
  "supabase_migrations", "supabase_migrate_local", "repo_status", "repo_diff", "web_search", "web_fetch",
  // Harness 3.1 (HXR-73, approved 2026-12-20): each exists only when its switch is on and stays approval-gated
  "render_widget",
  "web_browse_open", "web_browse_read", "web_browse_screenshot", "web_browse_click", "web_browse_type", "web_browse_submit",
  "gh_pr_write",
  // The way to the person's own MCP servers once tool search defers them
  "tool_search",
])

// A lean agent's read page; the full page (src/recon.js MAX_READ_LINES) is 400 lines
export const LEAN_READ_LINES = 200

/** Whether a model id is one of this computer's (src/local-model.js: "local", "local-2"…; src/local-lead.js "local-lead") */
export const isLocalModel = (model) => model === LOCAL_WORKER || model === "local-lead" || /^local-\d+$/.test(String(model ?? ""))

/**
 * Whether an agent works lean: KRIYA_LEAN on (all), off (none), else only on a local model.
 * An agent without its own model runs on the session's start tier.
 */
export function leanAgent(agent, env = process.env) {
  const mode = env.KRIYA_LEAN
  // The person chose /lean (src/work.js): this session works lean whatever the model
  if (mode === "on" || (workModesOn(env) && workOf(agent) === "lean")) return true
  if (mode === "off") return false
  return isLocalModel(agent?.options?.model ?? env.KRIYA_START_TIER)
}

/**
 * What a lean agent that sees `names` doesn't get: Kriya's own extra tools. The person's own MCP
 * servers (`mcp__…`) stay: they chose them. A deny list (DSH refuses unknown names), so a server
 * that connects later isn't hidden
 */
export const leanDeny = (names) => names.filter((name) => !LEAN_TOOLS.includes(name) && !name.startsWith("mcp__"))

export const LEAN_GUIDANCE = `Work lean: every step resends the whole conversation, and this model's window is small. Find before you read (grep, glob or code_outline), then read only the lines you need; never read a whole large file, and never re-read one you already have. Make independent searches and reads in the same step. Change one thing, then run kriya_verify. Keep messages short.`

/* ───────────────────────────── smart lean (2026-12-05) ───────────────────────────── */

// Smart lean, on unless KRIYA_LEAN=off (owner, 2026-12-05: a paid head still got 65–94 tools): every
// agent, on any model, sees a heavy family of tools only when the person's latest message (a lead) or
// the step (a builder, plugins/loop toolsToHide) needs it. Recomputed on each new message, so a later
// "now check the page in the browser" brings the browser tools back. Hidden, never removed.
export const HEAVY_FAMILIES = Object.freeze([
  // The agent's browser, Kriya's web browser (3.1, Wave 5) and the person's browser-driving MCP servers (Playwright: ~20K characters of schemas)
  [
    /^(?:browser_|web_browse_)|^mcp__[\w-]*(playwright|browser|chrome|puppeteer)[\w-]*__/i,
    /\b(browser|page|pages|ui|ux|css|layout|frontend|front-end|screen\w*|visual\w*|html|render\w*|click|form|button|website|web ?app|site|app|apps|localhost|https?:\/\/|e2e|playwright|responsive|dark mode|light mode|style\w*|design\w*|component\w*|react|next\.?js|vue|svelte|tailwind|figma|scrape|navigate|login page|preview)\b/i,
  ],
  // Reverse engineering (plugins/rea): only for work on a shipped artifact
  [
    /^rea_/,
    /\b(reverse[- ]engineer\w*|decompil\w*|disassembl\w*|deobfuscat\w*|binary|apk|ipa|asar|dylib|mach-?o|pcap|firmware|frida|ghidra)\b|\.(exe|dll|so|wasm|elf)\b/i,
  ],
  // Hosted databases, deploys and providers: only when the work names them
  [
    // render_widget (Harness 3.1 inline-ui) is a chat widget, not the Render hosting provider
    /^supabase_|^(deploy|provider|render(?!_widget$)|vercel)(_|$)/,
    /\b(supabase|database|db|migrat\w*|sql|postgres\w*|schema|rls|seed|deploy\w*|release|render|vercel|production|staging|hosting|provider|edge function)\b/i,
  ],
  // Posting to GitHub (3.1 github-write, Wave 5): only when the work names GitHub, a PR, a review, a branch, a push or a merge
  [/^gh_pr_write$/, /\b(github|gh|prs?|pull requests?|review\w*|branch\w*|push\w*|merg\w*)\b/i],
  // Which commit broke it (H4-33): only when something worked before and doesn't now
  [/^kriya_bisect$/, /\b(bisect\w*|regress\w*|which commit|(?:used to|did) work|worked (?:before|fine|yesterday|last \w+)|(?:stopped|no longer) work\w*|since (?:yesterday|last \w+|the (?:update|upgrade|merge|release))|broke (?:it|since|after|somewhere)|(?:was|were) (?:fine|working|passing)|used to (?:pass|be))\b/i],
])

// H4-25, with the context engine on: DSH's own large schemas, and Kriya's milestones: many helpers at once, a later time, earlier sessions, long work
const JOB_FAMILIES = Object.freeze([
  [
    /^workflow$/,
    /\b(workflows?|parallel\w*|fan[- ]?out|orchestrat\w*|agents|sub-?agents?|audit\w*|sweep|(?:whole|entire) (?:codebase|repo\w*|project)|codebase[- ]wide|every (?:file|module|package|component|endpoint)|hundreds?|dozens?)\b/i,
  ],
  [
    /^schedule_(?:create|update)$/,
    /\b(schedul\w*|remind\w*|cron\w*|later|tomorrow|tonight|every (?:\d+ )?(?:minutes?|hours?|days?|weeks?|months?|morning|evening|night|\w+day)|hourly|daily|nightly|weekly|monthly|recurring|periodic\w*|(?:in|after) (?:an?|\d+) (?:minutes?|mins?|hours?|days?|weeks?)|at \d{1,2}(?::\d\d| ?[ap]m)|poll\w*|keep (?:checking|watching)|monitor)\b/i,
  ],
  [
    /^session_(?:search|event_search)$/,
    /\b(earlier|previous\w*|yesterday|last (?:time|week|month|night|session|chat|\w+day)|(?:past|other|old) (?:sessions?|chats?|conversations?)|history|sessions?|conversations?|chats?|recall\w*|remember\w*|(?:did|have) (?:we|you|i)|(?:we|you|i)(?:'ve| have| had)? (?:already |once )?(?:said|told|did|made|built|fixed|decided|discussed|agreed|talked|tried|chose|wrote)|left off|where .{0,40}stopped)\b/i,
  ],
  [/^subagent_fork$/, /\b(fork\w*|sub-?agents?|agents|delegat\w*|helpers?|parallel\w*|second opinion|side (?:task|question|quest))\b/i],
  [
    /^kriya_milestones$/,
    /\b(milestones?|roadmap|phases?|from scratch|(?:whole|entire|complete|full) (?:app\w*|project|product|platform|system|codebase|repo\w*)|multi-?(?:step|phase|day)|end[- ]to[- ]end|build (?:me |us )?(?:an?|the) [\w -]{0,40}(?:app\w*|site|website|platform|product|service|system|game)|rewrite|migrat\w*|port(?:ing)? (?:the|this|our|it|from|to))\b/i,
  ],
])

const steady = (env) => env.KRIYA_CONTEXT_ENGINE === "on"
const EVERY_FAMILY = Object.freeze([...HEAVY_FAMILIES, ...JOB_FAMILIES])

/** The families hidden until called for; without the context engine, the first four, as before H4-25 */
export const heavyFamilies = (env = process.env) => (searchable(env) ? focusedFamilies : steady(env) ? EVERY_FAMILY : HEAVY_FAMILIES)

// With recovery available, a SQL schema is not a deployment and code review needn't post to GitHub.
const searchable = (env) => steady(env) && env.KRIYA_TOOL_SEARCH === "on"
const focused = [
  [/^supabase_/, /\b(supabase|postgres\w*|rls|migrations?)\b/i],
  [/^(deploy|provider|render(?!_widget$)|vercel)(_|$)/, /\b(deploy\w*|render|vercel|hosting|staging|provider|release|go live)\b/i],
  [/^gh_pr_write$/, /\b(github|gh|prs?|pull requests?|push\w*|merge\w*)\b/i],
]
const focusedFamilies = [...EVERY_FAMILY.filter(([re]) => !re.test("supabase_projects") && !re.test("gh_pr_write")), ...focused]
// A checklist is not an instruction to drive a browser or operate a hosted DB.
// For structured roadmap prompts use the requested scope, not the repo manual.
export function toolIntent(text, env) {
  const request = String(text ?? "")
  if (!searchable(env)) return request
  const scope = request.split(/^##\s+(?:session|task) scope\b:?/im)[1]?.split(/^##\s/m, 1)[0]
  return (scope ?? request)
    .replace(/\bsupabase\s+db\s+reset\b|\b(?:pnpm|npm|yarn)\s+(?:run\s+)?e2e\b|\bapps?\//gi, " ")
    .replace(/\b(?:previous handoff|during this conversation)\b/gi, " ")
}
const calledFor = (text, tuned, env) => {
  const intent = toolIntent(text, env)
  return heavyFamilies(env).filter(([, words]) => (tuned && otherScript(intent)) || words.test(intent))
}
// The heavy mask already identifies the families. Never lift an independent policy denial.
export const searchableBuiltins = (schemas, hidden, policy) =>
  schemas.filter(t => !t.name.startsWith("mcp__") && hidden.includes(t.name) && !policy.includes(t.name))

const outside = (names, open, env) => names.filter((name) => heavyFamilies(env).some((family) => family[0].test(name) && !open.has(family)))

/** The tools a lead whose latest message is `text` doesn't need: heavy families its words don't call for */
export const smartDeny = (names, text, { tuned = process.env.KRIYA_MODES3 === "on", env = process.env } = {}) => outside(names, new Set(calledFor(text, tuned, env)), env)

/**
 * One lead's belt (H4-25): a family it has seen stays, so the tool list, which comes first in every request, changes
 * only when it grows. `key` names the stretch of conversation (a compaction or /clear starts a new one, where the
 * prompt is written again anyway): then the belt starts over with what the message calls for and what was in use.
 * Without the context engine every message is judged alone, as before.
 */
export function leadBelt(env = process.env) {
  let open = new Set()
  let inUse = new Set()
  let stretch
  return {
    reveal(name) {
      for (const family of heavyFamilies(env)) if (family[0].test(name)) open.add(family)
    },
    /** A tool ran: its family is in use */
    used(name) {
      for (const family of heavyFamilies(env)) if (family[0].test(name)) inUse.add(family)
    },
    deny(names, text, { key, tuned = process.env.KRIYA_MODES3 === "on" } = {}) {
      if (!steady(env)) open = new Set()
      else if (key !== stretch) open = new Set(inUse)
      stretch = key
      inUse = new Set()
      for (const family of calledFor(text, tuned, env)) open.add(family)
      return outside(names, open, env)
    },
  }
}

// Cascade's lead (src/orchestra.js) designs and delegates: it reads, plans and runs steps; builders
// write. Nothing that changes a file or runs a command, so its turns stay short and cheap
export const CASCADE_LEAD_TOOLS = Object.freeze([
  "read",
  "read_image",
  "glob",
  "grep",
  "code_outline",
  "code_impact",
  "skill",
  "todo_write",
  "ask_user_question",
  "exit_plan_mode",
  "working_directory",
  "kriya_plan",
  "kriya_step",
  "kriya_verify",
  "kriya_milestones",
  "kriya_scout",
  "web_search",
  "web_fetch",
  "repo_status",
  "repo_diff",
  "job_output",
  "job_list",
  "tool_search",
])

/** What a Cascade lead doesn't get: everything outside its planning set (the person's MCP servers stay, minus heavy ones) */
export const cascadeLeadDeny = (names, text, heavy = smartDeny(names, text)) =>
  names.filter((name) =>
    name.startsWith("mcp__")
      ? heavy.includes(name)
      : !CASCADE_LEAD_TOOLS.includes(name),
  )

/** Whether smart lean applies (all agents) */
export const smartLean = (env = process.env) => env.KRIYA_LEAN !== "off"
