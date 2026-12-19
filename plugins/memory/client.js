// Memory and learning, browser half (Harness 3.0 HX13, UX_SPEC §1, §2): a page (sidebar entry "Memory")
// where the person, and only the person, confirms or forgets memory notes (untrusted ones one at a
// time), confirms proposed rules for this project or for every project, sees rules due for review, and
// turns verified runs into skill drafts they edit and approve. Nothing here is reachable by an agent tool.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-memory",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-memory"
    const PANEL_ID = "kriya-memory"
    const API = "api/kriya.memory"

    const CSS = `
.kh-me { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-me-in { max-width: 900px; margin: 0 auto; padding: 20px 16px 40px; }
.kh-me h1 { margin: 0 0 4px; font-size: 20px; }
.kh-me h2 { margin: 20px 0 8px; font-size: 13px; font-weight: 600; }
.kh-me-dim { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.kh-me-ctl { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; min-width: 0; max-width: 100%; }
textarea.kh-me-ctl { width: 100%; min-height: 200px; font-family: var(--dsw-font-mono, ui-monospace, monospace); font-size: 12px; box-sizing: border-box; }
.kh-me-btn { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid currentColor; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-me-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-me-btn.danger { color: var(--dsw-alias-state-error-primary); }
.kh-me-ctl:focus-visible, .kh-me-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-me-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.kh-me-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.kh-me-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-me-tag { display: inline-block; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); font-size: 11px; color: var(--dsw-alias-label-secondary); }
.kh-me-tag.warn { border-color: var(--dsw-alias-state-warning-primary, #d97706); }
.kh-me-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.kh-me-note { font-size: 12px; color: var(--dsw-alias-label-secondary); }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    async function call(body, query = "") {
      const response = await fetch(`${API}${query}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    function Draft({ draft, act }) {
      const [text, setText] = useState(draft.text)
      return h("li", { className: "kh-me-card" }, h("b", null, draft.name), h("textarea", { className: "kh-me-ctl", "aria-label": `Edit draft ${draft.name}`, value: text, onChange: (e) => setText(e.target.value) }), h("div", { className: "kh-me-row" }, h("button", { className: "kh-me-btn", onClick: () => act({ action: "draft-approve", name: draft.name, text }, `Approved: ${draft.name} is now one of your skills.`) }, "Approve as a skill"), h("button", { className: "kh-me-btn danger", onClick: () => act({ action: "draft-discard", name: draft.name }, "Discarded.") }, "Discard")))
    }

    function MemoryPage() {
      const [data, setData] = useState(null)
      const [project, setProject] = useState(null)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [names, setNames] = useState({})
      const refresh = useCallback(() => call(null, project ? `?project=${encodeURIComponent(project)}` : "").then((d) => (setData(d), setProject(d.project))).catch((err) => setError(err.message)), [project])
      useEffect(() => {
        refresh()
      }, [refresh])
      const act = (body, done) => {
        setError(null)
        setNote(null)
        return call({ project, ...body })
          .then(() => (done && setNote(done), refresh()))
          .catch((err) => setError(err.message))
      }
      if (!data) return h("div", { className: "kh-me" }, h("div", { className: "kh-me-in" }, h("h1", null, "Memory"), error ? h("p", { className: "kh-me-err", role: "alert" }, error, " ", h("button", { className: "kh-me-btn", onClick: refresh }, "Retry")) : h("p", { className: "kh-me-dim" }, "Loading…")))
      const s = data.switches
      const unconfirmed = data.notes.filter((n) => !n.confirmed)
      return h(
        "div",
        { className: "kh-me" },
        h(
          "div",
          { className: "kh-me-in" },
          h("h1", null, "Memory"),
          h("p", { className: "kh-me-dim" }, "What Kriya proposes to remember and learn. Nothing reaches the agent until you confirm it here or with kriya memory."),
          data.projects.length ? h("select", { className: "kh-me-ctl", "aria-label": "Project", value: project ?? "", onChange: (e) => setProject(e.target.value) }, ...data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title))) : h("p", { className: "kh-me-dim" }, "Open a project folder first."),
          error ? h("p", { className: "kh-me-err", role: "alert" }, error) : null,
          note ? h("p", { className: "kh-me-note", role: "status" }, note) : null,
          s.localMemory &&
            h(
              "section",
              { "aria-label": "Notes" },
              h("h2", null, `Notes · ${data.notes.length}${unconfirmed.length ? ` (${unconfirmed.length} to review)` : ""}`),
              !s.standalone ? h("p", { className: "kh-me-dim" }, "Signed in to Kriya: your agent uses Kriya's memory, confirmed in Kriya. This computer's memory is for Standalone Mode.") : null,
              unconfirmed.some((n) => !n.untrusted) ? h("div", { className: "kh-me-row" }, h("button", { className: "kh-me-btn", onClick: () => act({ action: "confirm-all" }, "Confirmed every trusted note.") }, "Confirm all trusted notes")) : null,
              data.notes.length
                ? h("ul", { className: "kh-me-list" }, ...data.notes.map((n) => h("li", { key: n.id, className: "kh-me-card" }, h("span", null, n.content), h("div", { className: "kh-me-row" }, h("span", { className: "kh-me-tag" }, n.scope), n.confirmed ? h("span", { className: "kh-me-tag" }, "confirmed") : h("span", { className: "kh-me-tag" }, "unconfirmed"), n.untrusted ? h("span", { className: "kh-me-tag warn", title: "Saved after content from the web, an MCP server, the browser or an earlier session" }, "after outside content") : null, !n.confirmed ? h("button", { className: "kh-me-btn", onClick: () => act({ action: "confirm", n: n.id, untrusted: n.untrusted }, "Confirmed.") }, n.untrusted ? "I've read it: confirm" : "Confirm") : null, h("button", { className: "kh-me-btn danger", onClick: () => act({ action: "forget", n: n.id }, "Forgotten.") }, "Forget")))))
                : h("p", { className: "kh-me-dim" }, "No notes yet. The agent saves notes as it works; they wait here unconfirmed."),
            ),
          h(
            "section",
            { "aria-label": "Rules" },
            h("h2", null, `Proposed rules · ${data.rules.proposed.length}`),
            data.rules.proposed.length ? h("ul", { className: "kh-me-list" }, ...data.rules.proposed.map((text, i) => h("li", { key: i, className: "kh-me-card" }, h("span", null, text), h("div", { className: "kh-me-row" }, h("button", { className: "kh-me-btn", onClick: () => act({ action: "rule-confirm", n: i + 1, scope: "project" }, "Confirmed for this project.") }, "Keep for this project"), h("button", { className: "kh-me-btn", onClick: () => act({ action: "rule-confirm", n: i + 1, scope: "personal" }, "Confirmed for every project.") }, "Keep everywhere"), h("button", { className: "kh-me-btn danger", onClick: () => act({ action: "rule-dismiss", n: i + 1 }, "Dismissed; it won't be proposed again.") }, "Dismiss"))))) : h("p", { className: "kh-me-dim" }, s.rules2 ? "None. Kriya proposes a rule when a failure repeats or a verified fix follows one." : "None. A failure seen twice becomes a proposal."),
            h("p", { className: "kh-me-dim" }, `${data.rules.confirmed.length} confirmed for this project.`),
            data.rules.review.length ? h("p", { className: "kh-me-note" }, `Unused for 60 days (review; nothing is deleted): ${data.rules.review.map((r) => r.text).join(" · ")}`) : null,
          ),
          s.skillDrafts &&
            h(
              "section",
              { "aria-label": "Skill drafts" },
              h("h2", null, "Skills from verified runs"),
              data.offers.length ? h("ul", { className: "kh-me-list" }, ...data.offers.map((o) => h("li", { key: o.pattern, className: "kh-me-card" }, h("span", null, `You've delivered three or more ${o.mode} runs in ${o.area}. Save the next one as a skill?`), h("div", { className: "kh-me-row" }, h("button", { className: "kh-me-btn danger", onClick: () => act({ action: "offer-dismiss", pattern: o.pattern }) }, "Not now"))))) : null,
              data.eligible.length
                ? h("ul", { className: "kh-me-list" }, ...data.eligible.map((r) => h("li", { key: r.session, className: "kh-me-card" }, h("span", null, r.goal), h("span", { className: "kh-me-dim" }, `${r.steps} steps, verified${r.mode ? ` · ${r.mode}` : ""}`), h("div", { className: "kh-me-row" }, h("input", { className: "kh-me-ctl", "aria-label": "Skill name", placeholder: "skill-name", value: names[r.session] ?? "", onChange: (e) => setNames({ ...names, [r.session]: e.target.value }) }), h("button", { className: "kh-me-btn", onClick: () => act({ action: "draft", session: r.session, name: names[r.session] ?? "" }, "Drafted: review it below.") }, "Save as skill")))))
                : h("p", { className: "kh-me-dim" }, "A verified run whose plan had three or more steps appears here."),
              h("h2", null, `Drafts · ${data.drafts.length}`),
              data.drafts.length ? h("ul", { className: "kh-me-list" }, ...data.drafts.map((d) => h(Draft, { key: d.name, draft: d, act }))) : h("p", { className: "kh-me-dim" }, "No drafts. Drafts are never shown to the agent until you approve them."),
            ),
        ),
      )
    }

    function MemoryIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Memory" }, h("path", { d: "M9 3a3 3 0 0 0-3 3v1a3 3 0 0 0-2 5 3 3 0 0 0 2 5v1a3 3 0 0 0 6 0V3zM15 3a3 3 0 0 1 3 3v1a3 3 0 0 1 2 5 3 3 0 0 1-2 5v1a3 3 0 0 1-6 0" }))
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-memory: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, MemoryPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.8, label: "Memory" }, MemoryIcon))
    }

    return { apply, inject, MemoryPage, API }
  },
})
