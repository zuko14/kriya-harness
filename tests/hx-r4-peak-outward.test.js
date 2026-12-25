import assert from "node:assert/strict"
import { test } from "node:test"

import { apply as deploy, personsOnlyGuard } from "../plugins/deploy/index.js"
import { DECLINED, HELPER, outwardGuard, sendsOut } from "../src/outward.js"
import { personsOnly, personSteps } from "../src/release.js"
import { projectRoot } from "../src/skill-switches.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Peak Alignment, HXR-225 (HXD-41): what is refused whatever the person answers isn't asked about first, and
// everything else is asked about exactly as before.

const lead = { id: "lead", session: { id: "lead", header: {} } }
const helper = { id: "h", session: { id: "h", header: { origin: "subagent", parentSession: "lead" } } }
async function call({ agent = lead, command, name = "bash", field = "command", policy = "ask", answer = "allowed-once", deployOn = true }) {
  const asked = []
  const steps = []
  const guard = personsOnlyGuard((one) => steps.push(one))
  const approval = { effectivePolicy: (s) => (s.id === "lead" ? policy : "never"), request: async (r) => (asked.push(r.reason), answer) }
  const hook = outwardGuard({ approval: () => approval, agents: () => ({ get: (id) => ({ lead })[id] }), refused: (exec) => (deployOn ? guard(exec) : undefined) })
  const exec = { name, agent, arguments: { [field]: command } }
  // After the listeners DSH asks the guards; a denial here never reaches them
  const got = await hook(exec, () => (deployOn && guard(exec) ? "refused by the guard" : "ran"))
  return { got, asked: asked.length, steps }
}
const PERSONS = ["gh pr merge 3 --squash", "git push origin main", "git push --force", "gh secret set API_KEY", "git add . && git push origin main"]
const OTHERS = ["git push -u origin kriya/x", "gh pr create --draft --title a", "gh issue close 2", "gh api -X DELETE repos/a/b"]

test("PEAK-30: a person-only command is refused with the guard's words and written down once, with no question first", async () => {
  for (const command of PERSONS) {
    assert.ok(sendsOut(command) && personsOnly(command), command)
    for (const agent of [lead, helper]) {
      const r = await call({ command, agent })
      assert.deepEqual([r.got.kind, r.asked, r.steps.length], ["deny", 0, 1], command)
      assert.match(r.got.reason, /Kriya never runs this: it .* written down for them/)
    }
  }
})

test("PEAK-34: a push to main is the person's however the line goes on, and only when it is what is pushed", () => {
  for (const command of ["git push origin main", "git push origin main; echo ok", "git push origin main&&ls", "git push origin 'main'", 'git push origin "main"', "git push origin HEAD:main | cat", "git push 2>&1 origin main", "(git push origin master)", "git push origin main:main"]) assert.match(personsOnly(command) ?? "", /merges or rewrites/, command)
  for (const command of ["git push origin main-menu", "git push origin kriya/main", "git push origin main/x", "git push -u origin kriya/x && gh pr create --base main --draft", "git push -u origin kriya/x; git log main..HEAD", "git push -u origin kriya/x\ngit checkout main"]) assert.equal(personsOnly(command), undefined, command)
})

test("PEAK-31: every other way out is asked about as before, and with that guard off so are the person's own", async () => {
  for (const command of OTHERS) {
    assert.deepEqual(await call({ command }), { got: "ran", asked: 1, steps: [] }, command)
    assert.deepEqual((await call({ command, answer: "rejected" })).got, { kind: "deny", reason: DECLINED }, command)
    assert.deepEqual((await call({ command, agent: helper })).got, { kind: "deny", reason: HELPER }, command)
  }
  for (const command of [...PERSONS, ...OTHERS]) {
    assert.deepEqual(await call({ command, deployOn: false }), { got: "ran", asked: 1, steps: [] }, command)
    assert.deepEqual((await call({ command, deployOn: false, answer: "rejected" })).got, { kind: "deny", reason: DECLINED }, command)
  }
  // DSH's own terminal isn't one the guard reads: asked, as before
  assert.deepEqual(await call({ command: "gh pr merge 3", name: "terminal_send", field: "text" }), { got: "ran", asked: 1, steps: [] })
  // Where the person chose not to be asked, the guard itself refuses, as before
  assert.deepEqual(await call({ command: "gh pr merge 3", policy: "never" }), { got: "refused by the guard", asked: 0, steps: ["gh pr merge 3"] })
})

test("PEAK-32: the service is the guard's own answer, there exactly while the plugin that refuses is", () => {
  freshHome()
  const provided = {}
  const guards = []
  const ctx = new Proxy({ provide: (name, value) => void (provided[name] = value), tools: { register: () => () => {}, guard: (g) => void guards.push(g), schemas: () => [] }, on: () => () => {}, get: () => undefined, effect: () => {}, inject: () => {}, logger: () => ({ warn: () => {} }), systemPrompt: { section: () => () => {} } }, { get: (t, k) => t[k] })
  deploy(ctx)
  const dir = folder()
  const exec = (command) => ({ name: "bash", arguments: { command }, agent: { session: { id: "s", header: { cwd: dir } } } })
  const { refuse, is } = provided.kriyaPersonsOnly
  assert.ok(guards.includes(refuse), "one function answers in both places")
  for (const command of ["npm test", "git push origin main", "git push -u origin kriya/x"]) assert.equal(is(exec(command)), personsOnly(command) !== undefined, command)
  assert.deepEqual(personSteps(projectRoot(dir)), [], "looking writes nothing down")
  refuse(exec("git push origin main"))
  assert.deepEqual(personSteps(projectRoot(dir)).map((s) => s.command), ["git push origin main"])
})

test("PEAK-33: on the real DSH in Ask mode: with deploy a push to main is refused unasked and becomes a step; without it the person is asked", { timeout: 300_000 }, async () => {
  const shell = process.platform === "win32" ? "pwsh" : "bash"
  // Its second half shows whether it ran; there is no remote, so nothing is sent anywhere
  const push = { toolCall: { name: shell, args: { command: "git push origin main; echo kriya-ran", description: "Push" } } }
  const run = async (args, answer) => {
    const dir = folder()
    let n = 0
    const r = await spikeRun({ dir, mode: "ask", answer, job: "Ship it", args: ["--repo-tools", ...args], chat: (body) => (!body.tools?.length ? { content: "Title" } : n++ ? { content: "Done." } : push) })
    process.env.KRIYA_HOME = r.home
    return { asked: r.asked.length, said: r.chats.flatMap((c) => c.body.messages).filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content)).join("\n"), steps: personSteps(projectRoot(dir)).map((s) => s.command), err: r.run.stderr.slice(-600) }
  }
  const [on, off, no] = [await run(["--deploy"], "approved"), await run([], "approved"), await run([], "declined")]
  assert.deepEqual([on.asked, on.steps.length], [0, 1], on.said + on.err)
  assert.match(on.said, /Kriya never runs this: it merges/)
  assert.doesNotMatch(on.said, /kriya-ran/)
  assert.deepEqual([off.asked, off.steps], [1, []], off.said + off.err)
  assert.match(off.said, /kriya-ran/)
  assert.equal(no.asked, 1)
  assert.doesNotMatch(no.said, /kriya-ran/)
})
