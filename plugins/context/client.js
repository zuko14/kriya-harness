// The Context tab, browser half: a right-sidebar page (the seat the Overview and Changes tabs use)
// showing what the open session's latest request was made of, how full the model's window is, the
// skills installed (used ones first, with how often), the MCP servers and what ran on them, and the
// connectors and Kriya tools used. It reads only this plugin's route (index.js); no DSH file is
// edited (HD-02). Plain React and DSH's theme tokens.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-context",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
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
.kh-cx-dim { color: var(--dsw-alias-label-tertiary); }
.kh-cx-small { font-size: 12px; line-height: 1.45; }
.kh-cx-bar { display: flex; height: 8px; border-radius: 4px; overflow: hidden; margin: 8px 0 10px; background: var(--dsw-alias-border-l2); }
.kh-cx-bar > span { display: block; height: 100%; }
.kh-cx-row { display: flex; align-items: center; gap: 8px; min-height: 26px; }
.kh-cx-dot { flex: none; width: 9px; height: 9px; border-radius: 2px; }
.kh-cx-lab { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-cx-num { flex: none; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); min-width: 4.2em; text-align: right; }
.kh-cx-pill { flex: none; font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.kh-cx-pill.yes { color: var(--dsw-alias-link); border-color: currentColor; }
.kh-cx-pill.bad { color: var(--dsw-alias-state-error-primary); border-color: currentColor; }
.kh-cx-skill .kh-cx-lab { white-space: normal; }
.kh-cx-skill.no { color: var(--dsw-alias-label-tertiary); }
.kh-cx-btn { min-width: 44px; min-height: 44px; margin: -12px -10px -12px 0; border: 0; border-radius: 10px; background: transparent; color: inherit; cursor: pointer; display: grid; place-items: center; }
.kh-cx-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-cx-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-cx-more { min-height: 44px; width: 100%; border: 0; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; text-align: left; padding: 0; }
.kh-cx-note { padding: 14px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.kh-cx-error { padding: 12px 14px; color: var(--dsw-alias-state-error-primary); }
.kh-cx-list { margin: 4px 0 0; padding: 0; list-style: none; }
.kh-cx-list li { min-height: 22px; display: flex; gap: 8px; align-items: baseline; }
.kh-cx-act { min-height: 44px; min-width: 44px; margin-top: 8px; padding: 0 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-cx-act:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-cx-act:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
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

    function Context({ c, live }) {
      if (!c) return Section("Context", h("div", { className: "kh-cx-dim kh-cx-small" }, live ? "Measured from the first request: send a message and it appears here." : "Open this session to measure its context."))
      const label = c.reported ? "reported by the provider" : "estimated, 4 characters a token"
      return Section("Context", [
        h("div", { key: "b", className: "kh-cx-big" }, h("b", null, c.percent !== undefined ? `${c.percent}% used` : `${fmt(c.used)} tokens`), h("span", { className: "kh-cx-dim" }, c.window ? `${fmt(c.used)} / ${fmt(c.window)}` : "")),
        h(
          "div",
          { key: "bar", className: "kh-cx-bar", role: "img", "aria-label": c.rows.map((r) => `${r.label} ${fmt(r.tokens)}`).join(", ") },
          ...c.rows.map((r) => h("span", { key: r.id, style: { width: `${c.window ? (r.tokens / c.window) * 100 : (r.tokens / c.used) * 100}%`, background: COLORS[r.id] } }))
        ),
        ...c.rows.map((r) => h("div", { key: r.id, className: "kh-cx-row" }, h("span", { className: "kh-cx-dot", style: { background: COLORS[r.id] } }), h("span", { className: "kh-cx-lab" }, r.label), h("span", { className: "kh-cx-num" }, fmt(r.tokens)), h("span", { className: "kh-cx-num" }, `${r.percent}%`))),
        c.free !== undefined && h("div", { key: "f", className: "kh-cx-row kh-cx-dim" }, h("span", { className: "kh-cx-dot", style: { background: "var(--dsw-alias-border-l2)" } }), h("span", { className: "kh-cx-lab" }, "Free space"), h("span", { className: "kh-cx-num" }, fmt(c.free)), h("span", { className: "kh-cx-num" }, `${Math.round((c.free / c.window) * 1000) / 10}%`)),
        h("div", { key: "n", className: "kh-cx-dim kh-cx-small", style: { marginTop: 6 } }, `Latest request${c.model ? ` to ${c.model}` : ""}: ${c.tools} tools${c.deferredTools ? ` (${c.deferredTools} loaded on demand)` : ""}; ${label}.`),
      ])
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
        Section(
          "Cache and cost",
          h(
            "div",
            null,
            row("r", "This request", c.request ? `${pct(c.request.percent)}${c.request.percent !== null ? ` · ${fmt(c.request.cached)} of ${fmt(c.request.input)}` : ""}` : c.requests ? "waiting for the provider's usage" : "no request yet"),
            row("s", "This session", c.session ? `${pct(c.session.percent)} · ${fmt(c.session.cached)} of ${fmt(c.session.input)}` : c.requests ? "not reported by this provider" : "no request yet"),
            row("f", "Forecast", `~${fmt(f.requests ?? 0)} requests · ~${fmt((f.inputTokens ?? 0) + (f.outputTokens ?? 0))} tokens`, f.basis === "rough" ? "Rough: fewer than 10 of your own runs in this mode and class yet" : `From your last ${f.runs} runs`),
            row("fc", "Forecast cost", f.costMicroUsd === null || f.costMicroUsd === undefined ? "price unknown" : `$${(f.costMicroUsd / 1e6).toFixed(4)}`),
            row("sp", "Spent so far", f.spentInput ? `${fmt(f.spentInput)} in · ${fmt(f.spentOutput ?? 0)} out tokens` : "nothing reported yet"),
            row("sd", "Side questions", `${fmt(e.spend?.side ?? 0)} tokens`),
            row("ch", "Subagents and builders", `${fmt(e.spend?.children ?? 0)} tokens`),
            e.skillsOff?.off ? row("sk", `Skills off here (${e.skillsOff.off})`, `~${fmt(e.skillsOff.tokens)} tokens saved a request`) : null,
            e.toolSearch?.deferring ? row("ts", "Tool search", `${e.toolSearch.deferred} of ${e.toolSearch.tools} MCP tools loaded on demand`) : null,
            h("div", { key: "fn", className: "kh-cx-dim kh-cx-small", style: { marginTop: 4 } }, `Forecast for ${f.mode ?? "default"} mode on a ${f.cls ?? "C3"} model: ${f.basis === "rough" ? "rough until 10 of your runs exist" : `from your last ${f.runs} runs`}.`)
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
                d.detected.length ? h("button", { type: "button", className: "kh-cx-act", disabled: busy, onClick: () => useCheckers(!d.confirmed.length) }, d.confirmed.length ? "Stop using these checkers" : "Use these checkers") : null,
                d.detected.length ? h("div", { className: "kh-cx-dim", style: { marginTop: 6 } }, "They run your project's own code (configs, build scripts), so only after you confirm; never in Read only.") : null,
                failed && h("div", { className: "kh-cx-error", role: "alert", style: { padding: "6px 0 0" } }, failed)
              )
            )
          : null
      )
    }

    function ContextBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const load = useCallback(async () => {
        if (!sessionId) return
        try {
          const response = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, { credentials: "same-origin" })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
          setData(body)
          setError(null)
        } catch (e) {
          setError(e.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : e.message)
        }
      }, [sessionId])
      useEffect(() => {
        if (!visible) return
        load()
        const timer = setInterval(load, REFRESH_MS)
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
        h(React.Fragment, { key: "c" }, Section("This session", h("div", { className: "kh-cx-dim kh-cx-small" }, "What the model was sent, what it used, from the requests and tool runs themselves."), refresh)),
        h(Context, { key: "x", c: data.context, live: data.live }),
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
