import test from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs"
import { addProject, addStyle } from "../src/video-store.js"
import { noteCampaign } from "../src/video-session.js"
import { videoRights } from "../src/video-rights.js"
import { proposeKit, confirmKit, rebindKit } from "../src/video-kit.js"
import { registerHooks } from "node:module"
// Deny Studio at module resolution for the entire suite, including transitive dependencies.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/(?:^|\/)(?:edit|studio)(?:[./-]|$)/i.test(specifier)) throw Error("Studio unavailable")
    return next(specifier, context)
  },
})
const { mapCues, planPack, stagePack, promotePack } = await import("../src/video-pack.js")
test.after(() => hooks.deregister())
const hash = (b) => createHash("sha256").update(b).digest("hex")
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pack-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home"),
    { id: project, folder } = addProject({ folder: join(root, "project"), create: true }, home)
  const styles = [addStyle({ name: "look" }, { home }).id]
  const kit = () => {
    const p = proposeKit({ project, styles, kit: "series", owner: "Ada", targets: {} }, home)
    return confirmKit(p, p.digest, home)
  }
  const first = kit(),
    campaign = "c123abc"
  noteCampaign(project, campaign, home)
  function file(kind, path, bytes) {
    writeFileSync(join(folder, path), bytes)
    return { kind, path, hash: hash(bytes) }
  }
  const media = file("source", "a.mov", "original")
  const vtt = file("vtt", "en.vtt", "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi\n")
  const thumb = file(
    "thumbnail",
    "cover.png",
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64")
  )
  writeFileSync(join(folder, "footage/photo.png"), readFileSync(join(folder, thumb.path)))
  const scope = { variant: "film", event: "day", channel: "site", territory: "US", use: "editorial", realEvent: true }
  const rights = (x) => videoRights({ project, ...x }, home)
  const register = (expires) =>
    rights({
      action: "import",
      originals: { photo: "footage/photo.png" },
      items: [
        {
          sourceId: "photo",
          canonicalPage: "https://example.org/photo",
          originKind: "owned",
          creator: "Ada",
          place: "here",
          event: "day",
          licenseRef: "mine",
          termsDigest: hash("terms"),
          credit: "Ada",
          releaseState: "cleared",
          captureWindow: ["2020-01-01", "2020-01-02"],
          expires,
          permittedUses: ["editorial"],
          territories: ["US"],
        },
      ],
    })
  const review = register("2099-01-01").items[0].review
  rights({ action: "approve", ids: ["photo"], scope, confirm: true, review, reviewer: "Ada" })
  const input = {
    project,
    campaign,
    variant: "film",
    target: "master",
    sourceMap: [{ ...media, start: 0, end: 2000 }],
    duration: 2000,
    cues: [{ source: "a.mov", start: 0, end: 1000, text: "Hi" }],
    scope,
    rightsIds: ["photo"],
    requiredFiles: [vtt, thumb],
    reviewed: true,
  }
  return { home, input, folder, register, kit, first, plan: () => planPack(input, home) }
}
test("V41-06 half-open cues split and incomplete quotes need review", () => {
  const cues = mapCues(
    [
      { path: "a", start: 100, end: 200 },
      { path: "a", start: 200, end: 300 },
    ],
    [
      { source: "a", text: "quote", start: 0, end: 250 },
      { source: "a", text: "outside", start: 300, end: 400 },
    ]
  )
  assert.deepEqual(
    cues.map((x) => [x.start, x.end, x.incomplete]),
    [
      [0, 100, true],
      [100, 150, true],
    ]
  )
})
test("V41-06 trim invalidates timing but preserves thumbnail", async (t) => {
  const { input, plan, home, folder } = fixture(t),
    before = plan()
  const stage = await stagePack(before, Object.keys(before.checks), home)
  input.sourceMap[0].start = 100
  input.duration -= 100
  const after = plan()
  assert.notEqual(after.checks["en.vtt"], before.checks["en.vtt"])
  assert.equal(after.checks["cover.png"], before.checks["cover.png"])
  await assert.rejects(() => promotePack(before, stage, home), /stale/i)
  assert.ok(after.mapped[0].incomplete)
  const trimmed = "WEBVTT\n\n00:00:00.000 --> 00:00:00.900\nHi\n"
  writeFileSync(join(folder, "en.vtt"), trimmed)
  input.requiredFiles[0].hash = hash(trimmed)
  rmSync(join(folder, "cover.png"))
  const revised = plan()
  await stagePack(revised, ["en.vtt"], home, stage)
  assert.equal(revised.receiptHashes["cover.png"], before.receiptHashes["cover.png"])
  const delivery = await promotePack(revised, stage, home)
  assert.equal(readFileSync(join(delivery, "en.vtt"), "utf8"), trimmed)
})
test("V41-06 case-folded duplicate destinations refused", (t) => {
  const { input, plan } = fixture(t)
  input.requiredFiles.push({ ...input.requiredFiles[0], path: "EN.VTT" })
  assert.throws(plan, /duplicate/i)
})
test("V41-06 missing VTT and interrupted staging never promote", async (t) => {
  const { plan, home, folder } = fixture(t),
    p = plan()
  const stage = await stagePack(p, ["cover.png"], home)
  await assert.rejects(() => promotePack(p, stage, home))
  rmSync(join(folder, "en.vtt"))
  await assert.rejects(() => stagePack(p, ["en.vtt"], home, stage))
  assert.ok(existsSync(join(stage, "cover.png")))
})
test("V41-06 expired thumbnail credit blocks promotion", async (t) => {
  const { plan, home, register } = fixture(t),
    p = plan()
  const stage = await stagePack(p, Object.keys(p.checks), home)
  register("2020-03-01")
  await assert.rejects(() => promotePack(p, stage, home), /expired/i)
})
test("V41-06 Studio unavailable, independent local promotions preserve earlier versions and refuse stale bindings", async (t) => {
  const { plan, home, input, first, kit } = fixture(t),
    p = plan()
  const stage = () => stagePack(p, Object.keys(p.checks), home)
  const a = await promotePack(p, await stage(), home),
    b = await promotePack(p, await stage(), home)
  assert.notEqual(a, b)
  assert.ok(existsSync(join(a, "en.vtt")))
  const pending = await stage()
  rebindKit({ project: input.project, campaign: input.campaign, from: first.hash, to: kit().hash }, home)
  await assert.rejects(() => promotePack(p, pending, home), /stale/i)
})
test("V41-06 cross-variant receipts agree before a single promotion", async (t) => {
  const { home, input, folder } = fixture(t)
  writeFileSync(join(folder, "story.txt"), "story")
  const other = {
    ...input,
    variant: "short",
    target: "shorts",
    rightsIds: [],
    requiredFiles: [{ path: "story.txt", hash: hash("story"), kind: "description" }],
  }
  const family = planPack([input, other], home)
  const stage = await stagePack(family, ["cover.png", "en.vtt"], home)
  await assert.rejects(() => promotePack(family, stage, home))
  await stagePack(family, ["story.txt"], home, stage)
  const v = await promotePack(family, stage, home)
  assert.ok(existsSync(join(v, "story.txt")) && existsSync(join(v, "cover.png")))
})
test("V41-06 chapter order, unpaid intents, changed bytes and wrong subtitle text block delivery", async (t) => {
  const { home, input, folder, plan } = fixture(t)
  input.chapters = [
    { start: 900, title: "B" },
    { start: 0, title: "A" },
  ]
  assert.throws(plan, /order/)
  input.chapters = []
  input.paid = ["missing"]
  await assert.rejects(() => stagePack(plan(), ["en.vtt"], home), /Reconcile/)
  input.paid = []
  writeFileSync(join(folder, "en.vtt"), "wrong")
  await assert.rejects(() => stagePack(plan(), ["en.vtt"], home), /hash/)
  input.requiredFiles[0].hash = hash("wrong")
  await assert.rejects(() => stagePack(plan(), ["en.vtt"], home), /Caption/)
})
test("V41-06 unmeasured master cannot supply its own clean receipt", async (t) => {
  const { input, plan, home } = fixture(t)
  const file = { ...input.sourceMap[0], kind: "master" }
  input.requiredFiles = [file]
  input.preflights = { [file.path]: { clean: true, decoded: { digest: file.hash, state: "decoded", pts: [0], end: 2, timeBase: [1, 1] } } }
  const p = plan()
  input.preflights[file.path].cutHash = p.cutHash
  await assert.rejects(() => stagePack(plan(), [file.path], home), /preflight/)
})

test("Audit H41-07 V41-01/03/04/06 real cuts, rights, interrupted campaign and promoted master", async (t) => {
  const { spawnSync } = await import("node:child_process")
  const { coordinator, reconcileEffect } = await import("../src/campaign-fence.js")
  const { preflight, normalizeOTIO, confirmImport } = await import("../src/video-bridges.js")
  if (["ffmpeg", "ffprobe"].some((bin) => spawnSync(bin, ["-version"]).status !== 0)) {
    if (process.env.KRIYA_REQUIRE_MEDIA === "1") assert.fail("Required media tools unavailable")
    return t.skip("media tools unavailable")
  }
  const { home, folder, input, plan } = fixture(t)
  const file = join(folder, "film.mov")
  const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=24:duration=2", "-c:v", "mpeg4", file])
  assert.equal(made.status, 0, made.stderr.toString())
  const bytes = readFileSync(file)
  writeFileSync(join(folder, "a.mov"), bytes)
  const sourceHash = hash(bytes)
  input.sourceMap[0].hash = sourceHash
  const range = { start_time: { rate: 24, value: 0 }, duration: { rate: 24, value: 48 } }
  const clip = {
    OTIO_SCHEMA: "Clip.1",
    source_range: range,
    media_reference: {
      OTIO_SCHEMA: "ExternalReference.1",
      target_url: "/Volumes/Reel/a.mov",
      metadata: { sourceHash },
      available_range: range,
    },
  }
  const otio = {
    OTIO_SCHEMA: "Timeline.1",
    metadata: { kriya: { profile: "otio-cuts", rateNum: 24, rateDen: 1, dropFrame: false, displaySize: [96, 64], pixelAspect: [1, 1] } },
    tracks: { OTIO_SCHEMA: "Stack.1", children: [{ OTIO_SCHEMA: "Track.1", kind: "Video", children: [clip] }] },
  }
  const check = (sourceMap) =>
    preflight({ approved: normalizeOTIO(otio), otio, sourceMap, master: file, roots: { "/Volumes/Reel": folder } })
  for (const diff of [{ hash: "a".repeat(64) }, { start: 100, end: 2100 }]) {
    const bad = await check([{ ...input.sourceMap[0], ...diff }])
    assert.ok(bad.issues.includes("source-map"))
    assert.equal(bad.clean, false)
  }
  const result = await check(input.sourceMap)
  assert.equal(result.clean, true, JSON.stringify(result.issues))
  const receipt = confirmImport(result, { build: "fixture", observation: "synthetic acceptance", omissions: [] })
  input.preflights = { "film.mov": receipt }
  input.requiredFiles.push({ path: "film.mov", kind: "master", hash: sourceHash })
  // HXR-486 exercise the JSON boundary too. Keep decode identity inside the host.
  const { videoRoute } = await import("../plugins/video/index.js")
  const { page } = videoRoute({ home })
  const post = async (action, fields) => {
    const response = await page(new Request("http://local/", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, project: input.project, ...fields }) }))
    const body = await response.json()
    assert.equal(response.status, 200, body.error)
    return body
  }
  const measured = await post("otio.preflight", { approved: normalizeOTIO(otio), otio, master: "film.mov",
    sourceMap: input.sourceMap, sourceRoot: "/Volumes/Reel" })
  assert.equal(measured.report.import, "pending")
  // HXR-504 a measured master can stage, but only a human-confirmed import may promote.
  const pendingPlan = await post("pack.plan", { input: { ...input, preflights: { "film.mov": measured.id } } })
  await post("pack.stage", { id: pendingPlan.id, paths: Object.keys(pendingPlan.plan.checks) })
  const denied = await page(new Request("http://local/", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "pack.promote", project: input.project, id: pendingPlan.id, confirmed: true }) }))
  assert.equal(denied.status, 400)
  assert.match((await denied.json()).error, /Confirm editor import/)
  const human = await post("otio.confirm", { id: measured.id, build: "fixture", observation: "synthetic acceptance", omissions: [] })
  assert.equal(human.report.import, "confirmed")
  const delivery = await post("pack.plan", { input: { ...input, preflights: { "film.mov": human.id } } })
  await post("pack.stage", { id: delivery.id, paths: Object.keys(delivery.plan.checks) })
  const promoted = await post("pack.promote", { id: delivery.id, confirmed: true })
  assert.deepEqual(readFileSync(join(promoted.version, "film.mov")), bytes)
  const pack = plan()
  const dir = await stagePack(pack, Object.keys(pack.checks), home)
  const writer = coordinator(home)
  assert.ok(writer.mine())
  const id = writer.intent(input.campaign, "render", "local", [], [])
  writer.leave()
  await assert.rejects(promotePack(pack, dir, home), /pending/)
  reconcileEffect(home, input.campaign, "render", id)
  const final = await promotePack(pack, dir, home)
  assert.deepEqual(readFileSync(join(final, "film.mov")), bytes)
})

test("Audit V41-06 thumbnail attribution cannot turn a text file into a picture", async (t) => {
  const { input, folder, home, plan } = fixture(t)
  const thumb = input.requiredFiles[1]
  thumb.originalHash = thumb.hash
  writeFileSync(join(folder, thumb.path), "wrong format")
  thumb.hash = hash("wrong format")
  await assert.rejects(stagePack(plan(), [thumb.path], home), /thumbnail/i)
})
