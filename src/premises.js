// Human-confirmed, scalar facts only. The binding lives on the record itself,
// so removing the record removes the link. Only the clock needs separate state.
import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { projectRoot } from "./skill-switches.js"
import { projectKey } from "./runrecord.js"
import { kriyaHome } from "./paths.js"
import { privateDir, sidecar } from "./private-sidecar.js"
import { isNever, readNever } from "./never-send.js"
import { constantLiteral } from "./syntax-evidence.js"
import { importGraph, importers } from "./recon.js"
import { sha256 } from "./trust.js"
import { listMemory, refusal } from "./memory-local.js"
import { readJournal } from "./journal.js"

const fold = (s) => s.normalize("NFC").toLowerCase()
const validPath = (path) => typeof path === "string" && path.split("/").every((x) => /^[\w@-][\w@. -]*$/.test(x) && !/[. ]$/.test(x))
const scalar = (v) => typeof v === "boolean" || Number.isSafeInteger(v) || (typeof v === "string" && /^[\w .:/@+-]{1,80}$/.test(v))
const sensitive = /secret|password|credential|private|bearer|api[_-]?key|token|\.env\b/i
const key = (p) => JSON.stringify([p.scope, fold(p.subject), fold(p.predicate)])
function extract(root, { file, pointer, symbol }, home) {
  if (!validPath(file) || sensitive.test(file)) throw Error("path")
  let path = root
  for (const piece of file.split("/")) {
    const names = readdirSync(path).filter((x) => fold(x) === fold(piece))
    if (names.length !== 1 || names[0] !== piece) throw Error("case")
    path = join(path, piece)
    if (lstatSync(path).isSymbolicLink()) throw Error("path")
  }
  const st = lstatSync(path)
  if (!st.isFile() || st.nlink !== 1 || st.size > 1024 * 1024 || isNever(path, readNever(home))) throw Error("private")
  const text = readFileSync(path, "utf8")
  if (file.endsWith(".json") && typeof pointer === "string" && pointer.startsWith("/") && !/~(?![01])/.test(pointer)) {
    let value = JSON.parse(text)
    for (const part of pointer.slice(1).split("/")) {
      const name = part.replaceAll("~1", "/").replaceAll("~0", "~")
      if (!value || typeof value !== "object" || !Object.hasOwn(value, name)) throw Error("missing")
      value = value[name]
    }
    return value
  }
  if (!/\.[cm]?[jt]s$/.test(file) || !/^[$a-zA-Z_][$\w]*$/.test(symbol)) throw Error("extractor")
  return constantLiteral(file, text, symbol)
}

export function bindPremise(cwd, home, p, approvedFiles = []) {
  const { scope, subject, predicate, typedValue, reviewBy, supersedes = null } = p
  const { file, pointer, symbol } = p.evidencePointer ?? {}
  const evidencePointer = { file, ...(pointer === undefined ? { symbol } : { pointer }) }
  const now = Date.now()
  if (
    typeof (pointer ?? symbol) !== "string" ||
    /[\x00-\x1f\x7f]/.test(pointer ?? symbol) ||
    (pointer ?? symbol).length > 160 ||
    p.public !== true ||
    !Array.isArray(approvedFiles) ||
    !approvedFiles.includes(file) ||
    !validPath(file) ||
    !(scope === "." || (validPath(scope) && file.startsWith(scope + "/"))) ||
    ![subject, predicate].every((s) => typeof s === "string" && /^[\w .-]{1,64}$/.test(s) && s.trim() === s) ||
    !scalar(typedValue) ||
    !Number.isSafeInteger(reviewBy) ||
    reviewBy <= now ||
    (supersedes !== null && !/^[a-f0-9-]{12}$/.test(supersedes)) ||
    sensitive.test(JSON.stringify([scope, subject, predicate, typedValue, evidencePointer])) ||
    refusal([subject, predicate, typedValue, pointer ?? symbol].join(" "))
  )
    throw Error("Approve public evidence and a future review date")
  if (supersedes && !reviewPremises(cwd, home).some((r) => r.id === supersedes && key(r) === key(p)))
    throw Error("Choose an existing fact with this key")
  const value = extract(projectRoot(cwd), evidencePointer, home)
  if (value !== typedValue) throw Error("Evidence differs")
  return { scope, subject, predicate, typedValue, evidencePointer, digest: sha256(JSON.stringify(value)), reviewBy, supersedes, confirmedAt: now }
}

export function reviewPremises(cwd, home = kriyaHome(), { now = Date.now(), extractor = extract, memory, journal } = {}) {
  const root = projectRoot(cwd)
  const rows = [...(memory ?? listMemory(cwd, home)).filter((e) => e.confirmed), ...(journal ?? readJournal(cwd, home))]
    .filter((e) => e.premise)
    .map((e) => ({ id: e.id, ...e.premise, phrases: [e.content, e.what, e.why, ...(e.rejected ?? [])].filter(Boolean) }))
  if (!rows.length) return []
  let rollback = true
  try {
    const clock = sidecar(privateDir(home, "premises", projectKey(root)), "clock")
    clock.locked(() => {
      const last = clock.read()?.now ?? 0
      if (Number.isSafeInteger(now) && now >= last) {
        if (now > last) clock.write({ now })
        rollback = false
      }
    })
  } catch {}
  const scopes = new Map(),
    groups = new Map()
  for (const r of rows) {
    if (!scopes.has(fold(r.scope))) scopes.set(fold(r.scope), new Set())
    scopes.get(fold(r.scope)).add(r.scope)
    if (!groups.has(key(r))) groups.set(key(r), [])
    groups.get(key(r)).push(r)
  }
  for (const group of groups.values()) {
    const replaced = new Set(group.map((r) => r.supersedes))
    const conflict = new Set(group.filter((r) => !replaced.has(r.id)).map((r) => r.typedValue)).size > 1
    for (const r of group) {
      if (r.supersedes && !group.some((other) => other.id === r.supersedes)) r.supersedes = null
      if (rollback || now < r.confirmedAt) r.reason = "clock"
      else if (now >= r.reviewBy) r.reason = "overdue"
      else if (scopes.get(fold(r.scope)).size > 1) r.reason = "case"
      else if (replaced.has(r.id)) r.reason = "superseded"
      else if (conflict) r.reason = "conflict"
      else
        try {
          const value = extractor(root, r.evidencePointer, home)
          if (value !== r.typedValue || sha256(JSON.stringify(value)) !== r.digest) r.reason = "changed"
        } catch (error) {
          r.reason = error.message === "case" ? "case" : "extractor"
        }
    }
  }
  return rows
}

export const reference = (r) =>
  r.reason
    ? `Review ${r.id} (${r.reason})`
    : `[${r.id}] ${r.scope} ${r.subject} ${r.predicate} = ${JSON.stringify(r.typedValue)} (${r.evidencePointer.file}#${r.evidencePointer.symbol ?? r.evidencePointer.pointer})`

export function rankPremises(root, rows, message) {
  const words = new Set(message.split(/[^\w$./-]+/))
  let graph
  return new Map(
    rows.map((r) => {
      const { file, symbol } = r.evidencePointer
      let score = words.has(file) || words.has(symbol) ? 3 : 0
      if (root && !score && message.includes("."))
        try {
          graph ??= importGraph(root)
          if (importers(root, file, graph).some((x) => words.has(x))) score = 2
        } catch {}
      return [r.id, score]
    }),
  )
}
