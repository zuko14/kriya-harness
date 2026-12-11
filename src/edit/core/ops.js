// Operations (EDIT_ENGINE §4): the only way anything changes. Each is validated
// for shape, then for meaning, and a batch applies whole or not at all. Undo needs
// no inverse per operation: history moves HEAD and replays (history.js).

import { anchorSource, openIndex, wordAfter, wordAt, wordBefore } from "./anchors.js"
import { TRANSITION_MAX, TRANSITION_MIN, TRANSITIONS } from "./transitions.js"
import { check, cleanLabel, EFFECTS, KEYS, SHAPES, validateProject } from "./project.js"
import { snapToFrame } from "./time.js"
import { AGENT_CAP_PER_MINUTE, EFFECTS as FX, keysProblem, MOVES, regionOf, valuesOf } from "./effects.js"
import { STYLE_PACKS } from "./style-packs.js"
import { cleanTypeKit } from "./type-kit.js"

// A sound's mix in the storyboard and the music's level: what the Studio offers, and nothing a render can't take
export const MIX_LIMITS = Object.freeze({ level: [-30, 6], fade: 10 * 705_600_000, duck: [-24, 0] })
function checkMix(mix, what) {
  const [low, high] = MIX_LIMITS.level
  if (mix.level !== undefined && !(mix.level >= low && mix.level <= high)) refuse("bad_mix", `${what}: a level is ${low} to +${high} dB`)
  for (const edge of ["fadeIn", "fadeOut"]) if (mix[edge] !== undefined && mix[edge] > MIX_LIMITS.fade) refuse("bad_mix", `${what}: a fade is at most 10 seconds`)
  if (mix.duck !== undefined && !(mix.duck >= MIX_LIMITS.duck[0] && mix.duck <= MIX_LIMITS.duck[1])) refuse("bad_mix", `${what}: the music dips 0 to 24 dB under speech`)
}

class Refused extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const refuse = (code, message) => {
  throw new Refused(code, message)
}

const ROLE_ORDER = ["base", "broll", "matte", "overlay", "caption", "dialogue", "sfx", "music", "ambience"]
const SEQUENCED = ["video", "audio", "image"]
const PICTURE = ["video", "image"]
const ONE = { n: 1, d: 1 }
const SPAN = { "until?": "ref", "duration?": "flicks" }

const sequenceOf = (s) => s.project.sequences.find((q) => q.id === s.project.active)
const trackOf = (s, clip) => sequenceOf(s).tracks.find((t) => t.id === clip.track)
const isBase = (s, clip) => trackOf(s, clip).role === "base"
const newId = (s, prefix) => `${prefix}${s.project.nextId++}`

function ensureTrack(s, role) {
  const sequence = sequenceOf(s)
  let track = sequence.tracks.find((t) => t.role === role)
  if (!track) {
    track = { id: `t-${role}`, role, order: ROLE_ORDER.indexOf(role), muted: false, locked: false }
    sequence.tracks.push(track)
  }
  if (track.locked) refuse("track_locked", `the ${role} track is locked, so nothing can change on it`)
  return track
}

function clipOf(s, id) {
  const clip = sequenceOf(s).clips.find((c) => c.id === id)
  if (!clip) refuse("unknown_clip", `there is no clip "${id}" in this sequence`)
  return clip
}

function writable(s, id) {
  const clip = clipOf(s, id)
  if (trackOf(s, clip).locked) refuse("track_locked", `clip "${id}" is on a locked track, so it can't change`)
  return clip
}

function assetOf(s, id, kinds) {
  const asset = s.project.assets.find((a) => a.id === id)
  if (!asset) refuse("unknown_asset", `there is no asset "${id}" in this project`)
  if (kinds && !kinds.includes(asset.kind)) refuse("wrong_asset_kind", `asset "${id}" is ${asset.kind}; this needs ${kinds.join(" or ")}`)
  return asset
}

// Every anchor must point at something real before it enters the project
function known(s, ref) {
  if (typeof ref === "number") return
  if (ref.word !== undefined && !s.index.word.has(ref.word)) refuse("unknown_word", `word "${ref.word}" isn't in the transcript`)
  if (ref.shot !== undefined && !s.index.shot.has(ref.shot)) refuse("unknown_shot", `shot "${ref.shot}" isn't in the index`)
  if (ref.beat !== undefined && !s.index.beat.has(ref.beat)) refuse("unknown_beat", `beat "${ref.beat}" isn't in the index`)
  if (ref.marker !== undefined && !sequenceOf(s).markers.some((m) => m.name === ref.marker || m.id === ref.marker)) refuse("unknown_marker", `there is no marker "${ref.marker}"`)
  if (ref.clip !== undefined) clipOf(s, ref.clip)
}

/** A reference as a time inside an asset. */
function sourceEdge(s, ref, asset, edge) {
  if (typeof ref === "number") return ref
  known(s, ref)
  const place = anchorSource(ref, s.index, edge)
  if (!place) refuse("not_a_source_time", "this needs a word, a shot or a time inside the asset")
  if (place.asset !== asset) refuse("wrong_asset", `that anchor is in asset "${place.asset}", not "${asset}"`)
  return place.t
}

const clipRange = (s, clip) => [sourceEdge(s, clip.source.in, clip.source.asset, "start"), sourceEdge(s, clip.source.out, clip.source.asset, "end")]

function checkRange(s, asset, from, to) {
  if (to <= from) refuse("range_inverted", "the range ends before it starts; give the earlier point first")
  if (from < 0 || (asset.facts.duration !== undefined && to > asset.facts.duration)) refuse("longer_than_source", `that range runs past the end of asset "${asset.id}"`)
}

function anchorAsset(s, op, fallback) {
  if (op.asset) return op.asset
  for (const ref of [op.from, op.to]) {
    if (typeof ref === "object") {
      known(s, ref)
      const place = anchorSource(ref, s.index)
      if (place) return place.asset
    }
  }
  if (fallback) return fallback
  refuse("needs_asset", "a range given as plain times needs an asset")
}

function addClip(s, role, fields) {
  const clip = { id: newId(s, "c"), track: ensureTrack(s, role).id, source: null, at: null, effects: [], speed: ONE, createdBy: s.author, ...fields }
  sequenceOf(s).clips.push(clip)
  return clip
}

function span(s, op) {
  if (op.until === undefined && op.duration === undefined) refuse("needs_duration", "say how long it lasts, with duration or until")
  if (op.until !== undefined) known(s, op.until)
  return op.until !== undefined ? { until: op.until } : { duration: op.duration }
}

/** Sets an effect, merging into one of the same type so each clip has one of each. */
function setEffect(clip, effect) {
  const i = clip.effects.findIndex((e) => e.type === effect.type)
  if (i >= 0) clip.effects[i] = { ...clip.effects[i], ...effect }
  else clip.effects.push(effect)
}

// Optional fields of an operation, left out when not given
const given = (op, keys) => Object.fromEntries(keys.filter((key) => op[key] !== undefined).map((key) => [key, op[key]]))

function musicClip(s) {
  const clip = sequenceOf(s).clips.find((c) => trackOf(s, c).role === "music")
  if (!clip) refuse("no_music", "there is no music yet; use set_music first")
  return writable(s, clip.id)
}

function block(s, op, blockId, version, variables) {
  known(s, op.at)
  return addClip(s, "overlay", { at: op.at, ...span(s, op), effects: [{ type: "block", blockId, version, variables }] })
}

function splitClip(s, clip, cut, cutTime) {
  const second = { ...structuredClone(clip), id: newId(s, "c") }
  clip.source.out = cut.out
  second.source.in = cut.in
  const inFirst = (effect) => sourceEdge(s, effect.at, clip.source.asset, "start") < cutTime
  clip.effects = clip.effects.filter((e) => e.type !== "freeze" || inFirst(e))
  second.effects = second.effects.filter((e) => (e.type !== "freeze" || !inFirst(e)) && e.type !== "transition")
  const clips = sequenceOf(s).clips
  clips.splice(clips.indexOf(clip) + 1, 0, second)
  return second
}

function removeFrom(s, op, asset, from, to) {
  const words = s.index.words.get(asset) ?? []
  // Keep word anchors at the words either side, so what's left follows them too
  const outRef = (start) => {
    if (op.from.word === undefined) return op.from
    const word = wordBefore(words, from)
    return word && word.end > start ? { word: word.id, edge: "end" } : null
  }
  const inRef = (end) => {
    if (op.to.word === undefined) return op.to
    const word = wordAfter(words, to)
    return word && word.start < end ? { word: word.id, edge: "start" } : null
  }
  let touched = false
  for (const clip of [...sequenceOf(s).clips]) {
    if (!clip.source || clip.source.asset !== asset || !isBase(s, clip)) continue
    const [start, end] = clipRange(s, clip)
    if (end <= from || start >= to) continue
    writable(s, clip.id)
    touched = true
    const left = start < from ? outRef(start) : null
    const right = end > to ? inRef(end) : null
    if (left !== null && right !== null) splitClip(s, clip, { out: left, in: right }, from)
    else if (left !== null) clip.source.out = left
    else if (right !== null) clip.source.in = right
    else sequenceOf(s).clips.splice(sequenceOf(s).clips.indexOf(clip), 1)
  }
  if (!touched) refuse("range_not_on_timeline", "that range isn't on the timeline, so there is nothing to remove")
}

const OPS = {
  // Selection
  keep_range: {
    // exact: cut where it's asked, not moved off a word or padded (a montage's cuts stay on the beat)
    fields: { asset: "id", from: "ref", to: "ref", "after?": { nullable: "id" }, "exact?": "bool" },
    run(op, s) {
      const asset = assetOf(s, op.asset, SEQUENCED)
      checkRange(s, asset, sourceEdge(s, op.from, asset.id, "start"), sourceEdge(s, op.to, asset.id, "end"))
      const clip = addClip(s, "base", { source: { asset: asset.id, in: op.from, out: op.to }, ...(op.exact ? { seamIn: true, seamOut: true } : {}) })
      if (op.after === undefined) return
      const clips = sequenceOf(s).clips
      clips.pop()
      clips.splice(op.after === null ? 0 : clips.indexOf(clipOf(s, op.after)) + 1, 0, clip)
    },
  },
  // A cold open (ED story): a moment from later plays first, then the story starts. The
  // clip is marked an echo, so captions and anchors stay on the moment itself; mono puts it
  // in black and white, the classic teaser
  cold_open: {
    fields: { asset: "id", from: "ref", to: "ref", "mono?": "bool" },
    run(op, s) {
      const asset = assetOf(s, op.asset, SEQUENCED)
      checkRange(s, asset, sourceEdge(s, op.from, asset.id, "start"), sourceEdge(s, op.to, asset.id, "end"))
      const clip = addClip(s, "base", { source: { asset: asset.id, in: op.from, out: op.to }, echo: true })
      const clips = sequenceOf(s).clips
      clips.pop()
      clips.splice(0, 0, clip)
      if (op.mono) setEffect(clip, { type: "grade", saturation: 0, gain: 1.12, vignette: 0.4 })
    },
  },
  remove_range: {
    fields: { "asset?": "id", from: "ref", to: "ref" },
    run(op, s) {
      const asset = anchorAsset(s, op)
      const from = sourceEdge(s, op.from, asset, "start")
      const to = sourceEdge(s, op.to, asset, "end")
      if (to <= from) refuse("range_inverted", "the range ends before it starts; give the earlier point first")
      removeFrom(s, op, asset, from, to)
    },
  },
  use_take: {
    fields: { clip: "id", "asset?": "id", from: "ref", to: "ref" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("no_source", `clip "${op.clip}" has no source to replace`)
      const asset = assetOf(s, anchorAsset(s, op, clip.source.asset), SEQUENCED)
      checkRange(s, asset, sourceEdge(s, op.from, asset.id, "start"), sourceEdge(s, op.to, asset.id, "end"))
      clip.source = { asset: asset.id, in: op.from, out: op.to }
    },
  },
  reorder: {
    fields: { clip: "id", after: { nullable: "id" } },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!isBase(s, clip)) refuse("not_on_base", "only clips on the main picture have an order; other clips follow their anchors")
      if (op.after === op.clip) refuse("same_clip", "a clip can't go after itself")
      if (op.after !== null && !isBase(s, clipOf(s, op.after))) refuse("not_on_base", `clip "${op.after}" isn't on the main picture`)
      const clips = sequenceOf(s).clips
      clips.splice(clips.indexOf(clip), 1)
      clips.splice(op.after === null ? 0 : clips.indexOf(clipOf(s, op.after)) + 1, 0, clip)
    },
  },
  trim: {
    fields: { clip: "id", "in?": "ref", "out?": "ref", "audioLead?": "flicks", "audioLag?": "flicks" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("no_source", `clip "${op.clip}" has no source to trim`)
      const source = { ...clip.source, ...given(op, ["in", "out"]) }
      checkRange(s, assetOf(s, source.asset), ...clipRange(s, { source }))
      clip.source = source
      Object.assign(clip, given(op, ["audioLead", "audioLag"]))
    },
  },
  split: {
    fields: { clip: "id", at: "ref" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("no_source", `clip "${op.clip}" has no source to split`)
      const t = sourceEdge(s, op.at, clip.source.asset, "start")
      const [start, end] = clipRange(s, clip)
      if (t <= start || t >= end) refuse("outside_clip", `that point isn't inside clip "${op.clip}"`)
      if (typeof op.at === "number" && wordAt(s.index.words.get(clip.source.asset) ?? [], t)) refuse("cut_inside_word", "that time is inside a word; split at a word's edge instead")
      // Exact: a split is one continuous cut, so neither side takes a pad
      const cut = typeof op.at === "number" ? op.at : { ...op.at, exact: true }
      splitClip(s, clip, { out: cut, in: cut }, t)
    },
  },
  ripple_delete: {
    fields: { clip: "id" },
    run(op, s) {
      const clips = sequenceOf(s).clips
      clips.splice(clips.indexOf(writable(s, op.clip)), 1)
    },
  },

  // Picture
  punch_in: {
    // x, y (ED11): where to zoom, in thousandths of the framed picture; both or neither. ease "smooth" eases in and out
    fields: { at: "ref", ...SPAN, scale: "num", "ease?": "str", "x?": "int", "y?": "int" },
    run(op, s) {
      known(s, op.at)
      if (op.scale <= 1) refuse("bad_scale", "a punch-in's scale must be above 1")
      if ((op.x === undefined) !== (op.y === undefined) || [op.x, op.y].some((v) => v !== undefined && (v < 0 || v > 1000))) refuse("bad_focus", "a punch-in's focus needs both x and y, each from 0 to 1000")
      if (op.until !== undefined) known(s, op.until)
      addClip(s, "overlay", { at: op.at, ...given(op, ["until", "duration"]), effects: [{ type: "zoom", scale: op.scale, ...given(op, ["ease", "x", "y"]) }] })
    },
  },
  reframe: {
    fields: { clip: "id", mode: { enum: ["subject", "fixed"] }, "x?": "int", "y?": "int" },
    run(op, s) {
      setEffect(writable(s, op.clip), { type: "reframe", mode: op.mode, ...given(op, ["x", "y"]) })
    },
  },
  place_broll: {
    fields: { asset: "id", at: "ref", "in?": "flicks", "out?": "flicks", ...SPAN },
    run(op, s) {
      const asset = assetOf(s, op.asset, PICTURE)
      known(s, op.at)
      const start = op.in ?? 0
      const out = op.out ?? (op.duration === undefined ? asset.facts.duration : start + op.duration)
      if (out === undefined || (op.out === undefined && op.until === undefined && op.duration === undefined)) refuse("needs_duration", "say how long it lasts, with duration, until or out")
      checkRange(s, asset, start, out)
      if (op.until !== undefined) known(s, op.until)
      addClip(s, "broll", { source: { asset: asset.id, in: start, out }, at: op.at, ...given(op, ["until"]) })
    },
  },
  speed: {
    fields: { clip: "id", rate: "rate" },
    run(op, s) {
      writable(s, op.clip).speed = op.rate
    },
  },
  // A speed ramp: the stretch from..to eases up to `peak` and back, in five steps, so a 2×
  // whoosh through a moment or an eased slow motion (peak 1/2) reads as one movement.
  // The sound goes with it, pitch kept (atempo)
  speed_ramp: {
    fields: { clip: "id", from: "ref", to: "ref", peak: "rate" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("no_source", `clip "${op.clip}" has no picture to ramp`)
      const ratio = op.peak.n / op.peak.d
      if (!(ratio >= 0.25 && ratio <= 4) || ratio === 1) refuse("bad_value", "a ramp's peak is between 1/4 and 4 times, and not 1")
      const asset = clip.source.asset
      // Joins on frames, so neither side of a step drops or repeats one
      const rate = assetOf(s, asset, SEQUENCED).facts.fps ?? s.project.canvas.fps
      const onFrame = (t) => snapToFrame(t, rate, "nearest")
      const t0 = onFrame(sourceEdge(s, op.from, asset, "start"))
      const t1 = onFrame(sourceEdge(s, op.to, asset, "end"))
      const [start, end] = clipRange(s, clip)
      if (!(t0 >= start && t1 <= end && t1 > t0)) refuse("outside_clip", `that stretch isn't inside clip "${op.clip}"`)
      let region = clip
      if (t0 > start) {
        region = splitClip(s, clip, { out: t0, in: t0 }, t0)
        clip.seamOut = true
        region.seamIn = true
      }
      if (t1 < end) {
        const after = splitClip(s, region, { out: t1, in: t1 }, t1)
        region.seamOut = true
        after.seamIn = true
      }
      // Five equal steps of source: up, up, the peak, down, down
      const shape = [0.4, 0.8, 1, 0.8, 0.4]
      const gcd = (a, b) => (b ? gcd(b, a % b) : a)
      const rateOf = (f) => {
        const n = Math.round((1 + (ratio - 1) * f) * 100)
        const g = gcd(n, 100)
        return { n: n / g, d: 100 / g }
      }
      let piece = region
      for (let i = 0; i < shape.length; i++) {
        const cut = onFrame(t0 + ((t1 - t0) * (i + 1)) / shape.length)
        const next = i < shape.length - 1 ? splitClip(s, piece, { out: cut, in: cut }, cut) : null
        if (next) ((piece.seamOut = true), (next.seamIn = true))
        piece.speed = rateOf(shape[i])
        piece = next
      }
    },
  },
  freeze: {
    fields: { clip: "id", at: "ref", duration: "flicks" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("no_source", `clip "${op.clip}" has no picture to freeze`)
      const t = sourceEdge(s, op.at, clip.source.asset, "start")
      const [start, end] = clipRange(s, clip)
      if (t < start || t >= end) refuse("outside_clip", `that point isn't inside clip "${op.clip}"`)
      setEffect(clip, { type: "freeze", at: op.at, duration: op.duration })
    },
  },
  transition: {
    fields: { clip: "id", kind: "str", duration: "flicks" },
    run(op, s) {
      if (!Object.hasOwn(TRANSITIONS, op.kind)) refuse("unknown_transition", `there is no "${op.kind}" transition: ${Object.keys(TRANSITIONS).join(", ")}`)
      if (op.duration < TRANSITION_MIN || op.duration > TRANSITION_MAX) refuse("bad_duration", "a transition lasts 0.2 to 0.8 seconds")
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("not_footage", `clip "${op.clip}" isn't footage, so nothing can transition into it`)
      setEffect(clip, { type: "transition", kind: op.kind, duration: op.duration })
    },
  },
  stabilize: {
    fields: { clip: "id", "strength?": "num" },
    run(op, s) {
      setEffect(writable(s, op.clip), { type: "stabilize", ...given(op, ["strength"]) })
    },
  },
  set_camera: {
    fields: { clip: "id", asset: "id", "offset?": "signed" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source) refuse("no_source", `clip "${op.clip}" has no source to switch`)
      const asset = assetOf(s, op.asset, PICTURE)
      const [start, end] = clipRange(s, clip).map((t) => t + (op.offset ?? 0))
      checkRange(s, asset, start, end)
      clip.source = { asset: asset.id, in: start, out: end }
    },
  },

  // Words on screen
  caption_style: {
    fields: { look: "str", "words?": { list: "id" }, "placement?": EFFECTS.caption["placement?"] },
    run(op, s) {
      if (op.placement) {
        const { x, y, w, h } = op.placement
        const { width, height } = s.project.canvas
        if (x < 0 || y < 0 || x + w > width || y + h > height) refuse("outside_frame", `that placement falls outside the ${width}×${height} frame`)
      }
      if (!op.words?.length) {
        s.project.look.caption = { ...s.project.look.caption, style: op.look }
        return
      }
      for (const word of op.words) known(s, { word })
      addClip(s, "caption", {
        at: { word: op.words[0], edge: "start" },
        until: { word: op.words.at(-1), edge: "end" },
        effects: [{ type: "caption", words: op.words, look: op.look, emphasis: [], ...given(op, ["placement"]) }],
      })
    },
  },
  caption_edit: {
    fields: { caption: "id", text: "str" },
    run(op, s) {
      captionOf(s, op.caption).text = op.text
    },
  },
  caption_emphasis: {
    fields: { caption: "id", word: "id" },
    run(op, s) {
      const caption = captionOf(s, op.caption)
      if (!caption.words.includes(op.word)) refuse("word_not_in_caption", `word "${op.word}" isn't in caption "${op.caption}"`)
      if (!caption.emphasis.includes(op.word)) caption.emphasis.push(op.word)
    },
  },
  add_title: {
    fields: { text: "str", at: "ref", ...SPAN },
    run(op, s) {
      block(s, op, "title", 1, { text: op.text })
    },
  },
  add_lower_third: {
    fields: { text: "str", "subtitle?": "str", at: "ref", ...SPAN },
    run(op, s) {
      block(s, op, "lower-third", 1, { text: op.text, ...given(op, ["subtitle"]) })
    },
  },
  add_motion: {
    fields: { block: "id", version: "pos", variables: "plain", at: "ref", ...SPAN },
    run(op, s) {
      block(s, op, op.block, op.version, op.variables)
    },
  },
  // Text behind the speaker (EDIT_ENGINE §6, ED8): the clip moves under the matte track,
  // and a matte clip spans the same anchors, so it follows its words through a re-cut
  text_behind: {
    fields: { clip: "id" },
    run(op, s) {
      const clip = writable(s, op.clip)
      const kind = clip.effects.find((e) => e.type === "caption" || e.type === "block")
      if (!kind) refuse("not_text", `clip "${op.clip}" isn't a caption, title or card`)
      const matte = ensureTrack(s, "matte")
      const sequence = sequenceOf(s)
      let under = sequence.tracks.find((t) => t.id === "t-behind")
      if (!under) {
        under = { id: "t-behind", role: "overlay", order: matte.order - 1, muted: false, locked: false }
        sequence.tracks.push(under)
      }
      if (clip.track === under.id) refuse("already_behind", `clip "${op.clip}" is already behind the speaker`)
      clip.track = under.id
      addClip(s, "matte", { at: clip.at, ...(clip.until !== undefined ? { until: clip.until } : { duration: clip.duration }), effects: [{ type: "matte", model: "face-box" }] })
    },
  },

  // Sound
  add_sfx: {
    fields: { asset: "id", peak_at: "ref" },
    run(op, s) {
      const asset = assetOf(s, op.asset, ["audio"])
      known(s, op.peak_at)
      if (asset.facts.duration === undefined) refuse("not_probed", `asset "${op.asset}" hasn't been probed yet`)
      addClip(s, "sfx", { source: { asset: asset.id, in: 0, out: asset.facts.duration }, at: op.peak_at, peak: asset.facts.peak ?? 0 })
    },
  },
  set_music: {
    fields: { asset: "id", "in?": "flicks", "out?": "flicks" },
    run(op, s) {
      const asset = assetOf(s, op.asset, ["audio"])
      const start = op.in ?? 0
      const out = op.out ?? asset.facts.duration
      if (out === undefined) refuse("not_probed", `asset "${op.asset}" hasn't been probed yet`)
      checkRange(s, asset, start, out)
      const track = ensureTrack(s, "music")
      const sequence = sequenceOf(s)
      sequence.clips = sequence.clips.filter((c) => c.track !== track.id)
      addClip(s, "music", { source: { asset: asset.id, in: start, out }, at: 0 })
    },
  },
  music_shape: {
    fields: { "fadeIn?": "flicks", "fadeOut?": "flicks", "fit?": "bool", "level?": "num" },
    run(op, s) {
      if (op.fadeIn === undefined && op.fadeOut === undefined && op.fit === undefined && op.level === undefined) refuse("needs_a_value", "give fadeIn, fadeOut, fit or level")
      // Only the new level is held to the Studio's range; fades keep the limits they always had
      checkMix({ level: op.level }, "the music")
      const clip = musicClip(s)
      if (op.level !== undefined) setEffect(clip, { type: "level", db: op.level })
      if (op.fadeIn !== undefined || op.fadeOut !== undefined) setEffect(clip, { type: "fade", ...(op.fadeIn === undefined ? {} : { in: op.fadeIn }), ...(op.fadeOut === undefined ? {} : { out: op.fadeOut }) })
      // fit: the song is edited on its downbeats to the timeline's length (ED9)
      if (op.fit === true) setEffect(clip, { type: "fit" })
      if (op.fit === false) clip.effects = clip.effects.filter((e) => e.type !== "fit")
    },
  },
  duck: {
    fields: { "depth?": "num", "attack?": "flicks", "release?": "flicks" },
    run(op, s) {
      setEffect(musicClip(s), { type: "duck", ...given(op, ["depth", "attack", "release"]) })
    },
  },
  clean_voice: {
    fields: { clip: "id", "strength?": "num" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source || assetOf(s, clip.source.asset).facts.hasAudio === false) refuse("no_audio", `clip "${op.clip}" has no voice to clean`)
      setEffect(clip, { type: "eq", preset: "voice-clean", ...given(op, ["strength"]) })
    },
  },
  set_level: {
    fields: { clip: "id", db: "num" },
    run(op, s) {
      setEffect(writable(s, op.clip), { type: "level", db: op.db })
    },
  },
  room_tone: {
    fields: { asset: "id", from: "ref", to: "ref" },
    run(op, s) {
      const asset = assetOf(s, op.asset, ["video", "audio"])
      checkRange(s, asset, sourceEdge(s, op.from, asset.id, "start"), sourceEdge(s, op.to, asset.id, "end"))
      addClip(s, "ambience", { source: { asset: asset.id, in: op.from, out: op.to }, at: 0, loop: true })
    },
  },

  // Colour
  grade: {
    // temperature in kelvin (6500 neutral, lower is warmer), vibrance -2 to 2, vignette 0 to 1
    fields: { clip: "id", "lift?": "num", "gamma?": "num", "gain?": "num", "saturation?": "num", "temperature?": "num", "vibrance?": "num", "vignette?": "num" },
    run(op, s) {
      const values = given(op, ["lift", "gamma", "gain", "saturation", "temperature", "vibrance", "vignette"])
      if (Object.keys(values).length === 0) refuse("needs_a_value", "give at least one of lift, gamma, gain, saturation, temperature, vibrance or vignette")
      if (values.temperature !== undefined && (values.temperature < 2000 || values.temperature > 12000)) refuse("bad_value", "temperature is between 2000 and 12000 kelvin")
      if (values.vibrance !== undefined && Math.abs(values.vibrance) > 2) refuse("bad_value", "vibrance is between -2 and 2")
      if (values.vignette !== undefined && (values.vignette < 0 || values.vignette > 1)) refuse("bad_value", "vignette is between 0 and 1")
      setEffect(writable(s, op.clip), { type: "grade", ...values })
    },
  },
  match_color: {
    fields: { clip: "id", reference: "id" },
    run(op, s) {
      clipOf(s, op.reference)
      setEffect(writable(s, op.clip), { type: "grade", match: op.reference })
    },
  },
  apply_lut: {
    fields: { clip: "id", asset: "id" },
    run(op, s) {
      setEffect(writable(s, op.clip), { type: "lut", asset: assetOf(s, op.asset, ["lut"]).id })
    },
  },
  // The primary correction (Auto colour): replaced whole each time, so running it again never compounds,
  // and kept apart from the look's values, so a look never undoes it and it never undoes a look. clear removes it
  auto_correct: {
    fields: { clip: "id", "ev?": "num", "temperature?": "num", "saturation?": "num", "gain?": "num", "clear?": "bool" },
    run(op, s) {
      const values = op.clear ? {} : given(op, ["ev", "temperature", "saturation", "gain"])
      if (values.ev !== undefined && Math.abs(values.ev) > 2) refuse("bad_value", "ev is between -2 and 2")
      if (values.temperature !== undefined && (values.temperature < 3000 || values.temperature > 10000)) refuse("bad_value", "temperature is between 3000 and 10000 kelvin")
      if (values.saturation !== undefined && (values.saturation < 0.5 || values.saturation > 1.6)) refuse("bad_value", "saturation is between 0.5 and 1.6")
      if (values.gain !== undefined && (values.gain < 0.7 || values.gain > 1.4)) refuse("bad_value", "gain is between 0.7 and 1.4")
      const clip = writable(s, op.clip)
      const i = clip.effects.findIndex((e) => e.type === "grade")
      const { correct: _, ...grade } = i >= 0 ? clip.effects[i] : { type: "grade" }
      const next = Object.keys(values).length ? { ...grade, correct: values } : grade
      if (Object.keys(next).length === 1) {
        if (i >= 0) clip.effects.splice(i, 1)
      } else if (i >= 0) clip.effects[i] = next
      else clip.effects.push(next)
    },
  },
  fix_exposure: {
    fields: { clip: "id", ev: "num" },
    run(op, s) {
      setEffect(writable(s, op.clip), { type: "grade", ev: op.ev })
    },
  },

  // Project
  set_format: {
    fields: { "width?": "pos", "height?": "pos", "fps?": "rate" },
    run(op, s) {
      const change = given(op, ["width", "height", "fps"])
      const odd = [op.width, op.height].some((side) => side !== undefined && side % 2 !== 0)
      if (Object.keys(change).length === 0 || odd) refuse("bad_format", "give width, height or fps; width and height must be even, as video encoders need")
      Object.assign(s.project.canvas, change)
    },
  },
  add_deliverable: {
    fields: {
      preset: "str",
      size: { width: "pos", height: "pos" },
      fps: "rate",
      codec: "str",
      audio: "str",
      loudness: { lufs: "num", tp: "num" },
      burnCaptions: "bool",
      "gates?": { list: "str" },
    },
    run({ op: _, gates = [], ...fields }, s) {
      s.project.deliverables.push({ id: newId(s, "d"), ...fields, gates })
    },
  },
  set_look: {
    fields: { "caption?": "plain", "color?": "plain", "motion?": "plain", "sound?": "plain", "brand?": "plain" },
    run({ op: _, ...parts }, s) {
      for (const [key, part] of Object.entries(parts)) s.project.look[key] = { ...s.project.look[key], ...part }
    },
  },
  mark: {
    fields: { name: "str", at: "ref" },
    run(op, s) {
      known(s, op.at)
      sequenceOf(s).markers.push({ id: newId(s, "k"), name: op.name, at: op.at })
    },
  },
  // Names the history entry (history.js): the project itself doesn't change
  name_version: { fields: { name: "name" }, run() {} },
}

// Not an edit: the Host records what was brought in, so a replay sees the same assets.
// An agent or a person can't name a file through an operation (ES-01).
const CODE_OPS = {
  add_asset: {
    fields: Object.fromEntries(Object.entries(SHAPES.project.assets.list)),
    run({ op: _, ...asset }, s) {
      if (s.author !== "code") refuse("code_only", "assets are added by the Host, when a file is brought in")
      if (s.project.assets.some((a) => a.id === asset.id)) refuse("duplicate_asset", `there is already an asset "${asset.id}"`)
      s.project.assets.push(asset)
    },
  },
  // The brief (DIRECTOR_AND_AGENT §3): what the edit is for, so QG-12 can check it (ED7).
  // A setting, not one of the 37 edits; history records it like any other entry
  set_brief: {
    fields: SHAPES.project["brief?"],
    run({ op: _, ...brief }, s) {
      if (brief.targetDuration <= 0) refuse("bad_brief", "a brief's target length must be above zero")
      s.project.brief = brief
    },
  },
}

// TP1 (ASSEMBLY_AND_INTENT §2, §3). Kept out of OPS: the Director's operation list and the
// console's schema are the objects they were (TOP_TIER_FORENSIC_AUDIT §6 rule 1)
const SPINE = ["story", "whole"]
const ASSEMBLY_MAX = { parts: 200, files: 64 }
const ASSEMBLY_OPS = {
  describe_asset: {
    fields: { asset: "id", "label?": "str", "role?": SHAPES.project.assets.list["role?"] },
    run(op, s) {
      if (op.label === undefined && op.role === undefined) refuse("needs_a_value", "give a label or a role")
      if (op.label !== undefined && s.author !== "person") refuse("person_only", "a clip's label is the person's to set")
      if (s.author === "agent") refuse("person_only", "a clip's role is set by the person, or by code from the index")
      const asset = assetOf(s, op.asset)
      if (asset.kind === "reference") refuse("wrong_asset_kind", `asset "${op.asset}" is a reference, not a clip`)
      // Cleaned here, so the stored label is already data (EH-71); an empty one takes the label away
      const label = op.label === undefined ? undefined : cleanLabel(op.label)
      if (label) asset.label = label
      else if (label === "") delete asset.label
      if (op.role !== undefined) asset.role = op.role
    },
  },
  set_assembly: {
    fields: { assembly: SHAPES.project.sequences.list["assembly?"] },
    run(op, s) {
      const { version, parts } = op.assembly
      if (version !== 1) refuse("bad_assembly", "this storyboard is a version this Kriya doesn't know")
      if (parts.length > ASSEMBLY_MAX.parts) refuse("too_many_parts", `a storyboard holds up to ${ASSEMBLY_MAX.parts} parts`)
      if (new Set(parts.map((part) => part.asset)).size > ASSEMBLY_MAX.files) refuse("too_many_files", `a storyboard uses up to ${ASSEMBLY_MAX.files} files`)
      const ids = new Set()
      for (const part of parts) {
        if (ids.has(part.id)) refuse("duplicate_part", `two parts are called "${part.id}"`)
        ids.add(part.id)
        // A reference's kind is "reference", so it's refused here: measured, never placed (EDD-23)
        const asset = assetOf(s, part.asset, SEQUENCED)
        if (part.mix !== undefined) {
          if (part.use !== "sound") refuse("bad_mix", `part "${part.id}" isn't a sound under the film, so it has no mix`)
          checkMix(part.mix, `part "${part.id}"`)
        }
        if (part.from === undefined && part.to === undefined) continue
        const to = part.to === undefined ? asset.facts.duration : sourceEdge(s, part.to, asset.id, "end")
        if (to === undefined) refuse("not_probed", `asset "${asset.id}" has no length, so a part of it can't be taken`)
        checkRange(s, asset, part.from === undefined ? 0 : sourceEdge(s, part.from, asset.id, "start"), to)
      }
      const spine = new Set(parts.filter((part) => SPINE.includes(part.use)).map((part) => part.id))
      for (const part of parts) {
        if (SPINE.includes(part.use)) {
          if (part.at !== undefined) refuse("bad_part", `part "${part.id}" is in the film's order, so it has no "at"`)
          continue
        }
        if (part.at === undefined && part.use === "sound") continue // a song under the whole film
        if (!part.at || !spine.has(part.at.part)) refuse("no_host", `part "${part.id}" plays over another part: name one that is in the film's order`)
        if (["where", "word", "t"].filter((key) => part.at[key] !== undefined).length !== 1) refuse("bad_part", `part "${part.id}" needs one place: where, word or t`)
        if (part.at.word !== undefined) known(s, { word: part.at.word })
      }
      // No parts is no storyboard: the key goes, so the project is what it was before one
      if (parts.length) sequenceOf(s).assembly = { version, parts }
      else delete sequenceOf(s).assembly
    },
  },
  // TP2: a part's picture over another part's voice. place_broll as it is, and the clip carries
  // the make's mark, so a remake finds it and never places it twice (EH-60)
  place_over: {
    fields: OPS.place_broll.fields,
    run(op, s) {
      OPS.place_broll.run(op, s)
      sequenceOf(s).clips.at(-1).plan = true
    },
  },
  // TP2: how a clip of another shape sits in the frame. fill takes the effect away (EH-59)
  set_frame: {
    fields: { clip: "id", mode: { enum: ["fill", "fit", "blur"] } },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source || !PICTURE.includes(assetOf(s, clip.source.asset).kind)) refuse("not_footage", `clip "${op.clip}" has no picture to frame`)
      if (op.mode === "fill") clip.effects = clip.effects.filter((e) => e.type !== "frame")
      else setEffect(clip, { type: "frame", mode: op.mode })
    },
  },
}

// TP5 (CRAFT_UPGRADE §3, EDD-64), behind editing.craft: an effect from the registry on a clip, or on a
// stretch of the cut. Refused unless the id, every value and every keyframe is one the render draws.
// An agent is held to restraint (§3.5): never two heavy effects at once, a few a minute; the person never is
function checkFx(op, span) {
  const { values, problem } = valuesOf(op.effect, op.params ?? {})
  if (problem) refuse("bad_effect", problem)
  if (op.keys !== undefined && op.move !== undefined) refuse("bad_effect", "give keyframes or a named move, not both")
  if (op.keys !== undefined) {
    const why = keysProblem(op.effect, op.keys)
    if (why) refuse("bad_keyframes", why)
    if (span !== null && op.keys.some((k) => k.points.at(-1).at > span)) refuse("bad_keyframes", "a keyframe falls after the effect ends")
  }
  if (op.move !== undefined && MOVES[op.move]?.effect !== op.effect) refuse("bad_move", `"${op.move}" isn't a move of ${FX[op.effect].label}: ${Object.entries(MOVES).filter(([, m]) => m.effect === op.effect).map(([id]) => id).join(", ") || "it has none"}`)
  // TP9: a drawn region, whole thousandths of the frame, inside it; only on effects that can act on part of it
  const region = op.region === undefined ? null : regionOf(op.region)
  if (op.region !== undefined && !region) refuse("bad_region", "a region is whole thousandths of the frame: x, y, w and h, inside it, each side at least 10")
  if (region && !FX[op.effect].region) refuse("bad_region", `${FX[op.effect].label} acts on the whole frame: ${Object.entries(FX).filter(([, row]) => row.region).map(([id]) => id).join(", ")} can take a region`)
  if (FX[op.effect].needsRegion && !region) refuse("needs_region", `${FX[op.effect].label} needs a region drawn on the frame`)
  return { type: "fx", id: op.effect, ...(op.params && Object.keys(op.params).length ? { params: values } : {}), ...(op.keys ? { keys: op.keys } : {}), ...(op.move ? { move: op.move } : {}), ...(region ? { region } : {}) }
}
function restrain(s, fx, { clip, window }) {
  if (s.author !== "agent") return fx
  const clips = sequenceOf(s).clips
  const added = clips.flatMap((c) => c.effects.filter((e) => e.type === "fx" && e.by === "agent").map((e) => ({ c, e })))
  const length = clips.filter((c) => c.source && !c.at).reduce((sum, c) => sum + (c.source.out - c.source.in), 0)
  if (added.length >= AGENT_CAP_PER_MINUTE * Math.max(1, Math.ceil(length / (60 * 705_600_000)))) refuse("restraint", `Kriya adds at most ${AGENT_CAP_PER_MINUTE} effects a minute; the rest are yours to ask for`)
  if (FX[fx.id].weight === "heavy") {
    const heavy = added.filter(({ e }) => FX[e.id]?.weight === "heavy")
    const overlaps = ({ c }) => (clip ? c.id === clip.id : c.at !== null && window && (typeof c.at === "number" && typeof window.at === "number" ? c.at < window.at + window.length && window.at < c.at + (c.duration ?? Infinity) : JSON.stringify(c.at) === JSON.stringify(window.at)))
    if (heavy.some(overlaps)) refuse("restraint", "two heavy effects at once is too much: one at a time")
  }
  return { ...fx, by: "agent" }
}
const CRAFT_OPS = {
  add_effect: {
    fields: { clip: "id", effect: "id", "params?": "plain", "keys?": KEYS, "move?": "str", "region?": "plain" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.source || !PICTURE.includes(assetOf(s, clip.source.asset).kind)) refuse("not_footage", `clip "${op.clip}" has no picture for an effect`)
      const rate = clip.speed ?? { n: 1, d: 1 }
      const fx = restrain(s, checkFx(op, Math.round(((clip.source.out - clip.source.in) * rate.d) / rate.n)), { clip })
      // One of each effect per clip: the same id again replaces it
      clip.effects = [...clip.effects.filter((e) => !(e.type === "fx" && e.id === fx.id)), fx]
    },
  },
  add_adjustment: {
    fields: { at: "ref", effect: "id", "params?": "plain", "keys?": KEYS, "move?": "str", "region?": "plain", ...SPAN },
    run(op, s) {
      known(s, op.at)
      const length = op.duration ?? null
      const fx = restrain(s, checkFx(op, length), { window: { at: op.at, length: length ?? 0 } })
      addClip(s, "overlay", { at: op.at, ...span(s, op), effects: [fx] })
    },
  },
  remove_effect: {
    fields: { clip: "id", effect: "id" },
    run(op, s) {
      const clip = writable(s, op.clip)
      if (!clip.effects.some((e) => e.type === "fx" && e.id === op.effect)) refuse("no_effect", `clip "${op.clip}" has no ${FX[op.effect]?.label ?? op.effect} effect`)
      clip.effects = clip.effects.filter((e) => !(e.type === "fx" && e.id === op.effect))
    },
  },
}

// TP7 (CRAFT_UPGRADE §5.2, EDD-67), behind editing.typeKit: the film's type kit, the person's colours,
// a logo bug and a bar, stored in look.brand.type. Only the person (or the make of a plan they approved)
// sets it, so a project nobody chose a kit for keeps the system stacks (EH-69); `clear` goes back to them
const TYPE_OPS = {
  set_type_kit: {
    fields: { "pair?": "str", "colors?": "plain", "logo?": "str", "corner?": "str", "bar?": "str", "pack?": "str", "clear?": "bool" },
    run({ op: _, clear, ...raw }, s) {
      if (s.author === "agent") refuse("person_only", "the type kit is the person's to choose")
      const brand = { ...s.project.look.brand }
      if (clear === true) {
        delete brand.type
        s.project.look.brand = brand
        return
      }
      const { kit, problem } = cleanTypeKit(raw, { packs: STYLE_PACKS })
      if (problem || !kit) refuse("bad_type_kit", problem ?? "a type kit needs a pair")
      // A person's own PNG comes into the bin as a picture with a width, so a logo is either kind of picture
      if (kit.logo) assetOf(s, kit.logo, PICTURE)
      s.project.look.brand = { ...brand, type: kit }
    },
  },
}

const ALL_OPS = { ...OPS, ...CODE_OPS, ...ASSEMBLY_OPS, ...CRAFT_OPS, ...TYPE_OPS }
export const CRAFT_OP_NAMES = Object.keys(CRAFT_OPS)
export const TYPE_OP_NAMES = Object.keys(TYPE_OPS)

function captionOf(s, id) {
  const caption = writable(s, id).effects.find((e) => e.type === "caption")
  if (!caption) refuse("not_a_caption", `clip "${id}" isn't a caption`)
  return caption
}

export const OPERATIONS = Object.keys(OPS)

/** Shape only, with no project: what reading the log back can check. */
export function opShapeErrors(op) {
  if (op === null || typeof op !== "object" || !Object.hasOwn(ALL_OPS, op.op)) return [{ code: "unknown_op", message: `unknown operation; use one of ${OPERATIONS.join(", ")}` }]
  const { op: name, ...fields } = op
  const errors = []
  check(fields, ALL_OPS[name].fields, "", errors)
  return errors.map(({ path, reason }) => ({ code: "bad_field", message: `${name}.${path} ${reason}` }))
}

/**
 * Applies operations as one unit. Pure: the input is never changed, and on any
 * refusal the same project comes back with the reason.
 * @param {object} project
 * @param {object[]} ops
 * @param {{ index?: object, author?: "person" | "agent" | "code" }} [ctx]
 * @returns {{ project: object, applied: boolean, diagnostics: { code: string, message: string, op: number }[] }}
 */
export function apply(project, ops, { index, author = "agent" } = {}) {
  if (!Array.isArray(ops)) return { project, applied: false, diagnostics: [{ code: "unknown_op", message: "operations must be a list", op: 0 }] }
  const s = { project: structuredClone(project), index: openIndex(index), author }
  for (const [i, op] of ops.entries()) {
    const shape = opShapeErrors(op)
    if (shape.length) return { project, applied: false, diagnostics: shape.map((d) => ({ ...d, op: i })) }
    try {
      ALL_OPS[op.op].run(op, s)
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      return { project, applied: false, diagnostics: [{ code: error.code, message: error.message, op: i }] }
    }
  }
  const errors = validateProject(s.project)
  if (errors.length) return { project, applied: false, diagnostics: errors.map(({ path, reason }) => ({ code: "invalid_result", message: `${path} ${reason}`, op: ops.length - 1 })) }
  return { project: s.project, applied: true, diagnostics: [] }
}

export const validateOps = (project, ops, ctx) => apply(project, ops, ctx).diagnostics
