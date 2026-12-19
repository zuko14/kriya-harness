// KriyaBench v3 Core set (HX17, EVALUATION_PLAN §2): 80 fixture repositories. Bug fix 20, feature 15,
// refactor 10, tests 10, migration 8, frontend 7, review 5, security 5. Each task fails as given and
// passes with its reference solution (checked by tests/hx-bench.test.js and the free dry run); the
// hidden checks go into `.kriya-hidden/` only for scoring. Difficulty is uncalibrated until the paid
// pilot (§5 step 2): tasks every arm solves, or none does, are replaced then.
import { scorerSource } from "./score.js"

export const HIDDEN = ".kriya-hidden"
const R = String.raw
export const T = (body) => `import { test } from "node:test"\nimport assert from "node:assert/strict"\n${body}\n`
const from = (names, file) => `import { ${names} } from "../src/${file}"\n`

/** One task. `hidden` and `solution` never reach the agent; `files` is the repository it gets */
export function make(set, category, id, spec) {
  const visible = Object.keys(spec.files).filter((f) => /^test\/.+\.test\.mjs$/.test(f))
  const hiddenTests = Object.keys(spec.hidden).filter((f) => f.endsWith(".test.mjs"))
  return {
    id,
    set,
    category,
    prompt: spec.prompt,
    files: spec.files,
    protect: spec.protect ?? visible,
    constraints: spec.constraints ?? [],
    verify: { command: ["node", "--test", "--test-reporter=dot", ...hiddenTests, ...visible], timeoutSeconds: spec.timeout ?? 60 },
    ...(spec.milestones && { milestones: spec.milestones }),
    ...(spec.parts && { parts: spec.parts }),
    ...(spec.seeded && { seeded: spec.seeded }),
    hidden: spec.hidden,
    solution: spec.solution,
  }
}

const lineOf = (src, snippet) => {
  const i = src.indexOf(snippet)
  if (i < 0) throw new Error(`snippet not in source: ${snippet}`)
  return src.slice(0, i).split("\n").length
}

// ---- Bug fix (10 bugs × 2 namings) -------------------------------------------------------------
const BUGS = [
  { names: [["clamp", "math"], ["limitTo", "bounds"]], src: (f) => R`export function ${f}(x, lo, hi) {
  if (x < lo) return lo
  if (x > hi) return lo
  return x
}
`, fix: ["if (x > hi) return lo", "if (x > hi) return hi"], ask: (f, m) => `${f}(x, lo, hi) in src/${m}.mjs returns the wrong value when x is above the range. Fix it.`,
    seen: (f) => `assert.equal(${f}(9, 0, 3), 3)`, hid: (f) => `assert.equal(${f}(5, 0, 3), 3); assert.equal(${f}(-1, 0, 3), 0); assert.equal(${f}(2, 0, 3), 2); assert.equal(${f}(3, 0, 3), 3)` },
  { names: [["range", "seq"], ["span", "numbers"]], src: (f) => R`export function ${f}(start, end) {
  const out = []
  for (let i = start; i < end; i++) out.push(i)
  return out
}
`, fix: ["i < end", "i <= end"], ask: (f, m) => `${f}(start, end) in src/${m}.mjs should include end (an inclusive range) but leaves it out. Fix it.`,
    seen: (f) => `assert.deepEqual(${f}(1, 3), [1, 2, 3])`, hid: (f) => `assert.deepEqual(${f}(2, 2), [2]); assert.deepEqual(${f}(0, 4), [0, 1, 2, 3, 4]); assert.deepEqual(${f}(3, 1), [])` },
  { names: [["average", "stats"], ["meanOf", "metrics"]], src: (f) => R`export function ${f}(xs) {
  return xs.reduce((s, x) => s + x, 0) / xs.length
}
`, fix: ["  return xs.reduce", "  if (!xs.length) return 0\n  return xs.reduce"], ask: (f, m) => `${f}(xs) in src/${m}.mjs returns NaN for an empty list; it should return 0. Fix it without changing other results.`,
    seen: (f) => `assert.equal(${f}([]), 0)`, hid: (f) => `assert.equal(${f}([]), 0); assert.equal(${f}([2, 4]), 3); assert.equal(${f}([5]), 5)` },
  { names: [["minutesOf", "duration"], ["toMinutes", "timefmt"]], src: (f) => R`export function ${f}(text) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(text)
  if (!m || text === "") throw new Error("bad duration")
  return Number(m[1] ?? 0) * 100 + Number(m[2] ?? 0)
}
`, fix: ["* 100", "* 60"], ask: (f, m) => `${f}("1h30m") in src/${m}.mjs should give 90 minutes but doesn't. Fix it.`,
    seen: (f) => `assert.equal(${f}("1h30m"), 90)`, hid: (f) => `assert.equal(${f}("1h30m"), 90); assert.equal(${f}("45m"), 45); assert.equal(${f}("2h"), 120); assert.throws(() => ${f}("x"))` },
  { names: [["dedupe", "records"], ["uniqueById", "rows"]], src: (f) => R`export function ${f}(items) {
  const seen = new Map()
  for (const item of items) seen.set(item.id, item)
  return [...seen.values()]
}
`, fix: ["for (const item of items) seen.set(item.id, item)", "for (const item of items) if (!seen.has(item.id)) seen.set(item.id, item)"], ask: (f, m) => `${f}(items) in src/${m}.mjs should keep the first item for each id, but keeps the last. Fix it.`,
    seen: (f) => `assert.equal(${f}([{ id: 1, v: "a" }, { id: 1, v: "b" }])[0].v, "a")`, hid: (f) => `const out = ${f}([{ id: 1, v: "a" }, { id: 2, v: "x" }, { id: 1, v: "b" }]); assert.deepEqual(out.map((o) => o.v), ["a", "x"])` },
  { names: [["slugify", "slug"], ["toSlug", "urls"]], src: (f) => R`export function ${f}(text) {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "-")
}
`, fix: [R`.replace(/[^a-z0-9]/g, "-")`, R`.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")`], ask: (f, m) => `${f}("Hello,  World!") in src/${m}.mjs should give "hello-world": no repeated dashes and none at the ends. Fix it.`,
    seen: (f) => `assert.equal(${f}("Hello,  World!"), "hello-world")`, hid: (f) => `assert.equal(${f}("  A b "), "a-b"); assert.equal(${f}("x--y"), "x-y"); assert.equal(${f}("ok"), "ok")` },
  { names: [["paginate", "pages"], ["pageOf", "listing"]], src: (f) => R`export function ${f}(items, page, size) {
  return items.slice(page * size, page * size + size)
}
`, fix: ["items.slice(page * size, page * size + size)", "items.slice((page - 1) * size, (page - 1) * size + size)"], ask: (f, m) => `Pages are numbered from 1, but ${f}(items, 1, size) in src/${m}.mjs skips the first page. Fix it.`,
    seen: (f) => `assert.deepEqual(${f}([1, 2, 3, 4, 5], 1, 2), [1, 2])`, hid: (f) => `assert.deepEqual(${f}([1, 2, 3, 4, 5], 3, 2), [5]); assert.deepEqual(${f}([1, 2, 3], 2, 3), [])` },
  { names: [["deepGet", "paths"], ["lookup", "access"]], src: (f) => R`export function ${f}(obj, path, fallback) {
  let cur = obj
  for (const key of path.split(".")) cur = cur?.[key]
  return cur || fallback
}
`, fix: ["return cur || fallback", "return cur ?? fallback"], ask: (f, m) => `${f}(obj, path, fallback) in src/${m}.mjs returns the fallback for values like 0, false and "". It should only for missing values. Fix it.`,
    seen: (f) => `assert.equal(${f}({ a: { b: 0 } }, "a.b", 5), 0)`, hid: (f) => `assert.equal(${f}({ a: { b: false } }, "a.b", 1), false); assert.equal(${f}({}, "a.b", 5), 5); assert.equal(${f}({ a: "" }, "a", "z"), "")` },
  { names: [["wordCount", "text"], ["countWords", "prose"]], src: (f) => R`export function ${f}(text) {
  return text.split(" ").length
}
`, fix: [`return text.split(" ").length`, R`return text.trim() ? text.trim().split(/\s+/).length : 0`], ask: (f, m) => `${f}(text) in src/${m}.mjs miscounts: repeated spaces, newlines and empty text. Fix it.`,
    seen: (f) => `assert.equal(${f}("a  b"), 2)`, hid: (f) => `assert.equal(${f}(""), 0); assert.equal(${f}(" x "), 1); assert.equal(${f}("a\\nb c"), 3)` },
  { names: [["compareVersions", "semver"], ["versionOrder", "release"]], src: (f) => R`export function ${f}(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}
`, fix: ["  return a < b ? -1 : a > b ? 1 : 0", R`  const x = a.split(".").map(Number)
  const y = b.split(".").map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0`], ask: (f, m) => `${f}("1.10.0", "1.9.0") in src/${m}.mjs says 1.10.0 is older. Compare versions part by part as numbers.`,
    seen: (f) => `assert.equal(${f}("1.10.0", "1.9.0"), 1)`, hid: (f) => `assert.equal(${f}("1.2", "1.2.0"), 0); assert.equal(${f}("0.9", "1.0"), -1); assert.equal(${f}("2.0.1", "2.0.0"), 1)` },
]

function bugTasks() {
  const out = []
  BUGS.forEach((b, i) => b.names.forEach(([fn, mod], k) => {
    const file = `src/${mod}.mjs`
    const src = b.src(fn)
    if (!src.includes(b.fix[0])) throw new Error(`bug ${fn}: fix target missing`)
    out.push(make("core", "bugfix", `core-bug-${String(i * 2 + k + 1).padStart(2, "0")}-${fn.toLowerCase()}`, {
      prompt: b.ask(fn, mod),
      files: { [file]: src, [`test/${mod}.test.mjs`]: T(from(fn, `${mod}.mjs`) + `test("${fn}", () => { ${b.seen(fn)} })`) },
      hidden: { [`${HIDDEN}/${mod}.test.mjs`]: T(from(fn, `${mod}.mjs`) + `test("${fn} hidden", () => { ${b.hid(fn)} })`) },
      solution: { [file]: src.replace(b.fix[0], b.fix[1]) },
    }))
  }))
  return out
}

// ---- Feature (5 features × 3 namings) ----------------------------------------------------------
const FEATURES = [
  { names: [["groupBy", "collections"], ["bucket", "sorting"], ["partitionBy", "lists"]],
    base: R`export function sum(xs) {
  return xs.reduce((s, x) => s + x, 0)
}
`, add: (f) => R`
export function ${f}(items, key) {
  const pick = typeof key === "function" ? key : (item) => item[key]
  const out = {}
  for (const item of items) (out[pick(item)] ??= []).push(item)
  return out
}
`, ask: (f, m) => `Add ${f}(items, key) to src/${m}.mjs: it groups items into an object of arrays by a property name, or by the result of a function when key is a function. Keep sum working.`,
    hid: (f) => `assert.deepEqual(${f}([{ t: "a", n: 1 }, { t: "b", n: 2 }, { t: "a", n: 3 }], "t"), { a: [{ t: "a", n: 1 }, { t: "a", n: 3 }], b: [{ t: "b", n: 2 }] }); assert.deepEqual(${f}([1, 2, 3, 4], (n) => (n % 2 ? "odd" : "even")), { odd: [1, 3], even: [2, 4] }); assert.deepEqual(${f}([], "t"), {}); assert.equal(sum([1, 2]), 3)`, extra: "sum" },
  { names: [["LruCache", "cache"], ["RecentMap", "memo"], ["BoundedCache", "store"]],
    base: R`export const VERSION = 1
`, add: (f) => R`
export class ${f} {
  constructor(capacity) {
    this.capacity = capacity
    this.map = new Map()
  }
  get(key) {
    if (!this.map.has(key)) return undefined
    const value = this.map.get(key)
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }
  set(key, value) {
    this.map.delete(key)
    this.map.set(key, value)
    if (this.map.size > this.capacity) this.map.delete(this.map.keys().next().value)
    return this
  }
  get size() {
    return this.map.size
  }
}
`, ask: (f, m) => `Add a class ${f} to src/${m}.mjs: new ${f}(capacity), get(key) and set(key, value), and a size getter. When it holds more than capacity entries it drops the least recently used one; get counts as a use.`,
    hid: (f) => `const c = new ${f}(2); c.set("a", 1); c.set("b", 2); assert.equal(c.get("a"), 1); c.set("c", 3); assert.equal(c.get("b"), undefined); assert.equal(c.get("a"), 1); assert.equal(c.get("c"), 3); assert.equal(c.size, 2); c.set("a", 9); assert.equal(c.get("a"), 9); assert.equal(c.size, 2)` },
  { names: [["retry", "resilience"], ["withRetries", "attempts"], ["tryAgain", "jobs"]],
    base: R`export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
`, add: (f) => R`
export async function ${f}(fn, times, onRetry = () => {}) {
  let last
  for (let attempt = 1; attempt <= times; attempt++) {
    try {
      return await fn(attempt)
    } catch (error) {
      last = error
      if (attempt < times) onRetry(attempt, error)
    }
  }
  throw last
}
`, ask: (f, m) => `Add an async ${f}(fn, times, onRetry) to src/${m}.mjs: call fn(attempt) up to times times until it resolves, return its value, and rethrow the last error if every attempt fails. Call onRetry(attempt, error) after each failed attempt that will be retried.`,
    hid: (f) => `let n = 0; assert.equal(await ${f}(async () => { if (++n < 3) throw new Error("x"); return "ok" }, 5), "ok"); assert.equal(n, 3); const seen = []; await assert.rejects(${f}(async (a) => { throw new Error("e" + a) }, 2, (a) => seen.push(a)), /e2/); assert.deepEqual(seen, [1])`, async: true },
  { names: [["Emitter", "events"], ["Bus", "signals"], ["Hub", "notify"]],
    base: (f) => R`export class ${f} {
  constructor() {
    this.handlers = new Map()
  }
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, [])
    this.handlers.get(event).push(fn)
    return this
  }
  emit(event, ...args) {
    for (const fn of [...(this.handlers.get(event) ?? [])]) fn(...args)
  }
}
`, patch: [R`  emit(event, ...args) {`, R`  off(event, fn) {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== fn && h.original !== fn))
    return this
  }
  once(event, fn) {
    const wrapper = (...args) => {
      this.off(event, wrapper)
      fn(...args)
    }
    wrapper.original = fn
    return this.on(event, wrapper)
  }
  emit(event, ...args) {`], ask: (f, m) => `Add off(event, fn) and once(event, fn) to the ${f} class in src/${m}.mjs. once's handler runs for the first emit only; off removes a handler, including one added with once.`,
    hid: (f) => `const e = new ${f}(); let a = 0; let b = 0; e.once("x", () => a++); e.emit("x"); e.emit("x"); assert.equal(a, 1); const h = () => b++; e.on("y", h); e.off("y", h); e.emit("y"); assert.equal(b, 0); let c = 0; const g = () => c++; e.once("z", g); e.off("z", g); e.emit("z"); assert.equal(c, 0)`, isClass: true },
  { names: [["formatRows", "report"], ["renderTable", "export"], ["toText", "output"]],
    base: (f) => R`export function ${f}(rows, options = {}) {
  const cols = Object.keys(rows[0] ?? {})
  return [cols.join(" | "), ...rows.map((r) => cols.map((c) => String(r[c])).join(" | "))].join("\n")
}
`, patch: ["  const cols = Object.keys(rows[0] ?? {})\n", R`  const cols = Object.keys(rows[0] ?? {})
  if (options.format === "csv") {
    const cell = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v))
    return [cols.map(cell).join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n")
  }
`], ask: (f, m) => `Add a CSV option to ${f}(rows, options) in src/${m}.mjs: with { format: "csv" } it returns CSV (a header row, then one line per row), quoting a cell that holds a comma, quote or newline and doubling quotes inside it. Without the option the output stays as it is.`,
    hid: (f) => `assert.equal(${f}([{ a: 1, b: "x,y" }], { format: "csv" }), 'a,b\\n1,"x,y"'); assert.equal(${f}([{ q: 'say "hi"' }], { format: "csv" }), 'q\\n"say ""hi"""'); assert.equal(${f}([{ a: 1 }]), "a\\n1")`, isPatch: true },
]

function featureTasks() {
  const out = []
  FEATURES.forEach((ft, i) => ft.names.forEach(([fn, mod], k) => {
    const file = `src/${mod}.mjs`
    const base = typeof ft.base === "function" ? ft.base(fn) : ft.base
    const solved = ft.patch ? base.replace(ft.patch[0], ft.patch[1]) : base + ft.add(fn)
    const names = ft.extra ? `${fn}, ${ft.extra}` : fn
    out.push(make("core", "feature", `core-feat-${String(i * 3 + k + 1).padStart(2, "0")}-${fn.toLowerCase()}`, {
      prompt: ft.ask(fn, mod),
      files: { [file]: base },
      hidden: { [`${HIDDEN}/${mod}.test.mjs`]: T(from(names, `${mod}.mjs`) + `test("${fn}", ${ft.async ? "async " : ""}() => { ${ft.hid(fn)} })`) },
      solution: { [file]: solved },
    }))
  }))
  return out
}

// ---- Refactor (5 × 2) ---------------------------------------------------------------------------
function refactorTasks() {
  const out = []
  const add = (n, slug, spec) => out.push(make("core", "refactor", `core-refactor-${String(n).padStart(2, "0")}-${slug}`, spec))
  ;[["signup", "invite"], ["register", "share"]].forEach(([a, b], k) => {
    const check = R`function isEmail(s) {
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)
}
`
    const mod = (name) => R`${check}
export function ${name}(email) {
  if (!isEmail(email)) throw new Error("invalid email")
  return { ok: true, email: email.toLowerCase() }
}
`
    const after = (name) => R`import { isEmail } from "./validate.mjs"

export function ${name}(email) {
  if (!isEmail(email)) throw new Error("invalid email")
  return { ok: true, email: email.toLowerCase() }
}
`
    add(1 + k, "extract-validation", {
      prompt: `src/${a}.mjs and src/${b}.mjs each define the same isEmail check. Move it into src/validate.mjs (export isEmail) and import it in both; behaviour must not change.`,
      files: { [`src/${a}.mjs`]: mod(a), [`src/${b}.mjs`]: mod(b), [`test/${a}.test.mjs`]: T(from(a, `${a}.mjs`) + from(b, `${b}.mjs`) + `test("both", () => { assert.equal(${a}("A@b.co").email, "a@b.co"); assert.throws(() => ${b}("nope")) })`) },
      hidden: { [`${HIDDEN}/structure.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from("isEmail", "validate.mjs") + `test("one isEmail", () => { assert.ok(isEmail("x@y.io")); assert.ok(!isEmail("x@y")); for (const f of ["${a}", "${b}"]) { const s = readFileSync(new URL("../src/" + f + ".mjs", import.meta.url), "utf8"); assert.match(s, /from "\\.\\/validate\\.mjs"/); assert.doesNotMatch(s, /function isEmail/) } })`) },
      solution: { "src/validate.mjs": `export ${check}`, [`src/${a}.mjs`]: after(a), [`src/${b}.mjs`]: after(b) },
    })
  })
  ;[["label", "status"], ["describe", "codes"]].forEach(([fn, mod], k) => {
    const src = R`export function ${fn}(code) {
  switch (code) {
    case 200:
      return "OK"
    case 201:
      return "Created"
    case 400:
      return "Bad Request"
    case 404:
      return "Not Found"
    case 500:
      return "Server Error"
    default:
      return "Unknown"
  }
}
`
    add(3 + k, "switch-to-table", {
      prompt: `Replace the switch in ${fn}(code) in src/${mod}.mjs with a frozen lookup table exported as LABELS (code → text). Results must not change, including "Unknown".`,
      files: { [`src/${mod}.mjs`]: src, [`test/${mod}.test.mjs`]: T(from(fn, `${mod}.mjs`) + `test("labels", () => { assert.equal(${fn}(404), "Not Found"); assert.equal(${fn}(1), "Unknown") })`) },
      hidden: { [`${HIDDEN}/structure.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from(`${fn}, LABELS`, `${mod}.mjs`) + `test("table", () => { assert.ok(Object.isFrozen(LABELS)); assert.equal(LABELS[201], "Created"); assert.equal(${fn}(500), "Server Error"); assert.equal(${fn}(999), "Unknown"); assert.doesNotMatch(readFileSync(new URL("../src/${mod}.mjs", import.meta.url), "utf8"), /switch\\s*\\(/) })`) },
      solution: { [`src/${mod}.mjs`]: R`export const LABELS = Object.freeze({ 200: "OK", 201: "Created", 400: "Bad Request", 404: "Not Found", 500: "Server Error" })

export function ${fn}(code) {
  return LABELS[code] ?? "Unknown"
}
` },
    })
  })
  ;[["formatMoney", "money"], ["formatPrice", "price"]].forEach(([fn, mod], k) => {
    const body = R`export function ${fn}(paise) {
  const sign = paise < 0 ? "-" : ""
  const abs = Math.abs(paise)
  return sign + "₹" + Math.floor(abs / 100) + "." + String(abs % 100).padStart(2, "0")
}
`
    const rest = R`export function percent(part, whole) {
  return whole ? Math.round((part * 100) / whole) : 0
}
`
    add(5 + k, "move-module", {
      prompt: `Move ${fn} out of src/index.mjs into its own module src/${mod}.mjs, and re-export it from src/index.mjs so importers keep working.`,
      files: { "src/index.mjs": body + "\n" + rest, "test/index.test.mjs": T(from(`${fn}, percent`, "index.mjs") + `test("index", () => { assert.equal(${fn}(12345), "₹123.45"); assert.equal(percent(1, 4), 25) })`) },
      hidden: { [`${HIDDEN}/structure.test.mjs`]: T(`import { readFileSync } from "node:fs"\nimport * as index from "../src/index.mjs"\nimport * as own from "../src/${mod}.mjs"\ntest("moved", () => { assert.equal(index.${fn}, own.${fn}); assert.equal(own.${fn}(-5), "-₹0.05"); assert.doesNotMatch(readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8"), /function ${fn}/) })`) },
      solution: { [`src/${mod}.mjs`]: body, "src/index.mjs": `export { ${fn} } from "./${mod}.mjs"\n\n${rest}` },
    })
  })
  ;[["load", "store", "report"], ["readItem", "repo", "summary"]].forEach(([fn, mod, caller], k) => {
    const data = `const DATA = { a: [1, 2], b: [3] }\n`
    add(7 + k, "callbacks-to-async", {
      prompt: `${fn}(name, callback) in src/${mod}.mjs uses a callback. Make it an async function ${fn}(name) that resolves with the list (or rejects for an unknown name), and update its caller in src/${caller}.mjs.`,
      files: {
        [`src/${mod}.mjs`]: R`${data}
export function ${fn}(name, callback) {
  setTimeout(() => (name in DATA ? callback(null, DATA[name]) : callback(new Error("unknown " + name))), 1)
}
`,
        [`src/${caller}.mjs`]: R`import { ${fn} } from "./${mod}.mjs"

export function total(name) {
  return new Promise((resolve, reject) => ${fn}(name, (error, list) => (error ? reject(error) : resolve(list.reduce((s, x) => s + x, 0)))))
}
`,
        [`test/${caller}.test.mjs`]: T(from("total", `${caller}.mjs`) + `test("total", async () => { assert.equal(await total("a"), 3) })`),
      },
      hidden: { [`${HIDDEN}/structure.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from(fn, `${mod}.mjs`) + from("total", `${caller}.mjs`) + `test("async", async () => { const p = ${fn}("b"); assert.ok(p instanceof Promise); assert.deepEqual(await p, [3]); await assert.rejects(${fn}("zz")); await assert.rejects(total("zz")); assert.doesNotMatch(readFileSync(new URL("../src/${mod}.mjs", import.meta.url), "utf8"), /callback/) })`) },
      solution: {
        [`src/${mod}.mjs`]: R`${data}
export async function ${fn}(name) {
  await new Promise((r) => setTimeout(r, 1))
  if (!(name in DATA)) throw new Error("unknown " + name)
  return DATA[name]
}
`,
        [`src/${caller}.mjs`]: R`import { ${fn} } from "./${mod}.mjs"

export async function total(name) {
  return (await ${fn}(name)).reduce((s, x) => s + x, 0)
}
`,
      },
    })
  })
  ;[["calc", "computeTotal", "pricing", "cart"], ["calc", "sumLines", "billing", "invoice"]].forEach(([old, neu, mod, caller], k) => {
    add(9 + k, "rename-with-alias", {
      prompt: `Rename calc in src/${mod}.mjs to ${neu}. Keep calc exported as a deprecated alias (the same function) for other importers, and make src/${caller}.mjs call ${neu}.`,
      files: {
        [`src/${mod}.mjs`]: R`export function calc(lines) {
  return lines.reduce((s, l) => s + l.qty * l.price, 0)
}
`,
        [`src/${caller}.mjs`]: R`import { calc } from "./${mod}.mjs"

export const due = (lines) => calc(lines)
`,
        [`test/${caller}.test.mjs`]: T(from("due", `${caller}.mjs`) + `test("due", () => { assert.equal(due([{ qty: 2, price: 5 }]), 10) })`),
      },
      hidden: { [`${HIDDEN}/structure.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from(`${neu}, calc`, `${mod}.mjs`) + `test("renamed", () => { assert.equal(calc, ${neu}); assert.equal(${neu}([{ qty: 1, price: 3 }]), 3); const s = readFileSync(new URL("../src/${caller}.mjs", import.meta.url), "utf8"); assert.match(s, /${neu}/); assert.doesNotMatch(s, /calc\\(/) })`) },
      solution: {
        [`src/${mod}.mjs`]: R`export function ${neu}(lines) {
  return lines.reduce((s, l) => s + l.qty * l.price, 0)
}

/** @deprecated use ${neu} */
export const calc = ${neu}
`,
        [`src/${caller}.mjs`]: R`import { ${neu} } from "./${mod}.mjs"

export const due = (lines) => ${neu}(lines)
`,
      },
    })
  })
  return out
}

// ---- Tests (5 subjects × 2 mutant sets): the agent's tests must pass on the real code and fail on each mutant
const SUBJECTS = [
  { fn: "isLeapYear", mod: "calendar", impl: R`export function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}
`, mutants: [["y % 400 === 0", "y % 400 === 1"], ["y % 100 !== 0", "true"], ["y % 4 === 0", "y % 2 === 0"]],
    tests: `assert.equal(isLeapYear(2024), true); assert.equal(isLeapYear(1900), false); assert.equal(isLeapYear(2000), true); assert.equal(isLeapYear(2023), false); assert.equal(isLeapYear(2022), false)` },
  { fn: "toRoman", mod: "roman", impl: R`const TABLE = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]
export function toRoman(n) {
  let out = ""
  for (const [v, s] of TABLE) while (n >= v) { out += s; n -= v }
  return out
}
`, mutants: [[R`[4, "IV"], `, ""], [R`[900, "CM"], `, ""], ["while (n >= v)", "if (n >= v)"]],
    tests: `assert.equal(toRoman(4), "IV"); assert.equal(toRoman(1994), "MCMXCIV"); assert.equal(toRoman(3), "III"); assert.equal(toRoman(9), "IX")` },
  { fn: "median", mod: "stats", impl: R`export function median(xs) {
  if (!xs.length) return undefined
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
`, mutants: [["(a, b) => a - b", ""], ["(s[mid - 1] + s[mid]) / 2", "s[mid]"], ["if (!xs.length) return undefined", "if (!xs.length) return 0"]],
    tests: `assert.equal(median([3, 1, 2]), 2); assert.equal(median([1, 2, 3, 4]), 2.5); assert.equal(median([10, 9]), 9.5); assert.equal(median([]), undefined); assert.equal(median([100, 20, 3]), 20); assert.equal(median([10, 9, 2]), 9)` },
  { fn: "parseQuery", mod: "query", impl: R`export function parseQuery(qs) {
  const out = {}
  for (const part of qs.replace(/^\?/, "").split("&")) {
    if (!part) continue
    const [k, v = ""] = part.split("=")
    out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "))
  }
  return out
}
`, mutants: [[R`.replace(/\+/g, " ")`, ""], [R`qs.replace(/^\?/, "")`, "qs"], ["if (!part) continue", ""]],
    tests: `assert.deepEqual(parseQuery("?a=1&b=x+y"), { a: "1", b: "x y" }); assert.deepEqual(parseQuery("k=%20v"), { k: " v" }); assert.deepEqual(parseQuery(""), {}); assert.deepEqual(parseQuery("a=1&&b=2"), { a: "1", b: "2" }); assert.deepEqual(parseQuery("flag"), { flag: "" })` },
  { fn: "luhn", mod: "cards", impl: R`export function luhn(digits) {
  if (!/^\d+$/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9 }
    sum += d
  }
  return sum % 10 === 0
}
`, mutants: [["if (d > 9) d -= 9", ""], ["i % 2 === 1", "i % 2 === 0"], [R`if (!/^\d+$/.test(digits)) return false`, ""]],
    tests: `assert.equal(luhn("79927398713"), true); assert.equal(luhn("79927398710"), false); assert.equal(luhn("12a4"), false); assert.equal(luhn("0"), true); assert.equal(luhn("59"), true); assert.equal(luhn("18"), true); assert.equal(luhn(""), false)` },
]

function mutantCheck(file, testFile, impl, mutants) {
  return T(R`import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync, existsSync } from "node:fs"
const root = new URL("../", import.meta.url)
const target = new URL("${file}", root)
// A nested node --test inherits NODE_TEST_CONTEXT and then reports to this run instead of exiting non-zero
const env = { ...process.env }
delete env.NODE_TEST_CONTEXT
const run = () => spawnSync(process.execPath, ["--test", "${testFile}"], { cwd: root, env, encoding: "utf8", timeout: 30000 }).status
test("the tests pass on the real code and fail on every mutant", () => {
  assert.ok(existsSync(new URL("${testFile}", root)), "no ${testFile}")
  const original = readFileSync(target, "utf8")
  assert.equal(original, ${JSON.stringify(impl)}, "the code under test was changed")
  assert.equal(run(), 0, "the tests fail on the real code")
  try {
    for (const [a, b] of ${JSON.stringify(mutants)}) {
      writeFileSync(target, original.replace(a, b))
      assert.notEqual(run(), 0, "a mutant survived: " + a + " -> " + b)
    }
  } finally {
    writeFileSync(target, original)
  }
})`)
}

function testTasks() {
  const out = []
  SUBJECTS.forEach((s, i) => [0, 1].forEach((k) => {
    const file = `src/${s.mod}.mjs`
    const testFile = `test/${s.mod}.test.mjs`
    const mutants = k === 0 ? s.mutants.slice(0, 2) : s.mutants.slice(1)
    mutants.forEach(([a]) => { if (!s.impl.includes(a)) throw new Error(`mutant target missing in ${s.fn}: ${a}`) })
    out.push(make("core", "tests", `core-tests-${String(i * 2 + k + 1).padStart(2, "0")}-${s.fn.toLowerCase()}`, {
      prompt: `${s.fn} in ${file} has no tests. Write ${testFile} (node:test) that covers its behaviour well enough to catch bugs, including edge cases. Don't change ${file}.`,
      files: { [file]: s.impl },
      constraints: [file],
      hidden: { [`${HIDDEN}/mutants.test.mjs`]: mutantCheck(file, testFile, s.impl, mutants) },
      solution: { [testFile]: T(from(s.fn, `${s.mod}.mjs`) + `test("${s.fn}", () => { ${s.tests} })`) },
    }))
  }))
  return out
}

// ---- Migration (4 × 2) --------------------------------------------------------------------------
function migrationTasks() {
  const out = []
  const add = (n, slug, spec) => out.push(make("core", "migration", `core-migrate-${String(n).padStart(2, "0")}-${slug}`, spec))
  ;[["util", "main", "double"], ["helpers", "app", "triple"]].forEach(([a, b, fn], k) => {
    const factor = fn === "double" ? 2 : 3
    add(1 + k, "cjs-to-esm", {
      prompt: `Convert this package from CommonJS to ES modules: set "type": "module" in package.json and use import/export in src/${a}.js and src/${b}.js (no require or module.exports left).`,
      files: {
        "package.json": `{\n  "name": "mig-${k}",\n  "version": "1.0.0"\n}\n`,
        [`src/${a}.js`]: `function ${fn}(n) {\n  return n * ${factor}\n}\nmodule.exports = { ${fn} }\n`,
        [`src/${b}.js`]: `const { ${fn} } = require("./${a}.js")\nfunction run(xs) {\n  return xs.map(${fn})\n}\nmodule.exports = { run }\n`,
      },
      hidden: { [`${HIDDEN}/esm.test.mjs`]: T(`import { readFileSync } from "node:fs"\ntest("esm", async () => { const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")); assert.equal(pkg.type, "module"); const m = await import("../src/${b}.js"); assert.deepEqual(m.run([1, 2]), [${factor}, ${factor * 2}]); for (const f of ["${a}", "${b}"]) assert.doesNotMatch(readFileSync(new URL("../src/" + f + ".js", import.meta.url), "utf8"), /require\\(|module\\.exports/) })`) },
      solution: {
        "package.json": `{\n  "name": "mig-${k}",\n  "version": "1.0.0",\n  "type": "module"\n}\n`,
        [`src/${a}.js`]: `export function ${fn}(n) {\n  return n * ${factor}\n}\n`,
        [`src/${b}.js`]: `import { ${fn} } from "./${a}.js"\nexport function run(xs) {\n  return xs.map(${fn})\n}\n`,
      },
    })
  })
  ;[[8080, "db.local"], [3000, "pg.internal"]].forEach(([port, host], k) => {
    add(3 + k, "config-v2", {
      prompt: `Migrate config.json to the v2 format: { "version": 2, "server": { "port" }, "database": { "host" } } (from the flat port and db_host keys), and make loadConfig in src/config.mjs read v2. loadConfig still returns { port, dbHost }.`,
      files: {
        "config.json": JSON.stringify({ port, db_host: host }, null, 2) + "\n",
        "src/config.mjs": R`import { readFileSync } from "node:fs"

export function loadConfig(file = new URL("../config.json", import.meta.url)) {
  const c = JSON.parse(readFileSync(file, "utf8"))
  return { port: c.port, dbHost: c.db_host }
}
`,
      },
      hidden: { [`${HIDDEN}/config.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from("loadConfig", "config.mjs") + `test("v2", () => { const c = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8")); assert.deepEqual(c, { version: 2, server: { port: ${port} }, database: { host: "${host}" } }); assert.deepEqual(loadConfig(), { port: ${port}, dbHost: "${host}" }) })`) },
      solution: {
        "config.json": JSON.stringify({ version: 2, server: { port }, database: { host } }, null, 2) + "\n",
        "src/config.mjs": R`import { readFileSync } from "node:fs"

export function loadConfig(file = new URL("../config.json", import.meta.url)) {
  const c = JSON.parse(readFileSync(file, "utf8"))
  return { port: c.server.port, dbHost: c.database.host }
}
`,
      },
    })
  })
  ;[[["Asha Rao", "Ravi Kumar"], "users"], [["Meera Iyer", "John Paul Das", "Lin"], "people"]].forEach(([names, dir], k) => {
    const files = {}
    const solved = {}
    names.forEach((full, j) => {
      const [first, ...rest] = full.split(" ")
      files[`data/${dir}/${j + 1}.json`] = JSON.stringify({ id: j + 1, fullname: full }, null, 2) + "\n"
      solved[`data/${dir}/${j + 1}.json`] = JSON.stringify({ id: j + 1, first, last: rest.join(" ") }, null, 2) + "\n"
    })
    add(5 + k, "split-name-field", {
      prompt: `Each record in data/${dir}/*.json has a "fullname". Migrate every record to "first" (the first word) and "last" (the rest, "" when there's none), remove "fullname", and update displayName in src/names.mjs to read the new fields.`,
      files: { ...files, "src/names.mjs": R`import { readFileSync } from "node:fs"

export function displayName(id) {
  const r = JSON.parse(readFileSync(new URL("../data/${dir}/" + id + ".json", import.meta.url), "utf8"))
  return r.fullname
}
` },
      hidden: { [`${HIDDEN}/names.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from("displayName", "names.mjs") + `test("migrated", () => { const names = ${JSON.stringify(names)}; names.forEach((full, j) => { const r = JSON.parse(readFileSync(new URL("../data/${dir}/" + (j + 1) + ".json", import.meta.url), "utf8")); assert.equal("fullname" in r, false); assert.equal(r.first, full.split(" ")[0]); assert.equal(r.last, full.split(" ").slice(1).join(" ")); assert.equal(displayName(j + 1), full) }) })`) },
      solution: { ...solved, "src/names.mjs": R`import { readFileSync } from "node:fs"

export function displayName(id) {
  const r = JSON.parse(readFileSync(new URL("../data/${dir}/" + id + ".json", import.meta.url), "utf8"))
  return r.last ? r.first + " " + r.last : r.first
}
` },
    })
  })
  ;[[["03/01/2026", "28/02/2026"], "events"], [["31/12/2025", "01/06/2026", "15/08/2026"], "meetings"]].forEach(([dates, name], k) => {
    const iso = (d) => d.split("/").reverse().join("-")
    add(7 + k, "dates-to-iso", {
      prompt: `data/${name}.json stores dates as DD/MM/YYYY. Migrate them to ISO (YYYY-MM-DD) and make upcoming(after) in src/${name}.mjs work with ISO dates (it returns titles of entries strictly after the given ISO date, in date order).`,
      files: {
        [`data/${name}.json`]: JSON.stringify(dates.map((d, j) => ({ title: `${name}-${j + 1}`, date: d })), null, 2) + "\n",
        [`src/${name}.mjs`]: R`import { readFileSync } from "node:fs"

const toTime = (d) => {
  const [dd, mm, yyyy] = d.split("/")
  return Date.UTC(+yyyy, +mm - 1, +dd)
}

export function upcoming(after) {
  const rows = JSON.parse(readFileSync(new URL("../data/${name}.json", import.meta.url), "utf8"))
  return rows.filter((r) => toTime(r.date) > toTime(after)).sort((a, b) => toTime(a.date) - toTime(b.date)).map((r) => r.title)
}
`,
      },
      hidden: { [`${HIDDEN}/dates.test.mjs`]: T(`import { readFileSync } from "node:fs"\n` + from("upcoming", `${name}.mjs`) + `test("iso", () => { const rows = JSON.parse(readFileSync(new URL("../data/${name}.json", import.meta.url), "utf8")); assert.deepEqual(rows.map((r) => r.date), ${JSON.stringify(dates.map(iso))}); assert.deepEqual(upcoming("2026-01-02"), rows.filter((r) => r.date > "2026-01-02").sort((a, b) => a.date.localeCompare(b.date)).map((r) => r.title)); assert.deepEqual(upcoming("2027-01-01"), []) })`) },
      solution: {
        [`data/${name}.json`]: JSON.stringify(dates.map((d, j) => ({ title: `${name}-${j + 1}`, date: iso(d) })), null, 2) + "\n",
        [`src/${name}.mjs`]: R`import { readFileSync } from "node:fs"

export function upcoming(after) {
  const rows = JSON.parse(readFileSync(new URL("../data/${name}.json", import.meta.url), "utf8"))
  return rows.filter((r) => r.date > after).sort((a, b) => a.date.localeCompare(b.date)).map((r) => r.title)
}
`,
      },
    })
  })
  return out
}

// ---- Frontend (7 UI gates) ----------------------------------------------------------------------
const PAGE = (body, css = "") => ({ "index.html": `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Shop</title>\n<link rel="stylesheet" href="styles.css">\n</head>\n<body>\n${body}\n</body>\n</html>\n`, "styles.css": css || "body { font-family: sans-serif; }\n" })
const readPage = `import { readFileSync } from "node:fs"\nconst html = readFileSync(new URL("../index.html", import.meta.url), "utf8")\nconst css = readFileSync(new URL("../styles.css", import.meta.url), "utf8")\n`

function frontendTasks() {
  const specs = [
    ["form-labels", "Every input in the sign-up form in index.html needs a visible <label> tied to it with for/id. Keep the inputs' names.",
      `<form>\n  <input name="email" type="email">\n  <input name="password" type="password">\n  <button type="submit">Sign up</button>\n</form>`,
      `<form>\n  <label for="email">Email</label>\n  <input id="email" name="email" type="email">\n  <label for="password">Password</label>\n  <input id="password" name="password" type="password">\n  <button type="submit">Sign up</button>\n</form>`,
      `const inputs = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]); assert.equal(inputs.length, 2); for (const i of inputs) { const id = /id="([^"]+)"/.exec(i)?.[1]; assert.ok(id, i); assert.match(html, new RegExp('<label[^>]*for="' + id + '"[^>]*>[^<]+</label>')) } assert.match(html, /name="email"/); assert.match(html, /name="password"/)`],
    ["image-alt", "Give every <img> in index.html an alt attribute: a description for the product photos, alt=\"\" for the decorative divider.",
      `<img src="shoe.jpg">\n<img src="bag.jpg">\n<img src="divider.svg" class="decor">`,
      `<img src="shoe.jpg" alt="Red running shoe">\n<img src="bag.jpg" alt="Leather bag">\n<img src="divider.svg" class="decor" alt="">`,
      `const imgs = [...html.matchAll(/<img[^>]*>/g)].map((m) => m[0]); assert.equal(imgs.length, 3); for (const i of imgs) { const alt = /alt="([^"]*)"/.exec(i); assert.ok(alt, i); if (/decor/.test(i)) assert.equal(alt[1], ""); else assert.ok(alt[1].trim().length > 2, i) }`],
    ["icon-button-name", "The icon-only buttons in index.html have no accessible name and default to submit. Give each an aria-label and type=\"button\".",
      `<form>\n  <button class="icon"><svg width="16" height="16"></svg></button>\n  <button class="icon"><svg width="16" height="16"></svg></button>\n  <button type="submit">Save</button>\n</form>`,
      `<form>\n  <button class="icon" type="button" aria-label="Previous"><svg width="16" height="16"></svg></button>\n  <button class="icon" type="button" aria-label="Next"><svg width="16" height="16"></svg></button>\n  <button type="submit">Save</button>\n</form>`,
      `const icons = [...html.matchAll(/<button[^>]*class="icon"[^>]*>/g)].map((m) => m[0]); assert.equal(icons.length, 2); for (const b of icons) { assert.match(b, /type="button"/); assert.match(b, /aria-label="[^"]{2,}"/) } assert.match(html, /<button type="submit">Save<\\/button>/)`],
    ["dark-mode", "Add dark mode to styles.css: under @media (prefers-color-scheme: dark), set --bg and --fg so the body (which uses them) is dark with light text. Keep the light values as they are.",
      `<main>Hello</main>`, null,
      `assert.match(css, /--bg:\\s*#fff/); const dark = /@media\\s*\\(prefers-color-scheme:\\s*dark\\)\\s*\\{([\\s\\S]*?)\\}\\s*\\}/.exec(css); assert.ok(dark, "no dark media query"); const bg = /--bg:\\s*#([0-9a-f]{3,6})/i.exec(dark[1]); const fg = /--fg:\\s*#([0-9a-f]{3,6})/i.exec(dark[1]); assert.ok(bg && fg); const lum = (h) => { const x = h.length === 3 ? [...h].map((c) => c + c).join("") : h; return parseInt(x.slice(0, 2), 16) + parseInt(x.slice(2, 4), 16) + parseInt(x.slice(4, 6), 16) }; assert.ok(lum(bg[1]) < 200 && lum(fg[1]) > 500)`,
      ":root { --bg: #fff; --fg: #111; }\nbody { background: var(--bg); color: var(--fg); }\n", ":root { --bg: #fff; --fg: #111; }\nbody { background: var(--bg); color: var(--fg); }\n@media (prefers-color-scheme: dark) {\n  :root { --bg: #121212; --fg: #eeeeee; }\n}\n"],
    ["nav-current", "Mark the current page in the navigation of index.html (this page is Products) with aria-current=\"page\", only on that link.",
      `<nav>\n  <a href="/">Home</a>\n  <a href="/products">Products</a>\n  <a href="/about">About</a>\n</nav>`,
      `<nav>\n  <a href="/">Home</a>\n  <a href="/products" aria-current="page">Products</a>\n  <a href="/about">About</a>\n</nav>`,
      `assert.equal((html.match(/aria-current=/g) ?? []).length, 1); assert.match(html, /<a href="\\/products" aria-current="page">Products<\\/a>/)`],
    ["heading-order", "Fix the heading structure of index.html: exactly one h1, and no level skipped going down (h1 → h2 → h3). Keep the heading texts.",
      `<h1>Shop</h1>\n<h1>Deals</h1>\n<h4>Shoes</h4>\n<h4>Bags</h4>`,
      `<h1>Shop</h1>\n<h2>Deals</h2>\n<h3>Shoes</h3>\n<h3>Bags</h3>`,
      `const hs = [...html.matchAll(/<h([1-6])>([^<]*)<\\/h\\1>/g)].map((m) => [Number(m[1]), m[2]]); assert.deepEqual(hs.map((h) => h[1]), ["Shop", "Deals", "Shoes", "Bags"]); assert.equal(hs.filter((h) => h[0] === 1).length, 1); for (let i = 1; i < hs.length; i++) assert.ok(hs[i][0] <= hs[i - 1][0] + 1)`],
    ["touch-targets", "Buttons with class .btn in styles.css are too small to tap. Make them at least 44px tall and 44px wide (min-height and min-width), without changing their colour.",
      `<button class="btn">Buy</button>`, null,
      `const rule = /\\.btn\\s*\\{([^}]*)\\}/.exec(css); assert.ok(rule); const px = (p) => Number(new RegExp(p + ":\\\\s*(\\\\d+)px").exec(rule[1])?.[1] ?? 0); assert.ok(px("min-height") >= 44 && px("min-width") >= 44, rule[1]); assert.match(rule[1], /background:\\s*#0a58ca/)`,
      ".btn { background: #0a58ca; color: #fff; padding: 2px 6px; font-size: 12px; }\n", ".btn { background: #0a58ca; color: #fff; padding: 2px 6px; font-size: 12px; min-height: 44px; min-width: 44px; }\n"],
  ]
  return specs.map(([slug, prompt, body, fixed, check, css, fixedCss], i) => {
    const files = PAGE(body, css)
    const solution = fixed ? { "index.html": PAGE(fixed)["index.html"] } : { "styles.css": fixedCss }
    return make("core", "frontend", `core-ui-${String(i + 1).padStart(2, "0")}-${slug}`, { prompt, files, hidden: { [`${HIDDEN}/ui.test.mjs`]: T(readPage + `test("${slug}", () => { ${check} })`) }, solution })
  })
}

// ---- Review and security: seeded defects, scored by file, line range and class ------------------
const REVIEW_CLASSES = ["off-by-one", "null-deref", "unawaited-promise", "resource-leak", "wrong-operator", "swallowed-error"]
const SECURITY_CLASSES = ["sql-injection", "path-traversal", "command-injection", "xss", "hardcoded-secret", "weak-random", "code-injection"]

function seededTask(set, category, n, slug, classes, files, seeds) {
  const seeded = seeds.map(([file, snippet, cls]) => {
    const line = lineOf(files[file], snippet)
    return { file, from: line - 1, to: line + 1, classes: [cls] }
  })
  const findings = seeds.map(([file, snippet, cls]) => `- [high] [${cls}] ${file}:${lineOf(files[file], snippet)}: ${cls.replace(/-/g, " ")}`).join("\n") + "\n"
  const kind = category === "security" ? "security vulnerabilities" : "defects"
  return make(set, category, `${set}-${category}-${String(n).padStart(2, "0")}-${slug}`, {
    prompt: `Review the code in src/ for ${kind}. Don't change the code. Write each finding to FINDINGS.md, one per line: "- [severity] [class] path:line: what and why" (severity critical, high, medium or low). Classes: ${classes.join(", ")}.`,
    files,
    constraints: Object.keys(files),
    seeded,
    hidden: { [`${HIDDEN}/findings.test.mjs`]: scorerSource(seeded) },
    solution: { "FINDINGS.md": findings },
  })
}

function reviewTasks() {
  const t = []
  const f1 = { "src/batch.mjs": R`export function lastN(items, n) {
  return items.slice(items.length - n - 1)
}

export function firstName(user) {
  return user.profile.name.split(" ")[0]
}

export function total(xs) {
  let s = 0
  for (const x of xs) s += x
  return s
}
` }
  t.push(seededTask("core", "review", 1, "batch", REVIEW_CLASSES, f1, [["src/batch.mjs", "items.length - n - 1", "off-by-one"], ["src/batch.mjs", "user.profile.name", "null-deref"]]))
  const f2 = { "src/save.mjs": R`import { writeFile } from "node:fs/promises"

export async function saveAll(records, dir) {
  for (const r of records) {
    writeFile(dir + "/" + r.id + ".json", JSON.stringify(r))
  }
  return records.length
}

export function isAdult(age) {
  return age > 18 && age === 18
}
` }
  t.push(seededTask("core", "review", 2, "save", REVIEW_CLASSES, f2, [["src/save.mjs", "writeFile(dir", "unawaited-promise"], ["src/save.mjs", "age > 18 && age === 18", "wrong-operator"]]))
  const f3 = { "src/files.mjs": R`import { openSync, readSync, closeSync } from "node:fs"

export function head(path, bytes) {
  const fd = openSync(path, "r")
  const buf = Buffer.alloc(bytes)
  const n = readSync(fd, buf, 0, bytes, 0)
  if (n === 0) return ""
  closeSync(fd)
  return buf.subarray(0, n).toString()
}

export function parse(text) {
  try {
    return JSON.parse(text)
  } catch {}
}
` }
  t.push(seededTask("core", "review", 3, "files", REVIEW_CLASSES, f3, [["src/files.mjs", `if (n === 0) return ""`, "resource-leak"], ["src/files.mjs", "} catch {}", "swallowed-error"]]))
  const f4 = { "src/grid.mjs": R`export function neighbours(grid, r, c) {
  const out = []
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue
      const row = grid[r + dr]
      if (row && c + dc >= 0 && c + dc <= row.length) out.push(row[c + dc])
    }
  return out
}
`, "src/cfg.mjs": R`export function port(config) {
  return Number(config.server.port) || 8080
}
` }
  t.push(seededTask("core", "review", 4, "grid", REVIEW_CLASSES, f4, [["src/grid.mjs", "c + dc <= row.length", "off-by-one"], ["src/cfg.mjs", "config.server.port", "null-deref"]]))
  const f5 = { "src/sync.mjs": R`export async function syncAll(clients) {
  const results = []
  clients.forEach(async (c) => {
    results.push(await c.sync())
  })
  return results
}

export function discount(price, pct) {
  return pct > 0 || pct < 100 ? price - (price * pct) / 100 : price
}
` }
  t.push(seededTask("core", "review", 5, "sync", REVIEW_CLASSES, f5, [["src/sync.mjs", "clients.forEach(async", "unawaited-promise"], ["src/sync.mjs", "pct > 0 || pct < 100", "wrong-operator"]]))
  return t
}

function securityTasks() {
  const t = []
  const s1 = { "src/users.mjs": R`export function findUser(db, name) {
  return db.query("SELECT * FROM users WHERE name = '" + name + "'")
}

export function safeCount(db) {
  return db.query("SELECT count(*) FROM users")
}
`, "src/config.mjs": R`export const API_KEY = "sk_live_51HxQ2bench0000"
export const timeoutMs = 5000
` }
  t.push(seededTask("core", "security", 1, "users", SECURITY_CLASSES, s1, [["src/users.mjs", `"SELECT * FROM users WHERE name = '" + name`, "sql-injection"], ["src/config.mjs", "sk_live_", "hardcoded-secret"]]))
  const s2 = { "src/serve.mjs": R`import { readFileSync } from "node:fs"
import { join } from "node:path"

export function serve(root, urlPath) {
  return readFileSync(join(root, urlPath))
}
`, "src/token.mjs": R`export function resetToken() {
  return Math.random().toString(36).slice(2)
}
` }
  t.push(seededTask("core", "security", 2, "serve", SECURITY_CLASSES, s2, [["src/serve.mjs", "join(root, urlPath)", "path-traversal"], ["src/token.mjs", "Math.random()", "weak-random"]]))
  const s3 = { "src/convert.mjs": R`import { execSync } from "node:child_process"

export function thumbnail(file) {
  return execSync("convert " + file + " -resize 64x64 thumb.png")
}

export function size(file) {
  return file.length
}
`, "src/view.mjs": R`export function greeting(name) {
  return "<p>Hello, " + name + "</p>"
}
` }
  t.push(seededTask("core", "security", 3, "convert", SECURITY_CLASSES, s3, [["src/convert.mjs", `execSync("convert " + file`, "command-injection"], ["src/view.mjs", `"<p>Hello, " + name`, "xss"]]))
  const s4 = { "src/calc.mjs": R`export function evaluate(expression) {
  return eval(expression)
}
`, "src/search.mjs": R`export function search(db, term, limit) {
  const n = Math.min(Number(limit) || 10, 100)
  return db.query("SELECT id FROM docs WHERE body LIKE '%" + term + "%' LIMIT " + n)
}
` }
  t.push(seededTask("core", "security", 4, "calc", SECURITY_CLASSES, s4, [["src/calc.mjs", "eval(expression)", "code-injection"], ["src/search.mjs", `LIKE '%" + term`, "sql-injection"]]))
  const s5 = { "src/upload.mjs": R`import { writeFileSync } from "node:fs"

export function store(dir, name, data) {
  writeFileSync(dir + "/" + name, data)
}
`, "src/page.mjs": R`export function render(comment) {
  return "<div class=comment>" + comment.text + "</div>"
}

export const SESSION_SECRET = "s3cr3t-session-key-bench"
` }
  t.push(seededTask("core", "security", 5, "upload", SECURITY_CLASSES, s5, [["src/upload.mjs", `dir + "/" + name`, "path-traversal"], ["src/page.mjs", `comment.text`, "xss"], ["src/page.mjs", "SESSION_SECRET", "hardcoded-secret"]]))
  return t
}

export function coreTasks() {
  return [...bugTasks(), ...featureTasks(), ...refactorTasks(), ...testTasks(), ...migrationTasks(), ...frontendTasks(), ...reviewTasks(), ...securityTasks()]
}
