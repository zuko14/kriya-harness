import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"

import { gDeployed, projectKey, releasesDir, stateOfKey } from "./release.js"

// Still working tomorrow? (Harness 4.0 H4-11, part of deploy): the checks a production deploy passed, asked again an hour,
// a day and a week later, while Kriya is open on this computer. Read-only: the same few GETs as right after the deploy.
//
// - The deploy's own record is never written again: each result is a dated line added to a file beside it.
// - A check nobody ran is said: late, missed (a later one was due too by then) or not re-checked. Silence is never a pass.
//
// shortcut: Standalone's half. A signed-in person's deploys belong in the server's late re-checks (track N), which can run
// while this computer sleeps; that contract isn't agreed yet.

const HOUR = 3_600_000
export const SLOTS = Object.freeze([["1 hour", HOUR], ["1 day", 24 * HOUR], ["1 week", 7 * 24 * HOUR]])
const LATE_MS = 10 * 60_000
const AGAIN_MS = 15 * 60_000 // after no answer at all
const LOCK_MS = 10 * 60_000 // longer than 20 requests of 15 seconds

const linesFile = (key) => join(releasesDir(), `${key}-rechecks.jsonl`)
function readLines(key) {
  let text
  try {
    text = readFileSync(linesFile(key), "utf8")
  } catch {
    return []
  }
  return text.split("\n").flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : []
    } catch {
      return [] // the computer stopped while it was written
    }
  })
}

const span = (ms) => {
  const [n, unit] = ms < HOUR ? [Math.max(1, Math.round(ms / 60_000)), "minute"] : ms < 48 * HOUR ? [Math.floor(ms / HOUR), "hour"] : [Math.floor(ms / (24 * HOUR)), "day"]
  return `${n} ${unit}${n === 1 ? "" : "s"}`
}

/** The production deploys that passed and say what was checked, oldest first; each ends when the next production deploy begins */
function deploys(key) {
  const all = stateOfKey(key).records.filter((r) => r.kind === "smoke" && r.target === "production")
  return all.flatMap((r, i) => (r.ok && r.host && r.checks ? [{ ...r, ends: all[i + 1] ? Date.parse(all[i + 1].at) : Infinity }] : []))
}

/** Where each of a deploy's checks stands at `now`; `why` in words for the ones that didn't run */
function slotsOf(deploy, lines, now) {
  const start = Date.parse(deploy.at)
  return SLOTS.map(([slot, after], i) => {
    const due = start + after
    const last = lines.findLast((l) => l.deploy === deploy.at && l.slot === slot)
    const open = !last || last.state === "no answer"
    const base = { slot, due: new Date(due).toISOString(), ...(last && { at: last.at, ...(last.late && { late: last.late }), ...(last.problems && { problems: last.problems }), ...(last.why && { why: last.why }) }) }
    if (!open) return { ...base, state: last.state, open: false }
    if (due > now) return { ...base, state: "waiting", open: true }
    if (due > deploy.ends) return { ...base, state: "not re-checked", why: "a newer deploy replaced it first", open: false }
    if (deploy.ends <= now) return { ...base, state: last?.state ?? "not re-checked", why: "a newer deploy replaced it before Kriya could look", open: true, over: true }
    if (SLOTS[i + 1] && start + SLOTS[i + 1][1] <= now) return { ...base, state: "missed", why: "Kriya wasn't open when it was due", open: true, over: true }
    return { ...base, state: last?.state ?? "not re-checked", why: last?.why ?? `it has been due for ${span(now - due)}`, open: true }
  })
}

/** One Kriya at a time: another window or a headless run may be open on the same project */
function locked(key) {
  const file = join(releasesDir(), `${key}-rechecks.lock`)
  const take = () => {
    closeSync(openSync(file, "wx", 0o600))
    return () => rmSync(file, { force: true })
  }
  try {
    return take()
  } catch (error) {
    if (error.code !== "EEXIST") throw error
    try {
      if (Date.now() - statSync(file).mtimeMs < LOCK_MS) return undefined
      rmSync(file, { force: true })
      return take()
    } catch {
      return undefined
    }
  }
}

/** The checks due by now, each once; what couldn't be run any more gets its line too. @returns the lines added */
async function dueOf(key, { now = Date.now(), fetchImpl = fetch } = {}) {
  const watched = deploys(key)
  const waiting = () => watched.flatMap((d) => slotsOf(d, readLines(key), now).filter((s) => s.open && s.state !== "waiting").map((s) => ({ ...s, deploy: d })))
  if (!waiting().length) return []
  mkdirSync(releasesDir(), { recursive: true, mode: 0o700 })
  const release = locked(key)
  if (!release) return []
  const added = []
  let cut = existsSync(linesFile(key)) && !/\n$|^$/.test(readFileSync(linesFile(key), "utf8"))
  const add = (s, fields) => {
    const line = { at: new Date(now).toISOString(), deploy: s.deploy.at, commit: s.deploy.commit, host: s.deploy.host, slot: s.slot, due: s.due, ...fields }
    // On a line of its own, also after one that was cut off
    appendFileSync(linesFile(key), `${cut ? "\n" : ""}${JSON.stringify(line)}\n`, { mode: 0o600 })
    cut = false
    added.push(line)
  }
  try {
    for (const s of waiting()) {
      if (s.over) {
        add(s, { state: s.state === "no answer" ? "not re-checked" : s.state, why: s.why })
        continue
      }
      if (s.state === "no answer" && now - Date.parse(s.at) < AGAIN_MS) continue
      let answered = false
      const result = await gDeployed(`https://${s.deploy.host}/`, s.deploy.checks, { fetchImpl: async (...a) => {
        const response = await fetchImpl(...a)
        answered = true
        return response
      } })
      const late = now - Date.parse(s.due)
      // Nothing answered: this computer may be offline, which says nothing about the site
      if (!answered) add(s, { state: "no answer", why: "nothing answered: it may be this computer's connection or the site" })
      else add(s, { state: result.status, ...(late > LATE_MS && { late: span(late) }), ...(result.problems && { problems: result.problems.slice(0, 6) }) })
    }
  } finally {
    release()
  }
  return added
}
export const recheckDue = (root, options) => dueOf(projectKey(root), options)

/** Every project with a production deploy; one that can't be read doesn't hold up the others */
export async function recheckAll(options = {}) {
  let names = []
  try {
    names = readdirSync(releasesDir())
  } catch {
    // No release yet
  }
  const added = []
  for (const key of names.flatMap((n) => /^([0-9a-f]{16})\.json$/.exec(n)?.[1] ?? [])) added.push(...(await dueOf(key, options).catch(() => [])))
  return added
}

/** Looks once a minute for as long as Kriya is open. @returns {() => void} */
export function startRechecks({ log = () => {}, everyMs = 60_000 } = {}) {
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    await recheckAll().catch(log)
    busy = false
  }
  const timer = setInterval(tick, everyMs)
  timer.unref()
  tick()
  return () => clearInterval(timer)
}

export const stillWorkingLines = (root) => readLines(projectKey(root))

/** The project's last watched production deploy, or undefined */
export function stillWorking(root, now = Date.now()) {
  const key = projectKey(root)
  const deploy = deploys(key).at(-1)
  if (!deploy) return undefined
  return { commit: deploy.commit, host: deploy.host, at: deploy.at, slots: slotsOf(deploy, readLines(key), now).map(({ open: _open, over: _over, ...s }) => ({ ...s, text: slotText(s) })) }
}

const day = (iso) => `${iso.slice(0, 16).replace("T", " ")} UTC`
function slotText(s) {
  const late = s.late ? `, late by ${s.late}` : ""
  if (s.state === "pass") return `still working (checked ${day(s.at)}${late})`
  if (s.state === "fail") return `not working any more (checked ${day(s.at)}${late}): ${s.problems.join("; ")}`
  if (s.state === "waiting") return `due ${day(s.due)}, if Kriya is open then`
  return `${s.state}: ${s.why}`
}

export function stillWorkingText(root, now = Date.now()) {
  const s = stillWorking(root, now)
  if (!s) return "No production deploy made through Kriya passed its check here, so there is nothing to look at again."
  return [`Still working? ${s.host}, commit ${s.commit.slice(0, 7)}, deployed ${day(s.at)}:`, ...s.slots.map((x) => `  ${x.slot} later: ${x.text}`)].join("\n")
}
