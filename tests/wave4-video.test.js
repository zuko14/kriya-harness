import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createHash } from "node:crypto"
import { locked, videoDir, addProject, addStyle } from "../src/video-store.js"
import { about, receive, MAX_UPLOAD } from "../src/video-footage.js"
import { localCapability, transaction } from "../src/local-transaction.js"
import { videoRoute } from "../plugins/video/index.js"
import { noteCampaign } from "../src/video-session.js"
import { takeCall } from "../src/connector-spend.js"
import { outage } from "../src/governor.js"
import { confirmKit } from "../src/video-kit.js"

function temp(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "wave4-")))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
function mockVolume(t, fn) {
  const mock = t.mock.method(fs, "statfsSync", fn)
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
}
test("HXR-477 suspended Video writer cannot release a successor or a replaced token", t => {
  const home = temp(t), path = join(videoDir(home), ".lock")
  for (const replace of [true, false]) {
    let successor
    assert.throws(() => locked(home, () => {
      const record = JSON.parse(fs.readFileSync(path))
      assert.equal(record.pid, process.pid)
      assert.equal(record.token.length, 48)
      fs.utimesSync(path, 1, 1)
      if (replace) fs.renameSync(path, path + ".previous")
      successor = JSON.stringify({ ...record, token: "z".repeat(48) })
      fs.writeFileSync(path, successor)
    }), /lost ownership/)
    assert.equal(fs.readFileSync(path, "utf8"), successor)
    fs.unlinkSync(path)
  }
})
test("HXR-478 rolling admission stops before the next chunk and removes partial media", async t => {
  const dir = temp(t)
  let free = 5
  mockVolume(t, () => ({ bavail: 512 * 1024 ** 2 + free, bsize: 1 }))
  for (const size of [undefined, 2, 5]) {
    free = 5
    async function* chunks() {
      yield Buffer.from("ab")
      free = 2
      yield Buffer.from("cde")
      assert.fail("overrun consumed another chunk")
    }
    await assert.rejects(receive(dir, "x.mp4", chunks(), { size }), /declared|room/)
    assert.deepEqual(fs.readdirSync(join(dir, "footage")), [])
  }
  free = 5
  await assert.rejects(receive(dir, "x.mp4", [Buffer.alloc(3), Buffer.alloc(3)]), /room/)
})
test("HXR-479 missing and invalid upload headers stay distinct", async t => {
  const dir = temp(t), home = join(dir, "home")
  const { id, folder } = addProject({ folder: join(dir, "project"), create: true }, home)
  const route = videoRoute({ home })
  for (const value of ["0", "-1", "1.5", "1e30", String(MAX_UPLOAD + 1), "1", "4", null]) {
    const r = await route.footage(new Request("http://local/?project=" + id + "&name=x.mp4", {
      method: "POST", headers: value === null ? {} : { "x-file-size": value }, body: Buffer.from("abc"),
    }))
    assert.equal(r.status, value === null ? 200 : 400)
  }
  assert.deepEqual(fs.readdirSync(join(folder, "footage")), ["x.mp4"])
})
test("HXR-480 a missing or timed-out probe retries on identical bytes", async t => {
  const dir = temp(t), path = join(dir, "clip.mov"), env = { PATH: dir }
  fs.writeFileSync(path, "clip")
  assert.equal((await about(path, { env })).state, "none")
  fs.writeFileSync(join(dir, process.platform === "win32" ? "ffprobe.exe" : "ffprobe"), "", { mode: 0o755 })
  let calls = 0
  const run = (exe, args, opts, done) => done(++calls === 1 ? Error("timeout") : null, '{"format":{"duration":"3"}}')
  for (const state of ["unread", "ready", "ready"]) assert.equal((await about(path, { env, run })).state, state)
  assert.equal(calls, 2)
})
test("HXR-481 qualify local replacement and flush policy explicitly", t => {
  for (const [platform, type] of [["linux", 0xef53], ["linux", 0x58465342], ["linux", 0x9123683e], ["darwin", 26], ["darwin", 17]])
    assert.equal(localCapability(platform, type).directorySync, true)
  assert.equal(localCapability("linux", 0x01021994).volatile, true)
  assert.equal(localCapability("win32", "Fixed:NTFS").directorySync, false)
  for (const pair of [["win32", "Network:NTFS"], ["win32", "Fixed:ReFS"], ["linux", 0x794c7630], ["linux", 0x6969], ["darwin", 0], ["other", 26]])
    assert.equal(localCapability(...pair).code, "UNSUPPORTED_PLATFORM")
  const file = join(temp(t), "ok.json")
  transaction(file, {}, d => { d.ok = true })
  assert.equal(JSON.parse(fs.readFileSync(file)).data.ok, true)
})
test("HXR-482 unsupported state volumes refuse before mkdir or callbacks", t => {
  const dir = temp(t), home = join(dir, "home")
  if (process.platform === "win32") {
    const target = temp(t)
    fs.symlinkSync(target, home, "junction")
  }
  else mockVolume(t, () => ({ type: 0x6969 }))
  const before = fs.readdirSync(dir)
  for (const op of [() => transaction(join(home, "file"), {}, assert.fail), () => takeCall("s", { id: "x" }, home),
    () => outage(home, "t").pause({ attempts: 0, backoff: 0 }), () => confirmKit({}, "", home)])
    assert.throws(op, { code: "UNSUPPORTED_PLATFORM" })
  assert.deepEqual(fs.readdirSync(dir), before)
  if (process.platform === "win32") assert.deepEqual(fs.readdirSync(home), [])
})
test("HXR-485 Video page reviews kit, binds campaign and stages only reviewed delivery", async t => {
  const dir = temp(t), home = join(dir, "home")
  const { id: project, folder } = addProject({ folder: join(dir, "project"), create: true }, home)
  const styles = [addStyle({ name: "first" }, { home }).id]
  const { page } = videoRoute({ home })
  const post = async (action, body, status = 200) => {
    const r = await page(new Request("http://local/", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, project, ...body }) }))
    const result = await r.json()
    assert.equal(r.status, status, JSON.stringify(result))
    return result
  }
  const proposal = await post("kit.propose", { styles, owner: "Ada", kit: "series" })
  await post("kit.confirm", { proposal, approval: "bad" }, 400)
  const kit = await post("kit.confirm", { proposal, approval: proposal.digest })
  const campaign = "c123abc"
  noteCampaign(project, campaign, home)
  const next = await post("kit.propose", { styles, owner: "Ada", kit: "new" })
  const to = (await post("kit.confirm", { proposal: next, approval: next.digest })).hash
  await post("kit.rebind", { campaign, from: kit.hash, to })
  await post("otio.confirm", { id: "forged", clean: true }, 400)
  await post("otio.preflight", { master: "../missing.mov" }, 400)
  const file = (path, text) => {
    fs.writeFileSync(join(folder, path), text)
    return { path, hash: createHash("sha256").update(text).digest("hex") }
  }
  const input = { project, campaign, variant: "feature", target: "master", reviewed: true, duration: 1000,
    sourceMap: [{ ...file("a.mov", "source"), start: 0, end: 1000 }],
    requiredFiles: [{ ...file("meta.json", "{}"), kind: "metadata" }] }
  const { id } = await post("pack.plan", { input })
  await post("pack.stage", { id, paths: ["meta.json"] })
  await post("pack.promote", { id }, 400)
  const { version } = await post("pack.promote", { id, confirmed: true })
  assert.equal(fs.readFileSync(join(version, "meta.json"), "utf8"), "{}")
  await post("pack.promote", { id, confirmed: true }, 400)
})
