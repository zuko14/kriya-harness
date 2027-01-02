// H41-10. Pin the built-in parser bytes for Node 24.22 and 24.9:
// never resolve a parser, config or plugin relative to the project. This
// private Node facility can disappear, so unrecognized bytes mean unknown.
import { hash } from "node:crypto"
import { compileFunction } from "node:vm"
import { stripTypeScriptTypes } from "node:module"

const sha = (value) => hash("sha256", value)
// Acorn 8.18.0 and 8.15.0, Amaro 1.1.11 and 1.1.2 (MIT).
const acornHashes = new Set([
  "fc3ed7b81e58464715d0291402892f22c3d86ea75302645a330390f85d8015c9",
  "fdb08546776ec6228b03e8d02b40d4ab3255bae5f401adba7ff5dad927ac5c9c",
])
const amaroHashes = new Set([
  "5b0ab7d67ded7ebf38e62cca22e2f464c6ea9eb0deed7cab32fd9169efcf9286",
  "571b0bc14044b622af74ba6731d171a74bd4867c72475fdeb58c2ecaaeb771cf",
])
let checkedTypes = false
let parser
function parse(file, text) {
  if (!parser) {
    const source = process.binding("natives")["internal/deps/acorn/acorn/dist/acorn"]
    if (!acornHashes.has(sha(source))) throw Error("Unsupported parser")
    const exports = {}
    // Only the pinned parser itself is compiled. Input always remains data.
    compileFunction(source, ["exports", "module"])(exports, { exports })
    parser = exports
  }
  if (/\.([cm]?ts)$/.test(file)) {
    // Node's built-in Amaro, strip-only. No project tsconfig.
    if (!checkedTypes) {
      if (!amaroHashes.has(sha(process.binding("natives")["internal/deps/amaro/dist/index"])))
        throw Error("Unsupported TypeScript")
      checkedTypes = true
    }
    text = stripTypeScriptTypes(text, { mode: "strip" })
  }
  const options = { ecmaVersion: "latest", sourceType: "module" }
  try {
    return parser.parse(text, options)
  } catch {
    return parser.parse(text, { ...options, sourceType: "script" })
  }
}

const functions = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])
const scopes = new Set([
  "Program",
  "BlockStatement",
  "CatchClause",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
  "SwitchStatement",
  "ClassExpression",
  "ClassDeclaration",
  "StaticBlock",
])
const children = (node) =>
  Object.values(node)
    .flat()
    .filter((x) => x && typeof x.type === "string")
const id = (node) => (node?.type === "Identifier" ? node.name : undefined)
const literal = (node) => (node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined)
const property = (node) => (node.computed ? literal(node.property) : id(node.property))
const isMember = (n) => n?.type === "MemberExpression"
const keyName = /^[A-Z][A-Z0-9_]*$/
const runners = new Set(["test", "it", "describe", "suite"])
const framework = /^(node:)?(assert(\/strict)?|test)$|^(vitest|@jest\/globals|@playwright\/test|chai)$/

// Predeclare bindings before visiting reads, including hoisted var and TDZ.
function bindings(tree) {
  const at = new WeakMap()
  function bind(scope, pattern, info = {}) {
    if (!pattern) return
    if (id(pattern)) scope.names.set(pattern.name, info)
    else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) bind(scope, p.value ?? p.argument)
    else if (pattern.type === "ArrayPattern") for (const p of pattern.elements) bind(scope, p)
    else bind(scope, pattern.left ?? pattern.argument)
  }
  function walk(n, scope) {
    if (["FunctionDeclaration", "ClassDeclaration"].includes(n.type)) bind(scope, n.id)
    const fn = functions.has(n.type)
    if (fn || scopes.has(n.type)) scope = { names: new Map(), parent: scope, hoist: fn || n.type === "Program" || n.type === "StaticBlock" }
    at.set(n, scope)
    if (fn || n.type === "ClassExpression") bind(scope, n.id)
    if (fn) for (const p of n.params) bind(scope, p)
    if (n.type === "CatchClause") bind(scope, n.param)
    if (n.type === "VariableDeclaration") {
      let target = scope
      if (n.kind === "var") while (!target.hoist) target = target.parent
      for (const d of n.declarations) bind(target, d.id, { init: n.kind === "const" ? d.init : null })
    }
    if (n.type === "ImportDeclaration")
      for (const spec of n.specifiers) {
        const from = n.source.value
        bind(scope, spec.local, { imported: framework.test(from) ? (id(spec.imported) ?? (/assert/.test(from) ? "assert" : "test")) : null })
      }
    for (const c of children(n)) walk(c, scope)
  }
  walk(tree)
  return (node) => {
    for (let s = at.get(node); s; s = s.parent) if (s.names.has(id(node))) return s.names.get(id(node))
  }
}

export function syntaxEvidence(file, source, { environmentOnly = false } = {}) {
  const unknown = { parseState: "unknown", assertions: [], reads: [] }
  if (!/\.[cm]?[jt]s$/.test(file) || typeof source !== "string" || source.length > 1048576) return unknown
  try {
    const text = source.replaceAll("\r\n", "\n")
    const tree = parse(file, text)
    const lookup = bindings(tree)
    const result = { parseState: "parsed", assertions: [], reads: [] }
    const uncertain = () => {
      result.parseState = "unknown"
    }
    function resolve(n, depth = 0) {
      if (!id(n)) return n
      const init = lookup(n)?.init
      if (!init) return n
      if (depth >= 16 || init.start >= n.start) {
        uncertain()
        return n
      }
      return resolve(init, depth + 1)
    }
    const global = (n, name) => id(n) === name && !lookup(n)
    const env = (n) =>
      isMember(n) && property(n) === "env" && (global(n.object, "process") || (n.object.type === "MetaProperty" && id(n.object.meta) === "import"))
    // Portable suites select their runner from two literal framework imports.
    const runnerImport = n => n?.type === "AwaitExpression" && n.argument.type === "ImportExpression" &&
      ["vitest", "node:test"].includes(literal(n.argument.source))
    function symbol(n) {
      if (!id(n)) return
      const binding = lookup(n)
      if (!binding) return n.name
      if (binding.imported) return binding.imported
      const init = binding.init
      if (isMember(init) && !init.computed && runners.has(property(init))) {
        const api = lookup(init.object)?.init
        if (runnerImport(api) || (api?.type === "ConditionalExpression" && runnerImport(api.consequent) && runnerImport(api.alternate)))
          return property(init)
      }
      if (init?.type === "CallExpression" && global(init.callee, "require") && /^(node:)?assert(\/strict)?$/.test(literal(init.arguments[0])))
        return "assert"
      if (id(init) && !lookup(init)) return id(init)
    }
    function visit(n, parent, path) {
      // Literal property keys are declarations, not reads of a same-named const.
      if (parent?.type === "Property" && parent.key === n && !parent.computed && !parent.shorthand) return
      if (n.type === "ImportDeclaration" && /^(node:)?process$/.test(n.source.value)) uncertain()
      if (
        !environmentOnly && id(n) &&
        ["expect", "assert", "it", "test", "describe"].includes(symbol(n)) &&
        !(parent.type === "CallExpression" && parent.callee === n) &&
        !(isMember(parent) && (parent.object === n || (!parent.computed && parent.property === n))) &&
        !parent.type.startsWith("Import") &&
        parent.id !== n
      )
        uncertain()
      if (
        !environmentOnly && isMember(n) &&
        n.object.type === "CallExpression" &&
        symbol(n.object.callee) === "expect" &&
        !(parent.type === "CallExpression" && parent.callee === n)
      )
        uncertain()
      if (n.type === "WithStatement" || (n.optional && !environmentOnly && (
        ["expect", "assert", ...runners].includes(symbol(n.callee ?? n.object)) ||
        (isMember(n.callee) && symbol(n.callee.object) === "assert") ||
        symbol((n.object ?? n.callee?.object)?.callee) === "expect"
      )) || (n.type === "CallExpression" && global(n.callee, "eval"))) uncertain()
      const evidence = (node, fields) => ({
        file,
        testPath: path,
        callee: null,
        subjectDigest: null,
        matcher: null,
        envName: null,
        span: [node.start, node.end],
        parseState: "parsed",
        ...fields,
      })
      const read = (node, name) => {
        if (!name || !keyName.test(name)) return uncertain()
        result.reads.push(evidence(node, { callee: "env", envName: name }))
      }
      if (isMember(n) && env(resolve(n.object))) {
        if (parent?.type !== "AssignmentExpression" || parent.left !== n || parent.operator !== "=") read(n, property(n))
      }
      if (n.type === "VariableDeclarator" && n.id.type === "ObjectPattern" && env(resolve(n.init))) {
        for (const p of n.id.properties) read(p, p.computed ? literal(p.key) : (id(p.key) ?? literal(p.key)))
      }
      if (env(n) || (id(n) && parent.id !== n && !(isMember(parent) && parent.property === n && !parent.computed) && env(resolve(n)))) {
        if (
          !(isMember(parent) && (parent.object === n || (!parent.computed && parent.property === n))) &&
          !(parent.type === "VariableDeclarator" && (parent.id.type === "ObjectPattern" || lookup(parent.id)?.init === n))
        )
          uncertain()
      }
      if (global(n, "process") && !(isMember(parent) && (parent.object === n && property(parent) || parent.property === n && !parent.computed))) uncertain()
      if (n.type === "MetaProperty" && id(n.meta) === "import" && isMember(parent) && !property(parent)) uncertain()
      if (!environmentOnly && n.type === "CallExpression") {
        const c = n.callee
        const obj = isMember(c) ? c.object : c
        const name = symbol(obj)
        if (runners.has(name)) {
          if (path.length >= 64) throw Error("Owner depth")
          const title = literal(resolve(n.arguments[0]))
          if (title === undefined || isMember(c)) uncertain()
          else path = [...path, sha(title)]
        }
        const expect = obj.type === "CallExpression" && symbol(obj.callee) === "expect"
        if (name === "assert" || expect) {
          const matcher = isMember(c) ? property(c) : "ok"
          const subject = (expect ? obj : n).arguments[0]
          if (!subject || !matcher || c.computed || !/^[a-zA-Z]+$/.test(matcher)) uncertain()
          else {
            const resolved = resolve(subject)
            const target = resolved.type === "Literal" ? resolved : subject
            const raw = target.type === "Literal" && !target.regex ? String(target.value) : text.slice(target.start, target.end)
            result.assertions.push(
              evidence(n, { callee: expect ? "expect" : "assert", matcher, subjectDigest: sha([target.type, typeof target.value, raw].join("\0")) }),
            )
          }
        } else if (name === "expect" && !(isMember(parent) && parent.object === n && !parent.computed)) uncertain()
        else if (!name && ["assert", "expect", "test", "it"].includes(id(obj))) uncertain()
      }
      for (const c of children(n)) visit(c, n, path)
    }
    visit(tree, null, [])
    return result
  } catch {
    return unknown
  }
}

// Multiset subtraction. A move within one owner changes only the span.
export function compareSyntax(file, before, after) {
  const was = syntaxEvidence(file, before)
  const now = syntaxEvidence(file, after)
  const key = ({ span, ...identity }) => JSON.stringify(identity)
  const counts = new Map()
  for (const row of now.assertions) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1)
  const unmatched = was.assertions.filter((row) => {
    const k = key(row)
    if (!counts.get(k)) return true
    counts.set(k, counts.get(k) - 1)
    return false
  })
  return { file, parseState: was.parseState === "parsed" && now.parseState === "parsed" ? "parsed" : "unknown", unmatched }
}

// Premises accept only an entire top-level scalar initializer. Reading
// the declaration line alone would miss a continuation on the next line.
export function constantLiteral(file, text, symbol) {
  const declarations = parse(file, text).body.flatMap((statement) => {
    const node = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    return node?.type === "VariableDeclaration" && node.kind === "const" ? node.declarations : []
  })
  const matches = declarations.filter((d) => id(d.id) === symbol)
  const init = matches[0]?.init
  const negative = init?.type === "UnaryExpression" && init.operator === "-" && init.argument.type === "Literal"
  if (matches.length !== 1 || !(init?.type === "Literal" || negative)) throw Error("Unsupported premise")
  return JSON.parse(text.slice(init.start, init.end))
}
