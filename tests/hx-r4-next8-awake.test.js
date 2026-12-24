import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"

import { turnKeeper } from "../plugins/campaigns/index.js"
import { addAutomation, startRun } from "../src/automations.js"
import { awakeFile, awakeSettings, decide, keepAwake, limitsText, power, saveAwake } from "../src/awake.js"
import { asleep, repo, sleep, until } from "./fixtures/hx/campaign.js"
import { freshHome } from "./helpers.js"

// H4-41m, H4-41n: awake only while something runs, let go in every way it can end, and honest about each system.

/** The system's helper, faked: what was started, and whether it is still there */
function system({ fail, says } = {}) {
  const started = []
  const run = (file, args, options) => {
    const child = Object.assign(new EventEmitter(), { file, args, options, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, alive: true, unref() {} })
    child.kill = () => ((child.alive = false), setImmediate(() => child.emit("exit", null, "SIGTERM")), true)
    started.push(child)
    setImmediate(() => {
      if (fail) return (child.alive = false), child.emit("error", Object.assign(new Error(fail), { code: "ENOENT" }))
      child.emit("spawn")
      if (says !== false) child.stdout.write("held\n")
    })
    return child
  }
  return { started, run, alive: () => started.filter((c) => c.alive).length }
}
const plugged = async () => ({ plugged: true, percent: 80 })

test("H4-41m: one helper while anything is held, none after; each system gets its own, tied to this process", async () => {
  for (const [platform, file, tied] of [["darwin", /caffeinate$/, "-w"], ["linux", /systemd-inhibit$/, "cat"], ["win32", /powershell/i, "SetThreadExecutionState"]]) {
    const s = system()
    const k = keepAwake({ home: freshHome(), platform, spawn: s.run, read: plugged })
    const one = k.hold("campaigns")
    const two = k.hold("a session")
    await until(() => k.state().held, platform)
    assert.equal(s.started.length, 1)
    assert.match(s.started[0].file, file)
    assert.ok(s.started[0].args.join(" ").includes(tied))
    one()
    one()
    await sleep(20)
    assert.ok(k.state().held, "the session still runs")
    two()
    await until(() => !k.state().held && !s.alive(), `${platform} let go`)
    assert.ok(k.state().limits.length >= 1)
    k.stop()
  }
})

test("H4-41m: the person's choice and the battery decide; a helper that can't start is said, not hidden", async () => {
  const hold = (mode, plugged, percent) => decide({ mode, floor: 20 }, { plugged, percent }).hold
  assert.deepEqual([hold("on", false, 50), hold("on", false, 19), hold("on", false, 20), hold("on", true, 5), hold("on", null, null), hold("plugged", false, 90), hold("plugged", true, 5), hold("off", true, 100)], [true, false, true, true, true, false, true, false])
  for (const [settings, battery] of [[{ mode: "off" }, plugged], [{ mode: "plugged" }, async () => ({ plugged: false, percent: 90 })], [{ mode: "on" }, async () => ({ plugged: false, percent: 12 })]]) {
    const home = freshHome()
    saveAwake(settings, home)
    const s = system()
    const k = keepAwake({ home, platform: "darwin", spawn: s.run, read: battery })
    const release = k.hold("campaigns")
    await sleep(30)
    assert.deepEqual([k.state().held, s.alive()], [false, 0], settings.mode)
    assert.ok(k.state().why.length > 5)
    release()
    k.stop()
  }
  const said = []
  const s = system({ fail: "not there" })
  const k = keepAwake({ home: freshHome(), platform: "linux", spawn: s.run, read: plugged, log: (t) => said.push(t) })
  k.hold("campaigns")
  await until(() => said.length)
  assert.equal(k.state().held, false)
  k.stop()
  // A system nobody taught it
  const none = keepAwake({ home: freshHome(), platform: "sunos", spawn: () => assert.fail("nothing to start"), read: plugged })
  none.hold("campaigns")
  await sleep(20)
  assert.equal(none.state().held, false)
  none.stop()
  assert.match(limitsText("sunos")[0], /doesn't know/)
  for (const p of ["darwin", "linux", "win32"]) assert.match(limitsText(p).join(" "), /screen may still go dark.*lid/i)
})

test("H4-41m: a battery that drains while it works lets go by itself, and takes up again on the plug", async () => {
  let battery = { plugged: false, percent: 60 }
  const s = system()
  const k = keepAwake({ home: freshHome(), platform: "darwin", spawn: s.run, read: async () => battery, every: 20 })
  k.hold("campaigns")
  await until(() => k.state().held)
  battery = { plugged: false, percent: 10 }
  await until(() => !k.state().held && !s.alive())
  battery = { plugged: true, percent: 11 }
  await until(() => k.state().held)
  k.stop()
  assert.equal(s.alive(), 0)
})

test("H4-41m: killed outright, Kriya takes the real helper with it", { skip: process.platform !== "darwin" && "caffeinate is macOS's own" }, async () => {
  const code = `import { keepAwake } from ${JSON.stringify(new URL("../src/awake.js", import.meta.url).href)}; import { spawn } from "node:child_process"; const k = keepAwake({ spawn: (...a) => { const c = spawn(...a); console.log(c.pid); return c }, read: async () => ({ plugged: true, percent: 90 }) }); k.hold("campaigns"); setInterval(() => {}, 1000)`
  const host = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, KRIYA_HOME: freshHome() }, stdio: ["ignore", "pipe", "inherit"] })
  const pid = Number(await new Promise((done) => host.stdout.once("data", done)))
  assert.doesNotThrow(() => process.kill(pid, 0))
  host.kill("SIGKILL")
  await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, "caffeinate outlived Kriya", 15)
})

test("H4-41m: the battery is read where the system keeps it, and unknown is unknown", async () => {
  assert.deepEqual(await power("darwin", async () => "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t43%; discharging; 3:12 remaining present: true\n"), { plugged: false, percent: 43 })
  assert.deepEqual(await power("darwin", async () => "Now drawing from 'AC Power'\n"), { plugged: null, percent: null })
  const dir = mkdtempSync(join(tmpdir(), "kriya-power-"))
  for (const [name, files] of [["BAT0", { type: "Battery\n", capacity: "31\n", status: "Discharging\n" }], ["AC", { type: "Mains\n", online: "0\n" }]]) {
    mkdirSync(join(dir, name))
    for (const [f, v] of Object.entries(files)) writeFileSync(join(dir, name, f), v)
  }
  assert.deepEqual(await power("linux", undefined, dir), { plugged: false, percent: 31 })
  assert.deepEqual(await power("darwin", async () => { throw new Error("no pmset") }), { plugged: null, percent: null })
})

test("H4-41m: a choice that can't be read is the default, and a wrong one isn't saved", () => {
  const home = freshHome()
  writeFileSync(awakeFile(home), "{")
  assert.deepEqual(awakeSettings(home), { mode: "on", floor: 20 })
  assert.throws(() => saveAwake({ mode: "always" }, home), /Keep awake is/)
  assert.throws(() => saveAwake({ floor: 101 }, home), /battery limit/)
})

test("H4-41n: an automation holds it while it runs, also when it fails; a session's turn holds it but not while it waits for an answer", async () => {
  const home = freshHome()
  const awake = asleep()
  const def = addAutomation({ name: "A", project: repo(), schedule: "daily 09:00", mode: "read", prompt: "x", budget: 5 }, home)
  let during
  await startRun(def, { home, awake, run: async () => ((during = awake.held), { code: 0, stdout: "ok", stderr: "" }) })
  assert.deepEqual([during, awake.held], [1, 0])
  await startRun(def, { home, awake, run: async () => { throw new Error("broke") } })
  assert.equal(awake.held, 0)

  const turns = asleep()
  const k = turnKeeper(turns)
  const at = (type, id = "s1") => (k.event({ id }, { type }), turns.held)
  assert.deepEqual([at("turn/start"), at("approval/asked"), at("approval/decided"), at("turn/start", "s2"), at("turn/end"), at("approval/decided"), at("turn/end", "s2")], [1, 0, 1, 2, 1, 1, 0])
  at("turn/start")
  k.stop()
  assert.equal(turns.held, 0)
})
