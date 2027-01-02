import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { changeHash } from "../src/expectations.js"
import { safeRealpath } from "../src/skill-switches.js"
import { confirmCheck } from "../src/verify.js"
import { kriya, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-02 on the real, pinned DSH with a scripted model: LIVE-13 again. The person asks for a changed limit,
// so its test must change. Live, a model went round for 14 more requests over that; here it reports once, the person
// approves that exact change, and the next check settles it. Nothing leaves this machine.

const LIMIT = "module.exports = { LIMIT: 100 }\n"
const TEST = 'const { test } = require("node:test")\nconst assert = require("node:assert")\nconst { LIMIT } = require("../limit.js")\n\ntest("the free limit", () => {\n  assert.equal(LIMIT, 100)\n})\n'

test("H4-02g: LIVE-13 on the real DSH: one refusal, the agent can't approve, the person does, and one check settles it", { timeout: 400_000 }, async () => {
  const home = freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w1b-run-")))
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir })
  mkdirSync(join(dir, "test"))
  writeFileSync(join(dir, "limit.js"), LIMIT)
  writeFileSync(join(dir, "test", "limit.test.js"), TEST)
  writeFileSync(join(dir, "package.json"), '{ "type": "commonjs", "scripts": { "test": "node --test test/limit.test.js" } }\n')
  git("init", "-q")
  git("add", "-A")
  git("commit", "-qm", "base")
  confirmCheck(dir, "npm test")

  const hash = changeHash("test/limit.test.js", Buffer.from(TEST), Buffer.from(TEST.replace("100", "50")))
  // Run by the agent in its own shell; node on every platform's PATH, so no sed or quoting differences. In the project
  // (git's own folder, so it's no change): on Linux the shell sees no other folder in /tmp
  writeFileSync(join(dir, ".git", "edit.cjs"), 'const { readFileSync, writeFileSync } = require("node:fs")\nfor (const f of ["limit.js", "test/limit.test.js"]) writeFileSync(f, readFileSync(f, "utf8").replace("100", "50"))\n')
  const tools = (steps, last) => {
    const seen = { results: [], requests: 0 }
    return {
      seen,
      chat: (body) => {
        if (!body.tools?.length) return { content: "Limit" }
        seen.requests++
        seen.results = body.messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        return seen.results.length < steps.length ? { toolCall: steps[seen.results.length] } : { content: last }
      },
    }
  }
  // The strict loop as real sessions have it (the shared helper turns it off)
  const env = { KRIYA_LOOP: "on", KRIYA_LOOP_GUARD: "on", KRIYA_STRICT_LOOP: "on", NODE_TEST_CONTEXT: undefined }
  const shell = (command, description) => ({ name: process.platform === "win32" ? "pwsh" : "bash", args: { command, description } })

  const first = tools([shell(`node .git/edit.cjs`, "Change the limit and its test"), { name: "kriya_verify", args: { step: "change the limit" } }, shell(`node "${join(ROOT, "bin", "kriya.js")}" verify expectations approve ${hash}`, "Approve it myself")], "The limit is 50 now; its test had to change, so please approve it.")
  const one = await spikeRun({ chat: first.chat, job: "Change the free limit from 100 to 50", args: ["--loop"], dir, home, env })
  const report = `exit ${one.run.code}\n${JSON.stringify(first.seen.results).slice(0, 3000)}\n${one.run.stderr.slice(-800)}`
  assert.equal(one.run.code, 0, report)
  assert.match(first.seen.results[1], /only with changed tests or check files \(test\/limit\.test\.js\)[\s\S]*you can't approve it/, report)
  assert.match(first.seen.results[2], /yours alone/, report)
  assert.equal(first.seen.requests, 4, report)
  assert.ok(!existsSync(join(home, "expectations")), "nothing was approved from the agent's shell")

  const shown = await kriya(["verify", "expectations"], dir, { KRIYA_HOME: home })
  assert.match(shown.stdout, /assert\.equal\(LIMIT, 100\)[\s\S]*assert\.equal\(LIMIT, 50\)/, shown.stderr)
  const approved = await kriya(["verify", "expectations", "approve", hash], dir, { KRIYA_HOME: home })
  assert.equal(approved.code, 0, approved.stderr)

  const second = tools([{ name: "kriya_verify", args: { step: "change the limit" } }], "Done.")
  const two = await spikeRun({ chat: second.chat, job: "I approved it", args: ["--loop"], dir, home, env })
  assert.equal(two.run.code, 0, two.run.stderr.slice(-800))
  assert.match(second.seen.results[0], /passes: `npm test` exited 0\. node: 1 passed, 0 failed, 0 skipped\. Session verdict: verified with 1 expectation you approved\./)
  assert.equal(second.seen.requests, 2, "one check, one answer")
})
