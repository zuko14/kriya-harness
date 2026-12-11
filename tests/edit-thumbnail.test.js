import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { stillArgs } from "../src/edit/core/ffmpeg.js"
import { ensureHost, hostCall, stopHost } from "../src/edit/host/client.js"
import { hostHeaders, socketPath } from "../src/edit/host/paths.js"
import { pictureOf } from "../src/edit/host/projects.js"
import { fitSize, pickTimes, textBox, THUMB_SHAPES, wrapLines } from "../studio/src/thumbnail.js"
import { startFakeKriya } from "./fake-kriya.js"
import { fakeTools, pathEnv } from "./edit/fake-tools.js"
import { ROOT } from "./helpers.js"

// The thumbnail editor (owner's brief 2026-12-11, behind editing.assembly): a full-size frame of the cut from the
// original footage, the person's words drawn on it in the Studio, and the file saved beside the project.

// A measure where every character is 10 px at size 20, scaling with the size
const measureAt = (line, size) => line.length * size * 0.5

test("the frame strip, the line wrapping and the fitting are plain arithmetic", () => {
  assert.deepEqual(pickTimes(800, 4), [100, 300, 500, 700])
  assert.deepEqual(pickTimes(0), [])
  assert.deepEqual(wrapLines("one two three", 70, (line) => line.length * 10), ["one two", "three"])
  assert.equal(wrapLines("one two three four", 50, (line) => line.length * 10, 2), null, "more than two lines")
  assert.equal(wrapLines("unbreakable", 50, (line) => line.length * 10), null, "a word wider than the box")
  const fitted = fitSize("AI CHANGED MEDICINE", { w: 600, h: 400 }, measureAt, { max: 200 })
  assert.ok(fitted.lines.length <= 3)
  assert.ok(fitted.lines.every((line) => measureAt(line, fitted.size) <= 600), "every line fits the width")
  assert.ok(fitted.lines.length * fitted.size * 1.02 <= 400, "and the lines fit the height")
  assert.ok(fitSize("AI CHANGED MEDICINE", { w: 600, h: 400 }, measureAt, { max: 200 }).size > fitSize("AI CHANGED MEDICINE", { w: 300, h: 400 }, measureAt, { max: 200 }).size, "a narrower box, smaller words")
  for (const [key, shape] of Object.entries(THUMB_SHAPES)) {
    for (const place of ["left", "right", "centre", "bottom"]) {
      const box = textBox(shape, place)
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= shape.w + 0.5 && box.y + box.h <= shape.h + 0.5, `${key} ${place} stays inside the frame`)
    }
  }
  assert.deepEqual([THUMB_SHAPES["16:9"].w, THUMB_SHAPES["16:9"].h], [1280, 720], "YouTube's recommended size")
})

test("a saved thumbnail is a PNG or JPEG read from its own header; anything else is refused", () => {
  const png = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.writeUInt32BE(13, 8)
  png.write("IHDR", 12, "latin1")
  png.writeUInt32BE(1280, 16)
  png.writeUInt32BE(720, 20)
  assert.deepEqual(pictureOf(png), { type: "png", width: 1280, height: 720 })
  // SOI, an APP0 of 16 bytes, then SOF0: length 17, precision 8, height 1920, width 1080
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Buffer.alloc(14), 0xff, 0xc0, 0x00, 0x11, 0x08, 0x07, 0x80, 0x04, 0x38, 0x03, ...Buffer.alloc(12)])
  assert.deepEqual(pictureOf(jpg), { type: "jpg", width: 1080, height: 1920 })
  assert.equal(pictureOf(Buffer.from("<svg onload=alert(1)>............................")), null)
  assert.equal(pictureOf(Buffer.from("GIF89a..........................")), null)
  assert.equal(pictureOf("not bytes"), null)
})

test("a frame is taken by fixed arguments: one frame, at the time asked, never larger than 1920", () => {
  const args = stillArgs({ source: "/films/a.mov", output: "/cache/s.jpg", seconds: 12.3456 })
  assert.deepEqual(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 2), ["-ss", "12.346"])
  assert.equal(args[args.indexOf("-frames:v") + 1], "1")
  assert.match(args[args.indexOf("-vf") + 1], /min\(1920,iw\)/)
  assert.equal(args.at(-1), "/cache/s.jpg")
  assert.ok(!stillArgs({ source: "/p/photo.jpg", output: "/c/s.jpg", seconds: 0 }).includes("-ss"), "a still picture is read whole")
})

/* ───────────── the Host, as a real process signed in to a fake Kriya ───────────── */

async function world(features) {
  const fake = await startFakeKriya({ models: ["budget"], features: { visuals: false, playbooks: false, mediaSearch: false, motion: false, customMotion: false, assembly: false, ...features }, chat: () => ({ content: "{}" }) })
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kh-")))
  const login = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), "login", "--url", fake.url, "--no-browser"], { env: { ...process.env, KRIYA_HOME: home }, stdio: "ignore", windowsHide: true })
  assert.equal(await new Promise((done) => login.on("exit", done)), 0)
  const root = join(home, "work")
  const bin = join(home, "bin")
  const folder = join(root, "film")
  mkdirSync(folder, { recursive: true })
  await fakeTools(home, bin, { ffprobeJson: '{"streams":[{"index":0,"codec_type":"audio","sample_rate":"48000","channels":2,"duration_ts":480000,"time_base":"1/48000"}],"format":{"format_name":"wav","duration":"10.0"}}' })
  const env = pathEnv(bin, { KRIYA_HOME: home, KRIYA_EDIT_ROOTS: root, KRIYA_EDIT_IDLE_MS: "60000" })
  await ensureHost({ env, home })
  const { id } = await hostCall(home, "POST", "/projects", { name: "Film", folder })
  writeFileSync(join(folder, "a.wav"), "a")
  await hostCall(home, "POST", `/projects/${id}/assets`, { path: join(folder, "a.wav") })
  // Kriya's own channel (the socket), as a Tavi job would reach the Host
  const send = (method, path, body, type = "application/json") =>
    new Promise((done, fail) => {
      const req = request({ socketPath: socketPath(home), method, path, headers: { ...hostHeaders(home), "content-type": type } }, (res) => {
        const chunks = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString()
          let value = {}
          try {
            value = JSON.parse(text || "{}")
          } catch {}
          done({ status: res.statusCode, ...value })
        })
      })
      req.on("error", fail)
      req.end(body)
    })
  return { id, send, end: async () => (await stopHost(home), await fake.close()) }
}

test("the Host: off, no frames and no saving; on, an empty cut has no frame and only the person saves a thumbnail", async () => {
  const png = Buffer.alloc(40)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.write("IHDR", 12, "latin1")
  png.writeUInt32BE(1280, 16)
  png.writeUInt32BE(720, 20)
  const off = await world({ assembly: false })
  try {
    assert.equal((await off.send("GET", `/projects/${off.id}/still?t=0`)).status, 404)
  } finally {
    await off.end()
  }
  const on = await world({ assembly: true })
  try {
    assert.equal((await on.send("GET", `/projects/${on.id}/still?t=abc`)).status, 400, "a time is whole flicks")
    const empty = await on.send("GET", `/projects/${on.id}/still?t=0`)
    assert.ok(empty.status >= 400 && empty.status < 500, `nothing in the cut yet: ${empty.status}`)
    assert.match(empty.message ?? empty.error ?? "", /no picture/i)
    assert.equal((await on.send("POST", `/projects/${on.id}/thumbnail`, png, "image/png")).status, 403, "a Tavi job can't save into the person's folder")
  } finally {
    await on.end()
  }
})
