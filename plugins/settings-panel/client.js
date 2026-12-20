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
    const STATE = { on: "On", off: "Off", unavailable: "Unavailable" }

    const CSS = `
.kh-st { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-st-in { max-width: 960px; margin: 0 auto; padding: 20px 16px 40px; display: flex; flex-direction: column; gap: 12px; }
.kh-st h1 { margin: 0; font-size: 20px; }
.kh-st h2 { margin: 8px 0 0; font-size: 14px; }
.kh-st-dim { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.kh-st-err { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary)); font-size: 12px; }
.kh-st-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-st-ctl { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; min-width: 0; max-width: 100%; box-sizing: border-box; }
.kh-st-search { flex: 1 1 220px; }
.kh-st-btn { min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.kh-st-btn[aria-pressed="true"], .kh-st-btn.primary { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); font-weight: 600; }
.kh-st-btn.danger { border-color: var(--dsw-alias-state-error-primary); color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary)); }
.kh-st-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-st-btn:disabled { opacity: .55; cursor: default; }
.kh-st-ctl:focus-visible, .kh-st-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-st-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.kh-st-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 8px 10px; display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; min-width: 0; }
.kh-st-name { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.kh-st-name b { font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12.5px; }
.kh-st-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.kh-st-chip::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.kh-st-chip.on { color: var(--dsw-alias-link); border-color: currentColor; }
.kh-st-chip.unavailable { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary)); border-color: currentColor; }
.kh-st-chip.restart::before { border-radius: 1px; }
.kh-st-code { font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; }
.kh-st-sec { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.kh-st-kv { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; }
.kh-st-kv > span { min-width: 0; overflow-wrap: anywhere; }
.kh-st-kv > span:first-child { min-width: 120px; font-weight: 600; }
.kh-st-dialog { border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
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
      return h(
        "li",
        { className: "kh-st-card" },
        h("span", { className: "kh-st-name" }, h("b", null, row.switch), " ", h("span", { className: "kh-st-dim" }, `${row.era === "core" ? "" : `${row.era} · `}${row.setBy}`), row.why ? h("span", { className: "kh-st-dim", style: { display: "block" } }, `Why opt-in: it ${row.why}.`) : null, row.state === "unavailable" ? h("span", { className: "kh-st-dim", style: { display: "block" } }, row.reason) : null),
        h("span", { className: `kh-st-chip ${row.state}` }, STATE[row.state]),
        row.needsRestart ? h("span", { className: "kh-st-chip restart", title: "Saved differently from how it runs now" }, "Needs restart") : null,
        row.group === "saveable"
          ? h("button", { type: "button", className: "kh-st-btn", role: "switch", "aria-checked": String(row.saved ?? row.state === "on"), "aria-label": `${row.switch}: next start ${row.saved ?? row.state === "on" ? "on" : "off"}`, disabled: busy, onClick: () => onSave(row.switch, !(row.saved ?? row.state === "on")) }, (row.saved ?? row.state === "on") ? "Next start: On" : "Next start: Off")
          : h("button", { type: "button", className: "kh-st-btn", onClick: () => onCopy(row.command), title: "Copy the command" }, h("span", { className: "kh-st-code" }, `Restart with ${row.command}`))
      )
    }

    function Project({ p }) {
      if (!p) return h("p", { className: "kh-st-dim" }, "No project open yet. Add one from the sidebar to see its settings.")
      const kv = (k, v, key) => h("div", { key: key ?? k, className: "kh-st-kv" }, h("span", null, k), h("span", { className: "kh-st-dim" }, v))
      const c = p.compaction
      const hooks = p.hooks.files
      return h(
        "div",
        { className: "kh-st-sec" },
        kv("Folder", p.root),
        kv("Compaction", `${c.auto.value ? "auto" : "manual only"} at ${Math.round(c.threshold.value * 100)}%, keep ${Math.round(c.retain.value * 100)}% (${c.threshold.from}); ${c.on ? "applies on next start (HXD-25)" : "compact-controls is off"}${c.problem ? `; ${c.problem}` : ""}`),
        kv("Check", p.verify ? `${p.verify.command} (${p.verify.source})` : "none confirmed: kriya verify use <command>"),
        kv("Diagnostics", `${p.diagnostics.detected} detected, ${p.diagnostics.confirmed} confirmed · ${p.diagnostics.action}`),
        kv("Skills", `${p.skills.off} off here, ${p.skills.offEverywhere} off everywhere · ${p.skills.action}`),
        kv("Hooks", hooks.length ? hooks.map((f) => `${f.scope}: ${f.error ? "refused" : f.trusted ? "trusted" : "not trusted"} (${f.commands})`).join(", ") : "no hooks file", "hooks"),
        h("span", { className: "kh-st-dim" }, p.hooks.action),
        kv("MCP servers", p.mcp.servers.length ? p.mcp.servers.map((s) => `${s.id} (${s.trust ?? "ask"})`).join(", ") : "none added", "mcp"),
        h("span", { className: "kh-st-dim" }, p.mcp.action),
        ...(p.problems ?? []).map((text, i) => h("p", { key: `pr${i}`, className: "kh-st-err", role: "status" }, `Couldn't read ${text}`))
      )
    }

    function SettingsPage() {
      const [data, setData] = useState(null)
      const [q, setQ] = useState("")
      const [state, setState] = useState("")
      const [project, setProject] = useState("")
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [busy, setBusy] = useState(false)
      const [confirming, setConfirming] = useState(false)
      const [word, setWord] = useState("")
      const resetRef = useRef(null)
      const load = useCallback(() => call({ q, state, ...(project && { project }) }).then((d) => (setData(d), setError(null))).catch((e) => setError(e.message)), [q, state, project])
      useEffect(() => {
        const t = setTimeout(load, 150)
        return () => clearTimeout(t)
      }, [load])
      const act = (body, done) => {
        setBusy(true)
        setError(null)
        call(null, body)
          .then((r) => (setNote(done(r)), load()))
          .catch((e) => setError(e.message))
          .finally(() => setBusy(false))
      }
      const onSave = (flag, on) => act({ action: "save", switch: flag, on }, (r) => r.note)
      const onCopy = (command) => navigator.clipboard?.writeText(command).then(() => setNote(`Copied: ${command}`)).catch(() => setNote(command))
      const closeDialog = () => (setConfirming(false), setWord(""), resetRef.current?.focus())
      if (!data) return h("div", { className: "kh-st" }, h("div", { className: "kh-st-in" }, h("h1", null, "Kriya settings"), error ? h("p", { className: "kh-st-err", role: "alert" }, error) : h("p", { className: "kh-st-dim" }, "Loading…")))
      return h(
        "div",
        { className: "kh-st" },
        h(
          "div",
          { className: "kh-st-in" },
          h("h1", null, "Kriya settings"),
          h("p", { className: "kh-st-dim" }, `Every Kriya Harness switch (${data.total}), how it runs now and who set it. Switches that run your commands, open other sites or write to GitHub are never saved: they're a flag each start.`),
          h(
            "div",
            { className: "kh-st-row" },
            h("input", { type: "search", className: "kh-st-ctl kh-st-search", placeholder: "Search switches", "aria-label": "Search switches", value: q, onChange: (e) => setQ(e.target.value) }),
            h("div", { className: "kh-st-row", role: "group", "aria-label": "Show" }, ...CHIPS.map(([id, label]) => h("button", { key: id || "all", type: "button", className: "kh-st-btn", "aria-pressed": String(state === id), onClick: () => setState(id) }, label)))
          ),
          error ? h("p", { className: "kh-st-err", role: "alert" }, error) : null,
          note ? h("p", { className: "kh-st-dim", role: "status" }, note) : null,
          ...data.groups.map((g) => h("section", { key: g.id, "aria-label": g.title }, h("h2", null, `${g.title} · ${g.rows.length}`), h("p", { className: "kh-st-dim" }, g.note), h("ul", { className: "kh-st-list" }, ...g.rows.map((row) => h(Row, { key: row.switch, row, busy, onSave, onCopy }))))),
          data.groups.length ? null : h("p", { className: "kh-st-dim" }, "No switch matches."),
          h("h2", null, "This project"),
          data.projects.length > 1 ? h("select", { className: "kh-st-ctl", "aria-label": "Project", value: data.project?.id ?? "", onChange: (e) => setProject(e.target.value) }, ...data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title))) : null,
          h(Project, { p: data.project }),
          h("h2", null, "Reset"),
          confirming
            ? h(
                "div",
                { className: "kh-st-dialog", role: "alertdialog", "aria-labelledby": "kh-st-reset-t", onKeyDown: (e) => e.key === "Escape" && closeDialog() },
                h("b", { id: "kh-st-reset-t" }, "Reset to defaults?"),
                h("span", { className: "kh-st-dim" }, "This deletes only ~/.kriya/switches.json (switches saved here) and ~/.kriya/compact.json (compaction settings). Hooks, trust, MCP servers, skills and sessions are untouched. Type reset to confirm."),
                h("input", { className: "kh-st-ctl", "aria-label": "Type reset to confirm", value: word, autoFocus: true, onChange: (e) => setWord(e.target.value) }),
                h("div", { className: "kh-st-row" }, h("button", { type: "button", className: "kh-st-btn danger", disabled: busy || word !== "reset", onClick: () => act({ action: "reset", confirm: word }, (r) => (closeDialog(), `${r.note}${r.removed.length ? ` Removed ${r.removed.join(", ")}.` : " Nothing was saved."}`)) }, "Reset"), h("button", { type: "button", className: "kh-st-btn", onClick: closeDialog }, "Cancel"))
              )
            : h("div", { className: "kh-st-row" }, h("button", { ref: resetRef, type: "button", className: "kh-st-btn danger", onClick: () => setConfirming(true) }, "Reset to defaults…"))
        )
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
