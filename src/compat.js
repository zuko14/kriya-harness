// Whether two repositories' copies of a shared interface still fit (Harness 4.0 H4-13), by code. One side provides
// it, the other uses it: everything the user's copy names must be in the provider's, with the same meaning. More on
// the provider's side is fine. JSON is compared by name (OpenAPI, JSON Schema, a contract file, plain JSON); any other
// file must be the same, line ends aside.
// An enum's values count both ways (H4-35, HXR-158): a value the provider dropped breaks whoever sends it, a value it
// added breaks whoever reads it; where the file doesn't say which side an enum is on, both are said.
// shortcut: a field the provider stopped promising inside a $ref elsewhere is not followed; each repository's own
// check is what covers behaviour. Upgrade when a real contract needs it.

const MAX_ISSUES = 20
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)

// Words about an interface, not the interface; only where the object is a schema or an operation
const WORDS = new Set(["description", "title", "summary", "example", "examples", "$comment", "externalDocs", "tags", "version", "deprecated"])
const SCHEMA = ["type", "properties", "$ref", "enum", "const", "items", "anyOf", "oneOf", "allOf", "openapi", "responses", "schema", "content"]
// Under these, keys are names somebody chose: a field called "description" counts
const NAMES = new Set(["properties", "paths", "schemas", "definitions", "$defs", "responses", "headers", "patternProperties"])
// What the user's side sends: there, a field newly required is what breaks it
const SENT = new Set(["request", "requestBody", "body", "params", "parameters", "query", "input"])
// What it reads
const READ = new Set(["response", "responses"])

const shown = (v) => (Array.isArray(v) ? "a list" : isObject(v) ? "an object" : JSON.stringify(v)?.slice(0, 60))
const labelOf = (o) => {
  if (!isObject(o)) return undefined
  if (o.method && o.path) return `${o.method} ${o.path}`
  if (o.in && o.name) return `${o.in} ${o.name}`
  return [o.name, o.id, o.operationId, o.path].find((v) => typeof v === "string" || typeof v === "number")
}

function walk(used, given, at, out, { sent = false, read = false, names = false } = {}) {
  if (out.length >= MAX_ISSUES) return
  if (Array.isArray(used)) {
    if (!Array.isArray(given)) return void out.push(`${at} is a list, and is ${shown(given)} there`)
    for (const item of used) {
      const label = labelOf(item)
      if (label !== undefined) {
        const match = given.find((g) => labelOf(g) === label)
        if (match === undefined) out.push(`${at}[${label}] isn't there`)
        else walk(item, match, `${at}[${label}]`, out, { sent, read })
      } else if (!given.some((g) => fits(item, g, { sent, read }))) out.push(`${at} has ${shown(item)}, and it isn't there`)
    }
    return
  }
  if (!isObject(used)) {
    if (used !== given) out.push(`${at} is ${shown(used)}, and is ${shown(given)} there`)
    return
  }
  if (!isObject(given)) return void out.push(`${at || "it"} is an object, and is ${shown(given)} there`)
  const schema = !names && SCHEMA.some((k) => Object.hasOwn(used, k))
  for (const [key, value] of Object.entries(used)) {
    if (WORDS.has(key) && (schema || at === "info") && !isObject(value)) continue
    const path = at ? `${at}.${key}` : key
    if (!names && key === "required" && Array.isArray(value)) {
      if (!sent) for (const field of value) if (!given.required?.includes?.(field)) out.push(`${at || "it"} always has ${field}, and there it may be missing`)
      continue
    }
    if (!Object.hasOwn(given, key)) out.push(`${path} isn't there`)
    else if (schema && key === "enum" && Array.isArray(value) && Array.isArray(given[key])) {
      if (sent || !read) for (const v of value) if (!given[key].includes(v)) out.push(`${path} has ${shown(v)}, and it isn't there`)
      if (read || !sent) for (const v of given[key]) if (!value.includes(v)) out.push(`${path} can also be ${shown(v)} there, which this copy doesn't know`)
    } else walk(value, given[key], path, out, { sent: sent || (!names && SENT.has(key)), read: read || (!names && READ.has(key)), names: !names && NAMES.has(key) })
  }
  if (sent && !names && Array.isArray(given.required)) for (const field of given.required) if (!used.required?.includes?.(field)) out.push(`${at || "it"} must be sent with ${field} there, and isn't`)
}
function fits(used, given, options) {
  const out = []
  walk(used, given, "", out, options)
  return !out.length
}

/**
 * Why the user's copy doesn't fit the provider's; [] when it does.
 * @param {{ path: string, text?: string }} provider
 * @param {{ path: string, text?: string }} user
 */
export function misfits(provider, user) {
  for (const side of [provider, user]) if (side.text === undefined) return [`there is no ${side.path}`]
  if (![provider, user].every((s) => /\.json$/i.test(s.path))) return provider.text.replace(/\r\n/g, "\n") === user.text.replace(/\r\n/g, "\n") ? [] : ["the two files differ (only JSON is compared by name)"]
  const values = []
  for (const side of [provider, user])
    try {
      values.push(JSON.parse(side.text))
    } catch {
      return [`${side.path} isn't valid JSON`]
    }
  const out = []
  try {
    walk(values[1], values[0], "", out)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return ["it is nested too deep to compare"]
  }
  return out.slice(0, MAX_ISSUES)
}
