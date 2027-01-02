import { createHash } from "node:crypto"
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, rmSync, statfsSync } from "node:fs"
import { join } from "node:path"
import { privateDir, sidecar } from "./private-sidecar.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { mediaPath, mediaTool, probeFrames, sampledFrames } from "./video-footage.js"
import { sourceDigest } from "./video-interchange.js"
import { VideoError } from "./video-store.js"

const hash = (data) => createHash("sha256").update(data).digest("hex")
const fingerprint = (o) => hash(JSON.stringify(o))
const integer = (x, max) => Number.isSafeInteger(x) && x > 0 && x <= max
const quotaDefault = 512 * 1024 * 1024
const active = new Map()
const terms = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
const abort = (signal) => signal?.throwIfAborted()
function validate(b) {
  const { every = 30, shardSize = 64, stream = 0, cues = [], tags = [] } = b
  if (!integer(every, 100000) || !integer(shardSize, 128) || !integer(stream + 1, 64)) throw new VideoError("Check the sampling interval and stream.")
  if (
    !Array.isArray(cues) ||
    !Array.isArray(tags) ||
    cues.length + tags.length > 50000 ||
    (cues.length && b.authorized !== true) ||
    (tags.length && b.confirmed !== true)
  )
    throw new VideoError("Authorize timed text and confirm tags first.")
  const ranges = [...cues, ...tags]
    .map(({ startMs, endMs, text, confidence = null }, i) => {
      if (
        !integer(startMs + 1, 1e12) ||
        !integer(endMs, 1e12) ||
        startMs >= endMs ||
        typeof text !== "string" ||
        text.length > 500 ||
        (confidence !== null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1))
      )
        throw new VideoError("Check timed text in source milliseconds.")
      return { startMs, endMs, text, confidence, tag: i >= cues.length }
    })
    .sort((a, b) => a.startMs - b.startMs)
  return { every, shardSize, stream, ranges }
}
// For sparse policies include both sides of timed boundaries. Compare clocks
// by cross multiplication, including negative original stream offsets.
function samples(probe, every, ranges) {
  const {
    pts,
    timeBase: [num, den],
  } = probe
  const wanted = new Set([pts.length - 1])
  for (let i = 0; i < pts.length; i += every) wanted.add(i)
  for (const r of ranges)
    for (const t of [r.startMs, r.endMs]) {
      let lo = 0,
        hi = pts.length
      const point = BigInt(t) * BigInt(den)
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2)
        if (BigInt(pts[mid]) * BigInt(num) * 1000n < point) lo = mid + 1
        else hi = mid
      }
      if (lo > 0) wanted.add(lo - 1)
      if (lo < pts.length) wanted.add(lo)
    }
  return [...wanted].sort((a, b) => a - b)
}
function files(key, n) {
  const stem = key + "-" + n
  return [stem + ".jsonl", stem + ".mjpeg", stem + ".jpg"]
}
function verified(dir, manifest, n) {
  const shard = manifest.shards[n]
  if (!shard) return
  try {
    const data = files(manifest.key, n).map((name, i) => {
      const path = join(dir, name),
        st = lstatSync(path)
      if (!st.isFile() || st.nlink !== 1 || st.size > 32000000) throw Error("Invalid shard")
      const bytes = readFileSync(path)
      if (hash(bytes) !== shard.digests[i]) throw Error("Changed shard")
      return bytes
    })
    const rows = data[0]
      .toString()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    if (rows.length === shard.count) return rows
  } catch {}
}
function stamp(row, key) {
  return fingerprint([key, row.sourcePts, row.frameDigest])
}

// Only frames from the verified decoder in this process can be attached.
const verifiedFrames = new WeakMap()

// This boundary never accepts an audio payload. Only count the encoded bytes
// actually returned, and require an exact approved destination.
export function transferFrames(frames, { destination, approval, pictures = true } = {}) {
  if (
    pictures !== true ||
    typeof destination !== "string" ||
    !destination ||
    destination !== approval?.destination ||
    !integer(approval.images, 1000) ||
    !integer(approval.bytes, 1e9)
  )
    return []
  let left = approval.bytes
  return frames.slice(0, approval.images).flatMap(frame => {
    const jpeg = verifiedFrames.get(frame)
    if (!jpeg || jpeg !== frame.jpeg || Buffer.byteLength(jpeg) > left) return []
    left -= Buffer.byteLength(jpeg)
    return [{ jpeg }]
  })
}
async function query(dir, m, path, b) {
  const hits = [],
    words = terms(b.query).slice(0, 32)
  const expand = b.action === "expand"
  const wanted = new Set(expand && Array.isArray(b.handles) ? b.handles.slice(0, 32) : [])
  const adjacent = integer(b.adjacent, 20) ? b.adjacent : 0
  for (let i = 0; i < m.shards.length; i++) {
    const rows = verified(dir, m, i)
    if (!rows) return { state: "damaged", hits: [] }
    for (const row of rows) {
      const tokens = new Set(terms(row.snippet))
      const score = words.reduce((n, w) => n + Number(tokens.has(w)), 0)
      const handle = stamp(row, m.key)
      if (expand ? !wanted.has(handle) : words.length && !score) continue
      hits.push({ ...row, score, handle })
    }
    if (hits.length > 100) hits.sort((a, b) => b.score - a.score).splice(100)
  }
  if (!expand) return { state: m.state, hits: hits.sort((a, b) => b.score - a.score || a.ptsIn - b.ptsIn).slice(0, 50) }
  const frames = []
  if (!integer(b.images, 32) || !integer(b.bytes, 16000000) || !integer(b.text + 1, 4001) || !hits.length) return { frames }
  const probe = await probeFrames(path, { stream: m.stream, signal: b.signal })
  const targets = new Map()
  for (const hit of hits)
    for (let d = 0; d <= adjacent; d++)
      for (const n of [hit.frame + d, hit.frame - d]) {
        if (n >= 0 && n < probe.pts.length && targets.size < b.images && !targets.has(n)) targets.set(n, d === 0 ? hit : null)
      }
  const numbers = [...targets.keys()].sort((a, b) => a - b)
  let bytes = b.bytes,
    text = b.text
  for await (const data of sampledFrames(path, probe.stream, numbers.map((i) => "eq(n\\," + i + ")").join("+"), b)) {
    const n = numbers.shift(),
      hit = targets.get(n)
    if (hit && (hit.sourcePts !== probe.pts[n] || hash(data) !== hit.frameDigest)) return { state: "unverified", frames: [] }
    const jpeg = data.toString("base64")
    if ((bytes -= jpeg.length) < 0) break
    const snippet = (hit?.snippet ?? "").slice(0, text)
    text -= snippet.length
    frames.push({ sourcePts: probe.pts[n], timeBase: probe.timeBase, frameDigest: hash(data), jpeg, snippet })
  }
  if ((await sourceDigest(path, b.signal)) !== m.source) return { state: "changed", frames: [] }
  for (const frame of frames) verifiedFrames.set(frame, frame.jpeg)
  return { frames }
}

async function sheet(input, count, signal) {
  return (
    await mediaTool(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "mjpeg",
        "-i",
        "pipe:0",
        "-vf",
        `scale=96:-2,tile=8x${Math.ceil(count / 8)}:nb_frames=${count}`,
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-c:v",
        "mjpeg",
        "-",
      ],
      { input, signal, limit: 4000000 },
    )
  ).data
}
function posting(probe, manifest, frame, index, data, spans, offset) {
  const { timeBase, stream, pts, end } = probe
  const ptsIn = pts[frame],
    ptsOut = pts[frame + 1] ?? end
  const sourcePts = ptsIn
  const snippet = spans
    .map((s) => s.text)
    .join(" ")
    .slice(0, 180)
  return {
    source: manifest.source,
    stream,
    timeBase,
    ptsIn,
    ptsOut,
    sourcePts,
    proxyPts: index,
    frame,
    offset,
    length: data.length,
    shotId: manifest.key.slice(0, 16) + "-" + frame,
    frameDigest: hash(data),
    wordRange: spans.length ? [spans[0].first, spans.at(-1).last] : null,
    confidence: spans[0]?.confidence ?? null,
    coverage: "sampled",
    snippet,
  }
}
async function build(ctx) {
  const { dir, b, path, policy, source, key, probe, record, quota, previous } = ctx
  const { every, shardSize, stream, ranges } = policy
  const {
    pts,
    timeBase: [num, den],
  } = probe
  const info = { ...probe, pts: undefined, count: pts.length }
  const m = {
    key,
    source,
    stream,
    every,
    shardSize,
    builds: ctx.builds,
    probe: info,
    state: "partial",
    transcript: b.cues?.length ? "authorized" : "absent",
    shards: [],
  }
  let reused = 0
  const result = (state) => ({ state, probe: info, transcript: m.transcript, reused, shards: m.shards.length, quota, used: ctx.used() })
  if (b.decoder === false || !ctx.builds.decoder) return result("probe-only")
  if (previous && previous.key !== key) throw new VideoError("Review dependents and delete this derived index before changing its source or policy.")
  if (previous && !b.resume) throw new VideoError("Choose Resume to verify and reuse existing shards.")
  if (previous) {
    while (verified(dir, previous, reused)) m.shards.push(previous.shards[reused++])
  }
  const plan = samples(probe, every, ranges),
    count = plan.length
  let index = m.shards.reduce((sum, s) => sum + s.count, 0)
  if (reused === previous?.shards.length && previous.state === "ready") return result("ready")
  let words = 0,
    next = 0,
    spans = [],
    rows = [],
    images = [],
    offset = 0
  for (const r of ranges) {
    r.first = words
    words += terms(r.text).length
    r.last = words
  }
  const ticks = (p) => BigInt(p) * BigInt(num) * 1000n
  const ms = (t) => BigInt(t) * BigInt(den)
  // Bound the argument size on Windows. For dense cue lists filter in
  // the consumer rather than building an unbounded command line.
  const extra = plan.filter((n) => n % every !== 0)
  const dense = extra.length > 400
  const expression = ["not(mod(n\\," + every + "))", ...extra.map((n) => "eq(n\\," + n + ")")].join("+")
  const select = dense ? "1" : `gte(n\\,${plan[index] ?? pts.length})*(${expression})`
  let decoded = -1
  try {
    let used = ctx.used()
    if (used + 1024 > quota) return result("quota")
    for await (const data of sampledFrames(path, probe.stream, select, b)) {
      abort(b.signal)
      const frame = plan[index]
      if (dense && ++decoded !== frame) continue
      if (frame === undefined) throw Error("Unexpected frame")
      const start = ticks(pts[frame]),
        stop = ticks(pts[frame + 1] ?? probe.end)
      while (next < ranges.length && ms(ranges[next].startMs) < stop) spans.push(ranges[next++])
      spans = spans.filter((r) => ms(r.endMs) > start)
      rows.push(posting(probe, m, frame, index, data, spans, offset))
      images.push(data)
      offset += data.length
      index++
      b.onSample?.(index)
      abort(b.signal)
      if (rows.length < shardSize && index < count) continue
      const proxy = Buffer.concat(images)
      const buffers = [Buffer.from(rows.map((r) => JSON.stringify(r)).join("\n") + "\n"), proxy, await sheet(proxy, rows.length, b.signal)]
      const names = files(key, m.shards.length)
      const shard = { count: rows.length, digests: buffers.map(hash) }
      const draft = { ...m, shards: [...m.shards, shard, ...(previous?.shards.slice(m.shards.length + 1) ?? [])] }
      const required = buffers.reduce((n, x) => n + x.length, Buffer.byteLength(JSON.stringify(draft)))
      if (used + required + Buffer.byteLength(JSON.stringify(draft)) > quota || required > 32000000) return result("quota")
      const disk = statfsSync(dir)
      if (disk.bavail * disk.bsize < required + 1048576) return result("probe-only")
      abort(b.signal)
      const created = []
      try {
        for (const [i, name] of names.entries()) {
          const file = join(dir, name)
          const st = lstatSync(file, { throwIfNoEntry: false })
          if (st && (!st.isFile() || st.nlink !== 1 || !previous?.shards[m.shards.length])) throw Error("Unexpected private file")
          writeAtomic(file, buffers[i])
          if (!st) created.push(file)
        }
        record.write(draft)
      } catch (error) {
        for (const file of created) rmSync(file, { force: true })
        throw error
      }
      // Charge the new payload once. The replaced manifest is not retained.
      if (previous?.shards[m.shards.length]) used = ctx.used()
      else used += required - (m.shards.length ? Buffer.byteLength(JSON.stringify(m)) : 0)
      m.shards.push(shard)
      rows = []
      images = []
      offset = 0
    }
    if (index !== count || (await sourceDigest(path, b.signal)) !== source) return result("changed")
    abort(b.signal)
    m.state = "ready"
    record.write(m)
    return result("ready")
  } catch (error) {
    if (b.signal?.aborted) return result("cancelled")
    if (error.code === "ENOSPC" || !m.shards.length) return result("probe-only")
    return result("partial")
  }
}

const version = async (name) => hash((await mediaTool(name, ["-version"])).data)
export async function videoIndex(project, options, home = kriyaHome()) {
  const { file, action, quota = quotaDefault } = options
  if (typeof file !== "string" || !file || !integer(quota, 8 * 1024 ** 3)) throw new VideoError("Select a clip and a valid project quota.")
  const dir = privateDir(home, "video-index", fingerprint(project.id))
  const slot = hash(file),
    record = sidecar(dir, slot)
  if (action === "cancel") {
    const job = active.get(dir)
    if (job?.file === file) job.controller.abort()
    return { state: "cancelling" }
  }
  const controller = new AbortController()
  const b = { ...options, signal: options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal }
  const previous = record.read()
  if (previous && (!/^[a-f0-9]{64}$/.test(previous.key) || !Array.isArray(previous.shards))) throw new VideoError("Damaged index manifest.")
  const used = () => readdirSync(dir).reduce((sum, f) => sum + lstatSync(join(dir, f)).size, 0)
  const dependents = previous ? previous.shards.flatMap((_, n) => files(previous.key, n)) : []
  const inspect = {
    used: used(),
    quota,
    transcript: previous?.transcript,
    probe: previous?.probe,
    dependents,
    preview: fingerprint(["delete", slot, previous]),
    state: previous?.state ?? "absent",
  }
  if (action === "inspect") return inspect
  if (action === "delete") {
    if (!previous || b.preview !== inspect.preview) throw new VideoError("Preview the affected index, proxies and sheets first.")
    const lock = join(dir, "project.lock")
    closeSync(openSync(lock, "wx", 0o600))
    try {
      if (active.has(dir) || fingerprint(record.read()) !== fingerprint(previous)) throw new VideoError("Index changed. Review again.")
      for (const name of dependents) rmSync(join(dir, name), { force: true })
      record.remove()
      return { state: "deleted", used: used(), quota }
    } finally {
      rmSync(lock, { force: true })
    }
  }
  if (action === "build") {
    if (active.has(dir)) throw new VideoError("Another clip is indexing in this project.")
    active.set(dir, { file, controller })
  }
  try {
    let path, source
    try {
      path = mediaPath(project.folder, b.remap ?? file).path
      source = await sourceDigest(path, b.signal)
    } catch {
      return { state: b.signal.aborted ? "cancelled" : "offline", hits: [] }
    }
    if (["search", "expand"].includes(action)) {
      if (!previous) return { state: "absent", hits: [] }
      if (source !== previous.source) return { state: "changed", hits: [] }
      return query(dir, previous, path, b)
    }
    const policy = validate(b)
    const builds = { probe: await version("ffprobe").catch(() => null), decoder: await version("ffmpeg").catch(() => null) }
    const key = fingerprint([2, slot, source, builds, policy])
    const preview = fingerprint(["build", key, quota, previous, !!b.resume])
    if (action === "preview")
      return {
        ...inspect,
        preview,
        writes: ["manifest", "JSONL postings", "MJPEG proxy with boundary frames", "JPEG contact sheets"],
        every: policy.every,
      }
    if (action !== "build" || preview !== b.preview) throw new VideoError("Preview these local writes first.")
    const lock = join(dir, "project.lock")
    closeSync(openSync(lock, "wx", 0o600))
    try {
      if (fingerprint(record.read()) !== fingerprint(previous)) throw new VideoError("Preview again.")
      const probe = await probeFrames(path, { stream: policy.stream, signal: b.signal }).catch(() => null)
      if (!probe) return { state: b.signal.aborted ? "cancelled" : "unreadable", transcript: "absent" }
      return await build({ dir, b, path, policy, source, key, probe, record, quota, previous, builds, used })
    } finally {
      rmSync(lock, { force: true })
    }
  } finally {
    if (action === "build") active.delete(dir)
  }
}
