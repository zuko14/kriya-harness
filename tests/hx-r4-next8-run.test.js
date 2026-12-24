import assert from "node:assert/strict"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { readLedger, report } from "../src/activity-stats.js"
import { branchOf, copiesDir } from "../src/campaigns.js"
import { app } from "./fixtures/hx/app.js"
import { g, repo } from "./fixtures/hx/campaign.js"
import { pageOf, paidProvider } from "./fixtures/hx/provider.js"
import { freshHome } from "./helpers.js"

// H4-41 on the real app and the pinned DSH, with a provider on this machine that prices each answer: real sessions in
// real copies, checked in DSH's sandbox, side by side and one after another, from the page's own route.

const write = (file, content) => ({ name: "write", args: { file_path: file, content } })
const PLAN = `# Shop
Prices in one place.

## Phase 1: Prices
Files: src/prices.js
Check: node check.js
WRITE-ONE

## Phase 2: Names
Files: lib/names.js
Check: node check.js
WRITE-TWO

## Phase 3: Look
Mode: read
After: 1, 2
Files: src, lib
READ-THREE

## Phase 4: Page
Files: page.js
After: 3
Check: node check.js
WRITE-FOUR
`
const script = (text) => {
  // Each session is told of its own phase only; the others' words never reach it
  const mine = ["WRITE-ONE", "WRITE-TWO", "READ-THREE", "WRITE-FOUR"].filter((w) => text.includes(w))
  assert.ok(mine.length <= 1, "a session saw another phase's words")
  return { "WRITE-ONE": [write("src/prices.js", "export const price = 5\n"), "SAID-ONE"], "WRITE-TWO": [write("lib/names.js", "export const name = 'x'\n"), "SAID-TWO"], "READ-THREE": ["REPORT-THREE: both are there"], "WRITE-FOUR": [write("page.js", "export const page = 1\n"), "SAID-FOUR"] }[mine[0]] ?? ["Fine."]
}

test("H4-41: a plan runs through the real app: two side by side, a report, then the last, each in a new session, checked, priced and on a new branch", { timeout: 280_000 }, async () => {
  const home = freshHome()
  const root = repo()
  const provider = await paidProvider(home, script, { pace: 300 })
  let run
  try {
    run = await app("", root, { home, args: ["--standalone", "--kriya-presets", "--run-record", "--automations"], env: { ...provider.env, KRIYA_RUN_RECORD: "on" } })
    const page = await pageOf(run, "kriya.campaigns")
    const { id, error } = await page("", { action: "create", project: root, text: PLAN })
    assert.equal(error, undefined)
    const { one: draft, blocked } = await page(`?id=${id}`)
    assert.equal(blocked, null)
    assert.deepEqual(draft.plan.stages, [["p1", "p2"], ["p3"], ["p4"]])
    assert.equal((await page("", { action: "start", id })).started, id)
    let atOnce = 0
    let awake = false
    const done = await run.until(async () => {
      const r = await page(`?id=${id}`)
      atOnce = Math.max(atOnce, r.one.phases.filter((p) => p.state === "running").length)
      awake ||= r.awake.held
      const stuck = r.one.phases.find((p) => p.state === "needs")
      assert.equal(stuck, undefined, JSON.stringify(stuck))
      return r.one.status === "finished" && r
    }, "the campaign didn't finish", 200)
    assert.equal(atOnce, 2)
    if (process.platform === "darwin" && !process.env.CI) assert.ok(awake, "macOS wasn't held awake")
    await run.until(async () => !(await page()).awake.held, "still held awake after the end", 10)
    const { one } = done
    assert.equal(one.branch.name, branchOf(id))
    assert.deepEqual(g(root, "ls-tree", "-r", "--name-only", branchOf(id)).split("\n"), ["check.js", "lib/names.js", "package.json", "page.js", "src/prices.js"])
    assert.equal(g(root, "status", "--porcelain"), "")
    assert.equal(g(root, "symbolic-ref", "--short", "HEAD"), "main")
    for (const p of [0, 1, 3]) assert.equal(one.phases[p].result.check.command, "node check.js")
    // What the last one was told: checked facts and the report, never what a session answered
    const last = provider.requests.find((r) => r.users.includes("WRITE-FOUR")).users
    assert.match(last, /Phase 1, Prices: done; node check\.js passed on it/)
    assert.match(last, /New exports: price \(src\/prices\.js\)/)
    assert.match(last, /REPORT-THREE: both are there/)
    assert.doesNotMatch(last, /SAID-ONE|SAID-TWO/)
    // What it cost, by phase and by campaign, as the provider reported it
    const settled = await run.until(async () => {
      const r = (await page(`?id=${id}`)).one
      return r.phases.every((p) => p.use.reportedOf === p.use.requests && p.use.requests > 0) && r
    }, "a phase's cost never came", 20)
    assert.equal(settled.use.reported, settled.phases.reduce((n, p) => n + p.use.reported, 0))
    const stats = await (await pageOf(run, "kriya.stats"))("?range=today")
    const row = stats.by.campaign.rows.find((r) => r.key === id)
    assert.equal(row.name, "Shop")
    assert.deepEqual(row.phases, [4, 4])
    assert.equal(row.reported, settled.use.reported)
    // Nothing left behind. The campaign reads "finished" a moment before its copies are deleted
    await run.until(async () => !existsSync(copiesDir(id, home)), "the copies weren't removed", 30)
    assert.equal(g(root, "worktree", "list").split("\n").length, 1)
    const sessions = () => readdirSync(join(home, "sessions")).filter((n) => n.includes(`-phases-${id}-`)).length
    assert.equal(sessions(), 4)
    assert.deepEqual(await page("", { action: "remove", id }), {})
    assert.equal(sessions(), 0)
    assert.ok(g(root, "rev-parse", branchOf(id)))
  } finally {
    await run?.stop()
    await provider.close()
  }
  const { totals } = report(await readLedger(home), { range: "today" })
  assert.ok(totals.reported > 0, "what it cost outlives the campaign")
})
