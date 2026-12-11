// Styles (owner's brief 2026-12-11, behind editing.assembly): a whole setup for a video under one name: its shape,
// kind, captions, colour look, music, extras and brand. Saved on this computer (the Host's /styles), applied in one
// click, and one can start every project. An applied Style is what the Director plans with: the plan holds its
// choices over the model's (plan.js `held`); what the person says in the chat still wins.

import { clear, h } from "./dom.js"
import { createSheet, icon, ICONS } from "./sheet.js"

const LABELS = {
  format: { "9:16": "9:16 vertical", "16:9": "16:9 wide", "1:1": "1:1 square", "4:5": "4:5 feed" },
  grade: { "": "Natural colour", vivid: "Vivid", cinematic: "Cinematic", warm: "Warm", bright: "Bright", mono: "Black and white" },
}
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1)

/** The Brief's controls as the plan's settings, for an applied Style (plan.js heldOk checks each against its schema). */
export function planStyleOf(settings) {
  const music = settings.music ?? ""
  return {
    ...(settings.genre ? { genre: settings.genre } : {}),
    ...(Number.isInteger(settings.seconds) ? { seconds: settings.seconds } : {}),
    captions: settings.captions || "none",
    grade: settings.grade || "natural",
    ...(music === "" ? { music: "none" } : /^generated:/.test(music) ? { music: music.replace(/^generated:/, "") } : {}),
    cleanVoice: settings.voice === "clean",
    ...(settings.stylePack ? { stylePack: settings.stylePack } : {}),
  }
}

/** A Style's settings in a few words each, for its card. */
export function chipsOf(settings, genres = []) {
  const music = settings.music ?? ""
  return [
    settings.genre ? genres.find((g) => g.id === settings.genre)?.label ?? settings.genre : "Director picks the kind",
    LABELS.format[settings.format] ?? null,
    Number.isInteger(settings.seconds) ? `${settings.seconds} s` : "Any length",
    settings.captions ? `${capital(settings.captions)} captions` : "No captions",
    LABELS.grade[settings.grade ?? ""] ?? capital(settings.grade),
    music === "" ? "No music" : /^generated:/.test(music) ? `${capital(music.replace(/^generated:/, ""))} music` : "Music",
    settings.voice === "clean" ? "Clean voice" : null,
    settings.titles ? "Title cards" : null,
    settings.angles ? "Two angles" : null,
    settings.broll ? "My B-roll" : null,
  ].filter(Boolean)
}

/**
 * @param {{ api: Function, now: () => object, apply: (style: object | null) => void, applied: () => object | null, starters: object[], say: (text: string) => void }} ctx
 *   now: the Brief's controls as settings; apply: sets them (null clears the applied Style); starters: built-in setups
 */
export function createStylesSheet(ctx) {
  let data = { styles: [], genres: [] }
  let sheet = null
  const status = h("p", { class: "note m-status", role: "status", "aria-live": "polite" })
  const mine = h("ul", { class: "st-cards", "aria-label": "Your Styles" })
  const starters = h("ul", { class: "st-cards", "aria-label": "Starting points" })
  const name = h("input", { class: "field", id: "st-name", maxlength: "48", placeholder: "My reel setup", autocomplete: "off" })
  const genre = h("select", { class: "field select", id: "st-genre" })
  const asDefault = h("input", { type: "checkbox", id: "st-default" })
  const nowLine = h("div", { class: "st-chips", "aria-label": "What's set now" })

  const tell = (text) => (status.textContent = text)
  async function load() {
    data = await ctx.api("GET", "/styles")
    draw()
    return data
  }

  /** A small picture of the look: the frame's shape, its colour, a caption bar and the brand's accent. */
  function preview(settings) {
    const frame = h("div", { class: "st-frame", dataset: { format: settings.format ?? "9:16", grade: settings.grade || "natural" } }, h("span", { class: "st-subject" }), settings.captions ? h("span", { class: `st-caption ${settings.captions}` }, "Your words here") : null, settings.bar ? h("span", { class: "st-bar" }) : null)
    if (settings.accent) frame.style.setProperty("--st-accent", settings.accent)
    if (settings.ink) frame.style.setProperty("--st-ink", settings.ink)
    return h("div", { class: "st-stage" }, frame)
  }

  function card(style, { starter = false } = {}) {
    const applied = ctx.applied()?.id === style.id
    const chips = chipsOf(style.settings, data.genres)
    const ask = h("div", { class: "st-confirm", hidden: true }, h("span", {}, `Delete "${style.name}"?`), h("button", { type: "button", class: "btn small", onclick: () => remove(style) }, "Delete"), h("button", { type: "button", class: "btn small ghost", onclick: () => ((ask.hidden = true), (tools.hidden = false)) }, "Keep"))
    const tools = h(
      "div",
      { class: "st-tools" },
      starter
        ? null
        : h("button", { type: "button", class: `btn ghost m-icon small st-star${style.isDefault ? " on" : ""}`, "aria-pressed": String(!!style.isDefault), "aria-label": style.isDefault ? `${style.name} starts every project. Stop that` : `Start every project with ${style.name}`, title: style.isDefault ? "Starts every project" : "Start every project with it", onclick: () => save({ ...style, isDefault: !style.isDefault }, style.isDefault ? `${style.name} no longer starts new projects.` : `${style.name} starts every project now.`) }, icon(ICONS.star, { size: 16 })),
      starter ? null : h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Save what's set now into ${style.name}`, title: "Update it with what's set now", onclick: () => save({ ...style, settings: { ...ctx.now(), genre: style.settings.genre ?? "" } }, `${style.name} now holds what's set.`) }, icon(ICONS.pencil, { size: 16 })),
      starter ? null : h("button", { type: "button", class: "btn ghost m-icon small", "aria-label": `Delete ${style.name}`, onclick: () => ((ask.hidden = false), (tools.hidden = true)) }, icon(ICONS.trash, { size: 16 })),
    )
    return h(
      "li",
      { class: `st-card${applied ? " on" : ""}${starter ? " starter" : ""}` },
      preview(style.settings),
      h("div", { class: "st-text" }, h("h3", { class: "st-name" }, style.name, style.isDefault ? h("span", { class: "st-badge" }, "Every project") : null), h("div", { class: "st-chips" }, chips.map((c) => h("span", { class: "st-chip" }, c)))),
      h("div", { class: "st-foot" }, h("button", { type: "button", class: `btn ${applied ? "" : "primary"} st-apply`, "aria-pressed": String(applied), onclick: () => use(style) }, applied ? h("span", { class: "st-applied" }, icon(ICONS.check, { size: 16 }), "In use") : "Use this style"), tools, ask),
    )
  }

  function draw() {
    clear(mine)
    if (!data.styles.length) mine.append(h("li", { class: "m-empty" }, h("p", { class: "m-empty-title" }, "No Styles of your own yet"), h("p", { class: "note small" }, "Set the Brief the way you like it, then save it below. Star one to start every project with it.")))
    for (const style of data.styles) mine.append(card(style))
    clear(starters).append(...ctx.starters.map((style) => card(style, { starter: true })))
    clear(genre).append(h("option", { value: "" }, "Let the Director decide from the footage"), ...data.genres.map((g) => h("option", { value: g.id }, g.label)))
    const applied = ctx.applied()
    if (applied?.settings.genre) genre.value = applied.settings.genre
    clear(nowLine).append(...chipsOf({ ...ctx.now(), genre: genre.value }, data.genres).map((c) => h("span", { class: "st-chip" }, c)))
  }

  function use(style) {
    ctx.apply(style)
    tell(`Using ${style.name}. The Brief is set, and the Director plans with it.`)
    draw()
  }
  async function save(style, done) {
    try {
      data = await ctx.api("POST", "/styles", style)
      if (ctx.applied()?.id === style.id) ctx.apply(data.styles.find((s) => s.id === style.id) ?? null, { quiet: true })
      tell(done)
      draw()
      return data
    } catch (error) {
      tell(error.message)
      return null
    }
  }
  async function remove(style) {
    try {
      data = await ctx.api("DELETE", `/styles/${encodeURIComponent(style.id)}`)
      if (ctx.applied()?.id === style.id) ctx.apply(null)
      tell(`Deleted ${style.name}.`)
      draw()
    } catch (error) {
      tell(error.message)
    }
  }
  async function saveNow(event) {
    event.preventDefault()
    if (!name.value.trim()) return (tell("Give the Style a name first."), name.focus())
    const saved = await save({ name: name.value, settings: { ...ctx.now(), genre: genre.value }, isDefault: asDefault.checked }, `Saved ${name.value.trim()}${asDefault.checked ? "; it starts every project" : ""}.`)
    if (!saved) return
    const style = saved.styles.find((s) => s.id === saved.saved)
    if (style) ctx.apply(style, { quiet: true })
    name.value = ""
    asDefault.checked = false
    draw()
  }
  genre.addEventListener("change", () => clear(nowLine).append(...chipsOf({ ...ctx.now(), genre: genre.value }, data.genres).map((c) => h("span", { class: "st-chip" }, c))))

  function open() {
    sheet ??= createSheet({
      title: "Styles",
      lead: "A whole setup in one click: shape, kind of video, captions, colour, music and brand. The Director plans with the Style in use; what you say in the chat still wins.",
      className: "styles-sheet",
      body: h(
        "div",
        { class: "st-body" },
        h("section", { class: "st-section", "aria-labelledby": "st-mine" }, h("h3", { class: "r-head", id: "st-mine" }, "Your Styles"), mine),
        h(
          "form",
          { class: "st-save", onsubmit: saveNow, "aria-labelledby": "st-save-title" },
          h("div", { class: "st-save-head" }, h("span", { class: "r-kind-icon" }, icon(ICONS.star, { size: 20 })), h("div", {}, h("h3", { class: "st-save-title", id: "st-save-title" }, "Save what's set now"), h("p", { class: "note small" }, "Everything in the Brief, under one name."))),
          nowLine,
          h("div", { class: "st-save-row" }, h("label", { class: "m-field", for: "st-name" }, h("span", { class: "m-label" }, "Name"), name), h("label", { class: "m-field", for: "st-genre" }, h("span", { class: "m-label" }, "Kind of video"), genre)),
          h("div", { class: "st-save-row end" }, h("label", { class: "inline", for: "st-default" }, asDefault, " Start every project with it"), h("button", { type: "submit", class: "btn primary" }, "Save Style")),
        ),
        h("section", { class: "st-section", "aria-labelledby": "st-start" }, h("h3", { class: "r-head", id: "st-start" }, "Starting points"), starters),
      ),
      foot: h("div", { class: "m-foot-row" }, status, h("button", { type: "button", class: "btn", onclick: () => (ctx.apply(null), tell("No Style in use: the Director chooses freely again."), draw()) }, "Stop using a Style"), h("button", { type: "button", class: "btn primary", onclick: () => sheet.close() }, "Done")),
    })
    sheet.open()
    draw()
    load().catch((error) => tell(error.message))
  }

  return { open, load, close: () => sheet?.close(), styles: () => data.styles, genres: () => data.genres }
}
