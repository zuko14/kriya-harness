// Inline widgets, browser half (Harness 3.1, switch inline-ui; Kriya-Tavi REAUDIT HXR-70). DSH's keyed
// `tool.call.toolview` slot draws render_widget's card: the title, the summary (the accessible text), the
// widget in an <iframe sandbox="allow-scripts" referrerpolicy="no-referrer"> whose srcdoc came from code
// and starts with Kriya's CSP, Expand / Collapse and Copy data. The frame is an opaque origin: no
// allow-same-origin, top navigation, forms, popups or modals. The only message read from it is its height,
// from that exact frame, a finite number clamped to 80–720 px. Kriya's theme reaches it as CSS variables
// written into its own document. Harness 4.0 H4-20: the files Kriya saved from a connector show under the
// turn's answer, each in a frame with no script at all (sandbox=""), from bytes Kriya checked. Harness 4.x F4-05: so do
// the turn's widgets, at most three, because DSH folds a finished turn's steps away; their rows then have the title. Off unless KRIYA_INLINE_UI=on (the row is disabled).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-inline-ui",
  factory: (require) => {
    const React = require("react")
    const { useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-inline-ui"
    const TOOL = "render_widget"
    const SANDBOX = "allow-scripts"
    const HEIGHT = { min: 80, max: 720 }
    const CSP_PREFIX = '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\';'

    const CSS = `
.kh-wg { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; margin: 6px 0; overflow: hidden; max-width: 100%; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-wg-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 6px 8px 6px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-wg-title { flex: 1 1 160px; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.kh-wg-btn { min-width: 44px; min-height: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.kh-wg-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-wg-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-wg-sum { margin: 0; padding: 6px 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.kh-wg-frame { display: block; width: 100%; border: 0; background: transparent; transition: height .15s ease; }
.kh-md-item { margin: 0; padding: 8px 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
.kh-md-item figcaption { padding-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.kh-md-frame { display: block; width: 100%; max-height: 420px; border: 0; border-radius: 8px; background: transparent; }
.kh-wg-note { padding: 8px 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-wg-err { padding: 8px 12px; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary)); font-size: 12px; overflow-wrap: anywhere; }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    const clamp = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.min(HEIGHT.max, Math.max(HEIGHT.min, Math.round(v))) : null)

    // The page's theme as the widget's own variables: computed here, written into its document, nothing shared
    function themed(srcdoc, root) {
      const style = getComputedStyle(root ?? document.documentElement)
      const pick = (name, fallback) => (style.getPropertyValue(name) || "").trim() || fallback
      const dark = (() => {
        const bg = pick("--dsw-alias-bg-layer-0", "")
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(document.body).backgroundColor)
        // A fully transparent body (rgba(0, 0, 0, 0)) says nothing about the theme: the token decides
        if (m && !(m[4] !== undefined && Number(m[4]) === 0)) return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 < 128
        return /^#(0|1|2)/.test(bg)
      })()
      const vars = {
        "--kw-fg": pick("--dsw-alias-label-primary", dark ? "#e6edf3" : "#1f2328"),
        "--kw-muted": pick("--dsw-alias-label-secondary", dark ? "#9da7b3" : "#57606a"),
        "--kw-border": pick("--dsw-alias-border-l2", dark ? "#30363d" : "#d0d7de"),
        "--kw-accent": pick("--dsw-alias-link", dark ? "#8ea2ff" : "#3b5bdb"),
        "--kw-bg": "transparent",
      }
      // Only plain colour values pass: nothing that could close the style element or load anything
      const safe = Object.entries(vars).filter(([, v]) => /^[#a-z0-9(),.%\s-]{1,64}$/i.test(v) && !/url|expression|import/i.test(v))
      const theme = `<style>:root{${safe.map(([k, v]) => `${k}:${v}`).join(";")};color-scheme:${dark ? "dark" : "light"}}</style>`
      // After the CSP meta (which must stay first), before everything else
      return srcdoc.replace("</head>", `${theme}</head>`)
    }

    // The page's light/dark switch: DSH's body attribute and the system scheme. A frame keeps the theme it was
    // made with otherwise, and a light frame on a dark page gets the browser's opaque white backdrop
    function useThemeKey() {
      const [key, setKey] = useState(0)
      useEffect(() => {
        const bump = () => setKey((k) => k + 1)
        const media = globalThis.matchMedia?.("(prefers-color-scheme: dark)")
        media?.addEventListener?.("change", bump)
        const observer = typeof MutationObserver === "function" ? new MutationObserver(bump) : null
        for (const el of [document.documentElement, document.body]) if (el) observer?.observe(el, { attributes: true, attributeFilter: ["data-ds-dark-theme"] })
        return () => {
          media?.removeEventListener?.("change", bump)
          observer?.disconnect()
        }
      }, [])
      return key
    }

    function Widget({ meta }) {
      const frame = useRef(null)
      const [height, setHeight] = useState(HEIGHT.min)
      const [open, setOpen] = useState(true)
      const [note, setNote] = useState(null)
      const themeKey = useThemeKey()
      // Same theme, same string: the frame only reloads when the theme really changed
      const srcdoc = useMemo(() => themed(meta.srcdoc), [meta.srcdoc, themeKey])
      useEffect(() => {
        const onMessage = (event) => {
          // That exact frame, that exact message shape, a finite height; anything else is ignored
          if (!frame.current || event.source !== frame.current.contentWindow) return
          const data = event.data
          if (!data || typeof data !== "object" || data.kriyaWidget !== "height") return
          const next = clamp(data.height)
          if (next !== null) setHeight(next)
        }
        window.addEventListener("message", onMessage)
        return () => window.removeEventListener("message", onMessage)
      }, [])
      const copy = () => navigator.clipboard?.writeText(meta.copy).then(() => setNote("Copied the widget's data.")).catch(() => setNote("Couldn't copy; select the summary instead."))
      return h(
        "div",
        { className: "kh-wg", "data-kriya-widget": meta.kind },
        h(
          "div",
          { className: "kh-wg-head" },
          h("span", { className: "kh-wg-title" }, meta.title),
          h("button", { type: "button", className: "kh-wg-btn", "aria-expanded": String(open), onClick: () => setOpen((o) => !o) }, open ? "Collapse" : "Expand"),
          h("button", { type: "button", className: "kh-wg-btn", onClick: copy }, "Copy data")
        ),
        h("p", { className: "kh-wg-sum" }, meta.summary),
        h("iframe", { ref: frame, className: "kh-wg-frame", title: `${meta.title} (interactive widget)`, sandbox: SANDBOX, referrerPolicy: "no-referrer", srcDoc: srcdoc, hidden: !open, style: open ? { height: `${height}px` } : { display: "none" } }),
        note ? h("div", { className: "kh-wg-note", role: "status" }, note) : null
      )
    }

    /** What a result's widget shows: only a document Kriya's code built (the exact CSP prefix, a string, within the size cap) */
    const widgetOf = (block) => {
      const meta = block?.isError ? undefined : block?.meta
      return meta && meta.kriyaWidget === 1 && typeof meta.srcdoc === "string" && meta.srcdoc.startsWith(CSP_PREFIX) && meta.srcdoc.length <= 256 * 1024 && typeof meta.title === "string" && typeof meta.summary === "string" ? meta : undefined
    }

    // The calls whose widget stands under an answer now, by how many tails draw it (two windows may show one chat)
    const below = new Map()
    const rows = new Set()
    const place = (callId, by) => {
      const n = (below.get(callId) ?? 0) + by
      if (n > 0) below.set(callId, n)
      else below.delete(callId)
      for (const row of rows) row()
    }

    /** The toolview: a widget once the result is in, a quiet line before, the error if the check refused it */
    function WidgetCall(props) {
      const [, again] = useState(0)
      useEffect(() => {
        const row = () => again((n) => n + 1)
        rows.add(row)
        // The tail may have come between this row's drawing and now
        row()
        return () => void rows.delete(row)
      }, [])
      if (props.phase !== "result") return h("div", { className: "kh-wg" }, h("div", { className: "kh-wg-note" }, "Preparing a widget…"))
      const block = props.block
      if (block?.isError) return h("div", { className: "kh-wg" }, h("div", { className: "kh-wg-err", role: "alert" }, `Widget refused: ${(block.content ?? []).filter((c) => c?.type === "text").map((c) => c.text).join(" ").slice(0, 400)}`))
      const meta = widgetOf(block)
      if (!meta) return h("div", { className: "kh-wg" }, h("div", { className: "kh-wg-note" }, (block?.content ?? []).filter((c) => c?.type === "text").map((c) => c.text).join(" ") || "A widget that can't be shown here."))
      if (below.has(props.callId ?? block.callId)) return h("div", { className: "kh-wg" }, h("div", { className: "kh-wg-note" }, meta.title))
      return h(Widget, { meta })
    }

    const MEDIA_API = "api/kriya.media"
    const MEDIA_CSP = "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'"

    /** One saved file as a document of its own: no script, no network. Undefined when it isn't plainly a file Kriya checked */
    function mediaDoc(file) {
      if (!file || typeof file.data !== "string" || !/^(?:image|video|audio)\/[a-z0-9]+$/.test(file.type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.data)) return undefined
      const src = `data:${file.type};base64,${file.data}`
      const body = file.group === "image" ? `<img alt="" src="${src}">` : file.group === "video" ? `<video controls playsinline preload="metadata" src="${src}"></video>` : `<audio controls preload="metadata" src="${src}"></audio>`
      return `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${MEDIA_CSP}"><style>html,body{margin:0;height:100%;overflow:hidden}img,video{width:100%;height:100%;object-fit:contain;display:block}audio{width:100%}</style></head><body>${body}</body></html>`
    }

    function MediaFile({ name }) {
      const [file, setFile] = useState(null)
      useEffect(() => {
        let live = true
        fetch(`${MEDIA_API}?name=${encodeURIComponent(name)}`, { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((f) => live && setFile(f), () => live && setFile({ name, why: "It can't be shown now." }))
        return () => (live = false)
      }, [name])
      if (!file) return h("figure", { className: "kh-md-item" }, h("figcaption", { role: "status" }, `Loading ${name}…`))
      const doc = mediaDoc(file)
      const [w, t] = (file.pixels ?? "16 × 9").split(" × ").map(Number)
      const facts = [file.type, file.pixels, file.sizeText].filter(Boolean).join(" · ")
      return h(
        "figure",
        { className: "kh-md-item" },
        doc && h("iframe", { className: "kh-md-frame", title: `${name}, saved by Kriya`, sandbox: "", referrerPolicy: "no-referrer", srcDoc: doc, style: file.group === "audio" ? { height: "56px" } : { aspectRatio: `${w} / ${t}` } }),
        h("figcaption", { title: file.path }, !doc && `${file.why ?? "It can't be shown here."} `, `kriya-media/${name}${facts ? ` (${facts})` : ""}`)
      )
    }

    /** Each result of one turn, those of the calls inside a call too, in order */
    function* resultsOf(calls) {
      for (const call of calls ?? []) {
        const waiting = [call?.root]
        while (waiting.length) {
          const block = waiting.shift()
          if (!block) continue
          yield block
          waiting.unshift(...(block.subCalls ?? []))
        }
      }
    }

    /** The names of the files Kriya saved in one turn, from the results of its calls and of the calls inside them */
    function filesOf(calls) {
      const names = new Set()
      for (const block of resultsOf(calls)) if (block.meta?.kriyaMedia === 1 && Array.isArray(block.meta.files)) for (const f of block.meta.files) if (typeof f === "string") names.add(f)
      return [...names].join("\n")
    }

    /** What Kriya's code says about them: before and after a change, whatever the agent wrote (H4-18) */
    const noteOf = (calls) => (calls ?? []).map((call) => call?.root?.meta).filter((m) => m?.kriyaMedia === 1 && typeof m.note === "string").map((m) => m.note.slice(0, 2000)).join("\n")

    /** Under a finished turn's answer, where folding the turn's steps away leaves it in sight */
    function MediaTail({ turn, useCalls }) {
      const names = useCalls(String(turn.turn), filesOf)
      const files = names ? names.split("\n") : []
      const note = useCalls(String(turn.turn), noteOf)
      if (!files.length) return null
      return h(
        "section",
        { className: "kh-wg", "data-kriya-media": files.length, "aria-label": "Files Kriya saved" },
        h("div", { className: "kh-wg-head", style: { minHeight: "44px" } }, h("span", { className: "kh-wg-title" }, `${files.length} file${files.length === 1 ? "" : "s"} saved in this project`)),
        note ? h("p", { className: "kh-wg-sum", style: { whiteSpace: "pre-line" } }, note) : null,
        ...files.map((name) => h(MediaFile, { key: name, name }))
      )
    }

    const IN_TAIL = 3

    /** One widget under the answer; its row knows for as long as it stands here */
    function BelowWidget({ callId, meta }) {
      useEffect(() => {
        place(callId, 1)
        return () => place(callId, -1)
      }, [callId])
      return h(Widget, { meta })
    }

    /** What a finished turn leaves in sight: its last widgets, then the files Kriya saved */
    function TurnTail({ turn, useCalls }) {
      const calls = useCalls(String(turn.turn), (all) => all)
      const widgets = useMemo(() => [...resultsOf(calls)].map((block) => ({ callId: block.callId, meta: widgetOf(block) })).filter((w) => w.meta), [calls])
      const files = filesOf(calls)
      if (!widgets.length && !files) return null
      const more = widgets.length - IN_TAIL
      return h(
        "div",
        null,
        more > 0 ? h("div", { className: "kh-wg-note" }, `${more} earlier widget${more === 1 ? " is" : "s are"} in this turn's steps.`) : null,
        ...widgets.slice(-IN_TAIL).map((w) => h(BelowWidget, { key: w.callId, ...w })),
        files ? h(MediaTail, { turn, useCalls }) : null
      )
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-inline-ui: styles")
      ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({ name: "tool.call.toolview", key: TOOL }, WidgetCall))
      // As DSH's own plan cards: the chat's nodes of one turn, by kind
      ctx.inject?.(["sessions", "uiConversation"], (c) =>
        c.slots.inject("conversation.chat.turnTail", () =>
          c.slots.register(
            {
              name: "conversation.chat.turnTail",
              id: PLUGIN,
              inject: (sessionId) => {
                const chat = c.uiConversation.binding(c.sessions.binding(sessionId)).target("chat")
                return { keyedHooks: { calls: (turn) => chat.getSnapshot().nodes.turnDataSource(Number(turn), "tool-call") } }
              },
            },
            TurnTail
          )
        )
      )
    }

    return { apply, inject, WidgetCall, Widget, TurnTail, MediaTail, filesOf, noteOf, mediaDoc, MEDIA_CSP, clamp, themed, SANDBOX, CSP_PREFIX }
  },
})
