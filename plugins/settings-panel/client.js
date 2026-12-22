// The Settings page, browser half (Harness 3.1, switch settings-panel): a left-sidebar page with every switch
// grouped (saved here / flag only, with the exact command to copy), search and state chips, the chosen
// project's read-only settings (compaction, checks, skills, hooks and MCP trust, each person-only action
// named, never done here), and Reset to defaults behind a confirmation the person types. Off unless
// KRIYA_SETTINGS_PANEL=on (the row is disabled). Plain React and DSH's theme tokens.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-settings-panel",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-settings-panel"
    const PANEL_ID = "kriya-settings"
    const API = "api/kriya.settings"
    const CHIPS = [
      ["", "All"],
      ["on", "On"],
      ["off", "Off"],
      ["unavailable", "Unavailable"],
      ["restart", "Needs restart"],
    ]
    const STATE = { on: ["ok", "On"], off: ["", "Off"], unavailable: ["bad", "Unavailable"] }

    const CSS = `
.kh-st-kv { display: grid; grid-template-columns: minmax(100px, 160px) minmax(0, 1fr); gap: 8px 16px; margin: 0; }
.kh-st-kv dt { font-weight: 500; }
.kh-st-kv dd { margin: 0; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.kh-page .kh-st-project { width: auto; align-self: flex-start; }
@media (max-width: 520px) { .kh-st-kv { grid-template-columns: 1fr; gap: 2px; } .kh-st-kv dd { margin-bottom: 8px; } }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    async function call(query, body) {
      const response = await fetch(body ? API : `${API}?${new URLSearchParams(query)}`, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    function Row({ row, busy, onSave, onCopy }) {
      const next = row.saved ?? row.state === "on"
      const [tone, word] = STATE[row.state]
      return h(
        "li",
        { className: "kh-page-card line" },
        h("div", null, h("code", null, h("b", null, row.switch)), h("span", { className: "kh-page-dim" }, [row.era === "core" ? "" : row.era, row.setBy].filter(Boolean).join(" · ")), row.why ? h("span", { className: "kh-page-dim" }, `Off by default because it ${row.why}.`) : null, row.state === "unavailable" ? h("span", { className: "kh-page-err kh-page-dim" }, row.reason) : null),
        row.needsRestart ? h("span", { className: "kh-page-tag wait", title: "Saved differently from how it runs now" }, "Needs restart") : null,
        h("span", { className: `kh-page-tag ${tone}` }, word),
        row.group === "saveable"
          ? h("button", { type: "button", className: "kh-page-btn", role: "switch", "aria-checked": String(next), "aria-label": `${row.switch}: next start ${next ? "on" : "off"}`, disabled: busy, onClick: () => onSave(row.switch, !next) }, `Next start: ${next ? "On" : "Off"}`)
          : h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => onCopy(row.command), "aria-label": `Copy the command: ${row.command}`, title: "Copy the command" }, h("code", null, row.command)),
      )
    }

    function Project({ p }) {
      if (!p) return h("div", { className: "kh-page-empty" }, h("b", null, "No project open"), h("p", null, "Open one from the sidebar to see its settings."))
      const kv = (k, ...v) => [h("dt", { key: `${k}t` }, k), h("dd", { key: `${k}d` }, ...v)]
      const c = p.compaction
      const hooks = p.hooks.files
      return h(
        "div",
        { className: "kh-page-card" },
        h(
          "dl",
          { className: "kh-st-kv" },
          kv("Folder", h("code", null, p.root)),
          kv("Compaction", `${c.auto.value ? "Automatic" : "Manual only"} at ${Math.round(c.threshold.value * 100)}%, keeps ${Math.round(c.retain.value * 100)}% (${c.threshold.from}). ${c.on ? "A change applies at the next start." : "compact-controls is off."}${c.problem ? ` ${c.problem}` : ""}`),
          kv("Check", p.verify ? h("code", null, p.verify.command) : "None confirmed. Set one with ", p.verify ? ` (${p.verify.source})` : h("code", null, "kriya verify use <command>")),
          kv("Diagnostics", `${p.diagnostics.detected} detected, ${p.diagnostics.confirmed} confirmed. ${p.diagnostics.action}`),
          kv("Skills", `${p.skills.off} off here, ${p.skills.offEverywhere} off everywhere. ${p.skills.action}`),
          kv("Hooks", `${hooks.length ? hooks.map((f) => `${f.scope}: ${f.error ? "refused" : f.trusted ? "trusted" : "not trusted"} (${f.commands})`).join(", ") : "No hooks file"}. ${p.hooks.action}`),
          kv("MCP servers", `${p.mcp.servers.length ? p.mcp.servers.map((s) => `${s.id} (${s.trust ?? "ask"})`).join(", ") : "None added"}. ${p.mcp.action}`),
        ),
        ...(p.problems ?? []).map((text, i) => h("p", { key: `pr${i}`, className: "kh-page-err", role: "status" }, `Couldn't read ${text}`)),
      )
    }

    function SettingsPage() {
      const [data, setData] = useState(null)
      const [q, setQ] = useState("")
      const [state, setState] = useState("")
      const [project, setProject] = useState("")
      const [error, setError] = useState("")
      const [note, setNote] = useState("")
      const [busy, setBusy] = useState(false)
      const [confirming, setConfirming] = useState(false)
      const [word, setWord] = useState("")
      const resetRef = useRef(null)
      // The latest question asked: a slower answer to an older search never replaces a newer one
      const asked = useRef(0)
      const load = useCallback(async () => {
        const mine = ++asked.current
        try {
          const next = await call({ q, state, ...(project && { project }) })
          if (mine !== asked.current) return
          setData(next)
          setError("")
        } catch (e) {
          if (mine === asked.current) setError(e.message)
        }
      }, [q, state, project])
      useEffect(() => {
        const t = setTimeout(load, 150)
        return () => clearTimeout(t)
      }, [load])
      const act = (body, done) => {
        setBusy(true)
        setError("")
        call(null, body)
          .then((r) => (setNote(done(r)), load()))
          .catch((e) => setError(e.message))
          .finally(() => setBusy(false))
      }
      const onSave = (flag, on) => act({ action: "save", switch: flag, on }, (r) => r.note)
      const onCopy = (command) => navigator.clipboard?.writeText(command).then(() => setNote(`Copied: ${command}`)).catch(() => setNote(command))
      const closeDialog = () => (setConfirming(false), setWord(""), setTimeout(() => resetRef.current?.focus()))
      return h(
        "section",
        { className: "kh-page", "aria-labelledby": "kh-st-title" },
        h(
          "div",
          { className: "kh-page-in" },
          h("header", { className: "kh-page-head" }, h("div", null, h("h1", { id: "kh-st-title" }, "Kriya settings"), h("p", { className: "kh-page-sub" }, "Every Kriya Harness switch, how it runs now and who set it. Switches that run your commands, open other sites or write to GitHub are never saved: you add them when you start Kriya."))),
          error ? h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, error), h("button", { type: "button", className: "kh-page-btn", onClick: load }, "Try again")) : null,
          !data && !error ? h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })) : null,
          data
            ? h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "kh-page-bar" },
                  h("div", { className: "kh-page-seg", role: "group", "aria-label": "Show" }, ...CHIPS.map(([id, label]) => h("button", { key: id || "all", type: "button", "aria-pressed": String(state === id), onClick: () => setState(id) }, id ? label : `All ${data.total}`))),
                  h("input", { type: "search", className: "kh-page-ctl kh-page-search", placeholder: "Search switches", "aria-label": "Search switches", value: q, onChange: (e) => setQ(e.target.value) }),
                ),
                note ? h("p", { className: "kh-page-dim", role: "status" }, note) : null,
                ...data.groups.map((g) => h("section", { key: g.id, className: "kh-page-sec", "aria-label": g.title }, h("h2", null, g.title, h("span", { className: "kh-page-dim" }, String(g.rows.length))), h("p", { className: "kh-page-dim" }, g.note), h("ul", { className: "kh-page-list" }, ...g.rows.map((row) => h(Row, { key: row.switch, row, busy, onSave, onCopy }))))),
                data.groups.length ? null : h("div", { className: "kh-page-empty" }, h("b", null, "No switch matches"), h("button", { type: "button", className: "kh-page-btn", onClick: () => (setQ(""), setState("")) }, "Show all switches")),
                h("section", { className: "kh-page-sec", "aria-label": "This project" }, h("div", { className: "kh-page-bar" }, h("h2", null, "This project"), data.projects.length > 1 ? h("select", { className: "kh-page-ctl kh-st-project", "aria-label": "Project", value: data.project?.id ?? "", onChange: (e) => setProject(e.target.value) }, ...data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title))) : null), h(Project, { p: data.project })),
                h(
                  "section",
                  { className: "kh-page-sec", "aria-label": "Reset" },
                  h("h2", null, "Reset"),
                  confirming
                    ? h(
                        "div",
                        { className: "kh-page-card", role: "alertdialog", "aria-labelledby": "kh-st-reset-t", onKeyDown: (e) => e.key === "Escape" && closeDialog() },
                        h("h3", { id: "kh-st-reset-t" }, "Reset to defaults?"),
                        h("p", { className: "kh-page-dim" }, "This deletes only the switches saved here (~/.kriya/switches.json) and your compaction settings (~/.kriya/compact.json). Hooks, trust, MCP servers, skills and sessions stay as they are."),
                        h("label", { className: "kh-page-field" }, "Type reset to confirm", h("input", { className: "kh-page-ctl kh-page-search", value: word, autoFocus: true, spellCheck: false, autoComplete: "off", onChange: (e) => setWord(e.target.value) })),
                        h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-page-btn danger", disabled: busy || word !== "reset", onClick: () => act({ action: "reset", confirm: word }, (r) => (closeDialog(), `${r.note}${r.removed.length ? ` Removed ${r.removed.join(", ")}.` : " Nothing was saved."}`)) }, "Reset"), h("button", { type: "button", className: "kh-page-btn quiet", onClick: closeDialog }, "Cancel")),
                      )
                    : h("div", { className: "kh-page-row" }, h("button", { ref: resetRef, type: "button", className: "kh-page-btn danger", onClick: () => setConfirming(true) }, "Reset to defaults…")),
                ),
              )
            : null,
        ),
      )
    }

    function SettingsIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Kriya settings" }, h("path", { d: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" }), h("circle", { cx: 15, cy: 6, r: 2 }), h("circle", { cx: 9, cy: 12, r: 2 }), h("circle", { cx: 17, cy: 18, r: 2 }))
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-settings-panel: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, SettingsPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 6.2, label: "Kriya settings" }, SettingsIcon))
    }

    return { apply, inject, SettingsPage, API }
  },
})
