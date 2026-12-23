import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { answer, checkHandler, handler } from "../plugins/progress/index.js"
import { createLedger } from "../src/egress.js"
import { forPerson, personSteps } from "../src/release.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"

// Harness 4.0 Wave 2A in the Progress tab: the person's steps (H4-09) and what left this computer (H4-07).

function session() {
  const home = freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w2a-pg-")))
  mkdirSync(join(dir, ".git"))
  const folderOf = async (id) => (id === "s1" ? dir : undefined)
  const ran = []
  const tools = { run: async (file, args) => (ran.push([file, ...args].join(" ")), { code: 0, stdout: JSON.stringify({ state: ran.merged ? "MERGED" : "OPEN" }), stderr: "" }) }
  const get = async () => (await answer(handler({ folderOf }), new Request("http://localhost/api/kriya.progress?session=s1"))).json()
  const post = async (body) => {
    const r = await answer(checkHandler({ folderOf, tools }), new Request("http://localhost/api/kriya.progress.check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "s1", ...body }) }))
    return [r.status, await r.json()]
  }
  return { home, dir, get, post, ran }
}

test("H4-09j: the page has the steps with their state; a click looks, and only what was seen is called checked", async () => {
  const { dir, get, post, ran } = session()
  const before = await get()
  assert.ok(!("waiting" in before) && !("sent" in before), "nothing is added without steps or a record")
  forPerson(dir, "gh pr merge 12 --squash", "merges a pull request")
  forPerson(dir, "netlify env:set KEY hunter2", "sets a hosted secret")
  let { waiting } = await get()
  assert.equal(waiting.text, "waiting for you: 2 of 2")
  assert.deepEqual(waiting.steps.map((s) => [s.command.split(" ")[0], s.state, s.label]), [["gh", "open", "waiting for you"], ["netlify", "open", "waiting for you"]])
  assert.ok(waiting.steps[0].before && waiting.steps[0].after && waiting.steps[0].why)
  assert.doesNotMatch(JSON.stringify(waiting), /hunter2/)
  const [merge, secret] = waiting.steps

  assert.deepEqual((await post({ done: merge.id }))[0], 400, "still open on GitHub: a click doesn't make it done")
  assert.equal((await post({ done: secret.id }))[0], 200)
  waiting = (await get()).waiting
  assert.deepEqual(waiting.steps.map((s) => s.label), ["waiting for you", "you said it's done"])
  assert.equal(waiting.text, "waiting for you: 1 of 2")

  ran.merged = true
  assert.equal((await post({ look: true }))[0], 200)
  assert.deepEqual((await get()).waiting.steps.map((s) => s.label), ["done, checked", "you said it's done"])
  assert.ok(ran.every((c) => c.startsWith("gh pr view 12")), ran.join("\n"))
  assert.equal((await post({ drop: secret.id }))[0], 200)
  assert.equal(personSteps(dir).length, 1)
  assert.equal((await post({ done: "no-such-step" }))[0], 400)
})

test("H4-07s: the page says which files went where, by name and hash, and what that doesn't cover", async () => {
  const { home, dir, get } = session()
  writeFileSync(join(dir, "a.js"), "export const somethingLongEnough = 1\n")
  const ledger = createLedger({ home, env: { KRIYA_OWN_MODELS: '[{"id":"own-1","name":"OpenRouter · big"}]' }, headerOf: () => ({ cwd: dir }) })
  ledger.request({ sessionId: "s1", model: "own-1", messages: [{ role: "user", content: [{ type: "text", text: "export const somethingLongEnough = 1" }] }] })
  const { sent } = await get()
  assert.deepEqual(sent.places.map((p) => [p.to, p.count, p.files.map((f) => f.path)]), [["OpenRouter · big", 1, ["a.js"]]])
  assert.match(sent.places[0].files[0].sha256, /^[0-9a-f]{64}$/)
  assert.match(sent.note, /doesn't cover what a command/)
  assert.doesNotMatch(JSON.stringify(sent), /somethingLongEnough/)
})
