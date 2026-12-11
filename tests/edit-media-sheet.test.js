import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { createProjects } from "../src/edit/host/projects.js"
import { findPhrase, isStill, mixPart, placeInOrder, placeOver, placeSound, placementOf, shelfOf, TRIM_MIN, trimPart, unplace } from "../studio/src/media.js"
import { planFixes } from "../studio/src/transcript.js"

// The Media sheet's pure helpers, the transcript's run fix and the Host turning a person's photo into a clip
// (owner's brief 2026-12-11, behind editing.assembly). No model.

const FLICKS = 705_600_000
const photo = { id: "a5", kind: "video", path: "/f/lab.png", facts: { width: 1600, height: 1200 } }

test("a photo is a picture with no length, wherever the Host put it; web finds and sounds have their own shelves", () => {
  assert.equal(isStill(photo), true)
  assert.equal(isStill({ kind: "video", facts: { width: 1920, duration: 5 * FLICKS } }), false)
  assert.equal(isStill({ kind: "video", facts: { width: 1920, height: 1536, duration: 28_224_000 } }), true, "a JPEG probes as one frame (0.04 s): still a photo")
  assert.equal(isStill({ kind: "image" }), true)
  assert.equal(shelfOf(photo), "photo")
  assert.equal(shelfOf({ kind: "audio", path: "/f/song.wav", facts: { duration: FLICKS } }), "sound")
  assert.equal(shelfOf({ kind: "video", path: "/p/media/found-0123456789abcdef.mp4", facts: { width: 1, duration: FLICKS } }), "web")
  assert.equal(shelfOf({ kind: "video", path: "/f/talk.mp4", facts: { width: 1, duration: FLICKS } }), "clip")
})

test("placing in order adds once and moves; over a part needs a part in order; a photo keeps its seconds", () => {
  let parts = placeInOrder([], "a1", 0)
  parts = placeInOrder(parts, "a2", 1)
  assert.deepEqual(parts.map((p) => p.asset), ["a1", "a2"])
  parts = placeInOrder(parts, "a2", 0)
  assert.deepEqual(parts.map((p) => p.asset), ["a2", "a1"], "moved, not copied")
  const host = parts.find((p) => p.asset === "a1").id
  assert.equal(placeOver(parts, "a3", { host: "nope", where: "start" }), null)
  const over = placeOver(parts, "a5", { host, where: "middle", seconds: 6, photo: true })
  const part = over.find((p) => p.asset === "a5")
  assert.deepEqual([part.use, part.at, part.to, part.why], ["over", { part: host, where: "middle" }, 6 * FLICKS, "person"])
  assert.deepEqual(placementOf(over, "a5").use, "over")
  assert.equal(unplace(over, "a5").some((p) => p.asset === "a5"), false)
  const sung = placeSound(placeSound(over, "a3", {}), "a4", { replaces: ["a3"] })
  assert.deepEqual(sung.filter((p) => p.use === "sound").map((p) => p.asset), ["a4"], "a new song replaces the old one")
})

test("a phrase is found with its last word half typed", () => {
  const words = ["Google", "DeepMind", "just", "dropped"].map((text, i) => ({ id: `a1:w${i}`, asset: "a1", text, start: i * FLICKS, end: (i + 1) * FLICKS }))
  const [hit] = findPhrase(words, "google deepmi")
  assert.equal(hit.word.id, "a1:w0")
  assert.equal(findPhrase(words, "nothing here").length, 0)
})

test("a run typed again changes only the words that changed, and never drops one", () => {
  const run = (text) => text.split(" ").map((t, i) => ({ id: `a1:w${i}`, text: t }))
  assert.deepEqual(planFixes(run("model called SailGamma."), "model called C2S-Scale Gemma."), { fixes: [{ word: "a1:w2", text: "C2S-Scale Gemma." }] })
  assert.deepEqual(planFixes(run("google deepmind"), "Google DeepMind"), { fixes: [{ word: "a1:w0", text: "Google" }, { word: "a1:w1", text: "DeepMind" }] })
  assert.deepEqual(planFixes(run("the cat sat"), "the big cat sat"), { fixes: [{ word: "a1:w0", text: "the big" }] })
  assert.deepEqual(planFixes(run("same words"), "same words"), { fixes: [] })
  assert.match(planFixes(run("a Cell Gemma"), "C2S Gemma").error, /needs 2 words/)
  assert.match(planFixes(run("x"), "   ").error, /Delete/)
  assert.match(planFixes(run("x"), "y".repeat(61)).error, /too long/)
})

test("the Host turns a person's photo placed over a part into a clip of the seconds asked, once", async (t) => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" })
  } catch {
    return t.skip("no ffmpeg")
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kh-still-")))
  const image = join(dir, "lab.png")
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=teal:s=640x480", "-frames:v", "1", image])
  const projects = createProjects({ home: join(dir, "home"), roots: [dir], scheduler: null, tools: async () => ({}) })
  const added = []
  const self = { addAsset: async (state, path) => (added.push(path), state.log.current.assets.push({ id: `a${9 + added.length}`, path }), state.log.current.assets.at(-1)) }
  const state = { folder: dir, log: { current: { assets: [{ id: "a1", kind: "video", path: join(dir, "talk.mp4"), facts: { width: 1, duration: FLICKS } }, { ...photo, path: image, fingerprint: "abcdef0123456789ff" }] } } }
  const order = { version: 1, parts: [{ id: "p1", asset: "a1", use: "whole" }, { id: "p2", asset: "a5", use: "over", to: 3 * FLICKS, at: { part: "p1", where: "middle" } }] }
  const replayed = await projects.stillParts.call(self, state, order, "9:16", { replay: true })
  assert.deepEqual(replayed.parts, order.parts, "a replay writes nothing")
  const made = await projects.stillParts.call(self, state, order, "9:16")
  assert.equal(added.length, 1)
  assert.match(added[0], /kriya-still-abcdef0123456789-1080x1920-3s\.mp4$/)
  const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", added[0]], { encoding: "utf8" }))
  assert.ok(Math.abs(seconds - 3) < 0.2, `${seconds}`)
  assert.deepEqual(made.parts[1], { id: "p2", asset: "a10", use: "over", at: { part: "p1", where: "middle" } })
  assert.deepEqual(made.parts[0], order.parts[0])
  await projects.stillParts.call(self, state, order, "9:16")
  assert.equal(added.length, 1, "a remake reuses the clip")
})

test("trim and mix in Media (step 5): a stretch in flicks, the whole file takes it away; a mix writes only what differs", () => {
  const parts = [{ id: "p1", asset: "a1", use: "whole" }, { id: "p2", asset: "m1", use: "sound" }]
  const ten = 10 * FLICKS
  assert.deepEqual(trimPart(parts, "p1", 2 * FLICKS, 6 * FLICKS, ten)[0], { id: "p1", asset: "a1", use: "whole", from: 2 * FLICKS, to: 6 * FLICKS })
  assert.deepEqual(trimPart(parts, "p1", 0, 6 * FLICKS, ten)[0], { id: "p1", asset: "a1", use: "whole", to: 6 * FLICKS }, "a start at 0 isn't written")
  const trimmed = trimPart(parts, "p1", 2 * FLICKS, 6 * FLICKS, ten)
  assert.deepEqual(trimPart(trimmed, "p1", 0, ten, ten)[0], parts[0], "the whole file is no stretch")
  assert.deepEqual(trimPart(trimmed, "p1", FLICKS, FLICKS + TRIM_MIN - 1, ten)[0], parts[0], "under half a second is no stretch")
  assert.equal(trimPart(parts, "p1", 2 * FLICKS, 6 * FLICKS, ten)[1], parts[1], "other parts are the same objects")
  // The mix
  assert.deepEqual(mixPart(parts, "p2", {})[1], parts[1], "the usual mix writes nothing")
  assert.deepEqual(mixPart(parts, "p2", { level: -6.2, fadeIn: 0, fadeOut: 2, duck: -18 })[1].mix, { level: -6, fadeIn: 0, fadeOut: 2 * FLICKS, duck: -18 })
  assert.deepEqual(mixPart(parts, "p2", { level: 40, fadeOut: 99, duck: -7 })[1].mix, { level: 6, fadeOut: 10 * FLICKS }, "clamped; an unknown dip is the normal one")
  assert.deepEqual(mixPart(parts, "p2", { duck: 0 })[1].mix, { duck: 0 }, "no dip is a choice, so it's written")
  assert.equal(mixPart(parts, "p1", { level: -6 })[0], parts[0], "a picture has no mix")
  const mixed = mixPart(parts, "p2", { level: -6 })
  assert.equal(mixPart(mixed, "p2", {})[1].mix, undefined, "reset takes the mix away")
})
