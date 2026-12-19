import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"
import { redact } from "./runrecord.js"
import { isTrusted } from "./trust.js"

// Hooks (Harness 3.0 HX14, HXD-12 approved by the owner 2026-12-19; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/CONNECTIVITY.md §1, fixes HXF-08). The person's commands at five
// lifecycle events, in a subset of Claude Code's hooks format so existing files work. A file runs only
// while its sha256 is trusted (src/trust.js). Commands run through the session's sandboxed shell
// (ctx.shell, its sandbox mode), with a JSON payload on stdin. A hook can block a tool call
// (PreToolUse exit 2), hold the person's message (UserPromptSubmit exit 2), add text, or give the agent
// one more message at turn end (Stop exit 2): it can never approve anything, change the mode, the
// permission or a verdict.

export const EVENTS = Object.freeze(["PreToolUse", "PostToolUse", "UserPromptSubmit", "SessionStart", "Stop"])
// Claude Code's other events: listed as unsupported, never run
export const UNSUPPORTED = Object.freeze(["Notification", "SubagentStop", "PreCompact", "SessionEnd"])
export const DEFAULT_TIMEOUT = 30
export const MAX_TIMEOUT = 120
export const LIMITS = Object.freeze({ reason: 500, post: 1000, start: 2000, prompt: 2000, stop: 1000 })
export const MAX_HOOKS = 20
export const COMMAND_CHARS = 2000
// Claude Code's tool names, so a matcher written for it ("Edit|Write", "Bash") matches Kriya's tools
const CC_NAMES = Object.freeze({ bash: "Bash", edit: "Edit", write: "Write", read: "Read", grep: "Grep", glob: "Glob", web_fetch: "WebFetch", web_search: "WebSearch" })

export class HooksError extends Error {}

export const projectHooksFile = (root) => join(root, ".kriya", "hooks.json")
export const personalHooksFile = (home = kriyaHome()) => join(home, "hooks.json")
/** Hooks copied from Claude Code plugins (src/plugins-compat.js): ~/.kriya/plugins/<name>/hooks.json, each trusted on its own */
export function pluginHooksFiles(home = kriyaHome()) {
  try {
    return readdirSync(join(home, "plugins")).map((n) => join(home, "plugins", n, "hooks.json")).filter((f) => existsSync(f))
  } catch {
    return []
  }
}

/**
 * A hooks file's settings, checked whole: unknown events are listed (Claude Code's others) or refused,
 * matchers must be valid regular expressions, commands strings, timeouts 1–120 s.
 * @returns {{ hooks: Record<string, { matcher: string, matches: (tool: string) => boolean, hooks: { command: string, timeout: number }[] }[]>, unsupported: string[] }}
 */
export function parseHooks(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new HooksError("A hooks file is JSON: { \"hooks\": { \"PreToolUse\": [...] } }.")
  }
  const raw = value?.hooks
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HooksError('A hooks file has a "hooks" object.')
  const hooks = {}
  const unsupported = []
  let count = 0
  for (const [event, groups] of Object.entries(raw)) {
    if (UNSUPPORTED.includes(event)) {
      unsupported.push(event)
      continue
    }
    if (!EVENTS.includes(event)) throw new HooksError(`Unknown hook event ${event}; Kriya runs ${EVENTS.join(", ")}.`)
    if (!Array.isArray(groups)) throw new HooksError(`${event} is a list.`)
    hooks[event] = groups.map((group) => {
      const matcher = group?.matcher === undefined || group.matcher === "*" ? "" : String(group.matcher)
      let re = null
      if (matcher)
        try {
          re = new RegExp(`^(?:${matcher})$`, "i")
        } catch {
          throw new HooksError(`${event}: matcher ${matcher} isn't a valid pattern.`)
        }
      if (!Array.isArray(group?.hooks) || !group.hooks.length) throw new HooksError(`${event}: each entry has a "hooks" list.`)
      return {
        matcher,
        matches: (tool) => !re || re.test(String(tool)) || (CC_NAMES[tool] !== undefined && re.test(CC_NAMES[tool])),
        hooks: group.hooks.map((h) => {
          if (h?.type !== "command") throw new HooksError(`${event}: only "type": "command" hooks are supported.`)
          if (typeof h.command !== "string" || !h.command.trim() || h.command.length > COMMAND_CHARS) throw new HooksError(`${event}: a command is a string of at most ${COMMAND_CHARS} characters.`)
          const timeout = h.timeout === undefined ? DEFAULT_TIMEOUT : Number(h.timeout)
          if (!Number.isFinite(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) throw new HooksError(`${event}: timeout is 1–${MAX_TIMEOUT} seconds.`)
          if (++count > MAX_HOOKS) throw new HooksError(`At most ${MAX_HOOKS} hooks in a file.`)
          return { command: h.command, timeout }
        }),
      }
    })
  }
  return { hooks, unsupported }
}

/**
 * The project's and the person's hooks files, each with whether it runs (trusted by hash) or why not.
 * @returns {{ file: string, scope: "project" | "personal", trusted: boolean, error?: string, parsed?: ReturnType<typeof parseHooks> }[]}
 */
export function loadHooks(root, home = kriyaHome()) {
  const out = []
  // root null: the person's file only
  for (const [file, scope] of [...(root ? [[projectHooksFile(root), "project"]] : []), [personalHooksFile(home), "personal"], ...pluginHooksFiles(home).map((f) => [f, "plugin"])]) {
    if (!existsSync(file)) continue
    try {
      const parsed = parseHooks(readFileSync(file, "utf8"))
      out.push({ file, scope, trusted: isTrusted(file, home), parsed })
    } catch (error) {
      out.push({ file, scope, trusted: false, error: error.message })
    }
  }
  return out
}

/** The trusted hooks for one event and tool, in file order */
export function hooksFor(files, event, tool = "") {
  const list = []
  for (const f of files) {
    if (!f.trusted || !f.parsed) continue
    for (const group of f.parsed.hooks[event] ?? []) if (event !== "PreToolUse" && event !== "PostToolUse" ? true : group.matches(tool)) for (const h of group.hooks) list.push({ ...h, file: f.file })
  }
  return list
}

const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`
const psQuote = (text) => `'${String(text).replace(/'/g, "''")}'`

/**
 * The command line the session's shell runs: the payload on stdin, the hook's variables set.
 * The payload's tool input is redacted.
 * With `inline: true`, returns `{ line, stdin, cleanup }` so the shell pipes stdin directly without
 * writing to /tmp (Linux bwrap mounts a fresh tmpfs over /tmp in workspace-write mode) and uses
 * PowerShell variable syntax on Windows.
 */
export function hookCommand({ command, payload, path, dir = tmpdir(), platform = process.platform, inline = false }) {
  if (inline) {
    const stdin = JSON.stringify(payload)
    if (platform === "win32") {
      const vars = [`$env:KRIYA_HOOK_EVENT=${psQuote(payload.hook_event_name)}`, `$env:CLAUDE_PROJECT_DIR=${psQuote(payload.cwd)}`, ...(path ? [`$env:KRIYA_HOOK_PATH=${psQuote(path)}`] : [])]
      return { line: `${vars.join("; ")}; ${command}`, stdin, cleanup: () => {} }
    }
    const vars = [`export KRIYA_HOOK_EVENT=${quote(payload.hook_event_name)}`, `export CLAUDE_PROJECT_DIR=${quote(payload.cwd)}`, ...(path ? [`export KRIYA_HOOK_PATH=${quote(path)}`] : [])]
    return { line: `${vars.join("; ")}; ( ${command}\n)`, stdin, cleanup: () => {} }
  }
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `kriya-hook-${randomUUID()}.json`)
  writeFileSync(file, JSON.stringify(payload), { mode: 0o600 })
  const vars = [`export KRIYA_HOOK_EVENT=${quote(payload.hook_event_name)}`, `export CLAUDE_PROJECT_DIR=${quote(payload.cwd)}`, ...(path ? [`export KRIYA_HOOK_PATH=${quote(path)}`] : [])]
  return { line: `${vars.join("; ")}; ( ${command}\n) < ${quote(file)}`, cleanup: () => rmSync(file, { force: true }) }
}

/** The JSON a hook reads on stdin (Claude Code's field names, plus Kriya's) */
export function hookPayload({ event, session, cwd, tool, input, prompt, output }) {
  // Redacted; when redaction leaves no valid JSON (a key's value replaced), the hook gets the redacted text
  const json = redact(JSON.stringify(input ?? null))
  let toolInput = json.slice(0, 20_000)
  try {
    if (json.length <= 20_000) toolInput = JSON.parse(json)
  } catch {}
  return {
    hook_event_name: event,
    session_id: session,
    cwd,
    ...(tool !== undefined && { tool_name: tool, tool_input: toolInput }),
    ...(prompt !== undefined && { prompt: String(prompt).slice(0, 20_000) }),
    ...(output !== undefined && { tool_response: redact(String(output)).slice(0, 20_000) }),
  }
}

/**
 * Runs one event's hooks one after another through `run` (the session's shell). Each hook process at
 * most once per call. @returns {{ blocked?: string, text: string, ran: number, failed: { command: string, code: number | null, timedOut?: boolean }[] }}
 */
export async function runHooks(list, { payload, path, run, limit }) {
  let text = ""
  const failed = []
  let ran = 0
  for (const h of list) {
    const { line, stdin, cleanup } = hookCommand({ command: h.command, payload, path, inline: true })
    let result
    try {
      result = await run(line, { timeoutMs: h.timeout * 1000, stdin })
    } catch (error) {
      result = { exitCode: null, stdout: "", stderr: String(error?.message ?? error) }
    } finally {
      cleanup()
    }
    ran++
    if (result.exitCode === 2) return { blocked: (String(result.stderr ?? "").trim() || "A hook blocked this.").slice(0, LIMITS.reason), text, ran, failed }
    if (result.exitCode !== 0) failed.push({ command: h.command.slice(0, 80), code: result.exitCode ?? null, ...(result.timedOut && { timedOut: true }) })
    else if (result.stdout?.trim()) text = `${text}${text ? "\n" : ""}${result.stdout.trim()}`
  }
  return { text: text.slice(0, limit), ran, failed }
}

/** For `kriya hooks import`: the `hooks` section of a Claude Code settings file, checked, as Kriya's file text */
export function importFrom(settingsText) {
  let value
  try {
    value = JSON.parse(settingsText)
  } catch {
    throw new HooksError("That settings file isn't JSON.")
  }
  if (!value?.hooks) throw new HooksError('That file has no "hooks" section.')
  const text = `${JSON.stringify({ hooks: value.hooks }, null, 2)}\n`
  return { text, parsed: parseHooks(text) }
}

/** Every command a file would run, for the person to read before trusting it */
export const commandsOf = (parsed) => Object.entries(parsed.hooks).flatMap(([event, groups]) => groups.flatMap((g) => g.hooks.map((h) => ({ event, matcher: g.matcher || "*", command: h.command, timeout: h.timeout }))))
