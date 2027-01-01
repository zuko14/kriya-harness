import { createHash, randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  readdirSync,
  realpathSync,
} from "node:fs"
import { copyFile, rename } from "node:fs/promises"
import { join } from "node:path"
import { coordinator } from "./campaign-fence.js"
import { sniff, pixelsOf } from "./connector-media.js"
import { intents } from "./connector-intents.js"
import { digest, snapshot, transaction, requireLocal } from "./local-transaction.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { checkKit, readKit } from "./video-kit.js"
import { measuredCut } from "./video-preflight.js"
import { videoRights } from "./video-rights.js"
import { campaignText } from "./video-session.js"
import { one, projectFolder } from "./video-store.js"

const kinds = ["master", "shorts", "reels", "thumbnail", "chapters", "srt", "vtt", "description", "credits", "metadata"]
const media = ["master", "shorts", "reels"]
const time = (n) => Number.isSafeInteger(n) && n >= 0
function ensure(ok, reason) {
  if (!ok) throw Error(reason)
}
function interval(c) {
  ensure(time(c.start) && time(c.end) && c.end > c.start, "Invalid interval in milliseconds")
}

// Source and destination use integer milliseconds. Gaps in a quotation require human review.
export function mapCues(segments, cues) {
  const result = []
  let dest = 0
  for (const s of segments) {
    interval(s)
    for (const c of cues) {
      interval(c)
      if (c.source !== s.path) continue
      const start = Math.max(c.start, s.start),
        end = Math.min(c.end, s.end)
      if (start < end)
        result.push({ ...c, start: dest + (start - s.start), end: dest + (end - s.start), incomplete: start !== c.start || end !== c.end })
    }
    dest += s.end - s.start
    ensure(time(dest), "Duration overflow")
  }
  let last = 0
  for (const c of result) {
    ensure(c.start >= last && c.end <= dest && typeof c.text === "string" && c.text.trim(), "Invalid or non-monotonic cue")
    last = c.end
  }
  return result
}
function safeName(path) {
  ensure(
    typeof path === "string" &&
      /^[A-Za-z0-9_-][A-Za-z0-9_. -]{0,149}$/.test(path) &&
      !/[. ]$/.test(path) &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(path),
    "Unsafe output path"
  )
  return path.toLowerCase()
}
function verifyFile(root, f) {
  const path = join(root, f.path)
  ensure(realpathSync.native(path) === path, "Unexpected media link")
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    ensure(st.isFile() && st.nlink === 1 && st.size > 0, "Expected regular local file")
    const h = createHash("sha256"),
      buf = Buffer.allocUnsafe(1024 * 1024)
    for (let n; (n = readSync(fd, buf)) > 0;) h.update(buf.subarray(0, n))
    ensure(h.digest("hex") === f.hash, "Media hash changed: " + f.path)
    return st.size
  } finally {
    closeSync(fd)
  }
}
function checkPaths(files) {
  const seen = new Set()
  for (const f of files) {
    const key = safeName(f.path)
    ensure(!seen.has(key), "Duplicate output path")
    seen.add(key)
    ensure(!Object.hasOwn(Object.prototype, f.path) && kinds.includes(f.kind) && /^[a-f0-9]{64}$/.test(f.hash), "Invalid required file")
  }
  ensure(seen.size, "Select required files")
}
function rightsFor(x, home) {
  if (!x.rightsIds.length) {
    ensure(!x.requiredFiles.some((f) => f.kind === "thumbnail"), "Thumbnail rights required")
    return { credits: [] }
  }
  ensure(x.scope?.variant === x.variant, "Wrong variant scope")
  const r = videoRights({ project: x.project, action: "pack", scope: x.scope, ids: x.rightsIds }, home)
  ensure(r.state === "pass", r.reason)
  const originals = videoRights({ project: x.project, action: "search" }, home).items.filter((a) => x.rightsIds.includes(a.sourceId))
  ensure(originals.length === x.rightsIds.length, "Missing original")
  for (const f of x.requiredFiles.filter((f) => f.kind === "thumbnail")) {
    ensure(
      originals.some((a) => a.assetHash === f.hash || a.assetHash === f.originalHash),
      "Unscoped thumbnail"
    )
  }
  return { subject: r.subjectHash, credits: r.credits }
}
export function planPack(input, home = kriyaHome()) {
  if (Array.isArray(input)) return family(input, home)
  const {
    project,
    campaign,
    variant,
    target,
    sourceMap,
    duration,
    cues = [],
    requiredFiles,
    rightsIds = [],
    chapters = [],
    evidence = {},
    paid = [],
  } = input
  checkPaths(requiredFiles)
  ensure(
    typeof variant === "string" &&
      variant.trim() &&
      variant.length <= 100 &&
      !/[\r\n]/.test(variant) &&
      kinds.includes(target) &&
      Array.isArray(rightsIds) &&
      Array.isArray(paid),
    "Invalid target"
  )
  const p = one("projects", project, home)
  ensure(p.campaigns.includes(campaign) && projectFolder(p.folder, home) === p.folder, "Unknown Campaign")
  const pin = p.campaignKits?.[campaign]
  ensure(pin?.hash, "Bind a confirmed kit")
  const kit = readKit(pin.hash, home)
  ensure(kit.project === project, "Wrong project")
  const verified = new Set()
  for (const s of sourceMap) {
    ensure(typeof s.path === "string" && s.path.split("/").every((part) => safeName(part)), "Invalid source")
    const key = digest([s.path, s.hash])
    if (!verified.has(key)) verifyFile(p.folder, s)
    verified.add(key)
  }
  const mapped = mapCues(sourceMap, cues)
  ensure(time(duration) && duration > 0 && sourceMap.reduce((sum, s) => sum + s.end - s.start, 0) === duration, "Duration mismatch")
  for (const [i, c] of chapters.entries())
    ensure(
      time(c.start) && c.start < duration && (!i || c.start > chapters[i - 1].start) && typeof c.title === "string" && c.title.trim(),
      "Chapter order"
    )
  ensure(!requiredFiles.some((f) => f.kind === "chapters") || chapters.length, "No chapter timing")
  const rights = rightsFor({ ...input, rightsIds }, home)
  const cutHash = digest(sourceMap)
  const captions = requiredFiles.some((f) => ["srt", "vtt"].includes(f.kind))
  if (captions) {
    const result = checkKit(kit, { ...evidence, variant, cues: mapped })
    ensure(!result.issues.some((i) => ["cue", "captionLines", "maxReadingRate", "captions"].includes(i.rule)), "Caption kit mismatch")
  }
  const checks = Object.create(null)
  const shared = { project, campaign, variant, target, pin, rights, paid }
  for (const f of requiredFiles) {
    const deps =
      f.kind === "thumbnail"
        ? { scope: input.scope, frame: f.frame ?? null }
        : { cutHash, duration, mapped, chapters, evidence, preflight: pinnedReport(input, f) }
    checks[f.path] = digest([shared, f, deps])
  }
  const plan = campaignText(p, input.goal ?? "Prepare " + variant, [{ variant, target, requiredFiles }])
  return {
    ...input,
    rightsIds,
    paid,
    plan,
    kitHash: pin.hash,
    kitEpoch: pin.epoch,
    cutHash,
    mapped,
    credits: rights.credits,
    checks,
    receiptHashes: {},
  }
}
function pinnedReport(input, f) {
  return media.includes(f.kind) ? digest(input.preflights?.[f.path] ?? null) : null
}
// A family has one staging directory and one atomic promotion across all cuts.
function family(inputs, home) {
  ensure(inputs.length > 0 && inputs.length <= 50, "Choose variants")
  const variants = inputs.map((x) => planPack(x, home))
  const { project, campaign, kitHash, kitEpoch } = variants[0]
  ensure(
    variants.every((v) => v.project === project && v.campaign === campaign && v.kitHash === kitHash && v.kitEpoch === kitEpoch),
    "Conflicting family bindings"
  )
  ensure(new Set(variants.map((v) => v.variant)).size === variants.length, "Duplicate variant")
  const requiredFiles = variants.flatMap((v) => v.requiredFiles)
  checkPaths(requiredFiles)
  return {
    project,
    campaign,
    kitHash,
    kitEpoch,
    variants,
    requiredFiles,
    variant: variants.map((v) => v.variant),
    target: variants.map((v) => v.target),
    cutHash: digest(variants.map((v) => v.cutHash)),
    checks: Object.assign(Object.create(null), ...variants.map((v) => v.checks)),
    receiptHashes: {},
    paid: variants.flatMap((v) => v.paid),
    reviewed: variants.every((v) => v.reviewed === true),
    plan: campaignText(one("projects", project, home), "Prepare delivery variants", variants),
  }
}
function fresh(p, home) {
  for (const v of Array.isArray(p.variant) ? p.variants : [p]) ensure(digest(v.sourceMap) === v.cutHash, "Stale cut")
  const current = planPack(Array.isArray(p.variant) ? p.variants : p, home)
  ensure(
    current.campaign === p.campaign &&
      current.project === p.project &&
      digest(current.checks) === digest(p.checks) &&
      current.kitHash === p.kitHash &&
      current.kitEpoch === p.kitEpoch &&
      current.cutHash === p.cutHash,
    "Stale pack checks"
  )
  return current
}
function stamp(ms, kind) {
  const pad = (n) => String(n).padStart(2, "0")
  return (
    pad(Math.floor(ms / 3600000)) +
    ":" +
    pad(Math.floor(ms / 60000) % 60) +
    ":" +
    pad(Math.floor(ms / 1000) % 60) +
    (kind === "srt" ? "," : ".") +
    String(ms % 1000).padStart(3, "0")
  )
}
function verifyOutput(root, f, pack, home) {
  const p = Array.isArray(pack.variant) ? pack.variants.find((v) => Object.hasOwn(v.checks, f.path)) : pack
  const size = verifyFile(root, f)
  const { kind, path } = f
  if (kind === "thumbnail") {
    ensure(size <= 16 * 1024 * 1024, "Thumbnail too large")
    const bytes = readFileSync(join(root, path))
    const format = sniff(bytes)
    const [width, height] = pixelsOf(bytes, format) ?? []
    ensure(["png", "jpg", "gif", "webp"].includes(format) && width && height && width * height <= 50000000, "Invalid thumbnail image")
    const result = checkKit(readKit(p.kitHash, home), { ...f.evidence, variant: p.variant })
    ensure(!result.issues.some((i) => ["safeRect", "palette", "layout", "fontHashes"].includes(i.rule)), "Thumbnail kit mismatch")
  } else if (media.includes(kind)) {
    const report = p.preflights?.[path],
      d = report?.decoded
    ensure(
      measuredCut(report, p.cutHash) &&
        d?.state === "decoded" &&
        d.digest === f.hash &&
        d.pts.length &&
        Math.round(((d.end - d.pts[0]) * 1000 * d.timeBase[0]) / d.timeBase[1]) === p.duration,
      "Master preflight or duration mismatch"
    )
    const result = checkKit(readKit(p.kitHash, home), {
      ...p.evidence,
      variant: p.variant,
      cues: p.mapped,
      shots: p.sourceMap.map((s) => (s.end - s.start) / 1000),
      audio: d.audio,
    })
    ensure(result.state === "pass", "Kit " + result.state)
  } else {
    ensure(size <= 8 * 1024 * 1024, "Text output too large")
    const body = readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n").trim()
    ensure(body, "Empty output")
    if (kind === "vtt" || kind === "srt") {
      const blocks = p.mapped.map(
        (c, i) => (kind === "srt" ? String(i + 1) + "\n" : "") + stamp(c.start, kind) + " --> " + stamp(c.end, kind) + "\n" + c.text
      )
      ensure(blocks.length && body === (kind === "vtt" ? "WEBVTT\n\n" : "") + blocks.join("\n\n"), "Caption timing or text mismatch")
    }
    if (kind === "chapters") ensure(digest(JSON.parse(body)) === digest(p.chapters), "Chapter mismatch")
    if (kind === "credits")
      ensure(
        p.credits.every((c) => body.split("\n").includes(c)),
        "Missing credit"
      )
    if (kind === "metadata") JSON.parse(body)
  }
}
function reconcile(ids, home) {
  for (const id of ids) ensure(intents(home).get(id)?.state === "Settled", "Reconcile paid work before rerun")
}
async function fenced(home, campaign, work) {
  const fence = coordinator(home)
  ensure(fence.mine(), "Campaign writer busy")
  try {
    ensure(!fence.pending(campaign), "Reconcile pending effect")
    return await work(fence)
  } finally {
    fence.leave()
  }
}
function storage(p, home, stage) {
  const folder = one("projects", p.project, home).folder
  const root = join(folder, "exports")
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 })
  ensure(realpathSync.native(root) === root && lstatSync(root).isDirectory(), "Unsafe export root")
  const dir = stage ?? join(root, ".stage-" + randomUUID())
  const file = join(home, "video-packs", digest(dir) + ".json")
  const id = digest([p.project, p.campaign, p.variant, p.target])
  if (!stage) {
    mkdirSync(dir, { mode: 0o700 })
    transaction(file, {}, (r) => Object.assign(r, { id, receipts: {}, paid: p.paid }))
  }
  const record = snapshot(file, null)
  ensure(record?.id === id && dir.startsWith(join(root, ".stage-")) && realpathSync.native(dir) === dir, "Unknown staging folder")
  return { root, dir, file, record, folder }
}

// Process death can strand a partial copy beside the staging directory.
// Only review regular host-named copy files. Never remove a stage or version.
export function cleanupCopies({ project, approval }, home = kriyaHome()) {
  const { folder } = one("projects", project, home)
  const root = join(folder, "exports")
  requireLocal(root)
  const fence = coordinator(home)
  ensure(fence.mine(), "Campaign writer busy")
  try {
    ensure(projectFolder(folder, home) === folder && realpathSync.native(root) === root, "Unsafe export root")
    const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
    const pattern = new RegExp("^\\.stage-" + uuid + "\\.copy-" + uuid + "$")
    const files = readdirSync(root).filter(name => pattern.test(name)).sort().map(name => {
      const st = lstatSync(join(root, name), { bigint: true })
      ensure(st.isFile() && st.nlink === 1n, "Unsafe copy")
      return { name, bytes: String(st.size), revision: digest([st.dev, st.ino, st.ctimeNs].map(String)) }
    })
    const preview = digest([project, root, files])
    if (approval === undefined) return { files, preview }
    ensure(approval === preview, "Review abandoned copies again")
    fence.assert()
    for (const { name } of files) unlinkSync(join(root, name))
    return { removed: files.length }
  } finally {
    fence.leave()
  }
}

// Only explicitly selected stale nodes may run. Partial copies have no usable receipt.
export function stagePack(plan, paths, home = kriyaHome(), stage) {
  requireLocal(join(home, "video-packs"))
  requireLocal(join(one("projects", plan.project, home).folder, "exports"))
  return fenced(home, plan.campaign, async (fence) => {
    const p = fresh(plan, home)
    ensure(
      Array.isArray(paths) && paths.length && new Set(paths).size === paths.length && paths.every((path) => Object.hasOwn(p.checks, path)),
      "Select required nodes"
    )
    reconcile(p.paid, home)
    const { root, dir, file, record, folder } = storage(p, home, stage)
    plan.stage = dir
    reconcile(record.paid, home)
    for (const path of paths) {
      const f = p.requiredFiles.find((x) => x.path === path)
      ensure(f, "Unknown required file")
      const check = p.checks[path]
      const receipt = digest([check, f.hash])
      if (record.receipts[path] === receipt && existsSync(join(dir, path))) {
        try {
          verifyOutput(dir, f, p, home)
          continue
        } catch {
          /* Explicitly selected damaged copy. */
        }
      }
      verifyOutput(folder, f, p, home)
      const phase = "pack-" + digest([dir, path])
      const effect = fence.intent(p.campaign, phase, path, [], [check])
      if (media.includes(f.kind)) {
        // Keep multi-gigabyte exports off the JS heap. The copy is staged on the
        // destination volume, and remains hidden and unreceipted on interruption.
        const temp = dir + ".copy-" + randomUUID()
        await copyFile(join(folder, path), temp, constants.COPYFILE_EXCL)
        try {
          verifyFile(root, { ...f, path: temp.slice(root.length + 1) })
          fence.assert()
          await rename(temp, join(dir, path))
        } catch (error) {
          unlinkSync(temp)
          throw error
        }
      } else {
        writeAtomic(join(dir, path), readFileSync(join(folder, path)))
        verifyFile(dir, f)
      }
      fence.complete(p.campaign, phase, effect, receipt)
      transaction(file, null, (r) => {
        r.receipts[path] = receipt
        r.paid = p.paid
      })
    }
    plan.receiptHashes = snapshot(file, null).receipts
    return dir
  })
}
export function promotePack(plan, stage, home = kriyaHome()) {
  requireLocal(join(home, "video-packs"))
  requireLocal(join(one("projects", plan.project, home).folder, "exports"))
  return fenced(home, plan.campaign, async (fence) => {
    const p = fresh(plan, home)
    ensure(stage && p.reviewed === true, "Review titles, reframing and quotation meaning")
    const { root, dir, record } = storage(p, home, stage)
    reconcile([...p.paid, ...record.paid], home)
    ensure(readdirSync(dir).length === p.requiredFiles.length, "Incomplete staging")
    for (const f of p.requiredFiles) {
      const receipt = digest([p.checks[f.path], f.hash])
      ensure(record.receipts[f.path] === receipt && plan.receiptHashes[f.path] === receipt, "Missing or stale receipt")
      verifyOutput(dir, f, p, home)
      if (media.includes(f.kind)) {
        const variant = Array.isArray(p.variant) ? p.variants.find(v => Object.hasOwn(v.checks, f.path)) : p
        const report = variant.preflights[f.path]
        ensure(report.import === "confirmed" && report.receipt?.kind === "human" && report.receipt.master === f.hash,
          "Confirm editor import, then plan and stage again with that receipt")
      }
    }
    fresh(p, home)
    const version = join(root, "v-" + randomUUID())
    const phase = "promote-" + digest(dir)
    const id = fence.intent(p.campaign, phase, version, [], Object.values(record.receipts))
    fence.assert()
    await rename(dir, version)
    fence.complete(p.campaign, phase, id, record.receipts)
    return version
  })
}
