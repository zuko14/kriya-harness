// The transcript (L2 words, L5 flags): one button per word. A click seeks to the
// word's first frame; Shift+click selects a run, and Delete cuts it from the edit.
// Double-click (or F2) fixes a word the recogniser misheard: Enter keeps it, Escape doesn't.
// With a run selected, F2, a double-click inside it or editSelection() fixes the run as one line of text.
// Fillers, stutters and takes that lost are struck through, never hidden: the
// person sees what Kriya would cut. Words are untrusted text: only ever textContent.

import { clear, h } from "./dom.js"

const STRUCK = new Set(["filler", "stutter", "restart"])
const MAX_WORD = 60 // the Host's cleanWord keeps this much of a word

/**
 * A run of words as typed again, as one fix per word that changed. Old and new line up by spelling (a longest common
 * run, case and punctuation aside), so a word typed as it was stays untouched. In a changed stretch each old word takes
 * one new word and the last takes the rest; words typed between two kept ones join the word before. Every word keeps
 * its own time, so a stretch can't lose words: that is refused with a reason, never guessed.
 * @param {{ id: string, text: string }[]} words the run, in order
 * @returns {{ fixes: { word: string, text: string }[] } | { error: string }}
 */
export function planFixes(words, typed) {
  const next = String(typed).trim().split(/\s+/).filter(Boolean)
  if (!next.length) return { error: "Type the words as they should read. To take words out of the video, select them and press Delete." }
  const key = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
  const a = words.map((w) => key(w.text))
  const b = next.map(key)
  // Longest common subsequence, then walk it into kept words and changed stretches
  const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] && a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const texts = words.map((w) => w.text)
  const changed = new Set()
  const put = (i, text) => {
    texts[i] = text
    changed.add(i)
  }
  let i = 0
  let j = 0
  const stretch = (i0, i1, j0, j1) => {
    const olds = i1 - i0
    const news = next.slice(j0, j1)
    if (!olds && !news.length) return null
    if (!olds) {
      // Typed between two kept words: it joins the word before, or the first word when there's none
      if (i0 > 0) put(i0 - 1, `${texts[i0 - 1]} ${news.join(" ")}`)
      else put(0, `${news.join(" ")} ${texts[0]}`)
      return null
    }
    const was = words.slice(i0, i1).map((w) => w.text).join(" ")
    if (news.length < olds) return `Each word keeps its own time, so "${was}" needs ${olds} words. Type one for each, or select fewer words.`
    for (let k = 0; k < olds; k++) put(i0 + k, k < olds - 1 ? news[k] : news.slice(k).join(" "))
    return null
  }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] && a[i] === b[j]) {
      if (next[j] !== words[i].text) put(i, next[j]) // the same word with its case or punctuation fixed
      i++
      j++
      continue
    }
    const i0 = i
    const j0 = j
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] && a[i] === b[j] && L[i][j] === L[i + 1][j + 1] + 1) break
      if (j >= b.length || (i < a.length && L[i + 1][j] >= L[i][j + 1])) i++
      else j++
    }
    const error = stretch(i0, i, j0, j)
    if (error) return { error }
  }
  const fixes = [...changed].sort((x, y) => x - y).filter((k) => texts[k] !== words[k].text).map((k) => ({ word: words[k].id, text: texts[k] }))
  const long = fixes.find((fix) => fix.text.length > MAX_WORD)
  if (long) return { error: `"${long.text.slice(0, 24)}…" is too long for one word's time. Select more words for it.` }
  return { fixes }
}

/**
 * @param {{ root: HTMLElement, onSeek: (word: object) => void, onCut: (first: object, last: object) => void, onFix?: (word: object, text: string) => Promise<void> }} options
 */
export function createTranscript({ root, onSeek, onCut, onFix = async () => {}, onFixMany = null }) {
  let words = []
  let byId = new Map()
  let anchor = null
  let selected = []
  let current = null

  const mark = () => {
    for (const el of root.querySelectorAll(".word[aria-pressed='true']")) el.setAttribute("aria-pressed", "false")
    for (const id of selected) root.querySelector(`[data-word="${CSS.escape(id)}"]`)?.setAttribute("aria-pressed", "true")
  }

  root.addEventListener("click", (event) => {
    const el = event.target.closest(".word")
    if (!el) return
    const word = byId.get(el.dataset.word)
    if (event.shiftKey && anchor) {
      const [a, b] = [words.indexOf(anchor), words.indexOf(word)].sort((x, y) => x - y)
      selected = words.slice(a, b + 1).filter((w) => w.asset === word.asset).map((w) => w.id)
    } else {
      anchor = word
      selected = [word.id]
      onSeek(word)
    }
    mark()
  })

  /** A run of words as one field: Enter keeps what's typed (planFixes), Escape puts the words back. */
  function fixRun(ids) {
    const run = ids.map((wid) => byId.get(wid)).filter(Boolean)
    const els = run.map((w) => root.querySelector(`[data-word="${CSS.escape(w.id)}"]`)).filter(Boolean)
    if (!els.length) return
    const text = run.map((w) => w.text).join(" ")
    const input = h("input", { class: "word-edit run", value: text, size: String(Math.min(60, Math.max(8, text.length + 4))), maxlength: String(MAX_WORD * run.length), "aria-label": `Fix "${text}". Enter keeps it, Escape doesn't.`, "aria-describedby": "word-edit-why" })
    const why = h("span", { class: "word-edit-why", id: "word-edit-why", role: "alert" })
    els[0].before(input, why)
    for (const el of els) el.hidden = true
    input.focus()
    input.select()
    let done = false
    const restore = () => {
      input.remove()
      why.remove()
      for (const el of els) el.hidden = false
    }
    const finish = async (keep) => {
      if (done) return
      if (!keep || input.value.trim() === text) {
        done = true
        restore()
        return els[0].focus()
      }
      const plan = planFixes(run, input.value)
      if (plan.error) {
        why.textContent = plan.error
        input.setAttribute("aria-invalid", "true")
        return input.focus()
      }
      done = true
      restore()
      if (!plan.fixes.length) return els[0].focus()
      if (onFixMany) return onFixMany(plan.fixes.map((f) => ({ word: byId.get(f.word), text: f.text })))
      for (const f of plan.fixes) await onFix(byId.get(f.word), f.text)
    }
    input.addEventListener("keydown", (event) => {
      event.stopPropagation()
      if (event.key === "Enter") (event.preventDefault(), finish(true))
      else if (event.key === "Escape") (event.preventDefault(), finish(false))
    })
    // Leaving the field keeps it only if it's right; otherwise the words come back as they were
    input.addEventListener("blur", () => setTimeout(() => !done && (planFixes(run, input.value).error ? finish(false) : finish(true)), 0))
  }

  /** Swaps a word for a field with its text; the word comes back on Enter, Escape or leaving it. */
  function fix(el) {
    const word = byId.get(el.dataset.word)
    if (!word) return
    // Inside a selected run: the whole run is fixed as one line
    if (onFixMany && selected.length > 1 && selected.includes(word.id)) return fixRun(selected)
    const input = h("input", { class: "word-edit", value: word.text, size: String(Math.max(4, word.text.length + 2)), maxlength: "60", "aria-label": `Fix the word "${word.text}"` })
    el.replaceWith(input)
    input.focus()
    input.select()
    let done = false
    const finish = async (keep) => {
      if (done) return
      done = true
      const text = input.value.trim()
      input.replaceWith(el)
      if (keep && text && text !== word.text) await onFix(word, text)
      else el.focus()
    }
    input.addEventListener("keydown", (event) => {
      event.stopPropagation()
      if (event.key === "Enter") (event.preventDefault(), finish(true))
      else if (event.key === "Escape") (event.preventDefault(), finish(false))
    })
    input.addEventListener("blur", () => finish(true))
  }

  root.addEventListener("dblclick", (event) => {
    const el = event.target.closest(".word")
    if (el) fix(el)
  })

  root.addEventListener("keydown", (event) => {
    if (event.key === "F2" && event.target.closest(".word")) {
      event.preventDefault()
      event.stopPropagation()
      return fix(event.target.closest(".word"))
    }
    if ((event.key === "Backspace" || event.key === "Delete") && selected.length) {
      event.preventDefault()
      event.stopPropagation()
      onCut(byId.get(selected[0]), byId.get(selected.at(-1)))
    }
  })

  return {
    /** @param {{ words: object[], sentences: object[], takes: object[] }} index from GET /projects/{id}/index */
    load({ words: list = [], sentences = [], takes = [] }) {
      words = list
      byId = new Map(list.map((w) => [w.id, w]))
      selected = selected.filter((id) => byId.has(id))
      const best = new Map(takes.map((t) => [t.sentence, t]))
      clear(root)
      if (!list.length) {
        root.append(h("p", { class: "note" }, "No transcript yet. Index a clip in the bin to read its words."))
        return
      }
      // Without L5 there are words and no sentences: one line per asset
      const lines = sentences.length ? sentences : [...new Set(list.map((w) => w.asset))].map((asset) => {
        const own = list.filter((w) => w.asset === asset)
        return { id: null, asset, firstWord: own[0].id, lastWord: own.at(-1).id, score: 1 }
      })
      for (const s of lines) {
        const take = best.get(s.id)
        const lost = (take && take.rank > 1) || s.score === 0
        const first = Number(s.firstWord.split(":w")[1])
        const last = Number(s.lastWord.split(":w")[1])
        const line = h("p", { class: `sentence${lost ? " lost" : ""}`, dataset: s.id ? { sentence: s.id } : {} })
        if (take) line.append(h("span", { class: "tag" }, take.rank === 1 ? "best take" : `take ${take.rank}`))
        for (let n = first; n <= last; n++) {
          const word = byId.get(`${s.asset}:w${n}`)
          if (!word) continue
          const struck = lost || word.flags.some((flag) => STRUCK.has(flag))
          const label = struck ? `${word.text} (${lost ? "retake" : word.flags.filter((f) => STRUCK.has(f)).join(", ")})` : null
          const fixed = typeof word.heard === "string"
          const el = h("button", { type: "button", class: `word${struck ? " struck" : ""}${!fixed && word.flags.includes("low_confidence") ? " unsure" : ""}${fixed ? " fixed" : ""}`, "aria-pressed": "false", "aria-label": label ?? (fixed ? `${word.text} (fixed; heard as ${word.heard})` : null), title: fixed ? `Heard as "${word.heard}". Double-click to change.` : "Double-click to fix this word", dataset: { word: word.id } })
          el.textContent = word.text
          line.append(el, " ")
        }
        root.append(line)
      }
      mark()
    },
    /** Highlights the word playing now; null when the playhead isn't on one. */
    playing(id) {
      if (id === current) return
      root.querySelector(".word.now")?.classList.remove("now")
      current = id
      if (id) root.querySelector(`[data-word="${CSS.escape(id)}"]`)?.classList.add("now")
    },
    words: () => words,
    /** Fixes the selected run (or the word playing) as one line of text; false when nothing is chosen. */
    editSelection() {
      const ids = selected.length ? selected : current ? [current] : []
      if (!ids.length) return false
      if (ids.length === 1) fix(root.querySelector(`[data-word="${CSS.escape(ids[0])}"]`))
      else fixRun(ids)
      return true
    },
    /** The selected run as [first id, last id], or null: what "this" means in a request. */
    selection: () => (selected.length ? [selected[0], selected.at(-1)] : null),
    clear() {
      selected = []
      anchor = null
      mark()
    },
  }
}
