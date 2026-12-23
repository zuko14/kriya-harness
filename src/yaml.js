// The YAML that workflow files are written in, read without a dependency (Harness 4.0 H4-10, HXD-01): maps, lists, plain
// and quoted scalars, `|` and `>` blocks, and `[…]` / `{…}`. What it doesn't know (anchors, tags, several documents,
// `? ` keys) throws with the line, so the file is said to be "not compared" and never half understood.

export class YamlError extends Error {}

const fail = (n, what) => {
  throw new YamlError(`line ${n + 1}: ${what}`)
}
const KEY = /^((?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#&*!|>%@`{}[\],?:-][^#]*?|[?:-][^\s#][^#]*?))\s*:(?=\s|$)\s*/
const ESCAPES = { n: "\n", t: "\t", r: "\r", 0: "\0", "\\": "\\", '"': '"', "/": "/", " ": " ", e: "\x1b" }

/** Text up to a comment: a `#` after a space, outside quotes and brackets' quotes */
function uncomment(text) {
  let quote = ""
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === "\\" && quote === '"') i++
      else if (ch === quote) quote = ""
    } else if ((ch === '"' || ch === "'") && (i === 0 || /[\s[{,:]/.test(text[i - 1]))) quote = ch
    else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd()
  }
  return text.trimEnd()
}

const typed = (text) => {
  if (/^(?:~|null|Null|NULL|)$/.test(text)) return null
  if (/^(?:true|True|TRUE)$/.test(text)) return true
  if (/^(?:false|False|FALSE)$/.test(text)) return false
  // As GitHub reads it: an unquoted 20.10 is the number 20.1
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(text) ? Number(text) : text
}

/** A quoted scalar that starts at `at`. @returns {[string, number]} its value and where it ends */
function quoted(text, at, n) {
  const quote = text[at]
  let out = ""
  for (let i = at + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === quote && quote === "'" && text[i + 1] === "'") {
      out += "'"
      i++
    } else if (ch === quote) return [out, i + 1]
    else if (ch === "\\" && quote === '"') {
      const next = text[++i]
      const hex = { x: 2, u: 4, U: 8 }[next]
      if (hex) {
        out += String.fromCodePoint(parseInt(text.slice(i + 1, i + 1 + hex), 16))
        i += hex
      } else if (next in ESCAPES) out += ESCAPES[next]
      else fail(n, "an escape Kriya doesn't know")
    } else out += ch
  }
  return fail(n, "a quote that isn't closed")
}

/** `[a, {b: c}]` */
function flow(text, n) {
  let i = 0
  const space = () => {
    while (/\s/.test(text[i] ?? "")) i++
  }
  const scalar = (stop) => {
    if (text[i] === '"' || text[i] === "'") {
      const [value, end] = quoted(text, i, n)
      i = end
      return value
    }
    const from = i
    while (i < text.length && !stop.includes(text[i]) && !(text[i] === ":" && /[\s,}\]]|$/.test(text[i + 1] ?? ""))) i++
    const raw = text.slice(from, i).trim()
    if (/^[&*!]/.test(raw)) fail(n, "an anchor, alias or tag")
    return typed(raw)
  }
  const value = () => {
    space()
    if (text[i] === "[") {
      const list = []
      i++
      for (;;) {
        space()
        if (text[i] === "]") return i++, list
        if (i >= text.length) fail(n, "a list that isn't closed")
        list.push(value())
        space()
        if (text[i] === ",") i++
        else if (text[i] !== "]") fail(n, "a list Kriya can't read")
      }
    }
    if (text[i] === "{") {
      const map = {}
      i++
      for (;;) {
        space()
        if (text[i] === "}") return i++, map
        if (i >= text.length) fail(n, "a map that isn't closed")
        const key = String(scalar(",}"))
        space()
        if (text[i] === ":") {
          i++
          map[key] = value()
        } else map[key] = null
        space()
        if (text[i] === ",") i++
        else if (text[i] !== "}") fail(n, "a map Kriya can't read")
      }
    }
    return scalar(",]}")
  }
  const out = value()
  space()
  if (i < text.length) fail(n, "text after a list or map")
  return out
}

const closed = (text) => {
  let depth = 0
  let quote = ""
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === "\\" && quote === '"') i++
      else if (ch === quote) quote = ""
    } else if ((ch === '"' || ch === "'") && /[\s[{,:]/.test(text[i - 1] ?? " ")) quote = ch
    else if (ch === "[" || ch === "{") depth++
    else if (ch === "]" || ch === "}") depth--
  }
  return depth <= 0 && !quote
}

/** @returns {any} the document's value @throws {YamlError} with the line it couldn't read */
export function parseYaml(source) {
  const lines = String(source).replace(/^\uFEFF/, "").split(/\r?\n/)
  let at = 0
  const indentOf = (line) => /^ */.exec(line)[0].length
  /** Moves to the next line that says something. @returns its indent, or -1 at the end */
  const next = () => {
    while (at < lines.length && (/^\s*(?:#|$)/.test(lines[at]) || (at === 0 && /^---\s*$/.test(lines[at])) || /^%/.test(lines[at]))) at++
    if (at >= lines.length) return -1
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(lines[at])) fail(at, "more than one document")
    if (/^ *\t/.test(lines[at])) fail(at, "a tab in the indent")
    return indentOf(lines[at])
  }

  /** `|` or `>`, the text below it */
  function block(header, parent) {
    const start = at - 1
    const m = /^([|>])([-+]?)([1-9]?)([-+]?)$/.exec(header)
    if (!m) fail(start, "a block Kriya can't read")
    const rows = []
    while (at < lines.length && (lines[at].trim() === "" || indentOf(lines[at]) > parent)) rows.push(lines[at++])
    const indent = m[3] ? Math.max(parent, 0) + Number(m[3]) : Math.min(...rows.filter((r) => r.trim()).slice(0, 1).map(indentOf), Infinity)
    const body = rows.map((r) => r.slice(Number.isFinite(indent) ? indent : r.length))
    let end = body.length
    while (end && body[end - 1].trim() === "") end--
    const tail = body.length - end
    const kept = body.slice(0, end)
    let text = ""
    if (m[1] === "|") text = kept.join("\n")
    else
      kept.forEach((line, i) => {
        const before = kept[i - 1]
        if (i === 0) text = line
        else if (line === "") text += "\n"
        else if (/^\s/.test(line) || /^\s/.test(before)) text += `\n${line}`
        else text += `${before === "" ? "" : " "}${line}`
      })
    const chomp = m[2] || m[4]
    return chomp === "-" || !kept.length ? (chomp === "+" ? "\n".repeat(tail) : text) : text + (chomp === "+" ? "\n".repeat(tail) : "\n")
  }

  /** The value that starts with `text` on the line before `at`; `parent` is the indent it belongs under */
  function inline(text, parent) {
    const n = at - 1
    if (/^[|>]/.test(text)) return block(uncomment(text), parent)
    if (/^[&*!]/.test(text)) fail(n, "an anchor, alias or tag")
    if (/^[%@`]/.test(text)) fail(n, "a character YAML keeps for itself")
    if (/^["']/.test(text)) {
      let whole = text
      const ends = () => {
        try {
          return quoted(whole, 0, n)
        } catch {
          return undefined
        }
      }
      // A quoted text over several lines: each break is a space, an empty line a break
      while (!ends() && at < lines.length) whole = `${whole.trimEnd()}${lines[at].trim() === "" ? "\n" : `${whole.endsWith("\n") ? "" : " "}${lines[at].trim()}`}${(at++, "")}`
      const [value, end] = ends() ?? fail(n, "a quote that isn't closed")
      if (uncomment(whole.slice(end)).trim()) fail(n, "text after a quote")
      return value
    }
    if (/^[[{]/.test(text)) {
      let whole = uncomment(text)
      while (!closed(whole) && at < lines.length) whole += ` ${uncomment(lines[at++].trim())}`
      return flow(whole, n)
    }
    // Plain, and its lines below when they're deeper
    let plain = uncomment(text)
    if (/:(?:\s|$)/.test(plain)) fail(n, "a value with `: ` in it")
    while (plain === text.trimEnd() && at < lines.length) {
      if (lines[at].trim() === "") {
        let k = at
        while (k < lines.length && lines[k].trim() === "") k++
        if (k >= lines.length || indentOf(lines[k]) <= parent) break
        plain += "\n".repeat(k - at)
        at = k
        continue
      }
      if (indentOf(lines[at]) <= parent || /^\s*#/.test(lines[at])) break
      const more = uncomment(lines[at].trim())
      if (/:(?:\s|$)/.test(more)) fail(at, "a map where a text goes on")
      plain += `${plain.endsWith("\n") ? "" : " "}${more}`
      at++
    }
    return typed(plain)
  }

  /** The node at the present line, which has this indent */
  function node(indent) {
    const text = lines[at].slice(indent)
    if (/^-(?:\s|$)/.test(text)) return sequence(indent)
    if (/^\?(?:\s|$)/.test(text)) fail(at, "a `? ` key")
    if (KEY.test(text)) return mapping(indent)
    at++
    return inline(text, indent - 1)
  }

  function sequence(indent) {
    const list = []
    for (let i = next(); i === indent && /^-(?:\s|$)/.test(lines[at].slice(indent)); i = next()) {
      const rest = lines[at].slice(indent + 1)
      const lead = /^\s*/.exec(rest)[0].length
      if (!uncomment(rest).trim()) {
        at++
        const below = next()
        list.push(below > indent ? node(below) : null)
      } else {
        // `- key: value`: the same node, read as if the dash were a space
        lines[at] = `${" ".repeat(indent + 1 + lead)}${rest.slice(lead)}`
        list.push(node(indent + 1 + lead))
      }
    }
    if (next() > indent) fail(at, "an indent Kriya can't place")
    return list
  }

  function mapping(indent) {
    const map = {}
    for (let i = next(); i === indent; i = next()) {
      const text = lines[at].slice(indent)
      const m = KEY.exec(text)
      if (!m) {
        if (/^-(?:\s|$)/.test(text)) break
        fail(at, "a line Kriya can't read")
      }
      const key = /^["']/.test(m[1]) ? quoted(m[1], 0, at)[0] : m[1]
      if (key === "<<") fail(at, "a merge key")
      if (Object.hasOwn(map, key)) fail(at, `${key} twice`)
      const rest = text.slice(m[0].length)
      at++
      if (uncomment(rest) !== "") map[key] = inline(rest, indent)
      else {
        const below = next()
        // A list may stand at its key's own indent
        map[key] = below > indent || (below === indent && /^-(?:\s|$)/.test(lines[at].slice(indent))) ? node(below) : null
      }
    }
    if (next() > indent) fail(at, "an indent Kriya can't place")
    return map
  }

  const first = next()
  if (first < 0) return null
  const out = node(first)
  if (next() >= 0) fail(at, "a line Kriya can't place")
  return out
}
