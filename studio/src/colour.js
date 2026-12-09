// The Colour strip in Edit: the selected clip's grade by hand, and Auto colour (the Host measures
// the footage and writes a primary correction under any look). Every slider released is one
// operation (grade or fix_exposure), so Cmd+Z undoes it; nothing here touches pixels itself.

import { h } from "./dom.js"

// [key, label, min, max, step, neutral, how it's shown]
const SLIDERS = [
  ["ev", "Exposure", -2, 2, 0.05, 0, (v) => `${v > 0 ? "+" : ""}${v.toFixed(2)} EV`],
  ["gain", "Contrast", 0.6, 1.6, 0.01, 1, (v) => `${Math.round(v * 100)}%`],
  ["saturation", "Saturation", 0, 2, 0.01, 1, (v) => `${Math.round(v * 100)}%`],
  ["temperature", "Temperature", 3000, 10000, 50, 6500, (v) => `${Math.round(v)} K`],
  ["vibrance", "Vibrance", -1, 1, 0.05, 0, (v) => v.toFixed(2)],
  ["vignette", "Vignette", 0, 1, 0.05, 0, (v) => `${Math.round(v * 100)}%`],
]
const NEUTRAL = Object.fromEntries(SLIDERS.map(([key, , , , , neutral]) => [key, neutral]))

/** The operations that set one slider of a clip's grade */
export const sliderOps = (clip, key, value) => (key === "ev" ? [{ op: "fix_exposure", clip, ev: value }] : [{ op: "grade", clip, [key]: value }])

/** Everything back to neutral: the look's values, the exposure and the correction */
export const resetOps = (clip) => [{ op: "grade", clip, gamma: 1, saturation: 1, gain: 1, temperature: 6500, vibrance: 0, vignette: 0 }, { op: "fix_exposure", clip, ev: 0 }, { op: "auto_correct", clip, clear: true }]

/** In words, what Auto colour did to a clip: its correction's values */
export function correctionText(correct) {
  if (!correct) return "No correction."
  const parts = []
  if (correct.ev) parts.push(`exposure ${correct.ev > 0 ? "+" : ""}${correct.ev.toFixed(2)} EV`)
  if (correct.temperature) parts.push(`white balance ${correct.temperature} K`)
  if (correct.saturation) parts.push(`colour ${Math.round(correct.saturation * 100)}%`)
  if (correct.gain) parts.push(`contrast ${Math.round(correct.gain * 100)}%`)
  return parts.length ? `Corrected: ${parts.join(", ")}.` : "No correction."
}

/**
 * @param {{ change: (ops: object[]) => Promise<void>, auto: (body: { clip?: string, clear?: boolean }) => Promise<void>, gradeOf: (clip: string) => object | null }} options
 */
export function createColourPanel({ change, auto, gradeOf }) {
  let clip = null
  const status = h("p", { class: "note colour-status", role: "status" }, "Select a clip on the timeline to adjust its colour.")
  const rows = SLIDERS.map(([key, label, min, max, step, , show]) => {
    const value = h("output", { class: "colour-value" })
    const input = h("input", { type: "range", id: `colour-${key}`, min: String(min), max: String(max), step: String(step), disabled: true })
    input.addEventListener("input", () => (value.textContent = show(Number(input.value))))
    input.addEventListener("change", () => clip && change(sliderOps(clip, key, Number(input.value))))
    // Double-click a slider: back to neutral
    input.addEventListener("dblclick", () => {
      if (!clip) return
      input.value = String(NEUTRAL[key])
      value.textContent = show(NEUTRAL[key])
      change(sliderOps(clip, key, NEUTRAL[key]))
    })
    return { key, input, value, show, el: h("label", { class: "colour-row", for: `colour-${key}` }, h("span", { class: "label-mono" }, label), input, value) }
  })
  const busy = (button, run) => async () => {
    button.disabled = true
    const was = button.textContent
    button.textContent = "Measuring…"
    try {
      await run()
    } finally {
      button.textContent = was
      button.disabled = false
    }
  }
  const autoClip = h("button", { type: "button", class: "btn", disabled: true }, "Auto colour this clip")
  autoClip.onclick = busy(autoClip, () => auto({ clip }))
  const autoAll = h("button", { type: "button", class: "btn primary" }, "Auto colour every clip")
  autoAll.onclick = busy(autoAll, () => auto({}))
  const reset = h("button", { type: "button", class: "btn", disabled: true, onclick: () => clip && change(resetOps(clip)) }, "Reset colour")
  const el = h("section", { class: "colour-strip", "aria-label": "Colour" }, h("div", { class: "colour-head" }, h("h2", {}, "Colour"), status), h("div", { class: "colour-sliders" }, ...rows.map((r) => r.el)), h("div", { class: "row tight" }, autoAll, autoClip, reset))

  /** Shows a clip's grade (null: nothing selected) */
  function select(next) {
    clip = next
    const grade = next ? gradeOf(next) : null
    for (const r of rows) {
      const v = grade?.[r.key] ?? NEUTRAL[r.key]
      r.input.value = String(v)
      r.input.disabled = !next
      r.value.textContent = next ? r.show(v) : ""
    }
    autoClip.disabled = reset.disabled = !next
    status.textContent = next ? `Clip ${next}. ${correctionText(grade?.correct)}` : "Select a clip on the timeline to adjust its colour."
  }
  select(null)
  return { el, select, get clip() { return clip } }
}
