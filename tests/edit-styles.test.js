import assert from "node:assert/strict"
import { mkdtempSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply } from "../src/edit/core/ops.js"
import { newProject } from "../src/edit/core/project.js"
import { heldOk, planCut, PLAN_SCHEMA } from "../src/edit/director/plan.js"
import { createHandler } from "../src/edit/host/server.js"
import { cleanSettings, createStyles, MAX_STYLES } from "../src/edit/host/styles.js"
import { projectFacts } from "../studio/src/memory.js"
import { chipsOf, planStyleOf } from "../studio/src/presets.js"

// Styles and the Director's memory (owner's brief 2026-12-11, behind editing.assembly): a saved setup is choices
// only, kept on this computer; an applied one holds over the model's plan, and the person's words still win. No model.

const FLICKS = 705_600_000
const home = () => mkdtempSync(join(tmpdir(), "kh-styles-"))

test("a Style keeps only known choices that pass their check; one starts every project; up to the limit", () => {
  assert.deepEqual(cleanSettings({ format: "16:9", seconds: 45, captions: "karaoke", ink: "#ff00aa", genre: "explainer", path: "/etc/passwd", music: "rm -rf /", accent: "red", seconds2: 1 }), { format: "16:9", seconds: 45, captions: "karaoke", ink: "#ff00aa", genre: "explainer" })
  assert.deepEqual(cleanSettings({ format: "2:1", genre: "nope", seconds: 4.5, voice: "loud" }), {})
  const styles = createStyles({ home: home(), now: () => "t" })
  assert.equal(styles.save({ name: "  ", settings: {} }).error, "A Style needs a name.")
  const a = styles.save({ name: "Reels <b>", settings: { format: "9:16" }, isDefault: true })
  const b = styles.save({ name: "YouTube", settings: { format: "16:9" }, isDefault: true })
  assert.deepEqual(b.styles.map((s) => [s.name, s.isDefault]), [["Reels b", false], ["YouTube", true]], "one default; markup dropped from the name")
  assert.ok(b.genres.some((g) => g.id === "explainer" && g.label))
  const replaced = styles.save({ id: a.saved, name: "Reels", settings: { format: "4:5" } })
  assert.equal(replaced.styles.find((s) => s.id === a.saved).settings.format, "4:5")
  assert.equal(styles.save({ id: "s000", name: "x", settings: {} }).error, "That Style isn't there any more.")
  assert.equal(styles.remove(b.saved).styles.length, 1)
  assert.equal(styles.remove("nope"), null)
  for (let i = 1; i < MAX_STYLES; i++) styles.save({ name: `S${i}`, settings: {} })
  assert.match(styles.save({ name: "one more", settings: {} }).error, /Up to 40/)
})

test("the Styles routes: off, none; on, the person's own; the device channel can't write them", async () => {
  let on = false
  const dir = home()
  const handle = createHandler({ home: dir, roots: [], projects: { features: async () => ({ assembly: on }) }, jobs: {}, tavi: {}, tools: async () => ({}), tokenTtlMs: 1000, port: () => 1, onActivity() {}, onStop() {}, sse: new Set(), log() {}, pid: 1 })
  const call = async (method, url, body) => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    const req = { method, url, headers: { "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield* chunks } }
    const res = { status: 0, body: "", headersSent: false, setHeader() {}, writeHead(status) { this.status = status; this.headersSent = true }, write(c) { this.body += c }, end(c = "") { this.body += c }, destroy() {} }
    await handle(req, res, true)
    return { status: res.status, value: res.body ? JSON.parse(res.body) : null }
  }
  assert.equal((await call("GET", "/styles")).status, 404, "off: there are none")
  on = true
  assert.deepEqual((await call("GET", "/styles")).value.styles, [])
  assert.equal((await call("POST", "/styles", { name: "Mine", settings: {} })).status, 403, "only the person saves a Style")
  assert.equal((await call("DELETE", "/styles/s1")).status, 403)
  createStyles({ home: dir }).save({ name: "Mine", settings: { format: "1:1" } })
  assert.equal((await call("GET", "/styles")).value.styles[0].settings.format, "1:1")
  if (process.platform !== "win32") assert.equal(statSync(join(dir, "edit", "styles.json")).mode & 0o077, 0, "only the person's account reads it")
})

function take() {
  const sentences = ["Hello and welcome back to the channel today.", "Insulin lets glucose move from the blood into cells.", "That was what I wanted to explain to you now."]
  const words = []
  const out = []
  let t = 0
  sentences.forEach((sentence, s) => {
    const first = words.length
    for (const text of sentence.split(" ")) {
      words.push({ id: `a1:w${words.length}`, asset: "a1", text, start: Math.round(t * FLICKS), end: Math.round((t + 0.36) * FLICKS), flags: [] })
      t += 0.4
    }
    out.push({ id: `a1:s${s}`, asset: "a1", firstWord: words[first].id, lastWord: words.at(-1).id, start: words[first].start, end: words.at(-1).end, score: 1 })
    t += 0.5
  })
  const index = { words, sentences: out, takes: [], shots: [], faces: [], subjects: {}, beats: [], bars: [], zeroCrossings: [], timestamps: [] }
  const facts = { width: 1920, height: 1080, hasAudio: true, duration: Math.round((t + 1) * FLICKS), vfr: false, fps: { n: 30, d: 1 }, color: { primaries: "bt709", transfer: "bt709", range: "tv", tagged: true, hdr: false } }
  return { index, project: apply(newProject({ id: "p", name: "T" }), [{ op: "add_asset", id: "a1", kind: "video", fingerprint: "f", path: "take.mov", linked: true, rights: "own", facts }], { author: "code" }).project }
}
const model = (value) => async () => ({ value, source: "model", calls: 1 })

test("an applied Style holds over the model's plan; the person's words still win; with none, the plan is as it was", async () => {
  const { index, project } = take()
  const answer = { say: "A cut.", steps: ["Cut it"], genre: "opinion", settings: { captions: "karaoke", grade: "vivid", music: "upbeat" } }
  const style = planStyleOf({ genre: "explainer", captions: "clean", grade: "warm", music: "", voice: "clean" })
  assert.deepEqual(style, { genre: "explainer", captions: "clean", grade: "warm", music: "none", cleanVoice: true })
  const held = await planCut({ ask: model(answer), project, index, text: "edit this", playbooks: true, choices: { format: "16:9", style } })
  assert.deepEqual([held.settings.genre, held.settings.captions, held.settings.grade, held.settings.music, held.settings.cleanVoice], ["explainer", "clean", "warm", "none", true])
  const said = await planCut({ ask: model(answer), project, index, text: "edit this with a cinematic look", playbooks: true, choices: { style } })
  assert.equal(said.settings.grade, "cinematic", "what the person says wins")
  const free = await planCut({ ask: model(answer), project, index, text: "edit this", playbooks: true, choices: {} })
  assert.deepEqual([free.settings.genre, free.settings.captions, free.settings.grade], ["opinion", "karaoke", "vivid"], "no Style: the model's plan")
  const odd = await planCut({ ask: model(answer), project, index, text: "edit this", playbooks: true, choices: { style: { genre: "nope", captions: "rm -rf /", grade: "warm", format: "1:1" } } })
  assert.deepEqual([odd.settings.genre, odd.settings.captions, odd.settings.grade], ["opinion", "karaoke", "warm"], "only values the schema allows")
  const fields = PLAN_SCHEMA.properties.settings.properties
  assert.equal(heldOk(fields, "format", "1:1"), false)
  assert.equal(heldOk(fields, "seconds", 4), false)
  assert.equal(heldOk(fields, "seconds", 45), true)
})

test("a Style reads as chips; the memory panel says what the project holds, from code", () => {
  const chips = chipsOf({ genre: "explainer", format: "16:9", seconds: 45, captions: "karaoke", grade: "warm", music: "generated:calm", voice: "clean", titles: true }, [{ id: "explainer", label: "Science or explainer" }])
  assert.deepEqual(chips, ["Science or explainer", "16:9 wide", "45 s", "Karaoke captions", "Warm", "Calm music", "Clean voice", "Title cards"])
  const facts = projectFacts({
    assets: [{ id: "a1", path: "/f/talk.mp4", role: "aroll" }, { id: "a2", path: "/f/bars.mp4" }, { id: "a3", path: "C:\\f\\song.wav", role: "music" }],
    parts: [{ id: "p1", asset: "a1", use: "whole" }, { id: "p2", asset: "a2", use: "over", at: { part: "p1", word: "a1:w9" } }, { id: "p3", asset: "a3", use: "sound" }],
    words: [{ id: "a1:w9", text: "DeepMind" }, { id: "a1:w16", text: "C2S-Scale Gemma.", heard: "SailGamma." }],
  })
  assert.deepEqual(facts.roles, ["talk.mp4 is talking", "song.wav is music"])
  assert.deepEqual(facts.placed, ["1 part in the film's order: talk.mp4", 'bars.mp4 over talk.mp4 on "DeepMind"', "song.wav under the whole film"])
  assert.deepEqual(facts.fixed, ['"SailGamma." is "C2S-Scale Gemma."'])
})
