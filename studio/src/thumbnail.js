// Thumbnail (owner's brief 2026-12-11, behind editing.assembly): pick a frame of the cut, put a few words and the brand
// accent on it, and save it to the project's exports folder or download it. The frame comes from the source at full size
// (the Host's /still); the picture is drawn here on a canvas with the Studio's own fonts. Nothing is generated.

import { clear, h } from "./dom.js"
import { clock } from "./mentions.js"
import { createSheet, icon, ICONS } from "./sheet.js"

export const THUMB_SHAPES = {
  "16:9": { w: 1280, h: 720, label: "YouTube", sub: "1280 × 720" },
  "9:16": { w: 1080, h: 1920, label: "Shorts and Reels", sub: "1080 × 1920" },
  "1:1": { w: 1080, h: 1080, label: "Square", sub: "1080 × 1080" },
}
export const TEXT_MAX = 40
export const SUB_MAX = 28
// YouTube refuses a thumbnail over 2 MB
export const YOUTUBE_BYTES = 2 * 1024 * 1024
const ACCENTS = { teal: "#4fd1c5", yellow: "#ffd23f", amber: "#ffb347", pink: "#ff7ab6", white: "#ffffff" }
const PLACES = { left: "Left", right: "Right", centre: "Centre", bottom: "Bottom" }
const PICKS = 8
const FONT = '"KS Geist", system-ui, sans-serif'

/** Times for the frame strip: evenly through the cut, in the middle of each stretch. */
export function pickTimes(duration, n = PICKS) {
  if (!(duration > 0)) return []
  return Array.from({ length: n }, (_, i) => Math.round((duration * (i + 0.5)) / n))
}

/** Splits `text` into lines no wider than `width` by `measure(line)`; null if it needs more than `most` lines. */
export function wrapLines(text, width, measure, most = 3) {
  const words = text.split(/\s+/).filter(Boolean)
  const lines = []
  for (const word of words) {
    const last = lines.at(-1)
    if (last !== undefined && measure(`${last} ${word}`) <= width) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
    if (measure(lines.at(-1)) > width || lines.length > most) return null
  }
  return lines
}

/** The biggest whole font size (between `min` and `max`) at which `text` fits `box` in at most three lines. */
export function fitSize(text, box, measureAt, { min = 24, max = 220, leading = 1.02 } = {}) {
  for (let size = max; size >= min; size -= 2) {
    const lines = wrapLines(text, box.w, (line) => measureAt(line, size))
    if (lines && lines.length * size * leading <= box.h) return { size, lines }
  }
  return { size: min, lines: wrapLines(text, box.w, (line) => measureAt(line, min), 6) ?? [text] }
}

/** Where the words sit, in pixels of the thumbnail: the box they fit in and how they're aligned. */
export function textBox(shape, place) {
  const { w, h } = shape
  const pad = Math.round(Math.min(w, h) * 0.06)
  const tall = h > w
  if (place === "left") return { x: pad, y: pad, w: tall ? w - 2 * pad : w * 0.56, h: h - 2 * pad, align: "left", valign: "middle" }
  if (place === "right") return { x: tall ? pad : w * 0.44 - pad, y: pad, w: tall ? w - 2 * pad : w * 0.56, h: h - 2 * pad, align: "right", valign: "middle" }
  if (place === "bottom") return { x: pad, y: h * (tall ? 0.55 : 0.45), w: w - 2 * pad, h: h * (tall ? 0.36 : 0.48) - pad, align: "center", valign: "bottom" }
  return { x: pad, y: pad, w: w - 2 * pad, h: h - 2 * pad, align: "center", valign: "middle" }
}

/** Draws the thumbnail on `g` (a 2D context the thumbnail's size). `guides` marks where YouTube covers the picture. */
export function drawThumb(g, { image, shape, headline, sub, accent, place, scale, pan, punch, shade, caps, highlight, guides }) {
  const { w, h } = shape
  g.save()
  g.fillStyle = "#11181a"
  g.fillRect(0, 0, w, h)
  if (image) {
    const fit = Math.max(w / image.width, h / image.height)
    const iw = image.width * fit
    const ih = image.height * fit
    if (punch) g.filter = "contrast(1.12) saturate(1.2) brightness(1.04)"
    g.drawImage(image, (w - iw) * pan, (h - ih) / 2, iw, ih)
    g.filter = "none"
  }
  const box = textBox(shape, place)
  if (shade && headline) {
    const along = box.align === "left" ? [0, 0, w * 0.75, 0] : box.align === "right" ? [w, 0, w * 0.25, 0] : box.valign === "bottom" ? [0, h, 0, h * 0.3] : null
    if (along) {
      const ramp = g.createLinearGradient(...along)
      ramp.addColorStop(0, "rgba(0,0,0,0.72)")
      ramp.addColorStop(1, "rgba(0,0,0,0)")
      g.fillStyle = ramp
    } else g.fillStyle = "rgba(0,0,0,0.38)"
    g.fillRect(0, 0, w, h)
  }
  const words = caps ? headline.toUpperCase() : headline
  if (words) {
    const measureAt = (line, size) => ((g.font = `800 ${size}px ${FONT}`), g.measureText(line).width)
    const subSize = (size) => Math.round(size * 0.4)
    const fitted = fitSize(words, { w: box.w, h: box.h - (sub ? subSize(box.h / 3) * 1.8 : 0) }, measureAt, { max: Math.round(Math.min(w, h) * 0.24) })
    const size = Math.max(20, Math.round(fitted.size * scale))
    const lines = wrapLines(words, box.w, (line) => measureAt(line, size), 6) ?? fitted.lines
    const lead = size * 1.02
    const subH = sub ? subSize(size) * 1.9 : 0
    const total = lines.length * lead + subH
    let y = box.valign === "bottom" ? box.y + box.h - total : box.y + (box.h - total) / 2
    const x = box.align === "left" ? box.x : box.align === "right" ? box.x + box.w : box.x + box.w / 2
    g.font = `800 ${size}px ${FONT}`
    g.textAlign = box.align
    g.textBaseline = "top"
    g.lineJoin = "round"
    lines.forEach((line, i) => {
      const last = i === lines.length - 1
      const parts = highlight && last ? splitLast(line) : [line, ""]
      g.lineWidth = Math.max(4, size * 0.13)
      g.strokeStyle = "rgba(0,0,0,0.9)"
      g.shadowColor = "rgba(0,0,0,0.45)"
      g.shadowBlur = size * 0.18
      g.shadowOffsetY = size * 0.05
      g.strokeText(line, x, y)
      g.shadowColor = "transparent"
      if (!parts[1]) {
        g.fillStyle = "#ffffff"
        g.fillText(line, x, y)
      } else {
        // the last word in the accent: draw the line in white, then the word over it in place
        const whole = g.measureText(line).width
        const head = parts[0] ? g.measureText(`${parts[0]} `).width : 0
        const left = box.align === "left" ? x : box.align === "right" ? x - whole : x - whole / 2
        g.textAlign = "left"
        g.fillStyle = "#ffffff"
        if (parts[0]) g.fillText(`${parts[0]} `, left, y)
        g.fillStyle = ACCENTS[accent]
        g.fillText(parts[1], left + head, y)
        g.textAlign = box.align
      }
      y += lead
    })
    if (sub) {
      const s = subSize(size)
      g.font = `700 ${s}px ${FONT}`
      const tw = g.measureText(sub).width
      const padX = s * 0.6
      const pw = tw + padX * 2
      const ph = s * 1.5
      const px = box.align === "left" ? x : box.align === "right" ? x - pw : x - pw / 2
      const py = y + s * 0.35
      g.fillStyle = ACCENTS[accent]
      g.beginPath()
      g.roundRect(px, py, pw, ph, ph * 0.22)
      g.fill()
      g.fillStyle = accent === "white" || accent === "yellow" || accent === "teal" ? "#0d1416" : "#111111"
      g.textAlign = "left"
      g.textBaseline = "middle"
      g.fillText(sub, px + padX, py + ph / 2)
    }
  }
  if (guides && w > h) {
    // YouTube puts the length over the bottom right corner
    const gw = Math.round(w * 0.14)
    const gh = Math.round(h * 0.09)
    g.setLineDash([10, 8])
    g.lineWidth = 3
    g.strokeStyle = "rgba(255,255,255,0.85)"
    g.strokeRect(w - gw - 12, h - gh - 12, gw, gh)
    g.setLineDash([])
  }
  g.restore()
}

const splitLast = (line) => {
  const at = line.lastIndexOf(" ")
  return at < 0 ? ["", line] : [line.slice(0, at), line.slice(at + 1)]
}

/** A thumbnail's file: a PNG, or a JPEG stepped down in quality until it fits under `limit` bytes. */
export async function encodeThumb(canvas, type, limit = YOUTUBE_BYTES) {
  const blobOf = (mime, quality) => new Promise((done) => canvas.toBlob(done, mime, quality))
  if (type === "png") return blobOf("image/png")
  let blob = null
  for (const quality of [0.92, 0.86, 0.8, 0.72, 0.64]) {
    blob = await blobOf("image/jpeg", quality)
    if (blob && blob.size <= limit) return blob
  }
  return blob
}

export function createThumbSheet(ctx) {
  let sheet = null
  let shapeKey = ctx.format() === "16:9" ? "16:9" : ctx.format() === "1:1" ? "1:1" : ctx.format() === "9:16" ? "9:16" : "16:9"
  let image = null
  let chosen = null // the chosen time on the cut, in flicks
  let accent = "yellow"
  let place = "left"
  let drawTimer = 0
  const status = h("p", { class: "note m-status", role: "status", "aria-live": "polite" })
  const tell = (text) => (status.textContent = text)

  /* 1 the frame */
  const strip = h("div", { class: "t-strip", role: "radiogroup", "aria-label": "Frames from the cut" })
  const scrub = h("input", { type: "range", class: "t-scrub", id: "t-scrub", min: "0", max: "1000", value: "500", "aria-label": "Any moment of the cut" })
  const scrubTime = h("span", { class: "t-scrub-time label-mono" }, "")
  const atPlayhead = h("button", { type: "button", class: "btn", onclick: () => choose(ctx.timeNow()) }, icon(ICONS.play, { size: 16 }), "Frame at the playhead")
  let scrubTimer = 0
  scrub.addEventListener("input", () => {
    const t = Math.round((Number(scrub.value) / 1000) * Math.max(0, ctx.duration() - 1))
    scrubTime.textContent = clock(t)
    clearTimeout(scrubTimer)
    scrubTimer = setTimeout(() => choose(t), 320)
  })

  function fillStrip() {
    const times = pickTimes(ctx.duration())
    clear(strip)
    if (!times.length) {
      strip.append(h("p", { class: "note small" }, "The cut is empty. Put clips in it first, then pick a frame here."))
      return
    }
    for (const t of times) {
      const img = h("img", { alt: "", loading: "lazy", decoding: "async", src: `/projects/${ctx.projectId}/still?t=${t}` })
      img.addEventListener("error", () => button.classList.add("failed"), { once: true })
      const button = h("button", { type: "button", role: "radio", class: "t-pick", "aria-checked": "false", "aria-label": `Frame at ${clock(t)}`, onclick: () => choose(t) }, img, h("span", { class: "t-pick-time label-mono" }, clock(t)))
      button.dataset.t = String(t)
      strip.append(button)
    }
  }

  async function choose(t) {
    chosen = Math.max(0, Math.round(t))
    scrubTime.textContent = clock(chosen)
    if (ctx.duration() > 0) scrub.value = String(Math.round((chosen / ctx.duration()) * 1000))
    for (const b of strip.querySelectorAll(".t-pick")) b.setAttribute("aria-checked", String(b.dataset.t === String(chosen)))
    stage.classList.add("loading")
    tell(`Taking the frame at ${clock(chosen)} from the original footage…`)
    const next = new Image()
    next.decoding = "async"
    next.src = `/projects/${ctx.projectId}/still?t=${chosen}`
    try {
      await next.decode()
      image = next
      tell(`Frame at ${clock(chosen)}, ${next.naturalWidth} × ${next.naturalHeight} from the original.`)
      draw()
    } catch {
      tell("That frame couldn't be read. Pick another moment.")
    } finally {
      stage.classList.remove("loading")
    }
  }

  /* 2 the words and look */
  const field = (id, label, control, hint) => h("label", { class: "m-field", for: id }, h("span", { class: "m-label" }, label, hint ? h("span", { class: "g-hint" }, hint) : null), control)
  const headline = h("input", { class: "field t-headline", id: "t-headline", maxlength: String(TEXT_MAX), autocomplete: "off", placeholder: "AI just changed medicine" })
  const sub = h("input", { class: "field", id: "t-sub", maxlength: String(SUB_MAX), autocomplete: "off", placeholder: "Optional tag, e.g. NEW" })
  const size = h("input", { type: "range", class: "t-range", id: "t-size", min: "60", max: "100", value: "100" })
  const pan = h("input", { type: "range", class: "t-range", id: "t-pan", min: "0", max: "100", value: "50" })
  const toggle = (id, label, on) => {
    const box = h("input", { type: "checkbox", id, ...(on ? { checked: true } : {}) })
    return [box, h("label", { class: "t-toggle", for: id }, box, h("span", { class: "t-toggle-track", "aria-hidden": "true" }), h("span", {}, label))]
  }
  const [caps, capsRow] = toggle("t-caps", "Capitals", true)
  const [highlight, highlightRow] = toggle("t-highlight", "Last word in the accent", true)
  const [shade, shadeRow] = toggle("t-shade", "Shade behind the words", true)
  const [punch, punchRow] = toggle("t-punch", "Punchier colour", true)
  const [guides, guidesRow] = toggle("t-guides", "Show what YouTube covers", true)

  const choice = (name, entries, current, onPick, cls) => {
    const group = h("div", { class: `t-seg ${cls ?? ""}`, role: "radiogroup", "aria-label": name })
    for (const [key, label] of entries) {
      const b = h("button", { type: "button", role: "radio", class: "t-seg-btn", "aria-checked": String(key === current), onclick: () => ([...group.children].forEach((c) => c.setAttribute("aria-checked", String(c === b))), onPick(key)) }, label)
      group.append(b)
    }
    return group
  }
  const shapes = choice(
    "Shape",
    Object.entries(THUMB_SHAPES).map(([key, s]) => [key, h("span", { class: "t-shape" }, h("span", { class: "t-shape-name" }, s.label), h("span", { class: "t-shape-sub label-mono" }, s.sub))]),
    shapeKey,
    (key) => ((shapeKey = key), resize(), draw()),
    "t-shapes",
  )
  const places = choice("Where the words go", Object.entries(PLACES), place, (key) => ((place = key), draw()))
  const swatches = h(
    "div",
    { class: "g-swatches", role: "radiogroup", "aria-label": "Accent colour" },
    Object.entries(ACCENTS).map(([key, hex]) => {
      const swatch = h("button", { type: "button", role: "radio", class: "g-swatch", "aria-checked": String(key === accent), "aria-label": key, title: key, onclick: () => ((accent = key), [...swatches.children].forEach((b) => b.setAttribute("aria-checked", String(b === swatch))), draw()) })
      swatch.style.setProperty("--sw", hex)
      return swatch
    }),
  )
  for (const control of [headline, sub, size, pan, caps, highlight, shade, punch, guides]) control.addEventListener(control.type === "checkbox" ? "change" : "input", () => schedule())

  /* 3 the picture */
  const canvas = h("canvas", { class: "t-canvas", role: "img", "aria-label": "The thumbnail as it will be saved" })
  const stage = h("div", { class: "t-stage" }, canvas, h("span", { class: "t-spinner", "aria-hidden": "true" }))
  const counter = h("span", { class: "t-count label-mono" }, `0/${TEXT_MAX}`)
  const format = h("select", { class: "field select", id: "t-format" }, h("option", { value: "jpg" }, "JPEG, under 2 MB (YouTube)"), h("option", { value: "png" }, "PNG, full quality"))
  const save = h("button", { type: "button", class: "btn primary", onclick: () => saveIt() }, icon(ICONS.check, { size: 16 }), "Save to exports")
  const download = h("button", { type: "button", class: "btn", onclick: () => downloadIt() }, "Download")

  function resize() {
    const shape = THUMB_SHAPES[shapeKey]
    canvas.width = shape.w
    canvas.height = shape.h
    stage.dataset.shape = shapeKey
  }
  const settings = (forFile) => ({ image, shape: THUMB_SHAPES[shapeKey], headline: headline.value.trim().slice(0, TEXT_MAX), sub: sub.value.trim().slice(0, SUB_MAX), accent, place, scale: Number(size.value) / 100, pan: Number(pan.value) / 100, punch: punch.checked, shade: shade.checked, caps: caps.checked, highlight: highlight.checked, guides: !forFile && guides.checked })
  function draw() {
    counter.textContent = `${headline.value.trim().length}/${TEXT_MAX}`
    drawThumb(canvas.getContext("2d"), settings(false))
    const ready = !!image
    save.disabled = !ready
    download.disabled = !ready
  }
  function schedule() {
    cancelAnimationFrame(drawTimer)
    drawTimer = requestAnimationFrame(draw)
  }
  // The file never carries the guides: draw it again without them, then put the preview back
  async function fileBlob() {
    drawThumb(canvas.getContext("2d"), settings(true))
    const blob = await encodeThumb(canvas, format.value)
    draw()
    return blob
  }
  async function saveIt() {
    if (!image) return
    save.disabled = true
    tell("Saving…")
    try {
      const blob = await fileBlob()
      const response = await fetch(`/projects/${ctx.projectId}/thumbnail`, { method: "POST", headers: { "content-type": blob.type }, body: blob })
      const answer = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(answer.message ?? answer.error ?? `The Host said ${response.status}.`)
      tell(`Saved ${answer.file} (${answer.width} × ${answer.height}, ${(answer.bytes / 1024 / 1024).toFixed(2)} MB) beside the project.${format.value === "jpg" && answer.bytes > YOUTUBE_BYTES ? " It's over 2 MB, so YouTube won't take it: try fewer details or the PNG." : ""}`)
    } catch (error) {
      tell(`Not saved: ${error.message}`)
    } finally {
      save.disabled = !image
    }
  }
  async function downloadIt() {
    if (!image) return
    const blob = await fileBlob()
    const link = h("a", { href: URL.createObjectURL(blob), download: `thumbnail.${format.value}` })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 4000)
    tell(`Downloaded thumbnail.${format.value} (${(blob.size / 1024 / 1024).toFixed(2)} MB).`)
  }

  function open() {
    sheet ??= createSheet({
      title: "Thumbnail",
      lead: "Pick a frame from your cut, add a few strong words, and save it. The frame is taken from the original footage at full size.",
      className: "thumb-sheet",
      body: h(
        "div",
        { class: "t-body" },
        h("section", { class: "g-col t-frames", "aria-label": "Pick a frame" }, h("h3", { class: "r-head" }, h("span", { class: "g-step" }, "1"), " Pick a frame"), strip, h("div", { class: "t-scrub-row" }, h("label", { class: "m-label", for: "t-scrub" }, "Any moment"), scrub, scrubTime), atPlayhead, field("t-pan", "Slide the picture", pan, "when it's cropped")),
        h("section", { class: "g-col t-show", "aria-label": "See it" }, h("h3", { class: "r-head" }, h("span", { class: "g-step" }, "2"), " See it"), stage, h("div", { class: "t-shapes-row" }, shapes)),
        h(
          "section",
          { class: "g-col t-words", "aria-label": "Words and look" },
          h("h3", { class: "r-head" }, h("span", { class: "g-step" }, "3"), " Words and look"),
          h("label", { class: "m-field", for: "t-headline" }, h("span", { class: "m-label" }, "Headline", counter), headline),
          field("t-sub", "Tag", sub, `${SUB_MAX} max`),
          h("div", { class: "m-field" }, h("span", { class: "m-label" }, "Where the words go"), places),
          field("t-size", "Text size", size),
          h("div", { class: "m-field" }, h("span", { class: "m-label" }, "Accent"), swatches),
          h("div", { class: "t-toggles" }, capsRow, highlightRow, shadeRow, punchRow, guidesRow),
          field("t-format", "File", format),
          h("div", { class: "t-actions" }, download, save),
        ),
      ),
      foot: h("div", { class: "m-foot-row" }, status, h("button", { type: "button", class: "btn primary", onclick: () => sheet.close() }, "Done")),
    })
    resize()
    fillStrip()
    draw()
    sheet.open()
    if (document.fonts?.ready) document.fonts.ready.then(() => draw())
    const playhead = ctx.timeNow()
    if (image === null && ctx.duration() > 0) choose(playhead > 0 && playhead < ctx.duration() ? playhead : pickTimes(ctx.duration())[2])
  }
  return { open, close: () => sheet?.close() }
}
