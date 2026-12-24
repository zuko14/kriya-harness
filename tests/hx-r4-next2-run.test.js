import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { safeRealpath } from "../src/skill-switches.js"
import { confirmCheck } from "../src/verify.js"
import { app, compacting, results, scriptedModel, textOf } from "./fixtures/hx/app.js"
import { filesContaining } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Wave N2 on the real, pinned DSH in Kriya's own app with a scripted model: what each request of a
// five-step plan carries (H4-22), a file printed, edited and read again (H4-23), and what a compaction leaves
// (H4-24). Nothing leaves this machine.

const POSIX = { timeout: 300_000, skip: process.platform === "win32" && "the scripted commands are for bash" }
const ENV = { KRIYA_CONTEXT_ENGINE: "on", KRIYA_LOOP: "on" }
const SUMMARY = "## Primary Request and Intent\n- the work\n\n## Current Work\n- some of it"
const snapshots = (body) => body.messages.filter((m) => m.role === "user").map((m) => textOf(m.content)).filter((t) => t.startsWith("Current runtime context."))

function repo(files) {
  const home = freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-n2-")))
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" })
  git("init", "-q")
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["commit.gpgsign", "false"]]) git("config", k, v)
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  git("add", "-A")
  git("commit", "-qm", "start")
  return { home, dir }
}

/** A builder's or a reviewer's own request, not the session's */
const helper = (body) => body.messages.some((m) => m.role === "user" && textOf(m.content).startsWith("You are "))
/** What a helper says: a builder writes its step's file first, a reviewer has nothing to add */
function help(body) {
  const n = /Your step: (\d)/.exec(body.messages.map((m) => textOf(m.content)).join("\n"))?.[1]
  if (!n) return "No findings."
  return results(body).length ? `Wrote part ${n}.` : shell(`echo 'export const p = ${n}' > p${n}.js`)
}

/** The app with a model that works through `steps` for the message under way, then answers */
async function driven({ home, dir }) {
  let steps = []
  const model = await scriptedModel((body) => (compacting(body) ? SUMMARY : helper(body) ? help(body) : (steps.shift() ?? "Done.")))
  let web = await app(model.url, dir, { home, env: ENV })
  const { sessionId } = await web.call("session/create", { cwd: dir, agentPreset: "kriya-standard" })
  return {
    sessionId,
    /** One message of the person's, and the requests it made */
    async turn(text, ...calls) {
      steps = [...calls]
      const from = model.requests.length
      await web.say(sessionId, text)
      const made = () => model.requests.slice(from).filter((b) => b.tools?.length && !compacting(b) && !helper(b))
      await web.until(() => made().length > calls.length, `"${text}" made ${made().length} of ${calls.length + 1} requests`)
      return made()
    },
    command: async (line) => web.until(async () => (await web.command(sessionId, line))?.result?.kind === "success", line, 10),
    async restart() {
      await web.stop()
      web = await app(model.url, dir, { home, env: ENV })
    },
    async stop() {
      await web.stop()
      await model.close()
    },
  }
}

const shell = (command) => ({ name: "bash", args: { command, description: "Run it" } })

test("H4-22r: a five-step plan sends its unchanged long texts once; a compaction, /clear and a restart bring them back whole (real DSH)", POSIX, async () => {
  const at = repo({ "package.json": JSON.stringify({ scripts: { test: "node -e 0" } }), "a.js": "export const a = 1\n" })
  confirmCheck(at.dir, "npm test")
  const rules = Array.from({ length: 10 }, (_, i) => `You must not change the public name number ${i + 1} of module ${i + 1}, ${"whatever else moves, ".repeat(6)}or who asks.`)
  const s = await driven(at)
  try {
    const plan = { name: "kriya_plan", args: { goal: "Five parts", steps: [1, 2, 3, 4, 5].map((n) => ({ title: `Part ${n}`, done_when: `p${n}.js is there`, files: [`p${n}.js`] })) } }
    const work = [1, 2, 3, 4, 5].map((step) => ({ name: "kriya_step", args: { step } }))
    const requests = await s.turn(`Do the five parts.\n${rules.join("\n")}`, plan, ...work)
    const sent = snapshots(requests.at(-1))
    const told = `${sent.map((t) => t.length)}\n${sent.at(-1)}\n${results(requests.at(-1)).join("\n---\n").slice(0, 3000)}`
    const whole = (text) => rules.every((r) => text.includes(r))
    assert.ok(whole(sent[0]), told)
    assert.ok(sent.length >= 6, `a snapshot for the plan and for each step: ${told}`)
    for (const text of sent.slice(1)) {
      assert.ok(!whole(text), told)
      assert.match(text, /The text that begins "[^"\n]+": unchanged; the text under this name in the snapshot before this one still holds/, told)
    }
    assert.equal(requests.at(-1).messages.filter((m) => whole(textOf(m.content))).length, 2, "the person's message and the first snapshot still hold them, whole")
    console.log(`H4-22r characters by snapshot ${JSON.stringify(sent.map((t) => t.length))}`)

    const next = async (what) => {
      const [body] = await s.turn(`${what} next.`)
      const last = snapshots(body).at(-1)
      assert.ok(last && whole(last), `after ${what}: ${last}`)
      assert.doesNotMatch(last, /unchanged; the text under this name/, `after ${what}`)
    }
    await s.command("/compact")
    await next("a compaction")
    await s.command("/clear")
    await next("/clear")
    // DSH compares the resumed session's snapshot with the last one it kept: the same bytes are not sent again
    await s.restart()
    const [resumed] = await s.turn("A restart next.")
    assert.ok(snapshots(resumed).some(whole), "after a restart")
    assert.doesNotMatch(snapshots(resumed).at(-1), /unchanged; the text under this name/, "after a restart")
  } finally {
    await s.stop()
  }
})

test("H4-23r: a file printed in the shell, edited, and read again gives the new text; long output is cut, its log has no secret (real DSH)", POSIX, async () => {
  const secret = "sk_test_FAKE_abc123DEF456"
  const long = Array.from({ length: 900 }, (_, i) => `line ${i + 1} of the notes`).join("\n")
  const at = repo({ ".env": `STRIPE_SECRET_KEY=${secret}\n`, "notes.txt": `${long}\n`, "noisy.js": `for (let i = 0; i < 900; i++) console.log(i === 450 ? "error: planted in the middle ${secret}" : "row " + i + " of the output")\n` })
  const s = await driven(at)
  try {
    const read = { name: "read", args: { file_path: "notes.txt", offset: 1, limit: 5 } }
    const requests = await s.turn("Read the notes.", shell("cat notes.txt"), shell("sed -i.bak '3s/.*/THE NEW LINE/' notes.txt && rm notes.txt.bak"), read, shell("node noisy.js"))
    const [printed, , again, noisy] = results(requests.at(-1))
    assert.ok(printed.length < long.length, `${printed.length} of ${long.length}`)
    assert.match(printed, /line 1 of the notes/)
    assert.match(again, /THE NEW LINE/, again)
    assert.match(noisy, /error: planted in the middle/, noisy)
    assert.doesNotMatch(noisy, new RegExp(secret))
    const log = /(\S*[\\/]out[\\/]\S+\.log)/.exec(noisy)?.[1]
    assert.ok(log, noisy)
    const saved = readFileSync(log.replace(/^~/, at.home), "utf8")
    assert.match(saved, /row 449[\s\S]*error: planted in the middle[\s\S]*row 899/)
    assert.doesNotMatch(saved, new RegExp(secret))
    assert.deepEqual(filesContaining(join(at.home, "out"), secret), [])
    console.log(`H4-23r cat ${long.length + 1} -> ${printed.length}; noisy ${saved.length} -> ${noisy.length}`)
  } finally {
    await s.stop()
  }
})

test("H4-24r: a check fails, the session is condensed: the next request names the test and its assertion; once it passes, it doesn't (real DSH)", POSIX, async () => {
  const at = repo({
    "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }),
    "sum.js": "export const sum = (a, b) => a - b\n",
    "sum.test.js": 'import assert from "node:assert/strict"\nimport { test } from "node:test"\nimport { sum } from "./sum.js"\n\ntest("adds two numbers", () => {\n  assert.equal(sum(1, 2), 3)\n})\n',
  })
  confirmCheck(at.dir, "npm test")
  const s = await driven(at)
  try {
    const verify = { name: "kriya_verify", args: { step: "1 sum" } }
    await s.turn("Fix sum.", shell("echo '// started' >> sum.js"), verify)
    await s.command("/compact")
    const [after] = await s.turn("Go on.")
    const failed = snapshots(after).at(-1)
    assert.match(failed, /adds two numbers/, failed)
    assert.match(failed, /-1 !== 3|Expected values to be strictly equal/, failed)
    assert.match(failed, /sum\.test\.js:6/, failed)
    assert.match(failed, /sum\.js \+1 −0/, failed)
    await s.turn("Now fix it.", shell("echo 'export const sum = (a, b) => a + b' > sum.js"), verify)
    await s.command("/compact")
    const [passed] = await s.turn("And now?")
    assert.doesNotMatch(snapshots(passed).at(-1), /adds two numbers/)
    assert.match(snapshots(passed).at(-1), /Last failing check: none\./)
  } finally {
    await s.stop()
  }
})
