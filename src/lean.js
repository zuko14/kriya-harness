// Lean mode (owner, 2026-12-03): a real run on a paid head sent ~33K tokens of
// tool schemas and prompt before any work, on every step, and a local 9B model
// with a 32K window would spend half its window on them. An agent on a local
// model (or every agent, KRIYA_LEAN=on) sees only the tools coding work uses,
// reads a smaller page at a time, and is told to work in few, batched steps.
// KRIYA_LEAN=off: every agent as before.

import { LOCAL_WORKER } from "./local-model.js"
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
])

// Three letters or more of a script other than Latin: the families' words are English, so they can't judge it
const OTHER_SCRIPT = /(?:[^\p{sc=Latin}\P{L}][^\p{L}]*){3}/u

/** The tools a lead whose latest message is `text` doesn't need: heavy families its words don't call for */
export const smartDeny = (names, text, { tuned = process.env.KRIYA_MODES3 === "on" } = {}) =>
  tuned && OTHER_SCRIPT.test(String(text ?? ""))
    ? []
    : names.filter((name) =>
        HEAVY_FAMILIES.some(
          ([tool, words]) => tool.test(name) && !words.test(String(text ?? "")),
        ),
      )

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
export const cascadeLeadDeny = (names, text) =>
  names.filter((name) =>
    name.startsWith("mcp__")
      ? smartDeny([name], text).length > 0
      : !CASCADE_LEAD_TOOLS.includes(name),
  )

/** Whether smart lean applies (all agents) */
export const smartLean = (env = process.env) => env.KRIYA_LEAN !== "off"
