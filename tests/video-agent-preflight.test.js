import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { normalizeOTIO, compareCuts, relink } from "../src/video-interchange.js"
import { preflight, decodeMaster, confirmImport } from "../src/video-preflight.js"
const sourceHash = createHash("sha256").update("one").digest("hex")
const profile = { profile: "otio-cuts", rateNum: 24, rateDen: 1, dropFrame: false, displaySize: [96, 64], pixelAspect: [1, 1], fontHashes: [] }
const range = (start, length) => ({ start_time: { value: start, rate: 24 }, duration: { value: length, rate: 24 } })
function cut() {
  const clip = {
    OTIO_SCHEMA: "Clip.2",
    source_range: range(1, 24),
    media_references: {
      DEFAULT_MEDIA: {
        OTIO_SCHEMA: "ExternalReference.1",
        target_url: "file:///Volumes/Disk/take.mov",
        available_range: range(0, 30),
        metadata: { sourceHash, reel: "A" },
      },
    },
    active_media_reference_key: "DEFAULT_MEDIA",
  }
  return {
    OTIO_SCHEMA: "Timeline.1",
    metadata: { kriya: profile },
    tracks: { OTIO_SCHEMA: "Stack.1", children: [{ OTIO_SCHEMA: "Track.1", kind: "Video", children: [clip] }] },
  }
}
test("V41-04 exact cuts, first difference, invalid ranges and omissions", () => {
  const obj = cut(),
    approved = normalizeOTIO(obj),
    clips = obj.tracks.children[0].children
  clips[0].source_range = range(1, 23)
  assert.equal(compareCuts(approved, normalizeOTIO(obj)).firstDifferingFrame, 23)
  clips[0].source_range = range(8, 24)
  assert.throws(() => normalizeOTIO(obj), /range/)
  clips[0].source_range = range(1, 24)
  clips.push({ OTIO_SCHEMA: "Transition.1" })
  assert.ok(normalizeOTIO(obj).omissions.length)
  clips.push({ OTIO_SCHEMA: "Gap.1", source_range: range(0, 1) })
  assert.throws(() => normalizeOTIO(obj), /gap/)
  clips.pop()
  const other = structuredClone(clips[0])
  other.media_references.DEFAULT_MEDIA.metadata.sourceHash = "a".repeat(64)
  clips.push(other)
  assert.throws(() => normalizeOTIO(obj), /reel/)
  delete clips[0].media_references
  assert.throws(() => normalizeOTIO(obj), /reference/)
})
test("V41-04 explicit cross-OS roots, missing, duplicate basename and font", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "map-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const from of ["/Volumes/Disk", "/mnt/disk", "D:\\Disk"]) {
    const obj = cut()
    obj.tracks.children[0].children[0].media_references.DEFAULT_MEDIA.target_url = from + "/take.mov"
    const links = () => relink(normalizeOTIO(obj), { roots: { [from]: root } })
    rmSync(join(root, "take.mov"), { force: true })
    assert.deepEqual((await links()).issues, ["missing-media"])
    writeFileSync(join(root, "take.mov"), "two")
    assert.deepEqual((await links()).issues, ["media-hash"])
    writeFileSync(join(root, "take.mov"), "one")
    assert.deepEqual((await links()).issues, [])
  }
  assert.ok((await relink({ ...normalizeOTIO(cut()), fontHashes: [sourceHash] }, { roots: {} })).issues.includes("missing-font"))
})
let tools = true
try {
  for (const bin of ["ffprobe", "ffmpeg"]) execFileSync(bin, ["-version"])
} catch (error) {
  if (process.env.KRIYA_REQUIRE_MEDIA === "1") throw error
  tools = false
}
test("V41-04 decoded master, limits, silence and pending import", { skip: !tools }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "master-")),
    path = join(root, "out.mov")
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const make = (input) =>
    execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=96x64:rate=24:duration=1",
      "-f",
      "lavfi",
      "-i",
      input,
      "-t",
      "1",
      "-c:v",
      "mpeg4",
      "-c:a",
      "pcm_s16le",
      path,
    ])
  make("sine=frequency=1000")
  writeFileSync(join(root, "take.mov"), "one")
  const otio = cut(),
    approved = normalizeOTIO(otio)
  const run = (policy) => preflight({ otio, approved, roots: { "/Volumes/Disk": root }, master: path, policy: { audioStreams: 1, ...policy } })
  const result = await run({})
  assert.deepEqual(result.issues, [])
  assert.equal(result.import, "pending")
  assert.equal(result.clean, true)
  assert.throws(() => confirmImport(result, { build: "1" }))
  assert.equal(confirmImport(result, { build: "Editor 1", observation: "human checked all cuts", omissions: [] }).import, "confirmed")
  const bad = await run({ maxLUFS: -50, maxTruePeak: -40, pixelAspect: [2, 1] })
  for (const issue of ["loudness", "true-peak", "aspect"]) assert.ok(bad.issues.includes(issue))
  make("anullsrc")
  assert.equal((await decodeMaster(path)).audio[0].lufs, null)
  writeFileSync(path, "broken")
  assert.equal((await decodeMaster(path)).state, "unreadable")
})

test("V41-04 fractional rate labeled exact, refuses drop-frame disagreement and unsafe relinks", async () => {
  const obj = cut(),
    clip = obj.tracks.children[0].children[0]
  obj.metadata.kriya = { ...profile, rateNum: 30000, rateDen: 1001, dropFrame: true }
  for (const range of [clip.source_range, clip.media_references.DEFAULT_MEDIA.available_range]) {
    for (const t of Object.values(range)) t.rate = 30000 / 1001
  }
  const a = normalizeOTIO(obj)
  assert.equal(a.rounding, "exact-only")
  obj.metadata.kriya.dropFrame = false
  assert.deepEqual(compareCuts(a, normalizeOTIO(obj)).issues, ["dropFrame"])
  clip.effects = [{ OTIO_SCHEMA: "LinearTimeWarp.1", time_scalar: 2 }]
  assert.ok(normalizeOTIO(obj).omissions.includes("LinearTimeWarp"))
  clip.source_range.duration.value = 2.5
  assert.throws(() => normalizeOTIO(obj), /grid/)
  a.tracks[0].cuts[0].url = "file:///Volumes/Disk/%2e%2e/take.mov"
  assert.deepEqual((await relink(a, { roots: { "/Volumes/Disk": tmpdir() } })).issues, ["missing-media"])
})

test("Audit V41-04 fabricated or altered reports cannot confirm an editor import", () => {
  const fake = { clean: true, actual: { omissions: [] }, decoded: { digest: sourceHash } }
  assert.throws(() => confirmImport(fake, { build: "x", observation: "reviewed", omissions: [] }))
})
