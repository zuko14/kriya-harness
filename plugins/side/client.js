// Side questions, browser half (Harness 3.0 HX6, UX_SPEC §4): the Side tab (one side thread per
// session: ask, "Let it read files", Refresh from main, a token total, Send to main on each answer,
// the side model) and the /btw overlay above the composer (Send to main, Open in Side, ✕). Asking
// runs /btw or /btw-read through DSH's command registry, exactly as typing it does; Send to main is
// the person's own prompt through DSH's session API (queued, or steered while running with steer on),
// the only path from side to main. Reads only this plugin's route (index.js). No DSH file is edited.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-side",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-side"
    const KIND = "kriya-side"
    const API = "api/kriya.side"
    const REFRESH_MS = 3000
    const WAITING_MS = 1000
    // The longest a side answer can take (src/side.js ZERO_MS, and a little): an older question got none
    const ANSWER_MS = 130_000
    const START_MS = 15_000
    const SEEN = (id) => `kriya.side.seen.${id}`

    const CSS = `
.kh-sd { height: 100%; display: flex; flex-direction: column; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-sd-top { flex: none; display: flex; flex-direction: column; gap: 2px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-sd-top .kh-sd-row { justify-content: space-between; gap: 2px 8px; }
.kh-sd-model { flex: 1 1 200px; min-width: 0; display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); }
.kh-sd-list { flex: 1; overflow: auto; padding: 8px 12px; display: flex; flex-direction: column; gap: 8px; }
.kh-sd-q { align-self: flex-end; max-width: 88%; padding: 8px 10px; border-radius: 10px; background: var(--dsw-alias-interactive-bg-hover); white-space: pre-wrap; overflow-wrap: anywhere; }
.kh-sd-a { max-width: 100%; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
.kh-sd-a.err { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-sd-r { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.kh-sd-r > summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; border-radius: 8px; }
.kh-sd-r > summary:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-sd-r > div { white-space: pre-wrap; overflow-wrap: anywhere; border-left: 2px solid var(--dsw-alias-border-l2); padding-left: 8px; }
.kh-sd-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.kh-sd-dim { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-sd-btn { min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.kh-sd-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-sd-btn:focus-visible, .kh-sd-in:focus-visible, .kh-sd-sel:focus-visible, .kh-sd-tog input:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-sd-btn.primary { color: var(--dsw-alias-link); border-color: currentColor; }
.kh-sd-btn.quiet { border-color: transparent; color: var(--dsw-alias-label-secondary); padding: 0 8px; }
.kh-sd-btn:disabled { opacity: .5; cursor: default; }
.kh-sd-form { display: flex; flex-direction: column; gap: 6px; padding: 8px 12px 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
.kh-sd-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.kh-sd-in { box-sizing: border-box; width: 100%; min-height: 60px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; resize: vertical; }
.kh-sd-tog { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.kh-sd-tog input { width: 18px; height: 18px; }
.kh-sd-sel { min-height: 44px; min-width: 0; max-width: 100%; flex: 1 1 auto; text-overflow: ellipsis; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; font-size: 12px; padding: 0 8px; }
.kh-sd-empty { padding: 16px 4px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.kh-sd-err { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); font-size: 12px; line-height: 1.45; }
.kh-sd-ov { position: relative; display: inline-flex; }
.kh-sd-card { box-sizing: border-box; position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 49; width: min(420px, calc(100vw - 24px)); max-height: min(45vh, 420px); overflow: auto; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-l1, var(--dsw-alias-bg-primary, Canvas)); color: var(--dsw-alias-label-primary); box-shadow: 0 8px 28px rgba(0,0,0,.18); font-size: 13px; }
.kh-sd-card h3 { display: flex; align-items: center; justify-content: space-between; margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.kh-sd-card p { margin: 0 0 8px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
@media (max-width: 480px) { .kh-sd-card { position: fixed; left: 12px; right: 12px; bottom: 84px; width: auto; } }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    const icon = (d, size = 16) => h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, ...d.map((p, i) => h("path", { key: i, d: p })))
    const SIDE_ICON = ["M4 5h11a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H9l-5 4Z", "M18 9h1a2 2 0 0 1 2 2v9l-3-2"]

    async function call(sessionId, body) {
      const response = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    /** One side thread's state, polled while it can be seen, faster while an answer is on its way */
    function useThread(sessionId, visible = true, waiting = false) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const load = useCallback(async (body) => {
        if (!sessionId) return
        try {
          setData(await call(sessionId, body))
          setError(null)
        } catch (e) {
          setError(e.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : e.message)
        }
      }, [sessionId])
      useEffect(() => {
        if (!visible) return
        load()
        const timer = setInterval(() => document.hidden || load(), waiting ? WAITING_MS : REFRESH_MS)
        return () => clearInterval(timer)
      }, [visible, waiting, load])
      return { data, error, load }
    }

    const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n ?? 0))
    const when = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "")

    function makeHost(ctx) {
      return {
        ask: async (sessionId, text, read) => {
          const result = await ctx.remote.commands.execute(sessionId, `/${read ? "btw-read" : "btw"} ${text}`, [])
          if (!result.ok) return `${result.error.message} (${result.error.code})`
          if (result.value === undefined) return "Side questions aren't on in this Kriya Harness."
          return result.value?.result?.kind === "error" ? result.value.result.text : null
        },
        // The person's own message to the main session: the only path from side to main
        send: async (sessionId, text, mode) => {
          const result = await ctx.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode, content: [{ type: "text", text }] })
          return result.ok ? null : `${result.error.message} (${result.error.code})`
        },
        open: () => {
          try {
            ctx.sidebarRight.openTab(KIND)
          } catch {}
        },
      }
    }

    function SideBody({ useTabInfo, sessionId }) {
      const host = HOST
      const { tab } = useTabInfo()
      const [asking, setAsking] = useState("") // sent, and not in the thread yet
      const [waiting, setWaiting] = useState(false)
      const { data, error, load } = useThread(sessionId, tab?.visible !== false, waiting)
      const [failed, setFailed] = useState("") // what the last action said; polling never clears it
      const [text, setText] = useState("")
      const [read, setRead] = useState(false)
      const [sent, setSent] = useState({})
      const list = useRef(null)
      const entries = data?.entries ?? []
      const last = entries.at(-1)
      const pending = asking && !entries.some((e) => e.kind === "question" && e.t > asking.t) ? asking.text : ""
      const unanswered = last?.kind === "question"
      const answering = Boolean(pending) || (unanswered && Date.now() - Date.parse(last.t) < ANSWER_MS)
      useEffect(() => setWaiting(answering), [answering])
      // In the thread now: the thread's own copy is shown. Never there: said, not waited for
      useEffect(() => {
        if (!asking) return
        if (!pending) return setAsking("")
        const timer = setTimeout(() => (setAsking(""), setText((now) => now || pending), setFailed("The question didn't start. Try it again.")), START_MS)
        return () => clearTimeout(timer)
      }, [asking, pending])
      // The newest line in view, as in the main chat
      useEffect(() => {
        if (list.current) list.current.scrollTop = list.current.scrollHeight
      }, [entries.length, pending])
      if (!sessionId) return h("div", { className: "kh-sd-empty" }, "Open a session to ask on the side.")
      if (!data) return h("div", { className: "kh-sd-empty", role: error ? "alert" : undefined }, error ?? "Loading…")
      const act = async (body) => {
        setFailed("")
        await load(body)
      }
      const ask = async (e) => {
        e.preventDefault()
        const question = text.trim()
        if (!question || answering) return
        setFailed("")
        setText("")
        // Shown at once; the newest entry's own time tells the thread's copy from an earlier same question
        setAsking({ text: question, t: last?.t ?? "" })
        const failure = await host.ask(sessionId, question, read)
        if (failure) {
          setAsking("")
          setText((now) => now || question)
          setFailed(failure)
        }
        load()
      }
      const send = async (entry) => {
        setFailed("")
        const failure = await host.send(sessionId, entry.text, data.send)
        if (failure) setFailed(failure)
        else setSent((s) => ({ ...s, [entry.t]: true }))
      }
      return h(
        "div",
        { className: "kh-sd" },
        h(
          "div",
          { className: "kh-sd-top" },
          h(
            "div",
            { className: "kh-sd-row" },
            data.models?.length > 0
              ? h(
                  "label",
                  { className: "kh-sd-model" },
                  "Model",
                  h(
                    "select",
                    { className: "kh-sd-sel", "aria-label": "Side model", value: data.settings?.model ?? "", onChange: (e) => act({ action: "model", model: e.target.value || null }) },
                    h("option", { value: "" }, "Same as this session"),
                    // The main picker's models and names (the route sends { id, name })
                    ...data.models.map((m) => h("option", { key: m.id, value: m.id }, m.name)),
                  ),
                )
              : null,
            entries.length ? h("button", { type: "button", className: "kh-sd-btn quiet", onClick: () => act({ action: "new" }) }, "New thread") : null,
          ),
          h(
            "div",
            { className: "kh-sd-row" },
            h("span", { className: "kh-sd-dim" }, entries.length ? `${data.turns} of 20 questions · ${fmt(data.tokens)} tokens` : "The main chat doesn't see this."),
            entries.length ? h("button", { type: "button", className: "kh-sd-btn quiet", title: "Tell the side thread what has happened in the main chat since", onClick: () => act({ action: "refresh" }) }, "Catch up with main") : null,
          ),
        ),
        h(
          "div",
          { className: "kh-sd-list", ref: list, "aria-live": "polite", tabIndex: 0, role: "group", "aria-label": "Side thread" },
          entries.length === 0 && !pending && h("div", { className: "kh-sd-empty" }, "Ask anything about this session. The agent keeps working, and you choose which answers to send to it."),
          ...entries.map((e, i) =>
            e.kind === "question"
              ? h("div", { key: i, className: "kh-sd-q", dir: "auto" }, e.text)
              : e.kind === "refresh"
                ? h("details", { key: i, className: "kh-sd-r" }, h("summary", null, `Caught up with main${e.t ? ` at ${when(e.t)}` : ""}`), h("div", null, e.text))
                : h(
                    "div",
                    { key: i, className: `kh-sd-a${e.kind === "error" ? " err" : ""}`, dir: "auto" },
                    e.text,
                    e.kind === "answer" &&
                      h("div", { className: "kh-sd-meta" }, h("span", null, `${fmt(e.tokens)} tokens`), sent[e.t] ? h("span", { role: "status" }, "Sent to main") : h("button", { type: "button", className: "kh-sd-btn primary", onClick: () => send(e) }, data.send === "steer" ? "Steer main with this" : "Send to main")),
                  ),
          ),
          pending && h("div", { className: "kh-sd-q", dir: "auto" }, pending),
          answering ? h("div", { className: "kh-sd-dim" }, "Answering on the side…") : unanswered ? h("div", { className: "kh-sd-dim" }, "No answer came. Ask it again.") : null,
        ),
        h(
          "form",
          { className: "kh-sd-form", onSubmit: ask },
          (failed || error) && h("div", { className: "kh-sd-err", role: "alert" }, failed || error),
          data.full
            ? h("button", { type: "button", className: "kh-sd-btn primary", onClick: () => act({ action: "new" }) }, "Start a new side thread")
            : h(
                React.Fragment,
                null,
                // isComposing: Enter that only accepts an input method's word (Hindi, Telugu, Japanese) never sends
                h("textarea", { className: "kh-sd-in", rows: 2, value: text, placeholder: "Ask on the side…", "aria-label": "Side question", dir: "auto", onChange: (e) => setText(e.target.value), onKeyDown: (e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && ask(e) }),
                h("div", { className: "kh-sd-row", style: { justifyContent: "space-between" } }, h("label", { className: "kh-sd-tog" }, h("input", { type: "checkbox", checked: read, onChange: (e) => setRead(e.target.checked) }), "Let it read files"), h("button", { type: "submit", className: "kh-sd-btn primary", disabled: answering || !text.trim() }, "Ask")),
              ),
        ),
      )
    }

    /** The /btw overlay: the newest unseen /btw answer, above the composer; never scrolls the transcript */
    function SideOverlay({ sessionId }) {
      const host = HOST
      const { data } = useThread(sessionId)
      const [seen, setSeen] = useState(() => (sessionId ? localStorage.getItem(SEEN(sessionId)) : null))
      const [note, setNote] = useState(null)
      useEffect(() => setSeen(sessionId ? localStorage.getItem(SEEN(sessionId)) : null), [sessionId])
      const card = useRef(null)
      // Fit the card to the composer it sits on (the first ancestor at least 320 px wide), not
      // the viewport: with the right sidebar open the conversation column is narrower than 420 px
      useLayoutEffect(() => {
        const el = card.current
        if (!el) return
        let box = el.parentElement.parentElement
        while (box?.parentElement && box.getBoundingClientRect().width < 320) box = box.parentElement
        if (!box) return
        const fit = () => {
          if (window.innerWidth <= 480) return el.style.removeProperty("left"), el.style.removeProperty("width")
          const r = box.getBoundingClientRect()
          // and never past the scrolling column it lives in (its scrollbar would appear)
          let clip = el.parentElement
          while (clip && getComputedStyle(clip).overflowX === "visible") clip = clip.parentElement
          const right = clip ? Math.min(r.right, clip.getBoundingClientRect().left + clip.clientWidth - 8) : r.right
          el.style.left = `${r.left - el.parentElement.getBoundingClientRect().left}px`
          el.style.width = `${Math.max(240, Math.min(420, right - r.left))}px`
        }
        fit()
        const watch = new ResizeObserver(fit)
        watch.observe(box)
        return () => watch.disconnect()
      })
      const latest = data?.entries?.findLast((e) => (e.kind === "answer" || e.kind === "error") && (e.via ?? "btw") === "btw")
      // An answer the Side tab is already showing counts as seen: no second copy over the composer
      const tabShowing = Boolean(document.querySelector(".kh-sd")?.offsetParent)
      useEffect(() => {
        if (tabShowing && sessionId && latest && !(seen && latest.t <= seen)) localStorage.setItem(SEEN(sessionId), latest.t), setSeen(latest.t)
      })
      if (!sessionId || !latest || tabShowing || (seen && latest.t <= seen)) return null
      const dismiss = () => {
        localStorage.setItem(SEEN(sessionId), latest.t)
        setSeen(latest.t)
        setNote(null)
      }
      return h(
        "span",
        { className: "kh-sd-ov" },
        h(
          "section",
          { ref: card, className: "kh-sd-card", role: "dialog", "aria-label": "Side answer" },
          h("h3", null, h("span", null, `Side answer${latest.tokens ? ` · ${fmt(latest.tokens)} tokens` : ""}`), h("button", { type: "button", className: "kh-sd-btn", "aria-label": "Dismiss side answer", onClick: dismiss }, "✕")),
          h("p", null, latest.text),
          note && h("div", { className: "kh-sd-dim", role: "status" }, note),
          h(
            "div",
            { className: "kh-sd-row" },
            latest.kind === "answer" && h("button", { type: "button", className: "kh-sd-btn primary", onClick: async () => setNote((await host.send(sessionId, latest.text, data.send)) ?? "Sent to main.") }, "Send to main"),
            h("button", { type: "button", className: "kh-sd-btn", onClick: () => (host.open(), dismiss()) }, "Open in Side"),
          ),
        ),
      )
    }

    // Another session is another page: nothing of the last one's stays, and a late answer for it lands nowhere
    const perSession = (Body) => (props) => h(Body, { ...props, key: props.sessionId ?? "" })

    const definition = {
      id: PLUGIN,
      kind: KIND,
      priority: "extension",
      title: () => "Side",
      guide: [{ id: "side", order: 8, title: () => "Side", description: () => "Ask about this session without interrupting it", icon: () => icon(SIDE_ICON, 20) }],
    }

    const inject = ["slots", "sidebarRightTabs", "sidebarRight", "remote", "remote.commands", "remote.session"]

    // Set once in apply: the tab body and the overlay act through the person's own DSH session API
    let HOST = null

    function apply(ctx) {
      HOST = makeHost(ctx)
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-side: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-side: type")
      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, perSession(SideBody))), "kriya-side: body")
      ctx.slots.inject("conversation.input.left", () => ctx.slots.register({ name: "conversation.input.left", id: "kriya.side-answer", order: 25, inject: (sessionId) => ({ sessionId }) }, perSession(SideOverlay)))
    }

    return { apply, inject, SideBody, SideOverlay, definition, API }
  },
})
