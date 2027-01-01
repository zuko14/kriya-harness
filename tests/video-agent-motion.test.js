import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { chromium } from "playwright-core"
import { inspectMotion, previewMotion, checkMotion, rendererBuild } from "../src/video-motion.js"

const input = () => ({
  component: { width: 64, height: 48, layers: [{ id: "box", type: "canvas", rect: [2, 3, 12, 13], color: "#ff0000", velocity: [30, 0] }] },
  licenseRef: "original-owner",
  propsSchema: {},
  props: {},
  seed: 42,
  rate: [30000, 1001],
  frames: 3,
  rendererBuild,
  fontHashes: [],
  assetHashes: [],
  expectedBounds: { box: [0, 0, 24, 24] },
  allowedBlank: [],
})
const captures = () =>
  [0, 1, 2].map((index) => ({ index, hash: String(index).repeat(64), ready: true, blank: false, bounds: { box: [2, 3, 12, 13] } }))
const encoded = { pts: [0, 1001, 2002], end: 3003, timeBase: [1, 30000] }
test("V41-07 unseeded random motion and late font", () => {
  const repeat = captures().reverse()
  repeat[0].hash = "f".repeat(64)
  repeat[1].ready = false
  const result = checkMotion(input(), captures(), repeat, encoded)
  assert.ok(result.issues.includes("unstable:2"))
  assert.ok(result.issues.includes("late:1"))
})
test("V41-07 one blank, missing encoded frame, wrong PTS, missing bounds", () => {
  const seq = captures()
  seq[1].blank = true
  seq[2].bounds = {}
  const result = checkMotion(input(), seq, captures(), { ...encoded, pts: [0, 2002] })
  for (const issue of ["blank:1", "encoded-count", "pts:1", "bounds:2:box"]) assert.ok(result.issues.includes(issue))
})
test("V41-07 refuses raw scripts and requires exact review before sandbox launch", async () => {
  const job = input()
  assert.throws(() => inspectMotion({ ...job, component: { ...job.component, script: "Math.random()" } }))
  const review = inspectMotion(job)
  job.seed++
  assert.equal((await previewMotion(job, review.reviewHash)).state, "review-required")
})
test("V41-07 unavailable sandbox offers static inspection, no full proof", async () => {
  const job = input()
  const report = await previewMotion(job, inspectMotion(job).reviewHash, {
    launch: async () => {
      throw Error("unavailable")
    },
  })
  assert.equal(report.state, "unknown")
  assert.equal(report.fullFrame, false)
  assert.match(report.recovery, /static inspection/i)
})
test(
  "V41-07 isolated real renderer without Studio, deterministic seeks and sample downgrade",
  { skip: !existsSync(chromium.executablePath()) },
  async () => {
    const job = input()
    const review = inspectMotion(job).reviewHash
    const result = await previewMotion(job, review)
    assert.equal(result.state, "captured", JSON.stringify(result.issues))
    assert.equal(new Set(result.hashes).size, 3)
    assert.equal(result.fullFrame, false)
    const sample = await previewMotion(job, review, { sample: [0, 2] })
    assert.equal(sample.fullFrame, false)
    assert.equal(sample.state, "sample")
  },
)

import { mkdtempSync, rmSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerHooks } from "node:module"
import { hash } from "node:crypto"
import { inspectSequence } from "../src/video-motion.js"

test("V41-07 route inspects offline, requires human review and rejects changed bytes with Studio unavailable", async (t) => {
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (/(^|\/)studio(\/|$)/i.test(spec)) throw Error("Studio unavailable")
      return next(spec, ctx)
    },
  })
  t.after(() => hooks.deregister())
  const { videoRoute } = await import("../plugins/video/index.js")
  const { addProject } = await import("../src/video-store.js")
  const dir = mkdtempSync(join(tmpdir(), "motion-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, "home")
  const project = addProject({ folder: join(dir, "project"), create: true }, home).id
  const route = videoRoute({ home })
  const job = input()
  const send = (action, fields = {}) =>
    route.page(
      new Request("http://local/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project, job, action, ...fields }),
      }),
    )
  const { reviewHash: approval } = await (await send("motion.inspect")).json()
  assert.equal(approval, inspectMotion(job).reviewHash)
  assert.equal((await send("motion.preview", { approval })).status, 400)
  job.frames++
  assert.equal((await (await send("motion.preview", { approval, reviewed: true })).json()).state, "review-required")
})

test("V41-07 external sequence accepts declared PNG frames only", () => {
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/RkAAAAASUVORK5CYII="
  const seq = { tool: "Manim", rate: [24, 1], frames: 1, images: [image], hashes: [hash("sha256", Buffer.from(image, "base64"))] }
  assert.equal(inspectSequence(seq).fullFrame, false)
  assert.throws(() => inspectSequence({ ...seq, tool: "python" }))
  assert.throws(() => inspectSequence({ ...seq, images: [] }))
})

test("V41-07 real blank and encoded PTS, separate baseline per renderer", { skip: !existsSync(chromium.executablePath()) }, async (t) => {
  const job = input()
  job.component.layers[0].hidden = [1]
  const blank = await previewMotion(job, inspectMotion(job).reviewHash)
  assert.ok(blank.issues?.includes("blank:1"))
  job.allowedBlank = [1]
  const approval = inspectMotion(job).reviewHash
  const baseline = await previewMotion(job, approval)
  assert.equal(baseline.state, "captured")
  const foreign = await previewMotion(job, approval, { baseline: { ...baseline, reviewHash: "other" } })
  assert.equal(foreign.state, "baseline-required")
  const dir = mkdtempSync(join(tmpdir(), "motion-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const master = join(dir, "frames.mp4")
  if (["ffmpeg", "ffprobe"].some((tool) => spawnSync(tool, ["-version"]).status !== 0)) return t.skip("missing media tools")
  const encode = (frames) =>
    assert.equal(
      spawnSync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=size=64x48:rate=30000/1001",
        "-frames:v",
        String(frames),
        "-c:v",
        "mpeg4",
        master,
      ]).status,
      0,
    )
  encode(2)
  const missing = await previewMotion(job, approval, { master, baseline })
  assert.ok(missing.issues.includes("encoded-count"))
  encode(3)
  const black = await previewMotion(job, approval, { master, baseline })
  assert.ok(black.issues.includes("encoded-blank:0"))
  const last = await previewMotion(job, approval, { sample: [2] })
  const middle = await previewMotion(job, approval, { sample: [1] })
  const frames = Buffer.concat([baseline, middle, last].map((r) => Buffer.from(r.poster, "base64")))
  const actual = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "image2pipe", "-framerate", "30000/1001", "-i", "-", "-c:v", "mpeg4", master], {
    input: frames,
  })
  assert.equal(actual.status, 0, actual.stderr.toString())
  const complete = await previewMotion(job, approval, { master, baseline })
  assert.equal(complete.fullFrame, true, JSON.stringify(complete.issues))
})

test("Audit V41-03/07 motion route rejects a missing kit font before launching", async (t) => {
  const { videoRoute } = await import("../plugins/video/index.js")
  const { addProject, addStyle } = await import("../src/video-store.js")
  const { proposeKit, confirmKit } = await import("../src/video-kit.js")
  const dir = mkdtempSync(join(tmpdir(), "motion-kit-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, "home")
  const project = addProject({ folder: join(dir, "film"), create: true }, home).id
  const styles = [addStyle({ name: "style" }, { home }).id]
  const proposal = proposeKit(
    { project, kit: "film", owner: "owner", styles, targets: { fontHashes: { Body: "a".repeat(64) }, fontUseRef: "test" } },
    home,
  )
  confirmKit(proposal, proposal.digest, home)
  const response = await videoRoute({ home }).page(
    new Request("http://local/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "motion.inspect", project, job: input() }),
    }),
  )
  assert.equal(response.status, 400)
})
