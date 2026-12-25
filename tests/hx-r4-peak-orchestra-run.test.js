import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { test } from "node:test"

import { addModel, saveKey, setOrchestra } from "../src/own-models.js"
import { readStats } from "../src/route-policy.js"
import { confirmCheck } from "../src/verify.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { folder, kriya, spikeRun } from "./fixtures/hx/spike.js"
import { fakeProvider, HOST, textOf, toFake } from "./fixtures/own-provider.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Peak Alignment, H4-46 and H4-47 on the real, pinned DSH with scripted models: which model builds each
// attempt, and what the routing keeps of what it cost. Nothing leaves this machine.

const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
const PLAN = { goal: "One thing", steps: [{ title: "One", done_when: "npm test exits 0" }] }
/** A check that passes only on the runs named; its count is under .git, so the project's files never change */
const check = (passes) => `const { existsSync, readFileSync, writeFileSync } = require("node:fs")
const n = existsSync(".git/kriya-n") ? Number(readFileSync(".git/kriya-n", "utf8")) + 1 : 1
writeFileSync(".git/kriya-n", String(n))
if (!${JSON.stringify(passes)}.includes(n)) { console.error("AssertionError: 1 !== 2\\n    at check.js:5"); process.exit(1) }
console.log("ok")
`

/** One step over that check, its builder doing nothing; which model built each attempt, and what the lead read */
async function oneStep({ passes = [], builder = () => ({ content: "Nothing to change." }), env = {}, args = [], orchestra = true }) {
  freshHome()
  const dir = folder({ "package.json": JSON.stringify({ type: "commonjs", scripts: { test: "node check.js" } }), "check.js": check(passes) })
  for (const a of [["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"], ["add", "-A"], ["commit", "-qm", "one"]]) spawnSync("git", a, { cwd: dir })
  confirmCheck(dir, "npm test")
  const builders = []
  const r = await spikeRun({
    dir,
    home: process.env.KRIYA_HOME,
    args: ["--loop", "--repo-tools", ...args],
    env: { KRIYA_LOOP_V2: "on", KRIYA_LOOP_GUARD: "on", KRIYA_CRITIC: "off", KRIYA_BLIND_REVIEW: "off", KRIYA_CARTRIDGES: "off", KRIYA_RUN_RECORD: "on", ...(orchestra && { KRIYA_ORCHESTRA: "on" }), ...env },
    fake: { models: ["budget", "balanced"], ...(orchestra && { orchestra: { head: "balanced", worker: "budget" } }) },
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      if (/Do only this step, then stop\./.test(textOf(body.messages.find((m) => m.role === "user")?.content))) {
        if (results(body).length === 0) builders.push(body.model)
        return builder(results(body).length)
      }
      const n = results(body).length
      return [{ toolCall: { name: "kriya_verify", args: {} } }, { toolCall: { name: "kriya_plan", args: PLAN } }, { toolCall: { name: "kriya_step", args: { step: 1 } } }][n] ?? { content: "Done." }
    },
  })
  const lead = r.chats.map((c) => c.body).findLast((b) => b.tools?.length && !/Do only this step/.test(JSON.stringify(b.messages)))
  const said = results(lead).at(-1)
  return { builders, said, report: JSON.stringify({ code: r.run.code, builders, said, err: r.run.stderr.slice(-800) }, null, 1) }
}

test("PEAK-18: on the real DSH a check known to be flaky on the same files never takes the head and never passes; one that always fails does take it", { timeout: 300_000 }, async () => {
  const flaky = await oneStep({ passes: [1] })
  assert.deepEqual(flaky.builders, ["budget", "budget"], flaky.report)
  assert.match(flaky.said, /both answers on the same files \(flaky\)/, flaky.report)
  assert.match(flaky.said, /blocked/i, flaky.report)
  const broken = await oneStep({ passes: [] })
  assert.ok(broken.builders.includes("balanced"), broken.report)
  assert.doesNotMatch(broken.said, /flaky/, broken.report)
})

test("PEAK-19: on the real DSH a builder whose command is the person's leaves the head alone and the step says why", { timeout: 300_000 }, async () => {
  const shell = process.platform === "win32" ? "pwsh" : "bash"
  const merge = (n) => (n ? { content: "The person has to do it." } : { toolCall: { name: shell, args: { command: "git push origin main", description: "Push" } } })
  const r = await oneStep({ builder: merge, args: ["--deploy"] })
  assert.deepEqual(r.builders, ["budget", "budget"], r.report)
  assert.match(r.said, /a command only the person runs/, r.report)
})

test("PEAK-29: on the real DSH the routing keeps what the provider reported for each attempt, and signed in it isn't there", { timeout: 300_000 }, async () => {
  const home = freshHome()
  const dir = folder({ "package.json": JSON.stringify({ type: "commonjs", scripts: { test: "node check.js" } }), "check.js": 'console.log("ok")\n' })
  confirmCheck(dir, "npm test")
  const provider = await fakeProvider((body, entry) => {
    if (!body.tools?.length) return { content: "Title" }
    if (entry.builder) return { content: "Built the step." }
    const n = results(body).length
    return [{ toolCall: { name: "kriya_plan", args: PLAN } }, { toolCall: { name: "kriya_step", args: { step: 1 } } }][n] ?? { content: "Done." }
  }, 0.0125)
  const file = join(home, "own-models.json")
  saveKey("custom", "sk-test-own-0123456789abcdefgh", `${HOST}/v1`, file)
  addModel("custom", "fake/head", 65_536, file)
  addModel("custom", "fake/worker", 65_536, file)
  setOrchestra({ head: "own-1", worker: "own-2" }, file)
  const run = await kriya(["run", "--mode", "auto", "--loop", "Do one thing"], dir, { KRIYA_HOME: home, ...toFake(provider), KRIYA_LOOP_GUARD: "on", KRIYA_ROUTE_POLICY: "on", KRIYA_RUN_RECORD: "on", KRIYA_BROWSER: "off", KRIYA_CRITIC: "off", KRIYA_BLIND_REVIEW: "off", KRIYA_CARTRIDGES: "off" })
  await provider.close()
  const asked = provider.seen.filter((s) => s.builder)
  const report = JSON.stringify({ code: run.code, asked, stats: readStats(), out: run.stdout.slice(-800), err: run.stderr.slice(-800) }, null, 1)
  assert.deepEqual(asked.map((s) => s.model), ["fake/worker"], report)
  // One request of $0.0125; the lead's own requests cost the same and aren't in it
  assert.deepEqual(readStats().build?.worker, { n: 1, pass: 1, streak: 0, spent: { reported: { n: 1, pass: 1, microUsd: 12_500 } } }, report)
  const signedIn = await oneStep({ passes: [1, 2] })
  assert.deepEqual(readStats(), {}, signedIn.report)
  assert.ok(!recordedEvents(process.env.KRIYA_HOME).some((e) => e.kind === "route"))
})
