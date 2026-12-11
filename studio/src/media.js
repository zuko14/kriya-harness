// Media (owner's brief, 2026-12-11): one place to bring files in, say what each one is and put it in the film, with the
// Director beside it. Three panes: the library (every file, by kind, each a card with what it is and where it goes),
// the film (its order, what plays over each part, the sound under it) and the Director's own chat, moved in while open.
// Every placement is one set_assembly (or one add_sfx), so Cmd+Z undoes it and the Direct mode's plan reads the same
// storyboard. Labels, file names and words are untrusted text: only ever textContent. Only with editing.assembly on.

import { clear, h } from "./dom.js"
import { CLIP_MIME, clock, thumbEl } from "./mentions.js"
import { createSheet, icon, ICONS } from "./sheet.js"
import { addPart, assemblyOp, movePart, placePart, removePart, spineOf, stretchOf } from "./storyboard.js"

const FLICKS = 705_600_000
export const PHOTO_SECONDS = { min: 1, max: 16, default: 4 }

/* ───────────────────────────── what a file is ───────────────────────────── */

// Derived files the make writes for itself: a photo's moving clip is shown as the photo, never twice
const DERIVED = /(?:^|[\\/])kriya-still-[0-9a-f]{16}-/i
const FOUND = /(?:^|[\\/])(?:found|web)-[0-9a-f]{16}/i
const MADE = /(?:^|[\\/])kriya-(?:music|sfx)-/i

/** A photo: the Host stores one as a video with a picture and no length, or one frame's: a JPEG probes as 0.04 s (kindOf
 * in host/projects.js, which matches). */
export const isStill = (asset) => asset.kind === "image" || (asset.kind === "video" && !!asset.facts?.width && !(asset.facts?.duration > FLICKS / 10))

/** The library's shelves: clip, photo, sound, or web (a licensed picture or clip Kriya downloaded). */
export function shelfOf(asset) {
  if (FOUND.test(asset.path ?? "")) return "web"
  if (isStill(asset)) return "photo"
  if (asset.kind === "audio") return "sound"
  return "clip"
}
export const listed = (asset) => asset.kind !== "reference" && asset.kind !== "lut" && !DERIVED.test(asset.path ?? "")
export const madeByKriya = (asset) => MADE.test(asset.path ?? "")

export const SHELVES = { all: "Everything", clip: "Clips", photo: "Photos", sound: "Sounds", web: "From the web" }
/** What a file can be, by its kind. The words are the bin's (main.js ROLES). */
export const ROLES_FOR = { clip: ["aroll", "broll", "screen"], photo: ["broll", "logo"], sound: ["music", "voiceover", "sfx", "ambience"], web: ["broll"] }
export const ROLE_WORDS = { aroll: "Talking", broll: "B-roll", screen: "Screen", music: "Music", voiceover: "Voice-over", sfx: "Sound effect", ambience: "Ambience", logo: "Logo" }

/* ───────────────────────────── placements (pure) ───────────────────────────── */

const nextId = (parts) => {
  let n = parts.length + 1
  while (parts.some((part) => part.id === `p${n}`)) n++
  return `p${n}`
}
/** Every part of this file gone, and whatever played over a part of it. */
export function unplace(parts, asset) {
  let next = parts
  for (const part of parts.filter((p) => p.asset === asset)) next = removePart(next, part.id)
  return next
}

/** Where a file is in the film: its first part, by use. @returns {{ use: string, part: object, position?: number } | null} */
export function placementOf(parts, asset) {
  const spine = spineOf(parts)
  const inOrder = spine.findIndex((part) => part.asset === asset)
  if (inOrder >= 0) return { use: "order", part: spine[inOrder], position: inOrder }
  const part = parts.find((p) => p.asset === asset)
  return part ? { use: part.use, part } : null
}

/** The whole file in the film's order, at a position (0 first); a file already in the order moves there. A file has
 * one job here, so anything else it was doing (another stretch, over a part, under the film) goes. */
export function placeInOrder(parts, asset, position) {
  const own = spineOf(parts).find((part) => part.asset === asset) ?? null
  let rest = parts
  for (const part of parts.filter((p) => p.asset === asset && p !== own)) rest = removePart(rest, part.id)
  const without = rest.filter((p) => p !== own)
  const others = spineOf(without)
  const before = others[Math.max(0, Math.min(position, others.length))]?.id ?? null
  if (!own) return addPart(without, { asset }, before)
  const i = before === null ? without.length : without.findIndex((p) => p.id === before)
  return [...without.slice(0, i), own, ...without.slice(i)]
}

/**
 * The file over a part of the film: at a word that's said, at the start, middle or end, or a time into the part.
 * A photo has no length of its own, so it carries one (`to`, in flicks); a clip plays as long as it fits.
 * @param {{ host: string, word?: string, where?: "start" | "middle" | "end", t?: number, seconds?: number, photo?: boolean }} place
 */
export function placeOver(parts, asset, { host, word, where, t, seconds, photo = false }) {
  if (!parts.some((part) => part.id === host && ["story", "whole"].includes(part.use))) return null
  const rest = unplace(parts, asset)
  if (!rest.some((part) => part.id === host)) return null // the host was this file
  const at = { part: host, ...(word ? { word } : Number.isSafeInteger(t) && t >= 0 ? { t } : { where: where ?? "start" }) }
  const length = photo ? Math.round(Math.min(PHOTO_SECONDS.max, Math.max(PHOTO_SECONDS.min, Number(seconds) || PHOTO_SECONDS.default)) * FLICKS) : null
  return [...rest, { id: nextId(rest), asset, ...(length ? { to: length } : {}), use: "over", at, why: "person" }]
}

/** A sound under the whole film: a song, or a voice-over the pictures follow. A film has one song, so a new one replaces it. */
export function placeSound(parts, asset, { replaces = [] } = {}) {
  let rest = unplace(parts, asset)
  for (const other of replaces) rest = rest.filter((p) => !(p.use === "sound" && p.asset === other))
  return [...rest, { id: nextId(rest), asset, use: "sound", why: "person" }]
}

/** A part's stretch of its file, in flicks. The whole file (or nothing sensible) takes the stretch away. Not for a photo over
 * a part, whose `to` is its length. @returns {object[]} */
export function trimPart(parts, id, from, to, duration) {
  return parts.map((part) => {
    if (part.id !== id) return part
    const { from: _f, to: _t, ...rest } = part
    const start = Math.max(0, Math.round(from))
    const end = Math.min(duration ?? Infinity, Math.round(to))
    if (!(end - start >= TRIM_MIN) || (start === 0 && end >= (duration ?? Infinity))) return rest
    return { ...rest, ...(start > 0 ? { from: start } : {}), to: end }
  })
}
export const TRIM_MIN = 705_600_000 / 2 // half a second: shorter isn't a part anyone could see

/** How far the music dips while someone talks, in dB (0: it doesn't). Normal is the engine's own default. */
export const DIPS = [
  [0, "Off"],
  [-6, "A little"],
  [-12, "Normal"],
  [-18, "A lot"],
]
export const MIX_RANGE = { level: [-30, 6], fadeSeconds: 10 }
export const SONG_FADE_IN = 0.3 // seconds: the song's own fade in when nobody set one (recipes/assembly.js)
/** A sound part's mix; values that are the default (0 dB, the usual fades, a normal dip) aren't written. */
export function mixPart(parts, id, { level = 0, fadeIn = SONG_FADE_IN, fadeOut = 0, duck = -12 } = {}) {
  return parts.map((part) => {
    if (part.id !== id || part.use !== "sound") return part
    const { mix: _was, ...rest } = part
    const clampLevel = Math.max(MIX_RANGE.level[0], Math.min(MIX_RANGE.level[1], Math.round(Number(level) * 2) / 2))
    const fade = (seconds) => Math.round(Math.max(0, Math.min(MIX_RANGE.fadeSeconds, Number(seconds) || 0)) * 10) * (705_600_000 / 10)
    const mix = {
      ...(clampLevel ? { level: clampLevel } : {}),
      ...(fade(fadeIn) !== fade(SONG_FADE_IN) ? { fadeIn: fade(fadeIn) } : {}),
      ...(fade(fadeOut) ? { fadeOut: fade(fadeOut) } : {}),
      ...(DIPS.some(([db]) => db === duck) && duck !== -12 ? { duck } : {}),
    }
    return Object.keys(mix).length ? { ...rest, mix } : rest
  })
}

/** The film's order, one row per part, each with what plays over it; then the sound under it all. */
export function filmOf(parts) {
  const spine = spineOf(parts)
  return {
    rows: spine.map((part) => ({ part, over: parts.filter((p) => p.use === "over" && p.at?.part === part.id) })),
    sound: parts.filter((p) => p.use === "sound"),
  }
}

/** A part of the film by its picture's time: "0:12" into its clip. */
const plain = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

/**
 * Where a phrase is said: each place its words run in order in one file, best first (an exact start of a word wins).
 * @returns {{ word: object, last: object, context: string }[]}
 */
export function findPhrase(words, query, { assets = null, limit = 6 } = {}) {
  const wanted = String(query).split(/\s+/).map(plain).filter(Boolean)
  if (!wanted.length || wanted.join("").length < 2) return []
  const list = assets ? words.filter((w) => assets.includes(w.asset)) : words
  const out = []
  for (let i = 0; i < list.length && out.length < limit; i++) {
    let ok = true
    for (let k = 0; k < wanted.length; k++) {
      const w = list[i + k]
      if (!w || w.asset !== list[i].asset) {
        ok = false
        break
      }
      const said = plain(w.text)
      // The last word typed may be half typed
      if (k === wanted.length - 1 ? !said.startsWith(wanted[k]) : said !== wanted[k]) {
        ok = false
        break
      }
    }
    if (!ok) continue
    const last = list[i + wanted.length - 1]
    const around = list.slice(Math.max(0, i - 3), i + wanted.length + 4).filter((w) => w.asset === list[i].asset)
    out.push({ word: list[i], last, context: around.map((w) => w.text).join(" ") })
  }
  return out
}

/* ───────────────────────────── the dialog ───────────────────────────── */

/**
 * @param {{
 *   assets: () => object[], clips: () => object[], parts: () => object[], words: () => object[],
 *   status: (asset: object) => string, thumb: (asset: object) => object | null,
 *   change: (ops: object[]) => Promise<void>, undo: () => Promise<void>,
 *   upload: (files: File[], list: HTMLElement) => Promise<object[]>, link: (path: string) => Promise<void>,
 *   index: (asset: object) => void, url: (asset: object) => string,
 *   director: HTMLElement, onDirector?: (open: boolean) => void, plan: () => void, say: (text: string) => void,
 * }} ctx
 */
export function createMediaDialog(ctx) {
  let shelf = "all"
  let view = "library"
  let editing = null // the asset whose placer is open
  const note = h("p", { class: "m-status", role: "status", "aria-live": "polite" })
  const tell = (text) => (note.textContent = text)

  /* the head row: shelves and search */
  const search = h("input", { type: "search", class: "field m-search", placeholder: "Find a file, a label or words said", "aria-label": "Find a file", oninput: () => drawLibrary() })
  const shelfButtons = new Map()
  const shelves = h(
    "div",
    { class: "m-shelves", role: "group", "aria-label": "Show" },
    Object.entries(SHELVES).map(([key, label]) => {
      const count = h("span", { class: "m-count" })
      const button = h("button", { type: "button", class: "m-shelf", "aria-pressed": String(key === shelf), onclick: () => ((shelf = key), drawLibrary()) }, shelfIcon(key), h("span", {}, label), count)
      shelfButtons.set(key, { button, count })
      return button
    }),
  )
  const viewButtons = new Map()
  const views = h(
    "div",
    { class: "m-views", role: "group", "aria-label": "Pane" },
    [
      ["library", "Files"],
      ["film", "The film"],
      ["director", "Director"],
    ].map(([key, label]) => {
      const button = h("button", { type: "button", class: "m-shelf", "aria-pressed": String(key === view), onclick: () => setView(key) }, label)
      viewButtons.set(key, button)
      return button
    }),
  )
  function setView(next) {
    view = next
    body.dataset.view = view
    for (const [key, button] of viewButtons) button.setAttribute("aria-pressed", String(key === view))
  }

  /* the library: a drop zone, then the cards */
  const copying = h("ul", { class: "m-copying", "aria-label": "Copying" })
  const picker = h("input", { type: "file", multiple: true, hidden: true, accept: "video/*,audio/*,image/*,.mov,.mp4,.m4v,.mkv,.webm,.wav,.mp3,.m4a,.aac,.flac,.jpg,.jpeg,.png,.webp,.heic", onchange: () => (bring([...picker.files]), (picker.value = "")) })
  const pathField = h("input", { class: "field", placeholder: "/Users/you/Movies/take.mov", "aria-label": "Link a file by its path", autocomplete: "off" })
  const drop = h(
    "div",
    { class: "m-drop", tabindex: "0", role: "button", "aria-label": "Add files: drop them here, or press Enter to choose", onclick: (event) => !event.target.closest("form, summary, input, button") && picker.click(), onkeydown: (event) => (event.key === "Enter" || event.key === " ") && event.target === drop && (event.preventDefault(), picker.click()) },
    h("span", { class: "m-drop-icon" }, icon(ICONS.upload, { size: 22 })),
    h("div", { class: "m-drop-text" }, h("p", { class: "m-drop-title" }, "Drop videos, photos, music and sounds"), h("p", { class: "m-drop-sub" }, "Copied into the project; your originals aren't touched. Each one says what it is, and you say where it goes.")),
    h("button", { type: "button", class: "btn primary", onclick: () => picker.click() }, "Choose files"),
    h(
      "details",
      { class: "m-link" },
      h("summary", {}, "Link by path"),
      h(
        "form",
        {
          class: "row tight",
          onsubmit: async (event) => {
            event.preventDefault()
            if (!pathField.value.trim()) return
            await ctx.link(pathField.value.trim())
            pathField.value = ""
          },
        },
        pathField,
        h("button", { type: "submit", class: "btn" }, "Link"),
      ),
    ),
    picker,
  )
  for (const name of ["dragenter", "dragover"]) drop.addEventListener(name, (event) => event.dataTransfer?.types.includes("Files") && (event.preventDefault(), drop.classList.add("over")))
  for (const name of ["dragleave", "drop"]) drop.addEventListener(name, () => drop.classList.remove("over"))
  drop.addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files?.length) return
    event.preventDefault()
    bring([...event.dataTransfer.files])
  })
  async function bring(files) {
    if (!files.length) return
    tell(`Copying ${files.length === 1 ? files[0].name : `${files.length} files`}…`)
    const added = await ctx.upload(files, copying)
    tell(added.length ? `Added ${added.length === 1 ? "1 file" : `${added.length} files`}. Say what each is, then Place it.` : "")
  }
  const cards = h("ul", { class: "m-cards", "aria-label": "Files" })
  /* the web: licensed pictures and clips for the person's own words (behind editing.mediaSearch); added with credits */
  const webField = h("input", { type: "search", class: "field", id: "m-web-q", placeholder: "Search the web: Hampi temple, Mars rover, coral reef…", autocomplete: "off", maxlength: "80" })
  const webResults = h("ul", { class: "m-web-results", "aria-label": "Found on the web" })
  const webNote = h("p", { class: "note small m-web-note" }, "Only pictures free to reuse (public domain, CC0, CC BY) from Wikimedia Commons, NASA and Openverse. Each keeps its credit.")
  const web = ctx.search
    ? h(
        "details",
        { class: "m-web" },
        h("summary", {}, h("span", { class: "m-web-icon" }, icon(ICONS.globe, { size: 18 })), h("span", {}, "Find pictures on the web")),
        h(
          "form",
          {
            class: "m-web-form",
            role: "search",
            onsubmit: async (event) => {
              event.preventDefault()
              const query = webField.value.trim()
              if (query.length < 2) return
              clear(webResults).append(h("li", { class: "note small" }, `Searching for “${query}”…`))
              try {
                const results = await ctx.search(query)
                clear(webResults)
                if (!results.length) webResults.append(h("li", { class: "note small" }, "Nothing free to reuse came back. Try simpler words."))
                for (const item of results) webResults.append(webCard(item))
              } catch (error) {
                clear(webResults).append(h("li", { class: "note small" }, error.message))
              }
            },
          },
          webField,
          h("button", { type: "submit", class: "btn" }, icon(ICONS.search, { size: 16 }), " Search"),
        ),
        webNote,
        webResults,
      )
    : null
  function webCard(item) {
    const add = h("button", { type: "button", class: "btn small primary", onclick: async () => {
      add.disabled = true
      add.textContent = "Adding…"
      try {
        await ctx.addFound(item.id)
        add.textContent = "Added"
        tell(`Added “${item.title}”. It's under From the web; Place it where it belongs.`)
      } catch (error) {
        add.disabled = false
        add.textContent = "Add"
        tell(error.message)
      }
    } }, "Add")
    return h(
      "li",
      { class: "m-web-card" },
      h("div", { class: "m-web-thumb" }, item.kind === "video" ? h("span", { class: "m-web-kind" }, "Clip") : null, h("img", { src: ctx.foundThumb(item.id), alt: item.title, loading: "lazy" })),
      h("div", { class: "m-web-text" }, h("p", { class: "m-web-title" }, item.title), h("p", { class: "note small" }, `${item.creator} · ${item.licence}`)),
      add,
    )
  }
  const library = h("section", { class: "m-pane m-library", "aria-label": "Files" }, drop, web, copying, cards)

  function cardOf(asset) {
    const clip = ctx.clips().find((c) => c.asset === asset.id)
    const kind = shelfOf(asset)
    const parts = ctx.parts()
    const where = placementOf(parts, asset.id)
    const thumb = h("div", { class: `m-thumb${kind === "sound" ? " sound" : ""}` }, thumbEl({ thumb: ctx.thumb(asset) }), clip ? h("span", { class: "badge m-num", "aria-label": `File ${clip.number}` }, String(clip.number)) : null, asset.facts?.duration ? h("span", { class: "m-dur label-mono" }, clock(asset.facts.duration)) : null)
    if (kind === "sound") thumb.querySelector(".thumb").replaceChildren(icon(ICONS.sound, { size: 28 }))
    // A photo's media is a still video (the Host has no tiles for it): its first frame is the picture
    else if (isStill(asset) && !asset.offline) thumb.querySelector(".thumb").replaceChildren(h("video", { class: "m-still", src: ctx.url(asset), muted: true, preload: "metadata", playsinline: true, "aria-hidden": "true" }))
    const name = clip?.name ?? asset.path.split(/[\\/]/).at(-1)
    const credit = kind === "web" && asset.rightsNote ? h("p", { class: "m-credit" }, asset.rightsNote) : null
    const roles = h(
      "div",
      { class: "m-roles", role: "radiogroup", "aria-label": `What ${name} is` },
      (ROLES_FOR[kind] ?? []).map((role) =>
        h("button", { type: "button", role: "radio", class: "m-role", "aria-checked": String(asset.role === role), onclick: () => asset.role !== role && ctx.change([{ op: "describe_asset", asset: asset.id, role }]).then(() => tell(`${name} is ${ROLE_WORDS[role].toLowerCase()} now.`)) }, ROLE_WORDS[role]),
      ),
    )
    const summary = h("p", { class: `m-where${where ? " placed" : ""}` }, whereText(where, parts, kind))
    const open = editing === asset.id
    const placeButton = h("button", { type: "button", class: `btn ${where ? "" : "primary "}m-place-btn`.trim(), "aria-expanded": String(open), onclick: () => ((editing = open ? null : asset.id), drawLibrary()) }, open ? "Close" : where ? "Change" : "Place it")
    const tools = h(
      "div",
      { class: "m-tools" },
      asset.facts?.duration || kind === "photo" ? h("button", { type: "button", class: "btn ghost m-icon", "aria-label": `Preview ${name}`, title: "Show it on the monitor", onclick: () => showPreview(asset, name) }, icon(ICONS.play)) : null,
      ["video", "audio"].includes(asset.kind) && !madeByKriya(asset) ? h("button", { type: "button", class: "btn ghost m-text", title: "Read its words and shots", onclick: () => ctx.index(asset) }, ctx.status(asset) === "Indexed" ? "Read again" : "Read it") : null,
      where ? h("button", { type: "button", class: "btn ghost m-icon", "aria-label": `Take ${name} out of the film`, title: "Take it out of the film", onclick: () => ctx.change([assemblyOp(unplace(ctx.parts(), asset.id))]).then(() => tell(`${name} is out of the film.`)) }, icon(ICONS.trash)) : null,
    )
    const card = h(
      "li",
      { class: `m-card${open ? " open" : ""}`, dataset: { kind }, ...(clip ? { draggable: "true", ondragstart: (event) => event.dataTransfer.setData(CLIP_MIME, JSON.stringify({ asset: asset.id })) } : {}) },
      thumb,
      h("div", { class: "m-info" }, h("h3", { class: "m-name", title: asset.path.split(/[\\/]/).at(-1) }, name), h("p", { class: "m-sub" }, [KIND_WORDS[kind], madeByKriya(asset) ? "made by Kriya" : null, asset.offline ? "offline" : kind === "photo" ? null : ctx.status(asset)].filter(Boolean).join(" · ")), credit),
      roles,
      h("div", { class: "m-foot" }, summary, h("div", { class: "m-foot-buttons" }, tools, placeButton)),
      open ? placer(asset, kind, name, where) : null,
    )
    return card
  }

  /** The placer: how this file is used, then where. Each choice is one change, applied on "Place it". */
  function placer(asset, kind, name, where) {
    const parts = ctx.parts()
    const spine = spineOf(parts)
    const clips = ctx.clips()
    const label = (part, i) => `${i + 1}. ${clips.find((c) => c.asset === part.asset)?.name ?? "A clip"}`
    const options = kind === "sound" ? { song: "Song under the film", voice: "Voice-over", sfx: "Sound effect at a moment" } : kind === "photo" || kind === "web" ? { over: "Over a part of the film", ...(kind === "photo" ? { logo: "Logo in the corner" } : {}) } : { order: "In the film's order", over: "Over a part of the film" }
    let use = where?.use === "order" ? "order" : where?.use === "over" ? "over" : where?.use === "sound" ? (asset.role === "voiceover" ? "voice" : "song") : kind === "photo" && asset.role === "logo" ? "logo" : Object.keys(options)[0]
    const panel = h("div", { class: "m-placer", role: "group", "aria-label": `Place ${name}` })
    const fields = h("div", { class: "m-fields" })
    const useRow = h(
      "div",
      { class: "m-seg", role: "radiogroup", "aria-label": "How it's used" },
      Object.entries(options).map(([key, text]) => h("button", { type: "button", role: "radio", class: "m-seg-btn", "aria-checked": String(key === use), onclick: () => ((use = key), useRow.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-checked", String(Object.keys(options)[i] === use))), drawFields()) }, text)),
    )
    // Over: which part, and when in it
    let host = where?.part?.at?.part ?? spine[0]?.id ?? null
    let when = where?.part?.at?.word ? "say" : where?.part?.at?.t !== undefined ? "time" : (where?.part?.at?.where ?? "start")
    let word = where?.part?.at?.word ? ctx.words().find((w) => w.id === where.part.at.word) ?? null : null
    let seconds = where?.part?.to ? Math.round(where.part.to / FLICKS) : PHOTO_SECONDS.default
    let at = where?.part?.at?.t ?? 0
    let position = where?.use === "order" ? where.position : spine.length
    let sfxWord = null
    const apply = h("button", { type: "button", class: "btn primary" }, "Place it")

    function drawFields() {
      clear(fields)
      apply.disabled = false
      if (use === "order") {
        const select = h("select", { class: "field select", "aria-label": "Its place in the film", onchange: () => (position = Number(select.value)) }, [...spine.filter((p) => p.asset !== asset.id).map((part, i) => h("option", { value: String(i) }, `Before ${label(part, i)}`)), h("option", { value: String(spine.filter((p) => p.asset !== asset.id).length) }, spine.length ? "At the end" : "First")])
        select.value = String(Math.min(position, spine.filter((p) => p.asset !== asset.id).length))
        position = Number(select.value)
        fields.append(field("Where in the film", select))
      } else if (use === "over") {
        const hosts = spine.filter((p) => p.asset !== asset.id)
        if (!hosts.length) {
          apply.disabled = true
          fields.append(h("p", { class: "note small" }, "Put a talking clip in the film's order first: this plays over it."))
          return
        }
        if (!hosts.some((p) => p.id === host)) host = hosts[0].id
        const hostSelect = h("select", { class: "field select", "aria-label": "Over which part", onchange: () => ((host = hostSelect.value), (word = null), drawFields()) }, hosts.map((part) => h("option", { value: part.id }, label(part, spine.indexOf(part)))))
        hostSelect.value = host
        fields.append(field("Over", hostSelect))
        const WHEN = { say: "When I say…", start: "Start", middle: "Middle", end: "End", time: "At a time" }
        const whenRow = h("div", { class: "m-seg small", role: "radiogroup", "aria-label": "When" }, Object.entries(WHEN).map(([key, text]) => h("button", { type: "button", role: "radio", class: "m-seg-btn", "aria-checked": String(key === when), onclick: () => ((when = key), drawFields()) }, text)))
        fields.append(field("When", whenRow))
        const hostAsset = parts.find((p) => p.id === host)?.asset
        if (when === "say") {
          fields.append(field("The words", wordPicker({ words: ctx.words(), assets: [hostAsset], chosen: word, onPick: (w) => (word = w), empty: "This clip has no words yet: read it first, or pick Start, Middle or End." })))
        } else if (when === "time") {
          const input = h("input", { type: "number", class: "field", min: "0", step: "0.5", value: String(Math.round((at / FLICKS) * 10) / 10), "aria-label": "Seconds into that part", oninput: () => (at = Math.max(0, Math.round(Number(input.value) * FLICKS)) || 0) })
          fields.append(field("Seconds into that part", input))
        }
        if (kind === "photo" || kind === "web") {
          const value = h("output", { class: "label-mono m-out" }, `${seconds} s`)
          const range = h("input", { type: "range", min: String(PHOTO_SECONDS.min), max: String(PHOTO_SECONDS.max), step: "1", value: String(seconds), "aria-label": "How long it shows, in seconds", oninput: () => ((seconds = Number(range.value)), (value.textContent = `${seconds} s`)) })
          fields.append(field("Shows for", h("div", { class: "m-range" }, range, value)))
        }
      } else if (use === "sfx") {
        fields.append(field("At the words", wordPicker({ words: ctx.words(), chosen: sfxWord, onPick: (w) => (sfxWord = w), empty: "No transcript yet: read a talking clip first." })))
        fields.append(h("p", { class: "note small" }, "Lands in the cut you have now, its peak on the first word."))
      } else if (use === "song" || use === "voice") {
        fields.append(h("p", { class: "note small" }, use === "song" ? "Plays under the whole film, lowered while anyone speaks. A film has one song: this replaces any other." : "The film follows this voice: pictures are laid over it in their order."))
      } else if (use === "logo") {
        fields.append(h("p", { class: "note small" }, "Shown small in a corner across the film when the brief's Logo is this file."))
      }
    }
    apply.addEventListener("click", async () => {
      const now = ctx.parts()
      if (use === "order") return done(placeInOrder(now, asset.id, position), `${name} is in the film.`)
      if (use === "over") {
        if (when === "say" && !word) return tell("Pick the words it shows on.")
        const next = placeOver(now, asset.id, { host, ...(when === "say" ? { word: word.id } : when === "time" ? { t: at } : { where: when }), seconds, photo: kind === "photo" || kind === "web" })
        return next ? done(next, `${name} ${kind === "sound" || kind === "clip" ? "plays" : "shows"} over ${label(now.find((p) => p.id === host), spineOf(now).findIndex((p) => p.id === host)).replace(/^\d+\. /, "")}${when === "say" ? ` when you say "${word.text}"` : ""}.`) : tell("That part isn't in the film any more.")
      }
      if (use === "song" || use === "voice") {
        const role = use === "song" ? "music" : "voiceover"
        const songs = use === "song" ? ctx.assets().filter((a) => a.id !== asset.id && a.kind === "audio" && a.role !== "voiceover").map((a) => a.id) : []
        const ops = [...(asset.role === role ? [] : [{ op: "describe_asset", asset: asset.id, role }]), assemblyOp(placeSound(now, asset.id, { replaces: songs }))]
        await ctx.change(ops)
        editing = null
        return tell(use === "song" ? `${name} plays under the film.` : `${name} is the voice-over.`)
      }
      if (use === "sfx") {
        if (!sfxWord) return tell("Pick the words it lands on.")
        await ctx.change([...(asset.role === "sfx" ? [] : [{ op: "describe_asset", asset: asset.id, role: "sfx" }]), { op: "add_sfx", asset: asset.id, peak_at: { word: sfxWord.id, edge: "start" } }])
        editing = null
        return tell(`${name} lands on "${sfxWord.text}".`)
      }
      if (use === "logo") {
        await ctx.change([{ op: "describe_asset", asset: asset.id, role: "logo" }])
        editing = null
        return tell(`${name} is the logo. Choose it under Brand in the brief.`)
      }
    })
    async function done(next, said) {
      await ctx.change([assemblyOp(next)])
      editing = null
      tell(`${said} Plan the film to see it.`)
    }
    drawFields()
    panel.append(field("Use it as", useRow), fields, h("div", { class: "m-placer-foot" }, h("button", { type: "button", class: "btn ghost", onclick: () => ((editing = null), drawLibrary()) }, "Cancel"), apply))
    return panel
  }

  function drawLibrary() {
    const all = ctx.assets().filter(listed)
    for (const [key, { button, count }] of shelfButtons) {
      const n = key === "all" ? all.length : all.filter((a) => shelfOf(a) === key).length
      count.textContent = n ? String(n) : ""
      button.setAttribute("aria-pressed", String(key === shelf))
      button.hidden = key === "web" && !n
    }
    const q = search.value.trim().toLowerCase()
    const words = ctx.words()
    const shown = all.filter((a) => shelf === "all" || shelfOf(a) === shelf).filter((a) => !q || [a.label, a.path, ctx.clips().find((c) => c.asset === a.id)?.name].some((t) => String(t ?? "").toLowerCase().includes(q)) || words.some((w) => w.asset === a.id && plain(w.text).startsWith(plain(q))))
    clear(cards)
    if (!all.length) cards.append(h("li", { class: "m-empty" }, h("p", { class: "m-empty-title" }, "No files yet"), h("p", { class: "note small" }, "Drop your takes, B-roll, photos and music above. Kriya reads what each one is; you say where it goes.")))
    else if (!shown.length) cards.append(h("li", { class: "m-empty" }, h("p", { class: "note small" }, q ? "Nothing matches that." : `No ${SHELVES[shelf].toLowerCase()} yet.`)))
    else cards.append(...shown.map(cardOf))
    cards.querySelector(".m-card.open .m-placer button[aria-checked='true']")?.focus({ preventScroll: true })
  }

  /* a file played or shown inside the sheet, over the panes: Escape or Close puts it away */
  const lightbox = h("div", { class: "m-lightbox", hidden: true, role: "dialog", "aria-modal": "false", "aria-label": "Preview" })
  function showPreview(asset, name) {
    const src = ctx.url(asset)
    const media = asset.kind === "image" ? h("img", { src, alt: name }) : asset.kind === "audio" ? h("audio", { src, controls: true, autoplay: true }) : h("video", { src, controls: true, autoplay: true, playsinline: true })
    const shut = () => {
      media.pause?.()
      lightbox.hidden = true
      clear(lightbox)
    }
    clear(lightbox).append(h("div", { class: "m-lightbox-card" }, h("div", { class: "m-lightbox-head" }, h("p", { class: "m-lightbox-name" }, name), h("button", { type: "button", class: "btn ghost m-icon", "aria-label": "Close the preview", onclick: shut }, icon(ICONS.close))), media))
    lightbox.hidden = false
    lightbox.onkeydown = (event) => event.key === "Escape" && (event.preventDefault(), event.stopPropagation(), shut())
    lightbox.querySelector("button")?.focus()
  }

  /* the film */
  const filmList = h("ol", { class: "m-film", "aria-label": "The film's order" })
  const soundList = h("ul", { class: "m-under", "aria-label": "Under the whole film" })
  const filmMeta = h("p", { class: "m-meta label-mono" })
  const filmPane = h(
    "section",
    { class: "m-pane m-film-pane", "aria-label": "The film" },
    h("div", { class: "m-pane-head" }, h("h3", {}, "The film"), filmMeta),
    filmList,
    h("h4", { class: "m-sub-head" }, "Under the whole film"),
    soundList,
    h("button", { type: "button", class: "btn primary wide m-plan", onclick: () => ctx.plan() }, icon(ICONS.spark), h("span", {}, "Plan the film from this")),
  )
  filmList.addEventListener("dragover", (event) => event.dataTransfer?.types.includes(CLIP_MIME) && (event.preventDefault(), filmList.classList.add("over")))
  filmList.addEventListener("dragleave", () => filmList.classList.remove("over"))
  filmList.addEventListener("drop", (event) => {
    filmList.classList.remove("over")
    let drop = null
    try {
      drop = JSON.parse(event.dataTransfer.getData(CLIP_MIME))
    } catch {}
    if (drop?.part) {
      event.preventDefault()
      const moved = placePart(ctx.parts(), drop.part, null)
      if (moved) ctx.change([assemblyOp(moved)]).then(() => tell("Moved to the end of the film."))
      return
    }
    const asset = ctx.assets().find((a) => a.id === drop?.asset)
    if (!asset) return
    event.preventDefault()
    if (shelfOf(asset) !== "clip") return tell("Photos and sounds go over a part or under the film: use Place it on the card.")
    ctx.change([assemblyOp(placeInOrder(ctx.parts(), asset.id, spineOf(ctx.parts()).length))]).then(() => tell("Added to the end of the film."))
  })

  /* trim and mix: one panel open at a time, kept across redraws */
  let tool = null // { part: id, kind: "trim" | "mix" }
  const toggleTool = (part, kind) => {
    tool = tool?.part === part && tool.kind === kind ? null : { part, kind }
    drawFilm()
  }
  const toolButton = (part, kind, label) =>
    h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": label, title: label, "aria-expanded": String(tool?.part === part.id && tool.kind === kind), onclick: () => toggleTool(part.id, kind) }, icon(kind === "trim" ? ICONS.scissors : ICONS.sound, { size: 15 }))
  const save = (parts, done) => {
    tool = null
    return ctx.change([assemblyOp(parts)]).then(() => tell(done))
  }

  // Which stretch of its file a part plays: two handles, the file's own player, and "here" buttons from where it's paused
  function trimPanel(part, asset, name) {
    const duration = asset.facts?.duration ?? 0
    if (!duration) return h("div", { class: "m-tool" }, h("p", { class: "note small" }, "Kriya hasn't measured this file yet, so it can't be trimmed. Try again in a moment."))
    const words = ctx.words()
    const edge = (ref, side) => (typeof ref === "number" ? ref : (words.find((w) => w.id === ref?.word)?.[ref?.edge ?? side] ?? null))
    let from = part.from === undefined ? 0 : (edge(part.from, "start") ?? 0)
    let to = part.to === undefined ? duration : (edge(part.to, "end") ?? duration)
    const player = asset.kind === "audio" ? h("audio", { src: ctx.url(asset), controls: true, preload: "metadata" }) : h("video", { src: ctx.url(asset), controls: true, playsinline: true, preload: "metadata" })
    const step = String(FLICKS / 10)
    const range = (label, value) => h("input", { type: "range", class: "m-trim-range", min: "0", max: String(duration), step, value: String(value), "aria-label": label })
    const startIn = range(`Where ${name} starts`, from)
    const endIn = range(`Where ${name} ends`, to)
    const readout = h("p", { class: "m-trim-read label-mono", "aria-live": "polite" })
    const band = h("div", { class: "m-trim-band", "aria-hidden": "true" }, h("span", { class: "m-trim-kept" }))
    const show = () => {
      startIn.value = String(from)
      endIn.value = String(to)
      readout.textContent = `${clock(from)} – ${clock(to)} · ${((to - from) / FLICKS).toFixed(1)} s of ${clock(duration)}`
      band.firstChild.style.left = `${(from / duration) * 100}%`
      band.firstChild.style.width = `${((to - from) / duration) * 100}%`
    }
    const seek = (t) => {
      if (Number.isFinite(player.duration)) player.currentTime = t / FLICKS
    }
    startIn.oninput = () => ((from = Math.min(Number(startIn.value), to - TRIM_MIN)), show(), seek(from))
    endIn.oninput = () => ((to = Math.max(Number(endIn.value), from + TRIM_MIN)), show(), seek(to))
    const here = () => Math.round(player.currentTime * FLICKS)
    let stopAt = null
    player.ontimeupdate = () => stopAt !== null && player.currentTime * FLICKS >= stopAt && (player.pause(), (stopAt = null))
    const play = () => {
      seek(from)
      stopAt = to
      player.play().catch(() => {})
    }
    show()
    return h(
      "div",
      { class: "m-tool m-trim", role: "group", "aria-label": `Trim ${name}` },
      player,
      h("div", { class: "m-trim-track" }, band, startIn, endIn),
      readout,
      h(
        "div",
        { class: "m-tool-row" },
        h("button", { type: "button", class: "btn", onclick: () => ((from = Math.max(0, Math.min(here(), to - TRIM_MIN))), show()) }, "Start here"),
        h("button", { type: "button", class: "btn", onclick: () => ((to = Math.min(duration, Math.max(here(), from + TRIM_MIN))), show()) }, "End here"),
        h("button", { type: "button", class: "btn ghost", onclick: play }, icon(ICONS.play, { size: 15 }), h("span", {}, "Play it")),
        h("button", { type: "button", class: "btn ghost", onclick: () => ((from = 0), (to = duration), show()) }, "Whole file"),
      ),
      h(
        "div",
        { class: "m-tool-row end" },
        h("button", { type: "button", class: "btn ghost", onclick: () => toggleTool(part.id, "trim") }, "Cancel"),
        h("button", { type: "button", class: "btn primary", onclick: () => (player.pause(), save(trimPart(ctx.parts(), part.id, from, to, duration), from === 0 && to >= duration ? `${name} plays whole.` : `${name} trimmed to ${clock(from)} – ${clock(to)}.`)) }, "Save the trim"),
      ),
    )
  }

  // A sound's mix: its level, and for a song its fades and how far it dips while someone talks
  function mixPanel(part, asset, name) {
    const song = asset.role !== "voiceover"
    const mix = part.mix ?? {}
    let level = mix.level ?? 0
    let fadeIn = mix.fadeIn !== undefined ? mix.fadeIn / FLICKS : SONG_FADE_IN
    let fadeOut = (mix.fadeOut ?? 0) / FLICKS
    let duck = mix.duck ?? -12
    const listen = h("audio", { src: ctx.url(asset), controls: true, preload: "metadata" })
    const slider = (label, min, max, stepBy, value, words, onSet) => {
      const out = h("output", { class: "m-mix-val label-mono" })
      const input = h("input", { type: "range", class: "t-range", min: String(min), max: String(max), step: String(stepBy), value: String(value), "aria-label": label })
      const show = () => (out.textContent = words(Number(input.value)))
      input.oninput = () => (onSet(Number(input.value)), show())
      show()
      return h("label", { class: "m-mix-field" }, h("span", { class: "m-mix-label" }, label, out), input)
    }
    const db = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)} dB`
    const secs = (v) => (v ? `${v.toFixed(1)} s` : "none")
    const dips = h(
      "div",
      { class: "t-seg", role: "radiogroup", "aria-label": "While someone talks, the music dips" },
      DIPS.map(([value, label]) => {
        const b = h("button", { type: "button", role: "radio", class: "t-seg-btn", "aria-checked": String(duck === value), onclick: () => ((duck = value), dips.querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", String(x === b)))) }, label)
        return b
      }),
    )
    return h(
      "div",
      { class: "m-tool m-mix", role: "group", "aria-label": `Mix ${name}` },
      listen,
      slider("Level", MIX_RANGE.level[0], MIX_RANGE.level[1], 0.5, level, db, (v) => {
        level = v
        listen.volume = Math.min(1, 10 ** (v / 20))
      }),
      song ? slider("Fade in", 0, MIX_RANGE.fadeSeconds, 0.1, fadeIn, secs, (v) => (fadeIn = v)) : null,
      song ? slider("Fade out", 0, MIX_RANGE.fadeSeconds, 0.1, fadeOut, secs, (v) => (fadeOut = v)) : null,
      song ? h("div", { class: "m-mix-field" }, h("span", { class: "m-mix-label" }, "While someone talks, the music dips"), dips) : h("p", { class: "note small" }, "The pictures follow the voice-over, so it isn't faded or dipped: only its level."),
      h(
        "div",
        { class: "m-tool-row end" },
        h("button", { type: "button", class: "btn ghost", onclick: () => ((level = 0), (fadeIn = SONG_FADE_IN), (fadeOut = 0), (duck = -12), save(mixPart(ctx.parts(), part.id), `${name} is back to the usual mix.`)) }, "Reset"),
        h("button", { type: "button", class: "btn ghost", onclick: () => toggleTool(part.id, "mix") }, "Cancel"),
        h("button", { type: "button", class: "btn primary", onclick: () => (listen.pause(), save(mixPart(ctx.parts(), part.id, { level, fadeIn, fadeOut, duck }), `${name}'s mix is saved. It's heard in the next make.`)) }, "Save the mix"),
      ),
    )
  }
  const mixWords = (part) => {
    const mix = part.mix ?? {}
    return [mix.level ? `${mix.level > 0 ? "+" : "−"}${Math.abs(mix.level)} dB` : null, mix.duck === 0 ? "no dip" : mix.duck ? `dips ${Math.abs(mix.duck)} dB` : null].filter(Boolean).join(" · ")
  }

  // Dragging a row of the order onto another puts it before that one; onto the list's empty end, last
  const carried = (event) => {
    try {
      return JSON.parse(event.dataTransfer.getData(CLIP_MIME))
    } catch {
      return null
    }
  }

  function drawFilm() {
    const parts = ctx.parts()
    const clips = ctx.clips()
    const assets = ctx.assets()
    const words = new Map(ctx.words().map((w) => [w.id, w]))
    const nameOf = (asset) => clips.find((c) => c.asset === asset)?.name ?? "A missing file"
    const assetOf = (id) => assets.find((a) => a.id === id) ?? null
    const { rows, sound } = filmOf(parts)
    if (tool && !parts.some((p) => p.id === tool.part)) tool = null
    const panel = (part) => {
      const asset = assetOf(part.asset)
      if (!asset || tool?.part !== part.id) return null
      return tool.kind === "trim" ? trimPanel(part, asset, nameOf(part.asset)) : mixPanel(part, asset, nameOf(part.asset))
    }
    const trimmable = (asset) => asset && !isStill(asset) && !asset.offline
    filmMeta.textContent = rows.length ? `${rows.length} part${rows.length === 1 ? "" : "s"}` : ""
    clear(filmList)
    if (!rows.length) filmList.append(h("li", { class: "m-empty" }, h("p", { class: "m-empty-title" }, "Nothing in order yet"), h("p", { class: "note small" }, "Place a clip in the film's order, or drag a card here. Or tell the Director: \"@1 first, then @2\".")))
    rows.forEach(({ part, over }, i) => {
      const clip = clips.find((c) => c.asset === part.asset)
      const asset = assetOf(part.asset)
      const overs = over.map((o) => {
        const at = o.at.word ? `on "${words.get(o.at.word)?.text ?? "a word"}"` : o.at.t !== undefined ? `${clock(o.at.t)} in` : `at the ${o.at.where}`
        const oAsset = assetOf(o.asset)
        const still = shelfOf(oAsset ?? {}) === "photo"
        return h(
          "li",
          { class: "m-over-wrap" },
          h(
            "div",
            { class: "m-over" },
            icon(still ? ICONS.photo : ICONS.layers, { size: 15 }),
            h("span", { class: "m-over-name" }, nameOf(o.asset)),
            h("span", { class: "m-over-at" }, `${at}${still && o.to ? ` · ${Math.round(o.to / FLICKS)} s` : !still && (o.from !== undefined || o.to !== undefined) ? ` · ${stretchOf(o, ctx.words())}` : ""}`),
            h("span", { class: "m-over-tools" }, !still && trimmable(oAsset) ? toolButton(o, "trim", `Trim ${nameOf(o.asset)}`) : null, h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Take ${nameOf(o.asset)} off this part`, onclick: () => ctx.change([assemblyOp(removePart(ctx.parts(), o.id))]) }, icon(ICONS.close, { size: 14 }))),
          ),
          panel(o),
        )
      })
      const main = h(
        "div",
        {
          class: "m-row-main",
          draggable: "true",
          title: "Drag to move it in the film",
          ondragstart: (event) => (event.dataTransfer.setData(CLIP_MIME, JSON.stringify({ part: part.id, asset: part.asset })), (event.dataTransfer.effectAllowed = "move"), row.classList.add("dragging")),
          ondragend: () => row.classList.remove("dragging"),
        },
        h("span", { class: "m-row-n label-mono" }, String(i + 1).padStart(2, "0")),
        thumbEl(clip),
        h("div", { class: "m-row-text" }, h("p", { class: "m-row-name" }, nameOf(part.asset)), h("p", { class: "m-row-sub" }, [clip ? `File ${clip.number}` : null, part.from !== undefined || part.to !== undefined ? stretchOf(part, ctx.words()) : "whole", part.use === "story" ? "the best lines" : null].filter(Boolean).join(" · "))),
        h(
          "div",
          { class: "m-row-moves" },
          trimmable(asset) ? toolButton(part, "trim", `Trim ${nameOf(part.asset)}`) : null,
          h("button", { type: "button", class: "btn ghost m-icon small", disabled: i === 0, "aria-label": `Move ${nameOf(part.asset)} earlier`, onclick: () => ctx.change([assemblyOp(movePart(ctx.parts(), part.id, -1))]) }, icon(ICONS.up, { size: 15 })),
          h("button", { type: "button", class: "btn ghost m-icon small", disabled: i === rows.length - 1, "aria-label": `Move ${nameOf(part.asset)} later`, onclick: () => ctx.change([assemblyOp(movePart(ctx.parts(), part.id, 1))]) }, icon(ICONS.down, { size: 15 })),
          h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Take ${nameOf(part.asset)} out of the film`, onclick: () => ctx.change([assemblyOp(removePart(ctx.parts(), part.id))]) }, icon(ICONS.trash, { size: 15 })),
        ),
      )
      const row = h("li", { class: "m-row", dataset: { part: part.id } }, main, panel(part), overs.length ? h("ul", { class: "m-overs", "aria-label": `Over part ${i + 1}` }, overs) : null)
      row.addEventListener("dragover", (event) => event.dataTransfer?.types.includes(CLIP_MIME) && (event.preventDefault(), row.classList.add("drop-before")))
      row.addEventListener("dragleave", () => row.classList.remove("drop-before"))
      row.addEventListener("drop", (event) => {
        row.classList.remove("drop-before")
        const drop = carried(event)
        if (!drop) return
        event.preventDefault()
        event.stopPropagation()
        filmList.classList.remove("over")
        if (drop.part) {
          const moved = placePart(ctx.parts(), drop.part, part.id)
          if (moved) ctx.change([assemblyOp(moved)]).then(() => tell(`Moved before part ${i + 1}.`))
          return
        }
        const dropped = assetOf(drop.asset)
        if (!dropped) return
        if (shelfOf(dropped) !== "clip") return tell("Photos and sounds go over a part or under the film: use Place it on the card.")
        ctx.change([assemblyOp(placeInOrder(ctx.parts(), dropped.id, i))]).then(() => tell(`Placed as part ${i + 1}.`))
      })
      filmList.append(row)
    })
    clear(soundList)
    if (!sound.length) soundList.append(h("li", { class: "note small" }, "No song or voice-over chosen: the brief's Music decides."))
    for (const part of sound) {
      const asset = assetOf(part.asset)
      const summary = [asset?.role === "voiceover" ? "voice-over" : "song", part.from !== undefined || part.to !== undefined ? stretchOf(part) : null, mixWords(part) || null].filter(Boolean).join(" · ")
      soundList.append(
        h(
          "li",
          { class: "m-over-wrap" },
          h(
            "div",
            { class: "m-over" },
            icon(ICONS.sound, { size: 15 }),
            h("span", { class: "m-over-name" }, nameOf(part.asset)),
            h("span", { class: "m-over-at" }, summary),
            h(
              "span",
              { class: "m-over-tools" },
              asset ? toolButton(part, "mix", `Mix ${nameOf(part.asset)}: level, fades, dip under speech`) : null,
              asset?.role !== "voiceover" && trimmable(asset) ? toolButton(part, "trim", `Trim ${nameOf(part.asset)}`) : null,
              h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Take ${nameOf(part.asset)} out from under the film`, onclick: () => ctx.change([assemblyOp(removePart(ctx.parts(), part.id))]) }, icon(ICONS.close, { size: 14 })),
            ),
          ),
          panel(part),
        ),
      )
    }
  }

  /* the Director, docked: the chat panel itself, moved in while the sheet is open and back after */
  const dock = h("section", { class: "m-pane m-director", "aria-label": "Director" }, h("div", { class: "m-pane-head" }, h("h3", {}, "Director"), h("p", { class: "note small" }, "Point at a file with @: \"show @4 when I say DeepMind\", \"@2 after @1\", \"@5 as the music\".")))
  let home = null
  const body = h("div", { class: "m-body", dataset: { view } }, library, filmPane, dock, lightbox)
  const undo = () =>
    Promise.resolve(ctx.undo()).then(
      () => tell("Undone the last change."),
      (error) => tell(error?.message ?? "Nothing to undo."),
    )
  const sheet = createSheet({
    title: "Media",
    lead: "Bring files in, say what each one is, and place it in the film.",
    className: "media-sheet",
    head: h("div", { class: "m-head-row" }, shelves, h("label", { class: "m-find" }, icon(ICONS.search, { size: 16 }), search), views),
    body,
    foot: h("div", { class: "m-foot-row" }, note, h("div", { class: "row tight" }, h("button", { type: "button", class: "btn ghost", title: "Undo the last change (Cmd+Z)", onclick: () => undo() }, "Undo"), h("button", { type: "button", class: "btn", onclick: () => sheet.close() }, "Done"))),
    onClose: () => {
      editing = null
      if (home) home.parent.insertBefore(ctx.director, home.next)
      home = null
      ctx.onDirector?.(false)
    },
  })
  sheet.el.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !event.target.closest("input, textarea")) (event.preventDefault(), undo())
  })

  return {
    /** @param {"all" | "clip" | "photo" | "sound" | "web"} [onShelf] @param {"library" | "film" | "director"} [onView] which pane a narrow screen shows */
    open(onShelf, onView) {
      if (onShelf) shelf = onShelf
      if (onView) setView(onView)
      if (!home) {
        home = { parent: ctx.director.parentNode, next: ctx.director.nextSibling }
        dock.append(ctx.director)
        ctx.onDirector?.(true)
      }
      drawLibrary()
      drawFilm()
      sheet.open()
    },
    close: () => sheet.close(),
    refresh() {
      if (!sheet.isOpen) return
      drawLibrary()
      drawFilm()
    },
    get isOpen() {
      return sheet.isOpen
    },
  }
}

const KIND_WORDS = { clip: "Video", photo: "Photo", sound: "Sound", web: "Downloaded" }

function shelfIcon(key) {
  return icon({ all: ICONS.layers, clip: ICONS.film, photo: ICONS.photo, sound: ICONS.sound, web: ICONS.globe }[key], { size: 16 })
}

const field = (label, control) => h("div", { class: "m-field" }, h("span", { class: "m-label" }, label), control)

/** Type what's said; pick where. Shows each place it's said with the words around it and its time in the file. */
function wordPicker({ words, assets = null, chosen = null, onPick, empty }) {
  const pool = assets ? words.filter((w) => assets.includes(w.asset)) : words
  if (!pool.length) return h("p", { class: "note small" }, empty)
  const input = h("input", { type: "search", class: "field", placeholder: "Type the words, e.g. DeepMind", "aria-label": "The words it lands on", autocomplete: "off", value: chosen?.text ?? "" })
  const list = h("ul", { class: "m-hits", role: "listbox", "aria-label": "Where it's said" })
  const picked = h("p", { class: "m-picked", hidden: !chosen }, chosen ? `On "${chosen.text}" at ${clock(chosen.start)}` : "")
  const draw = () => {
    clear(list)
    const hits = findPhrase(pool, input.value)
    if (input.value.trim().length >= 2 && !hits.length) list.append(h("li", { class: "note small" }, "Not said in this clip."))
    for (const hit of hits) {
      list.append(
        h(
          "li",
          {},
          h("button", { type: "button", role: "option", class: "m-hit", "aria-selected": String(chosen?.id === hit.word.id), onclick: () => ((chosen = hit.word), onPick(hit.word), (picked.hidden = false), (picked.textContent = `On "${hit.word.text}" at ${clock(hit.word.start)}`), draw()) }, h("span", { class: "label-mono m-hit-t" }, clock(hit.word.start)), h("span", { class: "m-hit-text" }, hit.context)),
        ),
      )
    }
  }
  input.addEventListener("input", draw)
  return h("div", { class: "m-picker" }, input, list, picked)
}

/** "In the film, 2nd", "Over part 1, on "DeepMind", 4 s", "Song under the film", or "Not in the film yet". */
function whereText(where, parts, kind) {
  if (!where) return kind === "web" ? "Downloaded for this film" : "Not in the film yet"
  if (where.use === "order") return `In the film · part ${where.position + 1}`
  if (where.use === "over") {
    const n = spineOf(parts).findIndex((p) => p.id === where.part.at?.part) + 1
    return `Over part ${n || "?"}${where.part.at?.word ? " · on its words" : where.part.at?.where ? ` · at the ${where.part.at.where}` : ""}${where.part.to ? ` · ${Math.round(where.part.to / FLICKS)} s` : ""}`
  }
  if (where.use === "sound") return "Under the whole film"
  return "In the film"
}
