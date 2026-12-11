// The Tools dock (owner's brief 2026-12-11, step 6): every tool the Studio has, in one window, each with what it does,
// where it lives and how to reach it, so nothing built is hidden. A tool that's off says why instead of vanishing.
// Type what you want to do and the list narrows; Enter opens the first match. Recent tools come first. The examples
// only fill the Director's box: nothing is sent from here. Only with editing.assembly on.

import { clear, h } from "./dom.js"
import { createSheet, icon, ICONS } from "./sheet.js"

export const TOOL_GROUPS = [
  ["bring", "Bring in and place"],
  ["director", "Tell the Director"],
  ["screen", "On screen"],
  ["picture", "Picture and sound"],
  ["finish", "Finish and share"],
]
const RECENT_MAX = 4
// The key that opens the dock, as this computer writes it
const MOD_K = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"

const tokens = (text) => String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/**
 * The tools a query asks for: every word of it starts a word of the tool's name, what it does or its other words.
 * A match in the name ranks first; otherwise the dock's own order is kept.
 * @param {{ name: string, what: string, words?: string }[]} tools
 */
export function matchTools(tools, query) {
  const asked = tokens(query)
  if (!asked.length) return tools
  const scored = []
  tools.forEach((tool, i) => {
    const name = tokens(tool.name)
    const all = [...name, ...tokens(tool.what), ...tokens(tool.words ?? "")]
    if (!asked.every((word) => all.some((t) => t.startsWith(word)))) return
    scored.push({ tool, i, inName: asked.filter((word) => name.some((t) => t.startsWith(word))).length })
  })
  return scored.sort((a, b) => b.inName - a.inName || a.i - b.i).map((s) => s.tool)
}

/** The recent list with one more at the front, no repeats, at most four. */
export const withRecent = (recent, id) => [id, ...recent.filter((x) => x !== id)].slice(0, RECENT_MAX)

/**
 * @param {{
 *   tools: { id: string, group: string, name: string, what: string, where: string, icon: string, keys?: string, words?: string, off?: string, open: () => void }[],
 *   examples: string[], ask: (text: string) => void, recent: () => string[], remember: (ids: string[]) => void,
 * }} ctx
 */
export function createToolsDock(ctx) {
  const note = h("p", { class: "m-status", role: "status", "aria-live": "polite" })
  const find = h("input", { type: "search", class: "field tl-find-input", placeholder: "What do you want to do?", "aria-label": "Find a tool", autocomplete: "off" })
  const list = h("div", { class: "tl-list" })

  function use(tool) {
    if (tool.off) return (note.textContent = `${tool.name} is off: ${tool.off}`)
    ctx.remember(withRecent(ctx.recent(), tool.id))
    sheet.close()
    tool.open()
  }
  const card = (tool) =>
    h(
      "button",
      { type: "button", class: `tl-card${tool.off ? " off" : ""}`, dataset: { group: tool.group }, "aria-disabled": tool.off ? "true" : null, onclick: () => use(tool) },
      h("span", { class: "tl-icon", "aria-hidden": "true" }, icon(ICONS[tool.icon] ?? ICONS.spark, { size: 20 })),
      h("span", { class: "tl-text" }, h("span", { class: "tl-name" }, tool.name), h("span", { class: "tl-what" }, tool.off ? `Off: ${tool.off}` : tool.what)),
      h("span", { class: "tl-where label-mono" }, tool.where, tool.keys ? h("kbd", {}, tool.keys) : null),
    )

  function draw() {
    const query = find.value.trim()
    const shown = matchTools(ctx.tools, query)
    clear(list)
    if (!shown.length) {
      list.append(
        h(
          "div",
          { class: "m-empty tl-none" },
          h("p", { class: "m-empty-title" }, `No tool is called "${query}"`),
          h("p", { class: "note small" }, "The Director may still do it: ask in your own words."),
          h("button", { type: "button", class: "btn primary", onclick: () => (sheet.close(), ctx.ask(query)) }, icon(ICONS.spark, { size: 16 }), h("span", {}, "Ask the Director")),
        ),
      )
      return
    }
    if (query) {
      list.append(h("section", { class: "tl-group" }, h("h3", { class: "tl-head" }, `${shown.length} tool${shown.length === 1 ? "" : "s"} for "${query}"`), h("div", { class: "tl-grid" }, shown.map(card))))
      return
    }
    const recent = ctx.recent().map((id) => ctx.tools.find((t) => t.id === id && !t.off)).filter(Boolean)
    if (recent.length) list.append(h("section", { class: "tl-group" }, h("h3", { class: "tl-head" }, "Used lately"), h("div", { class: "tl-recent" }, recent.map((tool) => h("button", { type: "button", class: "tl-chip", onclick: () => use(tool) }, icon(ICONS[tool.icon] ?? ICONS.spark, { size: 15 }), h("span", {}, tool.name))))))
    for (const [key, label] of TOOL_GROUPS) {
      const here = shown.filter((t) => t.group === key)
      if (here.length) list.append(h("section", { class: "tl-group" }, h("h3", { class: "tl-head" }, label), h("div", { class: "tl-grid" }, here.map(card))))
    }
    if (ctx.examples.length)
      list.append(
        h(
          "section",
          { class: "tl-group tl-ask" },
          h("h3", { class: "tl-head" }, "Or just say it"),
          h("p", { class: "note small" }, "The Director does most of this from a sentence. These fill its box; you send them."),
          h("div", { class: "tl-recent" }, ctx.examples.map((text) => h("button", { type: "button", class: "tl-chip ask", onclick: () => (sheet.close(), ctx.ask(text)) }, icon(ICONS.spark, { size: 15 }), h("span", {}, text)))),
        ),
      )
  }
  find.addEventListener("input", draw)
  find.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    const first = matchTools(ctx.tools, find.value).find((t) => !t.off)
    if (first) use(first)
    else if (find.value.trim()) (sheet.close(), ctx.ask(find.value.trim()))
  })

  const sheet = createSheet({
    title: "Tools",
    lead: "Everything the Studio can do, in one place. Type what you want to do (\"trim\", \"chart\", \"export\"), or pick a tool.",
    className: "tools-sheet",
    head: h("label", { class: "m-find tl-find" }, icon(ICONS.search, { size: 16 }), find, h("kbd", { class: "tl-hint", "aria-hidden": "true" }, MOD_K)),
    body: list,
    foot: h("div", { class: "m-foot-row" }, note, h("button", { type: "button", class: "btn", onclick: () => sheet.close() }, "Done")),
  })

  return {
    open() {
      find.value = ""
      note.textContent = ""
      draw()
      sheet.open()
      find.focus()
    },
    close: () => sheet.close(),
    get isOpen() {
      return sheet.isOpen
    },
  }
}
