// Hooks, browser half (Harness 3.0 HX14, UX_SPEC §1, §2): a page (sidebar entry "Hooks") with every hooks
// file of the open projects and the person's own: its state (runs / changed: review and trust again /
// refused), every command it would run with its event, matcher and timeout, and the person's Trust
// (shown only after the commands) or Stop trusting. Recent blocks and held messages are listed.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-hooks",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-hooks"
    const PANEL_ID = "kriya-hooks"
    const API = "api/kriya.hooks"

    const CSS = `
.kh-hk { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-hk-in { max-width: 900px; margin: 0 auto; padding: 20px 16px 40px; }
.kh-hk h1 { margin: 0 0 4px; font-size: 20px; }
.kh-hk h2 { margin: 20px 0 8px; font-size: 13px; font-weight: 600; }
.kh-hk-dim { color: var(--dsw-alias-label-tertiary); font-size: 12px; overflow-wrap: anywhere; }
.kh-hk-btn { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid currentColor; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-hk-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-hk-btn.danger { color: var(--dsw-alias-state-error-primary); }
.kh-hk-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-hk-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.kh-hk-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.kh-hk-card b, .kh-hk code { overflow-wrap: anywhere; }
.kh-hk-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-hk-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; background: var(--dsw-alias-label-tertiary); }
.kh-hk-dot.ok { background: #16a34a; } .kh-hk-dot.wait { background: #d97706; } .kh-hk-dot.bad { background: var(--dsw-alias-state-error-primary); }
.kh-hk table { width: 100%; border-collapse: collapse; font-size: 12px; table-layout: fixed; }
.kh-hk td, .kh-hk th { text-align: left; padding: 4px 6px; border-top: 1px solid var(--dsw-alias-border-l2); vertical-align: top; overflow-wrap: anywhere; }
.kh-hk th { color: var(--dsw-alias-label-secondary); font-weight: 600; }
/* Event names stay whole (PreToolUse, SubagentStop): the column widens to fit them */
.kh-hk td:first-child { overflow-wrap: normal; }
.kh-hk-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.kh-hk-note { font-size: 12px; color: var(--dsw-alias-label-secondary); }
@media (max-width: 600px) { .kh-hk th:nth-child(3), .kh-hk td:nth-child(3) { display: none; } .kh-hk table { table-layout: auto; } }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    async function call(body) {
      const response = await fetch(API, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    const state = (f) => (f.error ? ["bad", `Refused: ${f.error}`] : f.trusted ? ["ok", "Runs (trusted as it is now)"] : ["wait", "Hooks changed or never trusted: review the commands below and trust again"])

    function HooksPage() {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const refresh = useCallback(() => call().then(setData).catch((err) => setError(err.message)), [])
      useEffect(() => {
        refresh()
      }, [refresh])
      const act = (body, done) => {
        setError(null)
        setNote(null)
        call(body)
          .then(() => (setNote(done), refresh()))
          .catch((err) => setError(err.message))
      }
      if (!data) return h("div", { className: "kh-hk" }, h("div", { className: "kh-hk-in" }, h("h1", null, "Hooks"), error ? h("p", { className: "kh-hk-err", role: "alert" }, error, " ", h("button", { className: "kh-hk-btn", onClick: refresh }, "Retry")) : h("p", { className: "kh-hk-dim" }, "Loading…")))
      return h(
        "div",
        { className: "kh-hk" },
        h(
          "div",
          { className: "kh-hk-in" },
          h("h1", null, "Hooks"),
          h("p", { className: "kh-hk-dim" }, "Your commands at lifecycle events (.kriya/hooks.json in a project, ~/.kriya/hooks.json for you). A file runs only while it's exactly as you trusted it; any change, including the agent's, stops it until you trust it again. A hook can block or add text, never approve."),
          data.v2 ? h("p", { className: "kh-hk-note" }, "Hooks v2 is on: Notification (approvals, errors, waiting for you), SubagentStop, PreCompact (it can't stop compaction: DSH starts it before hooks run; its output is kept after) and SessionEnd (best effort, 5 s; deleting a session sends none) run too, and prompt hooks: a model call with no tools that can only block, at most 5 a turn.") : null,
          error ? h("p", { className: "kh-hk-err", role: "alert" }, error) : null,
          note ? h("p", { className: "kh-hk-note", role: "status" }, note) : null,
          data.files.length
            ? h(
                "ul",
                { className: "kh-hk-list" },
                ...data.files.map((f) => {
                  const [dot, line] = state(f)
                  return h(
                    "li",
                    { key: f.file, className: "kh-hk-card" },
                    h("b", null, f.project ? `${f.project}: .kriya/hooks.json` : f.scope === "plugin" ? "From a Claude Code plugin" : "Yours: ~/.kriya/hooks.json"),
                    h("span", { className: "kh-hk-dim" }, f.file),
                    h("span", null, h("span", { className: `kh-hk-dot ${dot}`, "aria-hidden": true }), line),
                    f.commands.length ? h("table", null, h("thead", null, h("tr", null, h("th", { style: { width: "22%" } }, "Event"), h("th", { style: { width: "18%" } }, "Tools"), h("th", { style: { width: "12%" } }, "Timeout"), h("th", null, "Command"))), h("tbody", null, ...f.commands.map((c, i) => h("tr", { key: i }, h("td", null, c.event), h("td", null, c.matcher), h("td", null, `${c.timeout}s`), h("td", null, c.type === "prompt" ? h("span", null, h("b", null, "Prompt hook"), ` (a ${c.model}-tier model call, no tools; it can only block): `, h("code", null, c.prompt)) : h("code", null, c.command)))))) : null,
                    f.unsupported.length ? h("span", { className: "kh-hk-note" }, `Not supported, never run: ${f.unsupported.join(", ")}`) : null,
                    !f.error && h("div", { className: "kh-hk-row" }, f.trusted ? h("button", { className: "kh-hk-btn danger", onClick: () => act({ action: "untrust", file: f.file }, "Stopped: these hooks won't run.") }, "Stop trusting") : h("button", { className: "kh-hk-btn", onClick: () => act({ action: "trust", file: f.file }, "Trusted: these exact commands run from the next event.") }, "Trust these commands")),
                  )
                }),
              )
            : h("p", { className: "kh-hk-dim" }, "No hooks files. Create .kriya/hooks.json, or import Claude Code's with kriya hooks import --from .claude/settings.json."),
          h("h2", null, "Recent blocks and held messages"),
          data.recent.length ? h("ul", { className: "kh-hk-list" }, ...data.recent.map((r, i) => h("li", { key: i, className: "kh-hk-card" }, h("span", null, r.event === "PreToolUse" ? `Blocked ${r.tool}: ${r.blocked}` : r.event === "SubagentStop" ? `A subagent's stop hook said: ${r.held}` : `Held your message: ${r.held}`), h("span", { className: "kh-hk-dim" }, new Date(r.at).toLocaleString())))) : h("p", { className: "kh-hk-dim" }, "None in this run of Kriya."),
        ),
      )
    }

    function HooksIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Hooks" }, h("path", { d: "M18 4v7a6 6 0 0 1-12 0V9" }), h("path", { d: "M3 12l3-3 3 3" }))
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-hooks: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, HooksPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.9, label: "Hooks" }, HooksIcon))
    }

    return { apply, inject, HooksPage, API }
  },
})
