import { isAbsolute, relative, resolve, sep } from "node:path"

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

/** A path inside root, made relative; undefined when it isn't absolute or isn't inside */
export function insidePath(root, value) {
  if (typeof value !== "string" || !isAbsolute(value) || !root) return undefined
  const rel = relative(resolve(root), resolve(value))
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return rel === "" ? "." : undefined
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
  for (const [key, value] of Object.entries(out)) {
    if (CONTENT.has(key)) continue
    // Nested JSON strings in a Kriya tool's object or array fields
    if (isKriya(name) && typeof value === "string" && ["object", "array"].includes(properties?.[key]?.type) && /^[[{]/.test(value.trim())) {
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

const errorText = (result) =>
  (result?.content ?? [])
    .filter((b) => b?.type === "text")
    .map((b) => b.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, 300)

/**
 * tools/post-execute (tool-repair): a failed call whose valid form code can derive gets that form back
 * instead of the bare error; an unknown tool close to a real one gets "did you mean".
 * @param {{ root: (exec: any) => Promise<string | undefined>, schema: (name: string) => any, names: () => string[], note?: (exec: any, fields: any) => void }} host
 */
export function repairHook(host) {
  const counts = new WeakMap()
  return async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== "accept" || !result?.isError || !exec.agent || Object.hasOwn(decision, "content")) return decision
    const names = host.names()
    const failure = errorText(result)
    let text
    let kinds
    if (!names.includes(exec.name)) {
      const near = closest(exec.name, names)
      if (!near) return decision
      kinds = ["tool-name"]
      text = `There is no tool \`${exec.name}\`. Did you mean \`${near}\`?`
    } else {
      const repaired = repairArgs({ name: exec.name, args: exec.arguments, root: await host.root(exec).catch(() => undefined), properties: host.schema(exec.name)?.parameters?.properties })
      if (!repaired) return decision
      kinds = [...new Set(repaired.repairs.map((r) => r.kind))]
      const dropped = repaired.repairs.filter((r) => r.kind === "unknown-field").map((r) => r.field)
      text = [
        `This call failed: ${failure || "invalid arguments"}`,
        `Kriya repaired its arguments by code (${kinds.join(", ")}${dropped.length ? `; dropped: ${dropped.join(", ")}` : ""}). Call \`${exec.name}\` again with exactly these arguments:`,
        JSON.stringify(repaired.args).slice(0, 4000),
      ].join("\n")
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
    return { ...decision, content: [{ type: "text", text: [text, ...hints.filter(Boolean)].join("\n\n") }] }
  }
}

// One short hint, once per kind, on the third repair of that kind in a session
export const HINTS = Object.freeze({
  "absolute-path": "Hint: give paths relative to the project folder.",
  "json-string": "Hint: send objects and lists as JSON values, not as strings.",
  "unknown-field": "Hint: use only the fields a tool's schema lists.",
  default: "Hint: include every field the tool documents.",
  "tool-name": "Hint: call tools only by the exact names you were given.",
})
