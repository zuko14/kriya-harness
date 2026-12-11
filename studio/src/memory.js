// What the Director remembers (owner's brief 2026-12-11, behind editing.assembly): everything it works from, in one
// place, each with the person's own way to change it. Rules learned across projects come from the taste ledger and
// change only when the person says so (track E rule 13); the rest is this project as it stands. Nothing here is
// written by a model.

import { clear, h } from "./dom.js"
import { createSheet, icon, ICONS } from "./sheet.js"

const ROLE_WORDS = { aroll: "talking", broll: "B-roll", screen: "screen", music: "music", voiceover: "voice-over", sfx: "sound effect", ambience: "ambience", logo: "logo" }

/** This project's facts as lines, from its assets, storyboard and words (pure, for tests). */
export function projectFacts({ assets = [], parts = [], words = [] }) {
  const named = (id) => assets.find((a) => a.id === id)?.path?.split(/[\\/]/).at(-1) ?? id
  const roles = assets.filter((a) => a.role && ROLE_WORDS[a.role]).map((a) => `${named(a.id)} is ${ROLE_WORDS[a.role]}`)
  const order = parts.filter((p) => p.use !== "over" && p.use !== "sound")
  const placed = [
    order.length ? `${order.length} part${order.length === 1 ? "" : "s"} in the film's order: ${order.map((p) => named(p.asset)).join(", ")}` : null,
    ...parts.filter((p) => p.use === "over").map((p) => `${named(p.asset)} over ${named(parts.find((q) => q.id === p.at?.part)?.asset)}${p.at?.word ? ` on "${words.find((w) => w.id === p.at.word)?.text ?? "a word"}"` : p.at?.where ? ` at the ${p.at.where}` : ""}`),
    ...parts.filter((p) => p.use === "sound").map((p) => `${named(p.asset)} under the whole film`),
  ].filter(Boolean)
  const fixed = words.filter((w) => typeof w.heard === "string").map((w) => `"${w.heard}" is "${w.text}"`)
  return { roles, placed, fixed }
}

/**
 * @param {{ api: Function, facts: () => object, style: () => ({ name: string, chips: string[] } | null), references: () => string[], open: { styles: Function, media: Function, references: Function, transcript: Function } }} ctx
 */
export function createMemorySheet(ctx) {
  let sheet = null
  const body = h("div", { class: "mem-body" })
  const status = h("p", { class: "note m-status", role: "status", "aria-live": "polite" })

  const block = (title, iconPaths, lines, empty, action) =>
    h(
      "section",
      { class: "mem-block", "aria-label": title },
      h("div", { class: "mem-head" }, h("span", { class: "r-kind-icon" }, icon(iconPaths, { size: 20 })), h("h3", { class: "mem-title" }, title), action ? h("button", { type: "button", class: "btn small", onclick: action.run }, action.label) : null),
      lines.length ? h("ul", { class: "mem-lines" }, lines.map((line) => (line instanceof Node ? line : h("li", {}, line)))) : h("p", { class: "note small mem-empty" }, empty),
    )

  async function draw() {
    let taste = { proposed: [], confirmed: [] }
    try {
      taste = await ctx.api("GET", "/taste")
    } catch (error) {
      status.textContent = error.message
    }
    const act = (key, action, done) => async () => {
      try {
        await ctx.api("POST", `/taste/${encodeURIComponent(key)}/${action}`)
        status.textContent = done
        draw()
      } catch (error) {
        status.textContent = error.message
      }
    }
    const rules = [
      ...taste.proposed.map((rule) => h("li", { class: "mem-rule ask" }, h("span", {}, rule.sentence), h("span", { class: "mem-actions" }, h("button", { type: "button", class: "btn small primary", onclick: act(rule.key, "confirm", `From now on: ${rule.shown}.`) }, "Use it"), h("button", { type: "button", class: "btn small", onclick: act(rule.key, "dismiss", "Not used, and not asked again.") }, "No")))),
      ...taste.confirmed.map((rule) => h("li", { class: "mem-rule" }, h("span", {}, icon(ICONS.check, { size: 15 }), ` ${rule.shown}`), h("button", { type: "button", class: "btn small ghost", "aria-label": `Forget ${rule.shown}`, onclick: act(rule.key, "remove", `Forgot ${rule.shown}.`) }, "Forget"))),
    ]
    const facts = projectFacts(ctx.facts())
    const style = ctx.style()
    const refs = ctx.references()
    clear(body).append(
      h("div", { class: "mem-grid" },
        block("Your rules", ICONS.brain, rules, "None yet. When you make the same choice in two projects, Kriya asks here before using it everywhere.", null),
        block("Style in use", ICONS.star, style ? [h("li", { class: "mem-style" }, h("strong", {}, style.name), h("span", { class: "st-chips" }, style.chips.map((c) => h("span", { class: "st-chip" }, c))))] : [], "None: the Director picks the look from the footage.", { label: style ? "Change" : "Choose", run: () => (sheet.close(), ctx.open.styles()) }),
        block("The film you placed", ICONS.layers, facts.placed, "Nothing placed yet: the Director orders the film.", { label: "Media", run: () => (sheet.close(), ctx.open.media()) }),
        block("What each file is", ICONS.film, facts.roles, "No labels yet: the Director reads each file itself.", { label: "Media", run: () => (sheet.close(), ctx.open.media()) }),
        block("References in use", ICONS.spark, refs, "None in use.", { label: "References", run: () => (sheet.close(), ctx.open.references()) }),
        block("Words you corrected", ICONS.pencil, facts.fixed, "None. Captions use the words as heard.", { label: "Transcript", run: () => (sheet.close(), ctx.open.transcript()) }),
      ),
    )
  }

  function open() {
    sheet ??= createSheet({
      title: "What the Director remembers",
      lead: "Everything it works from, kept on this computer. Change any of it here; nothing changes without you.",
      className: "memory-sheet",
      body,
      foot: h("div", { class: "m-foot-row" }, status, h("button", { type: "button", class: "btn primary", onclick: () => sheet.close() }, "Done")),
    })
    sheet.open()
    draw()
  }
  return { open, close: () => sheet?.close() }
}
