import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync, statSync, renameSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { registerHooks } from "node:module"
import { videoIndex, transferFrames } from "../src/video-index.js"

const ff = (...args) => execFileSync("ffmpeg", ["-loglevel", "error", ...args])
let available = true
try {
  ff("-version")
  execFileSync("ffprobe", ["-version"])
} catch {
  available = false
}
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), "v41-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = "take.mp4",
    path = join(folder, file)
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=96x64:rate=10:duration=1",
    "-itsoffset",
    "0.2",
    "-f",
    "lavfi",
    "-i",
    "sine=duration=0.6",
    "-vf",
    "select=not(eq(n\\,2))",
    "-fps_mode",
    "vfr",
    "-c:v",
    "mpeg4",
    join(folder, "raw.mp4"),
  )
  try {
    ff("-display_rotation:v:0", "90", "-i", join(folder, "raw.mp4"), "-c", "copy", path)
  } catch {
    ff("-i", join(folder, "raw.mp4"), "-c", "copy", "-metadata:s:v:0", "rotate=90", path)
  }
  const run = (action, opts = {}) => videoIndex({ folder, id: "p" }, { file, action, ...opts }, join(folder, "home"))
  return { run, path, folder }
}
test("V41-02 rotated VFR original frame, offset audio, quota, approval and dependents", { skip: !available }, async (t) => {
  const { run, path, folder } = fixture(t)
  const opts = { every: 1, cues: [{ startMs: 300, endMs: 400, text: "Héllo pause" }], authorized: true }
  const plan = await run("preview", opts)
  assert.equal(plan.used, 0)
  const built = await run("build", { ...opts, preview: plan.preview })
  assert.equal(built.state, "ready")
  assert.equal(Math.abs(built.probe.rotation), 90)
  assert.ok(built.probe.audio[0].start_pts > 0)
  const [hit] = (await run("search", { query: "PAUSE" })).hits
  assert.equal(hit.ptsIn * 10 * hit.timeBase[0], 3 * hit.timeBase[1])
  const jpeg = ff(
    "-i",
    path,
    "-vf",
    "select=eq(n\\,2),scale=160:-2",
    "-frames:v",
    "1",
    "-f",
    "image2pipe",
    "-c:v",
    "mjpeg",
    "-q:v",
    "3",
    "-threads",
    "1",
    "-",
  )
  assert.equal(hit.frameDigest, createHash("sha256").update(jpeg).digest("hex"))
  const frames = await run("expand", { handles: [hit.handle], adjacent: 2, images: 3, bytes: 100000, text: 20 })
  assert.equal(frames.frames.length, 3)
  assert.equal(transferFrames(frames.frames, { destination: "remote", approval: { destination: "other", images: 2, bytes: 1e6 } }).length, 0)
  assert.equal(transferFrames(frames.frames, { destination: "remote", approval: { destination: "remote", images: 2, bytes: 1e6 } }).length, 2)
  assert.equal(transferFrames(frames.frames, { destination: "remote", approval: { destination: "remote", images: 8, bytes: 1e6 } }).length, 3)
  assert.ok(readdirSync(join(folder, "home", "video-index"), { recursive: true }).some((f) => f.endsWith(".jpg")))
  const del = await run("inspect")
  assert.ok(del.dependents.length)
  await assert.rejects(run("delete", { preview: "fake" }))
  const st = statSync(path),
    data = readFileSync(path)
  data[data.length - 1] ^= 1
  writeFileSync(path, data)
  utimesSync(path, st.atime, st.mtime)
  assert.equal((await run("search")).state, "changed")
  await run("delete", { preview: del.preview })
  assert.deepEqual(readFileSync(path), data)
})
test("V41-02 verified resume after mid-shard cancellation, offline and remapped media", { skip: !available }, async (t) => {
  const { run, path, folder } = fixture(t)
  const opts = { every: 1, shardSize: 2 }
  const build = async (extra) => run("build", { ...opts, ...extra, preview: (await run("preview", { ...opts, ...extra })).preview })
  assert.equal((await build({ quota: 10 })).state, "quota")
  assert.equal((await build({ decoder: false })).state, "probe-only")
  const c = new AbortController()
  const partial = await build({
    signal: c.signal,
    onSample: (n) => {
      if (n === 6) c.abort()
    },
  })
  assert.equal(partial.state, "cancelled")
  assert.equal(partial.transcript, "absent")
  const dir = join(folder, "home", "video-index")
  const shards = readdirSync(dir, { recursive: true }).filter((x) => x.endsWith(".jsonl"))
  assert.equal(shards.length, 2)
  writeFileSync(join(dir, shards[1]), "damaged")
  assert.equal((await build({ resume: true })).reused, 1)
  renameSync(path, join(folder, "moved.mp4"))
  assert.equal((await run("search")).state, "offline")
  assert.ok((await run("search", { remap: "moved.mp4" })).hits.length)
})
test("V41-02 loads with Studio unavailable", async () => {
  const hooks = registerHooks({
    resolve(s, c, next) {
      assert.doesNotMatch(s, /\/edit\/|studio/i)
      return next(s, c)
    },
  })
  try {
    await import("../src/video-index.js?isolated")
  } finally {
    hooks.deregister()
  }
})

test("V41-02 cue boundaries between sparse samples, denied text and small budgets", { skip: !available }, async (t) => {
  const { run } = fixture(t)
  const cues = [{ startMs: 301, endMs: 302, text: "short" }]
  await assert.rejects(run("preview", { cues }), /Authorize/)
  const opts = { cues, authorized: true, tags: [{ startMs: 301, endMs: 304, text: "scene" }], confirmed: true }
  const plan = await run("preview", opts)
  await assert.rejects(run("build", { ...opts, every: 12, preview: plan.preview }), /Preview/)
  assert.equal((await run("build", { ...opts, preview: plan.preview })).state, "ready")
  const [hit] = (await run("search", { query: "scene short" })).hits
  assert.equal(hit.score, 2)
  assert.equal(hit.ptsIn * 10 * hit.timeBase[0], 3 * hit.timeBase[1])
  const { frames } = await run("expand", { handles: [hit.handle], images: 1, bytes: 1, text: 0 })
  assert.deepEqual(frames, [])
})

test("V41-02 Video project actions preview, build and remove locally", { skip: !available }, async (t) => {
  const { folder } = fixture(t)
  const { videoRoute } = await import("../plugins/video/index.js")
  const { addProject } = await import("../src/video-store.js")
  const home = mkdtempSync(join(tmpdir(), "index-home-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const { id } = addProject({ folder, name: "Index test" }, home)
  const routes = videoRoute({ home })
  const call = async (action, extra = {}) => {
    const result = await routes.page(
      new Request("http://local/api/kriya.video", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "index." + action, project: id, file: "take.mp4", ...extra }),
      }),
    )
    const json = await result.json()
    assert.equal(result.status, 200, json.error)
    return json
  }
  const plan = await call("preview")
  assert.equal((await call("build", { preview: plan.preview })).state, "ready")
  const info = await call("inspect")
  assert.ok(info.used > 0 && info.used <= info.quota)
  assert.equal((await call("delete", { preview: info.preview })).used, 0)
})

test("Audit V41-02 transfer excludes arbitrary payloads and unverified frame data", () => {
  const options = { destination: "remote", approval: { destination: "remote", images: 1, bytes: 1000 } }
  assert.deepEqual(transferFrames([{ jpeg: "unverified" }], options), [])
})
