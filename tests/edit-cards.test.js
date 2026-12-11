import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { REGIONS, solveLayout } from "../src/edit/core/layout.js"
import { apply } from "../src/edit/core/ops.js"
import { solve } from "../src/edit/core/solver.js"
import { ALL_GRAPHIC_KINDS, cleanGraphic, DATA_KINDS, DRAWN_KINDS, GRAPHIC_KINDS, graphicLength, kindsFor } from "../src/edit/engine/graphics.js"
import { blockComposition } from "../src/edit/engine/motion.js"
import { ensureHost, hostCall, stopHost } from "../src/edit/host/client.js"
import { hostHeaders, socketPath } from "../src/edit/host/paths.js"
import { CARD_KINDS, cardOf, cardProblem, cardSeconds, graphicsOn } from "../studio/src/cards.js"
import { shelfOf } from "../studio/src/media.js"
import { makeIndex, makeProject, ms } from "./edit/fixture.js"
import { startFakeKriya } from "./fake-kriya.js"
import { fakeTools, pathEnv } from "./edit/fake-tools.js"
import { ROOT } from "./helpers.js"

// Graphics and web search (owner's brief 2026-12-11, behind editing.assembly): the person's number, fact and chart
// cards are cleaned like every graphic, drawn by code at the side of the frame, and the Director's kinds don't change.

const FLICKS = 705_600_000
const index = makeIndex()
const cut = (ops) => {
  const base = apply(makeProject(), [{ op: "keep_range", asset: "a1", from: 0, to: ms(14000) }], { index, author: "person" })
  return apply(base.project, ops, { index, author: "person" })
}

test("a data card keeps only what it may show; the Director's kinds stay as they were", () => {
  const figure = cleanGraphic({ kind: "figure", text: "₹4.2 cr", subtitle: "raised in year one", source: "Annual report 2025", side: "left", bars: [{ label: "x", value: 1 }] }, DRAWN_KINDS)
  assert.deepEqual(figure, { kind: "figure", style: "pop", text: "₹4.2 cr", subtitle: "raised in year one", accent: "teal", tone: "dark", font: "sans", source: "Annual report 2025", side: "left" })
  assert.equal(cleanGraphic({ kind: "figure", text: "about four crore" }, DRAWN_KINDS), null, "a number card needs digits")
  const chart = cleanGraphic({ kind: "chart", text: "Users <b>by</b> year", unit: "%", bars: [{ label: "2024", value: 12.34567 }, { label: "2025", value: 40 }, { label: "", value: 3 }, { label: "bad", value: -1 }, { label: "inf", value: Infinity }] }, DRAWN_KINDS)
  assert.equal(chart.text, "Users b by /b year", "markup never survives: its brackets become spaces")
  assert.deepEqual(chart.bars, [{ label: "2024", value: 12.346 }, { label: "2025", value: 40 }])
  assert.equal(chart.unit, "%")
  assert.equal(cleanGraphic({ kind: "chart", text: "One", bars: [{ label: "a", value: 1 }] }, DRAWN_KINDS), null, "two bars at least")
  assert.equal(cleanGraphic({ kind: "chart", text: "Zero", bars: [{ label: "a", value: 0 }, { label: "b", value: 0 }] }, DRAWN_KINDS), null, "one above zero")
  assert.equal(cleanGraphic({ kind: "fact", text: "x".repeat(200) }, DRAWN_KINDS).text.length, 90)
  // Not the Director's: neither table it plans from has them, so its prompts are unchanged
  for (const kind of Object.keys(DATA_KINDS)) {
    assert.equal(Object.hasOwn(GRAPHIC_KINDS, kind), false)
    assert.equal(Object.hasOwn(ALL_GRAPHIC_KINDS, kind), false)
    assert.equal(Object.hasOwn(kindsFor({ typeKit: true }), kind), false)
    assert.equal(cleanGraphic({ kind, text: "12", bars: [{ label: "a", value: 1 }, { label: "b", value: 2 }] }, ALL_GRAPHIC_KINDS), null)
  }
})

test("each data card is drawn by code: escaped words on the plate, bars to scale, a source line", () => {
  const canvas = { width: 1920, height: 1080 }
  const draw = (variables) => blockComposition({ blockId: "graphic", version: 1, variables, placement: { x: 1200, y: 300, w: 640, h: 480 }, duration: graphicLength(cleanGraphic(variables, DRAWN_KINDS)) }, { output: canvas, canvas })
  const chart = draw({ kind: "chart", text: "Sales <script>alert(1)</script>", source: "Company filings", unit: "%", bars: [{ label: "North", value: 50 }, { label: "South", value: 100 }] })
  assert.doesNotMatch(chart, /<script>alert/)
  assert.match(chart, /data-text>Sales script alert\(1\) \/script</)
  assert.match(chart, /#b0\{width:36%\}/, "half of the top bar")
  assert.match(chart, /#b1\{width:72%\}/)
  assert.match(chart, /50%<\/span>/)
  assert.match(chart, /Company filings/)
  const figure = draw({ kind: "figure", text: "73%", subtitle: "of homes", source: "NFHS-5" })
  for (const words of ["73%", "of homes", "Source: NFHS-5"]) assert.match(figure, new RegExp(`data-text>${words}<`))
  assert.match(draw({ kind: "fact", text: "The fort is 400 years old." }), /The fort is 400 years old\./)
  assert.equal(graphicLength(cleanGraphic({ kind: "figure", text: "12" }, DRAWN_KINDS)), 4.5 * FLICKS)
})

test("a data card pops up at the side of a wide frame, high on a tall one, clear of a face", () => {
  const wide = { width: 1920, height: 1080 }
  const item = (extra = {}) => ({ id: "g", at: 0, end: 1, w: 600, h: 320, region: "side", faces: [], ...extra })
  assert.deepEqual(solveLayout([item()], { canvas: wide, prefer: 70 }).placements.g, { x: 1320, y: 380, w: 600, h: 320 }, "right first")
  assert.deepEqual(solveLayout([item({ side: "left" })], { canvas: wide, prefer: 70 }).placements.g, { x: 0, y: 380, w: 600, h: 320 })
  const face = { x: 1300, y: 300, w: 500, h: 500 }
  assert.equal(solveLayout([item({ faces: [face] })], { canvas: wide, prefer: 70 }).placements.g.x, 0, "the face is on the right, so the left")
  const tall = { width: 1080, height: 1920 }
  const high = solveLayout([item({ w: 900, h: 300 })], { canvas: tall, prefer: 70 }).placements.g
  assert.ok(high.y < 1920 * 0.2, "high on a tall frame")
  // Through the solver, sized by the frame's shape
  const { project, diagnostics } = cut([{ op: "add_motion", block: "graphic", version: 1, variables: cleanGraphic({ kind: "chart", text: "Growth", bars: [{ label: "a", value: 1 }, { label: "b", value: 3 }] }, DRAWN_KINDS), at: { word: "a1:w2", edge: "start" }, duration: 6 * FLICKS }])
  assert.deepEqual(diagnostics, [])
  const card = solve(project, index).overlays.find((o) => o.block?.variables?.kind === "chart")
  assert.ok(card.placement, "placed")
  assert.ok(card.placement.w > project.canvas.width * 0.8, "on a tall frame it runs across")
  assert.equal(REGIONS.chart.region, "side")
})

test("the Studio's card form says what's missing, times a card as the engine does, and lists what's on the film", () => {
  const figure = cardOf("figure", { text: " 4.2 cr ", subtitle: "", source: "Report", side: "right", accent: "pink" })
  assert.deepEqual(figure, { kind: "figure", text: "4.2 cr", accent: "pink", tone: "dark", source: "Report", side: "right" })
  assert.equal(cardProblem(figure), null)
  assert.match(cardProblem(cardOf("figure", { text: "four" })), /digits/)
  assert.match(cardProblem(cardOf("chart", { text: "T", bars: [{ label: "a", value: "3" }] })), /two rows/)
  assert.equal(cardProblem(cardOf("title", { text: "" })), "Type the words.")
  // The same reading time as the engine, for every kind on offer
  const samples = { figure: { text: "73%", subtitle: "of homes" }, fact: { text: "The fort took twenty years to build.", source: "ASI" }, chart: { text: "Growth", bars: [{ label: "a", value: "1" }, { label: "b", value: "2,000" }, { label: "c", value: "3" }] }, title: { text: "Start small" }, quote: { text: "Start before you're ready." }, chapter: { text: "Part two" }, lower: { text: "Asha Rao", subtitle: "Founder" } }
  for (const [kind, values] of Object.entries(samples)) {
    const card = cardOf(kind, values)
    assert.equal(cardProblem(card), null, kind)
    const engine = cleanGraphic(card, DRAWN_KINDS)
    assert.ok(engine, `${kind} is a graphic`)
    assert.equal(Math.round(cardSeconds(card) * FLICKS), graphicLength(engine), kind)
  }
  assert.deepEqual(cardOf("chart", samples.chart).bars[1], { label: "b", value: 2000 }, "grouping commas read as a number")
  assert.ok(Object.keys(CARD_KINDS).every((kind) => Object.hasOwn(DRAWN_KINDS, kind)))
  const { project } = cut([{ op: "add_motion", block: "graphic", version: 1, variables: { kind: "fact", text: "Hi" }, at: { word: "a1:w2", edge: "start" }, duration: FLICKS }])
  const on = graphicsOn(project, index.words)
  assert.equal(on.length, 1)
  assert.equal(on[0].word.id, "a1:w2")
  assert.equal(shelfOf({ kind: "video", path: "/p/media/web-0123456789abcdef.jpg", facts: { width: 10 } }), "web", "a searched picture is on the web shelf")
})

/* ───────────── the Host's gates, as a real process signed in to a fake Kriya ───────────── */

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
  const call = (method, path, body) => hostCall(home, method, path, body)
  const { id } = await call("POST", "/projects", { name: "Film", folder })
  writeFileSync(join(folder, "a.wav"), "a")
  await call("POST", `/projects/${id}/assets`, { path: join(folder, "a.wav") })
  const answer = (method, path, body) =>
    new Promise((done, fail) => {
      const req = request({ socketPath: socketPath(home), method, path, headers: { ...hostHeaders(home), "content-type": "application/json" } }, (res) => {
        const chunks = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => done({ status: res.statusCode, ...JSON.parse(Buffer.concat(chunks).toString() || "{}") }))
      })
      req.on("error", fail)
      req.end(JSON.stringify(body))
    })
  return { id, answer, end: async () => (await stopHost(home), await fake.close()) }
}
const card = (variables) => ({ ops: [{ op: "add_motion", block: "graphic", version: 1, variables, at: { word: "a1:w0", edge: "start" }, duration: FLICKS }] })

test("the Host: off, no data cards and no web search; on, an incomplete card is refused and a complete one passes the gate", async () => {
  const off = await world({ assembly: false, mediaSearch: true, motion: true })
  try {
    const refused = await off.answer("PATCH", `/projects/${off.id}`, card({ kind: "figure", text: "12" }))
    assert.equal(refused.status, 422)
    assert.equal(refused.diagnostics[0].code, "switched_off")
    assert.equal((await off.answer("POST", `/projects/${off.id}/search`, { query: "mars" })).status, 404)
    assert.equal((await off.answer("POST", `/projects/${off.id}/found`, { id: "x" })).status, 404)
    const view = await off.answer("GET", `/projects/${off.id}`)
    assert.equal(view.cards, undefined)
    assert.equal(view.webSearch, undefined)
  } finally {
    await off.end()
  }
  const on = await world({ assembly: true, mediaSearch: true, motion: true })
  try {
    const view = await on.answer("GET", `/projects/${on.id}`)
    assert.equal(view.cards, true)
    assert.equal(view.webSearch, true)
    const broken = await on.answer("PATCH", `/projects/${on.id}`, card({ kind: "figure", text: "lots" }))
    assert.equal(broken.diagnostics[0].code, "bad_graphic")
    // Complete: past both gates, to the edit itself, which wants a word this untranscribed file doesn't have
    const passed = await on.answer("PATCH", `/projects/${on.id}`, card({ kind: "chart", text: "Growth", bars: [{ label: "a", value: 1 }, { label: "b", value: 2 }] }))
    assert.ok(!["switched_off", "bad_graphic"].includes(passed.diagnostics?.[0]?.code), JSON.stringify(passed.diagnostics))
    assert.equal((await on.answer("POST", `/projects/${on.id}/search`, { query: "x" })).status, 400, "two letters at least")
    assert.equal((await on.answer("POST", `/projects/${on.id}/found`, { id: "openverse:never-searched" })).status, 400, "only what this project found")
  } finally {
    await on.end()
  }
})
