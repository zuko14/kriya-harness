// Activity & cost, browser half (Harness 4.x H4-40; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// ACTIVITY_COST_SPEC.md): a page (sidebar entry beside Run board and Automations) of what every session used,
// what it cost and how its tasks ended. One row of filters scopes everything under it; each row of "Where it went"
// opens what is inside it: a project's sessions, a session's tasks, a task's models. Reported money, Kriya's
// estimates and requests without a price stay three things, and what couldn't be read is said at the top. The
// picture and the table for sharing leave out money and project names until the person ticks them, and are made
// here in the browser. Shared page styles: plugins/brand (`.kh-page`).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-stats",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-stats"
    const PANEL_ID = "kriya-stats"
    const LABEL = "Activity & cost"
    const API = "api/kriya.stats"
    const REFRESH_MS = 15000

    // Chart colours, checked for both sheets with the dataviz palette validator (lightness, chroma, colour blindness, contrast)
    const CSS = `
.kh-st { --st-1: #008A7E; --st-2: #C4602A; --st-3: #4767C9; --st-4: #A67C12; --st-none: #8D9A98; --st-h1: #7FB4AE; --st-h2: #559792; --st-h3: #327772; --st-h4: #194F4E; container-type: inline-size; }
[data-ds-dark-theme] .kh-st { --st-1: #17A598; --st-2: #D47A35; --st-3: #7A8BEE; --st-4: #B5941F; --st-none: #6F807F; --st-h1: #2B5F5C; --st-h2: #3A827D; --st-h3: #55AAA2; --st-h4: #8ADCD3; }
.kh-page.kh-st .kh-page-seg > button { min-height: 44px; }
.kh-st-filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.kh-st-filters > select.kh-page-ctl { width: auto; flex: 0 1 180px; }
.kh-st-chip { padding: 0 8px 0 14px; max-width: 100%; }
.kh-st-chip > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-st-x { font-size: 18px; line-height: 1; padding: 0 5px; color: var(--dsw-alias-label-secondary); }
.kh-st-body { display: flex; flex-direction: column; gap: 24px; transition: opacity .16s; min-width: 0; }
.kh-st-body.busy { opacity: .55; }
.kh-page-card.kh-st-card { padding: 20px 22px; gap: 14px; }
.kh-st-hero { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 20px 40px; align-items: start; }
.kh-st-sum { display: flex; flex-direction: column; min-width: 0; }
.kh-st-big { font-family: var(--dsw-font-family-brand); font-size: 56px; line-height: 62px; font-weight: 380; font-variation-settings: "opsz" 72; letter-spacing: -0.03em; overflow-wrap: anywhere; }
.kh-st-big.words { font-size: 32px; line-height: 40px; letter-spacing: -0.02em; }
.kh-st-facts { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 24px; }
.kh-st-facts div { min-width: 0; }
.kh-st-facts dt { color: var(--dsw-alias-label-secondary); font-size: 13px; }
.kh-st-facts dd { margin: 0; font-size: 18px; line-height: 26px; font-weight: 560; letter-spacing: -0.015em; }
.kh-st-facts dd small { display: block; font-size: 13px; line-height: 18px; font-weight: 400; letter-spacing: 0; color: var(--dsw-alias-label-secondary); }
.kh-st-split { display: flex; gap: 2px; height: 10px; }
.kh-st-split i { min-width: 3px; border-radius: 2px; }
.kh-st-split i:first-child { border-radius: 5px 2px 2px 5px; }
.kh-st-split i:last-child { border-radius: 2px 5px 5px 2px; }
.kh-st-split i:only-child { border-radius: 5px; }
.kh-st-key { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 18px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.kh-st-key li { display: inline-flex; align-items: center; gap: 7px; }
.kh-st-key i { flex: none; width: 10px; height: 10px; border-radius: 3px; }
.kh-st .c1 { background: var(--st-1); } .kh-st .c2 { background: var(--st-2); } .kh-st .c3 { background: var(--st-3); } .kh-st .c4 { background: var(--st-4); }
.kh-st .c0 { background: repeating-linear-gradient(135deg, var(--st-none) 0 2px, transparent 2px 4px); box-shadow: inset 0 0 0 1px var(--st-none); }
.kh-st svg .f1 { fill: var(--st-1); } .kh-st svg .f2 { fill: var(--st-2); } .kh-st svg .f3 { fill: var(--st-3); } .kh-st svg .f4 { fill: var(--st-4); }
.kh-st svg .grid { stroke: var(--dsw-alias-border-l1); } .kh-st svg .base { stroke: var(--dsw-alias-border-l4); }
.kh-st svg text { fill: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-st svg .band { fill: var(--dsw-alias-interactive-bg-hover); }
.kh-st svg .none { fill: none; stroke: var(--st-none); stroke-width: 1.5; }
.kh-st-plot { position: relative; min-width: 0; border-radius: 10px; cursor: pointer; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
.kh-st-plot svg { display: block; overflow: visible; }
.kh-st-tip { position: absolute; z-index: 3; top: 0; left: 0; width: max-content; max-width: 250px; pointer-events: none; padding: 9px 12px; border-radius: 10px; background: var(--dsw-alias-tooltip-bg); color: #F2EADF; font-size: 13px; line-height: 19px; box-shadow: var(--kh-lift); }
.kh-st-tip b { display: block; font-weight: 560; }
.kh-st-tip div { display: flex; gap: 7px; align-items: center; }
.kh-st-tip i { flex: none; width: 9px; height: 9px; border-radius: 3px; }
.kh-st-pick { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; min-height: 44px; }
.kh-st-pick > span { flex: 1 1 220px; min-width: 0; }
.kh-st-scroll { overflow-x: auto; overscroll-behavior-x: contain; margin: 0 -6px; padding: 4px 6px 8px; }
.kh-st-weave rect { fill: var(--kh-well); }
.kh-st-weave rect.l1 { fill: var(--st-h1); } .kh-st-weave rect.l2 { fill: var(--st-h2); } .kh-st-weave rect.l3 { fill: var(--st-h3); } .kh-st-weave rect.l4 { fill: var(--st-h4); }
.kh-st-weave rect.some { stroke: var(--st-none); stroke-width: 1.2; }
.kh-st-weave rect.on { stroke: var(--dsw-alias-label-primary); stroke-width: 1.6; }
.kh-st-ramp { display: inline-flex; align-items: center; gap: 3px; }
.kh-st-ramp i { width: 11px; height: 11px; border-radius: 3px; background: var(--kh-well); }
.kh-st-ramp i:nth-of-type(2) { background: var(--st-h1); } .kh-st-ramp i:nth-of-type(3) { background: var(--st-h2); } .kh-st-ramp i:nth-of-type(4) { background: var(--st-h3); } .kh-st-ramp i:nth-of-type(5) { background: var(--st-h4); }
.kh-st-ramp span { margin: 0 4px; }
.kh-st-rows { list-style: none; margin: 0 -10px; padding: 0; }
.kh-st-rows > li + li { border-top: 1px solid var(--dsw-alias-border-l1); }
.kh-st-row { box-sizing: border-box; width: 100%; min-height: 56px; padding: 9px 10px; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit; text-align: left; display: grid; grid-template-columns: minmax(0, 2.1fr) minmax(60px, 1fr) minmax(150px, 1.4fr) minmax(56px, .6fr) minmax(130px, 1.15fr) 14px; gap: 2px 18px; align-items: center; }
button.kh-st-row { cursor: pointer; }
button.kh-st-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-st-row.head { min-height: 28px; padding-block: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.kh-st-row > * { min-width: 0; }
.kh-st-row .num { text-align: right; font-variant-numeric: tabular-nums; }
.kh-st-row small { display: block; font-size: 13px; line-height: 17px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.kh-st-name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font-weight: 500; }
.kh-st-bar { height: 8px; border-radius: 4px; background: var(--kh-well); overflow: hidden; }
.kh-st-bar i { display: block; height: 100%; min-width: 3px; border-radius: 4px; }
.kh-st-go { color: var(--dsw-alias-label-secondary); }
.kh-page-card.kh-st-card > .kh-page-more:not([open]) { margin: -8px 0 -10px; }
.kh-st-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
.kh-st-two > .kh-page-card { align-self: stretch; }
.kh-st-out { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.kh-st-out li { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; gap: 0 10px; align-items: baseline; }
.kh-st-out b { font-size: 18px; font-weight: 560; text-align: right; font-variant-numeric: tabular-nums; }
.kh-st-hours { display: block; }
.kh-st-tips { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.kh-st-tips li { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; justify-content: space-between; min-height: 44px; }
.kh-st-tips li > span { flex: 1 1 320px; max-width: 78ch; }
.kh-st-about { margin: 0; padding-left: 18px; display: grid; gap: 6px; max-width: 78ch; }
.kh-st table { width: 100%; border-collapse: collapse; font-size: 13px; }
.kh-st :is(th, td) { padding: 7px 10px 7px 0; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; border-top: 1px solid var(--dsw-alias-border-l1); }
.kh-st :is(th, td):first-child { text-align: left; font-weight: 400; }
.kh-st thead th { border: 0; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.kh-page.kh-st-dialog { box-sizing: border-box; width: min(760px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow: auto; border: 0; border-radius: 24px; padding: 24px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: var(--kh-lift-high); font-size: 14px; line-height: 1.5; height: fit-content; }
.kh-st-dialog::backdrop { background: var(--dsw-alias-bg-mask-1); }
.kh-st-dialog[open] { display: flex; flex-direction: column; gap: 16px; }
.kh-st-dialog canvas { display: block; width: 100%; height: auto; border-radius: 12px; box-shadow: 0 0 0 1px var(--dsw-alias-border-l2); }
.kh-st-tick { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
.kh-st-tick input { flex: none; width: 18px; height: 18px; margin: 0; accent-color: var(--dsw-alias-link); }
@container (max-width: 760px) {
  .kh-st-hero, .kh-st-two { grid-template-columns: minmax(0, 1fr); }
  .kh-st-big { font-size: 44px; line-height: 48px; }
  .kh-st-big.words { font-size: 26px; line-height: 34px; }
  .kh-page-card.kh-st-card { padding: 16px; }
  .kh-st-filters > .kh-page-seg:first-child { flex: 1 1 100%; }
  .kh-st-out li { grid-template-columns: 34px minmax(0, 1fr); }
  .kh-st-out li > :last-child { grid-column: 2; padding-left: 9px; }
  .kh-st-filters > select.kh-page-ctl { flex: 1 1 calc(50% - 5px); }
  .kh-st-filters > .kh-st-chip { flex: 0 1 auto; }
  .kh-st-row.head { display: none; }
  .kh-st-row { grid-template-columns: minmax(0, 1fr) auto 14px; grid-template-areas: "name name go" "bar bar go" "spent tokens go" "done done go"; gap: 6px 12px; padding-block: 12px; }
  .kh-st-row > :nth-child(1) { grid-area: name; } .kh-st-row > :nth-child(2) { grid-area: bar; } .kh-st-row > .num:nth-child(3) { grid-area: spent; text-align: left; } .kh-st-row > :nth-child(4) { grid-area: tokens; align-self: start; } .kh-st-row > :nth-child(4) small { position: static; width: auto; height: auto; margin: 0; clip-path: none; display: inline; } .kh-st-row > :nth-child(5) { grid-area: done; text-align: left; } .kh-st-row > :nth-child(6) { grid-area: go; }
}
@media (prefers-reduced-motion: reduce) { .kh-st-body { transition: none; } }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    let host = null

    /* ─────────────────────────────── words ──────────────────────────────── */

    /** Whole micro-USD in words, as src/activity-stats.js money() says it: never a float sum */
    function money(micro) {
      if (micro > 0 && micro < 10000) return `$0.${String(micro).padStart(6, "0").replace(/0+$/, "")}`
      const cents = Math.floor((micro + 5000) / 10000)
      return `$${Math.floor(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`
    }
    const compact = (n) => (n >= 999500000 ? `${(n / 1e9).toFixed(1)}B` : n >= 999500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 99950 ? 0 : 1)}K` : String(n))
    const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`
    const tokensOf = (s) => s.input + s.read + s.write + s.output
    const percent = (part, all) => (all ? Math.round((part / all) * 100) : 0)
    const timeText = (ms) => (ms >= 3600000 ? `${Math.floor(ms / 3600000)} h ${Math.round((ms % 3600000) / 60000)} min` : ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`)
    const DAY = 86400000
    const at = (day) => new Date(`${day}T00:00:00Z`)
    const plus = (day, n) => new Date(at(day).getTime() + n * DAY).toISOString().slice(0, 10)
    const dayWords = (day, how = { weekday: "short", day: "numeric", month: "short" }) => at(day).toLocaleDateString([], { ...how, timeZone: "UTC" })
    const hourWords = (hour) => new Date(2000, 0, 1, hour).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    const WEEKDAYS = Array.from({ length: 7 }, (_, i) => dayWords(plus("2024-01-01", i), { weekday: "long" }))

    const RANGES = [["today", "Today"], ["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["365d", "Year"], ["all", "All"]]
    const TABS = [["project", "Projects"], ["session", "Sessions"], ["task", "Tasks"], ["model", "Models"], ["role", "Roles"], ["mode", "Modes"], ["campaign", "Campaigns"]]
    // What a row opens: the level under it
    const NEXT = { project: "session", session: "task", task: "model", model: "project", role: "session", mode: "session", campaign: "session" }
    const ROLES = { lead: "Lead", builder: "Builders", scout: "Scouts", reviewer: "Reviewers", advisor: "Advisors", agent: "Named agents", helper: "Other helpers", side: "Side questions", part: "Swarm parts", automation: "Automations", phase: "Campaign phases", title: "Session titles", summary: "Summaries", other: "Other calls" }
    const OUTCOMES = [["passed", "ok", "Passed first time"], ["retried", "wait", "Passed after a retry"], ["failed", "bad", "Check failed"], ["unchecked", "", "Not checked"], ["stopped", "", "Stopped"], ["open", "", "No end recorded"]]
    const outcomeOf = (id) => OUTCOMES.find(([key]) => key === id) ?? OUTCOMES[5]

    const shortOf = (session) => session.replace(/^session-/, "").slice(0, 8)
    const rowOf = (session) => host?.sessions?.list?.getSnapshot?.()?.byId?.[session]
    const titleOf = (session) => rowOf(session)?.displayTitle
    /** A row's name. A session's title is looked up here and never kept: one that is gone has only its id */
    function nameOf(by, row) {
      if (row.key === null) return by === "task" ? "Outside a task" : by === "campaign" ? "Not in a campaign" : by === "model" ? "Unknown" : "Not tied to a session"
      if (by === "project" || by === "model" || by === "campaign") return row.name
      if (by === "role") return ROLES[row.key] ?? row.key
      if (by === "mode") return row.key ? row.key[0].toUpperCase() + row.key.slice(1) : "No mode"
      if (by === "session") return titleOf(row.key) ?? `Session ${shortOf(row.key)}`
      return `Task ${row.turn}`
    }
    function detailOf(by, row) {
      if (row.key === null && by === "campaign") return plural(row.requests, "request")
      if (row.key === null) return by === "task" ? "Titles, summaries, side questions and older records" : "A provider's count without a session beside it"
      if (by === "model") return row.provider
      if (by === "project") return `${plural(row.requests, "request")}, last ${dayOf(row.last)}`
      if (by === "session") return [row.project, dayOf(row.last)].filter(Boolean).join(", ")
      if (by === "task") return [titleOf(row.session) ?? row.project, dayOf(row.last), row.ms ? timeText(row.ms) : null].filter(Boolean).join(", ")
      return plural(row.requests, "request")
    }
    function taskName(key, withSession) {
      const [session, turn] = key.split("\n")
      return `Task ${turn}${withSession ? ` of ${titleOf(session) ?? `session ${shortOf(session)}`}` : ""}`
    }
    const dayOf = (t) => (t ? new Date(t).toLocaleDateString([], { day: "numeric", month: "short", ...(new Date(t).getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }) : null)

    /** What a sum cost, in up to three parts that are never added to each other */
    function spentOf(s) {
      const parts = []
      if (s.reportedOf) parts.push(money(s.reported))
      if (s.estimatedOf) parts.push(`about ${money(s.estimated)} estimated`)
      if (s.unpricedOf) parts.push(parts.length ? `${s.unpricedOf.toLocaleString("en-US")} without a price` : "No price known")
      if (!parts.length) parts.push(s.localOf ? "On this computer" : "Not counted")
      return parts
    }
    function headline(data) {
      const t = data.totals
      if (data.state === "damaged") return { words: true, big: "Unknown", under: "The records can't be read, so there is no amount to show." }
      const least = data.state === "partial" || t.unpricedOf || t.uncounted
      if (t.reportedOf) return { over: least ? "At least" : null, big: money(t.reported), under: "as your providers reported it", more: t.estimatedOf ? `And about ${money(t.estimated)} by Kriya's listed prices: an estimate, not in the amount.` : null }
      if (t.estimatedOf) return { over: "About", big: money(t.estimated), under: "estimated from Kriya's listed prices, with cached input at the full price", more: null }
      if (t.unpricedOf) return { words: true, big: "No price known", under: "Your provider doesn't say what a request costs. Its own billing page does." }
      if (t.localOf) return { words: true, big: "Nothing to pay", under: "Every request ran on this computer." }
      return { words: true, big: "Nothing counted", under: "The provider gave no count for these requests." }
    }
    /** Against the same length of time before; only where the ledger covers it */
    function changeOf(is, was, days, short = false) {
      if (!was || !is) return null
      const span = short ? "before" : days === 1 ? "the day before, up to this hour" : `the ${days} days before`
      const by = Math.round(((is - was) / was) * 100)
      return Math.abs(by) < 3 ? short ? "About as many as before" : `About the same as ${span}` : by > 400 ? `More than five times ${span}` : `${Math.abs(by)}% ${by > 0 ? "more" : "less"} than ${span}`
    }

    /* ─────────────────────────────── data ───────────────────────────────── */

    const START = Object.freeze({ range: "30d", measure: "money", tab: "project", all: false })
    // Kept while the page is closed, not over a reload: a filter can name a client
    let kept = START

    const FILTERS = ["from", "to", "project", "session", "task", "model", "role", "mode", "campaign"]
    function query(view, extra = {}) {
      const params = new URLSearchParams()
      for (const k of ["range", "measure", ...FILTERS]) if (view[k] !== undefined) params.set(k, view[k])
      if (view.all) params.set("rows", "all")
      for (const [k, v] of Object.entries(extra)) params.set(k, v)
      return `${API}?${params}`
    }
    async function get(url) {
      const response = await fetch(url, { credentials: "same-origin" })
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Kriya answered ${response.status}.`)
      return response
    }
    function useStats(view) {
      const [state, setState] = useState({ data: null, error: "", busy: true })
      const turn = useRef(0)
      const url = query(view)
      const load = useCallback(async () => {
        const mine = ++turn.current
        try {
          const data = await (await get(url)).json()
          if (mine === turn.current) setState({ data, error: "", busy: false })
        } catch (error) {
          if (mine === turn.current) setState((s) => ({ ...s, error: error.message, busy: false }))
        }
      }, [url])
      useEffect(() => {
        setState((s) => ({ ...s, busy: true }))
        load()
        const timer = setInterval(() => document.hidden || load(), REFRESH_MS)
        return () => (turn.current++, clearInterval(timer))
      }, [load])
      return { ...state, load }
    }

    /* ─────────────────────────────── charts ─────────────────────────────── */

    function useWidth() {
      const ref = useRef(null)
      const [width, setWidth] = useState(0)
      useEffect(() => {
        const el = ref.current
        if (!el) return
        setWidth(el.clientWidth)
        if (typeof ResizeObserver === "undefined") return
        const seen = new ResizeObserver(() => setWidth(el.clientWidth))
        seen.observe(el)
        return () => seen.disconnect()
      }, [])
      return [ref, width]
    }

    const SUMS = ["requests", "uncounted", "input", "read", "write", "output", "reported", "reportedOf", "estimated", "estimatedOf", "unpricedOf", "localOf"]
    const zero = () => Object.fromEntries(SUMS.map((k) => [k, 0]))
    /** The days of a range without a gap: by day, by week past a quarter, by month past two years; one day by the hour */
    function bucketsOf(data) {
      if (data.hours) return { unit: "hour", list: data.hours.map((s, i) => ({ ...s, key: String(i), label: hourWords(i), long: hourWords(i) })) }
      const unit = data.range.days > 731 ? "month" : data.range.days > 92 ? "week" : "day"
      const start = (day) => (unit === "month" ? `${day.slice(0, 7)}-01` : unit === "week" ? plus(day, -((at(day).getUTCDay() + 6) % 7)) : day)
      const map = new Map()
      for (let day = data.range.from; day <= data.range.to; day = plus(day, 1)) {
        const key = start(day)
        if (!map.has(key)) map.set(key, { ...zero(), key, from: day, to: day })
        map.get(key).to = day
      }
      for (const d of data.days) {
        const into = map.get(start(d.day))
        if (into) for (const k of SUMS) into[k] += d[k]
      }
      return {
        unit,
        list: [...map.values()].map((b) => ({
          ...b,
          label: unit === "month" ? dayWords(b.key, { month: "short", year: "numeric" }) : dayWords(b.from, { day: "numeric", month: "short" }),
          long: unit === "month" ? dayWords(b.key, { month: "long", year: "numeric" }) : unit === "week" ? `${dayWords(b.from, { day: "numeric", month: "short" })} to ${dayWords(b.to, { day: "numeric", month: "short" })}` : dayWords(b.key, { weekday: "long", day: "numeric", month: "long" }),
        })),
      }
    }
    const TOKEN_KINDS = [["input", "New input"], ["output", "Output"], ["read", "Read from the cache"], ["write", "Written to the cache"]]
    /** The series a measure shows. Money's two stand side by side: they are never one amount */
    const seriesOf = (measure, sum) =>
      measure === "tokens"
        ? TOKEN_KINDS.map(([key, label], i) => ({ key, label, c: i + 1, text: compact })).filter((s) => sum[s.key])
        : [{ key: "reported", label: "Reported by your provider", c: 1, text: money }, { key: "estimated", label: "Estimated from Kriya's prices", c: 2, text: money }].filter((s) => sum[`${s.key}Of`])

    /** A round step for about three lines over the base */
    function ticksOf(max, whole) {
      const raw = max / 3
      const ten = 10 ** Math.floor(Math.log10(raw))
      const step = Math.max([1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= raw) ?? raw, whole ? 1 : 0)
      const list = []
      for (let v = 0; v < max + step * 0.999; v += step) list.push(Math.round(v))
      return list
    }
    const barPath = (x, y, w, height, round) => {
      const r = Math.min(round ? 4 : 0, w / 2, height)
      return `M${x} ${y + height}V${y + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y + height}z`
    }

    /** One control for a whole chart: the pointer takes the nearest mark, the arrow keys go one by one, Enter picks */
    function Plot({ label, count, active, setActive, textOf, onPick, locate, children, tip, tipAt, width, step = 1, className = "" }) {
      const move = (e) => {
        const box = e.currentTarget.getBoundingClientRect()
        setActive(locate(e.clientX - box.left, e.clientY - box.top))
      }
      const key = (e) => {
        const from = active ?? count - 1
        const to = { ArrowRight: from + step, ArrowLeft: from - step, ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: count - 1, PageUp: from - step * 4, PageDown: from + step * 4 }[e.key]
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          if (active !== null) onPick?.(active)
        } else if (e.key === "Escape") setActive(null)
        else if (to !== undefined) {
          e.preventDefault()
          setActive(Math.max(0, Math.min(count - 1, active === null ? from : to)))
        }
      }
      const tipRef = useRef(null)
      useEffect(() => {
        const el = tipRef.current
        if (!el || active === null) return
        const [x, y] = tipAt(active)
        const w = el.offsetWidth
        const left = x + 14 + w > width ? Math.max(0, x - 14 - w) : x + 14
        el.style.transform = `translate(${Math.min(left, Math.max(0, width - w))}px, ${Math.max(-8, y - el.offsetHeight - 6)}px)`
      })
      return h(
        "div",
        { className: `kh-st-plot ${className}`, role: "slider", tabIndex: 0, "aria-label": label, "aria-valuemin": 1, "aria-valuemax": count, "aria-valuenow": (active ?? count - 1) + 1, "aria-valuetext": textOf(active ?? count - 1), onPointerMove: move, onPointerDown: move, onPointerLeave: () => setActive(null), onFocus: (e) => e.currentTarget.matches(":focus-visible") && setActive(active ?? count - 1), onBlur: () => setActive(null), onKeyDown: key, onClick: (e) => { const box = e.currentTarget.getBoundingClientRect(); const i = locate(e.clientX - box.left, e.clientY - box.top); if (i !== null) onPick?.(i) } },
        children,
        active === null ? null : h("div", { className: "kh-st-tip", ref: tipRef, "aria-hidden": true }, tip(active)),
      )
    }

    const Key = ({ items }) => h("ul", { className: "kh-st-key" }, ...items.map((s) => h("li", { key: s.label }, h("i", { className: `c${s.c}` }), s.label)))

    function Bars({ data, measure, onDay }) {
      const { unit, list } = useMemo(() => bucketsOf(data), [data])
      const series = seriesOf(measure, data.totals)
      const [ref, width] = useWidth()
      const [active, setActive] = useState(null)
      const [picked, setPicked] = useState(null)
      const place = `${data.range.from} ${data.range.to} ${measure}`
      useEffect(() => (setPicked(null), setActive(null)), [place])
      const side = measure === "money"
      const top = Math.max(1, ...list.map((b) => (side ? Math.max(...series.map((s) => b[s.key]), 0) : series.reduce((n, s) => n + b[s.key], 0))))
      const ticks = ticksOf(top, true)
      const max = ticks.at(-1)
      const said = (v) => (measure === "money" ? (v === 0 ? "$0" : money(v)) : compact(v))
      const LEFT = Math.max(...ticks.map((v) => said(v).length)) * 7 + 10
      const HEIGHT = 200
      const TOP = 10
      const inner = Math.max(1, width - LEFT)
      const slot = inner / list.length
      const groups = side ? series.length || 1 : 1
      const bar = Math.max(1.5, Math.min(24, (slot - (slot > 6 ? 2 : 0.6)) / groups - (groups > 1 ? 1 : 0)))
      const y = (v) => TOP + HEIGHT - (v / max) * HEIGHT
      const text = (b) => (b.requests ? [...series.filter((s) => b[s.key]).map((s) => `${s.label} ${s.text(b[s.key])}`), plural(b.requests, "request"), ...(measure === "money" && b.unpricedOf ? [`${plural(b.unpricedOf, "request")} without a price`] : [])].join(", ") : "nothing")
      const every = Math.ceil(list.length / Math.max(1, Math.floor(inner / 76)))
      const chosen = picked === null ? null : list[picked]
      return h(
        "section",
        { className: "kh-page-card kh-st-card", "aria-label": "Over time" },
        h("div", { className: "kh-page-bar" }, h("h2", null, measure === "money" ? "Money" : "Tokens", ` by ${unit}`), series.length > 1 ? h(Key, { items: series }) : null),
        h(
          "div",
          { ref },
          width
            ? h(
                Plot,
                { label: `${measure === "money" ? "Money" : "Tokens"} by ${unit}`, count: list.length, active, setActive, width, onPick: setPicked, textOf: (i) => `${list[i].long}: ${text(list[i])}`, locate: (x) => Math.max(0, Math.min(list.length - 1, Math.floor((x - LEFT) / slot))), tipAt: (i) => [LEFT + slot * (i + 0.5), 70], tip: (i) => h(React.Fragment, null, h("b", null, list[i].long), ...series.filter((s) => list[i][s.key]).map((s) => h("div", { key: s.key }, h("i", { className: `c${s.c}` }), `${s.label}: ${s.text(list[i][s.key])}`)), h("div", null, list[i].requests ? plural(list[i].requests, "request") : "Nothing"), measure === "money" && list[i].unpricedOf ? h("div", null, `${plural(list[i].unpricedOf, "request")} without a price`) : null) },
                h(
                  "svg",
                  { width, height: TOP + HEIGHT + 26, "aria-hidden": true },
                  ...ticks.map((v) => h("g", { key: `line ${v}` }, h("line", { className: v ? "grid" : "base", x1: LEFT, x2: width, y1: Math.round(y(v)) + 0.5, y2: Math.round(y(v)) + 0.5 }), h("text", { x: LEFT - 10, y: y(v) + 4, textAnchor: "end" }, said(v)))),
                  active === null && picked === null ? null : h("rect", { className: "band", x: LEFT + slot * (active ?? picked), y: TOP, width: slot, height: HEIGHT, rx: Math.min(6, slot / 2) }),
                  ...list.map((b, i) => {
                    const x = LEFT + slot * i + (slot - bar * groups - (groups - 1)) / 2
                    if (side)
                      return h("g", { key: `bar ${b.key}` }, ...series.map((s, n) => (b[s.key] ? h("path", { key: s.key, className: `f${s.c}`, d: barPath(x + n * (bar + 1), Math.min(y(b[s.key]), TOP + HEIGHT - 2), bar, Math.max(2, TOP + HEIGHT - y(b[s.key])), true) }) : null)), b.unpricedOf && !series.some((s) => b[s.key]) ? h("circle", { className: "none", cx: LEFT + slot * (i + 0.5), cy: TOP + HEIGHT - 5, r: Math.min(3, slot / 3) }) : null)
                    let base = 0
                    const here = series.filter((s) => b[s.key])
                    return h("g", { key: `bar ${b.key}` }, ...here.map((s, n) => {
                      const low = y(base)
                      base += b[s.key]
                      const height = Math.max(1, low - y(base) - (n < here.length - 1 && low - y(base) > 5 ? 2 : 0))
                      return h("path", { key: s.key, className: `f${s.c}`, d: barPath(x, low - height, bar, height, n === here.length - 1) })
                    }))
                  }),
                  ...list.map((b, i) => (i % every || (i && LEFT + slot * (i + 0.5) + 24 > width) ? null : h("text", { key: `label ${b.key}`, x: LEFT + slot * (i + 0.5), y: TOP + HEIGHT + 20, textAnchor: slot > 60 || i ? "middle" : "start" }, b.label))),
                ),
              )
            : h("div", { style: { height: 236 } }),
        ),
        side && list.some((b) => b.unpricedOf && !series.some((s) => b[s.key])) ? h("p", { className: "kh-page-dim" }, `A small ring marks ${unit === "hour" ? "an hour" : `a ${unit}`} with requests and no known price.`) : null,
        chosen ? h("div", { className: "kh-st-pick", role: "status" }, h("span", null, h("b", null, chosen.long), `: ${text(chosen)}`), unit === "hour" || !chosen.requests ? null : h("button", { type: "button", className: "kh-page-btn", onClick: () => onDay(chosen.from, chosen.to) }, `Show only this ${unit}`)) : null,
        h(
          "details",
          { className: "kh-page-more" },
          h("summary", null, "Show as a table"),
          h("div", { className: "kh-st-scroll", tabIndex: 0, role: "region", "aria-label": "Table" }, h("table", null, h("thead", null, h("tr", null, h("th", { scope: "col" }, unit[0].toUpperCase() + unit.slice(1)), ...["Requests", "Tokens", "Reported", "Estimated", "No price"].map((t) => h("th", { key: t, scope: "col" }, t)))), h("tbody", null, ...list.filter((b) => b.requests).map((b) => h("tr", { key: b.key }, h("th", { scope: "row" }, b.long), h("td", null, b.requests.toLocaleString("en-US")), h("td", null, tokensOf(b).toLocaleString("en-US")), h("td", null, b.reportedOf ? money(b.reported) : "none"), h("td", null, b.estimatedOf ? money(b.estimated) : "none"), h("td", null, b.unpricedOf || "none")))))),
        ),
      )
    }

    /** Four steps over the days that have something: each holds about a quarter of them */
    function levelsOf(values) {
      const sorted = values.filter(Boolean).sort((a, b) => a - b)
      const cut = [0.25, 0.5, 0.75].map((q) => sorted[Math.floor(q * (sorted.length - 1))] ?? 0)
      return (v) => (!v ? 0 : 1 + cut.filter((c) => v > c).length)
    }
    const yearValue = (d, measure) => (measure === "tokens" ? d.tokens : d.reported || d.estimated)

    /** 53 weeks of days, woven: each day a thread, by turns along and across the cloth. Darker is more */
    function Year({ data, measure, onDay }) {
      const [ref, width] = useWidth()
      const scroller = useRef(null)
      const [active, setActive] = useState(null)
      const byDay = useMemo(() => new Map(data.year.days.map((d) => [d.day, d])), [data])
      const levels = levelsOf(data.year.days.map((d) => yearValue(d, measure)))
      const first = data.year.from
      const count = Math.round((at(data.today) - at(first)) / DAY) + 1
      const weeks = Math.ceil(count / 7)
      const LEFT = 34
      const TOP = 20
      const cell = Math.max(13, Math.min(20, (width - LEFT) / weeks))
      const full = LEFT + cell * weeks
      useEffect(() => void (scroller.current && (scroller.current.scrollLeft = scroller.current.scrollWidth)), [full, width > 0])
      const days = Array.from({ length: count }, (_, i) => plus(first, i))
      const say = (i) => {
        const d = byDay.get(days[i])
        return d ? [measure === "tokens" ? `${compact(d.tokens)} tokens` : d.reported ? `${money(d.reported)} reported` : d.estimated ? `about ${money(d.estimated)} estimated` : "no amount known", plural(d.requests, "request")].join(", ") : "Nothing"
      }
      const { streaks } = data
      const months = days.map((d, i) => [d, i]).filter(([d, i]) => d.endsWith("-01") && i > 6).map(([d, i]) => [dayWords(d, { month: "short" }), Math.floor(i / 7)])
      return h(
        "section",
        { className: "kh-page-card kh-st-card", "aria-label": "The past year" },
        h("div", { className: "kh-page-bar" }, h("h2", null, "The past year"), h("span", { className: "kh-page-dim kh-st-ramp" }, h("span", null, "Less"), ...[0, 1, 2, 3, 4].map((n) => h("i", { key: n })), h("span", null, measure === "money" ? "More money" : "More tokens"))),
        h(
          "div",
          { ref },
          h(
            "div",
            { className: "kh-st-scroll", ref: scroller },
            width
              ? h(
                  "div",
                  { style: { width: full } },
                  h(
                    Plot,
                    { label: "The past year by day", className: "kh-st-weave", count, active, setActive, width: full, step: 7, onPick: (i) => byDay.has(days[i]) && onDay(days[i], days[i]), textOf: (i) => `${dayWords(days[i], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}: ${say(i)}`, locate: (x, y) => Math.max(0, Math.min(count - 1, Math.max(0, Math.min(weeks - 1, Math.floor((x - LEFT) / cell))) * 7 + Math.max(0, Math.min(6, Math.floor((y - TOP) / cell))))), tipAt: (i) => [LEFT + cell * (Math.floor(i / 7) + 0.5), TOP + cell * (i % 7)], tip: (i) => h(React.Fragment, null, h("b", null, dayWords(days[i], { weekday: "short", day: "numeric", month: "short", year: "numeric" })), h("div", null, say(i))) },
                    h(
                      "svg",
                      { width: full, height: TOP + cell * 7, "aria-hidden": true },
                      ...months.map(([m, w], i) => h("text", { key: `month ${i}`, x: LEFT + cell * w, y: 11 }, m)),
                      ...[0, 2, 4].map((d) => h("text", { key: `weekday ${d}`, x: 0, y: TOP + cell * (d + 0.5) + 4 }, WEEKDAYS[d].slice(0, 3))),
                      ...days.map((day, i) => {
                        const d = byDay.get(day)
                        const level = d ? levels(yearValue(d, measure)) : 0
                        const w = Math.floor(i / 7)
                        const along = (w + (i % 7)) % 2 === 0
                        const long = cell - 2
                        const thin = level ? Math.round(long * 0.68) : 4
                        const [cw, ch] = level || (d && !level) ? (along ? [long, thin < 6 ? 6 : thin] : [thin < 6 ? 6 : thin, long]) : [4, 4]
                        return h("rect", { key: day, className: `${d && !level ? "some" : `l${level}`}${i === active ? " on" : ""}`, x: LEFT + cell * w + (cell - cw) / 2, y: TOP + cell * (i % 7) + (cell - ch) / 2, width: cw, height: ch, rx: 3 })
                      }),
                    ),
                  ),
                )
              : h("div", { style: { height: 130 } }),
          ),
        ),
        h("p", { className: "kh-page-dim" }, streaks.active ? `${plural(streaks.active, "active day")} in all. ${streaks.days.current ? `${plural(streaks.days.current, "day")} in a row now` : "No days in a row right now"}, ${streaks.days.best} at most; ${plural(streaks.weeks.current, "week")} in a row, ${streaks.weeks.best} at most.` : "No active days yet.", " Pick a day to see only it."),
      )
    }

    function Rhythm({ data }) {
      const [ref, width] = useWidth()
      const [active, setActive] = useState(null)
      const flat = data.rhythm.flat()
      const most = Math.max(...flat)
      const levels = levelsOf(flat)
      const LEFT = 34
      const cell = Math.max(8, (width - LEFT) / 24)
      const tall = width < 420 ? 24 : 32
      const byHour = Array.from({ length: 24 }, (_, i) => data.rhythm.reduce((n, d) => n + d[i], 0))
      const hour = byHour.indexOf(Math.max(...byHour))
      const byDay = data.rhythm.map((d) => d.reduce((a, b) => a + b, 0))
      const say = (i) => `${WEEKDAYS[Math.floor(i / 24)]}, ${hourWords(i % 24)}`
      return h(
        "section",
        { className: "kh-page-card kh-st-card", "aria-label": "When you work" },
        h("h2", null, "When you work"),
        h("p", { className: "kh-page-dim" }, most ? `Busiest at ${hourWords(hour)}, and on ${WEEKDAYS[byDay.indexOf(Math.max(...byDay))]}s, by requests on this computer's clock.` : "No requests in this time."),
        h(
          "div",
          { ref },
          width
            ? h(
                Plot,
                { label: "Requests by weekday and hour", className: "kh-st-weave", count: 168, active, setActive, width, textOf: (i) => `${say(i)}: ${plural(flat[i], "request")}`, locate: (x, y) => Math.max(0, Math.min(6, Math.floor(y / tall))) * 24 + Math.max(0, Math.min(23, Math.floor((x - LEFT) / cell))), tipAt: (i) => [LEFT + cell * ((i % 24) + 0.5), tall * Math.floor(i / 24)], tip: (i) => h(React.Fragment, null, h("b", null, say(i)), h("div", null, plural(flat[i], "request"))) },
                h(
                  "svg",
                  { className: "kh-st-hours", width, height: tall * 7 + 20, "aria-hidden": true },
                  ...WEEKDAYS.map((d, i) => h("text", { key: d, x: 0, y: tall * (i + 0.5) + 4 }, d.slice(0, 3))),
                  ...flat.map((n, i) => h("rect", { key: i, className: `l${levels(n)}${i === active ? " on" : ""}`, x: LEFT + cell * (i % 24) + 1, y: tall * Math.floor(i / 24) + 1, width: Math.max(4, cell - 2), height: tall - 2, rx: 3 })),
                  ...[0, 6, 12, 18].map((n) => h("text", { key: `hour ${n}`, x: LEFT + cell * n + 1, y: tall * 7 + 15 }, hourWords(n))),
                ),
              )
            : h("div", { style: { height: 190 } }),
        ),
      )
    }

    /* ─────────────────────────────── parts ──────────────────────────────── */

    function Hero({ data, notes = [], narrowed = false }) {
      const t = data.totals
      const top = headline(data)
      const tokens = tokensOf(t)
      const parts = [["reported", 1, "Reported"], ["estimated", 2, "Estimated"], ["local", 3, "On this computer"], ["unpriced", 0, "No price"]].filter(([k]) => t[`${k}Tokens`])
      const done = data.outcomes.passed.tasks + data.outcomes.retried.tasks
      const checked = done + data.outcomes.failed.tasks
      const paid = data.outcomes.passed.reported + data.outcomes.retried.reported
      const loose = data.outcomes.passed.unpricedOf + data.outcomes.retried.unpricedOf + data.outcomes.passed.estimatedOf + data.outcomes.retried.estimatedOf
      const change = data.before ? changeOf(t.reported, data.before.reported, data.range.days) : null
      const moreTokens = data.before ? changeOf(tokens, tokensOf(data.before), data.range.days, true) : null
      const fact = (name, value, under) => h("div", { key: name }, h("dt", null, name), h("dd", null, value, under ? h("small", null, under) : null))
      return h(
        "section",
        { className: "kh-page-card kh-st-card", "aria-label": "In all" },
        h(
          "div",
          { className: "kh-st-hero" },
          h("div", { className: "kh-st-sum" }, top.over ? h("span", { className: "kh-page-dim" }, top.over) : null, h("span", { className: `kh-st-big ${top.words ? "words" : ""}` }, top.big), h("span", null, top.under), top.more ? h("span", { className: "kh-page-dim" }, top.more) : null, change ? h("span", { className: "kh-page-dim" }, change) : null),
          // Nothing could be read: no other number either, a 0 would be a claim
          data.state === "damaged" ? null : h(
            "dl",
            { className: "kh-st-facts" },
            fact("Tokens", compact(tokens), moreTokens ?? `${compact(t.output)} output${t.thinkingOf ? `, ${compact(t.thinking)} of it thinking` : ""}`),
            fact("From the cache", t.asked ? `${percent(t.cached, t.asked)}%` : "Not said", t.asked ? `of ${compact(t.asked)} input` : "by your provider"),
            fact("Tasks passed", checked ? `${done} of ${checked}` : "None checked", `${plural(t.tasks, "task")} in ${plural(t.sessions, "session")}`),
            fact("Per passed task", done && paid ? money(Math.round(paid / done)) : "Not known", done && paid ? (loose ? "at least: some had no price" : "reported, retries included") : "needs a reported price"),
          ),
        ),
        tokens ? h("div", { style: { display: "grid", gap: 8 } }, h("div", { className: "kh-st-split", role: "img", "aria-label": `How the tokens are priced: ${parts.map(([k, , label]) => `${label} ${percent(t[`${k}Tokens`], tokens)}%`).join(", ")}` }, ...parts.map(([k, c]) => h("i", { key: k, className: `c${c}`, style: { flexGrow: t[`${k}Tokens`] } }))), h(Key, { items: parts.map(([k, c, label]) => ({ c, label: `${label}: ${compact(t[`${k}Tokens`])} tokens` })) })) : null,
        data.limit && !narrowed ? h("p", null, data.limit.spent === null ? "What today cost can't be read, so your daily limit stops your paid models until that is fixed." : `Today: ${money(data.limit.spent)} of your ${money(data.limit.cap)} daily limit${data.limit.unpriced ? `, and ${plural(data.limit.unpriced, "request")} without a price` : ""}.`) : null,
        notes.length ? h("details", { className: "kh-page-more" }, h("summary", null, `What this amount leaves out (${notes.length})`), h("ul", { className: "kh-st-about" }, ...notes.map((n) => h("li", { key: n }, n)))) : null,
      )
    }

    function Breakdown({ data, view, change, drill, measure }) {
      const group = data.by[view.tab]
      const useMoney = measure === "money" && data.totals.reportedOf > 0
      const useGuess = measure === "money" && !useMoney && data.totals.estimatedOf > 0
      const value = (r) => (useMoney ? r.reported : useGuess ? r.estimated : tokensOf(r))
      const all = value(data.totals)
      const share = useMoney ? "of the reported money" : useGuess ? "of the estimated money" : "of the tokens"
      const cells = (r) => {
        const [first, ...rest] = spentOf(r)
        const word = view.tab === "task" && r.key !== null ? outcomeOf(r.outcome) : null
        return [
          h("span", null, h("span", { className: "kh-st-name" }, nameOf(view.tab, r)), h("small", null, detailOf(view.tab, r))),
          h("span", { className: "kh-st-bar", role: "img", "aria-label": `${percent(value(r), all)}% ${share}` }, value(r) ? h("i", { className: useGuess ? "c2" : "c1", style: { width: `${(value(r) / all) * 100}%` } }) : null),
          h("span", { className: "num" }, first, ...rest.map((x) => h("small", { key: x }, x))),
          h("span", { className: "num" }, compact(tokensOf(r)), h("small", { className: "kh-page-sr" }, " tokens")),
          h("span", null, view.tab === "campaign" ? (r.phases ? `${r.phases[0]} of ${r.phases[1]} done` : h("span", { className: "kh-page-dim" }, r.key === null ? "" : "Removed")) : word ? h("span", { className: `kh-page-tag ${word[1]}` }, word[2]) : r.checked ? `${r.passed} of ${r.checked} passed` : r.tasks ? h("span", { className: "kh-page-dim" }, "Not checked") : h("span", { className: "kh-page-dim" }, "No tasks")),
          h("span", { className: "kh-st-go", "aria-hidden": true }, r.key === null ? "" : "›"),
        ]
      }
      return h(
        "section",
        { className: "kh-page-card kh-st-card", "aria-label": "Where it went" },
        h("div", { className: "kh-page-bar" }, h("h2", null, "Where it went"), h("div", { className: "kh-page-seg", role: "group", "aria-label": "Group by" }, ...TABS.map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": view.tab === id, onClick: () => change({ tab: id, all: false }) }, label)))),
        h(
          "ul",
          { className: "kh-st-rows" },
          h("li", { "aria-hidden": true }, h("div", { className: "kh-st-row head" }, h("span", null, TABS.find(([id]) => id === view.tab)[1]), h("span", null, "Share"), h("span", { className: "num" }, "Money"), h("span", { className: "num" }, "Tokens"), h("span", null, view.tab === "campaign" ? "Phases" : "Last check"), h("span"))),
          ...group.rows.map((r) => h("li", { key: String(r.key) }, r.key === null ? h("div", { className: "kh-st-row" }, ...cells(r)) : h("button", { type: "button", className: "kh-st-row", onClick: () => drill(view.tab, r) }, ...cells(r)))),
        ),
        group.more ? h("div", { className: "kh-page-row" }, view.all ? h("span", { className: "kh-page-dim" }, `${plural(group.more, "more row")}: ${spentOf(group.rest)[0]}, ${compact(tokensOf(group.rest))} tokens. A filter above narrows them, or export the table.`) : h("button", { type: "button", className: "kh-page-btn", onClick: () => change({ all: true }) }, `Show ${group.more} more`)) : null,
      )
    }

    function Outcomes({ data }) {
      const list = OUTCOMES.map(([id, tone, label]) => ({ id, tone, label, ...data.outcomes[id] })).filter((o) => o.tasks)
      const more = tokensOf(data.again)
      return h(
        "section",
        { className: "kh-page-card kh-st-card", "aria-label": "How tasks ended" },
        h("h2", null, "How tasks ended"),
        h("p", { className: "kh-page-dim" }, "By the last run of each task's own checks, never by what a model said."),
        list.length ? h("ul", { className: "kh-st-out" }, ...list.map((o) => h("li", { key: o.id }, h("b", null, o.tasks), h("span", null, h("span", { className: `kh-page-tag ${o.tone}` }, o.label)), h("span", { className: "kh-page-dim" }, `${spentOf(o)[0]}, ${compact(tokensOf(o))} tokens`)))) : h("p", null, "No tasks in this time. A task is one message of yours and everything Kriya did for it."),
        more ? h("p", null, `After a first failed check: ${compact(more)} tokens${data.again.reported ? `, ${money(data.again.reported)} reported` : ""}.`) : null,
      )
    }

    function Tips({ data, change }) {
      if (!data.tips.length) return null
      return h("section", { className: "kh-page-sec", "aria-label": "Worth a look" }, h("h2", null, "Worth a look"), h("ul", { className: "kh-st-tips" }, ...data.tips.map((t) => h("li", { key: t.id }, h("span", null, t.text), t.model || t.session ? h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => change(t.model ? { model: t.model, tab: "task" } : { session: t.session, tab: "task" }) }, t.model ? "Show its tasks" : "Show the session") : null))))
    }

    function About({ data }) {
      const { health } = data
      const size = health.bytes >= 1e6 ? `${(health.bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(health.bytes / 1000))} KB`
      return h(
        "details",
        { className: "kh-page-more" },
        h("summary", null, "About these numbers"),
        h(
          "ul",
          { className: "kh-st-about" },
          h("li", null, "Reported is what your provider said each answer cost. Kriya adds it up in millionths of a dollar and never guesses a price for your own keys."),
          h("li", null, "Estimated is for Kriya's own models only, from the price Kriya lists, with cached input at the full price: at most this. Your plan's real spend is under kriya usage."),
          h("li", null, "Not in here: what a connector or web search you pay for charges, and anything run outside Kriya Harness."),
          h("li", null, "A retry counts from a task's first failed check. A project's worktrees count for the project."),
          health.before ? h("li", null, `${plural(health.before, "request")} from before this page existed came from older run records: tokens only, since those never held a cost.`) : null,
          h("li", null, `Kept on this computer in `, h("code", null, data.file), ` (${size}${health.since ? `, since ${dayWords(health.since, { day: "numeric", month: "long", year: "numeric" })}` : ""}): times, ids, counts, model and project names. Never what you asked or what was answered. It stays when a session is deleted; delete the folder to forget it.`),
          h("li", null, `Days are by the clock of the computer when each request ran. Now: ${data.zone}.`),
        ),
      )
    }

    /* ─────────────────────────────── sharing ────────────────────────────── */

    const THEMES = {
      loom: { label: "Loom", bg: "#0D2022", ink: "#F2EADF", dim: "#A8B8B5", empty: "#1B3335", ramp: ["#2B5F5C", "#3A827D", "#55AAA2", "#8ADCD3"], mark: "#E7A46D" },
      paper: { label: "Paper", bg: "#F3EEE6", ink: "#13292B", dim: "#4C5F60", empty: "#DDD5C8", ramp: ["#7FB4AE", "#559792", "#327772", "#194F4E"], mark: "#B4622F" },
      saffron: { label: "Saffron", bg: "#8F4A20", ink: "#FFF4E6", dim: "#F3D3B4", empty: "#A45C2E", ramp: ["#C98650", "#DFA470", "#F0C598", "#FFE9CF"], mark: "#FFE9CF" },
      ink: { label: "Night", bg: "#1D1B3A", ink: "#EFEDFB", dim: "#B4B0DA", empty: "#2F2C57", ramp: ["#5550A3", "#7771CC", "#9E99EA", "#CFCBFF"], mark: "#E7A46D" },
    }
    /** What the picture says. Project names and money are in it only when ticked */
    function cardOf(data, { names = false, withMoney = false } = {}) {
      const t = data.totals
      const least = data.state === "partial"
      const done = data.outcomes.passed.tasks + data.outcomes.retried.tasks
      const checked = done + data.outcomes.failed.tasks
      const top = headline(data)
      return {
        title: names && data.filter.projectName ? data.filter.projectName : "My coding with Kriya",
        when: `${dayWords(data.range.from, { day: "numeric", month: "short", year: "numeric" })} to ${dayWords(data.range.to, { day: "numeric", month: "short", year: "numeric" })}`,
        facts: [
          [`${least ? "at least " : ""}${compact(tokensOf(t))}`, "tokens"],
          ...(checked ? [[`${done} of ${checked}`, "checked tasks passed"]] : [[String(t.tasks), t.tasks === 1 ? "task" : "tasks"]]),
          [String(data.streaks.days.best), data.streaks.days.best === 1 ? "day in a row at most" : "days in a row at most"],
          ...(withMoney ? [[top.big, `${top.over ? `${top.over.toLowerCase()}, ` : ""}${t.reportedOf ? "reported by providers" : t.estimatedOf ? "estimated" : "spent"}`]] : t.asked ? [[`${percent(t.cached, t.asked)}%`, "of input from the cache"]] : []),
        ],
        lines: [
          `Most used: ${data.by.model.rows.filter((r) => r.key !== null).toSorted((a, b) => tokensOf(b) - tokensOf(a)).slice(0, 3).map((r) => r.name).join(", ") || "nothing yet"}`,
          ...(names ? [`Projects: ${data.by.project.rows.filter((r) => r.key !== null).slice(0, 4).map((r) => r.name).join(", ") || "none"}`] : []),
        ],
      }
    }
    function draw(canvas, data, options) {
      const W = 1200
      const H = 630
      const theme = THEMES[options.theme]
      const card = cardOf(data, options)
      canvas.width = W
      canvas.height = H
      const c = canvas.getContext("2d")
      // The page's own faces, as this page draws them
      const face = (selector) => getComputedStyle(document.querySelector(selector) ?? document.body).fontFamily || "sans-serif"
      const sans = face(".kh-st .kh-page-sub")
      const brand = face(".kh-st h1")
      const text = (value, x, y, font, color, most = W - 144) => {
        c.font = font
        c.fillStyle = color
        let said = value
        while (c.measureText(said).width > most && said.length > 1) said = `${said.slice(0, -2)}…`
        c.fillText(said, x, y)
      }
      c.fillStyle = theme.bg
      c.fillRect(0, 0, W, H)
      text(card.title, 72, 104, `420 46px ${brand}`, theme.ink)
      text(card.when, 72, 142, `400 20px ${sans}`, theme.dim)
      card.facts.forEach(([big, small], i) => {
        const x = 72 + i * 270
        text(big, x, 226, `540 38px ${sans}`, theme.ink, 250)
        text(small, x, 256, `400 18px ${sans}`, theme.dim, 250)
      })
      // The same year as on the page, by tokens: money never shows through the picture
      const byDay = new Map(data.year.days.map((d) => [d.day, d.tokens]))
      const levels = levelsOf([...byDay.values()])
      const cell = 20
      for (let day = data.year.from, i = 0; day <= data.today; day = plus(day, 1), i++) {
        const level = levels(byDay.get(day) ?? 0)
        const w = Math.floor(i / 7)
        const along = (w + (i % 7)) % 2 === 0
        const [cw, ch] = level ? (along ? [18, 12] : [12, 18]) : [6, 6]
        c.fillStyle = level ? theme.ramp[level - 1] : theme.empty
        c.beginPath()
        c.roundRect(72 + w * cell + (cell - cw) / 2, 304 + (i % 7) * cell + (cell - ch) / 2, cw, ch, 4)
        c.fill()
      }
      card.lines.forEach((line, i) => text(line, 72, 500 + i * 32, `400 20px ${sans}`, theme.ink))
      text("Kriya Harness", 72, 584, `420 22px ${brand}`, theme.mark)
    }
    const saveAs = (blob, name) => {
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    }

    function Share({ data, view, onClose }) {
      const dialog = useRef(null)
      const canvas = useRef(null)
      const [options, setOptions] = useState({ theme: "loom", names: false, withMoney: false })
      const [note, setNote] = useState("")
      useEffect(() => void dialog.current?.showModal(), [])
      useEffect(() => {
        const go = () => canvas.current && draw(canvas.current, data, options)
        go()
      }, [data, options])
      const file = `kriya-activity-${data.range.from}-to-${data.range.to}`
      const act = async (what) => {
        setNote("")
        try {
          if (what === "table") {
            saveAs(await (await get(query(view, { export: "csv", names: options.names ? "1" : "0", money: options.withMoney ? "1" : "0" }))).blob(), `${file}.csv`)
            return setNote("Table saved.")
          }
          const blob = await new Promise((ok, no) => canvas.current.toBlob((b) => (b ? ok(b) : no(new Error("The picture couldn't be made."))), "image/png"))
          if (what === "copy") await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
          else saveAs(blob, `${file}.png`)
          setNote(what === "copy" ? "Picture copied." : "Picture saved.")
        } catch (error) {
          setNote(what === "copy" ? "This browser didn't let the picture be copied. Save it instead." : error.message)
        }
      }
      const tick = (key, label) => h("label", { className: "kh-st-tick" }, h("input", { type: "checkbox", checked: options[key], onChange: (e) => setOptions({ ...options, [key]: e.target.checked }) }), label)
      const card = cardOf(data, options)
      return h(
        "dialog",
        { ref: dialog, className: "kh-page kh-st-dialog", "aria-label": "Share your activity", onClose, onClick: (e) => e.target === dialog.current && dialog.current.close() },
        h("div", { className: "kh-page-bar" }, h("h2", null, "Share your activity"), h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => dialog.current.close() }, "Close")),
        h("canvas", { ref: canvas, role: "img", "aria-label": [card.title, card.when, ...card.facts.map((f) => f.join(" ")), ...card.lines].join(". ") }),
        h("div", { className: "kh-page-seg", role: "group", "aria-label": "Colours", style: { alignSelf: "flex-start" } }, ...Object.entries(THEMES).map(([id, t]) => h("button", { key: id, type: "button", "aria-pressed": options.theme === id, style: { minHeight: 44 }, onClick: () => setOptions({ ...options, theme: id }) }, t.label))),
        h("div", null, tick("withMoney", "Include what it cost"), tick("names", "Include project names")),
        h("p", { className: "kh-page-dim" }, "Both start off, so a client's name or your bill never leaves by accident. The same two choices apply to the table. Nothing is uploaded: the file is made in this browser."),
        h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-page-btn primary", onClick: () => act("save") }, "Save picture"), h("button", { type: "button", className: "kh-page-btn", onClick: () => act("copy") }, "Copy picture"), h("button", { type: "button", className: "kh-page-btn", onClick: () => act("table") }, "Save table (CSV)"), h("span", { className: "kh-page-dim", role: "status" }, note)),
      )
    }

    /* ─────────────────────────────── page ───────────────────────────────── */

    function StatsPage() {
      const [view, setView] = useState(kept)
      const [sharing, setSharing] = useState(false)
      const change = useCallback((patch) => setView((v) => (kept = { ...v, ...patch })), [])
      const { data, error, busy, load } = useStats(view)
      const drill = (by, row) => change({ [by]: row.key, tab: NEXT[by], all: false })
      const onDay = (from, to) => change({ from, to })
      const page = (...children) => h("section", { className: "kh-page kh-st", "aria-label": LABEL }, h("div", { className: "kh-page-in" }, ...children))
      const sub = "What your sessions used, what it cost, and how their tasks ended."
      const alert = (text) => h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, text), h("button", { type: "button", className: "kh-page-btn", onClick: load }, "Try again"))
      const head = (...right) => h("header", { className: "kh-page-head" }, h("div", null, h("h1", null, LABEL), h("p", { className: "kh-page-sub" }, sub)), ...right)
      if (!data) return page(head(), error ? alert(`Couldn't load your activity: ${error}`) : h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading your activity" }, h("div", { className: "kh-page-skel", style: { minHeight: 200 } }), h("div", { className: "kh-page-skel", style: { minHeight: 280 } })))
      const stale = error ? alert(`These numbers may be out of date: ${error}`) : null
      if (data.state === "empty") return page(head(), stale, h("div", { className: "kh-page-empty" }, h("b", null, "Nothing counted yet"), h("p", null, "Start a session and this page fills by itself: tokens and money by project, session, task and model, and which tasks passed their checks. It is all kept on this computer.")))
      const { state, health } = data
      // Damage is said before any number; the everyday reasons an amount is a least stand under it
      const broken = health.bad.length || health.unreadable.length || health.unsaved?.waiting || health.unsaved?.dropped
      const serious = data.caveats.slice(0, (health.unreadable.length ? 1 : 0) + (health.bad.length ? 1 : 0) + (health.newer ? 1 : 0) + (health.ahead ? 1 : 0) + (health.unsaved?.waiting || health.unsaved?.dropped ? 1 : 0))
      const notes = data.caveats.slice(serious.length)
      const warning = serious.length ? h("div", { className: `kh-page-alert ${broken ? "bad" : ""}`, role: "alert" }, h("span", null, serious.join(" "), broken ? h("span", { className: "kh-page-dim", style: { display: "block" } }, "The files are in ", h("code", null, data.file), ".") : null)) : null
      if (state === "damaged") return page(head(), stale, warning, h(Hero, { data }))
      const chips = [
        ...(view.from !== undefined ? [["days", view.from === view.to ? dayWords(view.from, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : `${dayWords(view.from)} to ${dayWords(view.to)}`, { from: undefined, to: undefined }]] : []),
        ...(view.session !== undefined ? [["session", titleOf(view.session) ?? `Session ${shortOf(view.session)}`, { session: undefined }]] : []),
        ...(view.task !== undefined ? [["task", taskName(view.task, view.session === undefined), { task: undefined }]] : []),
        ...(view.role !== undefined ? [["role", ROLES[view.role] ?? view.role, { role: undefined }]] : []),
        ...(view.mode !== undefined ? [["mode", nameOf("mode", { key: view.mode }), { mode: undefined }]] : []),
        ...(view.campaign !== undefined ? [["campaign", data.filter.campaignName ?? view.campaign, { campaign: undefined }]] : []),
      ]
      const narrowed = FILTERS.some((k) => view[k] !== undefined)
      const pick = (key, list, every, label) => h("select", { className: "kh-page-ctl", "aria-label": label, value: view[key] ?? "", onChange: (e) => change({ [key]: e.target.value || undefined, ...(key === "project" && { session: undefined, task: undefined }), all: false }) }, h("option", { value: "" }, every), ...list.map((c) => h("option", { key: c.key, value: c.key }, list.some((o) => o !== c && o.name === c.name) ? `${c.name} (${c.provider})` : c.name)))
      const nothing = !data.totals.requests
      return page(
        head(h("button", { type: "button", className: "kh-page-btn", onClick: () => setSharing(true), disabled: nothing }, "Share or export")),
        stale,
        warning,
        h(
          "div",
          { className: "kh-st-filters", role: "group", "aria-label": "Filters" },
          h("div", { className: "kh-page-seg", role: "group", "aria-label": "Time" }, ...RANGES.map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": view.from === undefined && view.range === id, onClick: () => change({ range: id, from: undefined, to: undefined, all: false }) }, label))),
          pick("project", data.choices.projects, "All projects", "Project"),
          pick("model", data.choices.models, "All models", "Model"),
          h("div", { className: "kh-page-seg", role: "group", "aria-label": "Measure" }, ...[["money", "Money"], ["tokens", "Tokens"]].map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": view.measure === id, onClick: () => change({ measure: id }) }, label))),
          ...chips.map(([id, label, off]) => h("button", { key: id, type: "button", className: "kh-page-btn kh-st-chip", "aria-label": `Remove filter: ${label}`, onClick: () => change({ ...off, all: false }) }, h("span", null, label), h("span", { className: "kh-st-x", "aria-hidden": true }, "×"))),
          view.session !== undefined && rowOf(view.session) ? h("button", { type: "button", className: "kh-page-btn", onClick: () => host?.uiWorkspace?.openSession(view.session) }, "Open session") : null,
          narrowed ? h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => change({ ...Object.fromEntries(FILTERS.map((k) => [k, undefined])), tab: "project", all: false }) }, "Clear filters") : null,
        ),
        nothing
          ? h("div", { className: "kh-page-empty" }, h("b", null, "Nothing in this time"), h("p", null, narrowed ? "No request matches these filters." : "No session made a request in it."), h("button", { type: "button", className: "kh-page-btn", onClick: () => change({ range: "all", ...Object.fromEntries(FILTERS.map((k) => [k, undefined])) }) }, "Show all time"))
          : h(
              "div",
              { className: `kh-st-body ${busy ? "busy" : ""}`, "aria-busy": busy },
              h(Hero, { data, notes, narrowed }),
              h(Bars, { data, measure: view.measure, onDay }),
              h(Breakdown, { data, view, change, drill, measure: view.measure }),
              h(Tips, { data, change }),
              h("div", { className: "kh-st-two" }, h(Outcomes, { data }), h(Rhythm, { data })),
              // One session or task is no year
              view.session === undefined && view.task === undefined ? h(Year, { data, measure: view.measure, onDay }) : null,
              h(About, { data }),
            ),
        sharing ? h(Share, { data, view, onClose: () => setSharing(false) }) : null,
      )
    }

    const StatsIcon = ({ size = 20 }) =>
      h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M4 4v15a1 1 0 0 0 1 1h15" }), h("path", { d: "M8.5 16v-4M13 16V7.5M17.5 16v-6" }))

    const inject = ["slots", "sessions", "uiWorkspace"]
    function apply(ctx) {
      host = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-stats: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, StatsPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.8, label: LABEL }, StatsIcon))
    }

    return { apply, inject, StatsPage, money, compact, headline, spentOf, bucketsOf, ticksOf, levelsOf, cardOf, changeOf, nameOf, query, API, PANEL_ID, LABEL, ROLES, OUTCOMES, THEMES }
  },
})
