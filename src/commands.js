import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"

import { kriyaHome } from "./paths.js"
import { projectRoot } from "./skill-switches.js"

// Custom slash commands (Harness 3.0 HX5, MODES §8; KRIYA_COMMANDS=on, `--commands`). A Markdown
// prompt template in `.kriya/commands/<name>.md` (project) or `~/.kriya/commands/<name>.md`
// (personal), with `$ARGUMENTS` and `$1…$9` and optional frontmatter `mode:` and `description:`.
// A command is only text sent as the person's message (with its mode for that message): it can't
// run anything by itself. DSH's registry doesn't protect DSH's own names (HXS-10), so this list is
// the guard; scripts/check-seams.js fails if the pinned DSH registers a name missing from it.

export const NAME = /^[a-z][a-z0-9_-]*$/
/** Every name a custom command may never take (MODES §8 rule 2) */
export const RESERVED_COMMANDS = Object.freeze([
  // The pinned DSH's (0.2.1-rc.5; `file` is the Web UI composer's)
  "compact",
  "export",
  "feedback",
  "file",
  "goal",
  "permission",
  "plan",
  // Kriya's
  "quick",
  "boost",
  "investigate",
  "marathon",
  "swarm",
  "lean",
  "work",
  // Harness 3.0's, and those held for later built-ins
  "design",
  "review",
  "test",
  "refactor",
  "migrate",
  "frontend",
  "ship",
  "security",
  "learn",
  "btw",
  "btw-read",
  "mcp-prompt",
  "best-of-n",
  "rewind",
  // Harness 3.1's /clear (plugins/clear, HXR-80)
  "clear",
  // Harness 4.0's /jobs (plugins/long-jobs, H4-15)
  "jobs",
])
// Which switch gives the app each command; the rest of Kriya's are work modes
const BY_SWITCH = { clear: "KRIYA_CLEAR_COMMAND", jobs: "KRIYA_LONG_JOBS", btw: "KRIYA_SIDE", "btw-read": "KRIYA_SIDE" }
const MODE_COMMANDS = new Set(["quick", "boost", "investigate", "marathon", "swarm", "lean", "work", "design", "review", "test", "refactor", "migrate", "frontend", "ship", "security", "learn"])

/**
 * What the agent is told when a command of Kriya's reaches it as text. Only the app runs commands: DSH's editor
 * bridge and headless runs send every line to the agent, which then says it ran (a live run answered "Cleared").
 * @returns {string | undefined}
 */
export function unrunCommand(text, env = process.env) {
  const name = /^\s*\/([a-z][a-z0-9_-]*)(?=\s|$)/.exec(String(text ?? ""))?.[1]
  const flag = Object.hasOwn(BY_SWITCH, name) ? BY_SWITCH[name] : MODE_COMMANDS.has(name) ? "KRIYA_WORK_MODES" : undefined
  if (!flag || env[flag] !== "on") return undefined
  const instead = name === "clear" ? "nothing was cleared; a new session starts clean" : name === "jobs" ? "no kept job was shown or stopped; they can run kriya jobs in a terminal" : BY_SWITCH[name] ? "it isn't kept out of this conversation" : `the mode didn't change; they can start Kriya with --work${name === "work" ? "" : ` ${name}`}`
  return `Commands run only in Kriya's own window. This \`/${name}\` arrived as plain text, so it did not run: ${instead}. Say that to the person first, and never that it worked. Then do what the rest of their message asks, if anything.`
}

export const COMMAND_FIELDS = Object.freeze(["mode", "description"])
const MAX_TEMPLATE = 8000

/** A file's command name: folders joined with "-", lowercased, without ".md" */
export const commandName = (dir, file) => relative(dir, file).slice(0, -3).split(sep).join("-").toLowerCase()

function markdownFiles(dir) {
  const out = []
  const walk = (d, depth) => {
    let names = []
    try {
      names = readdirSync(d)
    } catch {
      return
    }
    for (const n of names.sort()) {
      const p = join(d, n)
      const s = statSync(p, { throwIfNoEntry: false })
      if (s?.isDirectory() && depth < 4) walk(p, depth + 1)
      else if (s?.isFile() && n.endsWith(".md")) out.push(p)
    }
  }
  walk(dir, 0)
  return out
}

/** Frontmatter (string values) and the template */
export function parseCommandFile(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(text ?? ""))
  if (!m) return { front: {}, template: String(text ?? "").trim() }
  const front = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (kv) front[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2")
  }
  return { front, template: m[2].trim() }
}

/** `$ARGUMENTS` is everything after the name; `$1…$9` its words */
export function expandTemplate(template, rawInput = "") {
  const all = String(rawInput).trim()
  const words = all ? all.split(/\s+/) : []
  return template.replace(/\$ARGUMENTS\b/g, all).replace(/\$([1-9])/g, (_, n) => words[Number(n) - 1] ?? "")
}

/**
 * The commands for a project folder: project beats personal; each file on its own.
 * @param {{ home?: string, taken?: (name: string) => boolean, modeKnown?: (mode: string) => boolean }} [options]
 * @returns {{ commands: { name: string, file: string, scope: string, mode?: string, description: string, template: string }[], skipped: { file: string, name: string, reason: string }[] }}
 */
export function loadCommands(cwd, { home = kriyaHome(), taken = () => false, modeKnown = () => true } = {}) {
  const commands = []
  const skipped = []
  const seen = new Map()
  const root = cwd ? projectRoot(cwd) : undefined
  for (const [scope, dir] of [["project", root && join(root, ".kriya", "commands")], ["personal", join(home, "commands")]]) {
    if (!dir || !existsSync(dir)) continue
    for (const file of markdownFiles(dir)) {
      const name = commandName(dir, file)
      const skip = (reason) => skipped.push({ file, name, reason })
      if (!NAME.test(name)) {
        skip("invalid name")
        continue
      }
      if (RESERVED_COMMANDS.includes(name) || taken(name)) {
        skip("shadowed by a built-in")
        continue
      }
      if (seen.has(name)) {
        skip(`shadowed by ${seen.get(name)}`)
        continue
      }
      try {
        const { front, template } = parseCommandFile(readFileSync(file, "utf8"))
        if (!template) throw new Error("the file has no prompt")
        if (template.length > MAX_TEMPLATE) throw new Error(`the prompt is over ${MAX_TEMPLATE} characters`)
        if (front.mode && !modeKnown(front.mode)) throw new Error(`mode ${front.mode} isn't a mode here`)
        commands.push({ name, file, scope, mode: front.mode || undefined, description: (front.description || template.split("\n")[0]).slice(0, 120), template })
        seen.set(name, file)
      } catch (error) {
        skip(error.message)
      }
    }
  }
  return { commands, skipped }
}

/**
 * Registers each command in its own try (MODES §8 rule 3): one bad file never stops the rest.
 * @returns {{ registered: string[], failed: { name: string, reason: string }[] }}
 */
export function registerCommands(registry, commands, handler) {
  const registered = []
  const failed = []
  for (const command of commands)
    try {
      registry.register({ name: command.name, description: command.description, input: { hint: "[arguments]" }, handler: (invocation) => handler(command, invocation) })
      registered.push(command.name)
    } catch (error) {
      failed.push({ name: command.name, reason: String(error?.message ?? error) })
    }
  return { registered, failed }
}

// `kriya commands import --from .claude/commands`: Claude Code's frontmatter Kriya keeps, and what it drops
const CLAUDE_KEEP = { description: "description" }

/** What an import would write: one entry per Claude Code command file, its new text and what was dropped */
export function planImport(from, to) {
  const plan = []
  for (const file of markdownFiles(from)) {
    const name = commandName(from, file)
    const { front, template } = parseCommandFile(readFileSync(file, "utf8"))
    const kept = Object.entries(front).filter(([k]) => Object.hasOwn(CLAUDE_KEEP, k))
    const dropped = Object.keys(front).filter((k) => !Object.hasOwn(CLAUDE_KEEP, k))
    const problem = !NAME.test(name) ? "invalid name" : RESERVED_COMMANDS.includes(name) ? "shadowed by a built-in" : !template ? "no prompt" : undefined
    const text = `${kept.length ? `---\n${kept.map(([k, v]) => `${CLAUDE_KEEP[k]}: ${v}`).join("\n")}\n---\n` : ""}${template}\n`
    plan.push({ name, from: file, to: join(to, `${name}.md`), text, dropped, problem, exists: existsSync(join(to, `${name}.md`)) })
  }
  return plan
}

/** The command names a DSH package's built code registers (for check-seams) */
export const registeredNames = (code) => [...String(code).matchAll(/commands\.register\(\{[^}]*?\bname:\s*"([a-z][a-z0-9_-]*)"/g)].map((m) => m[1])
