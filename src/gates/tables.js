import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

// Session 1B: what G-DATA checks in a pipeline's output beyond "twice gives
// the same". Every rule is one the person declared with `kriya gates use
// data`; findings name columns, counts and row numbers, never a value.

const BYTES = 64 * 1024 * 1024
const EMPTY = new Set(["", "null", "NULL", "None", "NaN", "nan", "\\N"])
const empty = (v) => v === null || v === undefined || EMPTY.has(String(v).trim())

/** RFC 4180: quotes, doubled quotes, separators and line breaks inside quotes. */
function delimited(text, sep) {
  const out = []
  let row = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[++i]
      else quoted = false
    } else if (c === '"' && cell === "") quoted = true
    else if (c === sep) row.push(cell), (cell = "")
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(cell)
      if (row.length > 1 || row[0] !== "") out.push(row)
      row = []
      cell = ""
    } else cell += c
  }
  if (cell !== "" || row.length) out.push([...row, cell])
  return out
}

/**
 * A table: one file, or every readable part of a folder.
 * @returns {{ columns: string[], rows: Array<{ row: number, values: Record<string, unknown> }> } | { unreadable: string }} `row` counts the header as row 1
 */
export function readTables(root, rel) {
  const abs = join(root, rel)
  if (!existsSync(abs)) return { unreadable: `${rel} doesn't exist` }
  const files = statSync(abs).isDirectory() ? readdirSync(abs, { recursive: true }).map(String).sort().map((n) => join(abs, n)).filter((p) => /\.(csv|tsv|jsonl|ndjson)$/i.test(p) && statSync(p).isFile()) : [abs]
  if (!files.length || files.some((p) => !/\.(csv|tsv|jsonl|ndjson)$/i.test(p))) return { unreadable: `${rel} isn't CSV, TSV or JSON lines, the formats this check reads; have the pipeline's fixture write one of them` }
  if (files.reduce((n, p) => n + statSync(p).size, 0) > BYTES) return { unreadable: `${rel} is over 64 MB; point the gate at a small fixture` }
  const columns = new Set()
  const rows = []
  for (const p of files) {
    const text = readFileSync(p, "utf8").replace(/^\uFEFF/, "")
    if (/\.(jsonl|ndjson)$/i.test(p)) {
      for (const [i, line] of text.split("\n").entries()) {
        if (!line.trim()) continue
        let values
        try {
          values = JSON.parse(line)
        } catch {
          return { unreadable: `${rel} has a line that isn't JSON (row ${i + 1})` }
        }
        for (const k of Object.keys(values ?? {})) columns.add(k)
        rows.push({ row: i + 1, values: values ?? {} })
      }
      continue
    }
    const [header = [], ...body] = delimited(text, /\.tsv$/i.test(p) ? "\t" : ",")
    const names = header.map((h) => h.trim())
    for (const h of names) columns.add(h)
    for (const [i, cells] of body.entries()) rows.push({ row: i + 2, values: Object.fromEntries(names.map((h, n) => [h, cells[n]])) })
  }
  return { columns: [...columns], rows }
}

const luhn = (digits) => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][d] : Number(d)), 0) % 10 === 0
// Long bare numbers are ids far more often than cards or phones: those need their usual shape
const PII = [
  ["email addresses", (v) => /[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(v)],
  ["phone numbers", (v, column) => /(^|\s)\+\d[\d\s-]{8,15}\d\b/.test(v) || (/phone|mobile/i.test(column) && /^\D*(\d\D*){10,13}$/.test(v))],
  ["card numbers", (v, column) => /\b[3-6]\d{3}[ -]\d{4}[ -]\d{4}[ -]\d{4}\b/.test(v) || (/card/i.test(column) && /^\d{13,19}$/.test(v.trim()) && luhn(v.trim()))],
  ["Aadhaar-like numbers", (v) => /(?<![\d -])[2-9]\d{3}[ -]\d{4}[ -]\d{4}(?![ -]?\d)/.test(v)],
  ["US social security numbers", (v) => /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/.test(v)],
  ["PAN numbers", (v) => /\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/.test(v)],
]

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`
const keyOf = (values, key) => JSON.stringify(key.map((k) => String(values[k] ?? "")))
const percent = (x) => `${Math.round(x * 1000) / 10}%`

/** The declared rules a table breaks. */
export function tableProblems({ columns, rows }, { key = [], required = [], maxNull, minRows, noPii } = {}) {
  const problems = []
  for (const c of new Set([...key, ...required])) if (!columns.includes(c)) problems.push(`there is no column "${c}"`)
  if (minRows !== undefined && rows.length < minRows) problems.push(`the output has ${plural(rows.length, "row")}, fewer than the ${minRows} required`)
  const limited = required.length ? required : maxNull !== undefined ? columns : []
  for (const c of new Set([...key, ...limited])) {
    if (!columns.includes(c)) continue
    const missing = rows.filter((r) => empty(r.values[c]))
    if (missing.length / (rows.length || 1) > (key.includes(c) ? 0 : (maxNull ?? 0))) problems.push(`"${c}" is empty in ${missing.length} of ${plural(rows.length, "row")} (first at row ${missing[0].row})`)
  }
  if (key.length && key.every((k) => columns.includes(k))) {
    const seen = new Map()
    for (const r of rows) seen.set(keyOf(r.values, key), [...(seen.get(keyOf(r.values, key)) ?? []), r.row])
    const repeated = [...seen.values()].filter((at) => at.length > 1)
    if (repeated.length) problems.push(`${plural(repeated.reduce((n, at) => n + at.length, 0), "row")} share a key (${key.join(", ")}), e.g. rows ${repeated[0].slice(0, 4).join(", ")}`)
  }
  if (noPii)
    for (const c of columns)
      for (const [what, test] of PII) {
        const hit = rows.find((r) => !empty(r.values[c]) && test(String(r.values[c]), c))
        if (hit) problems.push(`"${c}" holds ${what} (first at row ${hit.row})`)
      }
  return { problems }
}

/** Leakage and label coverage between a training and a test table. */
export function splitProblems(train, test, { key = [], label } = {}) {
  const problems = []
  const notes = []
  const by = key.length ? key : train.columns.filter((c) => test.columns.includes(c))
  const known = new Set(train.rows.map((r) => keyOf(r.values, by)))
  const shared = test.rows.filter((r) => known.has(keyOf(r.values, by)))
  if (shared.length) {
    const what = `${shared.length} of ${plural(test.rows.length, "test row")} is also in the training data (${key.length ? `same ${key.join(", ")}` : "identical rows"}; first at row ${shared[0].row})`
    // Without a key a few equal rows can be two people alike
    if (key.length || shared.length / test.rows.length > 0.01) problems.push(what)
    else notes.push(what)
  }
  if (label) {
    for (const [name, t] of [["training", train], ["test", test]]) if (!t.columns.includes(label)) problems.push(`the ${name} data has no label column "${label}"`)
    if (problems.length && !train.columns.includes(label)) return { problems, notes }
    const count = (t) => t.rows.reduce((m, r) => m.set(String(r.values[label] ?? ""), (m.get(String(r.values[label] ?? "")) ?? 0) + 1), new Map())
    const a = count(train)
    const b = count(test)
    // More than 50 different labels is a number to predict, not a class
    if (a.size && a.size <= 50) {
      const unseen = [...b.keys()].filter((k) => !a.has(k)).length
      if (unseen) problems.push(`${unseen} class${unseen === 1 ? "" : "es"} in the test data never appear${unseen === 1 ? "s" : ""} in training`)
      const least = Math.min(...a.values()) / train.rows.length
      if (a.size > 1 && least < 0.1) notes.push(`the smallest class is ${percent(least)} of ${train.rows.length} training rows: accuracy will mislead, so report recall or PR-AUC for it`)
      const shift = Math.max(...[...a].map(([k, n]) => Math.abs(n / train.rows.length - (b.get(k) ?? 0) / (test.rows.length || 1))))
      if (shift > 0.2) notes.push(`a class's share differs by ${percent(shift)} between training and test: stratify the split, or say why it differs`)
    }
  }
  return { problems, notes }
}
