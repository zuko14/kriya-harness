import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { taskStream } from "../src/activity-ledger.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { resolveBudget, saveBudget, PRESETS } from "../src/budget-settings.js"
import { setDailyCap, ownFile } from "../src/own-models.js"
import { dailyCap, spendGuard } from "../src/spend.js"
import { projectKey } from "../src/runrecord.js"
import { confirmCheck, currentVerdict, readProgress, verifyStep, writeProgress } from "../src/verify.js"
import { milestonesFile, saveMilestones, updateMilestones, readMilestones } from "../src/milestones.js"
import { coordinator } from "../src/campaign-fence.js"
import { campaignCommand } from "../src/campaign-cli.js"
import { createCampaign, listCampaigns, readCampaign, removeCampaign } from "../src/campaigns.js"
import { addProject } from "../src/video-store.js"
import { deliveryActions } from "../src/video-delivery.js"

function fixture(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "audit-")))
  const home = join(dir, "home"), cwd = join(dir, "project")
  const prior = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  t.after(() => {
    if (prior === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = prior
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  fs.mkdirSync(home, { mode: 0o700 })
  fs.mkdirSync(cwd)
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { cwd, stdio: "pipe" })
  git("init", "-q")
  return { home, cwd, dir, git }
}

test("HXR-496 session-local outage survives restart, explicit owner retry only", async t => {
  const { home } = fixture(t)
  let calls = 0
  const open = () => startGatewayProxy({ replayContext: { home, task: "host" }, target: "https://example.invalid",
    fetchImpl: async (_, init) => {
      assert.equal(new Headers(init.headers).has("x-kriya-task"), false)
      return new Response("{}", { status: ++calls === 1 ? 429 : 200 })
    } })
  let relay = await open()
  t.after(() => relay.close())
  async function send(id) {
    const stream = taskStream(id, async function* () {
      const response = await fetch(relay.url + "/api/harness/v1/chat/completions", { method: "POST", body: '{"tools":[]}' })
      yield [response.status, await response.text()]
    })
    return (await stream.next()).value
  }
  const [status, reason] = await send("first")
  assert.equal(status, 400)
  assert.match(reason, /kriya outage list/)
  assert.equal((await send("second"))[0], 200)
  await relay.close()
  relay = await open()
  assert.equal((await send("first"))[0], 400)
  assert.equal(calls, 2)
  const cli = (shell, ...args) => spawnSync(process.execPath, ["bin/kriya.js", "outage", ...args],
    { encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: shell } })
  const [{ id, revision }] = JSON.parse(cli("0", "list").stdout)
  assert.ok(reason.includes(id))
  assert.equal(cli("1", "retry", id, revision, "--reconciled").status, 1)
  assert.equal(cli("0", "retry", id, revision).status, 1)
  assert.equal(cli("0", "retry", id, "0".repeat(64), "--reconciled").status, 1)
  assert.equal(cli("0", "wait", id, revision).status, 0)
  assert.equal((await send("first"))[0], 400)
  assert.equal(cli("0", "retry", id, revision, "--reconciled").status, 0)
  assert.equal((await send("first"))[0], 200)
  assert.equal(calls, 3)
})

test("HXR-497 delegated Git worktrees share the source budget and paid cap even with budget off", t => {
  const { home, cwd, dir, git } = fixture(t)
  git("commit", "--allow-empty", "-qm", "fixture")
  const key = projectKey(cwd)
  saveBudget(home, key, PRESETS.long)
  setDailyCap(100, ownFile(home), key)
  const budget = project => spendGuard({ file: join(home, "own-spend.json"), cap: () => dailyCap({ env: {}, project }) })
  const guard = budget(key)
  guard.add({ reportedCostMicroUsd: 100 })
  for (const kind of ["swarm", "phases", "automations", "agents-runs", "bon", "changes"]) {
    const tree = join(dir, kind)
    git("worktree", "add", "--detach", "-q", tree)
    const nested = join(tree, "sub")
    fs.mkdirSync(nested)
    const state = resolveBudget(nested, { home, env: { KRIYA_BUDGET: "off" } })
    assert.equal(state.key, key)
    assert.deepEqual(state.project, PRESETS.long)
    assert.equal(dailyCap({ env: {}, project: state.key }).microUsd, 100)
    assert.match(budget(state.key).refusal(), /project/)
  }
})

test("HXR-498 unavailable first Git fingerprint cannot issue or revive verification", async t => {
  const { cwd } = fixture(t)
  confirmCheck(cwd, "check")
  const result = await verifyStep({ cwd, step: "all", sessionId: "s", tree: async () => undefined,
    run: async () => ({ exitCode: 0, output: "" }) })
  assert.equal(result.status, "fail")
  const p = readProgress(cwd, "s")
  p.runs = [{ status: "pass", step: "all", receipt: p.receipt, exitCode: 0 }]
  writeProgress(cwd, "s", p)
  for (const tree of [async () => undefined, async () => ({ fingerprint: "returned" })])
    assert.equal((await currentVerdict(cwd, "s", tree)).status, "not checked")
})

test("HXR-499 saved cap corruption is distinct from explicit removal", t => {
  const { home } = fixture(t)
  const file = ownFile(home)
  const cap = () => dailyCap({ env: {}, file })
  const guard = spendGuard({ file: join(home, "own-spend.json"), cap })
  setDailyCap(1000, file)
  const saved = fs.readFileSync(file)
  for (const damaged of ["{", '{"version":1,"keys":{},"models":[],"projectCaps":{"invalid":2}}',
    '{"version":1,"keys":{},"models":[],"dailyCapMicroUsd":-1}']) {
    fs.writeFileSync(file, damaged)
    assert.match(guard.refusal(), /Repair/)
  }
  fs.writeFileSync(file, saved)
  setDailyCap(null, file)
  assert.equal(guard.refusal(), null)
})

test("HXR-500 all pending pack and promotion effects are discoverable and individually reconcilable", async t => {
  const { home, cwd } = fixture(t)
  const { id } = createCampaign({ project: cwd, text: "# Test\n## Phase 1: Check\nRead files" }, home)
  const fence = coordinator(home)
  assert.ok(fence.mine())
  const effects = ["pack-", "promote-"].map(prefix => {
    const phase = prefix + "1".repeat(64)
    return [phase, fence.intent(id, phase, "file", [], [])]
  })
  fence.leave()
  const lines = []
  const run = args => campaignCommand(args, { say: line => lines.push(line), env: {} })
  assert.equal(await run(["list"]), 0)
  for (const [phase, effect] of effects) {
    assert.ok(lines.some(line => line.includes(["reconcile", id, phase, effect].join(" "))))
    assert.equal(await run(["reconcile", id, phase, effect]), 0)
  }
  assert.equal(fence.outstanding(id).length, 0)
})

test("HXR-501 abandoned copies need a current preview and leave other outputs intact", async t => {
  const { home, cwd } = fixture(t)
  const { id: project } = addProject({ folder: cwd }, home)
  const root = join(cwd, "exports")
  fs.mkdirSync(root, { recursive: true })
  const path = join(root, ".stage-" + randomUUID() + ".copy-" + randomUUID())
  const other = join(root, "v-reviewed")
  fs.writeFileSync(path, "partial")
  fs.writeFileSync(other, "keep")
  const cleanup = approval => deliveryActions(home)["pack.cleanup"]({ project, approval })
  const { files, preview } = await cleanup()
  assert.equal(files.length, 1)
  fs.appendFileSync(path, "more")
  await assert.rejects(cleanup(preview), /Review/)
  assert.deepEqual(await cleanup((await cleanup()).preview), { removed: 1 })
  assert.equal(fs.existsSync(path), false)
  assert.equal(fs.readFileSync(other, "utf8"), "keep")
})

test("HXR-502 suspended milestone writer cannot publish or release a successor", async t => {
  const { cwd } = fixture(t)
  await saveMilestones(cwd, [{ title: "keep", done_when: "verified" }])
  const path = milestonesFile(cwd) + ".lock"
  await assert.rejects(updateMilestones(cwd, ledger => {
    fs.renameSync(path, path + ".old")
    fs.writeFileSync(path, "successor")
    ledger.milestones[0].title = "lost"
    return ledger
  }), /lost ownership/)
  assert.equal(fs.readFileSync(path, "utf8"), "successor")
  assert.equal(readMilestones(cwd).milestones[0].title, "keep")
})

test("HXR-503 legacy interrupted campaigns stay intact until drained", async t => {
  const { home, cwd } = fixture(t)
  const { id } = createCampaign({ project: cwd, goalOnly: "keep this" }, home)
  const old = join(home, "phases", id, "plan-1", "tree")
  fs.mkdirSync(old, { recursive: true })
  fs.writeFileSync(join(old, "work"), "pending")
  assert.throws(() => readCampaign(id, home), /4.0.1/)
  assert.equal(listCampaigns(home).damaged[0].id, id)
  await assert.rejects(removeCampaign(id, home), /4.0.1/)
  assert.equal(fs.readFileSync(join(old, "work"), "utf8"), "pending")
  fs.rmSync(join(home, "phases", id), { recursive: true })
  assert.equal(readCampaign(id, home).status, "planning")
})

test("HXR-505 unsupported outage storage refuses before provider dispatch", async t => {
  const { home, dir } = fixture(t)
  const linked = join(dir, "redirect")
  fs.symlinkSync(home, linked, process.platform === "win32" ? "junction" : "dir")
  let calls = 0
  const relay = await startGatewayProxy({ replayContext: { home: linked, task: "redirected" },
    target: "https://example.invalid", fetchImpl: async () => { calls++; return new Response("{}") } })
  t.after(() => relay.close())
  const r = await fetch(relay.url + "/api/harness/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal((await r.json()).error.code, "UNSUPPORTED_PLATFORM")
  assert.equal(calls, 0)
  assert.equal(fs.existsSync(join(home, "task-outages")), false)
})
