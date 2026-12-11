// A sheet: the Studio's large dialog (Media, References). A modal <dialog> with a head (title, a line on what it's
// for, Close), an optional row under the head, a body that scrolls on its own and an optional foot. It eases in, Escape
// or the backdrop closes it, and focus goes back to what opened it. Text inside is only ever textContent.

import { h } from "./dom.js"

/**
 * @param {{ title: string, lead?: string, className?: string, head?: HTMLElement | null, body: HTMLElement, foot?: HTMLElement | null, onClose?: () => void }} options
 * @returns {{ el: HTMLDialogElement, open: () => void, close: () => void, readonly isOpen: boolean }}
 */
export function createSheet({ title, lead = "", className = "", head = null, body, foot = null, onClose = () => {} }) {
  let opener = null
  const titleId = `sheet-${Math.random().toString(36).slice(2, 8)}`
  const close = () => {
    if (!dialog.open) return
    dialog.classList.remove("in")
    dialog.close()
    onClose()
    opener?.focus?.()
  }
  const closeButton = h("button", { type: "button", class: "btn ghost sheet-close", "aria-label": `Close ${title}`, title: "Close (Esc)", onclick: close }, closeIcon())
  const dialog = h(
    "dialog",
    { class: `sheet ${className}`.trim(), "aria-labelledby": titleId },
    h("header", { class: "sheet-head" }, h("div", { class: "sheet-titles" }, h("h2", { class: "sheet-title", id: titleId }, title), lead ? h("p", { class: "sheet-lead" }, lead) : null), closeButton),
    head ? h("div", { class: "sheet-row" }, head) : null,
    h("div", { class: "sheet-body" }, body),
    foot ? h("footer", { class: "sheet-foot" }, foot) : null,
  )
  dialog.addEventListener("cancel", (event) => (event.preventDefault(), close()))
  // A press that starts and ends on the backdrop closes; a drag out of a field doesn't
  let downOnBackdrop = false
  dialog.addEventListener("pointerdown", (event) => (downOnBackdrop = event.target === dialog))
  dialog.addEventListener("click", (event) => event.target === dialog && downOnBackdrop && close())
  // The Studio's own keys (Space plays, J K L, Delete) stay with the sheet while it's open
  dialog.addEventListener("keydown", (event) => event.key !== "Escape" && event.stopPropagation())
  document.body.append(dialog)
  return {
    el: dialog,
    open() {
      if (dialog.open) return
      opener = document.activeElement
      dialog.showModal()
      requestAnimationFrame(() => dialog.classList.add("in"))
    },
    close,
    get isOpen() {
      return dialog.open
    },
  }
}

/** Small line icons, drawn as SVG elements (no markup strings, no style attributes: the CSP allows neither). */
const SVG = "http://www.w3.org/2000/svg"
export function icon(paths, { size = 18, label = null } = {}) {
  const svg = document.createElementNS(SVG, "svg")
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round", class: "icon" })) svg.setAttribute(key, String(value))
  if (label) svg.setAttribute("aria-label", label)
  else svg.setAttribute("aria-hidden", "true")
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path")
    path.setAttribute("d", d)
    svg.append(path)
  }
  return svg
}
export const ICONS = {
  close: ["M6 6l12 12", "M18 6L6 18"],
  upload: ["M12 16V4", "M7 9l5-5 5 5", "M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"],
  film: ["M4 5h16v14H4z", "M8 5v14", "M16 5v14", "M4 9h4", "M4 15h4", "M16 9h4", "M16 15h4"],
  photo: ["M4 5h16v14H4z", "M4 16l5-5 4 4 3-3 4 4", "M15.5 9.5h.01"],
  sound: ["M9 18V6l10-2v12", "M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3z", "M19 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z"],
  globe: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M3 12h18", "M12 3c2.5 2.7 2.5 15.3 0 18", "M12 3c-2.5 2.7-2.5 15.3 0 18"],
  attach: ["M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15 6.9"],
  up: ["M12 19V5", "M6 11l6-6 6 6"],
  down: ["M12 5v14", "M18 13l-6 6-6-6"],
  trash: ["M5 7h14", "M10 11v6", "M14 11v6", "M7 7l1 12h8l1-12", "M10 7V4h4v3"],
  spark: ["M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z", "M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z"],
  link: ["M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1", "M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"],
  play: ["M7 5l12 7-12 7z"],
  search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-4-4"],
  palette: ["M12 3a9 9 0 0 0 0 18c1.1 0 1.5-.8 1.5-1.6 0-1.3-1-1.5-1-2.6 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z", "M7.5 11.5h.01", "M10.5 7.5h.01", "M15.5 8.5h.01"],
  type: ["M5 6V4h14v2", "M12 4v16", "M9 20h6"],
  scissors: ["M6 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "M6 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "M20 4L8.1 15.9", "M14.5 14.5L20 20", "M8.1 8.1L12 12"],
  layers: ["M12 3l9 5-9 5-9-5z", "M3 13l9 5 9-5"],
  pencil: ["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"],
  star: ["M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  brain: ["M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1z", "M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"],
  grid: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  wand: ["M4 20l11-11", "M14 4v3", "M18.5 5.5l-2 2", "M20 10h-3", "M12.5 6.5l5 5"],
}
const closeIcon = () => icon(ICONS.close)
