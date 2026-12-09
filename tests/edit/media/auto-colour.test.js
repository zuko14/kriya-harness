import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { ensureHost, hostCall, stopHost } from "../../../src/edit/host/client.js"
import { measureColour } from "../../../src/edit/engine/color.js"
import { ROOT } from "../../helpers.js"
import { startFakeKriya } from "../../fake-kriya.js"
import { indexOf } from "../script.js"
import { fakeRuntime, rawTake } from "../take.js"

// ET-COL-M1 (2026-12-09): Auto colour made real. A dark, orange take (shot under a warm bulb, too little
// light) goes through a real Edit Host, the real FFmpeg and a scripted model with autoColour on: every
// picture clip carries its measured correction, the delivered file is measurably brighter and more
// neutral than the take, the picture gates pass, and the Studio's Auto colour route corrects and clears.

const until = async (check, limit, what) => {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    assert.ok(Date.now() - start < limit, `timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 100))
  }
}

test("ET-COL-M1: a dark, warm take is corrected on the make, measurably; Auto colour corrects and clears by route", { timeout: 280_000 }, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "kh-colour-")))
  const folder = join(home, "work", "colour")
  mkdirSync(folder, { recursive: true })
  const source = join(folder, "take.mov")
  rawTake(source)
  // Underexposed under a warm bulb: the audio and timing untouched
  const graded = join(folder, "graded.mov")
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", source, "-vf", "hue=s=0.2,colortemperature=temperature=4200,eq=gamma=0.6", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:a", "copy", "-y", graded])
  renameSync(graded, source)
  fakeRuntime(home)

  const index = indexOf()
  const hook = index.sentences.find((s) => index.words.find((w) => w.id === s.firstWord).text === "It").id
  const fake = await startFakeKriya({
    models: ["budget"],
    chat(body) {
      const task = body.response_format?.json_schema?.name
      if (task === "story") return { content: JSON.stringify({ hook, drop: [] }) }
      return { content: "{}" }
    },
  })
  const env = { ...process.env, KRIYA_HOME: home, KRIYA_EDIT_ROOTS: join(home, "work"), KRIYA_EDIT_IDLE_MS: "600000" }
  const login = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), "login", "--url", fake.url, "--no-browser"], { env, stdio: "ignore" })
  assert.equal(await new Promise((done) => login.on("exit", done)), 0)
  await ensureHost({ env, home })
  const call = (method, path, body) => hostCall(home, method, path, body)
  try {
    const { id } = await call("POST", "/projects", { name: "Colour", folder })
    const asset = await call("POST", `/projects/${id}/assets`, { path: source })
    const job = await call("POST", `/projects/${id}/make`, { asset: asset.id, brief: { seconds: 45, autoColour: true } })
    const done = await until(async () => {
      const row = (await call("GET", "/jobs")).jobs.find((j) => j.id === job.id)
      return ["done", "failed"].includes(row.status) ? row : null
    }, 260_000, "the corrected reel")
    assert.equal(done.status, "done", done.error)
    const result = JSON.parse(done.output)
    for (const g of result.gates.filter((g) => ["QG-01", "QG-02", "QG-12"].includes(g.id))) assert.equal(g.status, "passed", `${g.id}: ${g.message}`)

    // Every picture clip carries the take's correction: lifted and cooled
    const view = await call("GET", `/projects/${id}`)
    const sequence = view.project.sequences.find((q) => q.id === view.project.active)
    const pictures = sequence.clips.filter((c) => c.source?.asset === asset.id && sequence.tracks.find((t) => t.id === c.track).role === "base")
    assert.ok(pictures.length > 0)
    for (const clip of pictures) {
      const correct = clip.effects.find((e) => e.type === "grade")?.correct
      assert.ok(correct && correct.ev > 0 && correct.temperature > 6500, `clip ${clip.id}: ${JSON.stringify(correct)}`)
    }

    // The delivered file against the take, on the same moment of the same take (the make reorders the story):
    // closer to mid-grey, and less orange
    const F = 705_600_000
    const plan = await call("GET", `/projects/${id}/plan`)
    const piece = plan.timeline.picture.filter((p) => p.asset === asset.id && !p.hold && !p.echo).sort((a, b) => b.end - b.at - (a.end - a.at))[0]
    const span = Math.min(piece.out - piece.in, piece.end - piece.at) / F - 0.4
    assert.ok(span > 1, "a picture piece long enough to measure")
    // The reel holds the centre of the take: measure the take's same centre
    const [w, h] = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", result.file]).toString().trim().split(",").map(Number)
    const centre = join(home, "centre.mp4")
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", (piece.in / F).toFixed(3), "-t", (span + 0.4).toFixed(3), "-i", source, "-an", "-vf", `crop=trunc(ih*${w}/${h}/2)*2:ih`, "-c:v", "libx264", "-crf", "12", "-y", centre])
    const before = await measureColour(centre, { from: 0.2, to: 0.2 + span, frames: 8 })
    const after = await measureColour(result.file, { from: piece.at / F + 0.2, to: piece.at / F + 0.2 + span, frames: 8 })
    console.log(`ET-COL-M1 take L ${before.mean[0].toFixed(3)} b ${before.mean[2].toFixed(4)} → delivered L ${after.mean[0].toFixed(3)} b ${after.mean[2].toFixed(4)}; ${JSON.stringify(pictures[0].effects.find((e) => e.type === "grade").correct)}`)
    assert.ok(after.mean[0] > before.mean[0] + 0.05, "brighter")
    // Mean b over the frame: the muted pixels are a different set once the picture is corrected
    assert.ok(after.mean[2] < before.mean[2], "less orange")

    // The route: clear takes every correction away in one change; Auto colour puts them back, measured
    const cleared = await call("POST", `/projects/${id}/auto-colour`, { clear: true })
    assert.equal(cleared.corrected, 0)
    const clearedClips = cleared.project.sequences.find((q) => q.id === cleared.project.active).clips
    assert.ok(clearedClips.every((c) => !c.effects.some((e) => e.type === "grade" && e.correct)))
    const again = await call("POST", `/projects/${id}/auto-colour`, {})
    assert.ok(again.corrected >= 1, JSON.stringify(again.notes))
    const one = await call("POST", `/projects/${id}/auto-colour`, { clip: pictures[0].id })
    assert.equal(one.corrected, 1)
    await assert.rejects(call("POST", `/projects/${id}/auto-colour`, { clip: "../x" }))
  } finally {
    await stopHost(home).catch(() => {})
    await fake.close()
  }
})
