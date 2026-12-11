// Motion (owner's brief 2026-12-11, behind editing.assembly and editing.customMotion): the person describes one custom
// animation, picks the word it appears on, and Kriya writes it, checks it on its own tile and shows it before anything
// lands. The same writer and checks as the chat's (customMotionOp); a saved one is placed again with no model call.
// The words the person types are only ever sent as text: code decides where and how long, and they approve it.

import { api, clear, h } from "./dom.js"
import { findPhrase } from "./media.js"
import { clock } from "./mentions.js"
import { createSheet, icon, ICONS } from "./sheet.js"

export const DESCRIBE_MAX = 600
export const IDEAS = [
  { label: "Counter", text: "A big number that counts up quickly and settles with a small bounce" },
  { label: "Line chart", text: "A line chart that draws itself from left to right, ending on a highlighted point" },
  { label: "Arrow", text: "An arrow that slides in and points, pulsing twice" },
  { label: "Progress ring", text: "A ring that fills around to three quarters, with the percentage in the middle" },
  { label: "Checklist", text: "Three ticks that appear one after another down a short list" },
  { label: "Map pin", text: "A map pin that drops in, bounces and sends out a soft ripple" },
  { label: "Split title", text: "Two words that slide apart to reveal a third word between them" },
  { label: "Timeline", text: "A horizontal timeline that draws itself with three dots appearing in turn" },
]
const FEELS = { calm: "calm and smooth", lively: "lively", punchy: "punchy and fast" }
const PLACES = { "": "", corner: "small, in a top corner", lower: "in the lower third", centre: "in the centre", full: "filling the frame" }
const ACCENTS = { teal: "#4fd1c5", yellow: "#ffd23f", amber: "#ffb347", pink: "#ff7ab6", white: "#ffffff" }
const SIZES = { "16:9": [1920, 1080], "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920] }

/** What the writer is told: the person's own words, then the look they picked, in plain words, never over DESCRIBE_MAX. */
export function motionAsk(description, { feel = "", place = "", accent = "" } = {}) {
  const look = [FEELS[feel] ? `Feel: ${FEELS[feel]}.` : "", PLACES[place] ? `Where: ${PLACES[place]}.` : "", ACCENTS[accent] ? `Main colour: ${ACCENTS[accent]}.` : ""].filter(Boolean).join(" ")
  const own = description.trim().replace(/\s+/g, " ").slice(0, DESCRIBE_MAX - look.length - 2).replace(/[.\s]+$/, "")
  return look ? `${own}. ${look}` : own
}

export function createMotionSheet(ctx) {
  let sheet = null
  let at = null // the chosen word
  let feel = "lively"
  let place = ""
  let accent = "teal"
  let pending = null // the proposal on show
  const status = h("p", { class: "note m-status", role: "status", "aria-live": "polite" })
  const tell = (text) => (status.textContent = text)

  /* 1 describe it */
  const ideas = h(
    "div",
    { class: "mo-ideas", "aria-label": "Ideas to start from" },
    IDEAS.map((idea) => h("button", { type: "button", class: "mo-idea", onclick: () => ((describe.value = idea.text), describe.focus(), refresh()) }, icon(ICONS.spark, { size: 15 }), idea.label)),
  )
  const describe = h("textarea", { class: "field mo-describe", id: "mo-describe", rows: "5", maxlength: String(DESCRIBE_MAX), placeholder: "Say what moves and how, e.g. a rocket that lifts off from the bottom and leaves a curved trail" })
  const count = h("span", { class: "t-count label-mono" }, `0/${DESCRIBE_MAX}`)
  const segment = (name, entries, current, onPick) => {
    const group = h("div", { class: "t-seg", role: "radiogroup", "aria-label": name })
    for (const [key, label] of entries) {
      const b = h("button", { type: "button", role: "radio", class: "t-seg-btn", "aria-checked": String(key === current), onclick: () => ([...group.children].forEach((c) => c.setAttribute("aria-checked", String(c === b))), onPick(key)) }, label)
      group.append(b)
    }
    return group
  }
  const feels = segment("Feel", [["calm", "Calm"], ["lively", "Lively"], ["punchy", "Punchy"]], feel, (key) => (feel = key))
  const places = h("select", { class: "field select", id: "mo-place" }, h("option", { value: "" }, "Wherever it fits"), h("option", { value: "corner" }, "Small, in a corner"), h("option", { value: "lower" }, "Lower third"), h("option", { value: "centre" }, "Centre"), h("option", { value: "full" }, "Full frame"))
  places.addEventListener("change", () => (place = places.value))
  const swatches = h(
    "div",
    { class: "g-swatches", role: "radiogroup", "aria-label": "Main colour" },
    Object.entries(ACCENTS).map(([key, hex]) => {
      const swatch = h("button", { type: "button", role: "radio", class: "g-swatch", "aria-checked": String(key === accent), "aria-label": key, title: key, onclick: () => ((accent = key), [...swatches.children].forEach((b) => b.setAttribute("aria-checked", String(b === swatch)))) })
      swatch.style.setProperty("--sw", hex)
      return swatch
    }),
  )

  /* 2 when */
  const find = h("input", { type: "search", class: "field", id: "mo-find", placeholder: "Type words you say, e.g. launch day", autocomplete: "off" })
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
    clear(chosen).append(h("span", { class: "g-chosen-text" }, "Appears on ", h("strong", {}, `“${word.text}”`), ` at ${clock(word.start)} of its take`), h("button", { type: "button", class: "btn small ghost", onclick: () => ((at = null), (chosen.hidden = true), refresh()) }, "Change"))
    chosen.hidden = false
    clear(matches)
    find.value = ""
    refresh()
  }
  const hold = h("select", { class: "field select", id: "mo-hold" }, h("option", { value: "" }, "As long as it needs"), ...[2, 3, 4, 6, 8].map((s) => h("option", { value: String(s) }, `${s} seconds`)))
  const make = h("button", { type: "button", class: "btn primary mo-make", disabled: true, onclick: () => run() }, icon(ICONS.wand, { size: 17 }), "Make it")

  /* 3 see it and decide */
  const frame = h("iframe", { class: "g-frame", title: "Preview of the animation", sandbox: "allow-scripts", loading: "lazy", tabindex: "-1" })
  const screen = h("div", { class: "g-screen" }, frame)
  const working = h("div", { class: "mo-working", hidden: true }, h("span", { class: "t-spinner", "aria-hidden": "true" }), h("p", { class: "mo-working-text" }, "Writing it, then checking it on its own tile…"), h("p", { class: "note small" }, "This takes up to a minute. Nothing changes in your film until you approve it."))
  const empty = h("div", { class: "mo-empty" }, icon(ICONS.wand, { size: 28 }), h("p", {}, "Describe an animation and pick its word. It appears here, checked, for you to approve."))
  const stage = h("div", { class: "g-stage mo-stage" }, screen, empty, working)
  const checks = h("ul", { class: "mo-checks", "aria-label": "Checks it passed" })
  const decide = h("div", { class: "mo-decide", hidden: true })
  const fit = () => {
    const [w, hh] = SIZES[ctx.format()] ?? SIZES["9:16"]
    const room = stage.getBoundingClientRect()
    if (!room.width) return
    const scale = Math.min((room.width - 24) / w, (room.height - 24) / hh)
    Object.assign(frame.style, { width: `${w}px`, height: `${hh}px`, transform: `scale(${scale})` })
    Object.assign(screen.style, { width: `${Math.floor(w * scale)}px`, height: `${Math.floor(hh * scale)}px` })
  }
  new ResizeObserver(fit).observe(stage)
  const showing = (what) => {
    screen.hidden = what !== "preview"
    empty.hidden = what !== "empty"
    working.hidden = what !== "working"
    stage.classList.toggle("loading", what === "working")
  }

  /* saved animations */
  const savedList = h("ul", { class: "g-on mo-saved", "aria-label": "Animations in this film" })

  function refresh() {
    count.textContent = `${describe.value.trim().length}/${DESCRIBE_MAX}`
    make.disabled = !at || describe.value.trim().length < 3 || !working.hidden
  }
  describe.addEventListener("input", refresh)

  async function run(reuse) {
    if (!at) return tell("Pick the word it appears on first.")
    await dismiss()
    showing("working")
    // On a narrow screen the result is below; bring it into view
    stage.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
    decide.hidden = true
    clear(checks)
    refresh()
    make.disabled = true
    tell(reuse ? "Placing the saved animation again…" : "Writing the animation and checking it…")
    try {
      const body = { at: { word: at.id, edge: "start" }, ...(hold.value ? { seconds: Number(hold.value) } : {}), ...(reuse ? { reuse } : { text: motionAsk(describe.value, { feel, place, accent }) }) }
      const answer = await api("POST", `/projects/${ctx.projectId}/motion`, body)
      if (!answer.proposal) {
        showing("empty")
        tell(answer.say ?? "Kriya couldn't make that animation. Try describing it another way.")
        return
      }
      pending = answer.proposal
      frame.src = `/projects/${ctx.projectId}/custom-preview?proposal=${encodeURIComponent(pending.id)}&op=${pending.motion.op}`
      fit()
      showing("preview")
      for (const gate of pending.motion.gates ?? []) checks.append(h("li", { class: `mo-check ${gate.status}` }, icon(ICONS.check, { size: 14 }), `${gate.id} ${gate.status.replaceAll("_", " ")}`))
      clear(decide).append(
        h("button", { type: "button", class: "btn primary", onclick: () => settle(true) }, icon(ICONS.check, { size: 16 }), "Approve"),
        h("button", { type: "button", class: "btn", onclick: () => (frame.src = frame.src) }, icon(ICONS.play, { size: 15 }), "Play again"),
        reuse ? null : h("button", { type: "button", class: "btn", onclick: () => run() }, "Try another"),
        h("button", { type: "button", class: "btn ghost", onclick: () => settle(false) }, "Not this"),
      )
      decide.hidden = false
      tell(`Ready: ${pending.changes[0] ?? "a custom animation"}. Written by a model and checked by code; approve it to add it.`)
    } catch (error) {
      showing("empty")
      tell(error.message)
    } finally {
      refresh()
    }
  }
  // A proposal left open is turned down before another is made, so none lingers on the Host
  async function dismiss() {
    if (!pending) return
    const id = pending.id
    pending = null
    await api("POST", `/projects/${ctx.projectId}/proposals/${id}`, { accept: false }).catch(() => {})
  }
  async function settle(accept) {
    if (!pending) return
    const id = pending.id
    pending = null
    decide.hidden = true
    try {
      const result = await api("POST", `/projects/${ctx.projectId}/proposals/${id}`, { accept })
      tell(accept ? (result.dropped?.length ? "Not added: that part of the film changed meanwhile. Make it again." : "Added to the film. Undo takes it back.") : "Left out. Describe it differently, or try another idea.")
      showing("empty")
      if (accept) await ctx.reload()
      await listSaved()
    } catch (error) {
      tell(error.message)
    }
  }

  async function listSaved() {
    clear(savedList)
    let saved = []
    try {
      saved = (await api("GET", `/projects/${ctx.projectId}/motions`)).saved ?? []
    } catch {}
    if (!saved.length) {
      savedList.append(h("li", { class: "note small" }, "No custom animations in this film yet."))
      return
    }
    for (const item of saved) {
      const name = item.name ?? `Animation on clip ${item.clip}`
      savedList.append(
        h(
          "li",
          { class: "g-on-row" },
          h("span", { class: "g-on-icon" }, icon(ICONS.wand, { size: 17 })),
          h("span", { class: "g-on-text" }, h("span", { class: "g-on-name" }, name), h("span", { class: "note small" }, "Saved in this film")),
          h(
            "span",
            { class: "mo-saved-actions" },
            h("button", { type: "button", class: "btn small", title: "See it", onclick: () => ((pending = null), (frame.src = `/projects/${ctx.projectId}/custom-preview?clip=${encodeURIComponent(item.clip)}`), fit(), showing("preview"), (decide.hidden = true), clear(checks), tell(`${name}, as it plays in the film.`)) }, "See"),
            h("button", { type: "button", class: "btn small", title: "Place it again at the chosen word, with no model call", onclick: () => (at ? run(item.clip) : tell("Pick the word to place it on first.")) }, "Place again"),
            h("button", { type: "button", class: "btn small ghost", "aria-label": `Remove ${name}`, onclick: async () => (await ctx.change([{ op: "ripple_delete", clip: item.clip }]), tell("Removed. Undo brings it back."), listSaved()) }, icon(ICONS.trash, { size: 15 })),
          ),
        ),
      )
    }
  }

  const field = (id, label, control, hint) => h("label", { class: "m-field", for: id }, h("span", { class: "m-label" }, label, hint ? h("span", { class: "g-hint" }, hint) : null), control)
  function open() {
    sheet ??= createSheet({
      title: "Motion",
      lead: "Describe an animation in your own words and pick when it appears. Kriya writes it, checks it by code, and shows it to you before anything changes.",
      className: "motion-sheet",
      onClose: () => dismiss(),
      body: h(
        "div",
        { class: "mo-body" },
        h(
          "section",
          { class: "g-col mo-describe-col", "aria-label": "Describe it" },
          h("h3", { class: "r-head" }, h("span", { class: "g-step" }, "1"), " Describe it"),
          ideas,
          h("label", { class: "m-field", for: "mo-describe" }, h("span", { class: "m-label" }, "What moves, and how", count), describe),
          h("div", { class: "m-field" }, h("span", { class: "m-label" }, "Feel"), feels),
          field("mo-place", "Where", places),
          h("div", { class: "m-field" }, h("span", { class: "m-label" }, "Main colour"), swatches),
        ),
        h(
          "section",
          { class: "g-col mo-when", "aria-label": "When" },
          h("h3", { class: "r-head" }, h("span", { class: "g-step" }, "2"), " When"),
          field("mo-find", "Show it when I say", find),
          matches,
          chosen,
          field("mo-hold", "How long", hold),
          make,
          h("p", { class: "note small mo-fine" }, "Written by a model on your Director's balanced tier, then drawn on its own and checked by code. Only what passes is shown."),
          h("h3", { class: "r-head mo-saved-head" }, "In this film"),
          savedList,
        ),
        h("section", { class: "g-col mo-show", "aria-label": "See it and decide" }, h("h3", { class: "r-head" }, h("span", { class: "g-step" }, "3"), " See it and decide"), stage, checks, decide),
      ),
      foot: h("div", { class: "m-foot-row" }, status, h("button", { type: "button", class: "btn primary", onclick: () => sheet.close() }, "Done")),
    })
    showing(pending ? "preview" : "empty")
    refresh()
    listSaved()
    sheet.open()
  }
  return { open, close: () => sheet?.close() }
}
