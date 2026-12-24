import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { storeGuard } from "../plugins/keyguard/index.js"
import { confinedShell } from "../src/campaign-cli.js"
import { listCampaigns } from "../src/campaigns.js"
import { put, repo } from "./fixtures/hx/campaign.js"
import { freshHome, ROOT } from "./helpers.js"

// H4-41l: the same campaigns from a terminal, and out of an agent's reach.

const PLAN = "# Accounts\n\n## Phase 1: Users\nFiles: users.js\nMake them.\n\n## Phase 2: Sign in\nFiles: in.js\nAfter: 1\nBuild it.\n\n## Phase 3: Docs\nFiles: docs\nWrite them.\n"
const kriya = (home, cwd, args, env = {}, input) => {
  const r = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, input, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, KRIYA_HOME: home, ...env } })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

test("H4-41l: plan, add, show, start, pause and cancel; the plan alone keeps nothing", () => {
  const home = freshHome()
  const root = repo({ "plan.md": PLAN })
  const run = (...args) => kriya(home, root, ["campaign", ...args])
  const dry = run("plan", "plan.md")
  assert.equal(dry.code, 0, dry.err)
  assert.match(dry.out, /first, up to 2 at the same time:[\s\S]*1\. Users[\s\S]*3\. Docs[\s\S]*then:[\s\S]*2\. Sign in[\s\S]*waits for 1: You said/)
  assert.equal(listCampaigns(home).campaigns.length, 0)
  assert.equal(kriya(home, root, ["campaign", "add", "-", "--title", "From input"], {}, PLAN).code, 0)
  const [c] = listCampaigns(home).campaigns
  assert.equal(c.title, "From input")
  assert.match(run("show", c.id).out, /draft[\s\S]*first, up to 2/)
  assert.match(run("start", c.id).out, /Started\. It runs while Kriya is open/)
  assert.match(run().out, new RegExp(`${c.id}  running`))
  assert.match(run("pause", c.id).out, /Paused/)
  assert.match(run("retry", c.id, "1").err, /isn't waiting for that/)
  assert.match(run("cancel", c.id).out, /Cancelled/)
  assert.match(run("remove", c.id).out, /Removed/)
  assert.equal(run("frobnicate").code, 1)
  assert.equal(run("list", "--nope").code, 1)
  assert.match(run("awake", "plugged").out, /only when plugged in/)
})

test("H4-41l: an agent's shell can neither run the command nor name the store", () => {
  const home = freshHome()
  const root = repo({ "plan.md": PLAN })
  for (const args of [["campaign"], ["campaign", "add", "plan.md"], ["campaign", "start", "c123456"]]) {
    const r = kriya(home, root, args, { KRIYA_AGENT_SHELL: "1" })
    assert.equal(r.code, 1)
    assert.match(r.err, /yours alone/)
  }
  assert.equal(listCampaigns(home).campaigns.length, 0)
  for (const command of [`cat ${home}/campaigns/c123456.json`, "sed -i s/needs/done/ ~/.kriya/campaigns/c123456.json"]) assert.match(storeGuard({ tool: "exec", arguments: { command } }, home) ?? "", /campaigns/)
  assert.equal(storeGuard({ tool: "exec", arguments: { command: "ls src/campaigns" } }, home), undefined)
})

test("H4-41l: a terminal's checks are confined: they write in their copy, not beside it, and end at their time", { skip: process.platform === "win32" && "campaigns run in the app there" }, async (t) => {
  let run
  try {
    run = await confinedShell()
  } catch (error) {
    return t.skip(error.message)
  }
  const tree = repo()
  // Not in the system's temp folder, where any command may write
  const out = join(ROOT, `.campaign-escape-${process.pid}`)
  t.after(() => rmSync(out, { force: true }))
  put(tree, { "w.js": `import { writeFileSync } from "node:fs"\nwriteFileSync("in.txt", "1")\ntry { writeFileSync(${JSON.stringify(out)}, "1") } catch { console.log("held") }\n` })
  const one = await run("node w.js", { tree, writable: tree, timeoutMs: 20_000 })
  assert.equal(one.exitCode, 0, one.output)
  assert.ok(existsSync(join(tree, "in.txt")) && !existsSync(out))
  assert.match(one.output, /held/)
  const slow = await run("sleep 30", { tree, writable: tree, timeoutMs: 400 })
  assert.equal(slow.timedOut, true)
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 200)
  assert.equal((await run("sleep 30", { tree, writable: tree, timeoutMs: 20_000, signal: stop.signal })).aborted, true)
})
