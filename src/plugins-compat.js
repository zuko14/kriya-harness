import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, join, relative, resolve, sep } from "node:path"

import { AgentError, parseAgent } from "./agents.js"
import { NAME as COMMAND_NAME, RESERVED_COMMANDS } from "./commands.js"
import { parseHooks } from "./hooks.js"
import { linkSkills, unlinkSkill } from "./local-skills.js"
import { addServer, readServers, removeServer } from "./my-mcp.js"
import { kriyaHome } from "./paths.js"

// Claude Code-compatible plugins (Harness 3.0 HX14; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// CONNECTIVITY.md §3). `kriya plugins add <folder>` reads a local folder the person cloned (Kriya
// downloads nothing and runs nothing) in Claude Code's layout and copies what Kriya understands:
// skills linked as `kriya skills link` does, commands as /<plugin>-<name>, agents through src/agents.js's
// checks, hooks copied untrusted (they run only after `kriya hooks trust`), MCP servers added at trust
// "ask". Everything else is listed as unsupported. A manifest lets `kriya plugins remove` take every part
// back out. Instructions: DSH's agent-instructions already loads CLAUDE.md when AGENTS.md is missing
// (HXS-9), so `cc-compat` only reports which file is used.

export const PLUGIN_NAME = /^[a-z][a-z0-9-]{0,39}$/
const KNOWN = new Set([".claude-plugin", "skills", "commands", "agents", "hooks", ".mcp.json", "README.md", "LICENSE", "LICENSE.md", ".git", ".gitignore"])

export class PluginsError extends Error {}

export const pluginsDir = (home = kriyaHome()) => join(home, "plugins")
const manifestFile = (name, home) => join(pluginsDir(home), name, "manifest.json")

const files = (dir, ext) => {
  const out = []
  const walk = (d, depth) => {
    let names = []
    try {
      names = readdirSync(d).sort()
    } catch {
      return
    }
    for (const n of names) {
      const p = join(d, n)
      const st = statSync(p, { throwIfNoEntry: false })
      if (st?.isDirectory() && depth < 3) walk(p, depth + 1)
      else if (st?.isFile() && n.endsWith(ext) && st.size <= 256 * 1024) out.push(p)
    }
  }
  walk(dir, 0)
  return out
}

/** The plugin's name from .claude-plugin/plugin.json, lowercased to Kriya's pattern */
export function pluginName(folder) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(folder, ".claude-plugin", "plugin.json"), "utf8"))
  } catch {
    throw new PluginsError(`${folder} has no .claude-plugin/plugin.json: is it a Claude Code plugin folder?`)
  }
  const name = String(manifest?.name ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  if (!PLUGIN_NAME.test(name)) throw new PluginsError(`The plugin's name "${manifest?.name}" can't be used.`)
  return name
}

/**
 * What adding would do, without writing anything (the person reads it first).
 * @returns {{ name: string, skills: string[], commands: { name: string, file: string }[], agents: { name: string, file: string }[], hooks: string | null, mcp: { id: string, server: object }[], skipped: { part: string, reason: string }[], unsupported: string[] }}
 */
export function planPlugin(folder) {
  const from = resolve(folder)
  const name = pluginName(from)
  const plan = { name, folder: from, skills: [], commands: [], agents: [], hooks: null, mcp: [], skipped: [], unsupported: [] }
  for (const entry of readdirSync(from)) if (!KNOWN.has(entry)) plan.unsupported.push(entry)
  const skills = join(from, "skills")
  if (existsSync(skills)) plan.skills = readdirSync(skills).filter((n) => existsSync(join(skills, n, "SKILL.md")))
  for (const file of files(join(from, "commands"), ".md")) {
    const rel = relative(join(from, "commands"), file).slice(0, -3).split(sep).join("-")
    const cmd = `${name}-${rel}`.toLowerCase()
    if (!COMMAND_NAME.test(cmd) || RESERVED_COMMANDS.includes(cmd)) plan.skipped.push({ part: `commands/${relative(join(from, "commands"), file)}`, reason: `/${cmd} isn't a valid command name` })
    else plan.commands.push({ name: cmd, file })
  }
  for (const file of files(join(from, "agents"), ".md")) {
    try {
      const def = parseAgent(readFileSync(file, "utf8"), { file: basename(file) })
      plan.agents.push({ name: def.name, file })
    } catch (error) {
      plan.skipped.push({ part: `agents/${basename(file)}`, reason: error instanceof AgentError ? error.message : "unreadable" })
    }
  }
  const hooks = join(from, "hooks", "hooks.json")
  if (existsSync(hooks))
    try {
      parseHooks(readFileSync(hooks, "utf8"))
      plan.hooks = hooks
    } catch (error) {
      plan.skipped.push({ part: "hooks/hooks.json", reason: error.message })
    }
  const mcp = join(from, ".mcp.json")
  if (existsSync(mcp)) {
    let servers = {}
    try {
      servers = JSON.parse(readFileSync(mcp, "utf8"))?.mcpServers ?? {}
    } catch {
      plan.skipped.push({ part: ".mcp.json", reason: "not JSON" })
    }
    for (const [key, s] of Object.entries(servers)) {
      const id = `${name}-${key}`.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 32)
      const server = s?.url ? { id, transport: "http", url: s.url, trust: "ask" } : { id, transport: "stdio", command: s?.command, args: s?.args ?? [], env: Object.keys(s?.env ?? {}), trust: "ask" }
      plan.mcp.push({ id, server })
    }
  }
  return plan
}

/** Copies the plan's parts; nothing is executed. @returns the manifest written */
export function addPlugin(folder, { home = kriyaHome() } = {}) {
  const plan = planPlugin(folder)
  if (existsSync(manifestFile(plan.name, home))) throw new PluginsError(`${plan.name} is already added; kriya plugins remove ${plan.name} first.`)
  const done = { name: plan.name, folder: plan.folder, at: new Date().toISOString(), skills: [], commands: [], agents: [], hooks: null, mcp: [], skipped: [...plan.skipped], unsupported: plan.unsupported }
  if (plan.skills.length)
    try {
      const { linked } = linkSkills(join(plan.folder, "skills"), plan.skills)
      done.skills = linked ?? plan.skills
    } catch (error) {
      done.skipped.push({ part: "skills", reason: error.message })
    }
  for (const c of plan.commands) {
    const to = join(home, "commands", plan.name, `${c.name.slice(plan.name.length + 1)}.md`)
    mkdirSync(join(to, ".."), { recursive: true })
    copyFileSync(c.file, to)
    done.commands.push({ name: c.name, file: to })
  }
  // Kriya's agent folder is flat: <plugin>-<file>.md
  for (const a of plan.agents) {
    const to = join(home, "agents", `${plan.name}-${basename(a.file)}`)
    mkdirSync(join(to, ".."), { recursive: true })
    copyFileSync(a.file, to)
    done.agents.push({ name: a.name, file: to })
  }
  if (plan.hooks) {
    const to = join(pluginsDir(home), plan.name, "hooks.json")
    mkdirSync(join(to, ".."), { recursive: true })
    copyFileSync(plan.hooks, to)
    done.hooks = to
  }
  for (const m of plan.mcp)
    try {
      addServer(m.server, home)
      done.mcp.push(m.id)
    } catch (error) {
      done.skipped.push({ part: `.mcp.json ${m.id}`, reason: error.message })
    }
  mkdirSync(join(pluginsDir(home), plan.name), { recursive: true })
  writeFileSync(manifestFile(plan.name, home), `${JSON.stringify(done, null, 2)}\n`, { mode: 0o600 })
  return done
}

export function listPlugins(home = kriyaHome()) {
  let names = []
  try {
    names = readdirSync(pluginsDir(home)).filter((n) => existsSync(manifestFile(n, home)))
  } catch {}
  return names.map((n) => JSON.parse(readFileSync(manifestFile(n, home), "utf8")))
}

/** Takes every copied part back out */
export function removePlugin(name, { home = kriyaHome() } = {}) {
  if (!PLUGIN_NAME.test(String(name)) || !existsSync(manifestFile(name, home))) throw new PluginsError(`There's no plugin ${name}; kriya plugins lists them.`)
  const m = JSON.parse(readFileSync(manifestFile(name, home), "utf8"))
  for (const c of m.commands ?? []) rmSync(c.file, { force: true })
  rmSync(join(home, "commands", name), { recursive: true, force: true })
  for (const a of m.agents ?? []) rmSync(a.file, { force: true })
  for (const s of m.skills ?? [])
    try {
      unlinkSkill(s)
    } catch {}
  for (const id of m.mcp ?? []) if (readServers(home).some((s) => s.id === id)) removeServer(id, home)
  rmSync(join(pluginsDir(home), name), { recursive: true, force: true })
  return m
}

/** Which project instructions file DSH loads (HXS-9): AGENTS.md, else CLAUDE.md, else none */
export function instructionsFile(root) {
  if (existsSync(join(root, "AGENTS.md"))) return "AGENTS.md"
  if (existsSync(join(root, "CLAUDE.md"))) return "CLAUDE.md"
  return null
}
