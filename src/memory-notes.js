import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, normalize } from "node:path"

import { importGraph } from "./recon.js"
import { terms } from "./terms.js"

// What a note in memory is about, whether that still exists, and which notes contradict each other (H4-27). Code only
// points these out: nothing here deletes, confirms or decides. shortcut: contradictions are read in English only; a note
// in another script is ranked and searched, never compared

const MAX_ABOUT = 8
// Packages whose name is an everyday word: only in backticks, or with a version
const EVERYDAY = new Set(["next", "open", "debug", "glob", "request", "async", "which", "path", "util", "events", "url", "process", "config", "colors", "through", "once", "send", "got", "ms", "go", "classnames", "commander", "progress", "uuid", "zone"])
const SKIP = new Set(["node_modules", "dist", "build", "vendor", "target"])

/** The packages a project declares: its package.json files two folders deep, and requirements.txt */
export function packagesOf(root) {
  const found = new Set()
  const look = (dir, depth) => {
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      // Not ours to read
    }
    for (const e of entries) {
      if (e.isDirectory() && depth < 2 && !e.name.startsWith(".") && !SKIP.has(e.name)) look(join(dir, e.name), depth + 1)
      try {
        if (e.name === "package.json") {
          const { dependencies, devDependencies, peerDependencies, optionalDependencies } = JSON.parse(readFileSync(join(dir, e.name), "utf8"))
          for (const name of Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies })) found.add(name.toLowerCase())
        } else if (e.name === "requirements.txt") for (const line of readFileSync(join(dir, e.name), "utf8").split("\n")) found.add(/^\s*([\w.-]+)/.exec(line)?.[1]?.toLowerCase())
      } catch {
        // Not JSON right now: it declares nothing we can read
      }
    }
  }
  look(root, 0)
  found.delete(undefined)
  return found
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const word = (name) => `(?<![\\w@/.-])${escape(name)}(?![\\w/-]|\\.\\w)`
const says = (text, name) => (EVERYDAY.has(name) ? text.includes(`\`${name}\``) || new RegExp(`${word(name)}?@\\d`, "i").test(text) : new RegExp(word(name), "i").test(text))
const inText = (graph, name) => {
  const re = new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`)
  return graph.files.some((f) => re.test(graph.text(f)))
}

/** The files, names in the code and packages a note mentions, those that exist as it is saved; undefined for none */
export function aboutOf(text, root) {
  const paths = [...new Set((text.match(/[\w@.-]+(?:\/[\w@.-]+)*\/?/g) ?? []).map((p) => p.replace(/^\.\/|[./]+$/g, "")))].filter((p) => /[/.]/.test(p) && !normalize(p).startsWith("..") && existsSync(join(root, p)))
  const names = [...new Set(text.match(/[A-Za-z_$][\w$]*/g) ?? [])].filter((s) => s.length > 3 && (/[a-z][A-Z]|[A-Za-z]_[A-Za-z]/.test(s) || text.includes(`\`${s}\``)) && !paths.some((p) => p.includes(s)))
  const graph = names.length ? importGraph(root) : undefined
  const about = {
    paths: paths.slice(0, MAX_ABOUT),
    symbols: names.filter((s) => inText(graph, s)).slice(0, MAX_ABOUT),
    packages: [...packagesOf(root)].filter((p) => says(text, p)).slice(0, MAX_ABOUT),
  }
  return Object.values(about).some((l) => l.length) ? about : undefined
}

/** For each of a project's notes about things that are all gone: what they were */
export function goneFrom(notes, root) {
  if (!existsSync(root)) return new Map()
  let packages
  let graph
  const gone = new Map()
  for (const { id, about } of notes) {
    if (!about) continue
    const left =
      about.paths.some((p) => existsSync(join(root, p))) ||
      about.packages.some((p) => (packages ??= packagesOf(root)).has(p)) ||
      about.symbols.some((s) => inText((graph ??= importGraph(root)), s))
    if (!left) gone.set(id, [...about.paths, ...about.symbols, ...about.packages])
  }
  return gone
}

/* ─────────────────────────────── contradictions ─────────────────────────────── */

const RUNTIMES = ["node", "python", "ruby", "java", "go", "php", "postgres", "postgresql", "mysql", "redis", "typescript", "react", "npm", "pnpm", "yarn", "bun", "deno", "rust", "swift", "kotlin", "xcode"]
const TOOLS = ["jest", "vitest", "mocha", "pytest", "eslint", "prettier", "sqlite", "tailwind"]
const PLACES = /\b(production|staging|ci|tests?|local(?:ly)?|dev(?:elopment)?|docker|windows|mac(?:os)?|linux)\b/gi
const places = (text) => new Set((text.match(PLACES) ?? []).map((p) => p.toLowerCase().replace(/(?:ly|s|elopment|os)$/, "")))

const parts = (v) => v.split(".").map(Number)
const below = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  return false
}
/** The versions a text allows for `name`: from (inclusive), to (exclusive) */
function versionOf(text, name) {
  // "Moved from 22 to 24" tells a story, not two rules
  if (/\bfrom\s+v?\d[\d.]*\s+to\s+v?\d/i.test(text)) return undefined
  const m = new RegExp(`(?<![\\w@/.-])${escape(name)}(?:\\.?js)?\`?(@|\\s+(?:version|to|at|is)\\s+|\\s*(?:>=|<=|<|>|\\^|~|=)\\s*|\\s+)v?(\\d+(?:\\.\\d+)*)(\\+|\\s+(?:or|and)\\s+(?:later|newer|above|up|higher))?`, "i").exec(text)
  if (!m || (EVERYDAY.has(name) && m[1] !== "@" && !m[2].includes("."))) return undefined
  const v = parts(m[2])
  const sign = m[1].trim()
  if (sign === "<" || sign === "<=") return { from: [0], to: sign === "<" ? v : [...v.slice(0, -1), v.at(-1) + 1] }
  if (sign === ">" || sign === ">=" || m[3]) return { from: v, to: [Infinity] }
  return { from: v, to: [...v.slice(0, -1), v.at(-1) + 1] }
}
const apart = (a, b) => !below(a.from, b.to) || !below(b.from, a.to)

const NO = /\b(?:don't|dont|do not|does not|doesn't|never|avoid|no longer|must not|mustn't|should not|shouldn't|cannot|can't|stop)\b/i
const VERBS = [["use", /\b(?:use|uses|using|used|run|runs|running|call|prefer|choose)\b/i], ["edit", /\b(?:edit|editing|change|modify|touch|write)\b/i], ["commit", /\bcommit(?:ting)?\b/i], ["push", /\bpush(?:ing)?\b/i], ["import", /\b(?:import|require)\b/i], ["install", /\b(?:install|installing|add)\b/i], ["delete", /\b(?:delete|remove|drop)\b/i], ["deploy", /\bdeploy(?:ing)?\b/i]]
const COMMAND = /\b(npm|pnpm|yarn|bun|npx|git|make|cargo|docker|pip|uv|poetry|kubectl|terraform)\s+(?:run\s+)?(?!(?:for|and|or|is|in|on|to|as|with|when|here|only|if|the)\b)([a-z][\w:-]*)/gi
const PLAIN = new Set(["the", "and", "for", "with", "are", "you", "our", "this", "that", "please", "always", "ever", "now", "directly", "hand", "anymore", "any", "all", "its", "project", "here", "instead", "should", "must", "can", "may", "will", "need", "allow", "okay", "again", "not", "don", "never", "avoid", "longer", "stop"])

/** What each clause of a text says to do, or not to do, with a command, a path, a tool or a package */
function claimsOf(text, names) {
  const out = []
  for (const raw of text.replaceAll("’", "'").split(/[.;!?]+(?:\s|$)|\n|,\s*|\s+but\s+/)) {
    const clause = raw.replace(/\b(?:don't|do not|never) (?:forget|hesitate|skip|miss|fail)(?: to)?\b/gi, "").replaceAll("`", "")
    const subjects = [
      ...[...clause.matchAll(COMMAND)].map((m) => [`${m[1]} ${m[2]}`.toLowerCase(), m[0]]),
      ...(clause.match(/[\w@.-]*(?:\/[\w@.-]+)+\/?|[\w-]+\.[a-z]{1,5}\b/gi) ?? []).map((p) => [p.replace(/^\.\/|\/$/g, "").toLowerCase(), p]),
      ...names.filter((n) => says(raw, n)).map((n) => [n, n]),
    ]
    for (const [subject, said] of subjects) {
      const rest = clause.replace(new RegExp(escape(said), "gi"), " ")
      const verb = VERBS.find(([, re]) => re.test(rest))
      if (!verb) continue
      out.push({ subject, verb: verb[0], no: NO.test(rest), rest: new Set([...terms(rest.replace(verb[1], " "))].filter((w) => !PLAIN.has(w))) })
    }
  }
  return out
}
// A ban is only broken by a rule it covers: "never push with force" lives with "push after the review"
const covers = (ban, rule) => [...ban.rest].every((w) => rule.rest.has(w))

const MAX_PAIRS = 20
/**
 * Pairs of notes (and rules) that can't both hold: the same thing in versions that exclude each other, or told to do
 * and not to do. @param {{ id: string, text: string }[]} items
 */
export function disagreements(items, { packages = [] } = {}) {
  const names = [...new Set([...RUNTIMES, ...TOOLS, ...packages])]
  const all = items.map((item) => ({ item, where: places(item.text), versions: new Map(names.map((n) => [n, versionOf(item.text, n)]).filter(([, v]) => v)), claims: claimsOf(item.text, names) })).filter((x) => x.versions.size || x.claims.length)
  const found = []
  for (const [i, a] of all.entries())
    for (const b of all.slice(i + 1)) {
      if (found.length >= MAX_PAIRS) return found
      const elsewhere = a.where.size && b.where.size && ![...a.where].some((p) => b.where.has(p))
      const version = elsewhere ? undefined : [...a.versions].find(([n, v]) => b.versions.has(n) && apart(v, b.versions.get(n)))?.[0]
      const claim = a.claims.find((x) => b.claims.some((y) => x.subject === y.subject && x.verb === y.verb && x.no !== y.no && (x.no ? covers(x, y) : covers(y, x))))
      const subject = version ?? claim?.subject
      if (subject) found.push({ subject, a: a.item, b: b.item })
    }
  return found
}
