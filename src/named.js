import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, extname, join } from "node:path"

import { trackedRoot, treeChanges, treeFile } from "./checkpoints.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { importGraph } from "./recon.js"
import { isTest } from "./sentinel.js"
import { canonicalPath } from "./skill-switches.js"
import { VerifyError } from "./verify.js"
import { projectKey } from "./runrecord.js"

// What you named must exist (Harness 4.0 H4-03). A request says `createSim({ seed })` with an `advance(ms)` method; the
// agent builds advance(sim, ms), tests its own version and passes. So the exact names, signatures, paths and "don't
// touch" items a request asks for are kept, and when the turn ends code compares them with the files. Beside it: a new
// function that writes again what the project already has is named together with the one that was there.
//
// - No model judges anything here, and nothing here changes a verdict: a finding buys the agent one more turn.
// - Silence over a guess. Only code-shaped words that a request asks to be made are kept, never an example, a question
//   or a description; a shape that can't be read is not a finding. The person can strike an item.
//
// shortcut: signatures are read in JavaScript, TypeScript and Python; elsewhere a name only has to be there. English
// verbs only; add a language's verbs when real requests in it miss.

const MAX_ITEMS = 40
const MAX_FINDINGS = 6
const MAX_TEXT = 1_000_000

/* ───────────────── source as tokens ───────────────── */

const IDENT = /^[\p{L}_$][\p{L}\p{N}_$]*$/u
const OPENERS = { "(": ")", "[": "]", "{": "}", "${": "}" }
const REGEX_AFTER = /^(?:[(,=:[!&|?{};+*%~^<>-]|=>|return|typeof|case|in|of|&&|\|\||\?\?|[=!]==?)$/
const TOKEN = /[\p{L}_$][\p{L}\p{N}_$]*|\d[\w.]*|=>|===|!==|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\.\.\.|\*\*|\S/uy

/** JavaScript, TypeScript or Python as tokens { t, at, line, first }: no comments, strings in one kind of quote, a template's `${…}` as code */
export function tokenize(text, py = false) {
  const out = []
  let line = 1
  let first = true
  const push = (t, at) => {
    out.push({ t, at, line, first })
    first = false
  }
  const newlines = (from, to) => {
    for (let i = from; i < to; i++) if (text[i] === "\n") line++
  }
  /** From i to the template's end, or to the `}` that ends the code inside one */
  const run = (i, inTemplate) => {
    let depth = 0
    while (i < text.length) {
      const ch = text[i]
      if (ch === "\n") {
        line++
        first = true
        i++
      } else if (/\s/.test(ch)) i++
      else if (py ? ch === "#" : ch === "/" && text[i + 1] === "/") while (i < text.length && text[i] !== "\n") i++
      else if (!py && ch === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2)
        newlines(i, end < 0 ? text.length : end)
        i = end < 0 ? text.length : end + 2
      } else if (ch === '"' || ch === "'") {
        const quote = py && text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch
        let end = i + quote.length
        while (end < text.length && !text.startsWith(quote, end) && (quote.length > 1 || text[end] !== "\n")) end += text[end] === "\\" ? 2 : 1
        push(JSON.stringify(text.slice(i + quote.length, end)), i)
        newlines(i, end)
        i = end + quote.length
      } else if (!py && ch === "`") {
        let from = ++i
        for (; i < text.length && text[i] !== "`"; i++) {
          if (text[i] === "\\") i++
          else if (text[i] === "$" && text[i + 1] === "{") {
            push(`\`${text.slice(from, i)}`, from)
            newlines(from, i)
            push("${", i)
            i = run(i + 2, true)
            push("}", i)
            from = i + 1
          }
        }
        push(`\`${text.slice(from, i)}`, from)
        newlines(from, i)
        i++
      } else if (!py && ch === "/" && (!out.length || REGEX_AFTER.test(out.at(-1).t))) {
        let end = i + 1
        for (let set = false; end < text.length && text[end] !== "\n" && (set || text[end] !== "/"); end++) {
          if (text[end] === "\\") end++
          else if (text[end] === "[") set = true
          else if (text[end] === "]") set = false
        }
        push(text.slice(i, end + 1), i)
        i = end + 1
      } else {
        if (inTemplate && ch === "}" && depth-- === 0) return i
        if (ch === "{") depth++
        TOKEN.lastIndex = i
        const [t] = TOKEN.exec(text) ?? [ch]
        push(t, i)
        i += t.length
      }
    }
    return i
  }
  run(0, false)
  return out
}

/** For every opening bracket its closer, by index */
function brackets(tokens) {
  const pair = new Map()
  const open = []
  tokens.forEach(({ t }, i) => {
    if (OPENERS[t]) open.push(i)
    else if (t === ")" || t === "]" || t === "}") {
      const from = open.pop()
      if (from !== undefined && OPENERS[tokens[from].t] === t) pair.set(from, i)
    }
  })
  return pair
}

/** A parameter list's parts: { name?, keys?, rest?, open?, required } */
function parameters(tokens) {
  const parts = [[]]
  let depth = 0
  let type = false
  tokens.forEach(({ t }, i) => {
    if (depth === 0 && t === ",") {
      parts.push([])
      type = false
      return
    }
    if (OPENERS[t] || (type && t === "<")) depth++
    else if (t === ")" || t === "]" || t === "}" || (type && t === ">" && depth > 0)) depth--
    else if (depth === 0 && t === ":") type = true
    else if (depth === 0 && t === "=") type = false
    parts.at(-1).push(tokens[i])
  })
  return parts.flatMap((part) => {
    let list = part.map((p) => p.t)
    while (/^(?:private|public|protected|readonly|override)$/.test(list[0]) && IDENT.test(list[1] ?? "")) list = list.slice(1)
    if (!list.length || /^(?:self|cls|this|\/)$/.test(list[0]) || (list[0] === "*" && list.length === 1)) return []
    const open = list[0] === "..." || list[0] === "*" || list[0] === "**"
    if (open) list = list.slice(1)
    let level = 0
    const equals = list.findIndex((t) => (OPENERS[t] ? level++ : /^[)\]}]$/.test(t) && level--, level === 0 && t === "="))
    const required = !open && equals < 0 && list[1] !== "?"
    if (list[0] !== "{") return [{ ...(IDENT.test(list[0]) && { name: list[0] }), ...(open && { open }), required }]
    // { seed, width: w = 1, ...rest }
    const keys = new Set()
    let rest = false
    for (let i = 1, d = 0; i < list.length && !(d === 0 && list[i] === "}"); i++) {
      if (d === 0 && (i === 1 || list[i - 1] === ",") && IDENT.test(list[i])) keys.add(list[i])
      if (d === 0 && list[i] === "...") rest = true
      if (OPENERS[list[i]]) d++
      else if (/^[)\]}]$/.test(list[i])) d--
    }
    return [{ keys, rest, required }]
  })
}

const NOT_A_METHOD = /^(?:if|for|while|switch|catch|function|return|with|await|typeof|super|constructor|elif|except)$/
const CONTINUES = /^(?:[.?:+*/%&|<>=(,-]|=>|&&|\|\||\?\?|\?\.|[=!]==?|<=|>=)$/

function jsFunctions(text) {
  const tokens = tokenize(text)
  const pair = brackets(tokens)
  const at = (i) => tokens[i]?.t
  const depthAt = []
  tokens.reduce((d, { t }, i) => {
    if (/^[)\]}]$/.test(t)) d--
    depthAt[i] = d
    return OPENERS[t] ? d + 1 : d
  }, 0)
  /** The name a function value gets from what's in front of it: `const x =`, `x:`, `this.x =` */
  const given = (i) => {
    if (at(i) === "async") i--
    if (at(i) === ":" && IDENT.test(at(i - 1) ?? "")) return i - 1
    if (at(i) !== "=") return undefined
    if (IDENT.test(at(i - 1) ?? "") && !/^(?:const|let|var)$/.test(at(i - 1))) {
      // `const f: Fn = …`: the name is before the type
      if (at(i - 2) !== ":") return i - 1
    }
    for (let k = i - 1; k > i - 40 && k >= 0; k--) if (/^(?:const|let|var)$/.test(at(k))) return IDENT.test(at(k + 1) ?? "") ? k + 1 : undefined
    return undefined
  }
  const out = []
  const add = (nameAt, from, to, bodyAt, bare) => {
    const name = nameAt === undefined ? undefined : at(nameAt)
    if (!name) return
    let body
    if (bodyAt !== undefined && at(bodyAt) === "{" && pair.has(bodyAt)) body = [bodyAt + 1, pair.get(bodyAt)]
    else if (bodyAt !== undefined && at(bodyAt) !== "{") {
      let end = bodyAt
      while (end < tokens.length && !/^[)\]};,]$/.test(at(end)) && !(end > bodyAt && tokens[end].first && !CONTINUES.test(at(end)) && !CONTINUES.test(at(end - 1)))) end = (pair.get(end) ?? end) + 1
      body = [bodyAt, end]
    }
    let head = nameAt
    while (/^(?:const|let|var|function|async|\*|default|export)$/.test(at(head - 1) ?? "")) head--
    out.push({ name, line: tokens[nameAt].line, top: depthAt[nameAt] === 0, exported: at(head) === "export", params: bare ? [{ name: bare, required: true }] : parameters(tokens.slice(from + 1, to)), shape: `${name}(${bare ?? text.slice(tokens[from].at + 1, tokens[to].at).replace(/\s+/g, " ").trim().slice(0, 90)})`, ...(body && { body: tokens.slice(...body), range: body }) })
  }
  /** After a `)`: past a TypeScript return type, the index of `=>` or `{`, or undefined */
  const afterType = (i) => {
    if (at(i) !== ":") return i
    for (let k = i + 1; k < i + 60 && k < tokens.length; k++) {
      if (at(k) === "=>" || (at(k) === "{" && !/^[:|&]$/.test(at(k - 1)))) return k
      if (/^[;,)\]}=]$/.test(at(k))) return undefined
      if (pair.has(k)) k = pair.get(k)
    }
    return undefined
  }
  tokens.forEach(({ t }, i) => {
    // x => …, with no brackets; after a `)` and a colon it's a return type
    if (t === "=>" && IDENT.test(at(i - 1) ?? "") && !(at(i - 2) === ":" && at(i - 3) === ")")) return add(given(i - 2), i - 1, i, i + 1, at(i - 1))
    if (t !== "(" || !pair.has(i)) return
    const end = pair.get(i)
    let k = i - 1
    // f<T>(…)
    if (at(k) === ">") for (let d = 1; d > 0 && --k > i - 30; ) d += at(k) === ">" ? 1 : at(k) === "<" ? -1 : 0
    if (at(i - 1) === ">" && at(k) === "<") k--
    if (at(k) === "function" || at(k) === "*" || (IDENT.test(at(k) ?? "") && /^(?:function|\*)$/.test(at(k - 1) ?? "") && (at(k - 1) === "function" || at(k - 2) === "function"))) {
      const named = !/^(?:function|\*)$/.test(at(k))
      const body = afterType(end + 1)
      if (at(body) === "{") add(named ? k : given(at(k) === "*" ? k - 2 : k - 1), i, end, body)
      return
    }
    const next = afterType(end + 1)
    if (at(next) === "=>") return add(given(k), i, end, next + 1)
    if (!IDENT.test(at(k) ?? "") || NOT_A_METHOD.test(at(k)) || /^(?:\.|new|extends|\?\.|\?|case)$/.test(at(k - 1) ?? "")) return
    if (at(next) === "{") return add(k, i, end, next)
    // An interface's method, or a declaration: a shape without a body
    if (at(end + 1) === ":" && next === undefined && (tokens[k].first || /^[{;,]$/.test(at(k - 1) ?? ""))) add(k, i, end)
  })
  // Made by something else (a wrapper, an import): a name whose shape can't be read
  tokens.forEach(({ t }, i) => {
    if (/^(?:const|let|var)$/.test(t) && IDENT.test(at(i + 1) ?? "") && !out.some((f) => f.name === at(i + 1) && f.line === tokens[i + 1].line)) out.push({ name: at(i + 1), line: tokens[i + 1].line, top: depthAt[i] === 0, value: true })
  })
  return { tokens, functions: out }
}

function pyFunctions(text) {
  const tokens = tokenize(text, true)
  const pair = brackets(tokens)
  const lines = text.split("\n")
  const indent = (n) => /^[ \t]*/.exec(lines[n - 1] ?? "")[0].length
  const functions = tokens.flatMap(({ t, line }, i) => {
    const open = i + 2
    if (t !== "def" || !pair.has(open)) return []
    const end = pair.get(open)
    let k = end + 1
    while (k < tokens.length && tokens[k].t !== ":") k = (pair.get(k) ?? k) + 1
    let stop = k + 1
    while (stop < tokens.length && (tokens[stop].line === tokens[k]?.line || indent(tokens[stop].line) > indent(line) || !tokens[stop].first)) stop++
    // The docstring isn't what it does
    const from = tokens[k + 1]?.t.startsWith('"') && tokens[k + 2]?.first ? k + 2 : k + 1
    const name = tokens[i + 1].t
    return [{ name, line, top: indent(line) === 0, exported: !name.startsWith("_"), params: parameters(tokens.slice(open + 1, end)), shape: `${name}(${text.slice(tokens[open].at + 1, tokens[end].at).replace(/\s+/g, " ").trim().slice(0, 90)})`, body: tokens.slice(from, stop), range: [from, stop] }]
  })
  return { tokens, functions }
}

const JS = /^\.(?:[cm]?[jt]s|[jt]sx)$/
const family = (rel) => (JS.test(extname(rel)) ? "js" : extname(rel) === ".py" ? "py" : undefined)
const parse = (rel, text) => {
  const kind = text.length <= MAX_TEXT ? family(rel) : undefined
  try {
    return kind === "js" ? jsFunctions(text) : kind === "py" ? pyFunctions(text) : { tokens: [], functions: [] }
  } catch {
    // Source this reader can't follow has no findings
    return { tokens: [], functions: [] }
  }
}

/* ───────────────── what a file offers others (H4-35, src/breaks.js) ───────────────── */

/**
 * The names a JavaScript, TypeScript or Python file offers: each with its parameters where they can be read, a type's
 * own text where it is a TypeScript type, and whether it passes on another file's names (`export * from`).
 * @returns {{ names: Map<string, { params?: object[], callable?: boolean, shape?: string, type?: string, members?: string[] }>, star: boolean }}
 */
export function surface(rel, text) {
  const names = new Map()
  let star = false
  const kind = text.length <= MAX_TEXT ? family(rel) : undefined
  if (!kind) return { names, star }
  const { tokens, functions } = parse(rel, text)
  const at = (i) => tokens[i]?.t
  const pair = brackets(tokens)
  /** Gives `name` the shape of the local definition called `local` */
  const add = (name, local = name, line, value) => {
    const f = functions.find((d) => d.name === local && d.top && d.params && (line === undefined || d.line === line)) ?? functions.find((d) => d.name === local && d.top && d.params)
    // Only a complete literal proves the value cannot be called. A factory or alias may return a function.
    const token = at(value)
    const end = pair.get(value) ?? value
    const literal = /^(?:true$|false$|null$|[0-9"])/.test(token) || ((token === "{" || token === "[") && pair.has(value))
    if (literal && (!at(end + 1) || [";", "export"].includes(at(end + 1)))) names.set(name, { callable: false })
    else if (f) names.set(name, { params: f.params, shape: f.shape })
    else names.set(name, token === "class" || token === "function" ? { callable: true } : {})
  }
  if (kind === "py") {
    const all = /^__all__\s*(?::[^=]*)?=\s*[[(]([^\])]*)[\])]/m.exec(text)
    for (const f of functions) if (f.top && f.exported) add(f.name)
    for (const m of text.matchAll(/^(?:class\s+([A-Za-z_]\w*)|([A-Za-z]\w*)\s*(?::[^=\n]*)?=(?!=))/gm)) if (!names.has(m[1] ?? m[2]) && !(m[1] ?? "").startsWith("_")) names.set(m[1] ?? m[2], m[1] ? { callable: true } : {})
    if (/(^|\/)__init__\.py$/.test(rel)) for (const m of text.matchAll(/^from\s+\.[\w.]*\s+import\s+\(?([^)\n#]+)/gm)) for (const part of m[1].split(",")) if (part.trim() && part.trim() !== "*") names.set(part.trim().split(/\s+as\s+/).at(-1), {})
    if (all) {
      const listed = [...all[1].matchAll(/["']([\w]+)["']/g)].map((m) => m[1])
      for (const name of [...names.keys()]) if (!listed.includes(name)) names.delete(name)
      for (const name of listed) if (!names.has(name)) names.set(name, {})
    }
    return { names, star }
  }
  const OPEN = /^[([{]$|^\$\{$/
  let depth = 0
  for (let i = 0; i < tokens.length; i++) {
    const t = at(i)
    if (OPEN.test(t)) depth++
    else if (/^[)\]}]$/.test(t)) depth--
    if (depth !== 0 && !(t === "{" && depth === 1)) continue
    // module.exports = { a, b: c } · module.exports.a = · exports.a =
    const cjs = t === "module" && at(i + 1) === "." && at(i + 2) === "exports" ? i + 3 : t === "exports" && at(i - 1) !== "." ? i + 1 : 0
    if (cjs && depth === 0) {
      if (at(cjs) === "." && at(cjs + 2) === "=") add(at(cjs + 1), IDENT.test(at(cjs + 3) ?? "") && at(cjs + 3) !== "function" && at(cjs + 3) !== "async" ? at(cjs + 3) : at(cjs + 1), undefined, cjs + 3)
      else if (at(cjs) === "=" && at(cjs + 1) === "{" && pair.has(cjs + 1)) {
        for (let k = cjs + 2, end = pair.get(cjs + 1); k < end; k++) {
          if ((k === cjs + 2 || at(k - 1) === ",") && IDENT.test(at(k))) add(at(k), at(k + 1) === ":" && IDENT.test(at(k + 2) ?? "") ? at(k + 2) : at(k))
          if (pair.has(k)) k = pair.get(k)
        }
      }
      continue
    }
    if (t !== "export") continue
    let k = i + 1
    while (/^(?:declare|abstract|async)$/.test(at(k))) k++
    const word = at(k)
    if (word === "*") {
      if (at(k + 1) === "as") names.set(at(k + 2), {})
      else star = true
    } else if (word === "default") add("default", functions.find((f) => f.line === tokens[i].line && f.top && f.params)?.name ?? "default", undefined, k + 1)
    else if (word === "{" || (word === "type" && at(k + 1) === "{")) {
      const open = word === "{" ? k : k + 1
      for (let j = open + 1, end = pair.get(open) ?? open; j < end; j++) {
        if (!IDENT.test(at(j)) || (at(j) === "type" && IDENT.test(at(j + 1) ?? ""))) continue
        const renamed = at(j + 1) === "as"
        add(renamed ? at(j + 2) : at(j), at(j))
        if (renamed) j += 2
      }
    } else if (/^(?:type|interface|enum|namespace)$/.test(word) || (word === "const" && at(k + 1) === "enum")) {
      const n = word === "const" ? k + 2 : k + 1
      // The type's own text: up to its closing brace, or to the end of its line or statement
      let from = n + 1
      while (from < tokens.length && at(from) !== "{" && at(from) !== "=" && at(from) !== ";") from++
      let end = from
      if (at(from) === "{") end = pair.get(from) ?? from
      else for (end = from + 1; end < tokens.length && at(end) !== ";" && !(tokens[end].first && at(end) !== "|" && at(end) !== "&" && at(end - 1) !== "=" && at(end - 1) !== "|"); end++) if (pair.has(end)) end = pair.get(end)
      const body = tokens.slice(n, at(end) === "}" ? end + 1 : end)
      const isEnum = word === "enum" || word === "const"
      names.set(at(n), { type: body.map((b) => b.t).join(" "), ...(isEnum && { members: body.filter((b, j) => j > 1 && /^[{,]$/.test(body[j - 1].t) && b.t !== "}").map((b) => b.t) }) })
    } else if (word === "function" || word === "class") {
      const n = at(k + 1) === "*" ? k + 2 : k + 1
      add(at(n), at(n), tokens[n]?.line, k)
    } else if (/^(?:const|let|var)$/.test(word)) {
      if (at(k + 1) === "{" || at(k + 1) === "[") {
        for (let j = k + 2, end = pair.get(k + 1) ?? k + 1; j < end; j++) if (IDENT.test(at(j)) && at(j + 1) !== ":") names.set(at(j), {})
      } else add(at(k + 1), at(k + 1), tokens[k + 1]?.line, at(k + 2) === "=" ? k + 3 : undefined)
    }
  }
  return { names, star }
}

/* ───────────────── what a request asks for ───────────────── */

const EXTENSION = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|swift|cs|c|h|cc|cpp|hpp|vue|svelte|astro|html?|s?css|less|sql|prisma|graphql|proto|json|ya?ml|toml|md|mdx|txt|csv|sh|ps1|tf|svg)$/i
const LIBRARY = /^(?:three|chart|d3|p5|next|node|vue|nuxt|express|alpine|moment|day|react|ember|backbone|socket|matter|pixi|phaser|anime|highlight|prism|video|hls|plotly|angular|jquery|discord|passport|bull|knex|sails|koa)\.js$/i
const SHAPED = /[a-z\d][A-Z]|[a-z\d]_[a-z\d]/i
const camel = (name) => /[a-z\d][A-Z]|[a-z\d]_[a-z\d]/.test(name) && SHAPED.test(name)
const CALL = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(((?:[^()]|\([^()]*\))*)\)/
const BARE = /`([^`\n]+)`|(?:[\w.@()[\]-]+\/)+[\w.@()[\]-]*|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\((?:[^()\n]|\([^()\n]*\))*\)(?:\.[A-Za-z_$][\w$]*\((?:[^()\n]|\([^()\n]*\))*\))*|→|->|[\p{L}\p{N}_$@#][\p{L}\p{M}\p{N}_$'’@.#-]*|[.!?;:,\n]/gu

const VERB = /^(?:add|create|write|implement|introduce|define|expose|export|provide)$/i
const VERB_A = /^(?:make|build)$/i
const PLACE = /^(?:put|place|save|move|extract)$/i
// What may stand before the verb in an order: anything else makes it a story, a refusal or a condition
const LEAD = /^(?:please|can|could|would|will|you|i|we|need|needs|want|to|us|let's|lets|let|also|now|then|next|first|second|third|finally|and|just|should|must|kriya|go|ahead|in|inside|at|ok|okay|yes|yep|hi|hey|thanks|\d+\.?)$/i
const STOP = /^(?:to|into|in|from|of|on|for|using|via|through|inside|by|where|when|if|after|before|like|than|instead|so|because|which|who|that|use|uses|call|calls|calling|around|over|against|per|without|same|similar|as|at|about|between|returning|returns|throwing|throws|taking|takes|accepting|accepts|based|backed|extending|wrapping|remove|delete|drop|fix|update|change|rename|replace|refactor|move|test|tests|run|check|keep|leave|make|turn|get|stop|hide|show|clean|deprecate|convert|disable|undo|revert|not|don't|don’t|never|no|is|are|was|were|should|must|might|may|only|existing|current|old)$/i
const NOUN = /^(?:function|functions|method|methods|hook|helper|fn|func)$/i
const EXAMPLE = /\b(?:e\.g|eg|for example|for instance|something like|such as|maybe|perhaps|or similar|or whatever|either|if you (?:like|want|prefer|think))\b/i
const ROOTS = /^(?:Math|JSON|Object|Array|Number|String|Promise|console|window|document|process|lodash|_|\$|React)\./

/** One piece of code a person wrote, as items: a call or a chain of them, a path, a name; undefined for anything else */
function codeItems(raw, quoted) {
  const text = raw.trim()
  const call = CALL.exec(text)
  if (call && !ROOTS.test(text)) {
    const items = []
    let rest = text
    for (let m = call; m; m = CALL.exec(rest)) {
      items.push({ kind: "function", text: m[0].replace(/\s+/g, " "), name: m[1].split(".").at(-1), args: m[2].trim() })
      rest = rest.slice(m[0].length).replace(/^\./, "")
    }
    return rest.trim() ? undefined : items
  }
  if (/^[\w.@()[\]/-]+$/.test(text) && !text.startsWith("/") && (text.endsWith("/") || (EXTENSION.test(text) && !LIBRARY.test(text)))) return [{ kind: "path", text: text.replace(/^\.\//, ""), slash: text.includes("/") }]
  if (quoted && /^[A-Za-z_$][\w$]{3,}$/.test(text) && camel(text)) return [{ kind: "name", text, name: text }]
  return undefined
}

/** The request without what isn't its own words: code blocks, quotes, stack traces, addresses */
const ownWords = (text) =>
  String(text)
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/^\s*>.*$/gm, "")
    .replace(/^\s*at .+$/gm, "")
    .replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, "_")

function sentences(text) {
  const out = [{ tokens: [], ask: false }]
  let from = 0
  const end = (at, ask) => {
    Object.assign(out.at(-1), { ask, raw: text.slice(from, at) })
    from = at
    out.push({ tokens: [], ask: false })
  }
  for (const m of text.matchAll(BARE)) {
    const quoted = m[1] !== undefined
    let word = quoted ? m[1] : m[0]
    if (!quoted && /^[.!?;\n]$/.test(word)) {
      end(m.index + 1, word === "?")
      continue
    }
    // The full stop after a bare word or path is the sentence's
    const stop = !quoted && word.length > 1 && /[^.]\.+$/.test(word) && !/^\d+\.$/.test(word) && !/\be\.g\.$/i.test(word)
    if (stop) word = word.replace(/\.+$/, "")
    const items = codeItems(word, quoted)
    out.at(-1).tokens.push(items ? { items, quoted } : { word: quoted ? "`" : word })
    if (stop) end(m.index + m[0].length, false)
  }
  end(text.length, false)
  return out.filter((s) => s.tokens.length)
}

/** The items an order asks to be made, from one sentence */
function asked({ tokens, ask, raw }) {
  if (EXAMPLE.test(raw) || (ask && !/^\W*(?:please\s+)?(?:can|could|would|will)\s+you\b/i.test(raw))) return []
  const found = []
  let on = false
  let lead = true // only words that lead up to an order since the clause began
  let filler = 0
  let place = false
  let rename = false
  const take = (token, i) => {
    const near = [tokens[i - 1]?.word, tokens[i + 1]?.word].some((w) => NOUN.test(w ?? ""))
    const fits = token.items.filter((item) => (item.kind === "path" ? (item.slash || token.quoted) && !item.text.endsWith("/") : item.kind === "name" || token.quoted || near || camel(item.name) || found.some((f) => f.kind === "function")))
    found.push(...fits)
    return fits.length > 0
  }
  for (const [i, token] of tokens.entries()) {
    const word = token.word
    const next = tokens[i + 1]
    if (token.items) {
      const path = token.items[0].kind === "path"
      if (place) {
        if (path && /^(?:in|into|to|at|as|under)$/i.test(tokens[i - 1]?.word ?? "")) take(token, i)
        place = false
      } else if (on) {
        if (!take(token, i)) on = false
        filler = 0
      } else if (lead && path && /^(?:exports|exposes|exporting)$/i.test(next?.word ?? "")) lead = "exports"
      else if (!(lead && path)) lead = false
      continue
    }
    if (word === "," || word === ":") {
      // `a(b)`, `c(d)` goes on; `a(b)`, then remove … is a new clause
      if (!(on && (next?.items || word === ":" || /^(?:and|a|an|the)$/i.test(next?.word ?? "")))) on = false
      if (!on) lead = true
      continue
    }
    if (rename && /^(?:to|into|→|->|as)$/i.test(word)) {
      on = true
      rename = false
      continue
    }
    if (on) {
      if (/^or$/i.test(word) && next?.items) {
        found.pop()
        on = false
      } else if (/^and$/i.test(word)) {
        if (!next?.items && !/^(?:a|an|the|its|also|another|new)$/i.test(next?.word ?? "") && !VERB.test(next?.word ?? "")) {
          on = false
          lead = true
        }
      } else if (/^(?:with|plus|has|having)$/i.test(word)) on = tokens[i - 1]?.items !== undefined || NOUN.test(tokens[i - 1]?.word ?? "")
      else if (STOP.test(word) || ++filler > 6) on = false
      if (!on && !/^and$/i.test(word)) lead = false
      continue
    }
    if (lead === "exports" || (lead && (VERB.test(word) || (VERB_A.test(word) && /^(?:a|an|me|another|new)$/i.test(next?.word ?? ""))))) {
      on = true
      filler = 0
    } else if (lead && PLACE.test(word)) place = true
    else if (lead && /^rename$/i.test(word)) rename = true
    else if (/^and$/i.test(word) || /^then$/i.test(word)) lead = true
    else if (!LEAD.test(word) && !rename) lead = false
  }
  return found
}

const KEEP_OFF = /^(?:touch|touching|change|changing|modify|modifying|edit|editing|alter|altering|rewrite|rewriting|update|updating)$/i
const REFUSAL = /^(?:don't|don’t|dont|not|never|without|cannot|mustn't|shouldn't)$/i
const BETWEEN = /^(?:the|any|anything|everything|a|file|files|folder|directory|code|module|function|in|inside|under|existing|my|our|or|and|nor|,|:)$/i

/** The items an order says to leave as they are, from one sentence */
function leftAlone({ tokens, raw }) {
  if (/\b(?:unless|except|other than|if possible|more than)\b/i.test(raw)) return []
  const found = []
  const from = (i) => {
    const items = []
    let k = i
    for (; k < tokens.length && (tokens[k].items || BETWEEN.test(tokens[k].word)); k++) if (tokens[k].items) items.push(...tokens[k].items)
    return { items, next: tokens[k]?.word, after: tokens[k + 1]?.word }
  }
  tokens.forEach(({ word }, i) => {
    if (!word) return
    if (KEEP_OFF.test(word) && REFUSAL.test(tokens[i - 1]?.word ?? "")) found.push(...from(i + 1).items)
    else if (/^(?:leave|keep|leaving|keeping)$/i.test(word)) {
      const { items, next, after } = from(i + 1)
      if (/^(?:alone|unchanged|untouched|intact)$/i.test(next ?? "") || (/^as$/i.test(next ?? "") && /^(?:is|it|they)$/i.test(after ?? ""))) found.push(...items)
    }
  })
  return found.map((item) => ({ kind: "untouched", text: item.kind === "function" ? item.name : item.text, ...(item.kind !== "path" && { name: item.name }) }))
}

const unique = (items) => items.filter((item, i) => items.findIndex((other) => other.kind === item.kind && other.text === item.text) === i)

/**
 * What a request names: functions with their shape, names, paths to be made, and what to leave alone.
 * @param {string} text the person's words
 * @param {{ exists?: (path: string) => boolean }} [project] a path to leave alone has to be there
 */
export function collectNamed(text, { exists = () => true } = {}) {
  const all = sentences(ownWords(text)).flatMap((s) => [...asked(s), ...leftAlone(s)])
  return unique(all.filter((i) => i.kind !== "untouched" || i.name || exists(i.text)).map(({ slash: _, ...item }) => item)).slice(0, MAX_ITEMS)
}

/** What a saved plan names: its blueprints' signatures, held to their shape only, and the invariants to leave alone */
function planNamed(plan, project) {
  const calls = (plan?.steps ?? []).flatMap((s) => s.blueprint?.symbols ?? []).flatMap((s) => [...String(s).matchAll(BARE)].flatMap((m) => codeItems(m[1] ?? m[0], m[1] !== undefined) ?? [])).filter((i) => i.kind === "function" && i.args)
  const alone = (plan?.invariants ?? []).flatMap((text) => collectNamed(text, project)).filter((i) => i.kind === "untouched")
  return [...calls, ...alone].map((i) => ({ ...i, from: "plan" }))
}

/* ───────────────── the finished files ───────────────── */

const escaped = (name) => name.replace(/[$.*+?^{}()|[\]\\]/g, "\\$&")
const hasWord = (text, name) => text.includes(name) && new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`).test(text)
const wordsOf = (name) => name.replace(/([a-z\d])([A-Z])/g, "$1 $2").split(/[\s_$-]+/).filter(Boolean).map((w) => w.toLowerCase())

/** Whether calling a function the way it was asked for works with this definition; true where that can't be read */
function fits(definition, args) {
  const params = definition.params
  if (!params) return true
  if (!args || /…|\.\.\.\s*(?:,|$)/.test(args)) return true
  const want = parameters(tokenize(args))
  // `add(1, "a")` shows a call, not a shape
  if (!want.length || want.some((w) => !w.name && !w.keys)) return true
  const most = params.some((p) => p.open) ? Infinity : params.length
  if (want.some((w) => w.open) || want.length > most || params.filter((p) => p.required).length > want.length) return want.some((w) => w.open)
  const names = params.map((p) => p.name)
  if (want.some((w, i) => w.name && names.includes(w.name) && names[i] !== w.name && want.some((o, k) => k !== i && o.name === names[i]))) return false
  return want.every((w, i) => {
    const p = params[i] ?? params.at(-1)
    if (w.keys) return p.keys ? p.rest || [...w.keys].every((k) => p.keys.has(k)) : !(p.name && w.keys.has(p.name) && !(definition.body ?? []).some((t, k, all) => t.t === p.name && /^\??\.$/.test(all[k + 1]?.t ?? "")))
    return !(p.keys?.has(w.name) && p.keys.size === 1)
  })
}

const read = (root, rel) => {
  try {
    const file = join(root, rel)
    return statSync(file).size <= MAX_TEXT ? readFileSync(file, "utf8") : ""
  } catch {
    return ""
  }
}

/** A change with its files read once: { root, graph, changed, before } and what's parsed from them */
function reader(change) {
  if (change.parsed) return change
  const after = new Map()
  const cache = new Map()
  const { graph, root } = change
  change.textOf = (rel) => {
    if (!after.has(rel)) after.set(rel, graph.text(rel) || (change.changed.includes(rel) ? read(root, rel) : ""))
    return after.get(rel)
  }
  change.files = [...new Set([...graph.files, ...change.changed])]
  change.parsed = (rel, text = change.textOf(rel)) => {
    const key = `${rel}\n${text.length}\n${text === after.get(rel)}`
    if (!cache.has(key)) cache.set(key, parse(rel, text))
    return cache.get(key)
  }
  return change
}

const bodyText = (f) => f.body?.map((t) => t.t).join(" ")
const under = (path, item) => path === item || path.endsWith(`/${item}`) || `/${path}`.includes(`/${item.replace(/\/$/, "")}/`)

/**
 * The named items against the finished files.
 * @param {ReturnType<typeof collectNamed>} items
 * @param {{ root: string, graph: ReturnType<typeof importGraph>, changed: string[], before: Map<string, string | undefined> }} change
 * @returns {{ item: string, kind: string, why: string }[]}
 */
export function checkNamed(items, change) {
  const { root, changed, before, files, textOf, parsed } = reader(change)
  const defined = (name) => files.filter((f) => family(f) && textOf(f).includes(name)).flatMap((f) => parsed(f).functions.filter((d) => d.name === name).map((d) => ({ ...d, file: f })))
  const judge = (item) => {
    if (item.kind === "path") return existsSync(join(root, item.text)) || files.some((f) => under(f, item.text) && textOf(f)) ? undefined : `${item.text} isn't there`
    if (item.kind === "untouched") {
      if (!item.name) {
        const hit = changed.filter((f) => under(f, item.text))
        return hit.length ? `${item.text} was to stay as it is, and ${hit.slice(0, 3).join(", ")}${hit.length > 3 ? ` and ${hit.length - 3} more` : ""} changed` : undefined
      }
      for (const rel of changed) {
        const was = before.get(rel)
        for (const old of was?.includes(item.name) ? parsed(rel, was).functions : []) if (old.name === item.name && old.body && !defined(item.name).some((d) => bodyText(d) === bodyText(old) && d.shape === old.shape)) return `\`${item.name}\` was to stay as it is, and it changed in ${rel}`
      }
      return undefined
    }
    if (item.kind === "name") {
      const same = wordsOf(item.name).join("")
      return files.some((f) => hasWord(textOf(f), item.name) || textOf(f).replace(/[_-]/g, "").toLowerCase().includes(same)) ? undefined : `\`${item.text}\` isn't there: nothing in the project has that name`
    }
    const all = defined(item.name)
    const code = all.some((d) => !isTest(d.file)) ? all.filter((d) => !isTest(d.file)) : all
    if (!code.length) {
      if (item.from === "plan" || files.some((f) => hasWord(textOf(f), item.name))) return undefined
      // parse_range in Python, for a parseRange that was asked for
      const same = wordsOf(item.name).join("_")
      return files.some((f) => family(f) !== "js" && hasWord(textOf(f), same)) ? undefined : `\`${item.text}\` isn't there: nothing in the project has that name`
    }
    if (code.some((d) => fits(d, item.args))) return undefined
    // What was there before is what the person described, not what was built
    const fresh = code.filter((d) => !(before.get(d.file) === undefined ? !changed.includes(d.file) : parsed(d.file, before.get(d.file)).functions.some((o) => o.name === d.name && o.shape === d.shape)))
    return fresh.length ? `\`${item.text}\` was ${item.from === "plan" ? "planned" : "asked for"}, and ${fresh[0].file}:${fresh[0].line} has \`${fresh[0].shape}\`` : undefined
  }
  return items.flatMap((item) => {
    const why = judge(item)
    return why ? [{ item: item.text, kind: item.kind, why }] : []
  })
}

/* ───────────────── helpers written twice ───────────────── */

const ELSEWHERE = /(^|\/)(?:fixtures?|examples?|samples?|migrations?|generated|dist|build|vendor|__mocks__|templates?)\/|\.d\.ts$|\.stories\.|\.min\.|\.config\./
const SCRIPTS = /(^|\/)(?:scripts?|bin|tools)\//
const ROLE = /^(?:handle|on|render|use|get|set|is|has|test|setup|create|init|load|with|to)(?:[A-Z_]|$)/
const MIN_TOKENS = 10
// Two functions with one name are taken for the same helper only while they are this small and wait for nothing
const SMALL = 60

/** A function's body with its own names numbered, so only what it does is compared */
function essence(f) {
  let list = f.body.filter((t) => t.t !== ";").map((t) => t.t)
  if (list[0] === "return" && !list.slice(1).includes("return")) list = list.slice(1)
  list = list.filter((t, i) => !(t === "," && /^[)\]}]$/.test(list[i + 1] ?? "")))
  const own = new Map(f.params.flatMap((p) => (p.name ? [p.name] : [...(p.keys ?? [])])).map((n, i) => [n, `$${i}`]))
  const params = new Set(own.values())
  const bind = (t) => IDENT.test(t ?? "") && !own.has(t) && own.set(t, `$${own.size}`)
  list.forEach((t, i) => {
    if (/^(?:const|let|var|for|as)$/.test(list[i - 1] ?? "") || list[i + 1] === "=>" || (list[i + 1] === "=" && list[i - 1] !== ".")) bind(t)
  })
  return { tokens: list.map((t, i) => (own.has(t) && !/^\??\.$/.test(list[i - 1] ?? "") && !(list[i + 1] === ":" && /^[{,]$/.test(list[i - 1] ?? "")) ? own.get(t) : t)), params }
}

/** The nearest folder with a manifest: another package can't always import from this one */
function packageOf(root, rel) {
  for (let dir = dirname(rel); ; dir = dirname(dir)) if (dir === "." || ["package.json", "pyproject.toml", "setup.py"].some((f) => existsSync(join(root, dir, f)))) return dir
}

/** Where a one-expression helper's own code stands in other tokens, its parameters being anything: indexes of the first fixed token */
function copiesOf({ tokens, params }, list) {
  const runs = [[]]
  for (const t of tokens) params.has(t) ? runs.push([]) : runs.at(-1).push(t)
  const fixed = runs.filter((r) => r.length)
  const at = (i, run) => run.every((t, k) => list[i + k] === t)
  const found = []
  for (let i = 0; i < list.length; i++) {
    if (!at(i, fixed[0])) continue
    let end = i + fixed[0].length
    for (const run of fixed.slice(1)) {
      let k = end + 1
      while (k <= end + 12 && !at(k, run)) k++
      end = k <= end + 12 ? k + run.length : -1
      if (end < 0) break
    }
    if (end > 0) found.push(i)
  }
  return found
}

/**
 * New code that writes again a helper the project already had, by name or by what it does.
 * @param {Parameters<typeof checkNamed>[1]} change
 * @param {ReturnType<typeof collectNamed>} [items] a function asked for by name is wanted where it is
 * @returns {{ name: string, why: string }[]}
 */
export function duplicateHelpers(change, items = []) {
  const { root, changed, before, files, graph, textOf, parsed } = reader(change)
  const source = (f) => family(f) && !isTest(f) && !ELSEWHERE.test(f)
  const was = (rel) => (before.get(rel) === undefined ? (changed.includes(rel) ? [] : parsed(rel).functions) : parsed(rel, before.get(rel)).functions)
  const touched = changed.filter((f) => source(f) && textOf(f))
  if (!touched.length) return []
  const helpers = files.filter(source).flatMap((file) => {
    const old = new Set(was(file).map((f) => f.name))
    return parsed(file).functions.filter((f) => f.top && f.body && old.has(f.name)).map((f) => ({ ...f, file, does: essence(f) }))
  })
  // One that can be imported from there. What the project already has several copies of is its habit, not a slip
  const near = (helper, file) => helper.exported && helper.file !== file && family(helper.file) === family(file) && (SCRIPTS.test(helper.file) || !SCRIPTS.test(file)) && packageOf(root, helper.file) === packageOf(root, file)
  const only = (list) => (list.length === 1 ? list[0] : undefined)
  const small = (f) => f.body.length <= SMALL && !f.body.some((t) => t.t === "await")
  // formatDate(date) and format_date(d), not templatesFor(role) and templatesFor(useCase)
  const alike = (a, b) => a.params.length === b.params.length && a.params.length > 0 && a.params.every((p, i) => p.name && b.params[i].name && (p.name.startsWith(b.params[i].name) || b.params[i].name.startsWith(p.name)))
  const place = (f, file = f.file) => `\`${f.name}\` (${file}:${f.line})`
  const found = []
  for (const file of touched) {
    const old = new Set(was(file).map((f) => f.name))
    const ranges = []
    for (const f of parsed(file).functions) {
      if (!f.top || !f.body || old.has(f.name)) continue
      if (items.some((i) => i.name === f.name)) {
        ranges.push(f.range)
        continue
      }
      const does = essence(f)
      const key = does.tokens.join(" ")
      const same = does.tokens.length >= MIN_TOKENS ? only(helpers.filter((h) => h.params.length === f.params.length && h.does.tokens.join(" ") === key)) : undefined
      const twin = same && (same.file === file || near(same, file)) ? same : undefined
      const name = wordsOf(f.name).join(" ")
      const called = !same && name.includes(" ") && !ROLE.test(f.name) && small(f) ? only(helpers.filter((h) => wordsOf(h.name).join(" ") === name)) : undefined
      const namesake = called && near(called, file) && small(called) && alike(called, f) && (graph.importedBy.get(called.file)?.size ?? 0) >= 2 && !graph.importsOf.get(file)?.has(called.file) ? called : undefined
      if (!twin && !namesake) continue
      ranges.push(f.range)
      found.push({ name: f.name, why: twin ? `${place(f, file)} does what ${place(twin)} already does` : `${place(f, file)} is a second ${place(namesake)}` })
    }
    // The helper's code written out where it could have been called
    const { tokens } = parsed(file)
    const now = tokens.map((t) => t.t)
    const then = before.get(file) === undefined ? [] : parsed(file, before.get(file)).tokens.map((t) => t.t)
    for (const h of helpers) {
      const fixed = h.does.tokens.filter((t) => !h.does.params.has(t))
      if (!near(h, file) || !h.exported || !h.does.params.size || fixed.length < MIN_TOKENS || !fixed.some((t) => /^["\d]/.test(t)) || fixed.some((t) => /^(?:return|const|let|var|if|for|while|\$\d+)$/.test(t))) continue
      const spots = copiesOf(h.does, now).filter((i) => !ranges.some(([from, to]) => i >= from && i < to))
      if (!spots.length || copiesOf(h.does, then).length) continue
      const others = files.filter((f) => source(f) && f !== file && !touched.includes(f) && textOf(f).includes(fixed.find((t) => t.length > 5 && IDENT.test(t)) ?? "")).reduce((n, f) => n + copiesOf(h.does, parsed(f).tokens.map((t) => t.t)).length, 0)
      if (others <= 1) found.push({ name: h.name, why: `${file}:${tokens[spots.at(-1)].line} writes out what ${place(h)} already does` })
    }
  }
  return found.slice(0, MAX_FINDINGS)
}

/* ───────────────── a session's list ───────────────── */

// One folder, one key: on Windows git writes C:/x where Node writes C:\x, and a short name or other letter case is the same folder
const keyOf = (root) => (process.platform === "win32" ? canonicalPath(root).replaceAll("\\", "/").toLowerCase() : canonicalPath(root))
const folderOf = (root) => join(kriyaHome(), "named", projectKey(keyOf(root)))
const findingKey = (item) => `${item.kind} ${item.text}`
export const namedFile = (root, sessionId) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new VerifyError("That session id can't name a file.")
  return join(folderOf(root), `${sessionId}.json`)
}

/** A session's items, each { kind, text, state: "waiting" | "found" | "missing" | "struck", why? } */
export function readNamed(root, sessionId) {
  try {
    const value = JSON.parse(readFileSync(namedFile(root, sessionId), "utf8"))
    if (Array.isArray(value.items)) return value
  } catch {
    // None yet
  }
  return { version: 1, items: [], copies: [] }
}
function writeNamed(root, sessionId, value) {
  mkdirSync(folderOf(root), { recursive: true, mode: 0o700 })
  writeAtomic(namedFile(root, sessionId), `${JSON.stringify(value, null, 2)}\n`)
}

/** The session of this project whose list changed last */
export function latestNamed(root) {
  try {
    return readdirSync(folderOf(root)).filter((f) => f.endsWith(".json")).map((f) => ({ id: f.slice(0, -5), at: statSync(join(folderOf(root), f)).mtimeMs })).sort((a, b) => b.at - a.at)[0]?.id
  } catch {
    return undefined
  }
}

/**
 * Keeps what the person's messages and the plan name. What a later message speaks of again goes by the later message.
 * @param {string} root
 * @param {string} sessionId
 * @param {string[]} messages all of the person's messages of this session, oldest first
 * @param {any} [plan] the saved plan
 */
export function noteNamed(root, sessionId, messages, plan) {
  const project = { exists: (path) => existsSync(join(root, path)) }
  let items = []
  for (const message of messages) {
    const now = collectNamed(message, project)
    const said = ownWords(message)
    items = unique([...items.filter((i) => now.some((n) => n.kind === i.kind && n.text === i.text) || !(i.name ? hasWord(said, i.name) : said.includes(i.text.replace(/\/$/, "")))), ...now])
  }
  const stored = readNamed(root, sessionId)
  items = unique([...items, ...planNamed(plan, project).filter((p) => !items.some((i) => i.kind === p.kind && i.text === p.text))]).slice(0, MAX_ITEMS)
  if (!items.length && !stored.items.length) return
  const known = (i) => stored.items.find((s) => s.kind === i.kind && s.text === i.text)
  const next = items.map((i) => ({ ...i, state: known(i)?.state ?? "waiting", ...(known(i)?.why && { why: known(i).why }) }))
  if (JSON.stringify(next) !== JSON.stringify(stored.items)) writeNamed(root, sessionId, { ...stored, items: next })
}

/**
 * The turn's changes against the session's list. Each finding is given once; the list keeps where every item stands.
 * @returns {Promise<undefined | { item?: string, why: string }[]>}
 */
export async function namedCheck({ cwd, sessionId, from, to }) {
  const root = (await trackedRoot(cwd))?.root
  if (!root || !from || !to || from === to) return undefined
  const files = await treeChanges(root, from, to)
  const changed = [...new Set(files.flatMap((f) => [f.path, f.from].filter(Boolean)))]
  const before = new Map(await Promise.all(changed.map(async (f) => [f, await treeFile(root, from, f)])))
  const change = { root, graph: importGraph(root), changed, before }
  const stored = readNamed(root, sessionId)
  // Settled is settled: a later turn may change it for a reason of its own
  const open = stored.items.filter((i) => i.state !== "struck" && (i.state !== "found" || i.kind === "untouched"))
  const found = checkNamed(open, change)
  const copies = duplicateHelpers(change, stored.items).map((c) => c.why)
  const told = new Set([...stored.items.map((i) => i.why), ...(stored.copies ?? [])])
  // Read again: the person may have struck one meanwhile
  const latest = readNamed(root, sessionId)
  const items = latest.items.map(({ why: _, ...i }) => {
    if (i.state === "struck" || !open.some((o) => o.kind === i.kind && o.text === i.text)) return i
    const f = found.find((x) => x.kind === i.kind && x.item === i.text)
    return f ? { ...i, state: "missing", why: f.why } : { ...i, state: "found" }
  })
  // F4-09: what became of each finding, kept apart from the list so one that a later message drops stays counted
  const outcomes = { ...latest.outcomes }
  for (const i of items) {
    if (i.state === "missing") outcomes[findingKey(i)] = "left"
    else if (i.state === "found" && outcomes[findingKey(i)]) outcomes[findingKey(i)] = "repaired"
  }
  if (items.length || copies.length) writeNamed(root, sessionId, { ...latest, items, copies: [...new Set([...(latest.copies ?? []), ...copies])].slice(-20), ...(Object.keys(outcomes).length && { outcomes }) })
  const struck = new Set(latest.items.filter((i) => i.state === "struck").map((i) => i.text))
  const fresh = [...found.filter((f) => !told.has(f.why) && !struck.has(f.item)).map(({ item, why }) => ({ item, why })), ...copies.filter((c) => !told.has(c)).map((why) => ({ why }))].slice(0, MAX_FINDINGS)
  return fresh.length ? fresh : undefined
}

/** The person takes an item off the list, by its number or its text: it is never judged again */
export function strikeNamed(root, sessionId, which) {
  const stored = readNamed(root, sessionId)
  const item = typeof which === "number" ? stored.items[which - 1] : stored.items.find((i) => i.text === which)
  if (!item) throw new VerifyError(typeof which === "number" ? `There's no item ${which}; kriya verify named lists them.` : "That isn't on the list.")
  const { why: _, ...rest } = item
  // Only an item that was a finding is counted as struck
  const outcomes = stored.outcomes?.[findingKey(item)] ? { ...stored.outcomes, [findingKey(item)]: "struck" } : stored.outcomes
  writeNamed(root, sessionId, { ...stored, items: stored.items.map((i) => (i === item ? { ...rest, state: "struck" } : i)), ...(outcomes && { outcomes }) })
  return item
}

/**
 * Harness 4.x F4-09: the findings of this project's sessions on this computer, by what became of them. Counted only:
 * nothing is judged by it. "left" is what was still missing when last compared, not a finding that was wrong.
 */
export function namedStats(root) {
  const stats = { repaired: 0, struck: 0, left: 0, sessions: 0, unread: 0 }
  let names = []
  try {
    names = readdirSync(folderOf(root)).filter((f) => f.endsWith(".json"))
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  for (const name of names) {
    try {
      const value = JSON.parse(readFileSync(join(folderOf(root), name), "utf8"))
      if (!Array.isArray(value.items)) throw new TypeError()
      const found = Object.values(value.outcomes ?? {}).filter((o) => o === "repaired" || o === "struck" || o === "left")
      for (const outcome of found) stats[outcome]++
      if (found.length) stats.sessions++
    } catch {
      stats.unread++
    }
  }
  return stats
}

export function namedStatsText({ repaired, struck, left, sessions, unread }) {
  const all = repaired + struck + left
  return [
    all ? `Kriya's named-item findings in this project: ${all}, in ${sessions} session${sessions === 1 ? "" : "s"}.` : "No named-item finding has been counted in this project yet.",
    ...(all ? [`  repaired  ${String(repaired).padStart(3)}   a later comparison found it`, `  struck    ${String(struck).padStart(3)}   you took it off the list`, `  left      ${String(left).padStart(3)}   still missing when last compared; that doesn't say the finding was wrong`] : []),
    "They are counted only: a finding buys the agent one more turn and changes no verdict. Sessions from before this version aren't counted.",
    ...(unread ? [`${unread} session file${unread === 1 ? "" : "s"} couldn't be read, so these numbers leave ${unread === 1 ? "it" : "them"} out.`] : []),
  ].join("\n")
}

/** What the agent reads once, at the end of the turn */
export const namedNotice = (findings) =>
  [
    "Kriya compared the finished files with the names in the person's request and the plan, by code:",
    ...findings.map((f) => `- ${f.why}.`),
    "Check each one. Build what was asked for under the name and shape it was asked for, put back what was to stay as it is (unless a later message asked for it), and use the helper that exists. If one doesn't apply here, leave it and say why in a line of your answer.",
  ].join("\n")
