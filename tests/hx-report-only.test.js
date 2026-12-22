import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { NO_SANDBOX, NO_WIDER, REPORT_ONLY_NOTE, reportOnly } from "../src/report-only.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"

// HXR-123d (owner, 2026-12-22): Review, Security and Investigate (and Design, Learn) can't change files through
// the shell, nor can a helper they start.

/** The two DSH services the rule stands on, small enough to see what it asks them */
function stage({ sandboxed = true, promised = () => true } = {}) {
  const lead = { id: "lead", session: { id: "lead", header: {} } }
  const child = { id: "child", session: { id: "child", header: { origin: "subagent", parentSession: "lead" } } }
  const listeners = {}
  const policy = { resolve: ({ session, mode } = {}) => ({ mode: mode ?? "danger-full-access", session: session?.id }) }
  const undo = []
  const ctx = {
    shell: sandboxed ? { sandboxMode: "workspace-write" } : {},
    get: (name) => ({ sandboxPolicy: policy, agents: { get: (id) => ({ lead, child })[id] } })[name],
    on: (name, listener) => (listeners[name] = listener),
    effect: (start) => undo.push(start()),
  }
  reportOnly(ctx, promised)
  const mode = (name, agent, inner) => listeners["tools/execute"]({ name, agent }, async () => (await 0, inner ? inner() : policy.resolve({ session: agent?.session }).mode))
  const gate = (exec) => listeners["tools/pre-execute"](exec, () => "asked the others")
  return { lead, child, policy, mode, gate, undo }
}

test("HXS-RO-01: a command or a file write runs read-only for the lead and its helpers, even in full access; nothing else is touched", async () => {
  const { lead, child, policy, mode, undo } = stage({ promised: (agent) => agent.id === "lead" })
  for (const agent of [lead, child]) for (const name of ["bash", "pwsh", "run_code", "terminal_send", "write", "edit"]) assert.equal(await mode(name, agent), "read-only", `${name} by ${agent.id}`)
  for (const name of ["browser_click", "rea_call", "kriya_verify", "read"]) assert.equal(await mode(name, lead), "danger-full-access", name)
  assert.equal(await mode("run_code", lead, () => mode("browser_click", lead)), "danger-full-access", "a tool inside a code run has its own answer")
  assert.equal(policy.resolve({ session: lead.session }).mode, "danger-full-access", "the session's own policy stays")
  const [parallel, held] = await Promise.all([mode("browser_click", lead), mode("bash", lead)])
  assert.deepEqual([parallel, held], ["danger-full-access", "read-only"], "two calls at once don't mix")
  undo.forEach((f) => f())
  assert.equal(await mode("bash", lead), "danger-full-access")
})

test("HXS-RO-02: other modes keep their rights; asking for wider access is refused, and so is a shell nothing can hold", async () => {
  const free = stage({ promised: () => false })
  assert.equal(await free.mode("bash", free.lead), "danger-full-access")
  assert.equal(free.gate({ name: "bash", agent: free.lead, arguments: { sandbox_permissions: "danger-full-access" } }), "asked the others")
  const { gate, lead } = stage()
  assert.equal(gate({ name: "bash", agent: lead, arguments: { command: "ls" } }), "asked the others")
  assert.deepEqual(gate({ name: "bash", agent: lead, arguments: { command: "x", sandbox_permissions: "workspace-write" } }), { kind: "deny", reason: NO_WIDER })
  const bare = stage({ sandboxed: false })
  assert.deepEqual(bare.gate({ name: "bash", agent: bare.lead, arguments: {} }), { kind: "deny", reason: NO_SANDBOX })
  assert.equal(bare.gate({ name: "read", agent: bare.lead, arguments: {} }), "asked the others")
})

const SHELL_TOOL = process.platform === "win32" ? "pwsh" : "bash"
const run = (work, command, more = {}) => {
  const dir = folder({ "a.txt": "one\n" })
  let n = 0
  const calls = [{ name: SHELL_TOOL, args: { command, description: "Try", ...more } }]
  return spikeRun({ dir, job: "Look at a.txt", args: ["--work", work], env: { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }, chat: (body) => (!body.tools?.length ? { content: "Title" } : n < calls.length ? { toolCall: calls[n++] } : { content: "Done." }) })
}
const results = ({ chats }) => chats.at(-1).body.messages.filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content))

test("HXS-RO-03: on the real DSH, the shell of Review, Security and Investigate reads and can't write, also when Kriya was started with full access", { timeout: 300_000 }, async () => {
  // The write is Node's own, so the same line runs in bash and in PowerShell
  const command = `node -e "const fs=require('fs');console.log('read',fs.readFileSync('a.txt','utf8').trim());fs.writeFileSync('b.txt','x');fs.appendFileSync('a.txt','two')"`
  for (const [work, mode] of [["review", "auto"], ["security", "auto"], ["investigate", "auto"], ["security", "full"]]) {
    const dir = folder({ "a.txt": "one\n" })
    let n = 0
    const r = await spikeRun({ dir, job: "Look at a.txt", mode, args: ["--work", work], env: { KRIYA_WORK_MODES: "on", KRIYA_MODES3: "on" }, chat: (body) => (!body.tools?.length ? { content: "Title" } : n++ ? { content: "Done." } : { toolCall: { name: SHELL_TOOL, args: { command, description: "Try" } } }) })
    assert.equal(r.run.code, 0, r.run.stderr.slice(-600))
    const [answer] = results(r)
    assert.match(answer, /read one/, `${work}: ${answer}`)
    assert.match(answer, /EPERM|EROFS|EACCES|not permitted|denied/i, `${work}: ${answer}`)
    assert.doesNotMatch(answer, /escalation available/, "no offer this mode would refuse")
    assert.deepEqual(readdirSync(dir).filter((f) => !f.startsWith(".")), ["a.txt"], work)
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "one\n", work)
    assert.ok(JSON.stringify(r.chats.at(-1).body.messages).includes(JSON.stringify(REPORT_ONLY_NOTE).slice(1, 60)), "the agent is told")
  }
})

test("HXS-RO-04: on the real DSH, a building mode still writes through the shell, and wider access is refused in Review", { timeout: 300_000 }, async () => {
  const built = await run("quick", `node -e "require('fs').writeFileSync('b.txt','x')"`)
  assert.ok(existsSync(join(built.dir, "b.txt")), results(built).join("\n"))
  assert.ok(!JSON.stringify(built.chats.at(-1).body.messages).includes(REPORT_ONLY_NOTE.slice(0, 60)))
  const wider = await run("review", `node -e "require('fs').writeFileSync('b.txt','x')"`, { sandbox_permissions: "danger-full-access", justification: "Need to write" })
  assert.equal(existsSync(join(wider.dir, "b.txt")), false)
  assert.match(results(wider)[0], /never get wider access/)
})
