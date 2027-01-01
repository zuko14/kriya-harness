import { digest } from "./local-transaction.js"
import { checkKit } from "./video-kit.js"
import { isDeepStrictEqual } from "node:util"
import { compareCuts, normalizeOTIO, relink, sourceDigest } from "./video-interchange.js"
import { mediaInput, mediaTool, probeFrames } from "./video-footage.js"

async function measure(path, index, signal) {
  let clipped = 0,
    samples = 0,
    nonzero = false,
    carry = Buffer.alloc(0),
    invalid = false
  try {
    // Count actual full-scale PCM samples before any loudness normalization.
    const { log } = await mediaTool(
      "ffmpeg",
      [
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-xerror",
        ...mediaInput(path),
        "-map",
        "0:" + index,
        "-af",
        "ebur128=peak=true:framelog=verbose",
        "-f",
        "f64le",
        "-",
      ],
      {
        signal,
        consume(chunk) {
          const data = carry.length ? Buffer.concat([carry, chunk]) : chunk
          let i = 0
          for (; i + 8 <= data.length; i += 8) {
            const x = data.readDoubleLE(i)
            if (!Number.isFinite(x)) invalid = true
            if (x !== 0) nonzero = true
            if (Math.abs(x) >= 1) clipped++
            samples++
          }
          carry = data.subarray(i)
        },
      },
    )
    if (!samples || carry.length || invalid) throw Error("Invalid PCM")
    const summary = log.split("Summary:").at(-1)
    const lufs = Number(/\bI:\s*(-?[\d.]+) LUFS/.exec(summary)?.[1])
    const peak = Number(/Peak:\s*(-?[\d.]+) dBFS/.exec(summary)?.[1])
    return {
      index,
      state: nonzero ? "decoded" : "silent",
      clipped,
      lufs: nonzero && Number.isFinite(lufs) && lufs > -70 ? lufs : null,
      truePeak: nonzero && Number.isFinite(peak) ? peak : null,
    }
  } catch (error) {
    if (signal?.aborted) throw error
    return { index, state: "unreadable", clipped: null, lufs: null, truePeak: null }
  }
}
export async function decodeMaster(path, { signal } = {}) {
  try {
    const digest = await sourceDigest(path, signal)
    const probe = await probeFrames(path, { signal })
    const audio = []
    for (const { index } of probe.audio) audio.push(await measure(path, index, signal))
    if ((await sourceDigest(path, signal)) !== digest) throw Error("Master changed")
    return { ...probe, digest, state: "decoded", audio }
  } catch (error) {
    if (signal?.aborted) throw error
    return { state: "unreadable", audio: [] }
  }
}
// A report handed to a pack must still be the exact result of this local decode.
// Persisted or edited reports require an explicit preflight again.
const measured = new WeakMap()
export function measuredCut(report, cutHash) {
  return Boolean(cutHash) && report?.clean === true && report.cutHash === cutHash && measured.get(report) === digest(report)
}

// Pack segments are integer milliseconds. Check every source and edge
// against the approved picture track, including ordering. Never round a
// fractional edge onto a neighbouring frame to make a pack fit.
function matchesSourceMap(actual, segments) {
  const { cuts } = actual.tracks.find(t => t.kind === "Video")
  const boundary = (ms, frame) => Number.isSafeInteger(ms) && ms >= 0 &&
    BigInt(ms) * BigInt(actual.rateNum) === BigInt(frame) * BigInt(actual.rateDen) * 1000n
  return Array.isArray(segments) && segments.length === cuts.length && cuts.every((cut, i) => {
    const segment = segments[i]
    return !cut.black && segment?.hash === cut.sourceHash && boundary(segment.start, cut.inPts) && boundary(segment.end, cut.outPts)
  })
}

export async function preflight({ approved, otio, master, policy = {}, signal, kit, evidence, sourceMap, ...maps }) {
  const cutHash = sourceMap && digest(sourceMap)
  approved = structuredClone(approved)
  policy = structuredClone(policy)
  for (const name of ["minLUFS", "maxLUFS", "maxTruePeak", "maxClipped", "audioStreams"]) {
    if (policy[name] !== undefined && !Number.isFinite(policy[name])) throw Error("Invalid audio policy")
  }
  const actual = structuredClone(normalizeOTIO(otio))
  const comparison = compareCuts(approved, actual)
  const matched = sourceMap === undefined || matchesSourceMap(actual, sourceMap)
  const report = await relink(actual, maps)
  const decoded = await decodeMaster(master, { signal })
  const issues = new Set([...comparison.issues, ...report.issues])
  if (!matched) issues.add("source-map")
  if (actual.omissions.length) issues.add("omissions")
  if (decoded.state !== "decoded") issues.add("unreadable-master")
  else {
    const {
      pts,
      timeBase: [num, den],
      end,
      audio,
    } = decoded
    const frames = Math.max(...approved.tracks.map((t) => t.cuts.at(-1).timelineOut))
    const onGrid = (p, i) =>
      (BigInt(p) - BigInt(pts[0])) * BigInt(num) * BigInt(approved.rateNum) === BigInt(i) * BigInt(den) * BigInt(approved.rateDen)
    if (pts.length !== frames || !onGrid(end, frames)) {
      issues.add("duration")
      comparison.firstDifferingFrame = Math.min(comparison.firstDifferingFrame ?? Infinity, pts.length, frames)
    }
    const first = pts.findIndex((p, i) => !onGrid(p, i))
    if (first >= 0) {
      issues.add("cadence")
      comparison.firstDifferingFrame = Math.min(first, comparison.firstDifferingFrame ?? Infinity)
    }
    if (!isDeepStrictEqual(decoded.displaySize, policy.displaySize ?? approved.displaySize)) issues.add("geometry")
    if (!isDeepStrictEqual(decoded.pixelAspect, policy.pixelAspect ?? approved.pixelAspect)) issues.add("aspect")
    if (!audio.length && [policy.minLUFS, policy.maxLUFS, policy.maxTruePeak, policy.maxClipped].some(Number.isFinite)) issues.add("unmeasured-audio")
    if (audio.length !== (policy.audioStreams ?? approved.tracks.filter((t) => t.kind === "Audio").length)) issues.add("audio-streams")
    for (const a of audio) {
      if (a.state === "unreadable") issues.add("unreadable-audio")
      if (a.lufs === null || a.truePeak === null) issues.add("unmeasured-audio")
      if (a.lufs !== null && (a.lufs > policy.maxLUFS || a.lufs < policy.minLUFS)) issues.add("loudness")
      if (a.truePeak !== null && a.truePeak > policy.maxTruePeak) issues.add("true-peak")
      if (a.clipped > (policy.maxClipped ?? 0)) issues.add("clipping")
    }
  }
  const kitResult = kit && checkKit(kit, { ...evidence, audio: decoded.audio })
  if (kitResult && kitResult.state !== "pass") issues.add("kit-" + kitResult.state)
  const result = { ...comparison, ...(cutHash && { cutHash }), ...(kitResult && { kitResult }), issues: [...issues], clean: !issues.size, import: "pending", actual, report, decoded }
  if (result.clean) measured.set(result, digest(result))
  return result
}

// An observation is a separate owner action, never inferred from bridge readiness.
export function confirmImport(result, { build, observation, omissions }) {
  if (
    !result?.clean || result.import !== "pending" || measured.get(result) !== digest(result) ||
    typeof build !== "string" ||
    !build.trim() ||
    typeof observation !== "string" ||
    !observation.trim() ||
    !isDeepStrictEqual(omissions, result.actual.omissions)
  )
    throw Error("Need a clean comparison and human observation with build and omissions")
  const confirmed = { ...result, import: "confirmed", receipt: { kind: "human", build, observation, omissions, master: result.decoded.digest } }
  measured.set(confirmed, digest(confirmed))
  return confirmed
}
