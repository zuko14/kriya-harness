// The defensive engine's code half (KRIYA_DEFENSIVE=on, `--defensive`;
// KRIYA_DEFENSIVE_ENGINE_REPORT.md in the Kriya repository). Everything here
// is a fixed rule over a diff, with no model: a model reviewing its own work
// is the weakest check there is (R-63), so a finding is a line in a file a
// person can read. shortcut: rules read source lines, not a syntax tree, so
// they miss what's split across lines; a parser is a dependency worth adding
// only if real runs show the misses matter.

const COMMENT = /^\s*(\/\/|#|\*|\/\*)/
const TEST = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.py$/
const CODE = /\.(m?[jt]sx?|cjs|py)$/
export const isTest = (rel) => TEST.test(rel)

// Past this a line is generated or minified: the rules' patterns would take seconds on it, and nobody reads it
const MAX_LINE = 2000
const LINES = /\r?\n/ // a Windows checkout has CRLF where Git's copy has LF

/** Lines of `after` that `before` doesn't have, as many times as they're new, with their numbers */
export function addedLines(before, after) {
  const left = new Map()
  for (const line of String(before ?? "").split(LINES)) left.set(line, (left.get(line) ?? 0) + 1)
  const out = []
  String(after ?? "").split(LINES).forEach((text, i) => {
    const n = left.get(text) ?? 0
    if (n > 0) left.set(text, n - 1)
    else if (text.trim()) out.push({ line: i + 1, text })
  })
  return out
}

const SERVER = /(^|\/)(app\/api|pages\/api|actions|routes|controllers|handlers|server|api)\//
const UI = /(^|\/)components\/|\.tsx$|\.jsx$/
const DATA_PATH = /(^|\/)(actions|queries|app)\//
const MONEY = /\b\w*(amount|price|paise|rupee|inr|usd|cost|fee|tax|gst|charge|balance|total|salary)\w*\b/i
// Not toFixed: replayed on real commits it was only ever display
const FLOAT_MATH = /\bparseFloat\(|\bfloat\(|[*/]\s*\d+\.\d+|\b\d+\.\d+\s*\*/
// Trains or scores a model: a price it predicts is a number to learn from, not money to book
const MODEL = /\b(?:import|from)\s+(?:sklearn|torch|tensorflow|keras|xgboost|lightgbm|catboost|statsmodels)\b|train_test_split|(?:\b|_)(?:mae|rmse|mape)(?:\b|_)|mean[ _](?:absolute|squared)[ _]error|\by_(?:train|test|pred)\b/i
const IDENTITY = "userId|user_id|ownerId|owner_id|tenantId|tenant_id|role|isAdmin|is_admin|plan|price"
const UNTRUSTED = "body|json\\(\\)|searchParams|formData|query|params|headers"

const RULES = [
  {
    rule: "tenant isolation",
    applies: (rel, facts) => facts.tenancy && DATA_PATH.test(rel),
    match: /\bprivileged\(|\bdb\.(select|insert|update|delete|execute)\(/,
    why: "runs outside withUser, so Row Level Security doesn't apply; go through withUser(userId, …)",
  },
  {
    rule: "sql injection",
    applies: () => true,
    match: /\.(query|execute|raw|unsafe)\(\s*`[^`]*\$\{|\.(query|execute|raw|unsafe)\(\s*["'][^"']*["']\s*\+|\.(execute|query)\(\s*f["']/,
    why: "builds SQL from a string; bind the value as a parameter",
  },
  {
    rule: "financial precision",
    applies: (rel, _facts, file) => !UI.test(rel) && !MODEL.test(file),
    match: (text) => MONEY.test(text) && FLOAT_MATH.test(text),
    why: "does money math in floats; keep integers (paise, micros) and use the project's money helpers",
  },
  {
    rule: "session identity",
    applies: (rel) => SERVER.test(rel),
    match: new RegExp(`\\b(${IDENTITY})\\b[^=\\n]*=[^=>][^;\\n]*\\b(${UNTRUSTED})\\b|\\{[^}]*\\b(${IDENTITY})\\b[^}]*\\}\\s*=\\s*(await\\s+)?[\\w.]*\\b(${UNTRUSTED})`),
    why: "takes identity or price from the request; derive it from the session on the server",
  },
  {
    rule: "secret in code",
    anywhere: true, // in a comment or a minified line too: it's just as public
    applies: () => true,
    match: /\bsk-[A-Za-z0-9_-]{20,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY|\bghp_[A-Za-z0-9]{30,}/,
    why: "puts a secret in source; read it from the environment",
  },
]

/**
 * The invariant sentinel: added source lines against the rules.
 * @param {{ rel: string, before: string | null, after: string | null }[]} diffs
 * @param {{ tenancy?: boolean }} facts tenancy: the project scopes data through withUser
 * @returns {{ file: string, line: number, rule: string, why: string }[]}
 */
export function sentinel(diffs, facts = {}) {
  const found = []
  for (const { rel, before, after } of diffs) {
    if (after === null || isTest(rel) || !CODE.test(rel)) continue
    for (const { line, text } of addedLines(before, after)) {
      const skip = COMMENT.test(text) || text.length > MAX_LINE
      for (const r of RULES) {
        if ((skip && !r.anywhere) || !r.applies(rel, facts, after)) continue
        if (typeof r.match === "function" ? r.match(text) : r.match.test(text)) found.push({ file: rel, line, rule: r.rule, why: r.why })
      }
    }
  }
  return found
}

const MAX_CALL = 5000

/** Where the bracket opened just before `from` closes, with the commas and the `=` signs at its own depth; null when it doesn't */
function closing(text, from) {
  const commas = []
  const equals = []
  let depth = 0
  let quote = ""
  const end = Math.min(text.length, from + MAX_CALL)
  for (let i = from; i < end; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === "\\") i++
      else if (ch === quote) quote = ""
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch
    else if ("([{<".includes(ch)) depth++
    else if (")]}".includes(ch)) {
      if (depth-- === 0) return { at: i, commas, equals }
    } else if (ch === ">" && text[i - 1] !== "=") depth--
    else if (depth === 0 && ch === ",") commas.push(i)
    else if (depth === 0 && ch === "=" && text[i + 1] !== ">") equals.push(i)
  }
  return null
}

function paramsOf(text, from, { at, commas, equals }) {
  const cuts = [from - 1, ...commas, at]
  return cuts.slice(1).flatMap((end, i) => {
    const start = cuts[i] + 1
    const eq = equals.find((e) => e >= start && e < end)
    const head = text.slice(start, eq ?? end).trim()
    const name = /^[{[]/.test(head) ? head : head.replace(/^\.\.\./, "").replace(/[?:].*$/s, "").trim()
    // Python's bare * and / only separate parameters
    if (!name || /^(self|cls|\*|\/)$/.test(name)) return []
    return [{ name, required: eq === undefined && !/^(\.\.\.|\*)/.test(head) && !/^[\w$]+\s*\?/.test(head), default: eq === undefined ? undefined : text.slice(eq + 1, end).trim() }]
  })
}

const FUNCTION = /^\s*export\s+(?:default\s+)?(async\s+)?function\s*\*?\s*([\w$]+)\s*(?:<[^>]*>)?\s*\(|^\s*export\s+const\s+([\w$]+)\s*(?::[^=]+)?=\s*(async\s+)?\(|^\s*(async\s+)?def\s+(\w+)\s*\(/gm

/** A file's exported functions: name → whether async, and their parameters */
export function exportedFunctions(source) {
  const text = String(source ?? "")
  const out = new Map()
  for (const m of text.matchAll(FUNCTION)) {
    const name = m[2] ?? m[3] ?? m[6]
    const from = m.index + m[0].length
    const end = closing(text, from)
    // `export const x = (1 + 2)` is a value, not a function
    if (name.startsWith("_") || !end || (m[3] && !/^\s*(:[^=]+)?=>/.test(text.slice(end.at + 1, end.at + 500)))) continue
    out.set(name, { async: Boolean(m[1] ?? m[4] ?? m[5]), params: paramsOf(text, from, end) })
  }
  return out
}
const REEXPORT = /^\s*export\s*\{([^}]*)\}/gm
const reexported = (text, name) => [...String(text ?? "").matchAll(REEXPORT)].some(([, list]) => list.split(",").some((n) => n.trim().split(/\s+as\s+/).at(-1) === name))

const literal = (name) => name.replace(/\$/g, "\\$")
const calls = (text, name) => new RegExp(`(^|[^\\w$.])${literal(name)}\\s*\\(`).test(text)
const names = (text, name) => new RegExp(`(^|[^\\w$])${literal(name)}([^\\w$]|$)`).test(text)

const GENERATED = /(\.bundle\.|\.min\.|(^|\/)dist\/)/

/** `const x = call()` with x awaited later is deliberate: the work starts now, and is waited for */
function heldForLater(text, file) {
  const held = /(?:const|let|var)\s+([\w$]+)\s*=/.exec(text)?.[1]
  if (!held) return false
  const it = `(?<![\\w$])${literal(held)}(?![\\w$])`
  return new RegExp(`\\b(await|return)\\s+${it}|${it}\\.(then|catch|finally)\\(|Promise\\.\\w+\\([^)]*${it}`).test(file)
}

/** The call to `name` on this line goes on as `.then(…)`, or is an argument or an array's element: something else has the promise */
function passedOn(source, start, name) {
  const at = new RegExp(`(?<![\\w$])${literal(name)}\\s*\\(`, "g")
  at.lastIndex = start
  const open = at.exec(source)
  const end = open && closing(source, at.lastIndex)
  return Boolean(end) && /^\s*(\.\s*(then|catch|finally)\s*\(|[,\])])/.test(source.slice(end.at + 1, end.at + 300))
}

/**
 * The adversarial diff review: what this change does to code it didn't touch.
 * A hazard is unhandled only while a caller outside the change still relies on
 * the old shape: a change that updates its callers is handled.
 * @returns {{ file: string, line?: number, hazard: string, why: string }[]}
 */
export function reviewDiff(graph, diffs) {
  const found = []
  const changed = new Set(diffs.map((d) => d.rel))
  const outside = (rel) => [...(graph.importedBy.get(rel) ?? [])].filter((by) => !changed.has(by) && !isTest(by))
  for (const { rel, before, after } of diffs) {
    if (isTest(rel) || !CODE.test(rel) || GENERATED.test(rel)) continue
    const was = exportedFunctions(before)
    const now = exportedFunctions(after)
    for (const [name, old] of was) {
      const users = outside(rel).filter((by) => names(graph.text(by), name))
      if (!users.length) continue
      const next = now.get(name)
      if (!next) {
        if (!reexported(after, name) && !names(String(after ?? ""), name)) found.push({ file: rel, hazard: "removed export", why: `${name} is gone but ${users[0]} still uses it` })
        continue
      }
      const callers = users.filter((by) => calls(graph.text(by), name))
      if (!callers.length) continue
      const required = (f) => f.params.filter((p) => p.required).length
      if (required(next) > required(old)) found.push({ file: rel, hazard: "broken signature", why: `${name} now needs ${required(next)} arguments; ${callers[0]} still passes the old ones` })
      else if (next.params.length < old.params.length) found.push({ file: rel, hazard: "broken signature", why: `${name} lost a parameter; ${callers[0]} still calls it` })
      else if (!old.async && next.async) {
        const blind = callers.find((by) => graph.text(by).split("\n").some((line) => calls(line, name) && !/\b(await|return)\b|\.then\(/.test(line)))
        if (blind) found.push({ file: rel, hazard: "now async", why: `${name} now returns a promise; ${blind} isn't changed to await it` })
      }
      for (const p of old.params) {
        const q = next.params.find((x) => x.name === p.name)
        if (q && p.default !== undefined && q.default !== undefined && p.default !== q.default) found.push({ file: rel, hazard: "altered default", why: `${name}'s ${p.name} default went from ${p.default} to ${q.default}; ${callers[0]} relies on it` })
      }
    }
    if (after === null) continue
    // What this file can call that returns a promise: its own, and what it imports
    const pending = new Set([...now, ...[...String(after).matchAll(/\basync\s+function\s+([\w$]+)|(?:const|let)\s+([\w$]+)\s*=\s*async\b/g)].map((m) => [m[1] ?? m[2], { async: true }])].filter(([, f]) => f.async).map(([n]) => n))
    for (const dep of graph.importsOf.get(rel) ?? []) for (const [n, f] of exportedFunctions(graph.text(dep))) if (f.async && names(after, n)) pending.add(n)
    const added = addedLines(before, after)
    const source = String(after)
    const lines = source.split(LINES)
    const starts = [0]
    for (const m of source.matchAll(/\n/g)) starts.push(m.index + 1)
    for (const { line, text } of added) {
      if (COMMENT.test(text) || text.length > MAX_LINE) continue
      for (const n of pending) {
        const floating = new RegExp(`^\\s*${literal(n)}\\s*\\(|=\\s*${literal(n)}\\s*\\(`).test(text)
        if (floating && !/,\s*$/.test(text) && !passedOn(source, starts[line - 1], n) && !/=>\s*$/.test(lines[line - 2] ?? "") && !heldForLater(text, after) && !/\b(await|return|void|yield)\b|\.then\(|\.catch\(|Promise\.(all|race|allSettled)|=>\s*$/.test(text) && !/^\s*(async\s+)?(function|def)\b|^\s*export\b/.test(text)) found.push({ file: rel, line, hazard: "missing await", why: `${n}() returns a promise and nothing waits for it` })
      }
      if (/\.forEach\(\s*async\b/.test(text)) found.push({ file: rel, line, hazard: "race", why: "forEach doesn't wait for async callbacks, so these run unordered and errors are lost; use for…of or Promise.all" })
      if (/\.map\(\s*async\b/.test(text) && !/Promise\.(all|allSettled)/.test(lines.slice(Math.max(0, line - 4), line).join(" ")) && !heldForLater(text, after)) found.push({ file: rel, line, hazard: "race", why: "these promises are never awaited together; wrap in Promise.all" })
    }
    for (const { text } of addedLines(after, before)) {
      const m = /\bawait\s+([\w$.]+)\s*\(/.exec(text)
      // The same line with only the await gone
      if (m && added.some((a) => a.text === text.replace(/\bawait\s+/, ""))) found.push({ file: rel, hazard: "missing await", why: `the change dropped the await on ${m[1]}()` })
    }
  }
  return found
}

// A file that adds a way in from outside
const NEW_API = /(^|\/)(app\/api\/.+\/route\.[jt]sx?|pages\/api\/.+\.[jt]sx?|routes\/.+\.[jt]sx?)$|(^|\/)actions\/[^/]+\.[jt]sx?$/
const BOUNDARY = /\b(toThrow|rejects|assert\.(throws|rejects)|pytest\.raises|assertRaises|ValueError|TypeError|RangeError)\b|\b(40[0-9]|41[0-9]|42[0-9])\b|\b(null|undefined|None|NaN|Infinity)\b|\b(empty|invalid|missing|malformed|unauthori[sz]ed|forbidden|boundary|negative|overflow|too (long|large|big)|zero)\b|\(\s*(""|''|\[\]|\{\})\s*[,)]/i

/** Whether this change adds something a caller can reach: a route, an action, or a new exported function */
export function newSurface(diffs) {
  const out = []
  for (const { rel, before, after } of diffs) {
    if (after === null || isTest(rel) || !CODE.test(rel)) continue
    if (before === null && NEW_API.test(rel)) out.push(rel)
    else {
      const was = exportedFunctions(before)
      if ([...exportedFunctions(after).keys()].some((n) => !was.has(n))) out.push(rel)
    }
  }
  return out
}

/** Whether this change's test lines try a bad input: an error, an empty value, a boundary */
export function hasBoundaryTest(diffs) {
  return diffs.some(({ rel, before, after }) => isTest(rel) && addedLines(before, after).some(({ text }) => !COMMENT.test(text) && BOUNDARY.test(text)))
}

const BLANK = /^(none|n\/?a|tbd|todo|nothing|no|unknown|-+)\.?$/i
const MIN_TEXT = 12
const clean = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : "")
const said = (value) => clean(value).length >= MIN_TEXT && !BLANK.test(clean(value))
export const MIN_FAILURES = 2

/**
 * The file a covered_by names: models write "test/a.test.js mocks the clock" or "tests/test_a.py::test_null", and the
 * check needs the path alone. "" when a sentence names no file. shortcut: a path with a space in it needs backticks.
 */
function coveredFile(value) {
  const text = clean(value)
  const bare = (word) => word.replace(/^["'(`]+/, "").replace(/(?:::|#|:\d).*$/, "").replace(/["'`),:;.]+$/, "")
  const named = (word) => /[^/\\]\.[a-z]\w*$/i.test(word)
  const words = text.split(" ").map(bare)
  if (words.length === 1) return words[0]
  const files = [...[...text.matchAll(/`([^`]+)`/g)].map((m) => bare(m[1])), ...words].filter(named)
  return files.find((word) => /[/\\]|\.(?:test|spec)\./.test(word)) ?? files[0] ?? ""
}

/**
 * The pre-mortem a plan must carry: how this could fail and what will prove it
 * doesn't, what else shares this surface, and which bad inputs were thought
 * through. `covered_by` turns a hypothesis into an obligation: the file must
 * exist before the plan can read verified. Code can't judge the thinking, so
 * it refuses blanks and makes each claim cost a test.
 * @returns {{ premortem?: object, problem?: string }}
 */
export function checkPremortem(input, steps) {
  if (!input && steps < 2) return {}
  const sent = Array.isArray(input?.failures) ? input.failures : []
  const failures = sent.filter((f) => said(f?.what)).map((f) => ({ what: clean(f.what), coveredBy: coveredFile(f.covered_by ?? f.coveredBy) }))
  const distinct = new Set(failures.map((f) => f.what.toLowerCase()))
  const open = failures.find((f) => !f.coveredBy)
  const radius = (Array.isArray(input?.blast_radius) ? input.blast_radius : []).filter(said).map(clean)
  const negatives = (Array.isArray(input?.negatives) ? input.negatives : []).filter(said).map(clean)
  // Everything that is missing, at once: an agent told one thing at a time sends the plan again for each
  const missing = []
  if (distinct.size < MIN_FAILURES) {
    const silent = sent.length - failures.length
    const count = !sent.length ? "you sent none" : silent ? `${silent} of the ${sent.length} you sent have no \`what\` that says how it breaks` : `you sent ${distinct.size}`
    missing.push(`failures: at least ${MIN_FAILURES} different ways this could crash or misbehave, each with covered_by, the test file that will prove it can't (${count})`)
  }
  if (open) missing.push(`failures: "${open.what}" needs covered_by, the path of the test file that will prove it can't happen`)
  if (!radius.length) missing.push("blast_radius: the other features, tables or routes that share this surface")
  if (!negatives.length) missing.push("negatives: the bad inputs to handle (nulls, empty states, boundary values, timeouts)")
  if (missing.length)
    return { problem: `This plan needs a pre-mortem before anything is built. Missing: ${missing.map((m) => `premortem.${m}`).join("; ")}. Its shape: {"failures": [{"what": "how it breaks", "covered_by": "test/a.test.js"}, …], "blast_radius": ["…"], "negatives": ["…"]}` }
  return { premortem: { failures: failures.slice(0, 6), blastRadius: radius.slice(0, 12), negatives: negatives.slice(0, 12) } }
}
