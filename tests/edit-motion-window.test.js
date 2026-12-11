import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { ensureHost, hostCall, stopHost } from "../src/edit/host/client.js"
import { hostHeaders, socketPath } from "../src/edit/host/paths.js"
import { DESCRIBE_MAX, IDEAS, motionAsk } from "../studio/src/motion.js"
import { startFakeKriya } from "./fake-kriya.js"
import { fakeTools, pathEnv } from "./edit/fake-tools.js"
import { ROOT } from "./helpers.js"

// The Motion window (owner's brief 2026-12-11, behind editing.assembly and editing.customMotion): the person's own
// description and the look they picked go to the same writer and checks as the chat's; nothing lands until they approve.

const F = 705_600_000

test("what the writer is told: the person's words, then the look in plain words, never over the limit", () => {
  assert.equal(motionAsk("  a rocket   that lifts off. ", { feel: "punchy", place: "lower", accent: "yellow" }), "a rocket that lifts off. Feel: punchy and fast. Where: in the lower third. Main colour: #ffd23f.")
  assert.equal(motionAsk("a spinning badge"), "a spinning badge", "nothing picked, nothing added")
  assert.equal(motionAsk("x", { feel: "<script>", place: "anywhere", accent: "red" }), "x", "only the window's own choices are named")
  const long = motionAsk("word ".repeat(400), { feel: "calm", place: "full", accent: "teal" })
  assert.ok(long.length <= DESCRIBE_MAX, `${long.length} characters`)
  assert.match(long, /Main colour: #4fd1c5\.$/, "the look survives a long description")
  assert.ok(IDEAS.length >= 6 && IDEAS.every((idea) => idea.text.length <= DESCRIBE_MAX))
})

async function world({ assembly, customMotion }) {
  const models = []
  const fake = await startFakeKriya({ models: ["budget"], features: { visuals: false, playbooks: false, mediaSearch: false, motion: true, customMotion, assembly, livePreview: false, intent: false, craft: false }, chat: (body) => (models.push(body.model), { content: "{}" }) })
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kh-")))
  const login = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), "login", "--url", fake.url, "--no-browser"], { env: { ...process.env, KRIYA_HOME: home }, stdio: "ignore", windowsHide: true })
  assert.equal(await new Promise((done) => login.on("exit", done)), 0)
  const bin = join(home, "bin")
  const folder = join(home, "work", "film")
  mkdirSync(folder, { recursive: true })
  await fakeTools(home, bin, { ffprobeJson: '{"streams":[{"index":0,"codec_type":"video","width":1080,"height":1920,"r_frame_rate":"30/1","avg_frame_rate":"30/1","duration_ts":300,"time_base":"1/30","color_primaries":"bt709","color_transfer":"bt709","color_space":"bt709","color_range":"tv"}],"format":{"format_name":"mov","duration":"10.0"}}' })
  // No Media Runtime here: a custom animation can't be checked, so it is never written
  const env = pathEnv(bin, { KRIYA_HOME: home, KRIYA_EDIT_ROOTS: join(home, "work"), KRIYA_EDIT_IDLE_MS: "60000" })
  await ensureHost({ env, home })
  const { id } = await hostCall(home, "POST", "/projects", { name: "Film", folder })
  writeFileSync(join(folder, "take.mov"), "take")
  const a = await hostCall(home, "POST", `/projects/${id}/assets`, { path: join(folder, "take.mov") })
  await hostCall(home, "PATCH", `/projects/${id}`, { ops: [{ op: "keep_range", asset: a.id, from: 0, to: 8 * F }] })
  const send = (method, path, body) =>
    new Promise((done, fail) => {
      const req = request({ socketPath: socketPath(home), method, path, headers: { ...hostHeaders(home), ...(body ? { "content-type": "application/json" } : {}) } }, (res) => {
        const chunks = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => {
          let value = {}
          try {
            value = JSON.parse(Buffer.concat(chunks).toString() || "{}")
          } catch {}
          done({ status: res.statusCode, ...value })
        })
      })
      req.on("error", fail)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  return { id, send, models, end: async () => (await stopHost(home), await fake.close()) }
}

const AT = { word: "a1:w3", edge: "start" }

test("the Host: either switch off, no Motion window; on, its input is checked and a missing runtime refuses with no model call", async () => {
  for (const off of [{ assembly: true, customMotion: false }, { assembly: false, customMotion: true }]) {
    const w = await world(off)
    try {
      assert.equal((await w.send("POST", `/projects/${w.id}/motion`, { text: "a spinning badge", at: AT })).status, 404, JSON.stringify(off))
      assert.equal((await w.send("GET", `/projects/${w.id}/motions`)).status, 404)
    } finally {
      await w.end()
    }
  }
  const w = await world({ assembly: true, customMotion: true })
  try {
    assert.deepEqual((await w.send("GET", `/projects/${w.id}/motions`)).saved, [])
    for (const [body, why] of [
      [{ text: "a spinning badge" }, "no word"],
      [{ text: "a spinning badge", at: { word: "a1:w3; rm -rf /" } }, "a word id is an id"],
      [{ text: "ab", at: AT }, "too short to describe"],
      [{ text: "x".repeat(601), at: AT }, "too long"],
      [{ text: "a spinning badge", at: AT, seconds: 9 }, "1 to 8 seconds"],
      [{ reuse: { clip: "c1" }, at: AT }, "a saved one is named by its clip id"],
    ])
      assert.equal((await w.send("POST", `/projects/${w.id}/motion`, body)).status, 400, why)
    const made = await w.send("POST", `/projects/${w.id}/motion`, { text: "a spinning badge. Feel: lively.", at: AT, seconds: 3 })
    assert.equal(made.status, 200)
    assert.equal(made.proposal, null)
    assert.match(made.say, /needs the Media Runtime's Chrome.*nearest the kit has is a/)
    const again = await w.send("POST", `/projects/${w.id}/motion`, { reuse: "c404", at: AT })
    assert.equal(again.proposal, null)
    assert.match(again.say, /saved animation isn't in this project/)
    assert.deepEqual(w.models, [], "no model was asked for any of it")
    assert.equal((await w.send("GET", `/projects/${w.id}/custom-preview?clip=c404`)).status, 404, "an unknown saved animation has no preview")
  } finally {
    await w.end()
  }
})
