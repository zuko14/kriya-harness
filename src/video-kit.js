import { join } from "node:path"
import { coordinator } from "./campaign-fence.js"
import { digest, snapshot, transaction, requireLocal } from "./local-transaction.js"
import { kriyaHome } from "./paths.js"
import { one, STYLE_LISTS, STYLE_TEXTS, updateKitPin } from "./video-store.js"

const units = Object.freeze({
  safeRect: "display-normalized xyxy after rotation",
  shotRange: "seconds",
  maxReadingRate: "Unicode code points/second",
  captionLines: "lines",
  lufsRange: "integrated LUFS",
  truePeakMax: "dBTP",
  cueTime: "ms",
})
const fields = [
  "colourSpace",
  "palette",
  "fontHashes",
  "fontUseRef",
  "safeRect",
  "captionLines",
  "maxReadingRate",
  "shotRange",
  "lufsRange",
  "truePeakMax",
  "referenceMetrics",
  "exceptions",
]
const waivable = ["safeRect", "captionLines", "maxReadingRate", "shotRange", "palette", "lufsRange", "truePeakMax"]
const text = (x) => typeof x === "string" && x.trim().length > 0
const sha = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x)
const range = (x) => Array.isArray(x) && x.length === 2 && x.every(Number.isFinite) && x[0] <= x[1]
const inside = ([a, b], x) => Number.isFinite(x) && x >= a && x <= b
const rect = (x) => Array.isArray(x) && x.length === 4 && x.every((n) => inside([0, 1], n)) && x[0] < x[2] && x[1] < x[3]
function requireRule(ok, name) {
  if (!ok) throw Error("Invalid kit " + name)
}
function validate(t, owner) {
  requireRule(
    Object.keys(t).every((k) => fields.includes(k)),
    "target"
  )
  if (t.safeRect != null) requireRule(rect(t.safeRect), "safeRect")
  if (t.captionLines != null) requireRule(Number.isSafeInteger(t.captionLines) && t.captionLines > 0, "captionLines")
  if (t.maxReadingRate != null) requireRule(Number.isFinite(t.maxReadingRate) && t.maxReadingRate > 0, "maxReadingRate")
  if (t.shotRange != null) requireRule(range(t.shotRange) && t.shotRange[0] > 0, "shotRange")
  if (t.lufsRange != null) requireRule(range(t.lufsRange), "lufsRange")
  if (t.truePeakMax != null) requireRule(Number.isFinite(t.truePeakMax), "truePeakMax")
  if (t.palette != null || t.colourSpace != null)
    requireRule(
      text(t.colourSpace) && Array.isArray(t.palette) && t.palette.length && t.palette.every((c) => /^#[a-f0-9]{6}$/i.test(c)),
      "palette"
    )
  if (t.fontHashes != null || t.fontUseRef != null)
    requireRule(
      text(t.fontUseRef) &&
        t.fontHashes?.constructor === Object &&
        Object.keys(t.fontHashes).length &&
        Object.entries(t.fontHashes).every(([id, h]) => text(id) && sha(h)),
      "font licence and hashes"
    )
  if (t.referenceMetrics != null)
    requireRule(
      t.referenceMetrics.constructor === Object && Object.values(t.referenceMetrics).every((m) => text(m.unit) && Number.isFinite(m.value)),
      "reference metrics"
    )
  requireRule(
    Array.isArray(t.exceptions ?? []) &&
      (t.exceptions ?? []).every((e) => e.owner === owner && text(e.variant) && text(e.reason) && waivable.includes(e.rule) && sha(e.digest)),
    "exception"
  )
}
const file = (home, hash) => join(home, "video-kits", hash + ".json")
export function readKit(hash, home = kriyaHome()) {
  requireRule(sha(hash), "hash")
  const value = snapshot(file(home, hash), null)
  requireRule(value && digest(value) === hash, "revision")
  return { ...value, hash }
}

// The review digest covers style order, full legacy text, overrides and the exact previous revision.
export function proposeKit({ project, kit, owner, styles, targets = {} }, home = kriyaHome()) {
  const p = one("projects", project, home)
  requireRule(
    text(owner) && text(kit) && Array.isArray(styles) && styles.length && styles.length <= 3 && new Set(styles).size === styles.length,
    "selection"
  )
  const sources = styles.map((id) => one("styles", id, home))
  requireRule(
    sources.every((s) => s.confirmed === true),
    "unconfirmed style"
  )
  const conflicts = []
  const inherited = {}
  for (const key of ["shot", "loudness", "format", "aspect", ...Object.keys(STYLE_TEXTS), ...Object.keys(STYLE_LISTS)]) {
    const values = sources.map((s) => s[key]).filter((v) => v != null && v !== "" && v.length !== 0)
    if (values.length) inherited[key] = values[0]
    if (new Set(values.map((v) => digest(v))).size > 1) conflicts.push(key)
  }
  validate(targets, owner)
  const rules = Object.fromEntries(fields.map((k) => [k, targets[k] ?? null]))
  rules.exceptions ??= []
  for (const [key, rule] of [
    ["loudness", "lufsRange"],
    ["shot", "shotRange"],
  ]) {
    const n = inherited[key]
    if (n == null) continue
    if (!rules[rule]) rules[rule] = [n, n]
    else if (!inside(rules[rule], n) && !conflicts.includes(key)) conflicts.push(key)
  }
  const parent = p.kitHash ?? null
  const revision = parent ? readKit(parent, home).revision + 1 : 1
  requireRule(JSON.stringify(targets).length <= 16384, "size")
  const value = {
    project,
    kit,
    owner,
    revision,
    parent,
    styles,
    sources,
    targets,
    conflicts,
    precedence: "first selected, then explicit owner overrides",
    units,
    ...rules,
  }
  return { ...value, digest: digest(value) }
}
export function confirmKit(proposal, approval, home = kriyaHome()) {
  requireLocal(join(home, "video-kits"))
  return updateKitPin(proposal.project, home, (p) => {
    const { digest: hash, ...value } = proposeKit(proposal, home)
    const { digest: reviewed, ...shown } = proposal
    requireRule(approval === hash && reviewed === hash && digest(shown) === hash, "confirmation of precedence and conflicts")
    transaction(file(home, hash), {}, (data) => {
      if (Object.keys(data).length) requireRule(digest(data) === hash, "stored revision")
      else Object.assign(data, value)
    })
    p.styles = value.styles
    p.kitHash = hash
    return readKit(hash, home)
  })
}
export function rebindKit({ project, campaign, from, to }, home = kriyaHome()) {
  const fence = coordinator(home)
  if (!fence.mine()) throw Error("Campaign busy")
  try {
    if (fence.pending(campaign)) throw Error("Reconcile campaign first")
    return updateKitPin(project, home, (p) => {
      const current = p.campaignKits?.[campaign]
      requireRule(
        p.campaigns.includes(campaign) && (current?.hash ?? null) === from && from !== to && readKit(to, home).project === project,
        "rebind"
      )
      return ((p.campaignKits ??= {})[campaign] = { hash: to, epoch: (current?.epoch ?? 0) + 1 })
    })
  } finally {
    fence.leave()
  }
}

// Convert source pixel edges to the displayed, clockwise-rotated frame once.
export function displayedRect([left, top, right, bottom], { width, height, rotation }) {
  requireRule([width, height].every((n) => Number.isSafeInteger(n) && n > 0) && [0, 90, 180, 270].includes(rotation), "display geometry")
  let xy = [left / width, top / height, right / width, bottom / height]
  requireRule(rect(xy), "pixel bounds")
  for (let angle = 0; angle < rotation; angle += 90) {
    const [l, t, r, b] = xy
    xy = [1 - b, l, 1 - t, r]
  }
  return xy
}

export function checkKit(k, r) {
  const { hash, ...value } = k
  requireRule(digest(value) === hash && text(r.variant), "evidence")
  const issues = [],
    waived = []
  function issue(rule, actual, unknown = false) {
    const id = digest([k.project, k.kit, k.owner, r.variant, rule, k[rule] ?? null, actual ?? null])
    const exception = k.exceptions.find((e) => e.rule === rule && e.variant === r.variant && e.digest === id)
    if (exception && !unknown && waivable.includes(rule)) waived.push(exception)
    else issues.push({ rule, digest: id, state: unknown ? "unverified" : "fail" })
  }
  if (
    k.fontHashes &&
    (!r.loadedFonts ||
      Object.keys(r.loadedFonts).length !== Object.keys(k.fontHashes).length ||
      Object.entries(k.fontHashes).some(([id, h]) => !Object.hasOwn(r.loadedFonts, id) || r.loadedFonts[id] !== h))
  )
    issue("fontHashes", r.loadedFonts)
  if (k.palette) {
    if (!Array.isArray(r.colors) || !r.colors.length) issue("palette", null, true)
    else if (r.colourSpace !== k.colourSpace || r.colors.some((c) => !text(c) || !k.palette.some((p) => p.toLowerCase() === c.toLowerCase())))
      issue("palette", [r.colourSpace, r.colors])
  }
  if (r.pixelBounds) r = { ...r, bounds: r.pixelBounds.map((x) => displayedRect(x, r.geometry)) }
  if ((r.burnedIn || k.safeRect) && (!Array.isArray(r.bounds) || !r.bounds.length || r.bounds.some((x) => !rect(x)))) issue("layout", null, true)
  else if (k.safeRect) {
    const [l, t, h, b] = k.safeRect
    for (const x of r.bounds) if (x[0] < l || x[1] < t || x[2] > h || x[3] > b) issue("safeRect", x)
  }
  if (k.maxReadingRate || k.captionLines) {
    if (!Array.isArray(r.cues)) issue("captions", null, true)
    else
      for (const c of r.cues) {
        if (!text(c.text) || !Number.isSafeInteger(c.start) || !Number.isSafeInteger(c.end) || c.start < 0 || c.end <= c.start) issue("cue", c)
        else {
          if (k.captionLines && c.text.split(/\r?\n/).length > k.captionLines) issue("captionLines", c)
          if (k.maxReadingRate && Array.from(c.text).length * 1000 > k.maxReadingRate * (c.end - c.start)) issue("maxReadingRate", c)
        }
      }
  }
  if (k.shotRange) {
    if (!r.shots?.length) issue("shotRange", null, true)
    else for (const d of r.shots) if (!inside(k.shotRange, d)) issue("shotRange", d)
  }
  if (k.lufsRange || k.truePeakMax != null) {
    if (!r.audio?.length) issue("audio", null, true)
    else
      for (const a of r.audio) {
        if (k.lufsRange && !inside(k.lufsRange, a.lufs)) issue("lufsRange", a.lufs, !Number.isFinite(a.lufs))
        if (k.truePeakMax != null && (!Number.isFinite(a.truePeak) || a.truePeak > k.truePeakMax))
          issue("truePeakMax", a.truePeak, !Number.isFinite(a.truePeak))
      }
  }
  return {
    kitHash: hash,
    variant: r.variant,
    issues,
    waived,
    state: issues.some((i) => i.state === "fail") ? "fail" : issues.length ? "unverified" : "pass",
  }
}
