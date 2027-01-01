import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addProject, addStyle, editStyle } from "../src/video-store.js"
import { bind, noteCampaign } from "../src/video-session.js"
import { proposeKit, confirmKit, checkKit, rebindKit } from "../src/video-kit.js"

const font = "a".repeat(64)
const targets = { fontHashes: { Body: font }, fontUseRef: "license-1", safeRect: [0.1, 0.1, 0.9, 0.9], maxReadingRate: 10 }
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "kit-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home"),
    project = addProject({ folder: join(root, "project"), create: true }, home).id
  const style = addStyle({ name: "main", loudness: -16, cuts: "original" }, { home }).id
  const draft = (rules = targets, styles = [style]) => proposeKit({ project, kit: "series", styles, targets: rules, owner: "Ada" }, home)
  const save = (p) => confirmKit(p, p.digest, home)
  return { draft, save, home, project, style }
}
const report = {
  variant: "master",
  loadedFonts: { Body: font },
  bounds: [[0.2, 0.2, 0.7, 0.8]],
  cues: [{ text: "Hi", start: 0, end: 1000 }],
  audio: [{ lufs: -16 }],
}
test("V41-03 missing font, substitution, displayed bounds and burned pixels", (t) => {
  const { save, draft } = setup(t),
    k = save(draft())
  const check = (x) => checkKit(k, { ...report, ...x })
  assert.equal(check({}).state, "pass")
  const geometry = { width: 200, height: 100, rotation: 90 }
  assert.equal(check({ geometry, pixelBounds: [[40, 20, 100, 60]] }).state, "pass")
  assert.equal(check({ geometry, pixelBounds: [[40, 0, 100, 60]] }).state, "fail")
  assert.equal(check({ loadedFonts: {} }).state, "fail")
  assert.equal(check({ loadedFonts: { Body: "b".repeat(64) } }).state, "fail")
  assert.equal(check({ bounds: [[0, 0, 0.4, 0.6]] }).state, "fail")
  assert.equal(check({ burnedIn: true, bounds: undefined }).state, "unverified")
  assert.equal(check({ audio: [{ lufs: -12 }] }).state, "fail")
  assert.equal(check({ cues: [{ text: "Hi", start: 0, end: 10 }] }).state, "fail")
})
test("V41-03 incompatible targets, stale confirmation and inherited conflicts", (t) => {
  const { save, draft, home, style } = setup(t)
  assert.throws(() => save(draft({ shotRange: [4, 1] })))
  const second = addStyle({ name: "other", loudness: -19 }, { home }).id
  const p = draft({}, [style, second])
  assert.ok(p.conflicts.includes("loudness"))
  assert.throws(() => confirmKit(p, true, home))
  editStyle(style, { cuts: "changed" }, home)
  assert.throws(() => save(p))
})
test("V41-03 campaign pins old instructions until explicit rebind invalidates proof", async (t) => {
  const { save, draft, project, home, style } = setup(t)
  const first = save(draft())
  noteCampaign(project, "c123abc", home)
  editStyle(style, { cuts: "changed" }, home)
  const next = save(draft())
  assert.equal(next.parent, first.hash)
  const phase = () => bind({ project, campaign: "c123abc/p1", tools: [] }, home)
  const old = await phase()
  assert.equal(old.kitHash, first.hash)
  assert.match(old.text, /original/)
  assert.equal((await bind({ project, tools: [] }, home)).kitHash, next.hash)
  rebindKit({ project, campaign: "c123abc", from: first.hash, to: next.hash }, home)
  const fresh = await phase()
  assert.equal(fresh.kitHash, next.hash)
  assert.notEqual(old.kitEpoch, fresh.kitEpoch)
})
test("V41-03 exceptions match owner, variant and evidence only, never safety or rights", (t) => {
  const { draft, save } = setup(t)
  const bad = { ...report, bounds: [[0, 0, 0.3, 0.3]] }
  const issue = checkKit(save(draft()), bad).issues[0]
  const exception = { owner: "Ada", variant: "master", rule: issue.rule, digest: issue.digest, reason: "approved placement" }
  const except = (x) => save(draft({ ...targets, exceptions: [{ ...exception, ...x }] }))
  const k = except({})
  assert.equal(checkKit(k, bad).state, "pass")
  assert.equal(checkKit(k, { ...bad, variant: "short" }).state, "fail")
  for (const x of [{ rule: "rights" }, { rule: "safety" }, { owner: "Other" }]) assert.throws(() => except(x))
})
test("V41-03 typed vector colours, duration distribution, lines and decoded peak", (t) => {
  const { draft, save } = setup(t)
  const p = draft({ colourSpace: "sRGB", palette: ["#FFCCAA"], captionLines: 1, shotRange: [1, 3], truePeakMax: -1 })
  assert.throws(() => save({ ...p, conflicts: ["hidden"] }))
  const k = save(p)
  const evidence = { ...report, colourSpace: "sRGB", colors: ["#ffccaa"], shots: [1, 2, 3], audio: [{ lufs: -16, truePeak: -1 }] }
  assert.equal(checkKit(k, evidence).state, "pass")
  for (const patch of [
    { colors: ["#ffffff"] },
    { shots: [2, 4] },
    { cues: [{ start: 0, end: 1000, text: "one\ntwo" }] },
    { audio: [{ lufs: -16, truePeak: 0 }] },
  ])
    assert.equal(checkKit(k, { ...evidence, ...patch }).state, "fail")
})

test("Audit V41-03 an empty sample is not measured palette evidence", (t) => {
  const { save, draft } = setup(t)
  const kit = save(draft({ palette: ["#ffffff"], colourSpace: "sRGB" }))
  assert.equal(checkKit(kit, { ...report, colors: [], colourSpace: "sRGB" }).state, "unverified")
})
