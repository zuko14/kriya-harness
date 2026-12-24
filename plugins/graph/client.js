// The Graph tab, browser half: the session's plan as a graph, step by step,
// from the loop's own records (GET api/kriya.progress, the Progress tab's
// route), so what it draws is what ran, never what the model said. A flow is
// designed in Kriya; this is where you watch it on the machine doing the work.
// Each step is a card: click it for what it needs, what waits for it and how it
// is judged. The step to look at now is open until the person picks another.
// Plain React, SVG and DSH's theme tokens; no DSH file is edited (HD-02).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-graph",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-graph"
    const KIND = "kriya-graph"
    const API = "api/kriya.progress"
    const REFRESH_MS = 3000
    const CARD_H = 76
    const ROW = 116
    const GAP = 14
    // One step a row fills the tab; side by side, each keeps room for two lines of title
    const ONE = 300
    const MANY = 184
    const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5]
    const FIT_MIN = 0.75

    const CSS = `
.kh-gr { height: 100%; box-sizing: border-box; display: flex; flex-direction: column; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-gr-top { flex: none; padding: 12px 14px 8px; display: flex; flex-direction: column; gap: 6px; }
.kh-gr-goal { line-height: 1.45; margin: 0; font-weight: 500; overflow-wrap: anywhere; }
.kh-gr-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; }
.kh-gr-sum { color: var(--dsw-alias-label-secondary); }
.kh-gr-zoom { display: inline-flex; margin-right: -10px; }
.kh-gr-zoom button { min-width: 44px; min-height: 44px; padding: 0 10px; border: 0; border-radius: 10px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-variant-numeric: tabular-nums; cursor: pointer; }
.kh-gr-zoom button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.kh-gr-zoom button:disabled { opacity: .45; cursor: default; }
.kh-gr-view { flex: 1 1 auto; min-height: 140px; overflow: auto; padding: 4px 14px 16px; }
.kh-gr-size { position: relative; margin: 0 auto; }
.kh-gr-map { position: absolute; inset: 0 auto auto 0; transform-origin: 0 0; }
.kh-gr-map svg { position: absolute; inset: 0; overflow: visible; }
.kh-gr-card { position: absolute; box-sizing: border-box; height: ${CARD_H}px; padding: 9px 12px; display: flex; flex-direction: column; justify-content: space-between; gap: 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-primary, Canvas)); color: inherit; font: inherit; text-align: left; cursor: pointer; }
.kh-gr-card:hover { border-color: var(--dsw-alias-label-tertiary); }
.kh-gr-card.pass { border-color: var(--dsw-alias-state-success-primary); }
.kh-gr-card.blocked { border-color: var(--dsw-alias-state-error-primary); }
.kh-gr-card.fail { border-color: var(--dsw-alias-state-warn-label); }
.kh-gr-card.building, .kh-gr-card.next { border-color: var(--dsw-alias-link); }
.kh-gr-card.building { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-link) 22%, transparent); }
.kh-gr-card.skipped { border-style: dashed; }
.kh-gr-card[aria-pressed="true"] { border-width: 2px; padding: 8px 11px; }
.kh-gr-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-weight: 500; line-height: 1.3; overflow-wrap: anywhere; }
.kh-gr-state { font-size: 12px; line-height: 1.3; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-gr-state.pass { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-gr-state.blocked { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-gr-state.fail { color: var(--dsw-alias-state-warn-label); }
.kh-gr-state.building, .kh-gr-state.next { color: var(--dsw-alias-link); }
.kh-gr-edge { fill: none; stroke: var(--dsw-alias-label-tertiary); stroke-width: 1.5; }
.kh-gr-edge.done { stroke: var(--dsw-alias-state-success-primary); }
.kh-gr-edge.long { stroke-width: 3; }
.kh-gr-tip { fill: var(--dsw-alias-label-tertiary); }
.kh-gr-tip.done { fill: var(--dsw-alias-state-success-primary); }
.kh-gr-info { flex: 0 1 auto; max-height: 45%; overflow: auto; padding: 12px 14px 16px; border-top: 1px solid var(--dsw-alias-border-l2); display: flex; flex-direction: column; gap: 8px; }
.kh-gr-info h3 { margin: 0; font-size: 14px; font-weight: 560; line-height: 1.35; overflow-wrap: anywhere; }
.kh-gr-info dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 12px; margin: 0; line-height: 1.45; }
.kh-gr-info dt { color: var(--dsw-alias-label-secondary); }
.kh-gr-info dd { margin: 0; overflow-wrap: anywhere; }
.kh-gr :is(button, .kh-gr-view):focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-gr-note { padding: 14px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.kh-gr-error { padding: 10px 14px; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    // A step sits one row below the deepest step it needs. `after` always
    // points back (Loop v2's plan), so one pass in order is enough. Without
    // `after` the plan is a chain, as it runs. Rows are centred on the widest.
    function layers(steps) {
      const row = new Map()
      // An `after` naming a step that isn't in the plan is skipped (no edge into nothing)
      const known = new Set(steps.map((s) => s.n))
      const needs = (s, i) => (s.after?.length ? s.after.filter((d) => known.has(d)) : i === 0 ? [] : s.after ? [] : [steps[i - 1].n])
      steps.forEach((s, i) => row.set(s.n, Math.max(-1, ...needs(s, i).map((d) => row.get(d) ?? -1)) + 1))
      const rows = []
      for (const s of steps) (rows[row.get(s.n)] ??= []).push(s)
      const at = new Map()
      const most = Math.max(1, ...rows.map((list) => list.length))
      const card = most === 1 ? ONE : MANY
      const wide = (count) => count * (card + GAP) - GAP
      rows.forEach((list, r) => list.forEach((s, i) => at.set(s.n, { x: (wide(most) - wide(list.length)) / 2 + i * (card + GAP), y: r * ROW, width: card })))
      const edges = steps.flatMap((s, i) => needs(s, i).map((d) => ({ from: d, to: s.n })))
      return { at, edges, width: wide(most), height: rows.length ? (rows.length - 1) * ROW + CARD_H : 56 }
    }

    const DONE = ["pass", "built", "skipped"]
    /** The edges worth drawing: one that a longer way already implies is left out */
    function direct(edges) {
      const from = (n) => edges.filter((e) => e.from === n).map((e) => e.to)
      const reaches = (a, b) => from(a).some((x) => x === b || reaches(x, b))
      return edges.filter((e) => !from(e.from).some((x) => x !== e.to && reaches(x, e.to)))
    }

    /** The longest chain of steps that wait for each other (it sets how soon the plan can end), when there is more than one way through; of two as long, the one with work left */
    function longest(steps, { at, edges }) {
      const left = new Map(steps.map((s) => [s.n, DONE.includes(s.status) ? 0 : 1]))
      const weigh = (n) => at.get(n).y + left.get(n)
      const chain = [steps.reduce((a, s) => (weigh(s.n) > weigh(a) ? s.n : a), steps[0].n)]
      for (;;) {
        const before = edges.filter((e) => e.to === chain[0]).map((e) => e.from)
        if (!before.length) break
        chain.unshift(before.reduce((a, n) => (weigh(n) > weigh(a) ? n : a)))
      }
      return chain.length < steps.length ? chain : []
    }

    const STATE = {
      pass: "Passed",
      built: "Built, not checked",
      fail: "Failing",
      blocked: "Blocked",
      skipped: "Skipped",
      "not started": "Not started",
    }
    const stateOf = (s) =>
      s.building ? `Building · attempt ${s.building.attempt}` : `${STATE[s.status] ?? s.status}${s.attempts ? ` · ${s.attempts} run${s.attempts === 1 ? "" : "s"}` : ""}`
    const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`

    function Graph({ steps, picked, onPick }) {
      const view = useRef(null)
      const [room, setRoom] = useState(ONE)
      const [zoom, setZoom] = useState(null) // null: as wide as the tab
      useEffect(() => {
        const measure = () => view.current && setRoom(view.current.clientWidth - 28)
        measure()
        const watch = new ResizeObserver(measure)
        watch.observe(view.current)
        return () => watch.disconnect()
      }, [])
      const map = layers(steps)
      const { at, edges, width, height } = map
      const byN = new Map(steps.map((s) => [s.n, s]))
      const needs = (n) => edges.filter((e) => e.to === n).map((e) => e.from)
      const ready = (s) => s.status === "not started" && !s.building && needs(s.n).every((d) => DONE.includes(byN.get(d)?.status))
      const toneOf = (s) => (s.building ? "building" : ready(s) ? "next" : ["built", "not started"].includes(s.status) ? "" : s.status)
      const words = (s) => (ready(s) ? "Up next" : stateOf(s))
      const now = steps.find((s) => s.building) ?? steps.find((s) => s.status === "blocked") ?? steps.find((s) => s.status === "fail") ?? steps.find(ready)
      const open = byN.get(picked) ?? now ?? steps.at(-1)
      const chain = longest(steps, map)
      const onChain = ({ from, to }) => chain.indexOf(to) > 0 && chain[chain.indexOf(to) - 1] === from
      const fit = Math.min(1, Math.max(FIT_MIN, room / width))
      const scale = zoom ?? fit
      const smaller = ZOOMS.findLast((z) => z < scale - 0.01)
      const larger = ZOOMS.find((z) => z > scale + 0.01)
      const done = steps.filter((s) => DONE.includes(s.status) && !s.building).length
      const name = (n) => `${n}. ${byN.get(n)?.title ?? ""}`
      const facts = open
        ? [
            ["Judged by", open.doneWhen],
            ["Needs", needs(open.n).map(name).join("; ")],
            ["Needed by", edges.filter((e) => e.from === open.n).map((e) => name(e.to)).join("; ")],
            ["Files", open.files?.join(", ")],
          ].filter(([, value]) => value)
        : []
      return h(
        React.Fragment,
        null,
        h(
          "div",
          { className: "kh-gr-top", style: { paddingTop: 0 } },
          h(
            "div",
            { className: "kh-gr-bar" },
            h("span", { className: "kh-gr-sum", role: "status" }, `${done} of ${plural(steps.length, "step")} done${now ? ` · step ${now.n}: ${words(now).toLowerCase()}` : ""}`),
            steps.length > 1
              ? h(
                  "span",
                  { className: "kh-gr-zoom", role: "group", "aria-label": "Zoom" },
                  h("button", { type: "button", "aria-label": "Zoom out", disabled: !smaller, onClick: () => setZoom(smaller) }, "−"),
                  h("button", { type: "button", "aria-label": `Fit the tab. Now ${Math.round(scale * 100)}%`, title: "Fit the tab", onClick: () => setZoom(null) }, `${Math.round(scale * 100)}%`),
                  h("button", { type: "button", "aria-label": "Zoom in", disabled: !larger, onClick: () => setZoom(larger) }, "+"),
                )
              : null,
          ),
        ),
        h(
          "div",
          { className: "kh-gr-view", ref: view, role: "group", "aria-label": "Plan", tabIndex: 0 },
          h(
            "div",
            { className: "kh-gr-size", style: { width: width * scale, height: height * scale } },
            h(
              "div",
              { className: "kh-gr-map", style: { width, height, transform: `scale(${scale})` } },
              h(
                "svg",
                { width, height, "aria-hidden": true },
                h("defs", null, ...["", "done"].map((tone) => h("marker", { key: tone, id: `kh-gr-tip${tone}`, viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 9, markerHeight: 9, markerUnits: "userSpaceOnUse", orient: "auto" }, h("path", { className: `kh-gr-tip ${tone}`, d: "M0 0 8 4 0 8Z" })))),
                ...direct(edges).map((e) => {
                  const a = at.get(e.from)
                  const b = at.get(e.to)
                  const [x1, y1, x2, y2] = [a.x + a.width / 2, a.y + CARD_H, b.x + b.width / 2, b.y - 1]
                  const tone = byN.get(e.from)?.status === "pass" ? "done" : ""
                  return h("path", { key: `${e.from}-${e.to}`, className: `kh-gr-edge ${tone} ${onChain(e) ? "long" : ""}`, markerEnd: `url(#kh-gr-tip${tone})`, d: x1 === x2 ? `M ${x1} ${y1} L ${x2} ${y2}` : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}` })
                }),
              ),
              ...steps.map((s) => {
                const p = at.get(s.n)
                const tone = toneOf(s)
                return h("button", { key: s.n, type: "button", className: `kh-gr-card ${tone}`, style: { left: p.x, top: p.y, width: p.width }, "aria-pressed": open === s, "aria-label": `Step ${s.n}: ${s.title}. ${words(s)}`, title: s.title, onClick: () => onPick(s.n) }, h("span", { className: "kh-gr-title" }, `${s.n}. ${s.title}`), h("span", { className: `kh-gr-state ${tone}` }, words(s)))
              }),
            ),
          ),
        ),
        open
          ? h(
              "section",
              { className: "kh-gr-info", "aria-label": `Step ${open.n}` },
              h("h3", null, `${open.n}. ${open.title}`),
              h("span", { className: `kh-gr-state ${toneOf(open)}` }, words(open)),
              facts.length ? h("dl", null, ...facts.flatMap(([k, v]) => [h("dt", { key: `${k}t` }, k), h("dd", { key: `${k}d` }, v)])) : null,
              chain.length ? h("span", { className: "kh-gr-sum" }, `Thick arrows: the longest chain (${plural(chain.length, "step")}), which sets how soon the plan can finish.`) : null,
            )
          : null,
      )
    }

    function GraphBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [plan, setPlan] = useState(undefined)
      const [error, setError] = useState(null)
      const [picked, setPicked] = useState(null)
      // Another session: nothing of the last one's stays on screen
      useEffect(() => {
        setPlan(undefined)
        setError(null)
        setPicked(null)
      }, [sessionId])
      const load = useCallback(
        async (signal) => {
          if (!sessionId) return
          try {
            const response = await fetch(`${API}?session=${encodeURIComponent(sessionId)}`, { credentials: "same-origin", signal })
            const body = await response.json().catch(() => ({}))
            // An answer for a session the person already left is dropped
            if (signal?.aborted) return
            if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
            setError(null)
            setPlan(body.plan)
          } catch (e) {
            if (!signal?.aborted) setError(e.message)
          }
        },
        [sessionId]
      )
      useEffect(() => {
        if (!visible) return
        const stale = new AbortController()
        // A hidden browser tab doesn't poll
        const tick = () => (typeof document !== "undefined" && document.hidden ? undefined : load(stale.signal))
        tick()
        const timer = setInterval(tick, REFRESH_MS)
        return () => {
          clearInterval(timer)
          stale.abort()
        }
      }, [visible, load])
      if (!sessionId) return h("div", { className: "kh-gr-note" }, "Start or open a session to see its graph.")
      if (error && plan === undefined) return h("div", { className: "kh-gr-error", role: "alert" }, error)
      if (plan === undefined) return h("div", { className: "kh-gr-note" }, "Loading…")
      if (!plan) return h("div", { className: "kh-gr-note" }, "No plan yet. The agent plans when a task has several parts, or design one in Kriya under Flows.")
      return h("div", { className: "kh-gr" }, error ? h("div", { className: "kh-gr-error", role: "alert" }, `Not up to date: ${error}`) : null, plan.goal ? h("div", { className: "kh-gr-top" }, h("p", { className: "kh-gr-goal" }, plan.goal)) : null, h(Graph, { steps: plan.steps, picked, onPick: setPicked }))
    }

    const TabIcon = () =>
      h(
        "svg",
        { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("rect", { x: 3, y: 3, width: 8, height: 6, rx: 1.5 }),
        h("rect", { x: 13, y: 15, width: 8, height: 6, rx: 1.5 }),
        h("path", { d: "M7 9v3a3 3 0 0 0 3 3h3" })
      )

    const definition = {
      id: PLUGIN,
      kind: KIND,
      priority: "extension",
      title: () => "Graph",
      guide: [{ id: "graph", order: 7, title: () => "Graph", description: () => "The plan as a graph, from what really ran", icon: TabIcon }],
    }

    const inject = ["slots", "sidebarRightTabs"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-graph: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-graph: type")
      ctx.effect(
        () => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, GraphBody)),
        "kriya-graph: body"
      )
    }

    return { apply, inject, GraphBody, definition, API, layers, stateOf, direct, longest }
  },
})
