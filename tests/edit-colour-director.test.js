import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"

import { autoCorrection, CORRECT, statsOf } from "../src/edit/engine/color.js"
import { localModels, readChoice, saveChoice } from "../src/edit/director/local.js"
import { gatewaySend } from "../src/edit/director/gateway.js"
import { apply } from "../src/edit/core/ops.js"
import { gradeSteps } from "../src/edit/core/ffmpeg.js"
import { makeIndex, makeProject } from "./edit/fixture.js"
import { correctionsFor } from "../src/edit/recipes/reel.js"
import { correctionText, resetOps, sliderOps } from "../studio/src/colour.js"
import { directorLabel } from "../studio/src/director-pick.js"
import { freshHome } from "./helpers.js"

// Auto colour (a primary correction measured from the footage) and the Director picker
// (which of the person's models directs the cut, at what intelligence). 2026-12-09.

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()

/** A frame of solid colour through FFmpeg, measured as the Engine measures footage */
const measured = (colour, vf = "null") => statsOf(new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=${colour}:s=32x18:d=0.04`, "-vf", `${vf},format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "-"])))

test("ET-COL-01: a dark, a bright and a yellow-cast shot are corrected toward neutral; a neutral one and a black-and-white one are left alone", { skip: !hasFfmpeg && "needs FFmpeg" }, () => {
  assert.equal(autoCorrection(measured("0x808080")), null, "neutral mid-grey needs nothing")
  // A decoder's dither on a flat frame (FFmpeg 5.1 measured a tiny spread where 9.0 measures none): still nothing
  assert.equal(autoCorrection({ ...measured("0x808080"), contrast: 0.004 }), null, "a flat frame's dither isn't flat footage")
  const dark = autoCorrection(measured("0x303030"))
  assert.ok(dark.ev > 0.5 && dark.ev <= CORRECT.maxEv, `dark is lifted: ${JSON.stringify(dark)}`)
  assert.equal(dark.temperature, undefined, "a grey has no cast to fix")
  const bright = autoCorrection(measured("0xe0e0e0"))
  assert.ok(bright.ev < 0, "bright is brought down")
  const yellow = autoCorrection(measured("0x8f8774"))
  assert.ok(yellow.temperature > 6500, `a yellow cast is cooled: ${JSON.stringify(yellow)}`)
  const blue = autoCorrection(measured("0x747c8c"))
  assert.ok(blue.temperature < 6500, `a blue cast is warmed: ${JSON.stringify(blue)}`)
  // Rendering the correction moves the cast toward neutral (measured again through the same filters)
  const before = measured("0x8f8774")
  const after = measured("0x8f8774", `colortemperature=temperature=${yellow.temperature}`)
  assert.ok(Math.abs(after.mean[2]) < Math.abs(before.mean[2]) * 0.6, `the cast shrinks: b ${before.mean[2].toFixed(4)} → ${after.mean[2].toFixed(4)}`)
  // Within limits whatever the input
  const black = autoCorrection(measured("0x000000"))
  assert.ok(Math.abs(black?.ev ?? 0) <= CORRECT.maxEv)
})

test("ET-COL-02: flat, washed-out statistics get a little contrast and colour, capped", () => {
  const flat = autoCorrection({ mean: [0.6, 0.001, 0.002], contrast: 0.05, saturation: 0.02 })
  assert.equal(flat.gain, CORRECT.maxGain)
  assert.equal(flat.saturation, CORRECT.maxSaturation)
  assert.equal(flat.ev, undefined)
  // Almost no colour: taken as black and white on purpose, so no colour is added
  const mono = autoCorrection({ mean: [0.6, 0, 0.02], contrast: 0.2, saturation: 0.002 })
  assert.equal(mono, null)
})

const ctx = { index: makeIndex(), author: "person" }
/** A project with one base clip c1 (the core tests' fixture) */
function oneClip() {
  const made = apply(makeProject(), [{ op: "keep_range", asset: "a1", from: { word: "a1:w0", edge: "start" }, to: { word: "a1:w9", edge: "end" } }], ctx)
  assert.deepEqual(made.diagnostics, [])
  return made.project
}

test("ET-COL-03: auto_correct is replaced whole (never compounds), sits beside a look without undoing it, clears, and renders before the look", () => {
  let p = oneClip()
  const clip = "c1"
  p = apply(p, [{ op: "grade", clip, temperature: 5200, saturation: 1.2 }], ctx).project
  p = apply(p, [{ op: "auto_correct", clip, ev: 0.6, temperature: 7400 }], ctx).project
  p = apply(p, [{ op: "auto_correct", clip, ev: 0.3 }], ctx).project
  const grade = () => p.sequences[0].clips.find((c) => c.id === clip).effects.find((e) => e.type === "grade")
  assert.deepEqual(grade().correct, { ev: 0.3 }, "replaced, not merged")
  assert.equal(grade().temperature, 5200, "the look kept its own temperature")
  assert.equal(grade().saturation, 1.2)
  // A look applied afterwards keeps the correction
  p = apply(p, [{ op: "grade", clip, vignette: 0.3 }], ctx).project
  assert.deepEqual(grade().correct, { ev: 0.3 })
  const bad = apply(p, [{ op: "auto_correct", clip, ev: 5 }], ctx)
  assert.equal(bad.diagnostics[0].code, "bad_value")
  p = apply(p, [{ op: "auto_correct", clip, clear: true }], ctx).project
  assert.equal(grade().correct, undefined)
  // Cleared on a clip with no look: the grade goes entirely
  let q = oneClip()
  q = apply(q, [{ op: "auto_correct", clip, ev: 0.4 }], ctx).project
  q = apply(q, [{ op: "auto_correct", clip, clear: true }], ctx).project
  assert.equal(q.sequences[0].clips.find((c) => c.id === clip).effects.some((e) => e.type === "grade"), false)
})

test("ET-COL-04: the render draws the correction first, then the look", () => {
  const steps = gradeSteps({ temperature: 5000, vibrance: 0.3, correct: { ev: 0.4, temperature: 7000, gain: 1.1 } }, () => "x")
  assert.deepEqual(steps.slice(0, 2), ["eq=gamma=1.2222:contrast=1.1", "colortemperature=temperature=7000"])
  assert.equal(steps[2], "colortemperature=temperature=5000")
  assert.match(steps.at(-1), /^vibrance/)
  // No correction: the steps a grade always had
  assert.deepEqual(gradeSteps({ temperature: 5000 }, () => "x"), ["colortemperature=temperature=5000"])
})

test("ET-COL-05: a make puts each measured file's correction on its clips, under the look; none when not measured", () => {
  const clips = [{ id: "c1", source: { asset: "a1" } }, { id: "c2", source: { asset: "a2" } }, { id: "t1", source: null }]
  assert.deepEqual(correctionsFor(clips, { a1: { ev: 0.3 } }), [{ op: "auto_correct", clip: "c1", ev: 0.3 }])
  assert.deepEqual(correctionsFor(clips, undefined), [])
})

test("ET-COL-06: the Colour strip's operations: a slider is one operation, reset is neutral and clears the correction", () => {
  assert.deepEqual(sliderOps("c1", "ev", 0.5), [{ op: "fix_exposure", clip: "c1", ev: 0.5 }])
  assert.deepEqual(sliderOps("c1", "temperature", 5600), [{ op: "grade", clip: "c1", temperature: 5600 }])
  assert.deepEqual(resetOps("c1").at(-1), { op: "auto_correct", clip: "c1", clear: true })
  assert.equal(correctionText({ ev: 0.4, temperature: 7200 }), "Corrected: exposure +0.40 EV, white balance 7200 K.")
  assert.equal(correctionText(null), "No correction.")
})

/* ── the Director picker ── */

const KEY = "sk-test-edit-director-0123456789"
async function provider() {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    seen.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString() || "{}") })
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }] }))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => server.close(done)) }
}
function ownSetup(home, url) {
  mkdirSync(home, { recursive: true })
  const models = ["vendor/frontier", "vendor/cheap", "vendor/other"]
  writeFileSync(join(home, "own-models.json"), JSON.stringify({ version: 1, keys: { custom: { key: KEY, url } }, models: models.map((model, i) => ({ id: `own-${i + 1}`, provider: "custom", model, contextWindow: 131072 })), orchestra: { head: "own-3", worker: "own-2" } }))
  return join(home, "own-models.json")
}
const noLocal = async () => ({ error: "none" })
const names = (r) => Object.fromEntries(Object.entries(r).map(([t, v]) => [t, v.model]))

test("ET-DIRPICK-01: the Studio's choice beats the harness's orchestration; fast, balanced and max route the tiers; the harness file is untouched", async () => {
  const home = freshHome()
  const p = await provider()
  try {
    const file = ownSetup(home, p.url)
    const before = readFileSync(file, "utf8")
    const local = localModels({ file, find: noLocal })
    assert.deepEqual(names(await local.routes()), { balanced: "vendor/other", escalation: "vendor/other", budget: "vendor/cheap" }, "no choice: the orchestration, as before")
    const choice = join(home, "edit", "director.json")
    saveChoice({ head: "own-1", worker: "own-2", level: "balanced" }, { file: choice, own: file })
    assert.deepEqual(names(await local.routes()), { balanced: "vendor/frontier", escalation: "vendor/frontier", budget: "vendor/cheap" })
    saveChoice({ level: "max" }, { file: choice, own: file })
    assert.deepEqual(names(await local.routes()), { balanced: "vendor/frontier", escalation: "vendor/frontier", budget: "vendor/frontier" })
    saveChoice({ level: "fast" }, { file: choice, own: file })
    assert.deepEqual(names(await local.routes()), { balanced: "vendor/cheap", escalation: "vendor/frontier", budget: "vendor/cheap" })
    assert.equal(readFileSync(file, "utf8"), before, "own-models.json isn't changed by the Director's choice")
    assert.equal(readFileSync(choice, "utf8").includes(KEY), false, "no key in the choice file")
    // Max asks for more reasoning where the call didn't say; a call that did keeps its own
    saveChoice({ level: "max" }, { file: choice, own: file })
    await local.send({ model: "budget", messages: [] })
    assert.deepEqual(p.seen.at(-1).body.reasoning, { effort: "high" })
    assert.equal(p.seen.at(-1).body.model, "vendor/frontier")
    await local.send({ model: "budget", messages: [], reasoning: { effort: "low" } })
    assert.deepEqual(p.seen.at(-1).body.reasoning, { effort: "low" })
    const status = await local.status(null)
    assert.equal(status.level, "max")
    assert.equal(JSON.stringify(status).includes(KEY), false)
  } finally {
    await p.close()
  }
})

test("ET-DIRPICK-02: only the person's own models (or local, as the worker) can be chosen; a broken file reads as the default", () => {
  const home = freshHome()
  const file = ownSetup(home, "http://127.0.0.1:9/v1")
  const choice = join(home, "edit", "director.json")
  assert.throws(() => saveChoice({ head: "own-9" }, { file: choice, own: file }), /from the list/)
  assert.throws(() => saveChoice({ head: "local" }, { file: choice, own: file }), /stronger model/)
  assert.throws(() => saveChoice({ level: "ultra" }, { file: choice, own: file }), /fast, balanced or max/)
  saveChoice({ worker: "local" }, { file: choice, own: file })
  assert.equal(readChoice(choice).worker, "local")
  writeFileSync(choice, "{not json")
  assert.deepEqual(readChoice(choice), { head: null, worker: null, level: "balanced", own: false })
})

test("ET-DIRPICK-03: 'use my model' skips a connected Kriya; without it Kriya answers as before", async () => {
  const home = freshHome()
  const p = await provider()
  const kriya = createServer((req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "kriya" } }] })))
  await new Promise((done) => kriya.listen(0, "127.0.0.1", done))
  const device = () => ({ url: `http://127.0.0.1:${kriya.address().port}`, token: "t" })
  try {
    const file = ownSetup(home, p.url)
    const local = localModels({ file, find: noLocal })
    const send = gatewaySend({ device, local })
    assert.equal((await send({ model: "balanced", messages: [] })).choices[0].message.content, "kriya")
    assert.equal(p.seen.length, 0)
    saveChoice({ head: "own-1", own: true }, { file: join(home, "edit", "director.json"), own: file })
    await send({ model: "balanced", messages: [] })
    assert.equal(p.seen.length, 1)
    assert.equal(p.seen[0].body.model, "vendor/frontier")
    assert.equal((await local.status(device())).reason, "chosen")
  } finally {
    await p.close()
    await new Promise((done) => kriya.close(done))
  }
})

test("ET-DIRPICK-04: the picker's button says where the Director runs", () => {
  assert.equal(directorLabel({ status: { mode: "kriya" } }), "Director: Kriya")
  assert.equal(directorLabel({ status: { mode: "none" } }), "Director: choose a model")
  assert.equal(directorLabel({ status: { mode: "own", label: "OpenRouter · anthropic/claude-opus-5.5", level: "max" } }), "Director: anthropic/claude-opus-5.5 · Max")
})
