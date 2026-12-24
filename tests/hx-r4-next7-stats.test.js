import assert from "node:assert/strict"
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { activityDir, HISTORY, ledgerLine } from "../src/activity-ledger.js"
import { amountText, BY, caveats, compact, csv, dayNumber, decimal, localTime, money, outcomeOf, readLedger, readLine, report, statsText, StatsError, streaks, tokensOf } from "../src/activity-stats.js"
import { record, recordFile } from "../src/runrecord.js"
import { folder, kriya } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// H4-40 (Harness 4.x Wave N7): the ledger added up. Every figure is a sum of recorded lines; three kinds of money are
// never one; what can't be read is said.

const NOON = Date.UTC(2026, 11, 24, 12)
const HOUR = 3_600_000
const DAY = 24 * HOUR
const line = (kind, fields, t, z = 0) => `\n${JSON.stringify({ v: 1, t, z, kind, ...fields })}\n`
const request = (over, t = NOON, z) => line("request", { session: "s1", turn: 1, project: "p1", name: "shop", role: "lead", where: "own", model: "OpenRouter · a/b", input: 100, output: 10, ...over }, t, z)
const answer = (over, t = NOON, z) => line("answer", { provider: "openrouter", model: "a/b", input: 100, output: 10, ...over }, t, z)
const turn = (over, t = NOON, z) => line("turn", { session: "s1", turn: 1, project: "p1", name: "shop", how: "done", ms: 1000, ...over }, t, z)
function home(...lines) {
  const dir = freshHome()
  mkdirSync(activityDir(dir), { recursive: true })
  writeFileSync(join(activityDir(dir), "2026-12.jsonl"), lines.join(""))
  return dir
}
const read = async (dir, ask = {}, now = NOON) => report(await readLedger(dir, now), { range: "all", now, ...ask })

test("H4-40g: the provider's cost meets its session by the answer's id; the nearest in time when a server repeats its ids; by equal counts without one", async () => {
  const r = await read(home(
    request({ id: "gen-1" }), answer({ id: "gen-1", cost: 1234 }, NOON + 5),
    // Ollama counts its ids from the start again
    request({ session: "s2", id: "c-1", where: "local", model: "Local · q" }, NOON - 5000), answer({ id: "c-1", provider: "local", model: "q" }, NOON - 4990),
    request({ session: "s3", id: "c-1", where: "local", model: "Local · q" }, NOON - 1000), answer({ id: "c-1", provider: "local", model: "q" }, NOON - 990),
    request({ session: "s4", input: 60, read: 40, output: 9 }), answer({ input: 100, output: 9, cost: 7 }, NOON + 100),
    // A count of another size, an hour off, or without a session: not guessed
    request({ session: "s5", input: 77 }), answer({ input: 78, cost: 5 }), answer({ input: 77, cost: 5 }, NOON + HOUR),
  ))
  const by = Object.fromEntries(r.by.session.rows.map((s) => [s.key, s]))
  assert.equal(by.s1.reported, 1234)
  assert.equal(by.s4.reported, 7)
  assert.equal(by.s5.reportedOf, 0)
  assert.equal(by.s5.unpricedOf, 1)
  assert.deepEqual([by.s2.requests, by.s3.requests, by.s2.localOf], [1, 1, 1])
  assert.equal(by.null.reported, 10, "a cost without a session is still money spent, and said to have none")
  assert.equal(r.totals.requests, 7, "a joined pair is one request")
})

test("H4-40g: one id used twice: each request gets the answer nearest to it, and an answer is spent once", async () => {
  const twice = await read(home(
    answer({ id: "c", cost: 2 }, NOON - 990), answer({ id: "c", cost: 1 }, NOON - 4990),
    request({ session: "early", id: "c" }, NOON - 5000), request({ session: "late", id: "c" }, NOON - 1000),
  ))
  assert.deepEqual(Object.fromEntries(twice.by.session.rows.map((s) => [s.key, s.reported])), { early: 1, late: 2 })
  const once = await read(home(request({ session: "a", id: "c" }), request({ session: "b", id: "c" }, NOON + 10), answer({ id: "c", cost: 5 }, NOON + 1)))
  assert.deepEqual([once.totals.reported, once.totals.requests, once.totals.reportedOf], [5, 2, 1])
})

test("H4-40g: reported, estimated and unpriced are never one amount, and a count that never came isn't a zero", async () => {
  const r = await read(home(
    request({ id: "1" }), answer({ id: "1", cost: 500 }),
    request({ where: "kriya", model: "Kriya Balanced", estimate: 90, id: "2" }),
    request({ id: "3" }), answer({ id: "3", provider: "deepseek", model: "d" }),
    request({ where: "local", model: "Local · q", id: "4" }), answer({ id: "4", provider: "local", model: "q" }),
    request({ input: undefined, output: undefined, ended: "aborted" }),
    request({ id: "6" }), answer({ id: "6", cost: 3, byok: true }),
  ))
  const t = r.totals
  assert.deepEqual([t.reported, t.reportedOf, t.estimated, t.estimatedOf, t.unpricedOf, t.localOf, t.uncounted, t.byokOf], [503, 2, 90, 1, 1, 1, 1, 1])
  assert.equal(amountText(r), "At least $0.000503, as your providers reported it; about $0.00009 estimated from Kriya's listed prices, not in that amount")
  assert.match(caveats(r).join("\n"), /1 request \(110 tokens\) came without a price/)
  assert.match(caveats(r).join("\n"), /its fee is in the amount, your provider's bill isn't/)
  assert.equal(amountText(await read(home(request({ id: "3" }), answer({ id: "3" })))), "No price known")
  assert.equal(amountText(await read(home(request({ where: "local" })))), "Nothing: every request ran on this computer")
  assert.deepEqual(r.by.model.rows.map((m) => [m.name, m.provider]).sort(), [["Kriya Balanced", "Kriya"], ["a/b", "OpenRouter"], ["d", "DeepSeek"], ["q", "This computer"]], "a stopped request is under the same model as a finished one")
})

test("H4-40h: every breakdown adds up to the total to the last micro-dollar, also past the rows shown", async () => {
  let x = 7
  const rnd = (n) => (x = (x * 48271) % 2147483647) % n
  const lines = []
  let cost = 0n
  let tokens = 0
  for (let i = 0; i < 3000; i++) {
    const t = NOON - rnd(300) * DAY - rnd(HOUR)
    const c = rnd(9_000_000) * 1000 + 1
    const [input, read_, output] = [rnd(90_000), rnd(90_000), rnd(4000)]
    lines.push(request({ session: `s${rnd(400)}`, turn: rnd(3), project: `p${rnd(9)}`, name: `n${rnd(4)}`, mode: ["build", undefined][rnd(2)], role: ["lead", "scout"][rnd(2)], input, output, read: read_, id: `g${i}` }, t), answer({ id: `g${i}`, input: input + read_, read: read_, output, model: `m${rnd(5)}`, cost: c }, t + 3))
    cost += BigInt(c)
    tokens += input + read_ + output
  }
  const r = await read(home(...lines), { limit: 10 })
  assert.equal(BigInt(r.totals.reported), cost)
  assert.equal(tokensOf(r.totals), tokens)
  for (const by of BY) {
    const { rows, rest, more } = r.by[by]
    const all = [...rows, ...(rest ? [rest] : [])]
    for (const k of ["requests", "input", "read", "write", "output", "reported", "reportedTokens"]) assert.equal(all.reduce((n, s) => n + s[k], 0), r.totals[k], `${by} ${k}`)
    assert.equal(rows.length <= 10, true)
    assert.equal(Boolean(rest), more > 0)
  }
  assert.equal(r.days.reduce((n, d) => n + d.reported, 0), r.totals.reported)
  assert.equal(Object.values(r.outcomes).reduce((n, o) => n + o.reported, 0) + r.untasked.reported, r.totals.reported)
  assert.equal(r.rhythm.flat().reduce((a, b) => a + b), r.totals.requests)
})

test("H4-40h: money in words is rounded once, from whole micro-dollars", () => {
  assert.deepEqual([0, 1, 9_999, 10_000, 14_999, 15_000, 1_234_567, 999_995_000, 12_345_678_900_000].map(money), ["$0.00", "$0.000001", "$0.009999", "$0.01", "$0.01", "$0.02", "$1.23", "$1,000.00", "$12,345,678.90"])
  assert.deepEqual([0, 5, 1_234_567].map(decimal), ["0.000000", "0.000005", "1.234567"])
  assert.deepEqual([999, 1000, 99_949, 999_499, 999_500, 999_500_000].map(compact), ["999", "1.0K", "99.9K", "999K", "1.0M", "1.0B"])
})

test("H4-40i: a request belongs to the day and hour of the clock it ran by, across midnight, time zones and summer time", async () => {
  assert.deepEqual(localTime(Date.UTC(2026, 11, 23, 18, 29, 59), -330), { day: dayNumber("2026-12-23"), hour: 23, weekday: 2 })
  assert.deepEqual(localTime(Date.UTC(2026, 11, 23, 18, 30), -330), { day: dayNumber("2026-12-24"), hour: 0, weekday: 3 })
  assert.equal(localTime(Date.UTC(1969, 11, 31, 23), 0).weekday, 2, "before 1970 too")
  // One moment, two computers: each its own day
  const at = Date.UTC(2026, 11, 24, 2)
  const r = await read(home(request({}, at, -330), request({}, at, 480)), {}, at + 2 * DAY)
  assert.deepEqual(r.days.map((d) => d.day), ["2026-12-23", "2026-12-24"])
  // The night New York's clocks go back has 1:30 twice: one hour, two requests, no day lost
  const back = await read(home(request({}, Date.UTC(2026, 10, 1, 5, 30), 240), request({}, Date.UTC(2026, 10, 1, 6, 30), 300)))
  assert.deepEqual(back.days.map((d) => [d.day, d.requests]), [["2026-11-01", 2]])
  assert.equal(back.rhythm[6][1], 2)
  assert.equal(dayNumber("2026-02-30"), undefined)
})

test("H4-40i: today is this computer's, a day ahead elsewhere counts in it, and a clock set wrong is said, not counted", async () => {
  const z = new Date(NOON).getTimezoneOffset()
  const dir = home(request({}, NOON, z), request({}, NOON, z - 1440 < -1440 ? z : -840), request({}, NOON + 40 * DAY, z))
  const r = await read(dir, { range: "today" })
  assert.equal(r.totals.requests, 2)
  assert.equal(r.health.ahead, 1)
  assert.match(caveats(r).join(), /dated in the future/)
  assert.ok(r.days.every((d) => d.day <= r.today))
})

test("H4-40j: damage is counted and said, the amount becomes a least, and nothing is compared with it", async () => {
  const good = [request({ id: "1" }), answer({ id: "1", cost: 2_000_000 }), request({ id: "0" }, NOON - 40 * DAY), answer({ id: "0", cost: 1_000_000 }, NOON - 40 * DAY), request({}, NOON - 100 * DAY)]
  const whole = await read(home(...good), { range: "30d" })
  assert.equal(whole.before.reported, 1_000_000)
  const r = await read(home(...good, "\u0000\u0000\u0000\n", '{"v":1,"t":"x"}\n', '{"v":1,"t":5,"z":0,"kind":"answer","provider":"p","model":"m","input":-4,"output":1}\n', '{"v":9,"t":5,"z":0,"kind":"request"}\n', '{"v":1,"t":5,"z":0,"kind":"new"}\n'), { range: "30d" })
  assert.equal(r.state, "partial")
  assert.deepEqual(r.health.bad, [{ file: "2026-12.jsonl", lines: 3 }])
  assert.equal(r.health.newer, 2, "a later Kriya's lines aren't damage")
  assert.equal(r.before, null)
  assert.match(amountText(r), /^At least \$2\.00/)
  assert.match(caveats(r)[0], /3 lines in 2026-12\.jsonl are damaged and not in these numbers: the real ones are higher/)
})

test("H4-40j: records that can't be read at all are unknown, never $0, on the page and in kriya stats", async () => {
  const dir = home("garbage\n\u0000\n")
  const r = await read(dir)
  assert.equal(r.state, "damaged")
  assert.equal(amountText(r), "Unknown: the records can't be read")
  assert.doesNotMatch(statsText(r), /\$0|Tokens: 0/)
  const run = await kriya(["stats"], folder(), { KRIYA_HOME: dir })
  assert.equal(run.code, 1)
  assert.match(run.stdout, /Unknown: the records can't be read/)
  // A file cut in the middle of a line, long ago: damage. One being written this moment: not yet
  const cut = home(request({}), '\n{"v":1,"t":17')
  assert.equal((await read(cut, {}, Date.now() + 60_000)).state, "partial")
})

test("H4-40j: a file without permission is said by name", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const dir = home(request({}))
  writeFileSync(join(activityDir(dir), "2026-11.jsonl"), request({}, NOON - 30 * DAY))
  chmodSync(join(activityDir(dir), "2026-11.jsonl"), 0)
  const r = await read(dir)
  assert.equal(r.state, "partial")
  assert.match(caveats(r)[0], /Can't be read: 2026-11\.jsonl \(no permission\)/)
})

test("H4-40k: it outlives its session's run record; older records come in once, tokens only, and never twice", async () => {
  const dir = freshHome()
  const cwd = folder()
  record(cwd, "old", "usage", { model: "own-1", inputTokens: 70, outputTokens: 7, cacheReadTokens: 30 })
  const first = await read(dir, {}, Date.now())
  assert.equal(tokensOf(first.totals), 107)
  assert.equal(first.totals.reportedOf + first.totals.estimatedOf, 0, "a run record never held a cost")
  assert.equal(first.totals.unpricedOf, 1)
  // Written again while the ledger already runs: only in the ledger from then on
  appendFileSync(join(activityDir(dir), "2099-01.jsonl"), "")
  const later = Date.now() + 1000
  writeFileSync(join(activityDir(dir), "2026-12.jsonl"), request({ id: "n" }, later) + answer({ id: "n", cost: 9 }, later))
  record(cwd, "old", "usage", { model: "own-1", inputTokens: 5000, outputTokens: 7 })
  rmSync(recordFile(cwd, "old"))
  const second = await read(dir, {}, later)
  assert.equal(tokensOf(second.totals), 107 + 110)
  assert.equal(second.health.before, 1)
  assert.match(readFileSync(join(activityDir(dir), HISTORY), "utf8"), /"input":70/)
})

test("H4-40k: what the ledger already holds isn't counted again from a run record", async () => {
  const dir = home(request({}, Date.now() - HOUR))
  record(folder(), "same", "usage", { model: "own-1", inputTokens: 5000, outputTokens: 7 })
  const r = await read(dir, {}, Date.now())
  assert.equal(r.totals.requests, 1)
  assert.equal(tokensOf(r.totals), 110)
})

test("H4-40l: a task's result is its checks' alone: the last run of each step, first time or after a retry", () => {
  const of = (checks, how = "done") => outcomeOf({ how, checks })
  assert.equal(of([[1, 1, 1], [2, 1, 2]]), "passed")
  assert.equal(of([[1, 0, 1], [1, 1, 2]]), "retried")
  assert.equal(of([[1, 0, 1], [1, 1, 2], [2, 0, 3]]), "failed")
  assert.equal(of([[1, 1, 1]], "stopped"), "passed", "stopped after its check passed")
  assert.equal(of([]), "unchecked", "done, by its own word, is not passed")
  assert.equal(of(undefined, "error"), "stopped")
  assert.equal(outcomeOf(undefined), "open")
})

test("H4-40l: what came after a first failed check is counted up to the pass; outcomes and rates come from tasks", async () => {
  const r = await read(home(
    request({ id: "1" }, NOON), answer({ id: "1", cost: 10 }, NOON),
    request({ id: "2" }, NOON + 200), answer({ id: "2", cost: 20 }, NOON + 200),
    request({ id: "3" }, NOON + 400), answer({ id: "3", cost: 40 }, NOON + 400),
    turn({ checks: [[1, 0, NOON + 100], [1, 1, NOON + 300]] }, NOON + 500),
    request({ session: "s2", id: "4" }, NOON), answer({ id: "4", cost: 80 }, NOON), turn({ session: "s2", checks: [[1, 1, NOON + 50]] }, NOON + 60),
    request({ session: "s2", turn: undefined, role: "title", id: "5" }, NOON), answer({ id: "5", cost: 1 }, NOON),
  ), {}, NOON + 1000)
  assert.equal(r.again.reported, 20)
  assert.deepEqual([r.outcomes.retried.tasks, r.outcomes.retried.reported, r.outcomes.passed.tasks, r.outcomes.passed.reported], [1, 70, 1, 80])
  assert.equal(r.untasked.reported, 1)
  assert.deepEqual(r.by.project.rows.map((p) => [p.tasks, p.passed, p.first, p.checked]), [[2, 2, 1, 2]])
  assert.equal(r.by.task.rows.at(-1).key, null)
})

test("H4-40m: filters go down to one task, a time before is compared only when it is covered, and a wrong question is refused", async () => {
  const dir = home(
    request({ id: "0" }, NOON - 90 * DAY), answer({ id: "0", cost: 1 }, NOON - 90 * DAY),
    request({ id: "1", session: "s9", project: "p2", name: "shop", mode: "fix" }, NOON - 10 * DAY), answer({ id: "1", cost: 100 }, NOON - 10 * DAY),
    request({ id: "2" }, NOON - DAY), answer({ id: "2", cost: 300 }, NOON - DAY),
  )
  const week = await read(dir, { range: "7d" })
  assert.deepEqual([week.totals.reported, week.before.reported], [300, 100])
  assert.equal((await read(dir, { range: "90d" })).before, null, "older than the ledger: nothing to compare with")
  assert.equal((await read(dir, { range: "all" })).before, null)
  for (const [ask, micro] of [[{ project: "p2" }, 100], [{ session: "s1" }, 301], [{ task: "s9\n1" }, 100], [{ model: "openrouter\na/b" }, 401], [{ role: "lead" }, 401], [{ mode: "fix" }, 100], [{ mode: "" }, 301], [{ project: "gone" }, 0], [{ from: "2026-12-14", to: "2026-12-14" }, 100]]) assert.equal((await read(dir, ask)).totals.reported, micro, JSON.stringify(ask))
  assert.deepEqual((await read(dir)).choices.projects.map((p) => p.name).sort(), ["shop (p1)", "shop (p2)"], "two projects of one name are told apart")
  assert.equal((await read(dir, { names: new Map([["p2", "renamed"]]) })).by.project.rows.find((p) => p.key === "p2").name, "renamed")
  const ledger = await readLedger(dir, NOON)
  for (const ask of [{ range: "8d" }, { range: "constructor" }, { from: "2026-13-01" }, { from: "2026-12-02", to: "2026-12-01" }, { from: "0001-01-01", to: "2026-12-01" }]) assert.throws(() => report(ledger, ask), StatsError)
  assert.equal((await read(freshHome())).state, "empty")
  assert.match(statsText(await read(freshHome())), /No activity yet/)
})

test("H4-40m: days and weeks in a row; a day not worked yet doesn't end them", () => {
  const d = (...list) => list.map(dayNumber)
  const today = dayNumber("2026-12-24")
  assert.deepEqual(streaks(d("2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"), today).days, { current: 4, best: 4 })
  assert.deepEqual(streaks(d("2026-12-20", "2026-12-21", "2026-12-22"), today).days, { current: 0, best: 3 })
  assert.deepEqual(streaks(d("2026-12-13", "2026-12-14", "2026-12-24"), today).weeks, { current: 3, best: 3 }, "a Sunday, the Monday after it and the week after that")
  assert.deepEqual(streaks([], today), { days: { current: 0, best: 0 }, weeks: { current: 0, best: 0 }, active: 0 })
})

test("H4-40n: a table leaves out names and money until asked, keeps every digit, and no name runs as a formula", async () => {
  const dir = home(request({ id: "1", name: '=HYPERLINK("http://x")' }), answer({ id: "1", cost: 1_234_567 }), request({ id: "2", project: "p2", name: "acme, inc" }), answer({ id: "2", provider: "deepseek", model: "-d" }))
  const ledger = await readLedger(dir, NOON)
  const plain = csv(ledger, { range: "all", now: NOON })
  assert.doesNotMatch(plain, /HYPERLINK|acme|usd|1\.23|p1|p2/)
  assert.match(plain, /Project 1/)
  assert.match(plain, /Project 2/)
  const full = csv(ledger, { range: "all", now: NOON }, { names: true, money: true })
  assert.match(full, /"'=HYPERLINK\(""http:\/\/x""\)"/)
  assert.match(full, /"acme, inc",DeepSeek,'-d,1,100,0,0,10,0,0\.000000,0\.000000,1\r\n/)
  assert.match(full, /1\.234567/)
  assert.equal(csv(ledger, { range: "all", now: NOON, project: "p2" }, { money: true }).split("\r\n").length, 3)
  const run = await kriya(["stats", "--csv", "--range", "all"], folder(), { KRIYA_HOME: dir })
  assert.equal(run.code, 0)
  assert.doesNotMatch(run.stdout, /HYPERLINK|acme|usd/)
})

test("H4-40o: only what was added is read again; a file that was replaced or cut is read from its start", async () => {
  const dir = home(request({ id: "1" }), answer({ id: "1", cost: 5 }))
  const file = join(activityDir(dir), "2026-12.jsonl")
  assert.equal((await read(dir)).totals.reported, 5)
  appendFileSync(file, request({ id: "2" }) + answer({ id: "2", cost: 7 }))
  assert.equal((await read(dir)).totals.reported, 12)
  // Two pages at once don't count anything twice
  appendFileSync(file, request({ id: "3" }) + answer({ id: "3", cost: 100 }))
  const both = await Promise.all([read(dir), read(dir)])
  assert.deepEqual(both.map((r) => r.totals.reported), [112, 112])
  writeFileSync(file, request({ id: "9" }) + answer({ id: "9", cost: 1 }) + request({ id: "8" }) + answer({ id: "8", cost: 1 }) + " ".repeat(2000) + "\n")
  assert.equal((await read(dir)).totals.reported, 2, "another file of a greater size")
  writeFileSync(file, answer({ cost: 3 }))
  assert.equal((await read(dir)).totals.reported, 3)
  rmSync(file)
  assert.equal((await read(dir)).state, "empty")
  assert.deepEqual(readdirSync(activityDir(dir)), [HISTORY])
})

test("H4-40o: a tip is a rule over the page's own numbers, and small or even work gets none", async () => {
  const task = (session, model, cost, checks, t = NOON - HOUR) => [request({ session, id: session, model, input: 40_000 }, t), answer({ id: session, model, input: 40_000, cost }, t), turn({ session, checks: checks.map(([s, p, at]) => [s, p, t + at]) }, t + 900)]
  const even = Array.from({ length: 10 }, (_, i) => task(`e${i}`, "a/b", 50_000, [[1, 1, 10]])).flat()
  assert.deepEqual((await read(home(...even))).tips, [])
  const dear = Array.from({ length: 10 }, (_, i) => task(`d${i}`, "big/one", 500_000, [[1, 1, 10]])).flat()
  const r = await read(home(...even, ...dear))
  assert.deepEqual(r.tips.map((t) => t.id), ["model"])
  assert.match(r.tips[0].text, /big\/one cost \$0\.50 for each task that passed its check, a\/b \$0\.05 \(10 and 10 tasks\)/)
  const failing = Array.from({ length: 6 }, (_, i) => [...task(`f${i}`, "a/b", 50_000, [[1, 0, 1]]), request({ session: `f${i}`, id: `g${i}`, input: 60_000 }, NOON - HOUR + 100), answer({ id: `g${i}`, input: 60_000, cost: 1 }, NOON - HOUR + 100)]).flat()
  assert.equal((await read(home(...failing))).tips[0].id, "again")
})

test("H4-40o: a line is checked before it counts", () => {
  assert.equal(readLine(ledgerLine("answer", { provider: "p", model: "m", input: 1, output: 1 }, NOON)).input, 1)
  for (const over of [{ input: 1.5 }, { cost: -1 }, { cost: "1" }, { model: "" }, { model: "x".repeat(300) }, { output: undefined }]) assert.equal(readLine(ledgerLine("answer", { provider: "p", model: "m", input: 1, output: 1, ...over }, NOON)), "bad", JSON.stringify(over))
  assert.equal(readLine("[]"), "bad")
  assert.equal(readLine('{"v":1,"t":1,"z":9999,"kind":"turn"}'), "bad")
  assert.equal(readLine('{"v":1,"t":1,"z":0,"kind":"__proto__"}'), "newer")
})
