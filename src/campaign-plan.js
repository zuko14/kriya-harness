import { existsSync, statSync } from "node:fs"
import { dirname, extname, join } from "node:path"

import { cleanPath, within } from "./swarm.js"
import { checkCommand } from "./verify.js"
import { blindSpot, importGraph } from "./recon.js"

// The plan of a campaign (Harness 4.x Wave N8, H4-41, HXD-35; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// CAMPAIGNS_SPEC.md §3, §4). Text in, phases out, and for every two phases whether the later one waits, and why. All of
// it by code: the same text and the same project always give the same plan. What can't be known means "one after the
// other"; the person can add to what waits, never take away.

export const MAX_PHASES = 40
export const PROMPT_CHARS = 24_000
export const TEXT_CHARS = 400_000
export const GOAL_CHARS = 4000
export const MAX_FILES = 60
export const MAX_RETRIES = 3
export const MINUTES = 60
export const MAX_MINUTES = 600
export const EVERYTHING = "."
const TITLE_CHARS = 120

export class PlanError extends Error {}

/* ───────────────────────── text to phases ───────────────────────── */

const WORD = "phase|step|stage|milestone|part|wave"
const LABEL = "[A-Za-z]{0,3}\\d{1,3}(?:\\.\\d{1,2})?[a-z]?"
const NAMED = new RegExp(`^(?:\\*\\*|__)?(${WORD})\\s+(${LABEL})\\b(?:\\*\\*|__)?\\s*[:.)\\u2013\\u2014-]*\\s*(.*)$`, "i")
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const bare = (text) => String(text ?? "").replace(/^(?:\*\*|__|`)+|(?:\*\*|__|`)+$/g, "").trim()

/** The lines of a text, each with whether it stands in a code fence */
function linesOf(text) {
  let fence
  return text.split("\n").map((line) => {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length).trim()) fence = undefined
      return { line, code: true }
    }
    if (mark) fence = mark
    return { line, code: Boolean(mark) }
  })
}

/** Where phases start: { at, level, label, title }, and how they were found */
function starts(lines) {
  const heads = []
  const plain = []
  const second = []
  lines.forEach(({ line, code }, at) => {
    if (code) return
    const h = HEADING.exec(line)
    const n = NAMED.exec(h ? h[2] : line)
    if (h && n) heads.push({ at, level: h[1].length, kind: n[1].toLowerCase(), label: n[2], title: bare(n[3]) })
    // Without a heading a sentence can start with "Step 2 …": only a colon or a dash after the number makes it a title
    else if (n && new RegExp(`^(?:\\*\\*|__)?(?:${WORD})\\s+${LABEL}(?:\\*\\*|__)?\\s*[:\\u2013\\u2014]`, "i").test(line)) plain.push({ at, level: 7, kind: n[1].toLowerCase(), label: n[2], title: bare(n[3]) })
    if (h && h[1].length === 2) second.push({ at, level: 2, title: bare(h[2]) })
  })
  // "Step 1" under "Phase 1" belongs to the phase: the highest headings count, and of those the word used most
  const groups = Object.values(Object.groupBy(heads.length ? heads : plain, (s) => `${s.level} ${s.kind}`))
  const best = groups.sort((a, b) => a[0].level - b[0].level || b.length - a.length)[0]
  if (best) return { found: best, how: "named" }
  const rules = lines.flatMap(({ line, code }, at) => (!code && /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) ? [at] : []))
  if (rules.length) return { found: [-1, ...rules].map((at) => ({ at, level: 0 })), how: "parted" }
  if (second.length >= 2) return { found: second, how: "headings" }
  return { found: [{ at: -1, level: 0 }], how: "whole" }
}

const FIELD = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?(files?|scope|paths?|touches|after|depends on|dependenc(?:y|ies)|check|verify|verification|mode|work|limits?|budget|time|tokens|retries|review|mine|alone)(?:\*\*|__)?\s*:(?:\*\*|__)?\s*(.*)$/i
const KEY = { file: "files", scope: "files", path: "files", paths: "files", touches: "files", "depends on": "after", dependency: "after", dependencies: "after", verify: "check", verification: "check", limits: "limit", budget: "limit", time: "limit", tokens: "limit" }
const yes = (v) => (/^(?:yes|y|true|on|me)\b/i.test(v) ? true : /^(?:no|n|false|off)\b/i.test(v) ? false : undefined)

/** "45 minutes, 2M tokens, $1.50" → { minutes, tokens, micro }, each only when it is there */
export function limitsOf(text) {
  const out = {}
  const time = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b(?!\s*tokens?)/i.exec(text)
  if (time) out.minutes = Math.max(1, Math.round(Number(time[1]) * (/^h/i.test(time[2]) ? 60 : 1)))
  const tokens = /(\d+(?:\.\d+)?)\s*([kmb])?\s*tokens?\b/i.exec(text)
  if (tokens) out.tokens = Math.round(Number(tokens[1]) * { k: 1e3, m: 1e6, b: 1e9 }[tokens[2]?.toLowerCase()] || Number(tokens[1]))
  const money = /\$\s*(\d{1,6})(?:\.(\d{1,6}))?/.exec(text)
  if (money) out.micro = Number(money[1]) * 1_000_000 + Number((money[2] ?? "").padEnd(6, "0"))
  return out
}

/** One name of a file or folder as written in a plan: a pattern counts for the folder before its first star */
function scopeOf(word, root) {
  const text = bare(word.trim().replace(/\s+\((?:new|edit|update|create)\w*\)$/i, "")).replace(/^\.\//, "")
  if (!text) return undefined
  if (/^(?:\.|\*{1,2}|\*\*\/\*|everything|all files|the whole project)$/i.test(text)) return EVERYTHING
  const star = text.search(/[*?{]/)
  const path = star < 0 ? text : text.slice(0, text.lastIndexOf("/", star) + 1)
  return path ? cleanPath(path, root) : EVERYTHING
}

/** Names inside other names left out; everything swallows the rest */
const tidy = (files) => (files.includes(EVERYTHING) ? [EVERYTHING] : [...new Set(files)].filter((f, _, all) => !all.some((o) => o !== f && within(f, o))).sort())

const PATH = /(?<![\w:/@.-])(?:\.\/)?((?:[\w@.()[\]-]+\/)+[\w@.()[\]-]*|[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{1,8})(?![\w/-])/g

/** Files and folders the words of a phase name and the project has (or whose folder it has) */
export function namedPaths(text, root) {
  const out = []
  // A link's path isn't the project's
  for (const [, word] of text.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ").matchAll(PATH)) {
    const trimmed = word.replace(/[.)]+$/, "")
    try {
      const path = cleanPath(trimmed, root)
      const there = existsSync(join(root, path))
      // A new file counts where its folder is there already; a plain word with a dot ("e.g", "node.js") doesn't
      const soon = !there && path.includes("/") && extname(path) && existsSync(join(root, dirname(path)))
      if (there || soon) out.push(path)
    } catch {
      // Not a path inside the project
    }
  }
  return tidy(out).slice(0, MAX_FILES)
}

/**
 * What a phase's own lines say about it. `words`: the rest, for its session. The lines above the first words are taken
 * out once they are understood: the person can change what they say, and the session is told what holds then
 */
function fieldsOf(body, root) {
  const out = { notes: [] }
  const lines = linesOf(body)
  const taken = new Set()
  let top = true
  let list
  for (const [i, { line, code }] of lines.entries()) {
    const m = code ? null : FIELD.exec(line)
    const item = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (list && item && !m && !code) {
      list.push(item[1])
      if (top) taken.add(i)
      continue
    }
    if (line.trim()) list = undefined
    if (!m) {
      if (line.trim()) top = false
      continue
    }
    const name = m[1].toLowerCase()
    const key = KEY[name] ?? name
    const value = m[2].trim()
    const before = JSON.stringify(out)
    if (key === "files") {
      out.names ??= []
      if (value) out.names.push(...value.split(/\s*[,;]\s*|\s+and\s+/))
      else list = out.names
    } else if (key === "check") {
      const quoted = /^`([^`]+)`\.?$/.exec(value)?.[1]
      // A command: words further down ("Check: that the page loads") aren't one
      if (!out.check && (quoted || (top && value))) {
        try {
          out.check = checkCommand(quoted ?? value)
        } catch (error) {
          out.notes.push(`Its check wasn't taken: ${error.message}`)
        }
      }
    } else if (key === "after") out.after = `${out.after ?? ""} ${value}`
    else if (key === "limit") Object.assign(out, limitsOf(name === "tokens" && !/token/i.test(value) ? `${value} tokens` : value))
    else if (key === "mode" && out.mode === undefined) {
      if (/^`?(?:read|read[ -]only)\b/i.test(value)) out.mode = "read"
      else if (/^`?(?:build|auto|write)\b/i.test(value)) out.mode = "auto"
    } else if (key === "work" && top && /^`?[a-z][a-z0-9-]{0,39}`?$/i.test(value)) out.work = bare(value).toLowerCase()
    else if (key === "retries" && /^\d+$/.test(value)) out.retries = Math.min(MAX_RETRIES, Number(value))
    else if (["review", "mine", "alone"].includes(key) && top && yes(value) !== undefined) out[key] = yes(value)
    if (top && JSON.stringify({ ...out, notes: [] }) !== JSON.stringify({ ...JSON.parse(before), notes: [] })) taken.add(i)
  }
  out.words = lines.filter((_, i) => !taken.has(i)).map((l) => l.line).join("\n").trim()
  if (out.names) {
    const files = []
    for (const word of out.names) {
      try {
        const path = /\s/.test(bare(word)) && !existsSync(join(root, bare(word))) && !/^(?:all files|the whole project)$/i.test(bare(word)) ? undefined : scopeOf(word, root)
        if (path) files.push(path)
        else if (bare(word)) out.notes.push(`"${bare(word).slice(0, 80)}" isn't a file or folder name, so it wasn't taken.`)
      } catch (error) {
        out.notes.push(error.message)
      }
    }
    if (files.length) out.files = tidy(files).slice(0, MAX_FILES)
    delete out.names
  }
  return out
}

/** The labels in "1, 3 and 5", "phases 2-4" */
function labelsIn(text, labels) {
  const out = new Set()
  for (const [, a, b] of text.matchAll(/(\d+)\s*(?:-|\u2013|to)\s*(\d+)/g)) for (let i = Number(a); i <= Number(b) && i - Number(a) < MAX_PHASES; i++) if (labels.includes(String(i))) out.add(String(i))
  for (const label of labels) if (new RegExp(`(?<![\\w.])${label.replace(/\./g, "\\.")}(?![\\w]|\\.\\d)`, "i").test(text)) out.add(label)
  return [...out]
}

/**
 * A plan's text as phases. Never throws for what a person wrote in a phase; what wasn't understood is in `notes`, what
 * belongs to no phase in `leftOut`.
 * @returns {{ title: string, goal: string, phases: object[], leftOut: string[], how: string }}
 */
export function parsePlan(text, root) {
  const source = String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  if (!source.trim()) throw new PlanError("There's nothing in it yet: paste the phases, name a document, or write the goal.")
  if (source.length > TEXT_CHARS) throw new PlanError(`A plan is at most ${TEXT_CHARS.toLocaleString("en")} characters.`)
  const lines = linesOf(source)
  const { found, how } = starts(lines)
  const leftOut = []
  const parts = found.map((s, i) => {
    const until = found[i + 1]?.at ?? lines.length
    let end = until
    // A heading as high as the phases' own that isn't one of them ends the phase: "Appendix"
    if (how === "named" || how === "headings")
      for (let k = s.at + 1; k < until; k++) {
        const h = lines[k].code ? null : HEADING.exec(lines[k].line)
        if (h && h[1].length <= s.level && s.level < 7) {
          end = k
          leftOut.push(lines.slice(k, until).map((l) => l.line).join("\n").trim())
          break
        }
      }
    return { ...s, body: lines.slice(s.at + 1, end).map((l) => l.line).join("\n").trim() }
  })
  const before = found[0].at > 0 ? lines.slice(0, found[0].at).map((l) => l.line) : []
  const first = before.findIndex((l) => HEADING.test(l))
  let title = first >= 0 ? bare(HEADING.exec(before[first])[2]) : ""
  const goal = before.filter((_, i) => i !== first).join("\n").trim()
  let phases = parts.filter((p) => p.body || p.title)
  if (how === "parted" && phases.length > 1 && !title) {
    // "# Title" and a few words above the first line are the plan's, not a phase
    const h = HEADING.exec(phases[0].body.split("\n")[0])
    if (h && h[1].length === 1) {
      title = bare(h[2])
      const rest = phases[0].body.split("\n").slice(1).join("\n").trim()
      phases = rest ? [{ ...phases[0], body: rest }, ...phases.slice(1)] : phases.slice(1)
    }
  }
  if (!phases.length) throw new PlanError("No phase has any words in it.")
  if (phases.length > MAX_PHASES) throw new PlanError(`That is ${phases.length} phases; a campaign has at most ${MAX_PHASES}. Split it into two.`)
  const labels = phases.map((p, i) => p.label ?? String(i + 1))
  const out = phases.map((p, i) => {
    const heading = p.body.split("\n").map((l) => HEADING.exec(l)).find(Boolean)
    const said = p.title || (heading ? bare(heading[2]) : "") || p.body.split("\n").find((l) => l.trim())?.trim() || `Phase ${labels[i]}`
    const { after, files, words, ...fields } = fieldsOf(p.body, root)
    const inText = files ? [] : namedPaths(p.body, root)
    return {
      label: labels[i],
      title: said.slice(0, TITLE_CHARS),
      prompt: words || said,
      files: files ?? inText,
      filesFrom: files ? "plan" : inText.length ? "text" : null,
      after: after ? labelsIn(after, labels.filter((_, k) => k !== i)) : [],
      ...fields,
    }
  })
  return { title: (title || (how === "whole" ? out[0].title : "") || "Untitled plan").slice(0, TITLE_CHARS), goal: goal.slice(0, GOAL_CHARS), phases: out, leftOut: leftOut.filter(Boolean).map((t) => t.slice(0, 2000)), how }
}

/* ───────────────────────── a phase, checked ───────────────────────── */

const whole = (value, what, from, to, fallback) => {
  if (value === undefined || value === null || value === "") return fallback
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < from || n > to) throw new PlanError(`${what} is a whole number from ${from.toLocaleString("en")} to ${to.toLocaleString("en")}.`)
  return n
}
const optional = (key, value) => (value === undefined || value === null || value === false || value === "" ? {} : { [key]: value })

/**
 * Phases as they are kept: every field checked, ids p1, p2 … in plan order. `after` holds labels here, ids afterwards.
 * @param {object[]} list
 */
export function checkPhases(list, root) {
  if (!Array.isArray(list) || !list.length) throw new PlanError("A campaign needs at least one phase.")
  if (list.length > MAX_PHASES) throw new PlanError(`A campaign has at most ${MAX_PHASES} phases.`)
  const labels = list.map((p, i) => String(p?.label ?? i + 1).trim())
  const twice = labels.find((l, i) => labels.indexOf(l) !== i)
  if (twice !== undefined) throw new PlanError(`Two phases are called ${twice}: give each its own number.`)
  return list.map((p, i) => {
    const at = `Phase ${labels[i]}`
    if (!new RegExp(`^${LABEL}$`).test(labels[i])) throw new PlanError(`"${labels[i].slice(0, 20)}" can't be a phase's number.`)
    const prompt = typeof p.prompt === "string" ? p.prompt.replace(/\r\n?/g, "\n").trim() : ""
    if (!prompt) throw new PlanError(`${at} has no words: say what its session should do.`)
    if (prompt.length > PROMPT_CHARS) throw new PlanError(`${at} is ${prompt.length.toLocaleString("en")} characters; the most is ${PROMPT_CHARS.toLocaleString("en")}. Split it, or put the details in a document of the project and name it.`)
    const mode = p.mode ?? "auto"
    if (mode !== "auto" && mode !== "read") throw new PlanError(`${at} runs as "auto" (changes its own copy) or "read" (changes nothing), never "${String(mode).slice(0, 20)}".`)
    if (!Array.isArray(p.files ?? [])) throw new PlanError(`${at}'s files are a list.`)
    let files
    try {
      files = tidy((p.files ?? []).map((f) => scopeOf(String(f), root)).filter(Boolean))
    } catch (error) {
      throw new PlanError(`${at}: ${error.message}`)
    }
    if (files.length > MAX_FILES) throw new PlanError(`${at} names more than ${MAX_FILES} files; name their folder.`)
    const after = [...new Set((p.after ?? []).map(String))].map((label) => {
      const k = labels.indexOf(label)
      if (k < 0) throw new PlanError(`${at} waits for phase ${label.slice(0, 20)}, which isn't in the plan.`)
      if (k === i) throw new PlanError(`${at} can't wait for itself.`)
      return `p${k + 1}`
    })
    let check
    try {
      check = p.check ? checkCommand(p.check) : undefined
    } catch {
      throw new PlanError(`${at}'s check is one line, a command.`)
    }
    if (p.work && !/^[a-z][a-z0-9-]{0,39}$/.test(p.work)) throw new PlanError(`${at}: "${String(p.work).slice(0, 40)}" isn't a work mode.`)
    return {
      id: `p${i + 1}`,
      label: labels[i],
      title: (String(p.title ?? "").replace(/\s+/g, " ").trim() || prompt.split("\n")[0]).slice(0, TITLE_CHARS),
      prompt,
      files,
      filesFrom: files.length ? (p.filesFrom === "text" ? "text" : "plan") : null,
      after,
      mode,
      minutes: whole(p.minutes, `${at}'s time in minutes`, 1, MAX_MINUTES, MINUTES),
      retries: whole(p.retries, `${at}'s further tries`, 0, MAX_RETRIES, 1),
      ...optional("check", check),
      ...optional("work", p.work),
      ...optional("tokens", whole(p.tokens, `${at}'s tokens`, 1000, 10_000_000_000)),
      ...optional("micro", whole(p.micro, `${at}'s money in micro-dollars`, 1, 10_000_000_000)),
      ...optional("review", p.review === true),
      ...optional("mine", p.mine === true),
      ...optional("alone", p.alone === true),
    }
  })
}

/* ───────────────────────── what waits for what ───────────────────────── */

const THINGS = [
  ["packages", "the project's packages", /(^|\/)(package(-lock)?\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?)$/, /\b(?:npm|pnpm|yarn|bun|pip|cargo|poetry|uv|composer|bundle)\s+(?:i|install|add|remove|get|update|upgrade)\b|\b(?:add|install|upgrade|bump|remove|replace)\w*\s+(?:[\w@/-]+\s+){0,4}(?:dependenc(?:y|ies)|packages?|librar(?:y|ies))\b/i],
  ["database", "the database", /(^|\/)(migrations?|prisma|drizzle|supabase|alembic|schema\.(sql|prisma|rb))(\/|$)|\.sql$/i, /\bmigrations?\b|\bdatabase (?:schema|tables?|seed)|\bdb schema\b|\b(?:create|alter|drop) table\b|\bdb:(?:migrate|push|seed|reset)\b/i],
  ["ci", "the CI workflows", /(^|\/)(\.github|\.circleci)(\/|$)|\.gitlab-ci/, /\bgithub actions?\b|\bci (?:workflow|pipeline)\b/i],
  ["server", "a local server's port", /$^/, /\blocalhost\b|\bport \d{2,5}\b|\bdev server\b|\b(?:playwright|cypress|e2e|end-to-end tests?)\b/i],
]

/** What there is only one of and this phase uses: a phase that only reads takes nothing */
const uses = (phase) => (phase.mode === "read" ? [] : THINGS.filter(([, , file, words]) => phase.files.some((f) => file.test(f)) || words.test(phase.prompt) || (phase.check && words.test(phase.check))).map(([id]) => id))

const names = (list, most = 3) => (list.length > most ? `${list.slice(0, most).join(", ")} and ${list.length - most} more` : list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? ""))

/** Phases in an order in which none stands before one it was told to wait for; the plan's own order otherwise */
function inOrder(phases) {
  const done = []
  const left = [...phases]
  while (left.length) {
    const i = left.findIndex((p) => !p.after.some((id) => left.some((o) => o.id === id)))
    if (i < 0) {
      // Follow the waiting until it comes round
      const path = [left[0]]
      for (;;) {
        const next = left.find((o) => path.at(-1).after.includes(o.id))
        const seen = path.indexOf(next)
        if (seen >= 0) throw new PlanError(`These phases wait for each other, so none could start: ${[...path.slice(seen), next].map((p) => p.label).join(" → ")}.`)
        path.push(next)
      }
    }
    done.push(...left.splice(i, 1))
  }
  return done
}

/**
 * For every two phases: does the later one wait, and why (spec §4). `needs` holds everything a phase waits for;
 * `edges` is what is drawn: a wait that follows from two others is left out.
 * @param {object[]} phases from checkPhases
 * @param {{ root: string, graph?: ReturnType<typeof importGraph>, own?: { ports?: boolean, db?: boolean } }} options own: what each copy has of its own by the project's confirmed recipe
 */
export function analyse(phases, { root, graph = importGraph(root), own = {} }) {
  const order = inOrder(phases)
  const facts = new Map(
    phases.map((p) => {
      const inScope = (f) => p.files.some((s) => s === EVERYTHING || within(f, s))
      const files = graph.files.filter(inScope)
      return [p.id, { inScope, uses: uses(p), files, imports: files.flatMap((f) => [...(graph.importsOf.get(f) ?? [])].map((to) => [f, to])), blind: [...new Set([...files, ...p.files].map(blindSpot).filter(Boolean))] }]
    }),
  )
  const why = (a, b) => {
    const [fa, fb] = [facts.get(a.id), facts.get(b.id)]
    if (b.after.includes(a.id)) return ["said", `You said phase ${b.label} comes after phase ${a.label}.`]
    if (new RegExp(`\\b(?:${WORD})s?\\s+(?:[\\w.]+\\s*(?:,|and|&|-|\\u2013|to)\\s*)*${a.label.replace(/\./g, "\\.")}(?![\\w]|\\.\\d)`, "i").test(b.prompt)) return ["named", `Phase ${b.label}'s text mentions phase ${a.label}.`]
    if (a.alone || b.alone) return ["alone", `Phase ${(a.alone ? a : b).label} runs alone.`]
    // Said to come after others, it needn't wait for the person too
    if (a.mine || b.mine) return b.after.length ? undefined : ["mine", `Phase ${(a.mine ? a : b).label} is a step of yours, so what comes after waits for it.`]
    if (a.mode === "read" && b.mode === "read") return undefined
    for (const p of [a, b]) if (!p.files.length) return ["unknown", `Phase ${p.label} doesn't say which files it ${p.mode === "read" ? "reads" : "changes"}.`]
    for (const p of [a, b]) if (p.files[0] === EVERYTHING) return ["wide", `Phase ${p.label} may touch any file.`]
    const same = [...new Set(a.files.flatMap((x) => b.files.flatMap((y) => (within(x, y) ? [x] : within(y, x) ? [y] : []))))]
    if (same.length) return ["files", `Both ${a.mode === "read" || b.mode === "read" ? "use" : "change"} ${names(same)}.`]
    const link = fa.imports.find(([, to]) => fb.inScope(to)) ?? fb.imports.find(([, to]) => fa.inScope(to))
    if (link) return ["imports", `${link[0]} uses ${link[1]}.`]
    const blind = names([...new Set([...fa.blind, ...fb.blind])])
    if (blind && fa.blind.some((l) => fb.blind.includes(l))) return ["blind", `Kriya can't follow which ${blind} file uses which, so it can't rule out that one needs the other.`]
    const thing = THINGS.find(([id]) => fa.uses.includes(id) && fb.uses.includes(id) && !(id === "server" && own.ports) && !(id === "database" && own.db))
    if (thing) return ["shared", `Both use ${thing[1]}, and there is one.`]
    return undefined
  }
  const waits = []
  const together = []
  order.forEach((b, j) => {
    for (const a of order.slice(0, j)) {
      const reason = why(a, b)
      if (reason) waits.push({ from: a.id, to: b.id, rule: reason[0], why: reason[1] })
      else together.push([a.id, b.id])
    }
  })
  const needs = new Map(phases.map((p) => [p.id, waits.filter((w) => w.to === p.id).map((w) => w.from)]))
  const reach = new Map()
  const stage = new Map()
  for (const p of order) {
    const from = needs.get(p.id)
    stage.set(p.id, from.length ? Math.max(...from.map((id) => stage.get(id))) + 1 : 0)
    reach.set(p.id, new Set(from.flatMap((id) => [id, ...reach.get(id)])))
  }
  const edges = waits.filter((w) => !needs.get(w.to).some((mid) => mid !== w.from && reach.get(mid).has(w.from)))
  const stages = []
  for (const p of order) (stages[stage.get(p.id)] ??= []).push(p.id)
  const lifted = [own.ports && "port", own.db && "database"].filter(Boolean)
  return {
    order: order.map((p) => p.id),
    waits,
    edges,
    // Not two that stand one after the other by way of a third
    together: together.filter(([a, b]) => !reach.get(b).has(a)),
    stages,
    needs: Object.fromEntries(needs),
    widest: Math.max(...stages.map((s) => s.length)),
    looked: `Looked at: what the plan says, which files each phase names, ${graph.files.length} source files and what they import, packages, database, CI and ports.${lifted.length ? ` Each copy has its own ${lifted.join(" and ")} by the project's worktree recipe.` : ""}`,
  }
}

/** Whether a name in a plan is a folder that is there (for the page's words) */
export const isFolder = (root, path) => statSync(join(root, path), { throwIfNoEntry: false })?.isDirectory() === true
