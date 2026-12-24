// Campaigns, browser half (Harness 4.x Wave N8, H4-41; Kriya-Tavi docs/kriya-harness/upgrade_4.0/CAMPAIGNS_SPEC.md
// §8): a page (sidebar entry beside Run board and Automations) of plans whose phases run by themselves, each in a
// fresh session. First what needs the person, over all projects; then what runs. A campaign opens as its plan drawn
// from top to bottom: phases side by side run at the same time, a thread between two says that one waits for the
// other, and the phase picked says why. A draft is edited in the same place. Every decision here is the person's
// click; what passed was decided by code. Shared page styles: plugins/brand (`.kh-page`).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-campaigns",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-campaigns"
    const PANEL_ID = "kriya-campaigns"
    const LABEL = "Campaigns"
    const API = "api/kriya.campaigns"
    const BEAT_MS = 2000
    // Closed or with nothing running, every fifth beat is enough
    const SLOW = 5
    const NOTIFY_KEY = "kriya.campaigns.notify"
    const OTHER = "\n"

    const CSS = `
.kh-ca { container-type: inline-size; }
.kh-ca .kh-page-seg > button { min-height: 44px; }
.kh-ca-back { align-self: flex-start; margin: -8px 0 -14px -12px; }
.kh-ca-card { position: relative; gap: 10px; }
.kh-ca-card:hover { background: var(--kh-chip-hover, var(--dsw-alias-bg-layer-2)); }
.kh-ca-open { all: unset; cursor: pointer; font-size: 15px; line-height: 22px; font-weight: 560; letter-spacing: -0.01em; overflow-wrap: anywhere; min-width: 0; }
.kh-ca-open::after { content: ""; position: absolute; inset: 0; border-radius: 16px; }
.kh-page .kh-ca-open:focus-visible { outline: none; }
.kh-page .kh-ca-open:focus-visible::after { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-ca-line { display: flex; gap: 8px 12px; align-items: center; justify-content: space-between; min-width: 0; }
.kh-ca-line > :is(.kh-page-tag, .kh-page-btn) { flex: none; }
.kh-ca-segs { display: flex; gap: 3px; height: 8px; }
.kh-ca-segs i { flex: 1 1 0; min-width: 3px; border-radius: 3px; background: var(--kh-well, var(--dsw-alias-border-l2)); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2); }
.kh-ca-segs i.done { background: var(--dsw-alias-state-success-primary); box-shadow: none; }
.kh-ca-segs i.running { background: repeating-linear-gradient(90deg, var(--dsw-alias-link) 0 6px, transparent 6px 9px); box-shadow: none; background-size: 9px 100%; }
.kh-ca-segs i.needs { background: var(--dsw-alias-state-warn-primary); box-shadow: none; }
.kh-ca-segs i.skipped { opacity: .45; }
.kh-ca-need { flex-flow: row wrap; align-items: center; gap: 8px 16px; }
.kh-ca-need > :first-child { flex: 1 1 300px; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kh-ca-facts { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); gap: 12px 24px; }
.kh-ca-facts div { min-width: 0; }
.kh-ca-facts dt { color: var(--dsw-alias-label-secondary); font-size: 12.5px; }
.kh-ca-facts dd { margin: 0; font-size: 17px; line-height: 25px; font-weight: 540; letter-spacing: -0.015em; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.kh-ca-facts dd small { display: block; font-size: 12.5px; line-height: 18px; font-weight: 400; letter-spacing: 0; color: var(--dsw-alias-label-secondary); }
.kh-ca-two { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; align-items: start; }
.kh-ca-plan { position: relative; min-width: 0; }
.kh-ca-plan > svg { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
.kh-ca-plan path { fill: none; stroke: var(--dsw-alias-border-l4, var(--dsw-alias-label-secondary)); stroke-width: 1.5; stroke-dasharray: 5 4; stroke-linecap: round; }
.kh-ca-plan path.done { stroke: var(--dsw-alias-state-success-primary); stroke-dasharray: none; stroke-width: 2; }
.kh-ca-plan path.on { stroke: var(--dsw-alias-link); stroke-width: 2.5; }
.kh-ca-band { position: absolute; box-sizing: border-box; border-radius: 20px; background: var(--kh-well, var(--dsw-alias-bg-layer-1)); padding: 5px 14px; font-size: 12.5px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.kh-ca-node { position: absolute; box-sizing: border-box; padding: 10px 12px; border: 0; border-radius: 14px; background: var(--dsw-alias-bg-layer-1); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3), 0 1px 2px var(--kh-shade, transparent); color: inherit; font: inherit; text-align: left; cursor: pointer; display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 0 9px; align-content: center; }
.kh-ca-node:hover { background: var(--dsw-alias-bg-layer-2); }
.kh-ca-node.needs { box-shadow: inset 0 0 0 1.5px var(--dsw-alias-state-warn-primary); }
.kh-ca-node[aria-pressed="true"] { box-shadow: inset 0 0 0 2px var(--dsw-alias-link); }
.kh-ca-node b { font-weight: 540; font-size: 13.5px; line-height: 18px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.kh-ca-node small { grid-column: 2; font-size: 12.5px; line-height: 17px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-ca-mark { width: 18px; height: 18px; margin-top: 1px; flex: none; }
.kh-ca-mark circle, .kh-ca-mark path { fill: none; stroke: var(--dsw-alias-label-secondary); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: none; }
.kh-ca-mark.done circle { fill: var(--dsw-alias-state-success-primary); stroke: var(--dsw-alias-state-success-primary); }
.kh-ca-mark.done path { stroke: var(--dsw-alias-bg-layer-1); stroke-width: 2; }
.kh-ca-mark.needs circle { fill: var(--dsw-alias-state-warn-primary); stroke: var(--dsw-alias-state-warn-primary); }
.kh-ca-mark.needs path { stroke: var(--dsw-alias-bg-layer-1); stroke-width: 2; }
.kh-ca-mark.running circle { stroke: var(--dsw-alias-link); stroke-width: 2.2; stroke-dasharray: 4 3.1; transform-origin: 9px 9px; }
.kh-ca-side { display: flex; flex-direction: column; gap: 14px; padding: 18px; min-width: 0; scroll-margin: 16px; }
.kh-ca-side > h2 { font-size: 16px; line-height: 23px; }
.kh-ca-why { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.kh-ca-ask { border-radius: 14px; padding: 14px; background: var(--dsw-alias-state-warn-tertiary); display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.kh-ca-ask .kh-page-pre { background: var(--dsw-alias-bg-layer-1); max-height: 220px; }
.kh-ca-tick { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; font-size: 13.5px; }
.kh-ca-tick input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--dsw-alias-link); }
.kh-ca-ticks { border: 0; margin: 0; padding: 0; min-width: 0; }
.kh-ca-ticks legend { padding: 0; font-weight: 500; font-size: 13px; }
.kh-ca-prompt { min-height: 190px !important; }
.kh-ca-paste { min-height: 240px !important; }
.kh-ca-diff { white-space: pre; overflow-wrap: normal; }
.kh-ca-diff span { display: block; }
.kh-ca-diff .add { background: var(--dsw-alias-state-success-tertiary); }
.kh-ca-diff .del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); }
.kh-ca-diff .at { color: var(--dsw-alias-label-secondary); }
.kh-ca-time { display: grid; gap: 2px; min-width: 0; }
.kh-ca-time button { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: minmax(0, 34%) minmax(0, 1fr) 72px; gap: 12px; align-items: center; min-height: 44px; padding: 0 8px; border-radius: 10px; font-size: 13px; }
.kh-ca-time button:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ca-time button[aria-pressed="true"] { background: var(--kh-well, var(--dsw-alias-bg-layer-2)); }
.kh-ca-time button > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-ca-time button > :last-child { text-align: right; color: var(--dsw-alias-label-secondary); font-size: 12.5px; font-variant-numeric: tabular-nums; }
.kh-ca-track { position: relative; height: 12px; border-radius: 4px; background: var(--kh-well, var(--dsw-alias-bg-layer-2)); overflow: hidden; }
.kh-ca-track i { position: absolute; top: 0; bottom: 0; min-width: 3px; border-radius: 3px; background: var(--dsw-alias-label-secondary); }
.kh-ca-track i.done { background: var(--dsw-alias-state-success-primary); }
.kh-ca-track i.running { background: var(--dsw-alias-link); }
.kh-ca-track i.needs { background: var(--dsw-alias-state-warn-primary); }
.kh-ca-ready { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.kh-ca-ready li { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; max-width: 86ch; }
.kh-ca-ready li::before { content: ""; width: 7px; height: 7px; margin: 7px 0 0 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary); }
.kh-ca-ready li.stop::before { background: var(--dsw-alias-state-error-primary); border-radius: 1px; }
.kh-ca-ready li.ok::before { background: var(--dsw-alias-state-success-primary); }
.kh-ca-badge { position: absolute; top: -8px; right: -5px; min-width: 16px; height: 16px; padding: 0 4px; box-sizing: border-box; border-radius: 8px; background: var(--dsw-alias-state-warn-label, #8f4c1f); color: var(--dsw-alias-label-primary-inverted, #fff); font: 600 10px/16px var(--dsw-font-family-interface, sans-serif); text-align: center; }
@container (min-width: 900px) {
  .kh-ca-two { grid-template-columns: minmax(0, 1fr) minmax(360px, 42%); }
  .kh-ca-two > .kh-ca-side { position: sticky; top: 0; max-height: calc(100dvh - 40px); overflow-y: auto; }
}
@container (max-width: 520px) {
  .kh-ca-time button { grid-template-columns: minmax(0, 1fr) 64px; gap: 2px 8px; padding-block: 8px; }
  .kh-ca-track { grid-column: 1 / -1; grid-row: 2; }
  .kh-ca-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
}
@media (prefers-reduced-motion: no-preference) {
  .kh-ca-mark.running circle { animation: kh-ca-stitch 5s linear infinite; }
  @keyframes kh-ca-stitch { to { transform: rotate(360deg); } }
}
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    async function call(body, query = "") {
      const response = await fetch(`${API}${query}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" }).catch((e) => {
        // The browsers' own words for it differ ("Failed to fetch", "Load failed")
        throw e instanceof TypeError ? new Error("Kriya Harness isn't answering; is it still running?") : e
      })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    /* ─────────────────────────── one poll for all ─────────────────────────── */

    const store = { data: null, error: "", id: null, open: 0, before: null }
    const listeners = new Set()
    const tell = () => listeners.forEach((fn) => fn())
    let timer = null
    let beats = 0
    let asked = 0
    async function poll() {
      const mine = ++asked
      const id = store.id
      try {
        const next = await call(undefined, id ? `?id=${encodeURIComponent(id)}` : "")
        // An answer to an older question never replaces a newer one
        if (mine !== asked) return
        store.data = next
        store.error = ""
        notify(next)
      } catch (error) {
        if (mine !== asked) return
        store.error = error.message
        // The one open was removed, here or in another window
        if (id && /There is no campaign/.test(error.message)) store.id = null
      }
      tell()
    }
    /** Told once for each thing that starts to need the person, and when a campaign ends; no names, no content */
    function notify(next) {
      const now = new Map(next.campaigns.map((c) => [c.id, { needs: c.attention, status: c.status }]))
      const was = store.before
      store.before = now
      if (!was || localStorage.getItem(NOTIFY_KEY) !== "on" || typeof Notification === "undefined" || Notification.permission !== "granted") return
      const more = [...now].reduce((n, [id, c]) => n + Math.max(0, c.needs - (was.get(id)?.needs ?? 0)), 0)
      const ended = [...now].filter(([id, c]) => c.status === "finished" && was.get(id)?.status === "running").length
      const text = [more && `${plural(more, "phase")} waiting for you.`, ended && `${plural(ended, "campaign")} finished.`].filter(Boolean).join(" ")
      if (text)
        try {
          new Notification("Kriya Harness", { body: text, tag: "kriya-campaigns" })
        } catch {
          // Some phones offer the name but not the constructor
        }
    }
    function subscribe(fn) {
      listeners.add(fn)
      if (!timer) {
        poll()
        timer = setInterval(() => {
          const quick = store.open && !document.hidden && store.data?.campaigns.some((c) => c.status === "running" || c.status === "planning")
          if (quick || ++beats % SLOW === 0) poll()
        }, BEAT_MS)
      }
      return () => {
        listeners.delete(fn)
        if (!listeners.size) timer = void clearInterval(timer)
      }
    }
    const snapshot = () => `${asked}/${store.id}/${store.error}`
    const useStore = () => (useSyncExternalStore(subscribe, () => store.data), useSyncExternalStore(subscribe, snapshot), store)
    /** A campaign, at the phase the person came for; null: the list */
    const open = (id, phase = null) => {
      Object.assign(store, { id, phase })
      tell()
      return poll()
    }

    /* ─────────────────────────────── words ──────────────────────────────── */

    const folderName = (path) => String(path).split(/[\\/]/).filter(Boolean).at(-1) ?? path
    const plural = (n, one) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`
    const timeText = (ms) => (ms < 1000 ? "under 1 s" : ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min` : `${Math.floor(ms / 3_600_000)} h ${Math.floor((ms % 3_600_000) / 60_000)} min`)
    const count = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n))
    const money = (micro) => (micro > 0 && micro < 10_000 ? "under $0.01" : `$${(micro / 1e6).toFixed(2)}`)
    const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    const when = (at) => {
      const d = new Date(at)
      return `${d.toDateString() === new Date().toDateString() ? "today" : d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${clock(at)}`
    }
    /** What it cost, in parts that are never added to each other (as in Activity & cost) */
    function spent(use) {
      if (!use) return ["Not counted"]
      const parts = []
      if (use.reportedOf) parts.push(money(use.reported))
      if (use.estimatedOf) parts.push(`about ${money(use.estimated)} estimated`)
      if (use.unpricedOf) parts.push(parts.length ? `${use.unpricedOf} without a price` : "No price known")
      if (!parts.length) parts.push(use.localOf ? "On this computer" : use.requests ? "Not counted" : "Nothing yet")
      return parts
    }
    const and = (list) => (list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? ""))

    const STEP = { preparing: "Getting ready", working: "Working", joining: "Joining", checking: "Checking" }
    // reason → [a few words, what it means and what can be done]
    const REASON = {
      check: ["Its check failed", "Its last try still fails its check, so nothing of it was joined. The work is kept. Say what to do differently, or try again as it is."],
      tests: ["It changed tests", "The check passes only because tests that were there before were changed. Accept exactly these changes if they are what you asked for."],
      outside: ["It changed other files", "It changed files that aren't in its list. Look at the change, then accept it, or try again."],
      nothing: ["It changed nothing", "The session ended without a change. If there was nothing to do, say so. Otherwise try again with a note."],
      unchecked: ["Nothing checked it", "No check is known here, so only you can say whether this works."],
      conflict: ["Its change doesn't fit", "Work joined in the meantime touches the same lines, and doing it again didn't help."],
      time: ["Out of time", "It ran to its time limit. What it did is kept. Give it more time, or split it."],
      tokens: ["Out of tokens", "It used the tokens you set. What it did is kept."],
      money: ["Out of money", "It used the money you set. What it did is kept."],
      uncounted: ["Its cost can't be counted", "A limit is set, but what the session uses can't be measured, so it was stopped."],
      daily: ["Your daily limit is used up", "Your own limit for paid models stopped it. Raise that limit, or try again tomorrow."],
      provider: ["The model's provider isn't answering", "Kriya waited and tried several times. Try again when the provider is back."],
      session: ["The session failed", "The session ended with an error before it was done."],
      interrupted: ["Cut short", "Kriya was closed or stopped while its session worked. It isn't started again by itself, because it may already have done something outside this project. What it changed here is kept."],
      review: ["Ready for your review", "It passed its check, and you asked to look before it is joined."],
      yours: ["Your turn", "This is a step for you. Phases that wait for it start when you say it is done."],
      stopped: ["You stopped it", "What it had changed is kept."],
      error: ["Something went wrong", "Kriya couldn't go on with this phase."],
    }
    const STATUS = { planning: ["run", "Writing the plan"], draft: ["", "Draft"], running: ["run", "Running"], paused: ["wait", "Paused"], finished: ["ok", "Finished"], cancelled: ["", "Cancelled"] }
    function statusOf(c) {
      if (c.status === "running" && !c.phases.some((p) => p.state === "running")) {
        if (c.phases.some((p) => p.state === "needs")) return ["wait", "Waiting for you"]
        if (c.phases.some((p) => p.notBefore)) return ["wait", "Waiting for the provider"]
        return ["", c.phases.some((p) => p.state === "waiting") ? "Waiting its turn" : "Finishing"]
      }
      if (c.status === "finished" && c.final && !c.final.ok) return ["bad", "Finished, last check failed"]
      return STATUS[c.status]
    }
    function phaseWord(p, draft) {
      if (p.state === "running") return STEP[p.step] ?? "Running"
      if (p.state === "needs") return REASON[p.reason]?.[0] ?? "Needs you"
      if (p.state === "done") return "Done"
      if (p.state === "skipped") return "Skipped"
      if (p.notBefore) return `Tries again at ${clock(p.notBefore)}`
      if (draft) return p.mine ? "Your step" : p.mode === "read" ? "Reads only" : p.files?.length ? and(p.files.length > 2 ? [p.files[0], `${p.files.length - 1} more`] : p.files).replace(/^\.$/, "Any file") : "Files not named"
      return "Waiting"
    }
    const tally = (c) => {
      const n = (state) => c.phases.filter((p) => p.state === state).length
      return [`${n("done")} of ${plural(c.phases.length, "phase")} done`, n("running") && `${n("running")} running`, n("needs") && `${n("needs")} waiting for you`, n("skipped") && `${n("skipped")} skipped`].filter(Boolean).join(", ")
    }

    /* ─────────────────────────────── pieces ─────────────────────────────── */

    const Tag = ({ tone = "", children }) => h("span", { className: `kh-page-tag ${tone}` }, children)
    const Alert = ({ bad, children, action }) => h("div", { className: `kh-page-alert ${bad ? "bad" : ""}`, role: bad ? "alert" : "status" }, h("span", null, children), action)
    const Btn = ({ kind = "", ...rest }) => h("button", { type: "button", className: `kh-page-btn ${kind}`, ...rest })
    const Field = ({ label, hint, children }) => h("label", { className: "kh-page-field" }, label, children, hint ? h("span", { className: "kh-page-dim", style: { fontWeight: 400 } }, hint) : null)
    const Tick = ({ on, set, disabled, children }) => h("label", { className: "kh-ca-tick" }, h("input", { type: "checkbox", checked: on, disabled, onChange: (e) => set(e.target.checked) }), h("span", null, children))

    /** The state as a shape, so colour is never the only sign */
    function Mark({ state }) {
      const line = { done: "M5.6 9.3l2.3 2.3 4.6-5", needs: "M9 5v4.6M9 12.6v.1", skipped: "M6 9h6" }[state]
      return h("svg", { className: `kh-ca-mark ${state}`, viewBox: "0 0 18 18", "aria-hidden": true }, h("circle", { cx: 9, cy: 9, r: 7.4 }), line ? h("path", { d: line }) : null)
    }
    const Segments = ({ phases }) => h("div", { className: "kh-ca-segs", "aria-hidden": true }, ...phases.map((p) => h("i", { key: p.id, className: p.state })))

    /** A button whose first click asks and whose second does it. Left alone it asks again */
    function Sure({ label, sure, disabled, onSure }) {
      const [ask, setAsk] = useState(false)
      useEffect(() => {
        if (!ask) return
        const t = setTimeout(() => setAsk(false), 5000)
        return () => clearTimeout(t)
      }, [ask])
      return h(Btn, { kind: "quiet danger", disabled, onBlur: () => setAsk(false), onClick: () => (ask ? (setAsk(false), onSure()) : setAsk(true)) }, ask ? sure : label)
    }
    /** One action under way at a time, and what went wrong with the last */
    function useAct() {
      const [busy, setBusy] = useState("")
      const [error, setError] = useState("")
      const act = useCallback(async (body, then) => {
        setBusy(body.action)
        setError("")
        try {
          const out = await call(body)
          await (then ? then(out) : poll())
          return out
        } catch (e) {
          setError(e.message)
        } finally {
          setBusy("")
        }
      }, [])
      return { busy, error, act, setError }
    }

    /** Text that is asked for only when it is opened */
    function Opened({ label, load, draw }) {
      const [value, setValue] = useState(null)
      const [error, setError] = useState("")
      const get = (e) => {
        if (!e.currentTarget.open) return
        setError("")
        load().then(setValue, (err) => setError(err.message))
      }
      return h("details", { className: "kh-page-more", onToggle: get }, h("summary", null, label), error ? h("p", { className: "kh-page-err", role: "alert" }, error) : value === null ? h("p", { className: "kh-page-dim" }, "Opening…") : draw(value))
    }
    const Pre = ({ text, label, none }) => (text ? h("pre", { className: "kh-page-pre", tabIndex: 0, "aria-label": label }, text) : h("p", { className: "kh-page-dim" }, none))
    function Diff({ text, cut }) {
      if (!text) return h("p", { className: "kh-page-dim" }, "No change is kept.")
      const kind = (l) => (l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") || l.startsWith("diff ") ? "at" : undefined)
      return h(React.Fragment, null, h("pre", { className: "kh-page-pre kh-ca-diff", tabIndex: 0, "aria-label": "Changes" }, ...text.split("\n").map((l, i) => h("span", { key: i, className: kind(l) }, l || " "))), cut ? h("p", { className: "kh-page-dim" }, "This is longer than the page shows. Read all of it with kriya campaign show in a terminal.") : null)
    }

    /* ─────────────────────────── the plan, drawn ─────────────────────────── */

    const NODE = 78
    const GAP = 12
    const STEP_Y = 34
    const CAP = 28
    /** Where each phase stands: a row for each stage, side by side what runs at the same time; never wider than `width` */
    function place(stages, edges, width) {
      const at = {}
      const bands = []
      const level = Object.fromEntries(stages.flatMap((s, i) => s.map((id) => [id, i])))
      const far = edges.some((e) => level[e.to] - level[e.from] > 1)
      const side = far ? 20 : 2
      const room = width - side * 2
      const fit = Math.max(1, Math.floor((room - 16 + GAP) / (138 + GAP)))
      let y = 2
      for (const stage of stages) {
        const many = stage.length > 1
        const across = Math.min(stage.length, fit)
        const w = Math.min(many ? 300 : 360, (room - (many ? 16 : 0) - GAP * (across - 1)) / across)
        const top = y
        if (many) y += CAP
        for (let i = 0; i < stage.length; i += across) {
          const row = stage.slice(i, i + across)
          const full = row.length * w + (row.length - 1) * GAP
          row.forEach((id, k) => (at[id] = { x: (width - full) / 2 + k * (w + GAP), y, w, h: NODE }))
          y += NODE + GAP
        }
        y -= GAP
        if (many) {
          const full = across * w + (across - 1) * GAP + 16
          y += 8
          bands.push({ x: (width - full) / 2, y: top, w: full, h: y - top, n: stage.length })
          // In several rows, a line stops at the frame: on to a card, it would pass behind the ones above
          if (across < stage.length) for (const id of stage) Object.assign(at[id], { top, foot: y })
        }
        y += STEP_Y
      }
      const paths = edges.map((e) => {
        const [a, b] = [at[e.from], at[e.to]]
        const [x1, y1, x2, y2] = [a.x + a.w / 2, a.foot ?? a.y + a.h, b.x + b.w / 2, b.top ?? b.y]
        const r = (n) => Math.round(n * 10) / 10
        // Past the stages between them it runs along the edge, never behind a phase
        const line = level[e.to] - level[e.from] > 1 ? (x1 + x2 < width ? 7 : width - 7) : null
        const d = line === null ? `M${r(x1)} ${r(y1)}C${r(x1)} ${r((y1 + y2) / 2)} ${r(x2)} ${r((y1 + y2) / 2)} ${r(x2)} ${r(y2)}` : `M${r(x1)} ${r(y1)}C${r(x1)} ${r(y1 + 18)} ${line} ${r(y1 + 6)} ${line} ${r(y1 + 30)}L${line} ${r(y2 - 30)}C${line} ${r(y2 - 6)} ${r(x2)} ${r(y2 - 18)} ${r(x2)} ${r(y2)}`
        return { ...e, d }
      })
      return { at, bands, paths, height: y - STEP_Y + 2 }
    }

    function Plan({ c, picked, pick }) {
      const box = useRef(null)
      const [width, setWidth] = useState(0)
      useLayoutEffect(() => {
        if (!box.current) return
        const look = () => setWidth(Math.floor(box.current?.clientWidth ?? 0))
        look()
        const watch = new ResizeObserver(look)
        watch.observe(box.current)
        return () => watch.disconnect()
      }, [])
      const by = Object.fromEntries(c.phases.map((p) => [p.id, p]))
      const { at, bands, paths, height } = useMemo(() => (width ? place(c.plan.stages, c.plan.edges, width) : { at: {}, bands: [], paths: [], height: 200 }), [c.plan, width])
      return h(
        "div",
        { ref: box, className: "kh-ca-plan", style: { height }, role: "group", "aria-label": "The plan, from first to last" },
        ...bands.map((b) => h("div", { key: b.y, className: "kh-ca-band", style: { left: b.x, top: b.y, width: b.w, height: b.h } }, `${b.n} at once`)),
        h("svg", { width, height, "aria-hidden": true }, ...paths.map((e) => h("path", { key: `${e.from}${e.to}`, d: e.d, className: picked && (e.from === picked || e.to === picked) ? "on" : ["done", "skipped"].includes(by[e.from].state) ? "done" : "" }))),
        ...c.plan.order.filter((id) => at[id]).map((id) => {
          const p = by[id]
          const { x, y, w, h: tall } = at[id]
          const word = phaseWord(p, c.status === "draft")
          const needs = c.plan.needs[id].map((n) => by[n].label)
          return h(
            "button",
            { key: id, type: "button", "data-phase": id, className: `kh-ca-node ${p.state}`, style: { left: x, top: y, width: w, height: tall }, "aria-pressed": picked === id, "aria-label": `Phase ${p.label}: ${p.title}. ${word}.${needs.length ? ` Waits for ${and(needs)}.` : ""}`, title: p.title, onClick: () => pick(id) },
            h(Mark, { state: p.state }),
            h("b", null, `${p.label}. ${p.title}`),
            h("small", null, [word, p.ms && !["needs", "waiting"].includes(p.state) ? timeText(p.ms) : null].filter(Boolean).join(", ")),
          )
        }),
      )
    }

    /** When each phase's sessions ran, on one clock */
    function Times({ c, now, picked, pick }) {
      const from = c.started
      const to = Math.max(c.ended ?? now, from + 1000)
      const pct = (t) => `${(100 * (Math.min(to, Math.max(from, t)) - from)) / (to - from)}%`
      return h(
        "div",
        { className: "kh-ca-time", role: "group", "aria-label": "When each phase ran" },
        ...c.plan.order.map((id) => {
          const p = c.phases.find((x) => x.id === id)
          return h(
            "button",
            { key: id, type: "button", "aria-pressed": picked === id, onClick: () => pick(id) },
            h("span", { title: p.title }, `${p.label}. ${p.title}`),
            h("span", { className: "kh-ca-track", "aria-hidden": true }, ...p.runs.map((r, i) => h("i", { key: i, className: i === p.runs.length - 1 ? p.state : r.how === "done" ? "done" : "", style: { left: pct(r.at), width: `calc(${pct(r.end ?? now)} - ${pct(r.at)})` } }))),
            h("span", null, p.ms ? timeText(p.ms) : phaseWord(p)),
          )
        }),
        h("p", { className: "kh-page-dim" }, `From ${when(from)} to ${c.ended ? when(c.ended) : "now"}. Each bar is one session with its check.`),
      )
    }

    /* ───────────────────────── one phase, looked at ───────────────────────── */

    const Waits = ({ c, p }) => {
      const label = (id) => c.phases.find((x) => x.id === id).label
      const waits = c.plan.waits.filter((w) => w.to === p.id)
      const beside = c.plan.together.filter((pair) => pair.includes(p.id)).map((pair) => label(pair.find((id) => id !== p.id)))
      return h(
        "div",
        { className: "kh-page-sec", style: { gap: 6 } },
        h("h3", null, waits.length ? `Waits for phase ${and(waits.map((w) => label(w.from)))}` : "Waits for no other phase"),
        waits.length ? h("ul", { className: "kh-ca-why" }, ...waits.map((w) => h("li", { key: w.from, className: "kh-page-dim" }, w.why))) : null,
        beside.length ? h("p", { className: "kh-page-dim" }, `Can run beside phase ${and(beside)}: they share no file, import, package, database, port or CI that Kriya found.`) : null,
      )
    }

    function Tests({ c, p, busy, act }) {
      const [tests, setTests] = useState(null)
      const [error, setError] = useState("")
      const load = useCallback(() => call({ action: "tests", id: c.id, phase: p.id }).then((a) => setTests(a.tests), (e) => setError(e.message)), [c.id, p.id])
      useEffect(() => void load(), [load])
      if (error) return h("p", { className: "kh-page-err", role: "alert" }, error)
      if (!tests) return h("p", { className: "kh-page-dim" }, "Reading the changed tests…")
      const lines = (list, label, path) => h("div", null, h("span", { className: "kh-page-dim" }, label), h("pre", { className: "kh-page-pre", tabIndex: 0, "aria-label": `${label}, ${path}` }, list.join("\n") || " "))
      return h(
        React.Fragment,
        null,
        ...tests.map((t) =>
          h(
            "div",
            { key: t.path, className: "kh-page-sec" },
            h("p", null, h("code", null, t.path), h("span", { className: "kh-page-dim" }, ` ${t.kind === "apart" ? `${t.why}. This can't be accepted: try again and have it put back.` : t.approved ? "accepted by you" : t.kind === "new" ? "is new" : ""}`)),
            ...(t.places ?? []).map((x) => h("div", { key: x.at, className: "kh-page-grid" }, lines(x.old, "Before", t.path), lines(x.now, "Now", t.path))),
            t.hash && !t.approved ? h("div", null, h(Btn, { disabled: Boolean(busy), "aria-label": `Accept exactly this change to ${t.path}`, onClick: () => act({ action: "acceptTests", id: c.id, phase: p.id, hashes: [t.hash] }, async () => (await load(), poll())) }, "Accept exactly this")) : null,
          ),
        ),
      )
    }

    /** What a phase that waits for the person needs: said in words, then the ways on */
    function Ask({ c, p }) {
      const { busy, error, act } = useAct()
      const [words, setWords] = useState("")
      const [diff, setDiff] = useState(null)
      const [raise, setRaise] = useState({})
      const [head, text] = REASON[p.reason]
      const go = (action, more = {}) => act({ action, id: c.id, phase: p.id, ...more })
      const accepts = ["outside", "unchecked", "review"].includes(p.reason)
      const limit = { time: "minutes", tokens: "tokens", money: "micro" }[p.reason]
      const own = limit === "minutes" || p[limit]
      const file = ["outside", "tests"].includes(p.reason)
      return h(
        "section",
        { className: "kh-ca-ask", "aria-label": "Needs you" },
        h("h3", null, head),
        h("p", null, text),
        p.reason === "yours" ? h("pre", { className: "kh-page-pre", tabIndex: 0, "aria-label": "Your step" }, p.prompt) : p.detail && p.reason !== "review" && !(p.reason === "tests") ? h("pre", { className: "kh-page-pre", tabIndex: 0, "aria-label": file ? "Files" : "What was said" }, p.detail) : null,
        p.reason === "tests" ? h(Tests, { c, p, busy, act }) : null,
        accepts ? (diff ? h(Diff, diff) : h("div", null, h(Btn, { kind: "primary", disabled: Boolean(busy), onClick: () => act({ action: "diff", id: c.id, phase: p.id }, setDiff) }, busy === "diff" ? "Opening…" : "Look at the change"))) : null,
        accepts && diff?.text ? h("div", null, h(Btn, { kind: "primary", disabled: Boolean(busy), onClick: () => go("accept", { hash: diff.hash }) }, busy === "accept" ? "Accepting…" : p.reason === "review" ? "Join this change" : "Accept this change")) : null,
        p.reason === "yours" ? null : h(Field, { label: "A note for the next session (optional)" }, h("textarea", { className: "kh-page-ctl", maxLength: 4000, value: words, onChange: (e) => setWords(e.target.value) })),
        limit && own ? h(Field, { label: { minutes: "Minutes for the next try", tokens: "Tokens for the next try", micro: "Dollars for the next try" }[limit] }, h("input", { className: "kh-page-ctl", type: "number", min: limit === "micro" ? 0.01 : 1, step: limit === "micro" ? 0.01 : 1, value: raise[limit] ?? (limit === "micro" ? p.micro / 1e6 : p[limit]), onChange: (e) => setRaise({ [limit]: e.target.value }) })) : null,
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        h(
          "div",
          { className: "kh-page-row" },
          ["yours", "nothing"].includes(p.reason) ? h(Btn, { kind: p.reason === "yours" ? "primary" : "", disabled: Boolean(busy), onClick: () => go("done") }, p.reason === "yours" ? "It is done" : "There was nothing to do") : null,
          p.reason === "yours" ? null : h(Btn, { kind: accepts || p.reason === "tests" ? "" : "primary", disabled: Boolean(busy), onClick: () => go("retry", { note: words, ...Object.fromEntries(Object.entries(raise).map(([k, v]) => [k, k === "micro" ? Math.round(Number(v) * 1e6) : Number(v)])) }) }, busy === "retry" ? "Starting…" : "Try again"),
          p.patch && p.reason !== "yours" ? h(Btn, { kind: "quiet", disabled: Boolean(busy), title: "The kept work is put aside", onClick: () => go("retry", { note: words, clean: true }) }, "Start over") : null,
          h(Sure, { label: "Skip this phase", sure: "Skip it: the others go on without it", disabled: Boolean(busy), onSure: () => go("skip") }),
        ),
      )
    }

    const HOW = { ...Object.fromEntries(Object.entries(REASON).map(([k, [w]]) => [k, w])), done: "Done", "cut short": "Kriya was closed", cancelled: "Cancelled" }

    function Phase({ c, p, counted, close }) {
      const { busy, error, act } = useAct()
      const get = (what) => () => call({ action: "text", id: c.id, phase: p.id, what }).then((a) => a.text)
      const r = p.result ?? {}
      const over = ["done", "skipped"].includes(p.state)
      const live = ["running", "paused"].includes(c.status)
      const fact = (name, value, small) => h("div", null, h("dt", null, name), h("dd", null, value, small ? h("small", null, small) : null))
      const cost = spent(p.use)
      return h(
        React.Fragment,
        null,
        h("div", { className: "kh-ca-line" }, h("h2", null, `Phase ${p.label}: ${p.title}`), h(Btn, { kind: "quiet", onClick: close, "aria-label": "Close this phase" }, "Close")),
        p.state === "needs" && live ? null : h("div", { className: "kh-page-row" }, h(Tag, { tone: { running: "run", needs: "wait", done: "ok" }[p.state] ?? "" }, phaseWord(p)), p.blocked.length ? h("span", { className: "kh-page-dim" }, `for phase ${and(p.blocked.map((id) => c.phases.find((x) => x.id === id).label))}`) : null),
        p.state === "needs" && live ? h(Ask, { key: `${p.id}${p.since}`, c, p }) : null,
        p.state === "done" ? h("p", null, r.said ? `${r.said[0].toUpperCase()}${r.said.slice(1)}.` : r.check ? [h("code", { key: 1 }, r.check.command), ` passed in ${timeText(r.check.ms)} on a clean copy${r.check.approved ? `, with ${plural(r.check.approved, "changed test")} you accepted` : ""}. Then it was joined.`] : "Joined because you accepted it. Nothing checked it.") : null,
        r.files?.length ? h("p", { className: "kh-page-mono" }, r.files.slice(0, 12).join(", ") + (r.files.length > 12 ? ` and ${r.files.length - 12} more` : "")) : null,
        p.runs.length ? h("dl", { className: "kh-ca-facts" }, fact("Time", timeText(p.ms), plural(p.tries, "session")), fact("Tokens", counted ? count(p.use?.tokens ?? 0) : "Not counted", p.tokens ? `of ${count(p.tokens)}` : null), fact("Cost", cost[0], [...cost.slice(1), p.micro && `of ${money(p.micro)}`].filter(Boolean).join(", "))) : null,
        h(Waits, { c, p }),
        h("details", { className: "kh-page-more" }, h("summary", null, "What it is asked to do"), h("pre", { className: "kh-page-pre", tabIndex: 0 }, p.prompt), h("p", { className: "kh-page-dim" }, [p.mode === "read" ? "Reads only" : p.files.length ? `May change ${p.files[0] === "." ? "any file" : p.files.join(", ")}` : "Files not named", p.check && `check: ${p.check}`, p.work && `${p.work} mode`, `up to ${p.minutes} minutes`].filter(Boolean).join(". "))),
        p.mine ? null : h(Opened, { label: over ? "What it was told about the others" : "What it is told about the others", load: get("handoff"), draw: (text) => h(Pre, { text, label: "Handoff" }) }),
        p.patch || r.commit ? h(Opened, { key: r.commit ?? p.patch.hash, label: r.commit ? "What it changed" : `What it changed so far (${plural(p.patch.files.length, "file")})`, load: () => call({ action: "diff", id: c.id, phase: p.id }), draw: (d) => h(Diff, d) }) : null,
        p.runs.some((x) => x.launched) ? h(Opened, { key: `said${p.runs.length}${p.state}`, label: "What it said", load: get("said"), draw: (text) => h(Pre, { text, label: "What it said", none: "Nothing yet. A session's answer is kept when it ends." }) }) : null,
        p.runs.some((x) => ["check", "tests"].includes(x.how)) ? h(Opened, { key: `check${p.runs.length}`, label: "What its check last said", load: get("check"), draw: (text) => h(Pre, { text, label: "What the check said", none: "Nothing is kept." }) }) : null,
        p.runs.length > 1 ? h("details", { className: "kh-page-more" }, h("summary", null, "Each try"), h("ol", { className: "kh-ca-why" }, ...p.runs.map((x) => h("li", { key: x.n, className: "kh-page-dim" }, `${clock(x.at)}: ${x.join ? "checked again" : "a session"}, ${x.end ? `${timeText(x.end - x.at)}. ${HOW[x.how] ?? "Ended"}` : "running"}.`)))) : null,
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        live && p.state === "running" ? h("div", null, h(Btn, { disabled: Boolean(busy || p.stop), onClick: () => act({ action: "stop", id: c.id, phase: p.id }) }, busy || p.stop ? "Stopping…" : "Stop this phase")) : null,
        live && p.state === "waiting" ? h("div", null, h(Sure, { label: "Skip this phase", sure: "Skip it: the others go on without it", disabled: Boolean(busy), onSure: () => act({ action: "skip", id: c.id, phase: p.id }) })) : null,
      )
    }

    /* ─────────────────────────── editing a draft ─────────────────────────── */

    const BLANK = { title: "", prompt: "", files: [], after: [], mode: "auto", minutes: 60, retries: 1 }
    /** The phases as the server takes them: the waits by label */
    const asSent = (phases) => phases.map((p) => ({ ...Object.fromEntries(["label", "title", "prompt", "files", "filesFrom", "mode", "work", "check", "minutes", "tokens", "micro", "retries", "review", "mine", "alone"].filter((k) => p[k] !== undefined && p[k] !== null).map((k) => [k, p[k]])), after: p.after.map((id) => phases.find((x) => x.id === id)?.label).filter(Boolean) }))

    function Edit({ c, p, works, done, dirty }) {
      const at = p ? c.phases.indexOf(p) : c.phases.length
      const start = useMemo(() => {
        const f = p ?? BLANK
        return { title: f.title, prompt: f.prompt, files: f.files.join(", "), after: f.after, kind: f.mine ? "mine" : f.mode, work: f.work ?? "", check: f.check ?? "", minutes: String(f.minutes), retries: String(f.retries), tokens: String(f.tokens ?? ""), dollars: f.micro ? String(f.micro / 1e6) : "", review: Boolean(f.review), alone: Boolean(f.alone) }
      }, [p])
      const [form, setForm] = useState(start)
      const { busy, error, act } = useAct()
      const changed = JSON.stringify(form) !== JSON.stringify(start)
      useEffect(() => (dirty(changed), () => dirty(false)), [changed, dirty])
      const set = (key) => (e) => setForm({ ...form, [key]: e?.target ? e.target.value : e })
      const send = (phases, next) => act({ action: "save", id: c.id, phases }, async () => (await poll(), done(next)))
      const save = (e) => {
        e.preventDefault()
        const number = (v) => (v === "" ? undefined : Number(v))
        const label = p?.label ?? String(Math.max(0, ...c.phases.map((x) => Number.parseInt(x.label, 10) || 0)) + 1)
        const files = form.files.split(/[,\n]/).map((f) => f.trim()).filter(Boolean)
        const mine = form.kind === "mine"
        const one = { id: p?.id ?? "new", label, title: form.title, prompt: form.prompt, files, filesFrom: p && form.files === start.files ? p.filesFrom : undefined, after: form.after, mode: form.kind === "read" ? "read" : "auto", minutes: number(form.minutes), retries: number(form.retries), check: form.check.trim() || undefined, work: form.work || undefined, tokens: number(form.tokens), micro: form.dollars === "" ? undefined : Math.round(Number(form.dollars) * 1e6), review: form.review || undefined, mine: mine || undefined, alone: form.alone || undefined }
        const phases = [...c.phases]
        phases[at] = one
        send(asSent(phases), `p${at + 1}`)
      }
      const move = (by) => {
        const phases = [...c.phases]
        phases.splice(at + by, 0, ...phases.splice(at, 1))
        send(asSent(phases), `p${at + by + 1}`)
      }
      const others = c.phases.filter((x) => x !== p)
      const mine = form.kind === "mine"
      return h(
        "form",
        { className: "kh-page-sec", style: { gap: 14 }, onSubmit: save, "aria-label": p ? `Phase ${p.label}` : "New phase" },
        h("div", { className: "kh-ca-line" }, h("h2", null, p ? `Phase ${p.label}` : "New phase"), h(Btn, { kind: "quiet", onClick: () => done(null) }, "Close")),
        p ? h(Waits, { c, p }) : null,
        h(Field, { label: "Title" }, h("input", { className: "kh-page-ctl", maxLength: 140, value: form.title, onChange: set("title") })),
        h(Field, { label: mine ? "What you do in this step" : "What the session is asked to do" }, h("textarea", { className: "kh-page-ctl kh-ca-prompt", required: true, maxLength: 24000, value: form.prompt, onChange: set("prompt") })),
        h(Field, { label: "Who does it" }, h("select", { className: "kh-page-ctl", value: form.kind, onChange: set("kind") }, h("option", { value: "auto" }, "A session that builds, in its own copy"), h("option", { value: "read" }, "A session that only reads and reports"), h("option", { value: "mine" }, "You, by hand"))),
        mine ? null : h(Field, { label: form.kind === "read" ? "Files it reads" : "Files and folders it may change", hint: p?.filesFrom === "text" && form.files === start.files ? "Kriya found these in the text. Change them if they aren't right." : "Separate them with commas. Without a list the phase runs alone. A single dot means any file." }, h("textarea", { className: "kh-page-ctl", style: { minHeight: 68 }, value: form.files, placeholder: "src/api, tests/api.test.js", onChange: set("files") })),
        others.length ? h("fieldset", { className: "kh-ca-ticks" }, h("legend", null, "Comes after"), ...others.map((x) => h(Tick, { key: x.id, on: form.after.includes(x.id), set: (on) => setForm({ ...form, after: on ? [...form.after, x.id] : form.after.filter((id) => id !== x.id) }) }, `${x.label}. ${x.title}`))) : null,
        mine ? null : h(Tick, { on: form.alone, set: set("alone") }, "Run this phase alone"),
        form.kind === "auto" ? h(Tick, { on: form.review, set: set("review") }, "Let me look before its change is joined") : null,
        mine
          ? null
          : h(
              "details",
              { className: "kh-page-more" },
              h("summary", null, "Check and limits"),
              h(
                "div",
                { className: "kh-page-grid", style: { marginTop: 6 } },
                form.kind === "auto" ? h("div", { className: "kh-page-wide" }, h(Field, { label: "Check command", hint: "Empty: the project's own check." }, h("input", { className: "kh-page-ctl", value: form.check, placeholder: "npm test", onChange: set("check") }))) : null,
                h(Field, { label: "Minutes at most" }, h("input", { className: "kh-page-ctl", type: "number", min: 1, max: 600, required: true, value: form.minutes, onChange: set("minutes") })),
                h(Field, { label: "Tries after the first" }, h("input", { className: "kh-page-ctl", type: "number", min: 0, max: 3, required: true, value: form.retries, onChange: set("retries") })),
                h(Field, { label: "Tokens at most" }, h("input", { className: "kh-page-ctl", type: "number", min: 1000, value: form.tokens, placeholder: "No limit", onChange: set("tokens") })),
                h(Field, { label: "Dollars at most" }, h("input", { className: "kh-page-ctl", type: "number", min: 0.01, step: 0.01, value: form.dollars, placeholder: "No limit", onChange: set("dollars") })),
                h(Field, { label: "Work mode" }, h("select", { className: "kh-page-ctl", value: form.work, onChange: set("work") }, h("option", { value: "" }, "Kriya picks"), ...works.map((w) => h("option", { key: w, value: w }, w)))),
              ),
            ),
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        h(
          "div",
          { className: "kh-page-row" },
          h("button", { type: "submit", className: "kh-page-btn primary", disabled: Boolean(busy) || (p && !changed) }, busy ? "Saving…" : p ? (changed ? "Save phase" : "Saved") : "Add phase"),
          p && at > 0 ? h(Btn, { kind: "quiet", disabled: Boolean(busy || changed), onClick: () => move(-1) }, "Move up") : null,
          p && at < c.phases.length - 1 ? h(Btn, { kind: "quiet", disabled: Boolean(busy || changed), onClick: () => move(1) }, "Move down") : null,
          p && c.phases.length > 1 ? h(Sure, { label: "Remove", sure: "Remove this phase", disabled: Boolean(busy), onSure: () => send(asSent(c.phases.filter((x) => x !== p).map((x) => ({ ...x, after: x.after.filter((id) => id !== p.id) }))), null) }) : null,
        ),
      )
    }

    function Limits({ c, act, busy }) {
      const [form, setForm] = useState({ tokens: String(c.limits.tokens ?? ""), dollars: c.limits.micro ? String(c.limits.micro / 1e6) : "" })
      const limits = { ...(form.tokens !== "" && { tokens: Number(form.tokens) }), ...(form.dollars !== "" && { micro: Math.round(Number(form.dollars) * 1e6) }) }
      const same = JSON.stringify(limits) === JSON.stringify({ ...(c.limits.tokens && { tokens: c.limits.tokens }), ...(c.limits.micro && { micro: c.limits.micro }) })
      return h(
        "details",
        { className: "kh-page-more" },
        h("summary", null, "Limits for the whole campaign"),
        h(
          "form",
          { className: "kh-page-grid", style: { marginTop: 6, alignItems: "end" }, onSubmit: (e) => (e.preventDefault(), act({ action: "limits", id: c.id, limits })) },
          h(Field, { label: "Tokens at most" }, h("input", { className: "kh-page-ctl", type: "number", min: 1, value: form.tokens, placeholder: "No limit", onChange: (e) => setForm({ ...form, tokens: e.target.value }) })),
          h(Field, { label: "Dollars at most" }, h("input", { className: "kh-page-ctl", type: "number", min: 0.01, step: 0.01, value: form.dollars, placeholder: "No limit", onChange: (e) => setForm({ ...form, dollars: e.target.value }) })),
          h("button", { type: "submit", className: "kh-page-btn", disabled: Boolean(busy) || same }, same ? "Saved" : "Save limits"),
        ),
      )
    }

    /** What stands in the way of a start, or is good to know; read again when the plan changes */
    function Ready({ c, blockedBy, setStop }) {
      const [list, setList] = useState(null)
      const [error, setError] = useState("")
      const key = JSON.stringify([c.phases.map((p) => [p.check, p.mode, p.mine, p.work, p.tokens, p.micro]), c.limits])
      useEffect(() => {
        let here = true
        call({ action: "ready", id: c.id }).then((a) => here && (setList(a.ready), setStop(a.ready.some((r) => r.stop)), setError("")), (e) => here && setError(e.message))
        return () => void (here = false)
      }, [c.id, key, blockedBy, setStop])
      if (error) return h("p", { className: "kh-page-err", role: "alert" }, error)
      if (!list) return h("p", { className: "kh-page-dim" }, "Looking at the project…")
      const sorted = [...list].sort((a, b) => Number(Boolean(b.stop)) - Number(Boolean(a.stop)))
      return h("ul", { className: "kh-ca-ready" }, ...(sorted.length ? sorted : [{ id: "ok", text: "Ready: the project is committed, its check is known and limits are set.", ok: true }]).map((r, i) => h("li", { key: `${r.id}${i}`, className: r.stop ? "stop" : r.ok ? "ok" : "" }, h("span", null, r.stop ? h("b", { style: { fontWeight: 560 } }, "Can't start: ") : null, r.text))))
    }

    /* ─────────────────────────── one campaign ─────────────────────────── */

    const LOG = { started: "started", paused: "paused by you", resumed: "resumed", cancelled: "cancelled", finished: "finished", "tried again": "was started again by you", done: "is done", skipped: "was skipped", edited: "was edited", planned: "The plan was written" }
    const logText = (l, c) => {
      const p = l.phase && c.phases.find((x) => x.id === l.phase)
      const needs = /^needs you: (\w+)/.exec(l.what)
      const again = /^tries again: (\w+)/.exec(l.what)
      const what = needs ? `waits for you: ${REASON[needs[1]]?.[0].toLowerCase()}` : again ? `tries again: ${REASON[again[1]]?.[0].toLowerCase()}` : (LOG[l.what] ?? l.what)
      return p ? `Phase ${p.label} ${what}` : what[0].toUpperCase() + what.slice(1)
    }

    function Campaign({ c, data }) {
      const { busy, error, act } = useAct()
      const draft = c.status === "draft"
      const live = c.status === "running" || c.status === "paused"
      const first = () => c.phases.find((p) => p.id === store.phase)?.id ?? c.phases.find((p) => p.state === "needs")?.id ?? null
      const [picked, setPicked] = useState(first)
      const [view, setView] = useState("plan")
      const [stop, setStop] = useState(true)
      const [unsaved, setUnsaved] = useState(false)
      const [warn, setWarn] = useState("")
      const side = useRef(null)
      const page = useRef(null)
      const by = useRef(false)
      const p = c.phases.find((x) => x.id === picked)
      const pick = (id) => {
        if (unsaved) return setWarn("Save this phase first, or close it to leave it as it was.")
        setWarn("")
        by.current = true
        setPicked(id)
      }
      const close = (id = null) => {
        setWarn("")
        setUnsaved(false)
        const was = picked
        setPicked(id)
        if (!id && was) setTimeout(() => page.current?.querySelector(`[data-phase="${was}"]`)?.focus(), 0)
      }
      // Under the plan on a narrow page: brought into view when the person picked it
      useEffect(() => {
        if (!picked || !by.current || !side.current) return
        by.current = false
        const box = side.current.getBoundingClientRect()
        if (box.top > window.innerHeight - 160 || box.top < 0) side.current.scrollIntoView({ block: "start" })
      }, [picked])
      const [tone, word] = statusOf(c)
      const use = c.use
      const cost = spent(use)
      const fact = (name, value, small) => h("div", null, h("dt", null, name), h("dd", null, value, small ? h("small", null, small) : null))
      const id = c.id
      const serial = c.phases.length > 1 && c.phases.filter((x) => !x.mine).every((x) => x.alone)
      const running = c.phases.filter((x) => x.state === "running").length
      return h(
        React.Fragment,
        null,
        h(Btn, { kind: "quiet kh-ca-back", onClick: () => open(null) }, "‹ All campaigns"),
        h(
          "header",
          { className: "kh-page-head" },
          h("div", null, h("h1", { style: { overflowWrap: "anywhere" } }, c.title), h("div", { className: "kh-page-row" }, h(Tag, { tone }, word), h("span", { className: "kh-page-dim", title: c.project }, folderName(c.project)), c.phases.length ? h("span", { className: "kh-page-dim" }, draft ? `${plural(c.phases.length, "phase")}, ${c.plan.widest > 1 ? `up to ${c.plan.widest} at the same time` : "one after another"}` : tally(c)) : null)),
          h(
            "div",
            { className: "kh-page-row" },
            c.status === "running" ? h(Btn, { disabled: Boolean(busy), onClick: () => act({ action: "pause", id }) }, busy === "pause" ? "Pausing…" : "Pause") : null,
            c.status === "paused" ? h(Btn, { kind: "primary", disabled: Boolean(busy), onClick: () => act({ action: "resume", id }) }, busy === "resume" ? "Resuming…" : "Resume") : null,
            live && c.tip !== c.base?.head ? h(Btn, { kind: "quiet", disabled: Boolean(busy), title: "Puts what is joined so far on a new branch", onClick: () => act({ action: "branch", id }) }, busy === "branch" ? "Saving…" : "Save branch so far") : null,
            live || c.status === "planning" ? h(Sure, { label: "Cancel", sure: running ? `Cancel and end ${plural(running, "session")}` : "Cancel this campaign", disabled: Boolean(busy), onSure: () => act({ action: "cancel", id }) }) : null,
            draft && c.phases.length ? h(Btn, { kind: "primary", disabled: Boolean(busy || stop || unsaved), title: unsaved ? "Save the open phase first" : undefined, onClick: () => act({ action: "start", id }, async () => (close(), poll())) }, busy === "start" ? "Starting…" : "Start campaign") : null,
            ["draft", "finished", "cancelled"].includes(c.status) ? h(Sure, { label: draft ? "Delete draft" : "Remove", sure: draft ? "Delete this draft" : "Remove its record and session logs", disabled: Boolean(busy), onSure: () => act({ action: "remove", id }, () => open(null)) }) : null,
          ),
        ),
        error ? h(Alert, { bad: true }, error) : null,
        c.hold ? h(Alert, { action: null }, `Paused: ${c.hold.text} Change the limit below, then resume.`) : null,
        c.status === "paused" && running ? h(Alert, null, `${plural(running, "phase")} still running will end first. Nothing new starts.`) : null,
        c.trouble ? h(Alert, { bad: true }, `${c.trouble} The work is safe under ${`refs/kriya-campaigns/${id}`}.`) : null,
        c.status === "finished" && c.final && !c.final.ok
          ? h("section", { className: "kh-page-card wait" }, h("h2", null, "The project's check fails on the finished branch"), h("p", null, h("code", null, c.final.command), " failed when it ran on all phases together. Each phase passed its own check. Look at it before you merge."), h("pre", { className: "kh-page-pre", tabIndex: 0 }, c.final.output || "It said nothing."), c.seen ? null : h("div", null, h(Btn, { disabled: Boolean(busy), onClick: () => act({ action: "seen", id }) }, "I have seen it")))
          : null,
        c.branch
          ? h("section", { className: "kh-page-card" }, h("h2", null, c.status === "finished" ? "Ready to merge" : "On a branch so far"), h("p", null, "The work is on the new branch ", h("code", null, c.branch.name), ". Your own branch wasn't touched and nothing was pushed."), h("p", { className: "kh-page-dim" }, "Look at it with ", h("code", null, `git log ${c.base.branch ?? c.base.head.slice(0, 10)}..${c.branch.name}`), " and merge it when you are happy with it."))
          : c.status === "finished"
            ? h("section", { className: "kh-page-card" }, h("h2", null, "Finished"), h("p", null, "No phase changed a file, so there is no branch."))
            : null,
        c.status === "planning"
          ? h("section", { className: "kh-page-card", role: "status" }, h("h2", null, h(Mark, { state: "running" }), "A session is reading the project and writing the plan"), h("p", null, "It can't change anything. When it is done you look the plan over, change what you like, and start it. This usually takes a few minutes."), h("pre", { className: "kh-page-pre" }, c.goal))
          : null,
        draft && !c.phases.length
          ? h("section", { className: "kh-page-card wait" }, h("h2", null, "The plan couldn't be written"), h("pre", { className: "kh-page-pre", tabIndex: 0 }, c.planError ?? ""), h("p", { className: "kh-page-dim" }, "Add the phases yourself, or delete this draft and start again."), h("pre", { className: "kh-page-pre", tabIndex: 0 }, c.goal))
          : null,
        draft && c.phases.length ? h("section", { className: "kh-page-card", "aria-label": "Before you start" }, h("h2", null, "Before you start"), h(Ready, { c, blockedBy: data.blocked, setStop }), c.leftOut?.length || c.notes?.length ? h("details", { className: "kh-page-more" }, h("summary", null, `${plural((c.leftOut?.length ?? 0) + (c.notes?.length ?? 0), "thing")} Kriya read differently or left out`), h("ul", { className: "kh-ca-why" }, ...[...(c.notes ?? []), ...(c.leftOut ?? []).map((t) => `Left out: ${t}`)].map((t, i) => h("li", { key: i, className: "kh-page-dim" }, t)))) : null, h(Limits, { c, act, busy })) : null,
        c.started
          ? h(
              "section",
              { className: "kh-page-card", "aria-label": "So far" },
              h(Segments, { phases: c.phases }),
              h("dl", { className: "kh-ca-facts" }, fact("Time", timeText((c.ended ?? data.now) - c.started), `${timeText(c.phases.reduce((n, x) => n + x.ms, 0))} of sessions and checks`), fact("Tokens", use ? count(use.tokens) : "Not counted", c.limits.tokens ? `of ${count(c.limits.tokens)}` : use ? plural(use.requests, "request") : null), fact("Cost", cost[0], [...cost.slice(1), c.limits.micro && `of ${money(c.limits.micro)}`].filter(Boolean).join(", ")), fact("Started", clock(c.started), c.base.branch ? `from ${c.base.branch}` : null)),
              c.broken ? h("p", { className: "kh-page-err" }, "Part of the usage records can't be read, so tokens and cost are at least this much.") : null,
              live ? h(Limits, { c, act, busy }) : null,
            )
          : null,
        c.phases.length
          ? h(
              "section",
              { className: "kh-page-sec", ref: page, "aria-label": "Phases" },
              h(
                "div",
                { className: "kh-page-bar" },
                h("h2", null, "Phases"),
                h(
                  "div",
                  { className: "kh-page-row" },
                  c.started ? h("div", { className: "kh-page-seg", role: "group", "aria-label": "Show the phases as" }, ...[["plan", "Plan"], ["time", "Timeline"]].map(([k, label]) => h("button", { key: k, type: "button", "aria-pressed": view === k, onClick: () => setView(k) }, label))) : null,
                  draft && c.phases.length > 1 ? h(Tick, { on: serial, disabled: Boolean(busy || unsaved), set: (on) => act({ action: "save", id, phases: asSent(c.phases).map((x) => ({ ...x, alone: on && !x.mine ? true : undefined })) }) }, "One at a time") : null,
                  draft ? h(Btn, { disabled: unsaved, onClick: () => pick("new") }, "Add phase") : null,
                ),
              ),
              warn ? h(Alert, null, warn) : null,
              h(
                "div",
                { className: p || picked === "new" ? "kh-ca-two" : "" },
                h("div", { style: { minWidth: 0 } }, view === "time" && c.started ? h(Times, { c, now: data.now, picked, pick }) : h(Plan, { c, picked, pick }), h("p", { className: "kh-page-dim", style: { marginTop: 14 } }, picked ? c.plan.looked : `Pick a phase to see ${draft ? "and change what it does, and " : "what it did, and "}why it waits. ${c.plan.looked}`)),
                p || picked === "new" ? h("section", { ref: side, className: "kh-page-card kh-ca-side", "aria-label": p ? `Phase ${p.label}` : "New phase" }, draft ? h(Edit, { key: `${picked}${p ? JSON.stringify(asSent([p])) : ""}`, c, p, works: data.works, done: close, dirty: setUnsaved }) : p ? h(Phase, { key: p.id, c, p, counted: data.counted, close: () => close() }) : null) : null,
              ),
            )
          : draft
            ? h("section", { className: "kh-page-card kh-ca-side" }, h(Edit, { key: "new", c, p: undefined, works: data.works, done: close, dirty: setUnsaved }))
            : null,
        c.goal && c.phases.length ? h("details", { className: "kh-page-more" }, h("summary", null, "What the campaign is for"), h("pre", { className: "kh-page-pre", tabIndex: 0 }, c.goal)) : null,
        c.log?.length > 1 ? h("details", { className: "kh-page-more" }, h("summary", null, "What happened"), h("ol", { className: "kh-ca-why" }, ...[...c.log].reverse().slice(0, 100).map((l, i) => h("li", { key: `${l.at}${i}`, className: "kh-page-dim" }, `${when(l.at)}: ${logText(l, c)}`)))) : null,
      )
    }

    /* ─────────────────────────── a new campaign ─────────────────────────── */

    const EXAMPLE = `# Accounts

## Phase 1: Store the users
Files: src/users.js, migrations
Make the users table and the functions that read and write it.

## Phase 2: Sign in
Files: src/sign-in.js
After: 1
…`

    function New({ projects, close }) {
      const [form, setForm] = useState({ project: projects[0] ?? OTHER, other: "", from: "text", text: "", file: "", goal: "", title: "" })
      const { busy, error, act, setError } = useAct()
      const box = useRef(null)
      useEffect(() => box.current?.focus(), [])
      const put = (more) => (setError(""), setForm({ ...form, ...more }))
      const set = (key) => (e) => put({ [key]: e.target.value })
      const submit = (e) => {
        e.preventDefault()
        const project = (form.project === OTHER ? form.other : form.project).trim()
        const from = form.from === "text" ? { text: form.text } : form.from === "file" ? { file: form.file.trim() } : { goalOnly: form.goal }
        act({ action: "create", project, ...(form.title.trim() && { title: form.title }), ...from }, ({ id }) => (close(), open(id)))
      }
      const tab = (id, label) => h("button", { key: id, type: "button", "aria-pressed": form.from === id, onClick: () => put({ from: id }) }, label)
      return h(
        "form",
        { className: "kh-page-card", style: { gap: 14, padding: 20 }, onSubmit: submit, "aria-label": "New campaign", onKeyDown: (e) => e.key === "Escape" && !busy && close() },
        h("h2", null, "New campaign"),
        h(
          "div",
          { className: "kh-page-grid" },
          h(Field, { label: "Project" }, h("select", { ref: box, className: "kh-page-ctl", value: form.project, onChange: set("project") }, ...projects.map((p) => h("option", { key: p, value: p }, folderName(p))), h("option", { value: OTHER }, "Another folder…"))),
          form.project === OTHER ? h(Field, { label: "Folder path" }, h("input", { className: "kh-page-ctl", required: true, placeholder: "/Users/you/code/app", value: form.other, onChange: set("other") })) : null,
          h(Field, { label: "Name (optional)" }, h("input", { className: "kh-page-ctl", maxLength: 120, value: form.title, onChange: set("title") })),
        ),
        h("div", { className: "kh-page-seg", role: "group", "aria-label": "Start from", style: { alignSelf: "flex-start" } }, tab("text", "My phases"), tab("file", "A document"), tab("goal", "Just a goal")),
        form.from === "text" ? h(Field, { label: "Paste the whole plan", hint: "A heading for each phase is enough: \"Phase 1: …\". Lines like Files:, After:, Check: and Mode: are understood, and you can add them on the next page." }, h("textarea", { className: "kh-page-ctl kh-ca-paste", required: true, value: form.text, placeholder: EXAMPLE, onChange: set("text") })) : null,
        form.from === "file" ? h(Field, { label: "Document in the project", hint: "A roadmap or design document with a heading for each phase." }, h("input", { className: "kh-page-ctl", required: true, placeholder: "docs/ROADMAP.md", value: form.file, onChange: set("file") })) : null,
        form.from === "goal" ? h(Field, { label: "What should be there at the end?", hint: "A session reads the project and writes the plan; that uses your model. Nothing is built before you have looked the plan over and started it." }, h("textarea", { className: "kh-page-ctl", required: true, maxLength: 4000, value: form.goal, onChange: set("goal") })) : null,
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        h("div", { className: "kh-page-row" }, h("button", { type: "submit", className: "kh-page-btn primary", disabled: Boolean(busy) }, busy ? "Reading…" : form.from === "goal" ? "Write the plan" : "Read the plan"), h(Btn, { kind: "quiet", disabled: Boolean(busy), onClick: close }, "Close"), form.from === "goal" ? null : h("span", { className: "kh-page-dim" }, "Nothing starts yet.")),
      )
    }

    /* ─────────────────────────── keeping awake ─────────────────────────── */

    const awakeWord = (a) => (a.held ? "Keeping this computer awake" : a.mode === "off" ? "Keep awake is off" : a.working.length ? "Not kept awake" : "Awake while work runs")
    function Awake({ awake }) {
      const [form, setForm] = useState({ mode: awake.mode, floor: String(awake.floor) })
      const { busy, error, act } = useAct()
      const save = (next) => {
        setForm(next)
        const floor = Number(next.floor)
        if (Number.isInteger(floor) && floor >= 5 && floor <= 90) act({ action: "awake", mode: next.mode, floor })
      }
      return h(
        "section",
        { className: "kh-page-card", id: "kh-ca-awake", "aria-label": "Keep awake" },
        h("h2", null, awakeWord(awake)),
        h("p", null, awake.held ? `Since ${clock(awake.since)}, because ${and(awake.working.map((w) => ({ campaigns: "a campaign", automations: "an automation" })[w] ?? w))} is running. It may sleep again the moment nothing runs, or Kriya closes.` : awake.why),
        h(
          "div",
          { className: "kh-page-grid" },
          h(Field, { label: "While work runs, keep this computer awake" }, h("select", { className: "kh-page-ctl", value: form.mode, disabled: Boolean(busy), onChange: (e) => save({ ...form, mode: e.target.value }) }, h("option", { value: "on" }, "Yes"), h("option", { value: "plugged" }, "Only when plugged in"), h("option", { value: "off" }, "No"))),
          form.mode === "on" ? h(Field, { label: "On battery, let it sleep below (%)" }, h("input", { className: "kh-page-ctl", type: "number", min: 5, max: 90, value: form.floor, onChange: (e) => save({ ...form, floor: e.target.value }) })) : null,
        ),
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        h("p", { className: "kh-page-dim" }, [awake.percent === null ? null : `Battery ${awake.percent}%, ${awake.plugged ? "plugged in" : "not plugged in"}.`, ...awake.limits, "No setting of your system is changed."].filter(Boolean).join(" ")),
      )
    }

    /* ──────────────────────────────── page ──────────────────────────────── */

    const RANK = { running: 0, paused: 1, planning: 2, draft: 3, finished: 4, cancelled: 5 }

    function Card({ c, now }) {
      const [tone, word] = statusOf(c)
      const running = c.phases.filter((p) => p.state === "running")
      const cost = spent(c.use)
      return h(
        "li",
        { className: "kh-page-card kh-ca-card" },
        h("div", { className: "kh-ca-line" }, h("button", { type: "button", className: "kh-ca-open", onClick: () => open(c.id), "aria-label": `Open ${c.title}: ${word}` }, c.title), h(Tag, { tone }, word)),
        c.phases.length ? h(Segments, { phases: c.phases }) : null,
        h("span", { className: "kh-page-dim" }, [folderName(c.project), c.status === "draft" ? (c.phases.length ? plural(c.phases.length, "phase") : "The plan couldn't be written") : c.phases.length ? tally(c) : null].filter(Boolean).join(" · ")),
        running.length ? h("span", null, running.slice(0, 3).map((p) => `${p.label}. ${p.title}`).join("; ") + (running.length > 3 ? ` and ${running.length - 3} more` : "")) : null,
        c.started ? h("span", { className: "kh-page-dim" }, [timeText((c.ended ?? now) - c.started), c.use ? `${count(c.use.tokens)} tokens` : null, c.use?.requests ? cost.join(", ") : null, c.branch ? `on ${c.branch.name}` : null].filter(Boolean).join(" · ")) : h("span", { className: "kh-page-dim" }, `Made ${when(c.created)}`),
      )
    }

    function Needs({ c, p }) {
      const text = p ? `Phase ${p.label}, ${p.title}: ${REASON[p.reason]?.[0].toLowerCase()}` : c.hold ? `Paused: ${c.hold.text}` : "The project's check fails on the finished branch"
      return h("li", { className: "kh-page-card kh-ca-need wait" }, h("div", null, h("h3", null, text), h("span", { className: "kh-page-dim" }, `${folderName(c.project)} · ${c.title}`)), h(Btn, { "aria-label": `Open ${c.title}: ${text}`, onClick: () => open(c.id, p?.id) }, "Open"))
    }

    function Overview({ data, projects }) {
      const [adding, setAdding] = useState(false)
      const [awake, setAwake] = useState(false)
      const [project, setProject] = useState("")
      const [notify, setNotify] = useState(() => localStorage.getItem(NOTIFY_KEY) === "on")
      const [error, setError] = useState("")
      const { act, busy } = useAct()
      const add = useRef(null)
      const used = [...new Set(data.campaigns.map((c) => c.project))]
      const picked = used.includes(project) ? project : ""
      const mine = data.campaigns.filter((c) => !picked || c.project === picked).sort((a, b) => RANK[a.status] - RANK[b.status])
      const needs = mine.filter((c) => c.attention).flatMap((c) => {
        const phases = ["running", "paused"].includes(c.status) ? c.phases.filter((p) => p.state === "needs") : []
        return [...phases.map((p) => ({ c, p })), ...(phases.length < c.attention ? [{ c }] : [])]
      })
      const groups = [["Going on", ["running", "paused", "planning"]], ["Drafts", ["draft"]], ["Ended", ["finished", "cancelled"]]]
      const toggle = async (on) => {
        setError("")
        if (on && typeof Notification === "undefined") return setError("This browser can't show notifications.")
        if (on && Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") return setError("Notifications are blocked for this page in your browser.")
        localStorage.setItem(NOTIFY_KEY, on ? "on" : "off")
        setNotify(on)
      }
      return h(
        React.Fragment,
        null,
        h(
          "header",
          { className: "kh-page-head" },
          h("div", null, h("h1", null, LABEL), h("p", { className: "kh-page-sub" }, "Give Kriya a whole plan. Each phase runs in a fresh session on its own copy, is checked, and is joined on a new branch. You are asked only when it needs you.")),
          h("div", { className: "kh-page-row" }, h(Btn, { "aria-expanded": awake, "aria-controls": "kh-ca-awake", onClick: () => setAwake(!awake) }, h("span", { className: `kh-page-tag ${data.awake.held ? "run" : ""}`, style: { padding: 0, background: "none", color: "inherit", fontSize: "inherit" } }, awakeWord(data.awake))), adding ? null : h("button", { ref: add, type: "button", className: "kh-page-btn primary", onClick: () => setAdding(true) }, "New campaign")),
        ),
        data.blocked ? h(Alert, null, `Campaigns don't run here now: ${data.blocked}. You can still write and look at plans.`) : !data.runner && data.campaigns.some((c) => c.status === "running") ? h(Alert, { bad: true }, "Nothing is running these campaigns right now. If this stays, close Kriya and open it again.") : null,
        ...data.damaged.map((d) => h("div", { key: d.id }, h(Alert, { bad: true, action: h(Btn, { disabled: Boolean(busy), onClick: () => act({ action: "remove", id: d.id }) }, "Put it aside") }, d.reason))),
        error ? h(Alert, { bad: true }, error) : null,
        awake ? h(Awake, { awake: data.awake }) : null,
        adding ? h(New, { projects, close: () => (setAdding(false), setTimeout(() => add.current?.focus(), 0)) }) : null,
        used.length > 1 ? h("div", { className: "kh-page-seg", role: "group", "aria-label": "Show one project", style: { alignSelf: "flex-start" } }, ...["", ...used].map((p) => h("button", { key: p, type: "button", title: p || undefined, "aria-pressed": picked === p, onClick: () => setProject(p) }, p ? folderName(p) : "All projects"))) : null,
        needs.length ? h("section", { className: "kh-page-sec", "aria-label": "Needs you" }, h("h2", null, "Needs you", h("span", { className: "kh-page-dim" }, needs.length)), h("ul", { className: "kh-page-list" }, ...needs.map(({ c, p }) => h(Needs, { key: `${c.id}${p?.id ?? ""}`, c, p })))) : null,
        ...groups.map(([name, statuses]) => {
          const list = mine.filter((c) => statuses.includes(c.status))
          const running = list.flatMap((c) => c.phases).filter((p) => p.state === "running").length
          return list.length ? h("section", { key: name, className: "kh-page-sec", "aria-label": name }, h("h2", null, name, h("span", { className: "kh-page-dim" }, name === "Going on" ? `${running} of ${plural(data.cap, "session")} in use${data.local ? ", because the model runs on this computer" : ""}` : list.length)), h("ul", { className: "kh-page-cards" }, ...list.map((c) => h(Card, { key: c.id, c, now: data.now })))) : null
        }),
        !data.campaigns.length && !adding ? h("div", { className: "kh-page-empty" }, h("b", null, "No campaigns yet"), h("p", null, "Paste a plan with its phases, point to a roadmap in the project, or describe a goal. Kriya works out which phases must wait for each other and which can run at the same time, and shows you before anything starts."), h(Btn, { onClick: () => setAdding(true) }, "New campaign")) : null,
        h(Tick, { on: notify, set: toggle }, "Notify me on this computer when a phase needs me or a campaign finishes"),
      )
    }

    const NO_WORKSPACES = Object.freeze({ items: [] })
    function makePage(ctx) {
      const list = ctx?.workspaces?.list
      const watch = (fn) => list?.subscribe(fn) ?? (() => {})
      const read = () => list?.getSnapshot() ?? NO_WORKSPACES
      return function CampaignsPage() {
        const { data, error, id } = useStore()
        const opened = useSyncExternalStore(watch, read)
        useEffect(() => {
          store.open++
          poll()
          return () => void store.open--
        }, [])
        const projects = useMemo(() => [...new Set([...opened.items.map((w) => w.path), ...(data?.campaigns ?? []).map((c) => c.project)])], [data, opened])
        const one = id && data?.one?.id === id ? data.one : null
        return h(
          "section",
          { className: "kh-page kh-ca", "aria-label": LABEL },
          h(
            "div",
            { className: "kh-page-in" },
            error ? h(Alert, { bad: true, action: h(Btn, { onClick: poll }, "Try again") }, data ? `This page may be out of date: ${error}` : `Couldn't load your campaigns: ${error}`) : null,
            one ? h(Campaign, { key: one.id, c: one, data }) : !data || id ? (error && !data ? h("h1", null, LABEL) : h(React.Fragment, null, h("h1", null, LABEL), h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })))) : h(Overview, { data, projects }),
          ),
        )
      }
    }

    function CampaignsIcon({ size = 20 }) {
      const { data } = useStore()
      const n = (data?.campaigns ?? []).reduce((sum, c) => sum + c.attention, 0)
      return h(
        "span",
        { style: { position: "relative", display: "inline-flex" }, "aria-label": n ? `${LABEL}, ${n} waiting` : LABEL },
        h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("circle", { cx: 12, cy: 4.5, r: 2.2 }), h("circle", { cx: 6, cy: 12, r: 2.2 }), h("circle", { cx: 18, cy: 12, r: 2.2 }), h("circle", { cx: 12, cy: 19.5, r: 2.2 }), h("path", { d: "M10.5 6.2 7.4 10M13.5 6.2l3.1 3.8M7.4 14l3.1 3.8M16.6 14l-3.1 3.8" })),
        n ? h("span", { className: "kh-ca-badge" }, String(Math.min(n, 99))) : null,
      )
    }

    const inject = ["slots", "workspaces"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-campaigns: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, makePage(ctx)))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.65, label: LABEL }, CampaignsIcon))
    }

    return { apply, inject, makePage, CampaignsIcon, Campaign, Overview, Plan, place, statusOf, phaseWord, spent, asSent, notify, store, REASON, API, PANEL_ID, LABEL }
  },
})
