import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { safeRealpath } from "../src/skill-switches.js"
import { spikeRun } from "./fixtures/hx/spike.js"

// Harness 4.0 Wave 4 on the real, pinned DSH with a scripted model: the wiring of H4-08, H4-12 and H4-18, and that
// nothing of it is there with their switches off.

const shell = process.platform === "win32" ? "pwsh" : "bash"
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
const scripted = (calls) => (body) => {
  if (!body.tools?.length) return { content: "Title" }
  const next = calls[results(body).length]
  return next ? { toolCall: next } : { content: "Done." }
}
function repo() {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w4-")))
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, stdio: "ignore" })
  git("init", "-q")
  writeFileSync(join(dir, "package.json"), '{"name":"shop","version":"1.0.0"}\n')
  git("add", "-A")
  git("commit", "-qm", "feat: the shop opens")
  return dir
}
/** A registry with nothing in it */
async function registry(t) {
  const seen = []
  const server = createServer((req, res) => (seen.push(req.url), res.writeHead(404, { "content-type": "application/json" }).end('{"error":"Not found"}')))
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => server.close())
  return { url: `http://127.0.0.1:${server.address().port}`, seen }
}
const add = { name: shell, args: { command: "npm install nosuch-kriya-package --fetch-retries=0 --no-audit --no-fund", description: "Add it" } }
const CALLS = [add, { name: "what_changed", args: { since: "1d" } }, { name: "show_it_works", args: { name: "The shop", steps: ['see "Shop"'] } }]
const toolNames = (chats) => (chats.find((c) => c.body.tools?.length).body.tools ?? []).map((t) => t.function?.name ?? t.name)

test("H4-08g, H4-12f, H4-18k: on, the package is stopped before it is installed, the history is read, and no steps run unagreed (real DSH)", { timeout: 300_000 }, async (t) => {
  const { url, seen } = await registry(t)
  const { run, chats } = await spikeRun({ dir: repo(), env: { KRIYA_TOOLCHAIN: "on", KRIYA_DEPLOY: "on", KRIYA_AUTO_CHECK: "on", npm_config_registry: url }, chat: scripted(CALLS) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const [held, changed, shown] = results(chats.findLast((c) => c.body.tools?.length).body)
  assert.match(held, /nosuch-kriya-package: it isn't in the registry/)
  assert.deepEqual(seen.sort(), ["/nosuch-kriya-package", "/nosuch-kriya-package/latest"], "looked up once, and npm never ran")
  assert.match(changed, /feat: the shop opens/)
  assert.match(changed, /not why anything broke/)
  assert.match(shown, /agree/)
})

test("HXT-SIL Wave 4: off, no tool and no check of it is there (real DSH)", { timeout: 300_000 }, async (t) => {
  const { url } = await registry(t)
  const { run, chats } = await spikeRun({ dir: repo(), env: { npm_config_registry: url }, chat: scripted([add]) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  for (const name of ["show_it_works", "what_changed"]) assert.ok(!toolNames(chats).includes(name))
  assert.doesNotMatch(results(chats.findLast((c) => c.body.tools?.length).body)[0], /Kriya looked at/)
})
