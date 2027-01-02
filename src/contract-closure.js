import { posix } from "node:path"
import { resolvePointer } from "./contracts.js"
import { digest, evidence, hash, identity, localBytes, localName } from "./evidence.js"
import { gitSync } from "./git.js"

const unsupported = (error) => error instanceof RangeError || error instanceof SyntaxError || error instanceof URIError || Boolean(error.code)
const object = (v) => v && typeof v === "object" && !Array.isArray(v)
const requireKnown = (ok) => {
  if (!ok) throw new RangeError("Unsupported schema")
}
const primitives = ["string", "integer", "number", "boolean", "null"]
function scalar(v, type) {
  if (type === "null") return v === null
  if (type === "integer") return Number.isSafeInteger(v)
  if (type === "number") return Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v))
  return typeof v === type
}
const annotations = ["title", "description", "$comment", "$defs", "definitions"]
const supported = new Set([...annotations, "type", "properties", "required", "enum", "$schema"])
const dialect = (doc) => {
  requireKnown(object(doc) && (!Object.hasOwn(doc, "$schema") || doc.$schema === "https://json-schema.org/draft/2020-12/schema"))
  requireKnown(!Object.hasOwn(doc, "$id") && !Object.hasOwn(doc, "jsonSchemaDialect") && (!Object.hasOwn(doc, "openapi") || /^3\.[01]\.\d+$/.test(doc.openapi)))
}

// Only ordinary blobs from the exact checked tree. Never interpret a symlink as a schema.
function blob(root, tree, path) {
  requireKnown(/^[a-f0-9]{40,64}$/.test(tree))
  const run = (args) => {
    const r = gitSync(args, {
      cwd: root,
      env: { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: "" },
      encoding: "buffer",
      maxBuffer: 1024 * 1024,
      timeout: 5000,
    })
    requireKnown(r.code === 0)
    return r.stdout
  }
  let dir = tree,
    row
  const parts = path.split("/")
  requireKnown(parts.length <= 16)
  for (const [i, part] of parts.entries()) {
    const entries = new TextDecoder("utf8", { fatal: true }).decode(run(["ls-tree", "-z", dir])).split("\0")
    const matches = entries.filter(
      (entry) =>
        entry &&
        entry
          .slice(entry.indexOf("\t") + 1)
          .normalize()
          .toLowerCase() === part.normalize().toLowerCase()
    )
    requireKnown(matches.length === 1 && matches[0].split("\t")[1] === part)
    row = matches[0] + "\0"
    if (i < parts.length - 1) {
      const child = /^040000 tree ([a-f0-9]+)\t/.exec(row)
      requireKnown(child)
      dir = child[1]
    }
  }
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(row)
  requireKnown(match && match[2] === posix.basename(path))
  return run(["cat-file", "blob", match[1]])
}

export function contractClosure({ provider, consumer, operation, pointer = "", direction, budget = 2048 }) {
  const targets = new Map(),
    pair = [],
    trees = []
  let incomplete = false
  let remaining = Math.min(budget, 2048),
    bytes = 0
  const spend = (depth) => requireKnown(--remaining >= 0 && depth < 64)
  const result = (state, rule, witness = null) => {
    const targetDigests = Object.fromEntries(targets)
    return evidence(
      hash(pair),
      {
        pair,
        trees,
        operation: hash([operation]),
        direction: direction === "request" ? "request" : "response",
        pointer: hash([pointer]),
        targetDigests,
        rule,
        witness,
      },
      Object.values(targetDigests).sort(),
      state,
      rule
    )
  }
  function expand({ root, path, mapped = [], tree }, index) {
    requireKnown(Array.isArray(mapped) && mapped.length <= 32)
    const allowed = new Set([path, ...mapped].map(localName))
    pair.push(hash([identity(root), path, [...allowed].sort()]))
    trees.push(tree ?? null)
    const docs = new Map(),
      memo = new Map()
    function visit(file, ptr, depth) {
      spend(depth)
      requireKnown(allowed.has(file) && file.endsWith(".json") && typeof ptr === "string" && ptr.length <= 1024 && !/~(?![01])/.test(ptr))
      const key = JSON.stringify([file, ptr, direction])
      if (memo.has(key)) {
        requireKnown(memo.get(key))
        return memo.get(key)
      }
      memo.set(key, null)
      if (!docs.has(file)) {
        const raw = tree === undefined ? localBytes(root, file) : blob(root, tree, file)
        requireKnown((bytes += raw.length) <= 4 * 1024 * 1024)
        targets.set(hash([index, file]), digest(raw))
        const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw))
        dialect(doc)
        docs.set(file, doc)
      }
      const node = resolvePointer(docs.get(file), ptr)
      dialect(node)
      let shape
      if (Object.hasOwn(node, "$ref")) {
        requireKnown(typeof node.$ref === "string" && node.$ref.length <= 2048 && Object.keys(node).every((k) => k === "$ref" || annotations.includes(k)))
        const [rel, frag = "", ...more] = node.$ref.split("#")
        requireKnown(!more.length && !/^(?:\/)|[\\:%?\x00-\x1f]/.test(rel))
        shape = visit(rel ? posix.join(posix.dirname(file), rel) : file, decodeURIComponent(frag), depth + 1)
      } else {
        requireKnown(Object.keys(node).every((k) => supported.has(k)))
        const { type, properties = {}, required = [], enum: values } = node
        if (type === "object") {
          requireKnown(
            values === undefined &&
              object(properties) &&
              Array.isArray(required) &&
              required.length <= 512 &&
              required.every((k) => typeof k === "string") &&
              new Set(required).size === required.length
          )
          const props = new Map()
          requireKnown(Object.keys(properties).length <= 512)
          for (const name of Object.keys(properties)) {
            try {
              props.set(name, visit(file, ptr + "/properties/" + name.replaceAll("~", "~0").replaceAll("/", "~1"), depth + 1))
            } catch (error) {
              // Retain the parent's guarantees and independently comparable
              // siblings. An unresolved property is never evidence of inclusion.
              if (!unsupported(error) || remaining < 0) throw error
              incomplete = true
              props.set(name, null)
            }
          }
          shape = { type, props, required }
        } else {
          requireKnown(primitives.includes(type) && !Object.hasOwn(node, "properties") && !Object.hasOwn(node, "required"))
          requireKnown(values === undefined || (Array.isArray(values) && values.length && values.length <= 256 && values.every((v) => scalar(v, type))))
          shape = { type, values }
        }
      }
      memo.set(key, shape)
      return shape
    }
    return visit(path, pointer, 0)
  }

  // Every value the sender can produce must fit the receiver. Witnesses use
  // property hashes and enum positions so no example or literal leaves a schema.
  function compare(from, to, trail = []) {
    spend(trail.length)
    if (!from || !to) return
    const fail = (rule, sample) => result("fail", rule, { trail, sample })
    if (
      from.type !== to.type &&
      !(from.type === "integer" && to.type === "number") &&
      !(from.type === "number" && to.type === "integer" && from.values?.every(Number.isSafeInteger))
    )
      return fail("primitive", from.type)
    if (to.values) {
      const values = from.values ?? (from.type === "boolean" ? [true, false] : from.type === "null" ? [null] : undefined)
      if (!values) return fail("enum", "outside-enum")
      const index = values.findIndex((v) => !to.values.includes(v))
      if (index >= 0) return fail("enum", { index })
    }
    if (to.props) {
      for (const k of to.required) if (!from.required.includes(k)) return fail("required", { omitted: digest(k) })
      for (const [k, child] of to.props) {
        if (!child) continue
        if (!from.props.has(k)) return fail("unconstrained", { property: digest(k), excludedType: child.type })
        const mismatch = compare(from.props.get(k), child, [...trail, digest(k)])
        if (mismatch) return mismatch
      }
    }
  }
  try {
    requireKnown(["response", "request"].includes(direction) && typeof operation === "string" && operation.length > 0 && operation.length <= 256)
    const p = expand(provider, 0),
      c = expand(consumer, 1)
    const failure = direction === "request" ? compare(c, p) : compare(p, c)
    return failure ?? (incomplete ? result("unknown", "unresolved or unsupported schema") : result("pass", "included"))
  } catch (error) {
    if (!unsupported(error)) throw error
    return result("unknown", "unresolved or unsupported schema")
  }
}
