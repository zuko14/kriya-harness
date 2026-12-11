// Graphics (owner's brief 2026-12-11, behind editing.assembly): the person makes a card (a number, a fact, a small bar
// chart, a title, a quote, a chapter or a name strap), sees it drawn exactly as the render draws it (the Host's sandboxed
// preview), picks the word it appears on, and adds it to the film as one undoable edit. The words and figures are the
// person's own; the Host checks every card again before it takes it.

import { clear, h } from "./dom.js"
import { findPhrase } from "./media.js"
import { clock } from "./mentions.js"
import { createSheet, icon, ICONS } from "./sheet.js"

const FLICKS = 705_600_000
// The motion block every graphic is drawn by (engine/graphics.js GRAPHIC_BLOCK, GRAPHIC_VERSION)
const BLOCK = { block: "graphic", version: 1 }
// The engine's own test for a number (graphics.js NUMBER), so a wrong one is said here before the Host refuses it
const NUMBER = /^[₹$€£]?\d{1,7}(?:[.,]\d{1,3})*\s?(?:%|[A-Za-z₹$€£]{1,8})?$/
export const BARS_MAX = 6

/** The cards on offer: what each is for, and what the person fills in. `data`: pops up at the side, with a source. */
export const CARD_KINDS = {
  figure: { label: "Number", sub: "A big figure with what it counts", icon: "hash", data: true, text: { label: "The number", max: 20, placeholder: "₹4.2 cr" }, subtitle: { label: "What it counts", max: 32, placeholder: "raised in the first year" } },
  fact: { label: "Fact", sub: "One short fact, with where it's from", icon: "spark", data: true, text: { label: "The fact", max: 90, placeholder: "The Taj Mahal took about 20 years to build.", long: true } },
  chart: { label: "Bar chart", sub: "Two to six figures, side by side", icon: "bars", data: true, text: { label: "Heading", max: 40, placeholder: "Revenue by year" }, bars: true },
  title: { label: "Title", sub: "A few strong words on screen", icon: "type", text: { label: "The words", max: 48, placeholder: "This changes everything" }, styles: { rise: "Rise", slam: "Slam", words: "Word by word" } },
  quote: { label: "Quote", sub: "A line worth reading as well as hearing", icon: "quote", text: { label: "The line", max: 48, placeholder: "Start before you're ready." } },
  chapter: { label: "Chapter", sub: "The name of a new part", icon: "layers", text: { label: "Chapter name", max: 48, placeholder: "Part two: the build" } },
  lower: { label: "Name strap", sub: "Who is speaking", icon: "person", text: { label: "Name", max: 48, placeholder: "Asha Rao" }, subtitle: { label: "Role", max: 32, placeholder: "Founder, Kriya" }, styles: { bar: "Bar", pill: "Pill" } },
}
const ACCENTS = { teal: "#4fd1c5", yellow: "#ffd23f", amber: "#ffb347", pink: "#ff7ab6", white: "#ffffff" }
const EXTRA_ICONS = {
  hash: ["M5 9h14", "M4 15h14", "M10 4L8 20", "M16 4l-2 16"],
  bars: ["M4 20h16", "M6 20v-6", "M11 20V8", "M16 20v-9", "M21 20V4"],
  quote: ["M7 7h4v4c0 3-1.5 5-4 6", "M14 7h4v4c0 3-1.5 5-4 6"],
  person: ["M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5"],
}
const iconOf = (name) => icon(ICONS[name] ?? EXTRA_ICONS[name], { size: 22 })

/** A card as the engine reads it, from the form's values: empty fields left out. */
export function cardOf(kind, values) {
  const shape = CARD_KINDS[kind]
  const graphic = { kind, text: (values.text ?? "").trim(), accent: values.accent ?? "teal", tone: values.tone ?? "dark" }
  if (shape.styles) graphic.style = Object.hasOwn(shape.styles, values.style ?? "") ? values.style : Object.keys(shape.styles)[0]
  if (shape.subtitle && values.subtitle?.trim()) graphic.subtitle = values.subtitle.trim()
  if (shape.data && values.source?.trim()) graphic.source = values.source.trim()
  if (shape.data && (values.side === "left" || values.side === "right")) graphic.side = values.side
  if (shape.bars) {
    graphic.bars = (values.bars ?? []).map((b) => ({ label: String(b.label ?? "").trim(), value: Number(String(b.value ?? "").replace(/,/g, "")) })).filter((b) => b.label && String(b.value) !== "NaN")
    if (values.unit?.trim()) graphic.unit = values.unit.trim()
  }
  return graphic
}

/** What's missing before the card can go in, in the person's words; null when it's complete. */
export function cardProblem(graphic) {
  const shape = CARD_KINDS[graphic.kind]
  if (!graphic.text) return `Type ${/^the /i.test(shape.text.label) ? "" : "the "}${shape.text.label.toLowerCase()}.`
  if (graphic.text.length > shape.text.max) return `Keep the ${shape.text.label.toLowerCase()} to ${shape.text.max} characters.`
  if (graphic.kind === "figure" && !NUMBER.test(graphic.text)) return "The number should be digits, with a currency sign or a unit if you like: 4.2 cr, 73%, $1,200."
  if (shape.bars) {
    if (graphic.bars.length < 2) return "A chart needs at least two rows, each with a label and a number."
    if (graphic.bars.some((b) => !Number.isFinite(b.value) || b.value < 0)) return "Each bar's figure should be a number of zero or more."
    if (!graphic.bars.some((b) => b.value > 0)) return "At least one bar should be above zero."
  }
  return null
}

/** How long a card stays up unless the person says: the engine's own reading times (graphics.js graphicLength). */
export function cardSeconds(graphic) {
  if (graphic.kind === "chart") return Math.min(9, 4.5 + graphic.bars.length * 0.6)
  if (graphic.kind === "fact") return Math.min(8, Math.max(4, (graphic.text.length + (graphic.source?.length ?? 0) / 2) / 14 + 1.5))
  if (graphic.kind === "figure") return 4.5
  if (graphic.kind === "lower") return 4
  return Math.min(5, Math.max(1.8, (graphic.text.length + (graphic.subtitle?.length ?? 0)) / 15 + 1.2))
}

/** The graphics on the film now: each clip with a graphic block, its card and the word it sits on. */
export function graphicsOn(project, words) {
  const sequence = project.sequences.find((q) => q.id === project.active)
  const byId = new Map(words.map((w) => [w.id, w]))
  return (sequence?.clips ?? []).flatMap((clip) => {
    const effect = clip.effects?.find((e) => e.type === "block" && e.blockId === BLOCK.block)
    if (!effect) return []
    const word = typeof clip.at === "object" ? byId.get(clip.at.word) : null
    return [{ clip: clip.id, graphic: effect.variables ?? {}, word, plan: effect.variables?.plan === true }]
  })
}

/**
 * @param {{ api: Function, projectId: string, format: () => string, words: () => object[], project: () => object, change: (ops: object[]) => Promise<string | null> }} ctx
 */
export function createCardsSheet(ctx) {
  let sheet = null
  let kind = "figure"
  let at = null // the chosen word
  let timer = 0
  const status = h("p", { class: "note m-status", role: "status", "aria-live": "polite" })
  const tell = (text) => (status.textContent = text)

  /* the kinds */
  const kindButtons = new Map()
  const kinds = h(
    "div",
    { class: "g-kinds", role: "radiogroup", "aria-label": "Kind of card" },
    Object.entries(CARD_KINDS).map(([key, shape]) => {
      const button = h("button", { type: "button", role: "radio", class: "g-kind", "aria-checked": String(key === kind), onclick: () => pickKind(key) }, h("span", { class: "g-kind-icon" }, iconOf(shape.icon)), h("span", { class: "g-kind-text" }, h("span", { class: "g-kind-name" }, shape.label), h("span", { class: "g-kind-sub" }, shape.sub)))
      kindButtons.set(key, button)
      return button
    }),
  )

  /* the form */
  const field = (id, label, control, hint) => h("label", { class: "m-field", for: id }, h("span", { class: "m-label" }, label, hint ? h("span", { class: "g-hint" }, hint) : null), control)
  const text = h("input", { class: "field", id: "g-text", autocomplete: "off" })
  const longText = h("textarea", { class: "field g-area", id: "g-text-long", rows: "3" })
  const subtitle = h("input", { class: "field", id: "g-sub", autocomplete: "off" })
  const source = h("input", { class: "field", id: "g-source", maxlength: "48", autocomplete: "off", placeholder: "Census of India 2011" })
  const unit = h("input", { class: "field", id: "g-unit", maxlength: "8", autocomplete: "off", placeholder: "%" })
  const style = h("select", { class: "field select", id: "g-style" })
  const side = h("select", { class: "field select", id: "g-side" }, h("option", { value: "" }, "Where it fits best"), h("option", { value: "right" }, "Right side"), h("option", { value: "left" }, "Left side"))
  const tone = h("select", { class: "field select", id: "g-tone" }, h("option", { value: "dark" }, "Dark plate"), h("option", { value: "light" }, "Light plate"))
  let accent = "teal"
  const swatches = h(
    "div",
    { class: "g-swatches", role: "radiogroup", "aria-label": "Accent colour" },
    Object.entries(ACCENTS).map(([key, hex]) => {
      const swatch = h("button", { type: "button", role: "radio", class: "g-swatch", "aria-checked": String(key === accent), "aria-label": key, title: key, onclick: () => ((accent = key), [...swatches.children].forEach((b) => b.setAttribute("aria-checked", String(b === swatch))), refresh()) })
      swatch.style.setProperty("--sw", hex)
      return swatch
    }),
  )
  const bars = h("ol", { class: "g-bars", "aria-label": "The bars" })
  const addBar = h("button", { type: "button", class: "btn small ghost", onclick: () => (barRow(), refresh()) }, "+ Add a bar")
  function barRow(label = "", value = "") {
    if (bars.children.length >= BARS_MAX) return
    const n = bars.children.length + 1
    const row = h(
      "li",
      { class: "g-bar" },
      h("input", { class: "field", "aria-label": `Bar ${n} label`, maxlength: "18", placeholder: ["2022", "2023", "2024", "2025", "2026", "2027"][n - 1], value: label, oninput: refresh }),
      h("input", { class: "field g-num", "aria-label": `Bar ${n} figure`, inputmode: "decimal", placeholder: ["12", "18", "27", "41", "56", "70"][n - 1], value: String(value), oninput: refresh }),
      h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Remove bar ${n}`, onclick: () => (row.remove(), refresh()) }, icon(ICONS.close, { size: 15 })),
    )
    bars.append(row)
    addBar.hidden = bars.children.length >= BARS_MAX
  }
  const form = h("div", { class: "g-form" })
  function drawForm() {
    const shape = CARD_KINDS[kind]
    const main = shape.text.long ? longText : text
    main.maxLength = shape.text.max
    main.placeholder = shape.text.placeholder
    if (shape.subtitle) Object.assign(subtitle, { maxLength: shape.subtitle.max, placeholder: shape.subtitle.placeholder })
    clear(style).append(...Object.entries(shape.styles ?? {}).map(([value, label]) => h("option", { value }, label)))
    if (shape.bars && !bars.children.length) for (let i = 0; i < 3; i++) barRow()
    clear(form).append(
      ...[
      field(main.id, shape.text.label, main, `${shape.text.max} max`),
      shape.subtitle ? field("g-sub", shape.subtitle.label, subtitle) : null,
      shape.bars ? h("div", { class: "m-field" }, h("span", { class: "m-label" }, "Bars", h("span", { class: "g-hint" }, "label and figure")), bars, h("div", { class: "g-bar-foot" }, addBar, field("g-unit", "Unit", unit))) : null,
      shape.data ? field("g-source", "Source", source, "shown small on the card") : null,
      h("div", { class: "g-row" }, shape.styles ? field("g-style", "Moves in", style) : null, shape.data ? field("g-side", "Where", side) : null, field("g-tone", "Plate", tone)),
      h("div", { class: "m-field" }, h("span", { class: "m-label" }, "Accent"), swatches),
      ].filter(Boolean),
    )
  }
  for (const control of [text, longText, subtitle, source, unit]) control.addEventListener("input", refresh)
  for (const control of [style, side, tone]) control.addEventListener("change", refresh)

  const current = () => {
    const shape = CARD_KINDS[kind]
    return cardOf(kind, { text: (shape.text.long ? longText : text).value, subtitle: subtitle.value, source: source.value, unit: unit.value, style: style.value, side: side.value, tone: tone.value, accent, bars: [...bars.children].map((row) => ({ label: row.children[0].value, value: row.children[1].value })) })
  }

  /* the preview: the render's own drawing at the film's full size, scaled to the stage (as the Plan Card does) */
  const SIZES = { "16:9": [1920, 1080], "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920] }
  const frame = h("iframe", { class: "g-frame", title: "Preview of the card", sandbox: "allow-scripts", loading: "lazy", tabindex: "-1" })
  const screen = h("div", { class: "g-screen" }, frame)
  const stage = h("div", { class: "g-stage" }, screen, h("p", { class: "g-stage-empty note small" }, "Fill in the card to see it drawn."))
  function fit() {
    const [w, hh] = SIZES[ctx.format()] ?? SIZES["9:16"]
    const room = stage.getBoundingClientRect()
    if (!room.width) return
    const scale = Math.min((room.width - 24) / w, (room.height - 24) / hh)
    Object.assign(frame.style, { width: `${w}px`, height: `${hh}px`, transform: `scale(${scale})` })
    Object.assign(screen.style, { width: `${Math.floor(w * scale)}px`, height: `${Math.floor(hh * scale)}px` })
  }
  new ResizeObserver(fit).observe(stage)
  const replay = h("button", { type: "button", class: "btn small", onclick: () => frame.src && (frame.src = frame.src) }, icon(ICONS.play, { size: 15 }), " Play again")
  const lengthLine = h("span", { class: "note small" })
  function refresh() {
    clearTimeout(timer)
    timer = setTimeout(draw, 280)
  }
  function draw() {
    const graphic = current()
    const problem = cardProblem(graphic)
    fit()
    stage.classList.toggle("empty", !!problem)
    lengthLine.textContent = problem ? "" : `Stays up ${cardSeconds(graphic).toFixed(1).replace(/\.0$/, "")} s`
    addButton.disabled = !!problem || !at
    tell(problem && graphic.text ? problem : !at && !problem ? "Now choose the word it appears on." : "")
    if (problem) return
    const src = `/projects/${ctx.projectId}/graphic-preview?format=${encodeURIComponent(ctx.format())}&graphic=${encodeURIComponent(JSON.stringify(graphic))}`
    if (frame.getAttribute("src") !== src) frame.src = src
  }

  /* when: the word it appears on */
  const find = h("input", { type: "search", class: "field", id: "g-find", placeholder: "Type words you say, e.g. twenty years", autocomplete: "off" })
  const matches = h("ul", { class: "g-matches", "aria-label": "Where you say it" })
  const chosen = h("div", { class: "g-chosen", hidden: true })
  find.addEventListener("input", () => {
    clear(matches)
    for (const m of findPhrase(ctx.words(), find.value, { limit: 6 }))
      matches.append(h("li", {}, h("button", { type: "button", class: "g-match", onclick: () => choose(m.word) }, h("span", { class: "label-mono" }, clock(m.word.start)), h("span", { class: "g-match-text" }, m.context))))
    if (find.value.trim().length >= 2 && !matches.children.length) matches.append(h("li", { class: "note small" }, "Not found in what's said. Try other words."))
  })
  function choose(word) {
    at = word
    clear(chosen).append(h("span", { class: "g-chosen-text" }, "Appears on ", h("strong", {}, `“${word.text}”`), ` at ${clock(word.start)} of its take`), h("button", { type: "button", class: "btn small ghost", onclick: () => ((at = null), (chosen.hidden = true), draw()) }, "Change"))
    chosen.hidden = false
    clear(matches)
    find.value = ""
    draw()
  }
  const hold = h("select", { class: "field select", id: "g-hold" }, h("option", { value: "" }, "As long as it needs"), ...[3, 5, 8, 12].map((s) => h("option", { value: String(s) }, `${s} seconds`)))
  const addButton = h("button", { type: "button", class: "btn primary", disabled: true, onclick: () => add() }, "Add to the film")
  async function add() {
    const graphic = current()
    if (cardProblem(graphic) || !at) return
    const seconds = hold.value ? Number(hold.value) : cardSeconds(graphic)
    addButton.disabled = true
    const problem = await ctx.change([{ op: "add_motion", ...BLOCK, variables: graphic, at: { word: at.id, edge: "start" }, duration: Math.round(seconds * FLICKS) }])
    addButton.disabled = false
    if (problem) return tell(problem)
    tell(`Added the ${CARD_KINDS[kind].label.toLowerCase()} on “${at.text}”. Undo takes it back.`)
    drawOn()
  }

  /* what's on the film now */
  const onFilm = h("ul", { class: "g-on", "aria-label": "Graphics on the film" })
  function drawOn() {
    const list = graphicsOn(ctx.project(), ctx.words())
    clear(onFilm)
    if (!list.length) return onFilm.append(h("li", { class: "note small" }, "No graphics on the film yet."))
    for (const item of list) {
      const shape = CARD_KINDS[item.graphic.kind]
      onFilm.append(
        h(
          "li",
          { class: "g-on-row" },
          h("span", { class: "g-on-icon" }, iconOf(shape?.icon ?? "spark")),
          h("span", { class: "g-on-text" }, h("span", { class: "g-on-name" }, item.graphic.text || shape?.label || "Graphic"), h("span", { class: "note small" }, [shape?.label ?? item.graphic.kind, item.word ? `on “${item.word.text}” · ${clock(item.word.start)}` : null, item.plan ? "from the plan" : null].filter(Boolean).join(" · "))),
          h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Remove ${item.graphic.text || "this graphic"}`, onclick: async () => { const problem = await ctx.change([{ op: "ripple_delete", clip: item.clip }]); tell(problem ?? "Removed. Undo brings it back."); drawOn() } }, icon(ICONS.trash, { size: 16 })),
        ),
      )
    }
  }

  function pickKind(next) {
    kind = next
    for (const [key, button] of kindButtons) button.setAttribute("aria-checked", String(key === kind))
    drawForm()
    draw()
  }

  function open() {
    sheet ??= createSheet({
      title: "Graphics",
      lead: "Numbers, facts, charts and titles, drawn the way the film will show them. Type your own words and figures, pick the word they appear on.",
      className: "cards-sheet",
      body: h(
        "div",
        { class: "g-body" },
        h("section", { class: "g-col g-pick", "aria-label": "Choose a card" }, h("h3", { class: "r-head" }, "1  Choose"), kinds),
        h("section", { class: "g-col", "aria-label": "Fill it in" }, h("h3", { class: "r-head" }, "2  Fill in"), form),
        h(
          "section",
          { class: "g-col g-show", "aria-label": "See it and place it" },
          h("h3", { class: "r-head" }, "3  See and place"),
          stage,
          h("div", { class: "g-stage-foot" }, lengthLine, replay),
          field("g-find", "Show it when I say", find),
          matches,
          chosen,
          h("div", { class: "g-row" }, field("g-hold", "How long", hold)),
          h("div", { class: "g-add" }, addButton),
          h("h3", { class: "r-head g-on-head" }, "On the film"),
          onFilm,
        ),
      ),
      foot: h("div", { class: "m-foot-row" }, status, h("button", { type: "button", class: "btn primary", onclick: () => sheet.close() }, "Done")),
    })
    sheet.open()
    drawForm()
    draw()
    drawOn()
  }
  return { open, close: () => sheet?.close() }
}
