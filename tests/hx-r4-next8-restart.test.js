import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { tidySessions } from "../plugins/campaigns/index.js"
import { branchOf, campaignsDir, copiesDir, createCampaign, listCampaigns, pauseCampaign, readCampaign, refOf, removeCampaign, retryPhase, runnerThere, runSession, startCampaign } from "../src/campaigns.js"
import { pidAlive } from "../src/swarm.js"
import { at, begin, ended, g, ON, put, repo, runner, sleep, stateOf, until } from "./fixtures/hx/campaign.js"
import { freshHome } from "./helpers.js"

// H4-41i, H4-41j: what a crash leaves is finished once or waits for the person; a record that can't be read is never "none".

const FAKE = fileURLToPath(new URL("./fixtures/hx/campaign-session.js", import.meta.url))
const HOST = fileURLToPath(new URL("./fixtures/hx/campaign-host.js", import.meta.url))
const file = (c, home) => join(campaignsDir(home), `${c.id}.json`)
const edit = (c, home, change) => {
  const s = JSON.parse(readFileSync(file(c, home), "utf8"))
  change(s)
  writeFileSync(file(c, home), JSON.stringify(s))
}

test("H4-41i: after kill -9 nothing of the session is left, its work is kept, and it doesn't start again by itself", async () => {
  const home = freshHome()
  const root = repo({ "b/x": "" })
  const notes = join(home, "notes.jsonl")
  writeFileSync(notes, "")
  const c = await begin(home, root, [{ files: ["half.txt"] }, { files: ["b"], after: ["1"] }])
  const host = spawn(process.execPath, [HOST], { env: { ...process.env, NODE_TEST_CONTEXT: undefined, KRIYA_HOME: home, CAMPAIGN_NOTES: notes }, stdio: "ignore" })
  const [seen] = await until(() => { const l = readFileSync(notes, "utf8").trim(); return l && l.split("\n").map((x) => JSON.parse(x)) })
  assert.equal(seen.key, `${c.id}/p1`)
  assert.deepEqual(seen.args, ["run", "--standalone", "--mode", "auto"])
  assert.ok(seen.prompt > 100, "the words came in on its input")
  assert.ok(runnerThere(home))
  assert.equal(stateOf(c.id, "p1", home).step, "working")
  host.kill("SIGKILL")
  await until(() => !pidAlive(seen.pid) && !pidAlive(seen.child), "something of the session is still running")

  const r = runner(home, { p1: ({ cwd }) => put(cwd, { "half.txt": `${readFileSync(join(cwd, "half.txt"), "utf8")}whole\n` }), p2: ({ cwd }) => put(cwd, { "b/n": "1" }) })
  const p = await at(c.id, "p1", "needs", home)
  assert.equal(p.reason, "interrupted")
  assert.deepEqual(p.patch.files, ["half.txt"])
  await sleep(300)
  assert.equal(r.seen.length, 0, "nothing started by itself")
  assert.equal(readFileSync(notes, "utf8").trim().split("\n").length, 1)
  assert.throws(() => retryPhase(c.id, "p1", {}, home), /Reconcile/)
  const { coordinator } = await import("../src/campaign-fence.js")
  retryPhase(c.id, "p1", { reconciledEffect: coordinator(home).pending(c.id,"p1").effectId }, home)
  await ended(c.id, home)
  await r.stop()
  assert.match(r.seen[0].prompt, /check before doing it again/)
  assert.equal(g(root, "show", `${branchOf(c.id)}:half.txt`), "half\nwhole")
  assert.ok(!existsSync(copiesDir(c.id, home)))
})

test("H4-41i: a session that ends, runs out of time or is stopped leaves nothing running", async () => {
  const home = freshHome()
  const late = join(home, "late")
  for (const [more, is] of [[{ env: { ...process.env, CAMPAIGN_LEAVES: "1" } }, { code: 0, said: "done" }], [{ minutes: 1, minuteMs: 4000 }, { timedOut: true }], [{ stop: true, env: { ...process.env, CAMPAIGN_LATE: late } }, { stopped: true }]]) {
    const notes = join(home, `${Object.keys(is).join("")}.jsonl`)
    const stop = new AbortController()
    if (more.stop) until(() => existsSync(notes)).then(() => stop.abort("stop"))
    const out = await runSession({ key: "c000000/p1", phase: { mode: "auto" }, prompt: "x", cwd: repo(), minutes: 5, signal: stop.signal, ...more, env: { ...(more.env ?? process.env), NODE_TEST_CONTEXT: undefined, CAMPAIGN_NOTES: notes }, spawn: (exe, [holder, , ...args], options) => spawn(exe, [holder, FAKE, ...args], options) })
    for (const [k, v] of Object.entries(is)) assert.equal(out[k], v, k)
    const seen = JSON.parse(readFileSync(notes, "utf8"))
    await until(() => !pidAlive(seen.pid) && !pidAlive(seen.child), `${Object.keys(is)}: something is still running`)
  }
  // On Windows a session isn't asked, it is ended with its tree at once
  if (process.platform !== "win32") await until(() => !pidAlive(Number(readFileSync(late, "utf8"))), "what it started when it was told to stop is still running")
})

test("H4-41i: a join cut short is finished once, whether or not the ref had moved", async () => {
  for (const moved of [false, true]) {
    const home = freshHome()
    const root = repo({ "b/x": "" })
    const c = await begin(home, root, [{ files: ["a.txt"] }, { files: ["b"], after: ["1"] }])
    const commit = g(root, "commit-tree", `${c.tip}^{tree}`, "-p", c.tip, "-m", "Phase 1: Part 1")
    if (moved) g(root, "update-ref", refOf(c.id), commit)
    edit(c, home, (s) => {
      Object.assign(s.phases[0], { state: "running", step: "joining", runs: [{ n: 1, at: 1, launched: true, tip: s.tip }] })
      s.landing = { phase: "p1", from: s.tip, commit, result: { commit, files: ["a.txt"] } }
    })
    const r = runner(home, { p2: ({ cwd }) => put(cwd, { "b/n": "1" }) })
    await ended(c.id, home)
    await r.stop()
    assert.deepEqual(r.seen.map((s) => s.pid), ["p2"])
    assert.deepEqual(g(root, "log", "--format=%s", `main..${branchOf(c.id)}`).split("\n"), ["Phase 2: Part 2", "Phase 1: Part 1"])
    assert.equal(readCampaign(c.id, home).landing, undefined)
  }
})

test("H4-41i: a ref something else moved joins nothing", async () => {
  const home = freshHome()
  const root = repo()
  const r = runner(home, { p1: ({ cwd }) => (g(root, "update-ref", refOf(key), g(root, "commit-tree", "HEAD^{tree}", "-m", "other")), put(cwd, { "a.txt": "1" })) })
  const made = createCampaign({ project: root, title: "T", phases: [{ label: "1", prompt: "x", files: ["a.txt"], check: "node check.js" }] }, home)
  const key = made.id
  await startCampaign(made.id, { home, env: ON })
  const p = await at(made.id, "p1", "needs", home)
  await r.stop()
  assert.equal(p.reason, "error")
  assert.match(p.detail, /moved by something else/)
  assert.equal(readCampaign(made.id, home).tip, made.tip ?? g(root, "rev-parse", "HEAD"))
})

test("H4-41i: cut short before its session began, a phase just goes on; closing Kriya the ordinary way is the same as a crash", async () => {
  const home = freshHome()
  const root = repo({ "a/x": "", "b/x": "" })
  const c = await begin(home, root, [{ files: ["a"] }, { files: ["b"] }])
  edit(c, home, (s) => Object.assign(s.phases[0], { state: "running", step: "preparing", runs: [{ n: 1, at: 1, tip: s.tip }] }))
  const wait = ({ cwd, signal }) => (put(cwd, { "b/half": "1" }), new Promise((done) => signal.addEventListener("abort", () => done({ code: 1 }), { once: true })))
  const one = runner(home, { p1: ({ cwd }) => put(cwd, { "a/n": "1" }), p2: wait })
  await at(c.id, "p1", "done", home)
  await until(() => one.seen.some((s) => s.pid === "p2"))
  await one.stop()
  assert.equal(one.awake.held, 0)
  assert.equal(stateOf(c.id, "p2", home).state, "running", "its copy waits for the next start")
  const two = runner(home, {})
  const p = await at(c.id, "p2", "needs", home)
  await two.stop()
  assert.deepEqual([p.reason, p.patch.files], ["interrupted", ["b/half"]])
  assert.equal(two.seen.length, 0)
})

test("H4-41i: one process runs campaigns; a second stands by and takes over when the first is gone", async () => {
  const home = freshHome()
  const root = repo({ "a/x": "", "b/x": "" })
  const one = runner(home, { any: ({ cwd, key }) => put(cwd, { [key.endsWith("p1") ? "a/n" : "b/n"]: "1" }) })
  await until(() => runnerThere(home))
  const two = runner(home, { any: ({ cwd, key }) => put(cwd, { [key.endsWith("p1") ? "a/n" : "b/n"]: "1" }) })
  const c = await begin(home, root, [{ files: ["a"] }, { files: ["b"], after: ["1"], review: true }])
  await at(c.id, "p2", "needs", home)
  assert.deepEqual([one.seen.length, two.seen.length], [2, 0])
  await one.stop()
  const d = await begin(home, root, [{ files: ["a"] }])
  await ended(d.id, home)
  await two.stop()
  assert.equal(two.seen.length, 1)
  assert.ok(!runnerThere(home))
})

test("H4-41j: a damaged, newer or half-written record is named, never run, never written over, and can be put aside", async () => {
  const home = freshHome()
  const root = repo({ "a/x": "" })
  const good = await begin(home, root, [{ files: ["a"], mine: true }])
  const bytes = {}
  for (const [name, change] of Object.entries({ cut: (t) => t.slice(0, t.length / 2), empty: () => "", newer: (t) => t.replace('"v": 1', '"v": 2'), state: (t) => t.replace('"waiting"', '"nearly"'), graph: (t) => t.replace(/"needs": \{[^}]*\}/, '"needs": {}') })) {
    const c = await begin(home, root, [{ files: ["a"] }])
    bytes[c.id] = [name, change(readFileSync(file(c, home), "utf8"))]
    assert.notEqual(bytes[c.id][1], readFileSync(file(c, home), "utf8"), name)
    writeFileSync(file(c, home), bytes[c.id][1])
  }
  const r = runner(home, { any: ({ cwd }) => put(cwd, { "a/n": "1" }) })
  await at(good.id, "p1", "needs", home)
  await sleep(200)
  await r.stop()
  assert.equal(r.seen.length, 0)
  const { campaigns, damaged } = listCampaigns(home)
  assert.deepEqual(campaigns.map((c) => c.id), [good.id])
  assert.deepEqual(damaged.map((d) => d.id).sort(), Object.keys(bytes).sort())
  for (const [id, [name, text]] of Object.entries(bytes)) {
    assert.equal(readFileSync(join(campaignsDir(home), `${id}.json`), "utf8"), text, name)
    assert.throws(() => pauseCampaign(id, true, home), name === "newer" ? /newer Kriya/ : /damaged/)
  }
  const [id, [, text]] = Object.entries(bytes)[0]
  const { aside } = await removeCampaign(id, home)
  assert.equal(readFileSync(aside, "utf8"), text)
  assert.equal(listCampaigns(home).damaged.length, 4)
})

test("H4-41i, H4-41l: changes from several processes at once are all kept", async () => {
  const home = freshHome()
  const root = repo({ "a/x": "" })
  const c = await begin(home, root, [{ files: ["a"], mine: true }])
  const script = `import { editPhase } from ${JSON.stringify(new URL("../src/campaigns.js", import.meta.url).href)}; for (let i = 0; i < 15; i++) editPhase(${JSON.stringify(c.id)}, "p1", { minutes: i + 1 }, ${JSON.stringify(home)})`
  const codes = await Promise.all(Array.from({ length: 4 }, () => new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "inherit" }).on("exit", done))))
  assert.deepEqual(codes, [0, 0, 0, 0])
  assert.equal(readCampaign(c.id, home).log.filter((l) => l.what === "edited").length, 60)
  assert.deepEqual(readdirSync(campaignsDir(home)).filter((n) => n.includes("lock") || n.includes("tmp")), [])
})

test("H4-41l: the sessions of ended tries are archived, not deleted; one that runs, the person's own and another folder's are left alone", async () => {
  const home = freshHome()
  const root = repo({ "a.txt": "" })
  const c = createCampaign({ project: root, phases: [{ title: "One", prompt: "Do it", files: ["a.txt"] }, { title: "Two", prompt: "Do it", files: ["b.txt"] }] }, home)
  edit(c, home, (now) => {
    const head = g(root, "rev-parse", "HEAD")
    Object.assign(now, { status: "running", tip: head, base: { head, branch: "main" } })
    Object.assign(now.phases[0], { state: "running", runs: [{ n: 1, at: 1, end: 1, how: "check" }, { n: 2, at: 1 }] })
    Object.assign(now.phases[1], { state: "done", runs: [{ n: 1, at: 1, end: 1, how: "done" }] })
  })
  assert.deepEqual(listCampaigns(home).damaged, [])
  const tree = (run) => join(worktreeHome(home), "phases", c.id, run, "tree")
  const list = [["old", tree("p1-1")], ["live", tree("p1-2")], ["done", tree("p2-1")], ["kept", tree("p2-1")], ["mine", root], ["near", join(home, "phases-of-mine", "x")], ["none", undefined]].map(([id, cwd]) => ({ header: { id, cwd } }))
  const gone = []
  assert.equal(await tidySessions({ list: async () => list, archived: () => ["kept"], archive: async (id) => void gone.push(id) }, home), 2)
  assert.deepEqual(gone, ["old", "done"])
})
