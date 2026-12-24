import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"

import { confirmCheck } from "../src/verify.js"
import { app, scriptedModel, textOf } from "./fixtures/hx/app.js"
import { git, put, repo } from "./fixtures/hx/exits.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { kriya } from "./fixtures/hx/spike.js"
import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Wave N5 on the real, pinned DSH with a scripted model: the wiring the unit tests can't show

const ON = { KRIYA_LOOP: "on", KRIYA_LOOP_V2: "on", KRIYA_GATES: "on", KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on", KRIYA_RUN_RECORD: "on" }
const shell = (command) => ({ name: process.platform === "win32" ? "pwsh" : "bash", args: { command, description: "run" } })

/**
 * One message in the real app in `dir`, until the turn is over: Standalone with a model on this machine (which gets the
 * short tool list), or signed in to a Kriya made for the test
 */
async function session(dir, list, { say = "Do the task", work, preset, check, signedIn = false } = {}) {
  const home = freshHome()
  if (check) confirmCheck(dir, check)
  let i = 0
  const next = () => list[Math.min(i++, list.length - 1)]
  let requests, close, args, url
  if (signedIn) {
    const fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], chat: (body) => (body.tools?.length ? ((said) => (typeof said === "string" ? { content: said } : { toolCall: said }))(next()) : { content: "Title" }) })
    assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })).code, 0)
    requests = () => fake.state.requests.filter((r) => r.path === "/chat/completions").map((r) => r.body)
    close = () => fake.close()
    args = ["--kriya-presets"]
  } else {
    const model = await scriptedModel(next)
    requests = () => model.requests
    close = () => model.close()
    url = model.url
  }
  const web = await app(url, dir, { home, env: ON, ...(args && { args }) })
  try {
    const { sessionId } = await web.call("session/create", { cwd: dir, agentPreset: "kriya-standard" })
    for (const command of [work && `/work ${work}`, preset && `/permission ${preset}`].filter(Boolean)) {
      const done = await web.command(sessionId, command)
      assert.equal(done?.result?.kind, "success", `${command}: ${JSON.stringify(done?.result)}`)
    }
    await web.say(sessionId, say)
    await web.until(() => i >= list.length && recordedEvents(home).some((e) => e.kind === "agent:idle"), "the turn didn't reach its last step")
    const file = existsSync(join(home, "progress")) && readdirSync(join(home, "progress"), { recursive: true }).find((f) => String(f).endsWith(`${sessionId}.json`))
    return { exits: file && JSON.parse(readFileSync(join(home, "progress", String(file)), "utf8")).exits, asked: requests().map((r) => textOf(r.messages.at(-1)?.content)), results: requests().flatMap((r) => r.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))).join("\n"), last: requests().map((r) => r.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content)).join("\n")).reduce((a, b) => (b.length > a.length ? b : a), ""), tools: new Set(requests().flatMap((r) => (r.tools ?? []).map((t) => t.function?.name))) }
  } finally {
    await web.stop()
    await close()
  }
}

test("H4-33r: kriya_bisect is in the belt when the request asks which commit, and finds it from the session's sandbox", { timeout: 300_000 }, async () => {
  const dir = repo({ "check.js": 'if (require("./rate.js") !== 18) process.exit(1)\n', "rate.js": "module.exports = 18\n" })
  const good = git(dir, "rev-parse", "HEAD").out
  for (const i of [1, 2, 3, 4]) (put(dir, { [`n${i}.txt`]: "x\n", ...(i === 3 && { "rate.js": "module.exports = 8\n" }) }), git(dir, "add", "-A"), git(dir, "commit", "-qm", i === 3 ? "tune the rate" : `step ${i}`))
  const r = await session(dir, [{ name: "kriya_bisect", args: { command: "node check.js", good } }, "Found it."], { say: "Which commit broke the rate?", check: "node check.js", signedIn: true })
  assert.ok(r.tools.has("kriya_bisect"), [...r.tools].join())
  assert.match(r.results, /First bad commit: [0-9a-f]{10} .*tune the rate/)
})

test("M4-03r: Split: a lost file buys one turn, then the parts give the original tree and branches are made", { timeout: 300_000 }, async () => {
  const dir = repo({ ".kriya/modes/split.md": readFileSync(join(ROOT, "kriya-modes", "split.md"), "utf8"), "a.txt": "one\n", "b.txt": "two\n" })
  put(dir, { "a.txt": "ONE\n", "b.txt": "TWO\n" })
  const block = (body) => `The split.\n\n\`\`\`split HEAD\n${body}\n\`\`\``
  const r = await session(dir, [shell("git diff -U3 HEAD"), block("## first\na.txt"), block("## first\na.txt\n## second\nb.txt")], { work: "split" })
  assert.equal(r.asked.filter((m) => /not in any part: b\.txt/.test(m)).length, 1, r.asked.join("\n---\n"))
  // No check is confirmed, so the branches are there and the parts are said to be unchecked
  assert.equal(r.exits.results[0].state, "not checked", r.exits.results[0].why)
  assert.match(r.exits.results[0].why, /give the original tree.*no check is confirmed/)
  assert.equal(git(dir, "for-each-ref", "--format=%(refname)", "refs/heads/kriya").out.split("\n").length, 2)
  assert.equal(git(dir, "status", "--porcelain").out, "M a.txt\n M b.txt")
})

test("H4-34r: a pass offers the changed-line look once, and its step label gets a finding", { timeout: 300_000 }, async () => {
  const test_ = (n) => `import assert from "node:assert/strict"\nimport { test } from "node:test"\nimport { fee } from "../src/fee.js"\ntest("fee", () => assert.equal(fee(${n}), ${n - 10}))\n`
  const dir = repo({ "package.json": '{"type":"module","scripts":{"test":"node --test"}}', "src/fee.js": "export const fee = (n) => n\n" })
  put(dir, { "src/fee.js": "export function fee(n) {\n  if (n >= 100) return n - 10\n  return n\n}\n", "test/fee.test.js": test_(200) })
  const verify = (step) => ({ name: "kriya_verify", args: { step } })
  const r = await session(dir, [verify("1 the fee"), verify("2 again"), verify("mutants"), "Checked."], { check: "node --test" })
  // The history is sent again with each request: in the last one, three results and one offer
  assert.equal(r.last.match(/with the step "mutants"/g)?.length, 1, r.last)
  assert.match(r.results, /src\/fee\.js:2 `>=` changed to `>`[\s\S]*finding, not a verdict/, r.results)
})

test("F4-07r: the agent's install is held for what comes with it, in the app's own hook", { timeout: 300_000 }, async () => {
  const version = (name, more = {}) => ({ name, version: "1.0.0", license: "MIT", dist: { tarball: `http://127.0.0.1:9/${name}.tgz`, shasum: "a".repeat(40) }, ...more })
  const packages = { "planted-parent": version("planted-parent", { dependencies: { "planted-child": "1.0.0" } }), "planted-child": version("planted-child", { hasInstallScript: true, scripts: { postinstall: "node x.js" } }) }
  const server = createServer((req, res) => {
    const [name, wanted] = decodeURIComponent(req.url).slice(1).split("/")
    const found = packages[name]
    const doc = found && (wanted ? found : { name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": found }, time: { created: "2019-01-01T00:00:00Z", "1.0.0": "2019-01-01T00:00:00Z" } })
    res.writeHead(doc ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(doc ?? {}))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  try {
    const dir = repo({ "package.json": '{"name":"p","version":"1.0.0"}', ".npmrc": `registry=http://127.0.0.1:${server.address().port}/\n` })
    // Full access: no question, and what is unusual comes back under the command's own result
    const r = await session(dir, [shell("npm install planted-parent --package-lock-only --no-audit"), "Done."], { preset: "full-access" })
    assert.match(r.results, /Full access, so nothing was asked[\s\S]*what comes with planted-parent: .*run code on install: planted-child@1\.0\.0/, r.results)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
