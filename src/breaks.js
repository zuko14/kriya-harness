import { posix } from "node:path"

import { snapshot, trackedRoot } from "./checkpoints.js"
import { visible } from "./expectations.js"
import { git } from "./git.js"
import { surface } from "./named.js"
import { blindSpot, importGraph } from "./recon.js"
import { isTest } from "./sentinel.js"
import { VerifyError } from "./verify.js"
import { parseYaml, YamlError } from "./yaml.js"

// Did you break a caller? (Harness 4.0 H4-35; `kriya breaks`, and the pull request's text under repo-tools.) The version
// before against the one now, by code: what the JavaScript, TypeScript and Python files export, OpenAPI and JSON Schema
// (JSON or YAML) and GraphQL types. It lists what was removed, narrowed or newly required, with the files that name it.
// It says "breaks a caller of this interface", never "safe", and what it couldn't compare it says.
//
// shortcut: a TypeScript type's shape isn't compared (the change to it is said), nor is any other language; a class's
// methods aren't read. Upgrade when a real break gets through this way.

export class BreaksError extends VerifyError {}

const MAX_FILES = 200
const MAX_BYTES = 1_000_000
const MAX_ITEMS = 40
const CODE = /\.(?:[cm]?[jt]s|[jt]sx|py)$/
const SCHEMA_FILE = /\.(?:json|ya?ml)$/i
const GRAPHQL = /\.(?:graphql|gql)$/i
// Code no export of which is read: said when one changed
const OTHER_CODE = /\.(?:go|rs|java|kts?|cs|rb|php|swift|vue|svelte|proto)$/i
const SKIP = /(?:^|\/)(?:node_modules|dist|build|vendor|\.next)\/|(?:^|\/)(?:package(?:-lock)?|tsconfig[\w.-]*|composer)\.json$|(?:^|\/)pnpm-lock\.yaml$/
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
const plain = (v, n = 80) => visible(String(v).length > n ? `${String(v).slice(0, n)}…` : String(v))
// A long name keeps its end, which says what it is
const code = (v) => {
  const text = String(v).replace(/\.content\.[\w/+*.-]+?\.schema(?=\.|$)/g, "").replace(/\.properties\./g, ".")
  return `\`${visible(text.length > 80 ? `…${text.slice(-80)}` : text).replace(/`/g, "'")}\``
}

/* ───────────────── OpenAPI and JSON Schema ───────────────── */

// Words about an interface, not the interface
const WORDS = new Set(["description", "title", "summary", "example", "examples", "$comment", "externalDocs", "tags", "version", "deprecated", "info", "servers", "contact", "license"])
// Under these, keys are names somebody chose
const NAMES = new Set(["properties", "paths", "schemas", "definitions", "$defs", "responses", "headers", "patternProperties", "content", "parameters", "requestBodies"])
// A limit: tighter breaks a sender
const UPPER = new Set(["maxLength", "maximum", "maxItems", "maxProperties", "exclusiveMaximum"])
const LOWER = new Set(["minLength", "minimum", "minItems", "minProperties", "exclusiveMinimum"])
const NARROWS = new Set([...UPPER, ...LOWER, "pattern", "format"])

// A file that didn't parse is worth saying only where it opens like an interface
const LOOKS = /(?:^|[{,])\s*["']?(?:openapi|swagger|asyncapi|\$schema|paths|components|definitions|\$defs)["']?\s*:/m
const isInterface = (v) => isObject(v) && (["openapi", "swagger", "$schema", "asyncapi"].some((k) => k in v) || ["paths", "components", "definitions", "$defs"].some((k) => isObject(v[k])) || (typeof v.type === "string" && isObject(v.properties)))

/** Which shared types are sent, which are read: by who refers to them, through other types */
function directions(doc) {
  const out = new Map()
  const named = (ref) => (typeof ref === "string" && ref.startsWith("#/") ? ref.split("/").at(-1) : undefined)
  const types = { ...doc.definitions, ...doc.$defs, ...doc.components?.schemas }
  const visit = (node, dir, seen) => {
    if (Array.isArray(node)) return node.forEach((n) => visit(n, dir, seen))
    if (!isObject(node)) return
    const name = named(node.$ref)
    if (name !== undefined && !seen.has(`${dir} ${name}`)) {
      seen.add(`${dir} ${name}`)
      if (!out.has(name)) out.set(name, new Set())
      out.get(name).add(dir)
      visit(types[name] ?? doc.components?.requestBodies?.[name] ?? doc.components?.responses?.[name] ?? doc.components?.parameters?.[name], dir, seen)
    }
    for (const value of Object.values(node)) visit(value, dir, seen)
  }
  const walkTo = (node) => {
    if (Array.isArray(node)) return node.forEach(walkTo)
    if (!isObject(node)) return
    for (const [key, value] of Object.entries(node)) {
      if (key === "requestBody" || key === "parameters" || key === "request") visit(value, "sent", new Set())
      else if (key === "responses" || key === "response") visit(value, "read", new Set())
      else walkTo(value)
    }
  }
  walkTo(doc.paths ?? doc.routes)
  return out
}

const labelOf = (o) => (isObject(o) ? (o.method && o.path ? `${o.method} ${o.path}` : o.in && o.name ? `${o.in} ${o.name}` : [o.name, o.operationId, o.path, o.$ref].find((v) => typeof v === "string")) : undefined)

/**
 * What the newer version of a schema takes away, narrows or newly asks for.
 * @param {"sent" | "read" | undefined} dir which side this is on; undefined: not known, so both count
 */
function compare(before, after, at, dir, out, types, names = false) {
  if (out.length >= MAX_ITEMS) return
  const note = (what, key = at.split(".").at(-1)) => out.push({ what, key })
  const where = code(at || "the document")
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return note(`${where} is no longer a list`)
    for (const item of before) {
      const label = labelOf(item)
      if (label !== undefined) {
        const match = after.find((a) => labelOf(a) === label)
        if (match === undefined) note(`${code(`${at}[${label}]`)} was removed`, label.split(" ").at(-1))
        else compare(item, match, `${at}[${label}]`, dir, out, types)
      } else if (!after.some((a) => same(item, a, dir, types))) note(`${where} no longer offers ${code(JSON.stringify(item))}`)
    }
    // A new one that has to be given
    if (dir !== "read") for (const a of after) if (isObject(a) && a.required === true && !before.some((b) => labelOf(b) === labelOf(a))) note(`${where} now requires ${code(a.name ?? labelOf(a))}`, a.name)
    return
  }
  if (!isObject(before)) {
    if (before !== after) note(`${where} was ${code(JSON.stringify(before))}, and is ${code(JSON.stringify(after))}`)
    return
  }
  if (!isObject(after)) return note(`${where} is no longer an object`)
  for (const [key, was] of Object.entries(before)) {
    const is = after[key]
    const path = at ? `${at}.${key}` : key
    if (!names && (WORDS.has(key) || key === "required" || key === "enum" || key === "type" || key === "nullable" || key === "additionalProperties")) continue
    if (!Object.hasOwn(after, key)) {
      // A limit that went away is more room, not less
      if (!names && (NARROWS.has(key) || key === "default")) continue
      note(`${code(path)} was removed`, key)
    } else if (!names && UPPER.has(key) && typeof was === "number") {
      if (is < was && dir !== "read") note(`${code(path)} was lowered from ${was} to ${is}`, at.split(".").at(-1))
    } else if (!names && LOWER.has(key) && typeof was === "number") {
      if (is > was && dir !== "read") note(`${code(path)} was raised from ${was} to ${is}`, at.split(".").at(-1))
    } else if (!names && key === "default") continue
    else {
      // A shared type is on the side that refers to it
      const shared = names && /(?:^|\.)(?:components\.schemas|definitions|\$defs)$/.test(at) ? types.get(key) : undefined
      const side = !names && (key === "requestBody" || key === "parameters" || key === "request") ? "sent" : !names && (key === "responses" || key === "response") ? "read" : shared ? (shared.size === 1 ? [...shared][0] : undefined) : dir
      compare(was, is, path, side, out, types, !names && NAMES.has(key) && isObject(was))
    }
  }
  if (names) return
  const list = (v) => (v === undefined ? [] : [v].flat())
  const values = (key) => [Array.isArray(before[key]) ? before[key] : [], Array.isArray(after[key]) ? after[key] : []]
  const [required, requires] = values("required")
  if (dir !== "read") for (const f of requires) if (!required.includes(f)) note(`${where} now requires ${code(f)}`, f)
  if (dir !== "sent") for (const f of required) if (!requires.includes(f) && after.properties?.[f] !== undefined) note(`${where} no longer always has ${code(f)}`, f)
  if (typeof before.required === "boolean" || typeof after.required === "boolean") if (dir !== "read" && after.required === true && before.required !== true) note(`${where} is now required`, after.name ?? at.split(".").at(-1))
  const [had, has] = values("enum")
  if (Array.isArray(before.enum) && Array.isArray(after.enum)) {
    if (dir !== "read") for (const v of had) if (!has.includes(v)) note(`${where} no longer accepts ${code(v)}`, String(v))
    if (dir !== "sent") for (const v of has) if (!had.includes(v)) note(`${where} can now also be ${code(v)}`, String(v))
  } else if (!Array.isArray(before.enum) && Array.isArray(after.enum) && dir !== "read") note(`${where} now takes only ${code(has.join(", "))}`)
  if (before.type !== undefined && after.type !== undefined) {
    const [t0, t1] = [list(before.type), list(after.type)]
    const covers = (all, t) => all.includes(t) || (t === "integer" && all.includes("number"))
    if (dir !== "read" && t0.some((t) => !covers(t1, t))) note(`${where} was ${code(t0.join(" or "))}, and now takes ${code(t1.join(" or "))}`)
    else if (dir !== "sent" && t1.some((t) => !covers(t0, t))) note(`${where} was ${code(t0.join(" or "))}, and can now be ${code(t1.join(" or "))}`)
  }
  if (before.nullable !== true && after.nullable === true && dir !== "sent") note(`${where} can now be null`)
  if (before.nullable === true && after.nullable !== true && dir !== "read") note(`${where} no longer accepts null`)
  if (before.additionalProperties !== false && after.additionalProperties === false && dir !== "read") note(`${where} no longer accepts other fields`)
  for (const key of NARROWS) if (before[key] === undefined && after[key] !== undefined && dir !== "read") note(`${where} now has a ${code(key)} limit`)
}

const same = (a, b, dir, types) => {
  const out = []
  compare(a, b, "", dir, out, types)
  return !out.length
}

/* ───────────────── GraphQL ───────────────── */

const GQL = /"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|#[^\n]*|[_A-Za-z]\w*|-?\d[\w.+-]*|\S/g

/** Types as name → { kind, fields: name → { type, args: name → { type, fallback } }, values: [] } */
function graphql(text, into = new Map()) {
  const t = [...text.matchAll(GQL)].map((m) => m[0]).filter((s) => !s.startsWith('"') && !s.startsWith("#"))
  let i = 0
  const skip = () => {
    // Past one balanced group, or one token
    let depth = 0
    do {
      if (/^[([{]$/.test(t[i])) depth++
      else if (/^[)\]}]$/.test(t[i])) depth--
      i++
    } while (depth > 0 && i < t.length)
  }
  const directives = () => {
    while (t[i] === "@") {
      i += 2
      if (t[i] === "(") skip()
    }
  }
  const type = () => {
    let out = ""
    if (t[i] === "[") {
      i++
      out = `[${type()}]`
      i++
    } else out = t[i++] ?? ""
    if (t[i] === "!") {
      out += "!"
      i++
    }
    return out
  }
  const value = () => {
    let fallback = false
    if (t[i] === "=") {
      i++
      fallback = true
      // A string default was dropped with the strings
      if (t[i] !== undefined && !/^[)}\]@]$/.test(t[i]) && t[i + 1] !== ":") skip()
    }
    directives()
    return fallback
  }
  const fields = (closer) => {
    const out = new Map()
    while (i < t.length && t[i] !== closer) {
      const name = t[i++]
      const args = t[i] === "(" ? (i++, fields(")")) : new Map()
      if (t[i] !== ":") continue
      i++
      out.set(name, { type: type(), fallback: value(), args })
    }
    i++
    return out
  }
  while (i < t.length) {
    const word = t[i++]
    if (word === "schema" || word === "directive") {
      while (i < t.length && !/^(?:type|interface|input|enum|union|scalar|extend)$/.test(t[i])) skip()
      continue
    }
    if (!/^(?:type|interface|input|enum|union|scalar)$/.test(word)) continue
    const name = t[i++]
    const known = into.get(name) ?? { kind: word, fields: new Map(), values: [] }
    into.set(name, known)
    while (t[i] === "implements" || t[i] === "&" || (t[i - 1] === "implements" || t[i - 1] === "&")) i++
    directives()
    if (word === "union" && t[i] === "=") {
      i++
      if (t[i] === "|") i++
      known.values.push(t[i++])
      while (t[i] === "|") {
        known.values.push(t[i + 1])
        i += 2
      }
    } else if (t[i] === "{") {
      i++
      if (word === "enum") {
        while (i < t.length && t[i] !== "}") {
          known.values.push(t[i++])
          directives()
        }
        i++
      } else for (const [key, field] of fields("}")) known.fields.set(key, field)
    }
  }
  return into
}

function compareGraphql(before, after, out) {
  const needed = (field) => field.type.endsWith("!") && !field.fallback
  // A value that is read may lose its `!` (worse); one that is given may gain it (worse)
  const narrower = (was, is, given) => was !== is && (given ? is !== was.replace(/!$/, "") : is.replace(/!$/, "") !== was)
  for (const [name, was] of before) {
    const is = after.get(name)
    const add = (what, key) => out.push({ what, key })
    if (!is) {
      add(`the type ${code(name)} was removed`, name)
      continue
    }
    if (is.kind !== was.kind) add(`${code(name)} was a ${was.kind}, and is a ${is.kind}`, name)
    const given = was.kind === "input"
    for (const value of was.values) if (!is.values.includes(value)) add(`${code(name)} no longer has ${code(value)}`, value)
    for (const value of is.values) if (!was.values.includes(value)) add(`${code(name)} can now also be ${code(value)}`, value)
    for (const [key, field] of was.fields) {
      const now = is.fields.get(key)
      if (!now) {
        add(`${code(`${name}.${key}`)} was removed`, key)
        continue
      }
      if (narrower(field.type, now.type, given)) add(`${code(`${name}.${key}`)} was ${code(field.type)}, and is ${code(now.type)}`, key)
      for (const [arg, a] of field.args) {
        const b = now.args.get(arg)
        if (!b) add(`${code(`${name}.${key}`)} no longer takes ${code(arg)}`, arg)
        else if (narrower(a.type, b.type, true)) add(`the ${code(arg)} of ${code(`${name}.${key}`)} was ${code(a.type)}, and is ${code(b.type)}`, arg)
      }
      for (const [arg, b] of now.args) if (!field.args.has(arg) && needed(b)) add(`${code(`${name}.${key}`)} now requires ${code(arg)}`, arg)
    }
    if (given) for (const [key, field] of is.fields) if (!was.fields.has(key) && needed(field)) add(`${code(name)} now requires ${code(key)}`, key)
  }
}

/* ───────────────── exported names ───────────────── */

/** How `now` asks more of a caller than `was`, or undefined */
function narrowed(was, now, py) {
  const need = (p) => p.filter((x) => x.required && !x.open)
  if (need(now).length > need(was).length) return `now requires ${need(now).slice(need(was).length).map((p) => (p.name ? code(p.name) : "another argument")).join(", ")}`
  const most = (p) => (p.some((x) => x.open) ? Infinity : p.length)
  if (!py && most(now) < most(was)) return "takes fewer arguments"
  if (was.some((p, i) => p.name && now.some((o, k) => k !== i && o.name === p.name))) return "takes its arguments in another order"
  for (const [i, p] of was.entries()) {
    const lost = p.keys && now[i]?.keys && !now[i].rest ? [...p.keys].filter((k) => !now[i].keys.has(k)) : []
    if (lost.length) return `no longer reads ${lost.map(code).join(", ")}`
  }
  if (py && !now.some((p) => p.open)) {
    const gone = was.filter((p) => p.name && !p.open && !now.some((o) => o.name === p.name))
    if (gone.length) return `no longer takes ${gone.map((p) => code(p.name)).join(", ")}`
  }
  return undefined
}

/* ───────────────── the two versions ───────────────── */

const word = (name) => new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`)

/** The files of the project that name what was changed, the changed file aside */
function namers(graph, rel, name) {
  const stem = posix.basename(rel).replace(/\.\w+$/, "")
  const escaped = (stem === "index" || stem === "__init__" ? posix.basename(posix.dirname(rel)) : stem).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const imports = new RegExp(`(?:\\bfrom|\\brequire\\s*\\(|\\bimport)\\s*\\(?\\s*["'][^"'\\n]*(?<![\\w-])${escaped}(?:\\.\\w+|/index)?["']|\\bfrom\\s+[\\w.]*(?<![\\w])${escaped}\\s+import\\b|^\\s*import\\s+[\\w.]*(?<![\\w])${escaped}\\b`, "m")
  const named = word(name)
  const by = new Set(graph.importedBy.get(rel) ?? [])
  return graph.files.filter((f) => f !== rel && graph.text(f).includes(name) && (by.has(f) || imports.test(graph.text(f))) && named.test(graph.text(f)))
}

/**
 * The version at `from` against the one at `to` (left out: the working tree).
 * @returns {Promise<{ from: string, items: { file: string, what: string, key: string, callers: string[] }[], internal: number, notFollowed: string[], compared: number }>}
 */
export async function breaks(cwd, { from = "HEAD", to } = {}) {
  const tracked = await trackedRoot(cwd)
  if (!tracked || tracked.shadow) throw new BreaksError("kriya breaks needs a git repository.")
  const root = tracked.root
  if (typeof from !== "string" || !from || from.startsWith("-") || String(to ?? "").startsWith("-")) throw new BreaksError("Give --since a commit, a branch or a tag.")
  const run = async (args) => git(args, { cwd: root })
  if ((await run(["rev-parse", "--verify", "-q", `${from}^{tree}`])).code !== 0) throw new BreaksError(`There's no commit ${plain(from, 60)} in this project.`)
  const end = to ?? (await snapshot(root))
  const listed = await run(["diff-tree", "-r", "-z", "--no-renames", "--name-only", from, end])
  if (listed.code !== 0) throw new BreaksError(`git couldn't compare ${plain(from, 60)} with what's here now.`)
  const all = listed.stdout.split("\0").filter((f) => f && !SKIP.test(f) && !isTest(f))
  const notFollowed = []
  const blob = async (tree, path) => {
    const size = await run(["cat-file", "-s", `${tree}:${path}`])
    if (size.code !== 0) return undefined
    if (Number(size.stdout) > MAX_BYTES) return null
    return (await run(["cat-file", "blob", `${tree}:${path}`])).stdout
  }
  const changed = []
  for (const path of all.filter((f) => CODE.test(f) || SCHEMA_FILE.test(f) || GRAPHQL.test(f) || OTHER_CODE.test(f) || blindSpot(f))) {
    if (changed.length === MAX_FILES) {
      notFollowed.push("more files changed than the 200 that are compared")
      break
    }
    if (!CODE.test(path) && !SCHEMA_FILE.test(path) && !GRAPHQL.test(path)) {
      notFollowed.push(`${plain(path)}: its names aren't read in this language`)
      continue
    }
    const [before, after] = [await blob(from, path), await blob(end, path)]
    if (before === null || after === null) notFollowed.push(`${plain(path)}: over 1 MB`)
    // A file that is new takes nothing away
    else if (before !== undefined) changed.push({ path, before, after })
  }

  const items = []
  let compared = 0
  let internal = 0
  const graph = changed.length ? importGraph(root) : undefined
  const callersOf = (path, key) => (graph && key && key.length > 2 ? namers(graph, path, key).slice(0, 4) : [])
  const mentions = (path, key) => (graph && key && key.length > 3 ? graph.files.filter((f) => f !== path && !isTest(f) && graph.text(f).includes(key) && word(key).test(graph.text(f))).slice(0, 3) : [])

  // Schemas, one file against itself
  for (const { path, before, after } of changed.filter((c) => SCHEMA_FILE.test(c.path))) {
    const read = (text) => (/\.json$/i.test(path) ? JSON.parse(text) : parseYaml(text))
    let was
    let is
    try {
      was = read(before)
      if (!isInterface(was)) continue
      is = after === undefined ? undefined : read(after)
    } catch (error) {
      if (!(error instanceof YamlError) && !(error instanceof SyntaxError)) throw error
      if (LOOKS.test(before)) notFollowed.push(`${plain(path)}: ${plain(error instanceof YamlError ? error.message : "it isn't valid JSON")}`)
      continue
    }
    compared++
    for (const m of `${before}\n${after ?? ""}`.matchAll(/\$ref["']?\s*:\s*["']?([^"'#\s,}\]][^"'\s,}\]]*)/g)) {
      const line = `${plain(path)}: a $ref to another file (${plain(m[1], 60)}) isn't followed`
      if (!notFollowed.includes(line)) notFollowed.push(line)
    }
    const found = []
    if (after === undefined) found.push({ what: "the file was removed", key: posix.basename(path) })
    else
      try {
        compare(was, is, "", undefined, found, directions(is))
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        notFollowed.push(`${plain(path)}: nested too deep to compare`)
      }
    for (const item of found) items.push({ file: path, ...item, callers: mentions(path, item.key) })
  }

  // GraphQL, all changed files together: a type moved between files is still there
  const gql = changed.filter((c) => GRAPHQL.test(c.path))
  if (gql.length) {
    compared += gql.length
    const [was, is] = [new Map(), new Map()]
    // Every schema file as it is now, so a type that moved into an unchanged or new file is found
    const now = (await run(["ls-tree", "-r", "-z", "--name-only", end])).stdout.split("\0").filter((f) => GRAPHQL.test(f) && !SKIP.test(f)).slice(0, MAX_FILES)
    for (const { before } of gql) graphql(before, was)
    for (const path of now) graphql((await blob(end, path)) ?? "", is)
    const found = []
    compareGraphql(was, is, found)
    for (const item of found) items.push({ file: gql.map((c) => c.path).join(", "), ...item, callers: mentions(gql[0].path, item.key) })
  }

  // Exported names
  const packages = new Map()
  /** The package a file is in, and the text of its entry files before the change */
  const packageOf = async (path) => {
    let dir = posix.dirname(path)
    const manifest = /\.py$/.test(path) ? ["pyproject.toml", "setup.py"] : ["package.json"]
    for (;;) {
      let found = false
      for (const name of manifest) if ((await blob(end, posix.join(dir, name))) !== undefined) found = true
      if (found || dir === ".") break
      dir = posix.dirname(dir)
    }
    const key = `${manifest[0]} ${dir}`
    if (!packages.has(key)) {
      const entries = new Set(/\.py$/.test(path) ? ["__init__.py", `${posix.basename(dir)}/__init__.py`, `src/${posix.basename(dir)}/__init__.py`] : ["index", "src/index", "lib/index"].flatMap((n) => ["js", "ts", "tsx", "mjs", "cjs"].map((e) => `${n}.${e}`)))
      try {
        const pkg = JSON.parse((await blob(from, posix.join(dir, "package.json"))) ?? "{}")
        const strings = (v) => (typeof v === "string" ? [v] : isObject(v) || Array.isArray(v) ? Object.values(v).flatMap(strings) : [])
        for (const entry of strings([pkg.main, pkg.module, pkg.types, pkg.exports, pkg.bin])) {
          const stem = posix.normalize(entry).replace(/\.d\.ts$|\.\w+$/, "")
          for (const at of [stem, stem.replace(/^(?:dist|build|lib)\//, "src/")]) for (const e of ["js", "ts", "tsx", "jsx", "mjs", "cjs"]) entries.add(`${at}.${e}`)
        }
      } catch {
        // No readable manifest: the usual entry names
      }
      const files = []
      for (const entry of entries) {
        const at = posix.join(dir, entry)
        const text = await blob(from, at)
        if (typeof text === "string") files.push({ path: at, text })
      }
      packages.set(key, { dir, files })
    }
    return packages.get(key)
  }
  for (const { path, before, after } of changed.filter((c) => CODE.test(c.path))) {
    const py = path.endsWith(".py")
    const was = surface(path, before)
    if (!was.names.size) continue
    compared++
    const is = after === undefined ? { names: new Map(), star: false } : surface(path, after)
    const found = []
    for (const [name, a] of was.names) {
      const b = is.names.get(name)
      if (!b) {
        // It may still come through `export * from`
        if (is.star) notFollowed.push(`${plain(path)}: ${code(name)} isn't declared there now, and may come through ${code("export * from")}`)
        else found.push({ name, what: after === undefined ? `${code(name)} was removed with its file` : `${code(name)} is no longer exported` })
      } else if ((a.params || a.callable) && !b.params && !b.callable) {
        if (b.callable === false) found.push({ name, what: `${code(name)} is no longer callable` })
        else found.push({ name, uncertain: true, what: `couldn't tell whether ${code(name)} is still callable` })
      } else if (a.members && b.members) {
        for (const m of a.members) if (!b.members.includes(m)) found.push({ name, key: m, what: `${code(`${name}.${m}`)} was removed` })
      } else if (a.type !== undefined && b.type !== undefined) {
        if (a.type !== b.type) notFollowed.push(`${plain(path)}: the type ${code(name)} changed; a type's shape isn't compared`)
      } else if (a.params && b.params) {
        const why = narrowed(a.params, b.params, py)
        if (why) found.push({ name, what: `${code(name)} ${why} (was ${code(a.shape)}, is ${code(b.shape)})` })
      }
    }
    if (!found.length) continue
    const pkg = await packageOf(path)
    const entry = pkg.files.some((f) => f.path === path)
    const passedOn = pkg.files.some((f) => /\bexport\s+\*/.test(f.text) && f.text.includes(posix.basename(path).replace(/\.\w+$/, "")))
    for (const { name, key = name, what, uncertain } of found) {
      const callers = name === "default" ? [] : namers(graph, path, name)
      // Public: in the package's entry file, named from outside the package, or still named by a file that imports it
      const outside = pkg.dir !== "." && callers.some((f) => !f.startsWith(`${pkg.dir}/`))
      if (entry || passedOn || outside || callers.length || pkg.files.some((f) => word(name).test(f.text))) {
        if (uncertain) notFollowed.push(`${plain(path)}: ${what}`)
        else items.push({ file: path, what, key, callers: callers.slice(0, 4) })
      } else internal++
    }
  }
  return { from, items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS), internal, notFollowed, compared }
}

/**
 * The list in words. `quiet` (the pull request's text): "" when there is nothing to tell a reviewer.
 * @param {Awaited<ReturnType<typeof breaks>>} r
 */
export function breaksText(r, { quiet = false } = {}) {
  const out = []
  if (r.items.length) {
    out.push("Breaks a caller of this interface:")
    for (const i of r.items) out.push(`- ${plain(i.file, 120)}: ${i.what}${i.callers.length ? ` (named in ${i.callers.map((f) => plain(f)).join(", ")})` : ""}`)
    if (r.more) out.push(`- and ${r.more} more`)
  } else if (!quiet) out.push(r.compared ? "No break found in what Kriya compares: exported names and signatures, OpenAPI and JSON Schema, GraphQL types." : "Nothing Kriya can compare changed.")
  if (r.notFollowed.length) out.push("Not followed, so not checked:", ...r.notFollowed.slice(0, 10).map((l) => `- ${l}`), ...(r.notFollowed.length > 10 ? [`- and ${r.notFollowed.length - 10} more`] : []))
  if (r.internal && (!quiet || out.length)) out.push(`${r.internal} changed export${r.internal === 1 ? "" : "s"} left out as internal: not in the package's entry file, and named by no other file.`)
  return out.join("\n")
}
