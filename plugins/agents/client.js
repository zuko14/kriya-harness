// The Agents panel, browser half (Harness 3.0 HX7, UX_SPEC §5): a tree under the session (the lead,
// then each child, indented by parent: builders, advisor, scout, named agents, side), each row with a
// status dot, name, model, elapsed time and last tool; then the named agents' runs with their whole
// answer, Stop while running and Send to main when done. A box at the top runs one directly
// ("@explore where is billing tested?"): the main agent sees nothing until Send to main, which is the
// person's own prompt through DSH's session API. Reads only this plugin's route (index.js).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-agents",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-agents"
    const KIND = "kriya-agents"
    const API = "api/kriya.agents"
    const REFRESH_MS = 2500

    const CSS = `
.kh-ag { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-ag-sec { padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-ag-h { margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.kh-ag-form { display: flex; gap: 8px; }
.kh-ag-in { flex: 1; min-width: 0; min-height: 44px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; }
.kh-ag-btn { min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.kh-ag-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ag-btn:disabled { opacity: .5; cursor: default; }
.kh-ag-btn.primary { color: var(--dsw-alias-link); border-color: currentColor; }
.kh-ag-btn:focus-visible, .kh-ag-in:focus-visible, .kh-ag-sum:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-ag-row { display: flex; align-items: center; gap: 8px; min-height: 32px; }
.kh-ag-row.child { padding-left: 18px; }
.kh-ag-dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
.kh-ag-dot.running { background: var(--dsw-alias-link); }
.kh-ag-dot.done { background: var(--dsw-alias-state-success-primary); }
.kh-ag-dot.failed { background: var(--dsw-alias-state-error-primary); }
.kh-ag-lab { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-ag-dim { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-ag-run { margin: 6px 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; }
.kh-ag-sum { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 10px; cursor: pointer; list-style: none; }
.kh-ag-sum::-webkit-details-marker { display: none; }
.kh-ag-body { padding: 0 10px 10px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
.kh-ag-acts { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.kh-ag-err { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); font-size: 12px; margin-top: 6px; }
.kh-ag-note { padding: 14px 12px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }
    const icon = (d, size = 16) => h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, ...d.map((p, i) => h("path", { key: i, d: p })))
    const TREE = ["M6 4v16", "M6 8h6", "M6 16h6", "M14 6h6v4h-6Z", "M14 14h6v4h-6Z"]
    const secs = (ms) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${Math.round(ms / 1000)}s`)
    const dotOf = (s) => (s === "running" || s === "queued" ? "running" : s === "done" ? "done" : s === "failed" ? "failed" : "")

    async function call(sessionId, body) {
      const response = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    let HOST = null

    function AgentsBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [data, setData] = useState(null)
      const [error, setError] = useState(null) // what the last action said
      const [lost, setLost] = useState("") // what reading the state said
      const [asking, setAsking] = useState(false)
      const [text, setText] = useState("")
      const [sent, setSent] = useState({})
      const load = useCallback(async () => {
        if (!sessionId) return
        try {
          setData(await call(sessionId))
          setLost("")
        } catch (e) {
          setLost(e.message)
        }
      }, [sessionId])
      useEffect(() => {
        if (!visible) return
        load()
        const timer = setInterval(() => document.hidden || load(), REFRESH_MS)
        return () => clearInterval(timer)
      }, [visible, load])
      if (!sessionId) return h("div", { className: "kh-ag-note" }, "Open a session to see its agents.")
      const ask = async (e) => {
        e.preventDefault()
        setError(null)
        setAsking(true)
        try {
          await call(sessionId, { text })
          setText("")
          load()
        } catch (err) {
          setError(err.message)
        }
        setAsking(false)
      }
      const send = async (r) => {
        const result = await HOST.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: `From @${r.name}:\n${r.full}` }] })
        if (result.ok) setSent((s) => ({ ...s, [r.id]: true }))
        else setError(`${result.error.message} (${result.error.code})`)
      }
      const stop = async (r) => {
        if (r.tools?.some((t) => t === "edit" || t === "write" || t === "bash") && !window.confirm(`@${r.name} may be changing files. Stop it?`)) return
        await call(sessionId, { action: "stop", id: r.id }).catch((e) => setError(e.message))
        load()
      }
      const children = data?.children ?? []
      const runs = data?.runs ?? []
      return h(
        "div",
        { className: "kh-ag" },
        h(
          "section",
          { className: "kh-ag-sec", "aria-label": "Ask an agent" },
          h("form", { className: "kh-ag-form", onSubmit: ask }, h("input", { className: "kh-ag-in", value: text, onChange: (e) => setText(e.target.value), placeholder: "@explore where is billing tested?", "aria-label": "Ask a named agent" }), h("button", { type: "submit", className: "kh-ag-btn primary", disabled: asking || !text.trim() }, asking ? "Starting…" : "Run")),
          (error || lost) && h("div", { className: "kh-ag-err", role: "alert" }, error || lost),
          h("div", { className: "kh-ag-dim", style: { marginTop: 6 } }, "explore · planner · reviewer · tester · docs, or your own in .kriya/agents. The main agent doesn't see it until you send it."),
        ),
        h(
          "section",
          { className: "kh-ag-sec", "aria-label": "Agent tree" },
          h("h3", { className: "kh-ag-h" }, "This session"),
          data?.lead ? h("div", { className: "kh-ag-row" }, h("span", { className: "kh-ag-dot running" }), h("span", { className: "kh-ag-lab" }, "Lead"), h("span", { className: "kh-ag-dim" }, data.lead.model ?? "")) : h("div", { className: "kh-ag-dim" }, "The lead appears after the first message."),
          ...children.map((c) => h("div", { key: c.id, className: "kh-ag-row child" }, h("span", { className: `kh-ag-dot ${dotOf(c.status)}`, "aria-label": c.status }), h("span", { className: "kh-ag-lab", title: c.label }, c.label), h("span", { className: "kh-ag-dim" }, [c.model, secs(c.elapsed), c.last].filter(Boolean).join(" · ")))),
        ),
        h(
          "section",
          { className: "kh-ag-sec", "aria-label": "Named agents" },
          h("h3", { className: "kh-ag-h" }, `Named agents · ${runs.length}`),
          runs.length === 0 && h("div", { className: "kh-ag-dim" }, "None yet."),
          ...runs
            .slice()
            .reverse()
            .map((r) =>
              h(
                "details",
                { key: r.id, className: "kh-ag-run" },
                h("summary", { className: "kh-ag-sum" }, h("span", { className: `kh-ag-dot ${dotOf(r.state)}`, "aria-label": r.state }), h("span", { className: "kh-ag-lab" }, `@${r.name}: ${r.task}`), h("span", { className: "kh-ag-dim" }, `${r.state} · ${secs(r.elapsed)}`)),
                h(
                  "div",
                  { className: "kh-ag-body" },
                  r.full ?? r.error ?? (r.state === "running" || r.state === "queued" ? "Working…" : "(no answer)"),
                  h("div", { className: "kh-ag-dim" }, `tools: ${r.tools.join(", ") || "none"} · model: ${r.model} · by ${r.by === "person" ? "you" : "the agent"}`),
                  h("div", { className: "kh-ag-acts" }, r.stoppable && h("button", { type: "button", className: "kh-ag-btn", onClick: () => stop(r) }, "Stop"), r.full && r.state === "done" && (sent[r.id] ? h("span", { className: "kh-ag-dim" }, "Sent to main") : h("button", { type: "button", className: "kh-ag-btn primary", onClick: () => send(r) }, "Send to main"))),
                ),
              ),
            ),
        ),
      )
    }

    // Another session is another page: nothing of the last one's stays, and a late answer for it lands nowhere
    const perSession = (Body) => (props) => h(Body, { ...props, key: props.sessionId ?? "" })

    const definition = { id: PLUGIN, kind: KIND, priority: "extension", title: () => "Agents", guide: [{ id: "agents", order: 9, title: () => "Agents", description: () => "The agents working in this session, and named agents you can ask", icon: () => icon(TREE, 20) }] }
    const inject = ["slots", "sidebarRightTabs", "remote", "remote.session"]

    function apply(ctx) {
      HOST = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-agents: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-agents: type")
      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, perSession(AgentsBody))), "kriya-agents: body")
    }
    return { apply, inject, AgentsBody, definition, API }
  },
})
