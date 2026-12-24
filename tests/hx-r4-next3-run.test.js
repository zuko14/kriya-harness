import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { test } from "node:test"

import { confirmMemory, saveMemory } from "../src/memory-local.js"
import { app, results, scriptedModel, textOf } from "./fixtures/hx/app.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Wave N3 on the real, pinned DSH with a scripted model (docs/kriya-harness/upgrade_4.0/FEATURES_NEXT.md)

test("H4-26r: a real session's record adds up to exactly what the provider reported (real DSH)", { timeout: 300_000 }, async () => {
  const dir = folder({ "a.txt": "hello\n" })
  const { run, home, chats } = await spikeRun({
    ...{ dir, env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_RUN_RECORD: "on" } },
    chat: (body) => (!body.tools?.length ? { content: "Title" } : body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { toolCall: { name: "read", args: { file_path: join(dir, "a.txt") } } }),
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const cli = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "usage", "--session", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: home } })
  const said = cli("--json")
  assert.equal(said.status, 0, said.stderr)
  const u = JSON.parse(said.stdout)
  const work = chats.filter((c) => c.body.tools?.length).length
  // The fake provider reports 10 in and 5 out for every request
  assert.deepEqual([u.requests, u.prompt, u.output], [work, work * 10, work * 5])
  assert.equal(u.costMicroUsd, null, "no money where the provider named none")
  assert.match(cli().stdout, /about/)
})

test("H4-27r: the first message ranks the notes, in the system message, and nothing said later changes it (real DSH)", { timeout: 300_000 }, async () => {
  const home = freshHome()
  process.env.KRIYA_HOME = home
  const dir = folder({ "a.txt": "hello\n" })
  const keep = (content) => confirmMemory(dir, saveMemory({ cwd: dir, content, session: "s0" }).id)
  const LONG = "nothing about the work at hand ".repeat(4)
  // The two that matter are the oldest: by date alone neither fits
  for (const content of [`Zebrastripe totals are whole paise. ${LONG}`, `Quokkaword exports are CSV. ${LONG}`, ...Array.from({ length: 24 }, (_, i) => `House note ${i}: ${LONG}`)]) keep(content)
  saveMemory({ cwd: dir, content: "Zebrastripe rumour from outside", session: "s0", untrusted: true })
  const model = await scriptedModel((body) => (results(body).length ? "Done." : { name: "read", args: { file_path: join(dir, "a.txt") } }))
  const web = await app(model.url, dir, { home })
  try {
    const { sessionId } = await web.call("session/create", { cwd: dir, agentPreset: "kriya-standard" })
    const work = () => model.requests.filter((r) => r.tools?.length)
    await web.say(sessionId, "Fix the zebrastripe totals")
    await web.until(() => work().length >= 2, "no first turn")
    await web.say(sessionId, "Now the quokkaword exports")
    await web.until(() => work().length >= 3, "no second turn")
    const systems = work().map((r) => r.messages.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n"))
    assert.match(systems[0], /Zebrastripe totals are whole paise/)
    assert.doesNotMatch(systems[0], /Quokkaword|rumour/)
    assert.equal(new Set(systems).size, 1, "one system message for the whole session")
  } finally {
    await web.stop()
    await model.close()
  }
})
