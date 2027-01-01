import { flakyText } from "../../src/flaky.js"
import { planStatus } from "../../src/loop.js"
import { EXIT_TITLES } from "../../src/mode-catalog.js"
import { projectRoot } from "../../src/skill-switches.js"
import { confirmCheck, confirmedCheck, currentVerdict, discoverChecks, exitReport, readProgress, VerifyError } from "../../src/verify.js"
import { ChangesError } from "../../src/changes.js"
import { runner } from "../../src/cockpit.js"
import { approveExpectations, changedExpectations, visible } from "../../src/expectations.js"
import { declineEntry, forgetEntry, JournalError, keepEntry, offers, readJournal, stateOf } from "../../src/journal.js"
import { readNamed, strikeNamed } from "../../src/named.js"
import { byPlace, gapText, LIMITS, readSent } from "../../src/egress.js"
import { checkSteps, dropStep, personSteps, ReleaseError, sayDone, stateText, waitingText } from "../../src/release.js"
import { stillWorking } from "../../src/recheck.js"

// The Progress tab, node half: one read-only route inside Connection's
// fence (as plugins/changes). For one session, what the Kriya loop recorded
// (src/verify.js, src/loop.js): the goal and plan, each step's status and
// attempts, every check run with its exit code and failure class, and the
// verdict against the files as they are now. All of it comes from verified
// runs the harness made, never from what the model wrote.

export const name = "kriya-progress"
export const inject = ["connection", "sessions"]

export const ROUTE = "/api/kriya.progress"
// The person confirms one of the checks the harness found (as `kriya verify use <number>`)
export const CHECK_ROUTE = "/api/kriya.progress.check"
const SUGGESTIONS = 5
const RUNS = 30
const SENT_FILES = 100
// A change longer than this isn't read in a side panel: it is shown, and approved, in the terminal
const CHANGED_LINES = 200

/** @param {{ folderOf: (id: string) => Promise<string | undefined>, verdictOf?: typeof currentVerdict }} host */
export function handler({ folderOf, verdictOf = currentVerdict }) {
  return async (request) => {
    const id = new URL(request.url).searchParams.get("session")
    if (!id || id.length > 200) throw new ChangesError("Which session?")
    const cwd = await folderOf(id)
    if (!cwd) throw new ChangesError("That session isn't known here.")
    const check = confirmedCheck(cwd)
    let progress
    try {
      progress = readProgress(projectRoot(cwd), id)
    } catch {
      // A session id that can't name a progress file has no progress
      progress = { runs: [] }
    }
    const named = namedOf(projectRoot(cwd), id)
    const expectations = progress.runs.length ? (await changedExpectations(cwd, id)).map(shownExpectation) : []
    const verdict = progress.runs.length ? await verdictOf(cwd, id) : { status: "not checked", steps: [] }
    const plan = progress.plan
      ? { goal: progress.plan.goal, at: progress.plan.at, steps: planStatus(cwd, id).map((s, i) => ({ ...s, doneWhen: progress.plan.steps[i].doneWhen, files: progress.plan.steps[i].files })) }
      : null
    return {
      check: check ? { command: check.command, source: check.source ?? "kriya verify use", ...(check.auto === true && { auto: true }) } : null,
      ...((!check || check.auto) && { suggestions: discoverChecks(cwd).slice(0, SUGGESTIONS).map((s) => ({ command: s.command, source: s.source })) }),
      plan,
      // What the person's request named, and how it compares with the files (H4-03, src/named.js)
      ...(named.items.length > 0 && { named: named.items.map(({ kind, text, state, why, from }) => ({ kind, text, state, ...(why && { why }), ...(from && { from }) })) }),
      ...(named.copies?.length && { copies: named.copies }),
      // The tests the check passes only with, for the person to approve or not (H4-02, src/expectations.js)
      ...(expectations.length > 0 && { expectations }),
      // What only the person may do in this project (H4-09), and which files this session sent where (H4-07)
      ...waitingOf(projectRoot(cwd)),
      // Whether the last production deploy still worked later, and what wasn't looked at (H4-11, src/recheck.js)
      ...stillOf(projectRoot(cwd)),
      ...sentOf(id),
      // What this session decided, for the person to keep for later sessions (H4-14, src/journal.js)
      ...journalOf(cwd, id),
      // What the mode had to show at the turn's end, and whether it did (H4-38, src/exit-checks.js)
      ...(progress.exits && { exits: await exitsOf(cwd, progress.exits) }),
      earlierPlans: progress.earlier?.length ?? 0,
      verdict: { status: verdict.status, ...((verdict.gate !== "off" || verdict.review !== "off" || verdict.check === "red") && { check: verdict.check, gate: verdict.gate, review: verdict.review }), ...(verdict.stale && { stale: true }), ...(verdict.touched && { touched: verdict.touched }), ...(verdict.starter && { starter: verdict.starter }), ...(verdict.approved && { approved: verdict.approved }) },
      runs: progress.runs
        .slice(-RUNS)
        .reverse()
        .map((r) => ({ at: r.at, step: r.step, status: r.status, exitCode: r.exitCode ?? null, timedOut: Boolean(r.timedOut), durationMs: r.durationMs, ...(r.kind && { kind: r.kind }), ...(r.weakened && { weakened: r.weakened }), ...(r.flaky && { flaky: flakyText(r) }) })),
    }
  }
}

async function exitsOf(cwd, exits) {
  const report = await exitReport(cwd, exits)
  return { ...report, results: report.results.map((r) => ({ ...r, title: EXIT_TITLES[r.name] ?? r.name })) }
}

/** One changed test for the page: the agent's lines made visible, and no hash where the page can't show all of it */
function shownExpectation({ path, kind, why, n, hash, approved, places = [] }) {
  const long = places.reduce((sum, p) => sum + p.old.length + p.now.length, 0) > CHANGED_LINES
  return { path, kind, ...(why && { why }), ...(n && { n }), ...(approved && { approved }), ...(long ? { long } : { ...(hash && { hash }), places: places.map((p) => ({ at: p.at, ...(p.test && { test: visible(p.test) }), old: p.old.map(visible), now: p.now.map(visible) })) }) }
}

function waitingOf(root) {
  const steps = personSteps(root)
  return steps.length ? { waiting: { text: waitingText(steps), steps: steps.map((s) => ({ id: s.id, command: s.command, why: s.why, state: s.state, label: stateText(s), before: s.before, after: s.after, ...(s.note && { note: s.note }) })) } } : {}
}
function stillOf(root) {
  const still = stillWorking(root)
  return still ? { stillWorking: still } : {}
}
export function sentOf(id) {
  const record = readSent(id)
  return record.sent.length || gapText(record) ? { sent: { places: byPlace(record).map(({ to, files }) => ({ to, count: files.length, files: files.slice(-SENT_FILES).reverse() })), note: [gapText(record), LIMITS].filter(Boolean).join(" ") } } : {}
}

function journalOf(cwd, id) {
  try {
    const root = projectRoot(cwd)
    const offered = offers(cwd, id)
    const kept = readJournal(cwd).map((e) => ({ ...e, ...stateOf(root, e) })).reverse()
    return offered.length || kept.length ? { journal: { offered, kept } } : {}
  } catch (error) {
    // An id that can't name a file has no notes; a damaged journal is said, never written over
    return error instanceof JournalError ? { journal: { offered: [], kept: [], error: error.message } } : {}
  }
}

function namedOf(root, id) {
  try {
    return readNamed(root, id)
  } catch {
    // As with progress: an id that can't name a file has no list
    return { items: [] }
  }
}

/**
 * The person's one click in the Progress tab: confirm one of the checks the
 * harness discovered for the session's folder. Only a discovered command is
 * accepted (a typed one stays `kriya verify use` in a terminal), and only
 * from the Web UI, inside Connection's fence; no agent tool reaches it.
 * @param {{ folderOf: (id: string) => Promise<string | undefined>, tools?: { run: Function } }} host tools: what a step's read-only check runs with
 */
export function checkHandler({ folderOf, tools = { run: runner({ timeoutMs: 60_000 }) } }) {
  return async (request) => {
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) throw new ChangesError("Send JSON.")
    const body = await request.json().catch(() => null)
    const id = typeof body?.session === "string" ? body.session : ""
    if (!id || id.length > 200) throw new ChangesError("Which session?")
    const cwd = await folderOf(id)
    if (!cwd) throw new ChangesError("That session isn't known here.")
    // An item read from the request that was only an example: the person strikes it
    if (typeof body?.strike === "string") {
      try {
        return { struck: strikeNamed(projectRoot(cwd), id, body.strike).text }
      } catch (error) {
        throw error instanceof VerifyError ? new ChangesError(error.message) : error
      }
    }
    // A changed test the person read here and accepts, by the hash of exactly that change
    if (typeof body?.approve === "string") {
      try {
        const [{ path, n }] = await approveExpectations(cwd, id, [body.approve])
        return { approved: path, n }
      } catch (error) {
        throw error instanceof VerifyError ? new ChangesError(error.message) : error
      }
    }
    // The person's own steps: look again, "I did it", or not needed. A look only reads, and none of these runs a step
    if (body?.look === true || typeof body?.done === "string" || typeof body?.drop === "string") {
      const root = projectRoot(cwd)
      try {
        if (body.look === true) return { waiting: waitingText(await checkSteps(root, tools)) }
        return { step: body.done ? stateText(await sayDone(root, body.done, tools)) : dropStep(root, body.drop).command }
      } catch (error) {
        throw error instanceof ReleaseError ? new ChangesError(error.message) : error
      }
    }
    // The project journal: keep or drop what this session offers, by the hash of the text on the page; or take one out
    if (typeof body?.keep === "string" || typeof body?.decline === "string" || typeof body?.forget === "string") {
      try {
        if (typeof body.forget === "string") return { forgot: forgetEntry(cwd, body.forget).what }
        return typeof body.keep === "string" ? { kept: (await keepEntry(cwd, body.keep, { session: id, what: body.what, why: body.why })).what } : { dropped: declineEntry(cwd, body.decline, { session: id }).what }
      } catch (error) {
        throw error instanceof JournalError ? new ChangesError(error.message) : error
      }
    }
    const found = discoverChecks(cwd).slice(0, SUGGESTIONS).find((s) => s.command === body?.command)
    if (!found) throw new ChangesError("That isn't one of the checks found for this project; use kriya verify use in a terminal.")
    const { command } = confirmCheck(cwd, found.command)
    return { check: { command, source: "kriya verify use" } }
  }
}

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })

export async function answer(route, request, log = () => {}) {
  try {
    return reply(await route(request))
  } catch (error) {
    if (error instanceof ChangesError) return reply({ error: error.message }, 400)
    log(error)
    return reply({ error: "Kriya couldn't read this session's progress; see the terminal for details." }, 500)
  }
}

export function apply(ctx) {
  const folderOf = async (id) => {
    const live = ctx.sessions.get(id)?.header
    const stored = live === undefined ? await ctx.get("sessionPersistence")?.stat(id) : undefined
    return (live ?? stored?.header)?.cwd
  }
  const route = handler({ folderOf })
  const log = (error) => ctx.logger("kriya-progress").warn(error)
  ctx.effect(() => ctx.connection.fetch.register({ path: ROUTE, methods: ["GET"], requestBody: "buffered", fetch: (request) => answer(route, request, log) }))
  const confirm = checkHandler({ folderOf })
  ctx.effect(() => ctx.connection.fetch.register({ path: CHECK_ROUTE, methods: ["POST"], requestBody: "buffered", fetch: (request) => answer(confirm, request, log) }))
}
