import assert from "node:assert/strict"
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { handler } from "../plugins/progress/index.js"
import { recheckAll, recheckDue, stillWorking, stillWorkingText } from "../src/recheck.js"
import { readState, recordSmoke } from "../src/release.js"
import { safeRealpath } from "../src/skill-switches.js"
import { kriya } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Harness 4.0 H4-11: still working tomorrow? (src/recheck.js). A fake clock, and a real server behind the https address.

const HOUR = 3_600_000
const T0 = Date.parse("2026-12-01T10:00:00.000Z")
const COMMIT = "a".repeat(40)

/** A site on this computer that answers for the deployment's address */
async function deployed(t) {
  const site = { status: 200, seen: [], down: false }
  const server = createServer((req, res) => {
    site.seen.push([req.method, req.url, req.headers.cookie ?? null, req.headers.authorization ?? null])
    res.writeHead(site.status, { "content-type": "text/html", "x-frame-options": "DENY" }).end("<h1>Bakery</h1>")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => server.close())
  site.fetch = (url, options) => {
    if (site.down) return Promise.reject(new TypeError("fetch failed"))
    return fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, options)
  }
  return site
}
function shipped({ at = T0, commit = COMMIT, ...more } = {}) {
  const root = more.root ?? safeRealpath(mkdtempSync(join(tmpdir(), "kriya-recheck-")))
  recordSmoke(root, { target: "production", commit, ok: true, host: "bakery.vercel.app", requests: 2, checks: { routes: ["/", "/menu"], marker: "Bakery", headers: ["x-frame-options"] }, at: new Date(at).toISOString(), ...more.entry })
  return root
}
const states = (root, now) => stillWorking(root, now).slots.map((s) => s.state)
const files = (home) => readdirSync(join(home, "releases"))
const recorded = (home) => readFileSync(join(home, "releases", files(home).find((f) => f.endsWith("-rechecks.jsonl"))), "utf8").trim().split("\n").map(JSON.parse)

test("H4-11a: what broke after the deploy is caught by the next check, and the deploy's own record isn't touched", async (t) => {
  const home = freshHome()
  const site = await deployed(t)
  const root = shipped()
  const receipt = files(home).map((f) => readFileSync(join(home, "releases", f), "utf8"))
  assert.deepEqual(states(root, T0 + 1000), ["waiting", "waiting", "waiting"])
  assert.deepEqual(await recheckDue(root, { now: T0 + 30 * 60_000, fetchImpl: site.fetch }), [])
  assert.equal(site.seen.length, 0)

  await recheckDue(root, { now: T0 + HOUR + 60_000, fetchImpl: site.fetch })
  assert.deepEqual(states(root, T0 + HOUR + 60_000), ["pass", "waiting", "waiting"])
  // The same checks as after the deploy: its pages, by GET, with nothing of the person's
  assert.deepEqual(site.seen, [["GET", "/", null, null], ["GET", "/menu", null, null]])
  assert.deepEqual(await recheckDue(root, { now: T0 + 2 * HOUR, fetchImpl: site.fetch }), [], "once per slot")

  site.status = 500
  const [line] = await recheckDue(root, { now: T0 + 24 * HOUR + 60_000, fetchImpl: site.fetch })
  assert.equal(line.state, "fail")
  assert.match(stillWorkingText(root, T0 + 25 * HOUR), /1 day later: not working any more.*\/ answered 500/)
  // Only lines were added; every earlier one and the first record are as they were
  assert.deepEqual(files(home).filter((f) => f.endsWith(".json")).map((f) => readFileSync(join(home, "releases", f), "utf8")), receipt)
  const before = recorded(home)
  site.status = 200
  await recheckDue(root, { now: T0 + 7 * 24 * HOUR, fetchImpl: site.fetch })
  assert.deepEqual(recorded(home).slice(0, before.length), before)
  assert.equal(recorded(home).length, before.length + 1)
})

test("H4-11b: a computer that slept says late, and missed for a check a later one overtook; nothing is counted as fine", async (t) => {
  const home = freshHome()
  const site = await deployed(t)
  const root = shipped()
  // Closed for a day and three hours: nobody looked, and it says so before it looks
  const back = T0 + 27 * HOUR
  assert.deepEqual(states(root, back), ["missed", "not re-checked", "waiting"])
  assert.match(stillWorkingText(root, back), /1 day later: not re-checked.*3 hours/)
  const lines = await recheckDue(root, { now: back, fetchImpl: site.fetch })
  assert.deepEqual(lines.map((l) => [l.slot, l.state, l.late]), [["1 hour", "missed", undefined], ["1 day", "pass", "3 hours"]])
  assert.match(stillWorkingText(root, back), /1 hour later: missed.*\n.*1 day later: still working.*late by 3 hours/)
  assert.equal(site.seen.length, 2, "a missed check isn't made up for afterwards")
  assert.equal(recorded(home).length, 2)
})

test("H4-11c: no answer is told apart from a broken page and tried again; a newer deploy ends the older one's checks", async (t) => {
  freshHome()
  const site = await deployed(t)
  const root = shipped()
  site.down = true
  const [none] = await recheckDue(root, { now: T0 + HOUR, fetchImpl: site.fetch })
  assert.equal(none.state, "no answer")
  assert.match(stillWorkingText(root, T0 + HOUR), /1 hour later: no answer.*this computer's connection or the site/)
  assert.deepEqual(await recheckDue(root, { now: T0 + HOUR + 60_000, fetchImpl: site.fetch }), [], "not every minute")
  site.down = false
  const [again] = await recheckDue(root, { now: T0 + 2 * HOUR, fetchImpl: site.fetch })
  assert.deepEqual([again.state, again.late], ["pass", "1 hour"])

  shipped({ root, at: T0 + 26 * HOUR, commit: "b".repeat(40) })
  const lines = await recheckDue(root, { now: T0 + 27 * HOUR, fetchImpl: site.fetch })
  assert.deepEqual(lines.map((l) => [l.commit[0], l.slot, l.state]), [["a", "1 day", "not re-checked"], ["b", "1 hour", "pass"]])
  assert.match(lines[0].why, /newer deploy/)
})

test("H4-11d: previews, failed deploys and records without what was checked aren't watched; a damaged line is skipped", async (t) => {
  const home = freshHome()
  const site = await deployed(t)
  for (const entry of [{ target: "preview" }, { ok: false }, { checks: undefined }]) {
    const root = shipped({ entry })
    assert.equal(stillWorking(root, T0 + 30 * HOUR), undefined)
    assert.deepEqual(await recheckDue(root, { now: T0 + 30 * HOUR, fetchImpl: site.fetch }), [])
  }
  const root = shipped()
  await recheckAll({ now: T0 + HOUR, fetchImpl: site.fetch })
  assert.equal(states(root, T0 + HOUR)[0], "pass")
  appendFileSync(join(home, "releases", files(home).find((f) => f.endsWith("-rechecks.jsonl"))), '{"half')
  assert.equal(states(root, T0 + HOUR)[0], "pass")
  assert.equal((await recheckAll({ now: T0 + 25 * HOUR, fetchImpl: site.fetch })).length, 1)
  assert.equal(states(root, T0 + 25 * HOUR)[1], "pass")
})

test("H4-11e: two Kriyas open at once check once", async (t) => {
  const home = freshHome()
  const site = await deployed(t)
  const root = shipped()
  await Promise.all([1, 2, 3].map(() => recheckDue(root, { now: T0 + HOUR, fetchImpl: site.fetch })))
  assert.equal(recorded(home).length, 1)
  assert.equal(site.seen.length, 2)
})

test("H4-11f: the Progress tab and the terminal show it", async (t) => {
  const home = freshHome()
  const site = await deployed(t)
  const root = shipped({ at: Date.now() - 26 * HOUR })
  const view = handler({ folderOf: async () => root })
  const ask = () => view(new Request("http://localhost/?session=s1"))
  assert.deepEqual((await ask()).stillWorking.slots.map((s) => s.state), ["missed", "not re-checked", "waiting"])
  site.status = 404
  await recheckDue(root, { fetchImpl: site.fetch })
  assert.equal((await ask()).stillWorking.slots[1].state, "fail")
  const shown = await kriya(["release", "recheck"], root, { KRIYA_HOME: home })
  assert.equal(shown.code, 1)
  assert.match(shown.stdout, /1 day later: not working any more/)
  const none = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-recheck-none-")))
  const nothing = await kriya(["release", "recheck"], none, { KRIYA_HOME: home })
  assert.equal(nothing.code, 0, nothing.stderr)
  assert.match(nothing.stdout, /No production deploy/)
  assert.equal(readState(root).records.length, 1)
  writeFileSync(join(root, "x"), "")
})
