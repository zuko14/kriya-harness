// The Context tab, browser half: a right-sidebar page (the seat the Overview and Changes tabs use)
// showing what the open session's latest request was made of, how full the model's window is, the
// skills installed (used ones first, with how often), the MCP servers and what ran on them, and the
// connectors and Kriya tools used. It reads only this plugin's route (index.js); no DSH file is
// edited (HD-02). Plain React and DSH's theme tokens.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-context",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-context"
    const KIND = "kriya-context"
    const API = "api/kriya.context"
    const REFRESH_MS = 4000
    // One hue per category, readable on light and dark
    const COLORS = { system: "#d97706", kriya: "#6366f1", systemTools: "#14b8a6", kriyaTools: "#0ea5e9", mcpTools: "#f97316", skills: "#a855f7", memory: "#ec4899", messages: "#3b82f6", toolResults: "#64748b" }

    const CSS = `
.kh-cx { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; padding: 4px 0 16px; }
.kh-cx-sec { padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-cx-sec:last-child { border-bottom: 0; }
.kh-cx-h { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.kh-cx-h > span { flex: 1; min-width: 0; }
.kh-cx-big { display: flex; align-items: baseline; gap: 8px; }
.kh-cx-big b { font-size: 15px; }
.kh-cx-dim { color: var(--dsw-alias-label-secondary); }
.kh-cx-small { font-size: 12px; line-height: 1.45; }
.kh-cx-bar { display: flex; height: 8px; border-radius: 4px; overflow: hidden; margin: 8px 0 10px; background: var(--dsw-alias-border-l2); }
.kh-cx-bar > span { display: block; height: 100%; }
.kh-cx-row { display: flex; align-items: center; gap: 8px; min-height: 26px; }
.kh-cx-dot { flex: none; width: 9px; height: 9px; border-radius: 2px; }
.kh-cx-lab { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-cx-num { flex: none; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); min-width: 4.2em; text-align: right; }
.kh-cx-pill { flex: none; font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.kh-cx-pill.yes { color: var(--dsw-alias-link); border-color: currentColor; }
.kh-cx-pill.bad { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); border-color: currentColor; }
.kh-cx-skill .kh-cx-lab { white-space: normal; }
.kh-cx-skill.no { color: var(--dsw-alias-label-tertiary); }
.kh-cx-btn { min-width: 44px; min-height: 44px; margin: -12px -10px -12px 0; border: 0; border-radius: 10px; background: transparent; color: inherit; cursor: pointer; display: grid; place-items: center; }
.kh-cx-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-cx-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-cx-more { min-height: 44px; width: 100%; border: 0; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; text-align: left; padding: 0; }
.kh-cx-note { padding: 14px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.kh-cx-error { padding: 12px 14px; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-cx-list { margin: 4px 0 0; padding: 0; list-style: none; }
.kh-cx-list li { min-height: 22px; display: flex; gap: 8px; align-items: baseline; }
.kh-cx-act { min-height: 44px; min-width: 44px; padding: 0 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-cx-act:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-cx-act:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-cx-act[disabled] { opacity: 0.6; cursor: default; }
.kh-cc { display: flex; flex-direction: column; gap: 8px; line-height: 1.45; }
.kh-cc p { margin: 0; }
.kh-cc-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.kh-cc-line > .kh-cx-lab { flex: 1 1 120px; white-space: normal; }
.kh-cc-field { display: flex; flex-direction: column; gap: 4px; }
.kh-cc-more > summary { min-height: 44px; display: flex; align-items: center; color: var(--dsw-alias-link); cursor: pointer; border-radius: 8px; }
.kh-cc-more > summary:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-cc-more > :not(summary) { margin-bottom: 10px; }
.kh-cc-sw { min-width: 44px; min-height: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 8px; }
.kh-cc-sw[aria-checked="true"] { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); }
.kh-cc-seg { display: flex; flex-wrap: wrap; gap: 6px; }
.kh-cc-seg button { min-width: 44px; min-height: 44px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.kh-cc-seg button[aria-pressed="true"] { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); font-weight: 600; }
.kh-cc-sw:focus-visible, .kh-cc-seg button:focus-visible, .kh-cc-in:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-cc-in { width: 100%; box-sizing: border-box; min-height: 64px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; resize: vertical; }
select.kh-cc-in { min-height: 44px; width: auto; max-width: 100%; }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    const icon = (d, size = 16) =>
      h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, ...d.map((path, i) => h("path", { key: i, d: path })))
    const ICONS = { context: ["M12 3a9 9 0 1 0 9 9h-9Z", "M15 3.5A9 9 0 0 1 20.5 9H15Z"], refresh: ["M20 11a8 8 0 1 0-2.3 5.7", "M20 4v7h-7"] }

    const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n ?? 0))
    const Section = (title, children, action) => h("section", { className: "kh-cx-sec", "aria-label": title }, h("h3", { className: "kh-cx-h" }, h("span", null, title), action), children)

    function Context({ c, live, action }) {
      if (!c) return Section("Context", h("div", { className: "kh-cx-dim kh-cx-small" }, live ? "Measured from the first request: send a message and it appears here." : "Open this session to measure its context."), action)
      const label = c.reported ? "reported by the provider" : "estimated, 4 characters a token"
      return Section("Context", [
        h("div", { key: "b", className: "kh-cx-big" }, h("b", null, c.percent !== undefined ? `${c.percent}% used` : `${fmt(c.used)} tokens`), h("span", { className: "kh-cx-dim" }, c.window ? `${fmt(c.used)} / ${fmt(c.window)}` : "")),
        h(
          "div",
          { key: "bar", className: "kh-cx-bar", role: "img", "aria-label": c.rows.map((r) => `${r.label} ${fmt(r.tokens)}`).join(", ") },
          ...c.rows.map((r) => h("span", { key: r.id, style: { width: `${c.window ? (r.tokens / c.window) * 100 : c.used > 0 ? (r.tokens / c.used) * 100 : 0}%`, background: COLORS[r.id] } }))
        ),
        ...c.rows.map((r) => h("div", { key: r.id, className: "kh-cx-row" }, h("span", { className: "kh-cx-dot", style: { background: COLORS[r.id] } }), h("span", { className: "kh-cx-lab" }, r.label), h("span", { className: "kh-cx-num" }, fmt(r.tokens)), h("span", { className: "kh-cx-num" }, `${r.percent}%`))),
        c.free !== undefined && h("div", { key: "f", className: "kh-cx-row kh-cx-dim" }, h("span", { className: "kh-cx-dot", style: { background: "var(--dsw-alias-border-l2)" } }), h("span", { className: "kh-cx-lab" }, "Free space"), h("span", { className: "kh-cx-num" }, fmt(c.free)), h("span", { className: "kh-cx-num" }, `${Math.round((c.free / c.window) * 1000) / 10}%`)),
        h("div", { key: "n", className: "kh-cx-dim kh-cx-small", style: { marginTop: 6 } }, `Latest request${c.model ? ` to ${c.model}` : ""}: ${c.tools} tools${c.deferredTools ? ` (${c.deferredTools} loaded on demand)` : ""}; ${label}.`),
      ], action)
    }

    function Skills({ skills }) {
      const [all, setAll] = useState(false)
      const used = skills.filter((s) => s.used)
      const shown = all ? skills : used.length ? used : skills.slice(0, 8)
      return Section(
        `Skills · ${used.length} used of ${skills.length} installed`,
        skills.length
          ? [
              ...shown.map((s) => h("div", { key: s.name, className: `kh-cx-row kh-cx-skill${s.used ? "" : " no"}`, title: s.description }, h("span", { className: "kh-cx-lab" }, s.name, s.source ? h("span", { className: "kh-cx-dim" }, ` · ${s.source}`) : null), h("span", { className: `kh-cx-pill${s.loaded ? " yes" : ""}`, title: s.loaded ? "The agent loaded it with the skill tool" : s.inlined ? "Kriya put it in the prompt; the agent didn't load it itself" : undefined }, s.loaded ? `loaded ×${s.loaded}${s.inlined ? " · inlined" : ""}` : s.inlined ? `inlined ×${s.inlined}` : "not used"))),
              skills.length > shown.length || all ? h("button", { key: "m", type: "button", className: "kh-cx-more", onClick: () => setAll((a) => !a) }, all ? "Show used only" : `Show all ${skills.length}`) : null,
            ]
          : h("div", { className: "kh-cx-dim" }, "No skills installed.")
      )
    }

    function Mcp({ mcp }) {
      return Section(
        "MCP servers",
        mcp.length
          ? mcp.map((m) => h("div", { key: m.id, className: "kh-cx-row", title: m.error ?? undefined }, h("span", { className: "kh-cx-lab" }, m.id, h("span", { className: "kh-cx-dim" }, ` · ${m.tools} tools`)), h("span", { className: `kh-cx-pill${m.state === "failed" ? " bad" : m.used ? " yes" : ""}` }, m.state === "connected" ? (m.used ? `used ×${m.used}` : "connected") : m.state)))
          : h("div", { className: "kh-cx-dim" }, "None added. Add one on the MCP page.")
      )
    }

    function Used({ used }) {
      const lists = [["connectors", "Connectors"], ["kriya", "Kriya tools"]].filter(([k]) => used[k]?.length)
      return Section(
        "Connectors and Kriya tools used",
        lists.length ? lists.map(([k, label]) => h("div", { key: k, className: "kh-cx-row kh-cx-small" }, h("span", { className: "kh-cx-lab", style: { whiteSpace: "normal" } }, h("b", null, `${label}: `), used[k].map((u) => `${u.name} ×${u.count}`).join(", ")))) : h("div", { className: "kh-cx-dim" }, "Nothing yet in this session.")
      )
    }

    // Harness 3.0 HX11/HX12 (context-engine on; UX_SPEC §10): cache, breaks, forecast, side and child lines,
    // skills off, tool search and the diagnostics confirmation. Absent from the payload, nothing is drawn
    const pct = (p) => (p === null || p === undefined ? "not reported by this provider" : `${p}% cached`)
    const row = (key, label, value, title) => h("div", { key, className: "kh-cx-row kh-cx-small", title }, h("span", { className: "kh-cx-lab" }, label), h("span", { className: "kh-cx-num", style: { minWidth: 0 } }, value))
    const count = (n) => (n === 1 ? "once" : `${n} times`)
    /** H4-26: the whole session, from its record on this computer; the split is by characters, so it says about */
    function Went({ w }) {
      const [all, setAll] = useState(false)
      const parts = [...w.categories, ...(w.notExplained ? [{ id: "none", label: "Not explained", tokens: w.notExplained }] : [])]
      const share = (n) => `${Math.round((n / (w.prompt || 1)) * 100)}%`
      return Section("Where your tokens went", [
        h("div", { key: "b", className: "kh-cx-big" }, h("b", null, `${fmt(w.prompt)} tokens sent`), h("span", { className: "kh-cx-dim" }, `${w.requests} request${w.requests === 1 ? "" : "s"} · ${fmt(w.output)} written`)),
        h("div", { key: "bar", className: "kh-cx-bar", role: "img", "aria-label": parts.map((r) => `${r.label} about ${fmt(r.tokens)}`).join(", ") }, ...parts.map((r) => h("span", { key: r.id, style: { width: `${(r.tokens / (w.prompt || 1)) * 100}%`, background: COLORS[r.id] ?? "transparent" } }))),
        ...parts.map((r) => h("div", { key: r.id, className: "kh-cx-row" }, h("span", { className: "kh-cx-dot", style: { background: COLORS[r.id] ?? "var(--dsw-alias-border-l2)" } }), h("span", { className: "kh-cx-lab" }, r.label), h("span", { className: "kh-cx-num" }, `about ${fmt(r.tokens)}`), h("span", { className: "kh-cx-num" }, share(r.tokens)))),
        ...w.lost.map((l) => row(`l${l.cause}`, `Lost cache · ${l.why}`, `about ${fmt(l.tokens)} · ${count(l.times)}`)),
        w.lost.length ? null : row("l", "Lost cache", "none seen"),
        w.repeated.steps ? row("rp", "Repeated attempts", `${fmt(w.repeated.tokens)} · ${w.repeated.requests} requests`, "From a step's first failed check to its last one") : null,
        w.helpers.sessions ? row("hs", "Helpers and builders", `${fmt(w.helpers.tokens)} more`, "Not in the numbers above") : null,
        ...w.aside.map((a) => row(`a${a.purpose}`, `Beside the work · ${a.purpose}`, `${fmt(a.tokens)} more`)),
        w.uncounted ? row("un", "Answers without a count", String(w.uncounted), "The provider gave no token counts for these") : null,
        w.costMicroUsd === null ? null : row("m", "Reported cost", `$${(w.costMicroUsd / 1e6).toFixed(4)}`),
        ...(all ? w.tools.map((t) => row(`t${t.name}`, t.name, `about ${fmt(t.schema + t.results)}`, `${fmt(t.schema)} describing it, ${fmt(t.results)} in what it answered`)) : []),
        w.tools.length ? h("button", { key: "all", type: "button", className: "kh-cx-more", "aria-expanded": all, onClick: () => setAll(!all) }, all ? "Hide tools" : "Show by tool") : null,
        ...w.tips.map((t, i) => h("p", { key: `tip${i}`, className: "kh-cx-small", style: { margin: "6px 0 0" } }, t)),
        h("div", { key: "n", className: "kh-cx-dim kh-cx-small", style: { marginTop: 6 } }, "Totals are the provider's; the split is by characters. This whole session, from its record on this computer."),
      ])
    }

    function Engine({ e, sessionId, reload }) {
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(null)
      const c = e.cache ?? {}
      const f = e.forecast ?? {}
      const d = e.diagnostics
      const useCheckers = async (use) => {
        setBusy(true)
        setFailed(null)
        try {
          const r = await fetch("api/kriya.diagnostics", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, use }) })
          const body = await r.json().catch(() => ({}))
          if (!r.ok) throw new Error(body.error || `Kriya answered ${r.status}.`)
          reload()
        } catch (err) {
          setFailed(err.message)
        } finally {
          setBusy(false)
        }
      }
      const breaks = c.breaks ?? []
      return h(
        React.Fragment,
        null,
        e.went ? h(Went, { key: "went", w: e.went }) : null,
        Section(
          "Cache and cost",
          h(
            "div",
            null,
            row("r", "This request", c.request ? `${pct(c.request.percent)}${c.request.percent !== null ? ` · ${fmt(c.request.cached)} of ${fmt(c.request.input)}` : ""}` : c.requests ? "waiting for the provider's usage" : "no request yet"),
            row("s", "This session", c.session ? `${pct(c.session.percent)} · ${fmt(c.session.cached)} of ${fmt(c.session.input)}` : c.requests ? "not reported by this provider" : "no request yet"),
            row("f", "Forecast", `~${fmt(f.requests ?? 0)} requests · ~${fmt((f.inputTokens ?? 0) + (f.outputTokens ?? 0))} tokens`, f.basis === "rough" ? "Rough: fewer than 10 of your own runs in this mode and class yet" : `From your last ${f.runs} runs`),
            row("fc", "Forecast cost", f.costMicroUsd === null || f.costMicroUsd === undefined ? "price unknown" : `$${(f.costMicroUsd / 1e6).toFixed(4)}`),
            row("sp", "Spent so far", f.spentInput || f.spentOutput ? `${fmt(f.spentInput ?? 0)} in · ${fmt(f.spentOutput ?? 0)} out tokens` : "nothing reported yet"),
            row("sd", "Side questions", `${fmt(e.spend?.side ?? 0)} tokens`),
            row("ch", "Subagents and builders", `${fmt(e.spend?.children ?? 0)} tokens`),
            e.skillsOff?.off ? row("sk", `Skills off here (${e.skillsOff.off})`, `~${fmt(e.skillsOff.tokens)} tokens saved a request`) : null,
            e.toolSearch?.deferring ? row("ts", "Tool search", `${e.toolSearch.deferred} of ${e.toolSearch.tools} MCP tools loaded on demand`) : null,
            h("div", { key: "fn", className: "kh-cx-dim kh-cx-small", style: { marginTop: 4 } }, f.basis === "rough" ? "The forecast is rough until you have 10 runs of your own in this mode." : `Forecast from your last ${f.runs} runs in ${f.mode ? `${f.mode} mode` : "this mode"}.`)
          )
        ),
        Section(
          `Cache breaks (${breaks.filter((b) => b.event === "break").length})`,
          breaks.length
            ? h("ul", { className: "kh-cx-list kh-cx-small" }, ...breaks.map((b, i) => h("li", { key: i }, h("span", { className: `kh-cx-pill${b.event === "break" ? " bad" : ""}` }, b.event === "break" ? "break" : "tool loaded"), h("span", { className: "kh-cx-lab" }, b.event === "break" ? b.section : b.tool), h("span", { className: "kh-cx-dim" }, `request ${b.request}`))))
            : h("div", { className: "kh-cx-dim kh-cx-small" }, "None: the stable part of the prompt hasn't changed in this session.")
        ),
        d
          ? Section(
              "Diagnostics after edits",
              h(
                "div",
                { className: "kh-cx-small" },
                d.detected.length
                  ? h("ul", { className: "kh-cx-list" }, ...d.detected.map((x) => h("li", { key: x.id }, h("span", { className: "kh-cx-lab" }, x.label), h("span", { className: `kh-cx-pill${d.confirmed.includes(x.id) ? " yes" : ""}` }, d.confirmed.includes(x.id) ? "runs after edits" : "not confirmed"))))
                  : h("div", { className: "kh-cx-dim" }, "No checker installed in this project. Kriya never installs one."),
                d.detected.length ? h("button", { type: "button", className: "kh-cx-act", style: { marginTop: 8 }, disabled: busy, onClick: () => useCheckers(!d.confirmed.length) }, d.confirmed.length ? "Stop using these checkers" : "Use these checkers") : null,
                d.detected.length ? h("div", { className: "kh-cx-dim", style: { marginTop: 6 } }, "They run your project's own code (configs, build scripts), so only after you confirm; never in Read only.") : null,
                failed && h("div", { className: "kh-cx-error", role: "alert", style: { padding: "6px 0 0" } }, failed)
              )
            )
          : null
      )
    }

    // Harness 3.1 compact-controls (REAUDIT HXR-67): drawn only while api/kriya.context.compact answers 200; off, the
    // route is absent (404) and nothing here renders or polls
    const COMPACT_API = "api/kriya.context.compact"
    const pctOf = (r) => `${Math.round(r * 100)}%`
    const RETAINS = [0.05, 0.1, 0.16, 0.2, 0.25, 0.3, 0.4]
    function Compaction({ sessionId }) {
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState(null)
      const [focus, setFocus] = useState("")
      const [busy, setBusy] = useState(false)
      const [status, setStatus] = useState(null)
      const [failed, setFailed] = useState(null)
      useEffect(() => {
        let gone = false
        fetch(`${COMPACT_API}?${new URLSearchParams({ session: sessionId })}`, { credentials: "same-origin" })
          .then(async (r) => {
            if (gone || r.status === 404) return
            const body = await r.json().catch(() => ({}))
            if (gone) return
            if (!r.ok) throw new Error(body.error || `Kriya answered ${r.status}.`)
            setData(body)
            setDraft({ autoCompact: body.settings.autoCompact.value, thresholdRatio: body.settings.thresholdRatio.value, retainRatio: body.settings.retainRatio.value, defaultFocus: body.settings.defaultFocus.value })
          })
          .catch((e) => !gone && setFailed(e.message))
        return () => {
          gone = true
        }
      }, [sessionId])
      if (!data || !draft) return failed ? Section("Compaction", h("div", { className: "kh-cx-error", role: "alert", style: { padding: 0 } }, failed)) : null
      const post = async (body) => {
        setBusy(true)
        setFailed(null)
        setStatus(null)
        try {
          const r = await fetch(COMPACT_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, ...body }) })
          const out = await r.json().catch(() => ({}))
          if (!r.ok) throw new Error(out.error || `Kriya answered ${r.status}.`)
          return out
        } catch (e) {
          setFailed(e.message)
          return null
        } finally {
          setBusy(false)
        }
      }
      const save = async (scope) => {
        const out = await post({ action: "save", scope, settings: { autoCompact: draft.autoCompact, thresholdRatio: draft.thresholdRatio, retainRatio: draft.retainRatio, defaultFocus: draft.defaultFocus || null } })
        if (out) {
          setData({ ...data, settings: out.settings })
          setStatus(scope === "project" ? "Saved for this project. It applies the next time Kriya starts." : "Saved for you. It applies the next time Kriya starts.")
        }
      }
      const compactNow = async () => {
        const out = await post({ action: "compact", focus })
        if (out) setStatus(out.text)
      }
      const maxRetain = draft.thresholdRatio / 2
      const now = data.settings
      const from = (key) => now[key].from
      const changed = ["autoCompact", "thresholdRatio", "retainRatio"].some((key) => draft[key] !== now[key].value)
      const defaults = (v, key) => (v === data.defaults[key] ? " (default)" : "")
      return Section(
        "Compaction",
        h(
          "div",
          { className: "kh-cc" },
          h("p", null, now.autoCompact.value ? `Automatic at ${pctOf(now.thresholdRatio.value)} full; the newest ${pctOf(now.retainRatio.value)} stays word for word.` : "Manual only: nothing is compacted until you ask."),
          h("label", { className: "kh-cc-field" }, "What should stay in view? (optional)", h("textarea", { className: "kh-cc-in", maxLength: data.limits.focus, placeholder: now.defaultFocus.value || "e.g. the failing test and the API contract", value: focus, onChange: (e) => setFocus(e.target.value) })),
          h("div", { className: "kh-cc-line" }, h("button", { type: "button", className: "kh-cx-act", disabled: busy, onClick: compactNow }, busy ? "Working…" : "Compact now"), focus.length > data.limits.focus * 0.8 ? h("span", { className: "kh-cx-dim" }, `${data.limits.focus - focus.length} characters left`) : null),
          status && h("p", { role: "status" }, status),
          failed && h("div", { className: "kh-cx-error", role: "alert", style: { padding: 0 } }, failed),
          h(
            "details",
            { className: "kh-cc-more" },
            h("summary", null, "Change the settings"),
            h("div", { className: "kh-cc-line" }, h("span", { className: "kh-cx-lab", id: "kh-cc-auto" }, "Compact automatically ", h("span", { className: "kh-cx-dim" }, `· ${from("autoCompact")}`)), h("button", { type: "button", role: "switch", className: "kh-cc-sw", "aria-checked": String(draft.autoCompact), "aria-labelledby": "kh-cc-auto", onClick: () => setDraft({ ...draft, autoCompact: !draft.autoCompact }) }, draft.autoCompact ? "On" : "Off")),
            h("div", { className: "kh-cc-field", id: "kh-cc-th" }, h("span", null, "When the context is this full ", h("span", { className: "kh-cx-dim" }, `· ${from("thresholdRatio")}`))),
            h("div", { className: "kh-cc-seg", role: "group", "aria-labelledby": "kh-cc-th" }, ...[...new Set([...data.presets, data.defaults.thresholdRatio])].sort((a, b) => a - b).map((v) => h("button", { key: v, type: "button", "aria-pressed": String(draft.thresholdRatio === v), onClick: () => setDraft({ ...draft, thresholdRatio: v, retainRatio: draft.retainRatio < v / 2 ? draft.retainRatio : Math.max(...RETAINS.filter((r) => r < v / 2)) }) }, `${pctOf(v)}${defaults(v, "thresholdRatio")}`))),
            h("label", { className: "kh-cc-field" }, h("span", null, "Keep the newest, word for word ", h("span", { className: "kh-cx-dim" }, `· ${from("retainRatio")}`)), h("select", { className: "kh-cc-in", value: String(draft.retainRatio), onChange: (e) => setDraft({ ...draft, retainRatio: Number(e.target.value) }) }, ...RETAINS.filter((r) => r < maxRetain).map((r) => h("option", { key: r, value: String(r) }, `${pctOf(r)}${defaults(r, "retainRatio")}`)))),
            h("div", { className: "kh-cc-line" }, h("button", { type: "button", className: "kh-cx-act", disabled: busy || !changed, onClick: () => save("personal") }, "Save for me"), data.project ? h("button", { type: "button", className: "kh-cx-act", disabled: busy || !changed, onClick: () => save("project") }, "Save for this project") : null),
            h("p", { className: "kh-cx-dim" }, `Applies on next start. ${data.scope}`),
          ),
        ),
      )
    }

    function ContextBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      // The session on screen now: an answer for one the person already left is dropped
      const current = useRef(sessionId)
      current.current = sessionId
      useEffect(() => {
        setData(null)
        setError(null)
      }, [sessionId])
      const load = useCallback(async () => {
        if (!sessionId) return
        const asked = sessionId
        try {
          const response = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, { credentials: "same-origin" })
          const body = await response.json().catch(() => ({}))
          if (current.current !== asked) return
          if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
          setData(body)
          setError(null)
        } catch (e) {
          if (current.current === asked) setError(e.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : e.message)
        }
      }, [sessionId])
      useEffect(() => {
        if (!visible) return
        load()
        // A hidden browser tab doesn't poll
        const timer = setInterval(() => (typeof document !== "undefined" && document.hidden ? undefined : load()), REFRESH_MS)
        return () => clearInterval(timer)
      }, [visible, load])

      if (!sessionId) return h("div", { className: "kh-cx-note" }, "Start or open a session to see its context.")
      if (error && !data) return h("div", { className: "kh-cx-error", role: "alert" }, error)
      if (!data) return h("div", { className: "kh-cx-note" }, "Loading…")
      const refresh = h("button", { type: "button", className: "kh-cx-btn", onClick: load, "aria-label": "Measure again", title: "Measure again" }, icon(ICONS.refresh))
      return h(
        "div",
        { className: "kh-cx" },
        error && h("div", { className: "kh-cx-error", role: "alert" }, error),
        h(Context, { key: "x", c: data.context, live: data.live, action: refresh }),
        data.compactControls ? h(Compaction, { key: `cc-${sessionId}`, sessionId }) : null,
        data.engine ? h(Engine, { key: "e", e: data.engine, sessionId, reload: load }) : null,
        h(Skills, { key: "s", skills: data.skills }),
        h(Mcp, { key: "m", mcp: data.mcp }),
        h(Used, { key: "u", used: data.used })
      )
    }

    const definition = {
      id: PLUGIN,
      kind: KIND,
      priority: "extension",
      title: () => "Context",
      guide: [{ id: "context", order: 7, title: () => "Context", description: () => "What the model sees: context use, skills, MCP tools and connectors", icon: () => icon(ICONS.context, 20) }],
    }

    const inject = ["slots", "sidebarRightTabs"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-context: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-context: type")
      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, ContextBody)), "kriya-context: body")
    }

    return { apply, inject, ContextBody, definition, API }
  },
})
