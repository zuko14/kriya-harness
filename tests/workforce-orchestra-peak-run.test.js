import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { confirmCheck } from "../src/verify.js"
import { startFakeKriya } from "./fake-kriya.js"
import { freshHome, ROOT } from "./helpers.js"

// The frontier-head, cheap-worker upgrades end to end on the real, pinned DSH
// (headless `kriya run`), scripted model, fake Kriya offering head escalation
// and worker budget, cartridges from this package (Kriya serves none here, as
// in Standalone Mode): the head is told how to lead, plans with a blueprint, a
// security step escalates after one worker attempt (its cartridge's
// escalateAfter), every attempt's prompt starts with the one before it (the
// cached prefix) and carries the ledger of earlier attempts; the critic reads
// the change as a redacted diff. Nothing leaves this machine.

function kriya(args, cwd) {
  return new Promise((done) => {
    const off = { KRIYA_LOOP_GUARD: "off", KRIYA_STRICT_LOOP: "off", KRIYA_DEFENSIVE: "off", KRIYA_RECON: "off", KRIYA_JIT_TOOLS: "off", KRIYA_ROUTER: "off", KRIYA_LOOP: "off", KRIYA_LOOP_V2: "off", KRIYA_BUDGET: "off", KRIYA_ANCHOR: "off", KRIYA_BROWSER: "off", KRIYA_CARTRIDGES: "off", KRIYA_ORCHESTRA: "off", KRIYA_GATES: "off", KRIYA_CRITIC: "off", KRIYA_CREW: "off" }
    const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, env: { ...process.env, ...off } })
    let stderr = ""
    child.stderr.on("data", (d) => (stderr += d))
    const timer = setTimeout(() => child.kill("SIGKILL"), 150_000)
    child.on("exit", (code) => {
      clearTimeout(timer)
      done({ code, stderr })
    })
  })
}
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
const names = (body) => body.tools.map((t) => t.function?.name ?? t.name)
const system = (body) => body.messages.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n")
const toolSchema = (body, name) => JSON.stringify(body.tools.find((t) => (t.function?.name ?? t.name) === name) ?? {})

function repo(check) {
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-peak-run-")))
  writeFileSync(join(dir, "check.js"), check)
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "commonjs", scripts: { test: "node check.js" } }))
  const git = (...a) => execFileSync("git", a, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "P", GIT_AUTHOR_EMAIL: "p@x", GIT_COMMITTER_NAME: "P", GIT_COMMITTER_EMAIL: "p@x" } })
  git("init", "-q", "-b", "main")
  writeFileSync(join(dir, ".gitignore"), ".runs\n")
  git("add", "-A")
  git("commit", "-q", "-m", "base")
  confirmCheck(dir, "npm test")
  return dir
}

const BLUEPRINT = { approach: "Check the session's tenant before reading an order.", symbols: ["orders.js: readOrder"], edge_cases: ["another tenant's id", "no session"], verify: "The check passes." }

test("WT-ORC-RUN-03: the lead's guidance, a blueprint in the plan, cartridge escalation, a byte-stable prefix and the attempts ledger (real DSH)", { timeout: 300_000 }, async () => {
  // Fails on its first two runs with different output, then passes
  const dir = repo('const fs = require("node:fs")\nconst n = Number(fs.existsSync(".runs") ? fs.readFileSync(".runs", "utf8") : 0) + 1\nfs.writeFileSync(".runs", String(n))\nif (n < 3) { console.error("AssertionError: tenant leak " + n + "\\n  at orders.js:" + n); process.exit(1) }\nconsole.log("ok")\n')
  const seen = { head: [], builders: [], prompts: [] }
  const fake = await startFakeKriya({
    approveAfter: 0,
    orchestra: { head: "escalation", worker: "budget" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      const first = textOf(body.messages.find((m) => m.role === "user")?.content)
      const results = body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
      if (/Do only this step, then stop\./.test(first)) {
        if (!results.length) {
          seen.builders.push({ model: body.model, system: system(body) })
          seen.prompts.push(first)
          return { toolCall: { name: "bash", args: { command: `echo "// attempt ${seen.builders.length}" >> orders.js`, description: "Edit orders.js" } } }
        }
        return { content: "Built the step." }
      }
      seen.head.push({ model: body.model, system: system(body), plan: toolSchema(body, "kriya_plan") })
      if (results.length === 0) return { toolCall: { name: "kriya_plan", args: { goal: "Close the tenant leak", steps: [{ title: "Tenant check on orders", done_when: "npm test exits 0", files: ["orders.js"], role: "security", blueprint: BLUEPRINT }] } } }
      if (results.length === 1) return { toolCall: { name: "kriya_step", args: { step: 1 } } }
      return { content: "Done." }
    },
  })
  try {
    assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)).code, 0)
    const run = await kriya(["run", "--loop", "--loop-guard", "--orchestra", "--cartridges", "Close the tenant leak"], dir)
    const report = JSON.stringify({ exit: run.code, head: seen.head.map((h) => h.model), builders: seen.builders.map((b) => b.model), stderr: run.stderr.slice(-1500) }, null, 1)
    assert.equal(run.code, 0, report)
    // The lead is told how to lead; its builders are not
    assert.match(seen.head[0].system, /You are the lead of an orchestrated session/, report)
    assert.ok(seen.builders.every((b) => !b.system.includes("You are the lead of an orchestrated session")), report)
    assert.match(seen.head[0].plan, /"blueprint"/, "kriya_plan offers a blueprint")
    // Security's cartridge escalates after one worker attempt
    assert.deepEqual(seen.builders.map((b) => b.model), ["budget", "escalation", "escalation"], report)
    // The bundled security cartridge, the root-cause protocol and the blueprint reach the builder
    assert.match(seen.prompts[0], /^Your role for this step: Security engineer\./)
    assert.match(seen.prompts[0], /## Root cause first \(every step\)/)
    assert.match(seen.prompts[0], /The lead's blueprint for this step[^\n]*\n- Approach: Check the session's tenant before reading an order\./)
    // [1]–[4] are byte-stable: every later attempt's prompt starts with the first one
    for (const p of seen.prompts.slice(1)) assert.ok(p.startsWith(seen.prompts[0]), "the cached prefix must hold")
    assert.match(seen.prompts[1], /- Attempt 1 \(worker\): assertion; signature [0-9a-f]{8}\./)
    assert.match(seen.prompts[2], /- Attempt 1 \(worker\)[^\n]*\n- Attempt 2 \(head\): assertion/)
  } finally {
    await fake.close()
  }
})

test("WT-CRI-RUN-03: the critic reads the step's change as a diff, with the secret replaced by its hash (real DSH)", { timeout: 300_000 }, async () => {
  const dir = repo('console.log("ok")\n')
  const key = `sk-ant-${"q".repeat(40)}`
  const seen = { critic: [] }
  const fake = await startFakeKriya({
    approveAfter: 0,
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      const first = textOf(body.messages.find((m) => m.role === "user")?.content)
      const done = body.messages.filter((m) => m.role === "tool").length
      if (first.startsWith("You are reviewing one finished step")) {
        seen.critic.push(first)
        return { content: JSON.stringify({ defects: [] }) }
      }
      if (/Do only this step, then stop\./.test(first)) {
        if (done) return { content: "Built." }
        return { toolCall: { name: "bash", args: { command: `printf 'export const apiKey = "${key}"\\nexport const greet = (n) => "hello " + n\\n' > config.js`, description: "Write config.js" } } }
      }
      if (done === 0) return { toolCall: { name: "kriya_plan", args: { goal: "Greeting", steps: [{ title: "Greeting module", done_when: "config.js exports greet" }] } } }
      if (done === 1) return { toolCall: { name: "kriya_step", args: { step: 1 } } }
      return { content: "Done." }
    },
  })
  try {
    assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"], ROOT)).code, 0)
    const run = await kriya(["run", "--loop", "--loop-guard", "--critic", "Write the greeting"], dir)
    const report = `exit ${run.code}\n${run.stderr.slice(-1500)}`
    assert.equal(run.code, 0, report)
    assert.equal(seen.critic.length, 1, report)
    const prompt = seen.critic[0]
    assert.match(prompt, /```diff\n/, prompt)
    assert.match(prompt, /\+export const greet = \(n\) => "hello " \+ n/, prompt)
    assert.ok(!prompt.includes(key), "the key itself never reaches the critic")
    assert.match(prompt, /\[redacted sha256:[0-9a-f]{10}\]/, prompt)
    assert.match(prompt, /no-silent-failure:/)
  } finally {
    await fake.close()
  }
})
