import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

import { EXIT_CHECKS, VERIFY_RANK } from "./mode-catalog.js"
import { kriyaHome } from "./paths.js"
import { projectRoot } from "./skill-switches.js"

// Custom modes (Harness 3.0 HX5, MODES §6; part of modes3).
// A Markdown file with frontmatter in `.kriya/modes/<id>.md` (project) or `~/.kriya/modes/<id>.md`
// (personal). `narrow(base, custom)` builds the mode from a built-in one and can only take away:
// more hidden tools, a stricter verification, more exit checks, fewer engines, a path scope, and guidance. No field
// exists for permission, model, MCP servers, hooks, gates, approvals or URLs, and any unknown field
// refuses the whole file. Files are read when a session starts, never mid-turn, so an agent that
// edits one can't widen its own session (and the edit is still narrow-only for the next).

export const FIELDS = Object.freeze(["id", "label", "description", "base", "effort", "hide", "verify", "paths", "engines", "exit"])
export const MAX_BODY = 1500
export const ID = /^[a-z][a-z0-9_-]*$/
const LEVELS = ["low", "medium", "high", "max"]
// Engines a custom mode may add beyond its base's (MODES §6 rule 4); best-of-n at most 2
const ADDABLE = ["critic", "best-of-n"]

export class CustomModeError extends Error {}

/** `---` frontmatter and body; values are a string, a number or a [list] of strings */
export function parseModeFile(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(text ?? ""))
  if (!match) throw new CustomModeError("no frontmatter: the file starts with --- lines")
  const front = {}
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (!kv) throw new CustomModeError(`can't read the line "${line.slice(0, 60)}"`)
    const [, key, raw] = kv
    if (Object.hasOwn(front, key)) throw new CustomModeError(`${key} is given twice`)
    front[key] = value(raw.trim())
  }
  return { front, body: match[2].trim() }
}

const unquote = (s) => (/^(["']).*\1$/.test(s) ? s.slice(1, -1) : s)
function value(raw) {
  if (raw.startsWith("[")) {
    if (!raw.endsWith("]")) throw new CustomModeError(`a list must close with ]: ${raw.slice(0, 60)}`)
    const inner = raw.slice(1, -1).trim()
    return inner ? inner.split(",").map((s) => unquote(s.trim())).filter(Boolean) : []
  }
  return unquote(raw)
}

/**
 * The mode a custom file defines, narrowed from its base. Throws CustomModeError with the reason.
 * @param {{ label: string, what: string, effort: (r: string) => string, engines: string[], deny: Function, readOnly?: boolean, verify?: string, contract?: string, guidance: string }} base the built-in mode object
 * @param {{ front: Record<string, unknown>, body: string }} custom
 */
export function narrow(base, { front, body }, baseName = String(front.base)) {
  const unknown = Object.keys(front).filter((k) => !FIELDS.includes(k))
  if (unknown.length) throw new CustomModeError(`unknown field${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")}: custom modes can't set ${unknown.join(", ")}`)
  if (!base) throw new CustomModeError(`base ${front.base ?? "(missing)"} is not a built-in mode`)
  if (typeof front.id !== "string" || !ID.test(front.id)) throw new CustomModeError("id must match ^[a-z][a-z0-9_-]*$")
  if (body.length > MAX_BODY) throw new CustomModeError(`the guidance is ${body.length} characters; the limit is ${MAX_BODY}`)
  const list = (key) => {
    const v = front[key] ?? []
    if (!Array.isArray(v) || v.some((s) => typeof s !== "string")) throw new CustomModeError(`${key} must be a [list]`)
    return v
  }
  const hide = list("hide")
  const paths = list("paths")
  const exit = list("exit")
  const noCheck = exit.filter((name) => !EXIT_CHECKS.includes(name))
  if (noCheck.length) throw new CustomModeError(`unknown exit check${noCheck.length > 1 ? "s" : ""} ${noCheck.join(", ")}: exit takes ${EXIT_CHECKS.join(", ")}`)
  const baseVerify = base.verify ?? "none"
  const verify = front.verify === undefined ? baseVerify : String(front.verify)
  if (!Object.hasOwn(VERIFY_RANK, verify)) throw new CustomModeError(`verify must be one of ${Object.keys(VERIFY_RANK).join(", ")}`)
  if (VERIFY_RANK[verify] < VERIFY_RANK[baseVerify]) throw new CustomModeError(`verify ${verify} is looser than ${baseName}'s ${baseVerify}`)
  const engines = front.engines === undefined ? base.engines : list("engines")
  const extra = engines.filter((e) => !base.engines.includes(e))
  const bad = extra.filter((e) => !ADDABLE.includes(e.replace(/:\d+$/, "")))
  if (bad.length) throw new CustomModeError(`engine${bad.length > 1 ? "s" : ""} ${bad.join(", ")} ${bad.length > 1 ? "aren't" : "isn't"} in ${baseName}`)
  const n = engines.map((e) => /^best-of-n(?::(\d+))?$/.exec(e)).find(Boolean)
  if (n && Number(n[1] ?? 2) > 2) throw new CustomModeError("best-of-n is at most 2 in a custom mode")
  if (front.effort !== undefined && !LEVELS.includes(String(front.effort))) throw new CustomModeError(`effort must be one of ${LEVELS.join(", ")}`)
  const label = String(front.label ?? front.id).slice(0, 40)
  return Object.freeze({
    label,
    what: String(front.description ?? `Based on ${base.label}.`).slice(0, 160),
    group: "Yours",
    base: baseName,
    custom: true,
    effort: front.effort === undefined ? base.effort : () => String(front.effort),
    engines: Object.freeze([...engines]),
    // The base's hidden tools, always, plus the file's: a custom mode can only hide more
    deny: (names, where) => [...new Set([...base.deny(names, where), ...names.filter((name) => hide.some((h) => h === name || (h.endsWith("*") && name.startsWith(h.slice(0, -1)))))])],
    readOnly: base.readOnly === true,
    verify,
    contract: base.contract ?? "none",
    // The base's own, always, plus the file's
    exit: Object.freeze([...new Set([...(base.exit ?? []), ...exit])]),
    paths: Object.freeze([...paths]),
    guidance: body ? `${base.guidance}\n\n${label} (a mode you defined, based on ${base.label}):\n${body}` : base.guidance,
  })
}

/** Every `<id>.md` in one modes folder */
const modeFiles = (dir) => {
  try {
    return readdirSync(dir)
      .filter((f) => {
        // A file removed (or unreadable) between the listing and the stat is skipped, not the whole folder
        try {
          return f.endsWith(".md") && statSync(join(dir, f)).isFile()
        } catch {
          return false
        }
      })
      .map((f) => join(dir, f))
  } catch {
    return []
  }
}

/**
 * The custom modes for a project folder: project files beat personal ones of the same id; each file
 * checked on its own (one bad file never hides the others).
 * @param {(name: string) => object | undefined} builtIn a built-in mode by name
 * @returns {{ modes: Record<string, object>, refused: { file: string, reason: string }[], shadowed: { file: string, by: string }[] }}
 */
export function loadCustomModes(cwd, builtIn, { home = kriyaHome(), reserved = [] } = {}) {
  const modes = {}
  const refused = []
  const shadowed = []
  const where = {}
  const root = cwd ? projectRoot(cwd) : undefined
  for (const [scope, dir] of [["project", root && join(root, ".kriya", "modes")], ["personal", join(home, "modes")]]) {
    if (!dir || !existsSync(dir)) continue
    for (const file of modeFiles(dir)) {
      try {
        const parsed = parseModeFile(readFileSync(file, "utf8"))
        const id = String(parsed.front.id ?? "")
        if (`${id}.md` !== file.split(/[\\/]/).pop()) throw new CustomModeError(`id ${id || "(missing)"} must match the file name`)
        if (builtIn(id) || reserved.includes(id)) throw new CustomModeError(`${id} is a built-in name`)
        if (Object.hasOwn(modes, id)) {
          shadowed.push({ file, by: where[id] })
          continue
        }
        modes[id] = Object.freeze({ ...narrow(builtIn(String(parsed.front.base)), parsed), scope, file })
        where[id] = file
      } catch (error) {
        refused.push({ file, reason: error instanceof CustomModeError ? error.message : `can't read it (${error.code ?? error.message})` })
      }
    }
  }
  return { modes, refused, shadowed }
}
