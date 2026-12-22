import { homedir } from "node:os"
import { isAbsolute, relative, resolve, sep } from "node:path"

import { canonicalPath } from "./skill-switches.js"

// Tool-call repair (Harness 3.0 HX11, switch tool-repair; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §4, fixes HXF-12). Small models send
// absolute paths, objects as JSON strings, invented fields and near-miss tool names. DSH
// deliberately lets no listener rewrite a call's arguments (dsh-tools: "tools/pre-execute
// deliberately cannot rewrite exec.arguments"; HXR-37), so the repair is a reply, not a rewrite:
// when a call failed and code can derive the valid call, the failure's text is replaced by the
// repaired arguments, to send again as they are. Deterministic, recorded, and never: content of a
// write, invented values, or more than path normalisation for an MCP tool.

export const HINT_AFTER = 3
// Fields whose value is what a write writes: never touched by a repair
const CONTENT = new Set(["content", "new_string", "old_string", "text", "code", "patch", "body", "message"])
// Fields that hold a project path (DSH's file tools and Kriya's)
const PATH_FIELDS = new Set(["file_path", "path", "paths", "files", "workdir", "cwd", "dir"])
// Kriya tools' documented defaults (filled when missing); kriya_swarm parts by name
export const DEFAULTS = Object.freeze({
  kriya_swarm: { parts: { done_when: "the project's check passes" } },
})
const isKriya = (name) => /^kriya_/.test(String(name))
const isMcp = (name) => String(name).startsWith("mcp__")
// DSH's file tools take `file_path`; small models send these names for it (seen live: read({ filePath }) three times)
const FILE_TOOLS = new Set(["read", "edit", "write"])
const FILE_ALIASES = ["filePath", "filepath", "file", "path"]
// Nested JSON strings are parsed for Kriya's tools and rea_call's `args` object
const nestedJson = (name, key) => isKriya(name) || (name === "rea_call" && key === "args")
// Beyond this, the repaired call isn't quoted back (cut JSON would be invalid): the repairs are listed instead
export const QUOTE_LIMIT = 4000

/** A path inside root, made relative; undefined when it isn't absolute or isn't inside */
export function insidePath(root, value) {
  if (typeof value !== "string" || !isAbsolute(value) || !root) return undefined
  // Canonical on both sides: a symlinked root (/var vs /private/var) or a Windows 8.3 name still matches
  const rel = relative(canonicalPath(root), canonicalPath(value))
  if (!rel || /^\.\.(?:[\\/]|$)/.test(rel) || isAbsolute(rel)) return rel === "" ? "." : undefined
  return rel.split(sep).join("/")
}

/** Levenshtein distance, small strings only */
export function distance(a, b) {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > 3) return 99
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const row = [i]
    for (let j = 1; j <= n; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = row
  }
  return prev[n]
}

/**
 * The real tool a near-miss name meant, else undefined: the same name in other case, Kriya's own name
 * without its `kriya_` prefix, or a typo (distance 1 for names under 6 letters, 2 above). Never a
 * different tool that merely ends the same way (a hidden `read` is not `browser_read`).
 */
export function closest(name, known) {
  const n = String(name ?? "").toLowerCase()
  let best
  let score = 3
  for (const k of known) {
    const lower = k.toLowerCase()
    const d = lower === n ? 0 : lower === `kriya_${n}` || n === `kriya_${lower}` ? 1 : distance(n, lower)
    if (d < score) [best, score] = [k, d]
  }
  const limit = n.length < 6 ? 1 : 2
  return score <= limit && best !== name ? best : undefined
}

const fixPaths = (root, value, repairs, key) => {
  if (Array.isArray(value)) return value.map((v) => fixPaths(root, v, repairs, key))
  const rel = insidePath(root, value)
  if (rel === undefined) return value
  repairs.push({ kind: "absolute-path", field: key })
  return rel
}

/**
 * The repaired arguments of one call, or undefined when code can't derive a different valid call.
 * @param {{ name: string, args: any, root?: string, properties?: Record<string, any> }} call
 * @returns {{ args: any, repairs: { kind: string, field?: string }[] } | undefined}
 */
export function repairArgs({ name, args, root, properties }) {
  const repairs = []
  let out = args
  // A JSON object sent as a string: parsed once (Kriya tools)
  if (isKriya(name) && typeof out === "string") {
    try {
      const parsed = JSON.parse(out)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out = parsed
        repairs.push({ kind: "json-string" })
      }
    } catch {
      return undefined
    }
  }
  if (!out || typeof out !== "object" || Array.isArray(out)) return repairs.length ? { args: out, repairs } : undefined
  out = { ...out }
  // A file tool's path under another name: renamed (only when file_path is missing and the schema has no such field)
  if (FILE_TOOLS.has(name) && out.file_path === undefined)
    for (const alias of FILE_ALIASES)
      if (typeof out[alias] === "string" && out[alias] && !(properties && Object.hasOwn(properties, alias))) {
        out.file_path = out[alias]
        delete out[alias]
        repairs.push({ kind: "alias", field: alias, to: "file_path" })
        break
      }
  for (const [key, value] of Object.entries(out)) {
    if (CONTENT.has(key)) continue
    // Nested JSON strings in a Kriya tool's object or array fields (and rea_call's args)
    if (nestedJson(name, key) && typeof value === "string" && ["object", "array"].includes(properties?.[key]?.type) && /^[[{]/.test(value.trim())) {
      try {
        out[key] = JSON.parse(value)
        repairs.push({ kind: "json-string", field: key })
        continue
      } catch {
        // Not JSON after all: left as sent
      }
    }
    if (PATH_FIELDS.has(key)) out[key] = fixPaths(root, value, repairs, key)
  }
  if (!isMcp(name) && isKriya(name)) {
    // An unknown field on a Kriya tool: dropped (only when the schema is known)
    if (properties)
      for (const key of Object.keys(out))
        if (!Object.hasOwn(properties, key)) {
          delete out[key]
          repairs.push({ kind: "unknown-field", field: key })
        }
    // Documented defaults for missing fields
    for (const [field, fill] of Object.entries(DEFAULTS[name] ?? {}))
      if (Array.isArray(out[field]))
        out[field] = out[field].map((part) => {
          if (!part || typeof part !== "object") return part
          const next = { ...part }
          for (const [k, v] of Object.entries(fill))
            if (next[k] === undefined || next[k] === "") {
              next[k] = v
              repairs.push({ kind: "default", field: `${field}.${k}` })
            }
          return next
        })
  }
  if (isMcp(name)) {
    // MCP tools: path normalisation only
    const paths = repairs.filter((r) => r.kind === "absolute-path")
    return paths.length ? { args: out, repairs: paths } : undefined
  }
  return repairs.length ? { args: out, repairs } : undefined
}

/**
 * What to tell the model when no repaired call can be derived but the failure says what to do: rea_call without
 * `tool`, a call that arrived empty or with its fields inside one another, or glob refused by the system after searching the whole home folder. Undefined otherwise.
 * @returns {{ kind: string, text: string } | undefined}
 */
export function guidance({ name, args, failure = "", root, home = homedir() }) {
  if (name === "rea_call" && (typeof args?.tool !== "string" || !args.tool.trim()))
    return { kind: "rea-tool", text: 'rea_call needs `tool`: the exact name of an REA tool. Call rea_tools({ "query": "<what you need>" }) to find it, rea_tools({ "tool": "<name>" }) for its input schema, then rea_call({ "tool": "<name>", "args": { … } }).' }
  // A provider's own markup between the fields: the ones after it end up as text inside one of them
  for (const [field, value] of Object.entries(args && typeof args === "object" ? args : {})) {
    const inside = typeof value === "string" ? [...value.matchAll(/<arg_key>(\w+)<\/arg_key>/g)].map((m) => `\`${m[1]}\``) : []
    if (inside.length)
      return { kind: "swallowed", text: `${inside.join(", ")} arrived as text inside \`${field}\`, not as ${inside.length === 1 ? "a field" : "fields"} of the call. Call \`${name}\` again with one JSON object: \`${field}\` with only its own text, and ${inside.length === 1 ? "that one as its" : "each of those as its"} own field.` }
  }
  // Arguments that aren't JSON arrive as {}: cut off at the output limit, or a provider's own markup mixed in
  const missing = args && typeof args === "object" && !Object.keys(args).length ? [...String(failure).matchAll(/missing required property "([^"]+)"/g)].map((m) => `\`${m[1]}\``) : []
  if (missing.length)
    return { kind: "empty-call", text: `Your call arrived with no arguments at all, so what you sent wasn't complete JSON: it was cut off at the output limit, or another format was mixed in. Call \`${name}\` again with one JSON object that has only ${missing.join(", ")}. If it arrives empty again, don't repeat it: ${FILE_TOOLS.has(name) ? "change the file another way (a smaller edit, the whole file with `write`, or a short shell command)" : "do it in smaller parts or with another tool"}.` }
  if (name === "glob" && /operation not permitted|EPERM|EACCES|permission denied/i.test(failure)) {
    const base = root ?? home
    const searched = typeof args?.path === "string" && args.path ? resolve(base, args.path) : base
    const rel = relative(searched, resolve(home))
    // The home folder itself or a folder above it: the system's protected folders (macOS Library containers) refuse
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)))
      return { kind: "glob-scope", text: `glob searched ${rel === "" ? "the whole home folder" : searched}, where the system refuses some folders (Operation not permitted). Call glob again with \`path\` set to the project's folder or a narrower one${root && resolve(root) !== resolve(home) ? ` (this project: ${root})` : ""}, and a pattern for the files you need.` }
  }
  return undefined
}

/** One repair as an instruction, for a call too long to quote back */
const describe = (r, args) =>
  r.kind === "alias"
    ? `rename \`${r.field}\` to \`${r.to}\``
    : r.kind === "absolute-path"
      ? `give \`${r.field}\` relative to the project folder: ${JSON.stringify(args?.[r.field]).slice(0, 300)}`
      : r.kind === "json-string"
        ? r.field
          ? `send \`${r.field}\` as a JSON value, not a string`
          : "send the arguments as a JSON object, not a string"
        : r.kind === "unknown-field"
          ? `drop \`${r.field}\``
          : `fill \`${r.field}\` with its documented default`

const errorText = (result) =>
  (result?.content ?? [])
    .filter((b) => b?.type === "text")
    .map((b) => b.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, 300)

// DSH's file tools take absolute paths too (its fs backend resolves both), so when the failure is about the file or
// the text, the path's form isn't what to fix: the tool's own error stands, or the model resends the same failing call
const NOT_THE_PATH = /not found|no such file|ENOENT|EISDIR|is a directory|changed since|been read|read it first|old_string|new_string|more than once|exactly once|matches/i

/**
 * tools/post-execute (tool-repair): a failed call whose valid form code can derive gets that form back
 * instead of the bare error; an unknown tool close to a real one gets "did you mean".
 * Names and schemas are the calling agent's own view (`exec` is passed), so a hidden tool is never suggested.
 * Another listener's content is kept: the repair is added after it. Arguments are never rewritten (HXR-37).
 * @param {{ root: (exec: any) => Promise<string | undefined>, schema: (name: string, exec?: any) => any, names: (exec?: any) => string[], load?: (name: string, exec: any) => object | undefined, note?: (exec: any, fields: any) => void }} host
 */
export function repairHook(host) {
  const counts = new WeakMap()
  return async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== "accept" || !result?.isError || !exec.agent) return decision
    const names = host.names(exec)
    const failure = errorText(result)
    let text
    let kinds
    if (!names.includes(exec.name)) {
      // A connector's tool that tool_search lists but hasn't loaded: loaded now, for the agent that may search
      const parameters = names.includes("tool_search") ? host.load?.(exec.name, exec) : undefined
      const near = parameters ? undefined : closest(exec.name, names)
      if (!parameters && !near) return decision
      kinds = [parameters ? "not-loaded" : "tool-name"]
      text = parameters ? `\`${exec.name}\` wasn't loaded yet, so nothing ran. It is now: call it again in your next step. Its parameters: ${JSON.stringify(parameters).slice(0, 2000)}` : `There is no tool \`${exec.name}\`. Did you mean \`${near}\`?`
    } else {
      const root = await host.root(exec).catch(() => undefined)
      const repaired = repairArgs({ name: exec.name, args: exec.arguments, root, properties: host.schema(exec.name, exec)?.parameters?.properties })
      if (repaired && FILE_TOOLS.has(exec.name) && NOT_THE_PATH.test(failure) && repaired.repairs.every((r) => r.kind === "absolute-path")) return decision
      if (!repaired) {
        const guide = guidance({ name: exec.name, args: exec.arguments, failure, root })
        if (!guide) return decision
        kinds = [guide.kind]
        text = `This call failed: ${failure || "invalid arguments"}\n${guide.text}`
      } else {
        kinds = [...new Set(repaired.repairs.map((r) => r.kind))]
        const dropped = repaired.repairs.filter((r) => r.kind === "unknown-field").map((r) => r.field)
        const json = JSON.stringify(repaired.args)
        text =
          json.length > QUOTE_LIMIT
            ? [
                `This call failed: ${failure || "invalid arguments"}`,
                `Kriya found what to fix by code (${kinds.join(", ")}). The arguments are too long to quote back: call \`${exec.name}\` again with the same arguments, corrected:`,
                ...[...new Set(repaired.repairs.map((r) => `- ${describe(r, repaired.args)}`))],
              ].join("\n")
            : [
                `This call failed: ${failure || "invalid arguments"}`,
                `Kriya repaired its arguments by code (${kinds.join(", ")}${dropped.length ? `; dropped: ${dropped.join(", ")}` : ""}). Call \`${exec.name}\` again with exactly these arguments:`,
                json,
              ].join("\n")
      }
    }
    const seen = counts.get(exec.agent) ?? new Map()
    counts.set(exec.agent, seen)
    const hints = []
    for (const kind of kinds) {
      const n = (seen.get(kind) ?? 0) + 1
      seen.set(kind, n)
      if (n === HINT_AFTER) hints.push(HINTS[kind])
    }
    host.note?.(exec, { tool: exec.name, repairs: kinds })
    const block = { type: "text", text: [text, ...hints.filter(Boolean)].join("\n\n") }
    // Another listener already shaped the content: the repair comes after it, never instead of it
    return { ...decision, content: Array.isArray(decision.content) ? [...decision.content, block] : [block] }
  }
}

/**
 * tools/post-execute (tool-repair): `read_image` under a model that doesn't declare image input says why, so the
 * model stops retrying a call that can never show it the picture. Unknown modalities: nothing added.
 * @param {{ model: (exec: any) => Promise<{ id: string, image: boolean | undefined } | undefined> }} host
 */
export function visionHook(host) {
  return async (exec, result, next) => {
    const decision = await next()
    if (exec.name !== "read_image" || !exec.agent || decision.kind !== "accept") return decision
    const model = await host.model(exec).catch(() => undefined)
    if (!model || model.image !== false) return decision
    const failure = result?.isError ? errorText(result) : ""
    const text = `${failure ? `This call failed: ${failure}\n` : ""}The current model (${model.id}) doesn't declare image input, so it can't see images. Don't call read_image again in this session: ask the person to switch to a model that takes images, or to describe the image.`
    const block = { type: "text", text }
    return { ...decision, content: Array.isArray(decision.content) ? [...decision.content, block] : [block] }
  }
}

// One short hint, once per kind, on the third repair of that kind in a session
export const HINTS = Object.freeze({
  "absolute-path": "Hint: give paths relative to the project folder.",
  "json-string": "Hint: send objects and lists as JSON values, not as strings.",
  "unknown-field": "Hint: use only the fields a tool's schema lists.",
  default: "Hint: include every field the tool documents.",
  "tool-name": "Hint: call tools only by the exact names you were given.",
  alias: "Hint: use each tool's exact field names (read, edit and write take file_path).",
  "rea-tool": "Hint: find an REA tool with rea_tools before rea_call.",
  "glob-scope": "Hint: give glob a path inside the project.",
})
