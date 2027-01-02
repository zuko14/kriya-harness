import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, sep, toNamespacedPath } from "node:path"
import { isDeepStrictEqual } from "node:util"

export async function sourceDigest(path, signal) {
  const hash = createHash("sha256")
  const file = toNamespacedPath(path)
  if (!(await stat(file)).isFile()) throw Error("Missing file")
  for await (const bytes of createReadStream(file, { signal })) hash.update(bytes)
  return hash.digest("hex")
}
const positive = (n) => Number.isSafeInteger(n) && n > 0
const pair = (a) => Array.isArray(a) && a.length === 2 && a.every(positive)
const hash = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)
function check(ok, why) {
  if (!ok) throw Error(why)
}
const schema = (x) => x?.OTIO_SCHEMA?.split(".")[0]
const supported = new Set(["Timeline.1", "Stack.1", "Track.1", "Clip.1", "Clip.2", "ExternalReference.1", "Gap.1", "Transition.1"])
const sum = (a, b) => {
  check(Number.isSafeInteger(a + b), "time overflow")
  return a + b
}

// A RationalTime rate identifies a declared rate. No arithmetic on its
// floating point approximation, and no implicit rounding between grids.
export function normalizeOTIO(input) {
  const obj = typeof input === "string" ? JSON.parse(input) : input
  const { profile, rateNum, rateDen, dropFrame, displaySize, pixelAspect, fontHashes = [] } = obj.metadata?.kriya ?? {}
  check(supported.has(obj.OTIO_SCHEMA) && profile === "otio-cuts" && schema(obj) === "Timeline" && schema(obj.tracks) === "Stack", "profile")
  check(
    positive(rateNum) &&
      positive(rateDen) &&
      typeof dropFrame === "boolean" &&
      (!dropFrame || (rateDen === 1001 && [30000, 60000].includes(rateNum))),
    "rate",
  )
  check(pair(displaySize) && pair(pixelAspect) && Array.isArray(fontHashes) && fontHashes.every(hash), "geometry or fonts")
  const time = (t) => {
    check(Number.isSafeInteger(t?.value) && t.value >= 0 && t.rate === rateNum / rateDen, "time grid")
    return t.value
  }
  const range = (r) => {
    const start = time(r?.start_time),
      duration = time(r?.duration)
    check(duration > 0, "empty range")
    return [start, sum(start, duration)]
  }
  const reels = new Map(),
    effects = [],
    omissions = []
  const inspect = (x) => {
    check(supported.has(x.OTIO_SCHEMA), "unsupported schema")
    check(!x.source_range || ["Clip", "Gap"].includes(schema(x)), "unsupported trim")
    check(x.enabled !== false, "disabled item")
    for (const e of x.effects ?? []) {
      const name = e.effect_name || schema(e) || "effect"
      effects.push(name)
      omissions.push(name)
    }
  }
  inspect(obj.tracks)
  check(!obj.global_start_time || time(obj.global_start_time) === 0, "timeline origin")
  const tracks = obj.tracks.children.map((track) => {
    check(schema(track) === "Track" && ["Video", "Audio"].includes(track.kind), "track")
    inspect(track)
    const cuts = []
    let cursor = 0
    for (const clip of track.children) {
      if (schema(clip) === "Transition") {
        omissions.push("transition")
        continue
      }
      inspect(clip)
      const [inPts, outPts] = range(clip.source_range)
      const timelineIn = cursor,
        timelineOut = sum(cursor, outPts - inPts)
      cursor = timelineOut
      if (schema(clip) === "Gap") {
        check(clip.metadata?.kriya?.black === true, "undeclared gap")
        cuts.push({ black: true, timelineIn, timelineOut })
        continue
      }
      check(schema(clip) === "Clip", "unsupported item")
      const ref = clip.OTIO_SCHEMA === "Clip.2" ? clip.media_references?.[clip.active_media_reference_key] : clip.media_reference
      check(ref?.OTIO_SCHEMA === "ExternalReference.1" && typeof ref.target_url === "string" && ref.target_url, "missing reference")
      const { sourceHash, reel } = ref.metadata ?? {}
      check(hash(sourceHash), "missing reference hash")
      if (reel !== undefined) {
        check(typeof reel === "string" && reel.trim(), "invalid reel")
        const id = reel.trim().normalize("NFC").toLowerCase()
        check(!reels.has(id) || reels.get(id) === sourceHash, "ambiguous reel")
        reels.set(id, sourceHash)
      }
      const [first, last] = range(ref.available_range)
      check(first <= inPts && outPts <= last, "source range")
      cuts.push({ sourceHash, url: ref.target_url, inPts, outPts, timelineIn, timelineOut })
    }
    check(cuts.length, "empty track")
    return { kind: track.kind, cuts }
  })
  const video = tracks.filter((t) => t.kind === "Video")
  check(video.length === 1, "expected one picture track")
  check(
    tracks.every((t) => t.cuts.at(-1).timelineOut === video[0].cuts.at(-1).timelineOut),
    "undeclared end gap",
  )
  return { profile, rateNum, rateDen, dropFrame, displaySize, pixelAspect, tracks, fontHashes, effects, omissions, rounding: "exact-only" }
}

export function compareCuts(expected, actual) {
  const issues = []
  for (const field of ["profile", "rateNum", "rateDen", "dropFrame", "displaySize", "pixelAspect", "fontHashes", "effects", "omissions"])
    if (!isDeepStrictEqual(expected[field], actual[field]))
      issues.push({ pixelAspect: "aspect", displaySize: "geometry", fontHashes: "fonts" }[field] ?? field)
  let first = Infinity
  for (let i = 0; i < Math.max(expected.tracks.length, actual.tracks.length); i++) {
    const a = expected.tracks[i],
      b = actual.tracks[i]
    if (a?.kind !== b?.kind) {
      first = 0
      break
    }
    for (let j = 0; j < Math.max(a.cuts.length, b.cuts.length); j++) {
      const x = a.cuts[j],
        y = b.cuts[j]
      if (!x || !y || ["sourceHash", "inPts", "timelineIn", "black"].some((k) => x[k] !== y[k]))
        first = Math.min(first, x?.timelineIn ?? Infinity, y?.timelineIn ?? Infinity)
      else if (x.outPts !== y.outPts || x.timelineOut !== y.timelineOut) first = Math.min(first, x.timelineOut, y.timelineOut)
    }
  }
  if (first !== Infinity) issues.push("cut")
  return { issues, firstDifferingFrame: first === Infinity ? null : first }
}

function portable(raw) {
  const path = (raw.startsWith("file:///") ? decodeURIComponent(raw.slice(7)) : raw)
    .replaceAll("\\", "/")
    .replace(/^\/([a-z]:\/)/i, "$1")
    .replace(/\/$/, "")
  check(/^(?:[a-z]:)?\/(?!\/)/i.test(path) && !path.split("/").some((x) => x === ".." || x === "." || /[. ]$/.test(x)), "unsafe path")
  return path
}
async function mapped(url, roots) {
  const path = portable(url)
  const matches = Object.entries(roots).filter(([from]) => {
    const prefix = portable(from) + "/"
    return /^[a-z]:/i.test(path) ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix)
  })
  check(matches.length === 1, "ambiguous root")
  const [[from, to]] = matches
  check(isAbsolute(to), "unapproved root")
  const root = await realpath(to),
    tail = path.slice(portable(from).length + 1)
  check(!tail.includes(":"), "unsafe path")
  const file = await realpath(toNamespacedPath(join(root, tail))),
    rel = relative(root, file)
  check(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep), "outside root")
  return file
}
export async function relink(manifest, { roots = {}, fonts = {} } = {}) {
  const links = [],
    issues = new Set()
  const seen = new Set()
  async function verify(url, digest, kind) {
    const key = JSON.stringify([url, digest, kind])
    if (seen.has(key)) return
    seen.add(key)
    let file, issue
    try {
      file = await mapped(url, roots)
      if ((await sourceDigest(file)) !== digest) issue = kind + "-hash"
    } catch {
      issue = "missing-" + kind
    }
    if (issue) issues.add(issue)
    links.push({ url, digest, file, issue })
  }
  for (const track of manifest.tracks) for (const cut of track.cuts) if (!cut.black) await verify(cut.url, cut.sourceHash, "media")
  for (const digest of manifest.fontHashes) await verify(fonts[digest], digest, "font")
  return { links, issues: [...issues] }
}
