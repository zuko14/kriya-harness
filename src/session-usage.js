import { closeSync, openSync, readSync, statSync } from "node:fs"

import { CATEGORIES, CHARS_PER_TOKEN } from "./context-meter.js"
import { kriyaHome } from "./paths.js"
import { projectRecords, readRecord } from "./runrecord.js"
import { projectRoot } from "./skill-switches.js"
import { progressFiles, readProgress } from "./verify.js"

// Where did my tokens go (H4-26, switch context-engine): one session's run record added up. The totals are the
// provider's own. The split is by characters, so it says "about", and it always adds up to the reported total: what
// can't be split is "not explained", never spread over the rest. Nothing here goes to a model.

const LABELS = Object.fromEntries(CATEGORIES)
const whole = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
const sum = (list) => list.reduce((a, b) => a + b, 0)
const n = (v) => v.toLocaleString("en-US")
const promptOf = (e) => whole(e.inputTokens) + whole(e.cacheReadTokens) + whole(e.cacheWriteTokens)
const spentOf = (e) => promptOf(e) + whole(e.outputTokens)

/** `total` over `parts` by size, in whole numbers that add up to `total` exactly (largest remainder) */
function share(total, parts) {
  const all = sum(parts.map(([, size]) => size))
  const rows = parts.map(([id, size]) => ({ id, tokens: Math.floor((total * size) / all), rest: (total * size) % all }))
  let left = total - sum(rows.map((r) => r.tokens))
  for (const r of [...rows].sort((a, b) => b.rest - a.rest)) if (left-- > 0) r.tokens++
  return rows
}

// When a suggestion is worth its line; below these it says nothing
const TIP = { requests: 10, serverChars: 4_000, skillChars: 8_000, resultShare: 0.3, resultTokens: 20_000, pauses: 2, pauseTokens: 20_000 }

/** At most three suggestions, each by a fixed rule from these sums, the biggest first */
function suggestions({ servers, sent, skills, called, tools, prompt, requests, lost }) {
  const tips = []
  for (const id of servers) {
    const s = sent.get(id)
    if (s && s.chars >= TIP.serverChars && s.requests >= TIP.requests && ![...called].some((name) => name.startsWith(`mcp__${id}__`)))
      tips.push([s.tokens, `\`${id}\`: ${n(s.chars)} characters of tools on ${s.requests} requests, never called: about ${n(Math.round(s.tokens))} tokens. \`kriya mcp off ${id}\``])
  }
  if (skills.chars >= TIP.skillChars && skills.requests >= TIP.requests && !called.has("skill"))
    tips.push([skills.tokens, `The skill list: ${n(skills.chars)} characters on ${skills.requests} requests, no skill loaded: about ${n(skills.tokens)} tokens. \`kriya skills\` lists them, \`kriya skills off <name>\` leaves one out of this project.`])
  const [most] = [...tools].filter((t) => t.name !== "other").sort((a, b) => b.results - a.results)
  if (most && requests >= TIP.requests && most.results >= TIP.resultTokens && most.results >= prompt * TIP.resultShare)
    tips.push([most.results, `What \`${most.name}\` answered is about ${n(most.results)} of ${n(prompt)} tokens sent, again with every request. \`/compact\` puts a summary in its place.`])
  const paused = lost.find((l) => l.cause === "pause")
  if (paused && paused.times >= TIP.pauses && paused.tokens >= TIP.pauseTokens)
    tips.push([paused.tokens, `${paused.times} pauses of over 5 minutes lost the cache: about ${n(paused.tokens)} tokens read again at full price. \`/compact\` before a long break makes that smaller.`])
  return tips.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, text]) => text)
}

/**
 * One session's events added up.
 * @param {any[]} events the session's run record
 * @param {{ servers?: string[], runs?: { t: number, step?: string, status?: string }[], helpers?: any[][] }} [from] the
 *   MCP servers `kriya mcp off` can turn off, the check runs (else the record's own), and its helpers' records
 */
export function addUp(events, { servers = [], runs, helpers = [] } = {}) {
  const totals = { requests: 0, prompt: 0, cached: 0, output: 0, uncounted: 0 }
  const categories = new Map()
  const schema = new Map()
  const results = new Map()
  const calls = new Map()
  const lost = new Map()
  const aside = new Map()
  const sent = new Map()
  const skills = { chars: 0, requests: 0, tokens: 0 }
  const add = (map, key, tokens) => map.set(key, (map.get(key) ?? 0) + tokens)
  let notExplained = 0
  let cost = 0
  let priced = true
  let belt = {}
  for (const e of events) {
    if (e.kind === "belt") belt = { ...(e.part > 1 && belt), ...e.tools }
    if (e.kind === "tool") add(calls, String(e.name), 1)
    if (e.kind === "uncounted") totals.uncounted++
    if (e.kind === "aside") {
      const a = aside.get(e.purpose) ?? { purpose: String(e.purpose), times: 0, tokens: 0 }
      aside.set(e.purpose, { ...a, times: a.times + 1, tokens: a.tokens + spentOf(e) })
    }
    if (e.kind !== "usage") continue
    const prompt = promptOf(e)
    totals.requests++
    totals.prompt += prompt
    totals.cached += whole(e.cacheReadTokens)
    totals.output += whole(e.outputTokens)
    if (Number.isSafeInteger(e.reportedCostMicroUsd)) cost += e.reportedCostMicroUsd
    else priced = false
    if (whole(e.lost)) {
      const l = lost.get(e.cause) ?? { cause: String(e.cause), times: 0, tokens: 0 }
      lost.set(e.cause, { ...l, times: l.times + 1, tokens: l.tokens + e.lost })
    }
    const parts = Object.entries(e.parts ?? {}).filter(([id, size]) => LABELS[id] && whole(size))
    const rest = whole(e.chars) - sum(parts.map(([, size]) => size))
    // More in the parts than was sent: something is in two of them, so none of them can be trusted
    if (!whole(e.chars) || rest < 0) {
      notExplained += prompt
      continue
    }
    // A picture has no characters: the text gets its own estimate, the rest stays unexplained
    const split = e.images ? Math.min(prompt, Math.round(e.chars / CHARS_PER_TOKEN)) : prompt
    notExplained += prompt - split
    for (const { id, tokens } of share(split, [...parts, ["", rest]])) {
      if (id) add(categories, id, tokens)
      else notExplained += tokens
      if (id === "skills") Object.assign(skills, { chars: e.parts.skills, requests: skills.requests + 1, tokens: skills.tokens + tokens })
    }
    const per = split / e.chars
    for (const [name, size] of Object.entries(e.results ?? {})) add(results, name, whole(size) * per)
    const now = new Map()
    for (const [name, size] of Object.entries(belt)) {
      add(schema, name, whole(size) * per)
      if (name.startsWith("mcp__")) add(now, name.split("__")[1], whole(size))
    }
    for (const [id, chars] of now) {
      const s = sent.get(id)
      sent.set(id, { chars, requests: (s?.requests ?? 0) + 1, tokens: (s?.tokens ?? 0) + chars * per })
    }
  }
  const tools = [...new Set([...schema.keys(), ...results.keys()])]
    .map((name) => ({ name, calls: calls.get(name) ?? 0, schema: Math.round(schema.get(name) ?? 0), results: Math.round(results.get(name) ?? 0) }))
    .sort((a, b) => b.schema + b.results - a.schema - a.results || a.name.localeCompare(b.name))
  const out = {
    ...totals,
    categories: CATEGORIES.filter(([id]) => categories.get(id)).map(([id, label]) => ({ id, label, tokens: categories.get(id) })),
    notExplained,
    tools,
    lost: [...lost.values()].sort((a, b) => b.tokens - a.tokens),
    repeated: repeated([events, ...helpers].flat(), runs ?? events.filter((e) => e.kind === "verify")),
    aside: [...aside.values()],
    helpers: (() => {
      const asked = helpers.map((h) => h.filter((e) => e.kind === "usage"))
      return { sessions: helpers.length, requests: sum(asked.map((h) => h.length)), tokens: sum(asked.flat().map(spentOf)) }
    })(),
    costMicroUsd: totals.requests && priced ? cost : null,
  }
  const called = new Set([events, ...helpers].flat().filter((e) => e.kind === "tool").map((e) => String(e.name)))
  return { ...out, tips: suggestions({ ...out, servers, sent, skills, called }) }
}

/** What was spent between a step's first failed check and its last one */
function repeated(events, runs) {
  const steps = new Map()
  for (const r of runs) {
    const step = String(r.step ?? "")
    const s = steps.get(step)
    if (s) s.to = r.t
    else if (!["pass", "error", "blocked"].includes(r.status)) steps.set(step, { from: r.t, to: r.t })
  }
  const again = [...steps.values()].filter((s) => s.to > s.from)
  const between = events.filter((e) => e.kind === "usage" && again.some((s) => e.t > s.from && e.t <= s.to))
  return { steps: again.length, requests: between.length, tokens: sum(between.map(spentOf)) }
}

// A record's parent never changes: its first lines say it once
const parents = new Map()
function parentOf(file) {
  if (parents.has(file)) return parents.get(file)
  const head = Buffer.alloc(16_384)
  let text = ""
  try {
    const fd = openSync(file, "r")
    try {
      text = head.toString("utf8", 0, readSync(fd, head, 0, head.length, 0))
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
  const line = text.split("\n").find((l) => l.includes('"kind":"session"'))
  try {
    const parent = JSON.parse(line).parent ?? null
    parents.set(file, parent)
    if (parents.size > 5000) parents.delete(parents.keys().next().value)
    return parent
  } catch {
    return undefined
  }
}

/** The project's newest session that isn't a helper's */
export const newestSession = (cwd, home = kriyaHome()) => projectRecords(cwd, home).find((r) => !parentOf(r.file))?.session

let last = { key: "" }
/** One session with its helpers, added up; null without a record. The same files again give the same answer unread */
export function readSession(cwd, session, { home = kriyaHome(), servers = [] } = {}) {
  const records = projectRecords(cwd, home)
  const own = records.find((r) => r.session === session)
  if (!own) return null
  const family = [own]
  for (const one of family) family.push(...records.filter((r) => parentOf(r.file) === one.session && !family.includes(r)))
  let runs, revision
  try {
    const stat = statSync(progressFiles(projectRoot(cwd),session).json, {bigint:true,throwIfNoEntry:false})
    if (stat) revision = [stat.ino,stat.mtimeNs,stat.ctimeNs].join("-")
  } catch {
    revision = "unavailable"
  }
  const key = JSON.stringify([servers, revision, family.map((r) => [r.file, r.mtime, statSync(r.file, { throwIfNoEntry: false })?.size])])
  if (last.key === key) return last.usage
  try {
    runs = readProgress(projectRoot(cwd), session).runs.map((r) => ({ t: Date.parse(r.at), step: r.step, status: r.status }))
  } catch {
    runs = []
  }
  const [events, ...helpers] = family.map((r) => readRecord(r.file))
  const usage = { session, ...addUp(events, { servers, helpers, ...(runs.length && { runs }) }) }
  last = { key, usage }
  return usage
}

const CAUSES = { model: "The model changed", compaction: "The conversation was condensed", tools: "The tools changed", history: "Earlier messages changed", pause: "A pause of over 5 minutes", provider: "Observed prefix unchanged, provider cache miss (expiry or routing possible)", unknown: "No cause found" }
/** A lost cache's cause, in words */
export const causeText = (cause) => (cause.startsWith("section:") ? `The instructions changed (${cause.slice(8)})` : (CAUSES[cause] ?? cause))
export const timesText = (times) => (times === 1 ? "once" : `${times} times`)

const MAX_TOOLS = 12

/** `kriya usage --session`, as text */
export function usageText(u) {
  const percent = (tokens) => `${Math.round((tokens / (u.prompt || 1)) * 100)}%`
  const rows = [...u.categories.map((c) => [c.label, c.tokens]), ...(u.notExplained ? [["Not explained", u.notExplained]] : [])]
  const table = (list) => {
    const wide = Math.max(...list.map(([a]) => a.length))
    const long = Math.max(...list.map(([, b]) => n(b).length))
    return list.map(([a, b, c]) => `  ${a.padEnd(wide)}  ${n(b).padStart(long)}  ${c}`)
  }
  const tools = u.tools.filter((t) => t.schema + t.results)
  return [
    `Session ${u.session}: ${n(u.prompt)} tokens sent in ${n(u.requests)} request${u.requests === 1 ? "" : "s"} (${n(u.cached)} from the cache), ${n(u.output)} written, as the provider counted them for the lead.`,
    ...(u.uncounted ? [`${u.uncounted} request${u.uncounted === 1 ? " has" : "s have"} no count from the provider and ${u.uncounted === 1 ? "isn't" : "aren't"} in these numbers.`] : []),
    ...(rows.length ? ["", "About (split by characters):", ...table(rows.map(([a, b]) => [a, b, percent(b)]))] : []),
    ...(tools.length ? ["", "By tool, about: its description, and what it answered", ...table(tools.slice(0, MAX_TOOLS).map((t) => [t.name, t.schema + t.results, `${n(t.schema)} + ${n(t.results)}${t.name === "other" ? "" : `, called ${timesText(t.calls)}`}`])), ...(tools.length > MAX_TOOLS ? [`  … ${tools.length - MAX_TOOLS} more with --json`] : [])] : []),
    "",
    ...(u.lost.length ? ["Lost cache, tokens read again at full price (estimated from what the request before had sent):", ...u.lost.map((l) => `  ${causeText(l.cause)}: ${n(l.tokens)} tokens, ${timesText(l.times)}`)] : ["Lost cache: none seen."]),
    ...(u.repeated.steps ? [`Repeated attempts: ${n(u.repeated.tokens)} tokens in ${u.repeated.requests} requests after ${u.repeated.steps} step${u.repeated.steps === 1 ? "" : "s"} failed its check.`] : []),
    ...(u.helpers.sessions ? [`Helpers and builders: ${n(u.helpers.tokens)} more tokens in ${u.helpers.requests} requests (${u.helpers.sessions} session${u.helpers.sessions === 1 ? "" : "s"}), not in the numbers above.`] : []),
    ...u.aside.map((a) => `Beside the work, ${a.purpose}: ${n(a.tokens)} more tokens, ${timesText(a.times)}.`),
    u.costMicroUsd === null ? "Money: unpriced, no cost reported with these answers, so none is shown." : `Money: $${(u.costMicroUsd / 1e6).toFixed(4)}, as the provider reported it.`,
    ...(u.tips.length ? ["", "Worth a try:", ...u.tips.map((t) => `- ${t}`)] : []),
  ].join("\n")
}

