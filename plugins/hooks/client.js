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
.kh-hk-cmds { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.kh-hk-cmds > li { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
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

    const state = (f) => (f.error ? ["bad", "Refused"] : f.trusted ? ["ok", "Runs"] : ["wait", "Waiting for your trust"])

    function HooksFile({ file: f, refresh }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState("")
      const act = async (action) => {
        setBusy(true)
        setError("")
        try {
          await call({ action, file: f.file })
          await refresh()
        } catch (e) {
          setError(e.message)
        }
        setBusy(false)
      }
      const [tone, word] = state(f)
      return h(
        "li",
        { className: "kh-page-card" },
        h("div", { className: "kh-page-bar" }, h("h3", null, f.project ? `${f.project}: .kriya/hooks.json` : f.scope === "plugin" ? "From a Claude Code plugin" : "Yours: ~/.kriya/hooks.json"), h("span", { className: `kh-page-tag ${tone}` }, word)),
        h("p", { className: "kh-page-dim" }, f.file),
        f.error ? h("p", { className: "kh-page-err" }, f.error) : f.trusted ? null : h("p", null, "New or changed since you trusted it. Read the commands, then trust them."),
        f.commands.length
          ? h(
              "ul",
              { className: "kh-hk-cmds" },
              ...f.commands.map((c, i) =>
                h(
                  "li",
                  { key: i },
                  h("span", { className: "kh-page-dim" }, h("b", null, c.event), ` · ${c.matcher === "*" || !c.matcher ? "every tool" : c.matcher} · stops after ${c.timeout} s${c.type === "prompt" ? ` · asks a ${c.model}-tier model, which can only block` : ""}`),
                  h("pre", { className: "kh-page-pre" }, c.type === "prompt" ? c.prompt : c.command),
                ),
              ),
            )
          : null,
        f.unsupported.length ? h("p", { className: "kh-page-dim" }, `Not supported here, never run: ${f.unsupported.join(", ")}`) : null,
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        f.error
          ? null
          : h("div", { className: "kh-page-row" }, f.trusted ? h("button", { type: "button", className: "kh-page-btn", disabled: busy, onClick: () => act("untrust") }, busy ? "Stopping…" : "Stop trusting") : h("button", { type: "button", className: "kh-page-btn primary", disabled: busy, onClick: () => act("trust") }, busy ? "Trusting…" : "Trust these commands")),
      )
    }

    function HooksPage() {
      const [data, setData] = useState(null)
      const [error, setError] = useState("")
      const refresh = useCallback(() => call().then((d) => (setData(d), setError(""))).catch((err) => setError(err.message)), [])
      useEffect(() => {
        const look = () => document.hidden || refresh()
        look()
        // A file edited outside this page loses its trust: seen when the person comes back
        document.addEventListener("visibilitychange", look)
        return () => document.removeEventListener("visibilitychange", look)
      }, [refresh])
      return h(
        "section",
        { className: "kh-page", "aria-labelledby": "kh-hk-title" },
        h(
          "div",
          { className: "kh-page-in" },
          h("header", { className: "kh-page-head" }, h("div", null, h("h1", { id: "kh-hk-title" }, "Hooks"), h("p", { className: "kh-page-sub" }, "Commands of yours that run at set moments, like before a tool or when a session ends. A hook can block or add text, never approve. If its file changes in any way, it stops until you trust it again."))),
          error ? h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, error), h("button", { type: "button", className: "kh-page-btn", onClick: refresh }, "Try again")) : null,
          data
            ? h(
                React.Fragment,
                null,
                data.files.length
                  ? h("ul", { className: "kh-page-list" }, ...data.files.map((f) => h(HooksFile, { key: f.file, file: f, refresh })))
                  : h("div", { className: "kh-page-empty" }, h("b", null, "No hooks yet"), h("p", null, "Create ", h("code", null, ".kriya/hooks.json"), " in a project, or bring over your Claude Code hooks:"), h("code", null, "kriya hooks import --from .claude/settings.json")),
                h("section", { className: "kh-page-sec", "aria-label": "Recent" }, h("h2", null, "Recently blocked or held", h("span", { className: "kh-page-dim" }, String(data.recent.length))), data.recent.length ? h("ul", { className: "kh-page-list" }, ...data.recent.map((r, i) => h("li", { key: i, className: "kh-page-card" }, h("p", null, r.event === "PreToolUse" ? `Blocked ${r.tool}: ${r.blocked}` : r.event === "SubagentStop" ? `A subagent's stop hook said: ${r.held}` : `Held your message: ${r.held}`), h("span", { className: "kh-page-dim" }, new Date(r.at).toLocaleString())))) : h("p", { className: "kh-page-dim" }, "Nothing since Kriya started.")),
                data.v2 ? h("details", { className: "kh-page-more" }, h("summary", null, "Which moments can run a hook"), h("p", { className: "kh-page-dim" }, "Also Notification (approvals, errors, waiting for you), SubagentStop, PreCompact and SessionEnd. PreCompact can't stop a compaction that has already started; its output is kept for afterwards. SessionEnd gets 5 seconds, and deleting a session doesn't send one. A prompt hook is one model call without tools, at most 5 a turn.")) : null,
              )
            : error ? null : h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })),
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
