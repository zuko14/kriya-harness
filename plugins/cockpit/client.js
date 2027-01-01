// The Developer tab, browser half (Kriya-Tavi docs/kriya-harness/DEVELOPER_COCKPIT.md):
// a right-sidebar page beside Overview with the project's GitHub state, the
// person's connections (each provider's own CLI login), the servers running in
// this folder and the project's health. Every change is the person's click,
// confirmed first; it reads and acts only through this plugin's route (index.js).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-cockpit",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-cockpit"
    const KIND = "kriya-cockpit"
    const API = "api/kriya.cockpit"
    const MODELS_API = "api/kriya.models"
    const REFRESH_MS = 5000

    const CSS = `
.kh-dv { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; padding: 4px 0 16px; }
.kh-dv-sec { padding: 10px 14px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-dv-sec:last-child { border-bottom: 0; }
.kh-dv-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 6px; font-size: 13px; font-weight: 560; color: var(--dsw-alias-label-secondary); }
.kh-dv-row { display: flex; align-items: center; gap: 8px; min-height: 30px; }
.kh-dv-val { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-dv-mono { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; }
.kh-dv-grow { flex: 1 1 12em; min-width: 0; overflow-wrap: anywhere; }
.kh-dv-local { flex-wrap: wrap; gap: 6px 8px; align-items: center; padding: 6px 0; border-top: 1px solid var(--dsw-alias-border-l2); }
.kh-dv-dim { color: var(--dsw-alias-label-tertiary); }
.kh-dv-note { font-size: 12px; line-height: 1.45; color: var(--dsw-alias-label-tertiary); margin: 2px 0 6px; }
.kh-dv-settings { padding: 0 0 24px; }
.kh-dv-title { margin: 0 0 6px; }
.kh-dv-steps { font-size: 12px; line-height: 1.5; margin: 4px 0 6px; padding-left: 18px; display: grid; gap: 6px; }
.kh-dv-warn { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-error-primary)); }
.kh-dv-err { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-dv-ok { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-dv-pill { flex: none; font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.kh-dv-pill.ok { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); border-color: currentColor; }
.kh-dv-pill.bad { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); border-color: currentColor; }
.kh-dv-pill.wait { color: var(--dsw-alias-link); border-color: currentColor; }
.kh-dv-btn { flex: none; min-height: 32px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1, transparent); color: inherit; font: inherit; font-size: 13px; cursor: pointer; }
/* Accent text on a light tint of it: the theme's link colour already meets contrast on panels in light and dark */
.kh-dv-btn.primary { background: color-mix(in srgb, var(--dsw-alias-link) 12%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-link) 55%, transparent); color: var(--dsw-alias-link); font-weight: 560; }
.kh-dv-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.kh-dv-btn.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-link) 20%, transparent); }
.kh-dv-btn:disabled { opacity: .5; cursor: default; }
.kh-dv-btn:focus-visible, .kh-dv-input:focus-visible, .kh-dv-link:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-dv-icon { min-width: 44px; min-height: 44px; margin: -12px -10px -12px 0; border: 0; border-radius: 10px; background: transparent; color: inherit; cursor: pointer; display: grid; place-items: center; }
.kh-dv-icon:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-dv-input { flex: 1; min-width: 0; min-height: 32px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; font-size: 13px; }
.kh-dv-code { display: flex; align-items: center; gap: 8px; margin: 4px 0; padding: 6px 8px; border-radius: 10px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-border-l2)); }
.kh-dv-code > code { flex: 1; min-width: 0; overflow-x: auto; white-space: nowrap; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; }
.kh-dv-big { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 20px; letter-spacing: .08em; font-weight: 560; }
.kh-dv-link { color: var(--dsw-alias-link); text-decoration: none; }
.kh-dv-link:hover { text-decoration: underline; }
.kh-dv-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 2px 0 6px; }
.kh-dv-switch { flex: none; width: 44px; height: 26px; padding: 3px; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l2); cursor: pointer; position: relative; }
.kh-dv-switch::before { content: ""; position: absolute; inset: -9px 0; }
.kh-dv-switch > span { display: block; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: transform .15s; }
.kh-dv-switch.on { background: var(--dsw-alias-link); }
.kh-dv-switch.on > span { transform: translateX(18px); }
.kh-dv-switch:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-dv-wrap { white-space: normal; line-height: 1.4; padding: 4px 0; }
.kh-dv-sub { margin: 10px 0 4px; font-size: 12px; font-weight: 560; color: var(--dsw-alias-label-secondary); }
.kh-dv-form { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; }
.kh-dv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-bottom: 6px; }
.kh-dv-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; font-size: 12px; }
select.kh-dv-input { padding-right: 6px; }
.kh-dv-confirm { position: sticky; top: 0; z-index: 2; margin: 0 10px 6px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--dsw-alias-link); background: var(--dsw-alias-bg-layer-0, var(--dsw-alias-bg-primary, Canvas)); box-shadow: 0 4px 16px rgba(0,0,0,.12); }
.kh-dv-confirm p { margin: 0 0 8px; line-height: 1.45; }
.kh-dv-error { padding: 12px 14px; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-dv-empty { padding: 14px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.kh-dv-btn, .kh-dv-input { min-height: 44px; min-width: 44px; }
/* The deck: one card per area, its state at a glance; the controls open in a dialog */
.kh-dv-deck { display: grid; gap: 8px; padding: 8px 12px 4px; }
.kh-dv-card { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 60px; padding: 10px 12px; border-radius: 14px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1, transparent); color: inherit; font: inherit; text-align: left; cursor: pointer; transition: border-color .15s, background .15s, transform .15s; }
.kh-dv-card:hover { border-color: color-mix(in srgb, var(--dsw-alias-link) 45%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-interactive-bg-hover); }
.kh-dv-card:active { transform: scale(.995); }
.kh-dv-card:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-dv-glyph { flex: none; width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; color: var(--dsw-alias-link); background: color-mix(in srgb, var(--dsw-alias-link) 12%, transparent); }
.kh-dv-card-t { flex: 1; min-width: 0; display: grid; gap: 3px; }
.kh-dv-card-t > b { font-size: 13px; font-weight: 560; }
.kh-dv-card-s { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.kh-dv-card-s > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-dv-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
.kh-dv-dot.ok { background: var(--dsw-alias-state-success-primary); }
.kh-dv-dot.bad { background: var(--dsw-alias-state-error-primary); }
.kh-dv-dot.wait { background: var(--dsw-alias-link); }
.kh-dv-chev { flex: none; color: var(--dsw-alias-label-tertiary); }
.kh-dv-dlg { width: min(640px, calc(100vw - 24px)); max-width: none; max-height: min(760px, calc(100dvh - 48px)); padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 20px; background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, Canvas)); color: var(--dsw-alias-label-primary); box-shadow: 0 24px 64px rgba(0,0,0,.35), 0 2px 8px rgba(0,0,0,.12); font-size: 13px; overflow: hidden; }
.kh-dv-dlg[open] { display: flex; flex-direction: column; animation: kh-dv-in .18s ease-out; }
.kh-dv-dlg::backdrop { background: rgba(8,10,14,.48); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
@keyframes kh-dv-in { from { opacity: 0; transform: translateY(8px) scale(.985); } }
.kh-dv-dlg-h { display: flex; align-items: flex-start; gap: 12px; padding: 18px 18px 12px 20px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-dv-dlg-h > div { flex: 1; min-width: 0; }
.kh-dv-dlg-h h2 { margin: 0; }
.kh-dv-dlg-h p { margin: 4px 0 0; font-size: 13px; line-height: 1.45; color: var(--dsw-alias-label-tertiary); }
.kh-dv-close { flex: none; width: 44px; height: 44px; margin: -8px -8px 0 0; border: 0; border-radius: 12px; background: transparent; color: inherit; cursor: pointer; display: grid; place-items: center; }
.kh-dv-close:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-dv-close:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-dv-dlg-b { flex: 1; min-height: 0; overflow: auto; padding: 14px 20px 20px; overscroll-behavior: contain; }
.kh-dv-dlg .kh-dv-sec { padding: 0; border: 0; }
.kh-dv-dlg .kh-dv-h { justify-content: flex-end; margin: 0; min-height: 0; }
.kh-dv-dlg .kh-dv-htext { display: none; }
.kh-dv-dlg .kh-dv-confirm { position: static; margin: 0 0 12px; }
.kh-dv-tabs { display: flex; gap: 4px; margin: 0 20px; padding: 4px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-border-l2)); }
.kh-dv-tabs-wrap { padding: 12px 0 0; }
.kh-dv-tab { flex: 1; min-height: 36px; border: 0; border-radius: 9px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; font-weight: 560; cursor: pointer; }
.kh-dv-tab[aria-selected="true"] { background: var(--dsw-alias-bg-layer-2, Canvas); color: var(--dsw-alias-label-primary); box-shadow: 0 1px 3px rgba(0,0,0,.14); }
.kh-dv-tab:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-dv-prov { display: flex; align-items: center; gap: 10px; min-height: 52px; padding: 8px 12px; margin-bottom: 8px; border-radius: 14px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1, transparent); flex-wrap: wrap; }
.kh-dv-add { display: flex; gap: 8px; flex-wrap: wrap; }
.kh-dv-add > select { flex: 1 1 14em; }
@media (max-width: 760px), (pointer: coarse) { .kh-dv-tab { min-height: 44px; } }
/* A phone: the dialog is a sheet from the bottom */
@media (max-width: 520px) {
  .kh-dv-dlg { width: 100vw; max-height: calc(100dvh - 32px); margin: auto 0 0; border-radius: 20px 20px 0 0; border-bottom: 0; }
  .kh-dv-dlg-b { padding: 12px 16px 20px; }
  .kh-dv-tabs { margin: 0 16px; }
}
@media (prefers-reduced-motion: reduce) { .kh-dv-dlg[open] { animation: none; } .kh-dv-card { transition: none; } }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    const icon = (paths, size = 16) =>
      h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, ...paths.map((d, i) => h("path", { key: i, d })))
    const ICON = {
      tab: ["M8 9l-4 3 4 3", "M16 9l4 3-4 3", "M13.5 5l-3 14"],
      refresh: ["M20 11a8 8 0 1 0-2.3 5.7", "M20 4v7h-7"],
      copy: ["M9 9h10v10H9z", "M5 15V5h10"],
      close: ["M6 6l12 12", "M18 6L6 18"],
      chevron: ["M9 6l6 6-6 6"],
      key: ["M12 15a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M10.8 12.2L20 3", "M16.5 6.5l2.5 2.5", "M14 9l2 2"],
      layers: ["M12 3l9 5-9 5-9-5 9-5z", "M3 13l9 5 9-5"],
      chip: ["M7 7h10v10H7z", "M10 3v4", "M14 3v4", "M10 17v4", "M14 17v4", "M3 10h4", "M3 14h4", "M17 10h4", "M17 14h4"],
      branch: ["M6 3v12", "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 9a9 9 0 0 1-9 9"],
      plug: ["M9 2v6", "M15 2v6", "M6 8h12v4a6 6 0 0 1-12 0z", "M12 18v4"],
      server: ["M4 4h16v6H4z", "M4 14h16v6H4z", "M8 7h.01", "M8 17h.01"],
      pulse: ["M3 12h4l3-8 4 16 3-8h4"],
    }

    // In a dialog the section's own title is hidden (the dialog's header names it); its action stays
    const Section = (title, children, action) => h("section", { className: "kh-dv-sec", "aria-label": title }, h("h3", { className: "kh-dv-h" }, h("span", { className: "kh-dv-htext" }, title), action), children)

    /** A modal dialog in the top layer (native: Esc, focus trap, inert page); a click on the backdrop closes it */
    function Dialog({ title, subtitle, onClose, top, tabs, children }) {
      const ref = React.useRef(null)
      useEffect(() => {
        const d = ref.current
        if (d && !d.open) d.showModal()
        return () => d?.open && d.close()
      }, [])
      return h(
        "dialog",
        { ref, className: "kh-dv-dlg", "aria-labelledby": "kh-dv-dlg-t", onCancel: (e) => (e.preventDefault(), onClose()), onClick: (e) => e.target === ref.current && onClose() },
        h("header", { className: "kh-dv-dlg-h" }, h("div", null, h("h2", { id: "kh-dv-dlg-t" }, title), subtitle && h("p", null, subtitle)), h("button", { type: "button", className: "kh-dv-close", "aria-label": "Close", onClick: onClose }, icon(ICON.close, 18))),
        tabs && h("div", { className: "kh-dv-tabs-wrap" }, tabs),
        h("div", { className: "kh-dv-dlg-b" }, top, children)
      )
    }

    /** One card of the deck: what the area is, its state in a line, and a dialog behind it */
    function Card({ title, glyph, summary, tone, onOpen }) {
      return h(
        "button",
        { type: "button", className: "kh-dv-card", onClick: onOpen, "aria-haspopup": "dialog" },
        h("span", { className: "kh-dv-glyph" }, icon(glyph, 18)),
        h("span", { className: "kh-dv-card-t" }, h("b", null, title), h("span", { className: "kh-dv-card-s" }, h("span", null, summary), tone !== undefined && h("i", { className: `kh-dv-dot${tone ? ` ${tone}` : ""}`, "aria-hidden": true }))),
        h("span", { className: "kh-dv-chev" }, icon(ICON.chevron))
      )
    }

    /** Tabs as a segmented control */
    function Tabs({ label, tabs, value, onChange }) {
      return h(
        "div",
        { className: "kh-dv-tabs", role: "tablist", "aria-label": label },
        ...tabs.map(([id, text]) => h("button", { key: id, type: "button", role: "tab", className: "kh-dv-tab", "aria-selected": value === id, onClick: () => onChange(id) }, text))
      )
    }
    const Pill = (text, tone) => h("span", { className: `kh-dv-pill${tone ? ` ${tone}` : ""}` }, text)

    function Copy({ text, label }) {
      const [done, setDone] = useState(false)
      return h(
        "div",
        { className: "kh-dv-code" },
        h("code", null, text),
        h(
          "button",
          {
            type: "button",
            className: "kh-dv-icon",
            "aria-label": done ? "Copied" : label || `Copy ${text}`,
            title: done ? "Copied" : "Copy",
            onClick: () => navigator.clipboard?.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500))),
          },
          done ? h("span", { className: "kh-dv-ok", "aria-hidden": true }, "✓") : icon(ICON.copy)
        )
      )
    }

    function Switch({ label, checked, disabled, onChange }) {
      return h("button", { type: "button", role: "switch", "aria-checked": checked, "aria-label": label, disabled, className: `kh-dv-switch${checked ? " on" : ""}`, onClick: () => onChange(!checked) }, h("span", null))
    }

    // A saved switch: what the next start uses, and whether that differs from now
    function Saved({ label, what, state, busy, onChange }) {
      const on = state.saved ?? state.running
      return [
        h("div", { key: "s", className: "kh-dv-row" }, h("span", { className: "kh-dv-val" }, label), h(Switch, { label, checked: on, disabled: busy, onChange })),
        h("p", { key: "n", className: "kh-dv-note" }, on !== state.running ? `${what} Restart Kriya Harness to apply this.` : what),
      ]
    }

    function GitHub({ data, act, busy }) {
      const g = data.github
      const sign = data.signIn
      const [name, setName] = useState(() => data.folder.split(/[\\/]/).filter(Boolean).pop() || "")
      const rows = []
      const push = (key, node) => rows.push(h(React.Fragment, { key }, node))
      if (g.state === "unavailable") push("u", h("p", { className: "kh-dv-note kh-dv-err" }, g.note))
      else if (g.state === "not a repository") {
        push("n", h("div", { className: "kh-dv-row" }, h("span", { className: "kh-dv-val kh-dv-dim" }, "Not under version control"), h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => act({ action: "git.init" }, "Start a git repository in this folder (git init)?") }, "Start a git repository")))
      } else {
        push("b", h("div", { className: "kh-dv-row" }, h("span", { className: "kh-dv-val" }, "Branch ", h("span", { className: "kh-dv-mono" }, g.branch)), Pill(`${g.changed} changed`)))
        for (const r of g.remotes) push(`r${r}`, h("div", { className: "kh-dv-row" }, h("span", { className: "kh-dv-val kh-dv-mono", title: r }, r)))
        if (g.state === "no remote") {
          push("nr", h("p", { className: "kh-dv-note" }, "Not on GitHub yet. Create a private repository and connect this folder to it (nothing is pushed until you or the agent push)."))
          push(
            "c",
            h(
              "div",
              { className: "kh-dv-row" },
              h("input", { className: "kh-dv-input", value: name, onChange: (e) => setName(e.target.value), "aria-label": "Repository name", placeholder: "repository-name", maxLength: 100 }),
              h("button", { type: "button", className: "kh-dv-btn primary", disabled: busy || !name.trim(), onClick: () => act({ action: "github.create", name: name.trim() }, `Create the private GitHub repository "${name.trim()}" and set it as origin?`) }, "Create on GitHub")
            )
          )
        }
        if (g.state === "remote, gh not installed") push("ni", [h("p", { key: "p", className: "kh-dv-note" }, "Install the GitHub CLI to see pull requests and checks:"), h(Copy, { key: "c", text: "brew install gh" })])
        if (g.state === "remote, gh signed out" || (g.state === "no remote" && !data.connections.find((c) => c.id === "github")?.signedIn)) {
          if (sign.status === "waiting")
            push(
              "w",
              h(
                "div",
                { role: "status" },
                h("p", { className: "kh-dv-note" }, "Enter this code on the GitHub page that opened in your browser:"),
                h("div", { className: "kh-dv-row" }, h("span", { className: "kh-dv-big" }, sign.code), h("button", { type: "button", className: "kh-dv-btn", onClick: () => act({ action: "github.signin.cancel" }) }, "Cancel"))
              )
            )
          else
            push(
              "s",
              h(
                "div",
                { className: "kh-dv-row" },
                h("span", { className: "kh-dv-val kh-dv-dim" }, sign.status === "failed" ? h("span", { className: "kh-dv-err" }, sign.error) : "Sign in to GitHub to create repositories and see pull requests."),
                h("button", { type: "button", className: "kh-dv-btn primary", disabled: busy || sign.status === "starting", onClick: () => act({ action: "github.signin" }) }, "Sign in to GitHub")
              )
            )
        }
        if (g.state === "remote, signed in") {
          push(
            "pr",
            g.pr
              ? h(
                  "div",
                  { className: "kh-dv-row" },
                  h("span", { className: "kh-dv-val", title: g.pr.title }, g.pr.url ? h("a", { className: "kh-dv-link", href: g.pr.url, target: "_blank", rel: "noreferrer" }, `#${g.pr.number}`) : `#${g.pr.number}`, " ", g.pr.title),
                  Pill(g.pr.draft ? "Draft" : String(g.pr.state).toLowerCase(), g.pr.state === "OPEN" ? "wait" : "")
                )
              : h("div", { className: "kh-dv-row kh-dv-dim" }, "No pull request for this branch.")
          )
          if (g.checks?.total)
            push(
              "ck",
              h(
                "div",
                { className: "kh-dv-chips", "aria-label": "Pull request checks" },
                g.checks.passed ? Pill(`✓ ${g.checks.passed} passed`, "ok") : null,
                g.checks.failed ? Pill(`✗ ${g.checks.failed} failed`, "bad") : null,
                g.checks.pending ? Pill(`${g.checks.pending} running`, "wait") : null
              )
            )
        }
        if (g.exposed?.length) push("ex", h("p", { className: "kh-dv-note kh-dv-warn", role: "alert" }, `Committed secret files: ${g.exposed.join(", ")}. Remove them from git (git rm --cached <file>) and rotate those keys.`))
      }
      push("t", Saved({ label: "Repository tools", what: "The agent may branch, commit, push and open draft pull requests, asking you each time.", state: data.switches.repoTools, busy, onChange: (on) => act({ action: "switch", flag: "repo-tools", on }) }))
      return Section("GitHub", rows)
    }

    function Connections({ data, act, busy, refresh }) {
      const rows = data.connections.map((c) => {
        const status = !c.installed ? Pill("Not installed") : c.signedIn ? Pill(c.account ? `Signed in · ${c.account}` : "Signed in", "ok") : Pill("Not signed in")
        return h(
          "div",
          { key: c.id },
          h("div", { className: "kh-dv-row" }, h("span", { className: "kh-dv-val" }, c.name, c.version && h("span", { className: "kh-dv-dim" }, ` · ${c.version}`)), status),
          !c.installed
            ? [h("p", { key: "p", className: "kh-dv-note" }, "Install its CLI, then refresh:"), h(Copy, { key: "c", text: c.install })]
            : !c.signedIn && c.id !== "github"
              ? [h("p", { key: "p", className: "kh-dv-note" }, "Sign in with its own CLI in a terminal (your browser opens); Kriya never sees the token:"), h(Copy, { key: "c", text: c.login })]
              : !c.signedIn
                ? h("p", { className: "kh-dv-note" }, "Sign in from the GitHub section above.")
                : null
        )
      })
      return Section(
        "Connections",
        [
          data.connectionsError && h("p", { key: "e", className: "kh-dv-note kh-dv-err", role: "alert" }, data.connectionsError),
          ...rows,
          h(React.Fragment, { key: "pt" }, Saved({ label: "Supabase and Render tools", what: "The agent may read projects, services, deploys, logs and migrations; anything that changes something asks you first.", state: data.switches.providerTools, busy, onChange: (on) => act({ action: "switch", flag: "provider-tools", on }) })),
        ],
        h("button", { type: "button", className: "kh-dv-icon", onClick: refresh, "aria-label": "Check connections again", title: "Check again" }, icon(ICON.refresh))
      )
    }

    function Servers({ data, act, busy }) {
      const s = data.servers
      if (s.error) return Section("Running servers", h("p", { className: "kh-dv-note kh-dv-err", role: "alert" }, s.error))
      if (!s.available) return Section("Running servers", h("p", { className: "kh-dv-note" }, "Listing servers needs lsof on this computer."))
      if (!s.list.length) return Section("Running servers", h("div", { className: "kh-dv-row kh-dv-dim" }, "No server is running in this folder."))
      return Section(
        "Running servers",
        s.list.map((p) =>
          h(
            "div",
            { key: p.pid, className: "kh-dv-row" },
            h(
              "span",
              { className: "kh-dv-val" },
              h("span", { className: "kh-dv-mono" }, p.command),
              " ",
              ...p.ports.map((port) => h("a", { key: port, className: "kh-dv-link kh-dv-mono", href: `http://localhost:${port}`, target: "_blank", rel: "noreferrer", style: { marginRight: 6 } }, `:${port}`)),
              p.folder !== "." && h("span", { className: "kh-dv-dim" }, ` · ${p.folder}`)
            ),
            h("button", { type: "button", className: "kh-dv-btn", disabled: busy, "aria-label": `Stop ${p.command} (process ${p.pid})`, onClick: () => act({ action: "server.stop", pid: p.pid }, `Stop ${p.command} on port ${p.ports.join(", ")} (process ${p.pid})?`) }, "Stop")
          )
        )
      )
    }

    function Health({ data, act, busy }) {
      const x = data.health
      if (x.error) return Section("Project health", h("p", { className: "kh-dv-note kh-dv-err", role: "alert" }, x.error))
      return Section("Project health", [
        x.stack.length ? h("div", { key: "s", className: "kh-dv-chips" }, ...x.stack.map((s) => h(React.Fragment, { key: s.id }, Pill(s.label)))) : h("div", { key: "s", className: "kh-dv-row kh-dv-dim" }, "No known project files here."),
        x.scripts.length ? h("div", { key: "sc", className: "kh-dv-row" }, h("span", { className: "kh-dv-val" }, "Scripts ", h("span", { className: "kh-dv-mono kh-dv-dim" }, x.scripts.join(" · ")))) : null,
        h(
          "div",
          { key: "c", className: "kh-dv-row" },
          h("span", { className: "kh-dv-val" }, "Check ", x.check ? h("span", { className: "kh-dv-mono" }, x.check) : h("span", { className: "kh-dv-dim" }, "none confirmed yet")),
          x.check ? Pill("confirmed", "ok") : null
        ),
        !x.check && h("p", { key: "cn", className: "kh-dv-note" }, "Confirm how this project is checked so Kriya can verify the agent's work:"),
        !x.check && h(Copy, { key: "cc", text: "kriya verify" }),
        !x.git && h("p", { key: "g", className: "kh-dv-note" }, "Not a git repository, so secret files can't be checked against .gitignore."),
        x.tracked.length > 0 && h("p", { key: "t", className: "kh-dv-note kh-dv-warn", role: "alert" }, `Committed secret files: ${x.tracked.join(", ")}. Remove them from git (git rm --cached <file>) and rotate those keys.`),
        x.unignored.length > 0 &&
          h(
            "div",
            { key: "u" },
            h("p", { className: "kh-dv-note kh-dv-warn" }, `Not ignored yet, so a commit could include them: ${x.unignored.join(", ")}.`),
            h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => act({ action: "health.ignore", files: x.unignored }, `Add ${x.unignored.join(", ")} to .gitignore?`) }, "Add to .gitignore")
          ),
        x.git && !x.tracked.length && !x.unignored.length && h("div", { key: "ok", className: "kh-dv-row kh-dv-ok" }, "No secret files exposed to git."),
      ])
    }

    // Your models (Kriya-Tavi docs/kriya-harness/OWN_MODELS.md): the person's own API keys and
    // their own orchestration. A key is typed here once, saved on this computer only, and never
    // shown again (its last four characters only)
    // Standalone Mode (no Kriya account, or Kriya unreachable): what runs, and the two ways to a model
    const WHY = {
      signed_out: "You're not signed in to Kriya.",
      server_unreachable: "Kriya isn't reachable right now.",
      requested: "Started with --standalone.",
    }
    function GetStarted({ mode, own }) {
      if (!mode?.standalone) return null
      const ready = (own?.models?.length ?? 0) > 0 || Boolean(mode.localModel)
      // Ready: one line (the cards below say which models); not ready: the three ways to a model
      if (ready) return h("p", { className: "kh-dv-note", style: { margin: "6px 14px 2px" } }, `Standalone Mode · ${WHY[mode.reason] ?? WHY.signed_out} Everything runs on this computer: pick a model, or Orchestration, in the model picker.`)
      const rows = [h("p", { key: "w", className: "kh-dv-note" }, `${WHY[mode.reason] ?? WHY.signed_out} Kriya Harness runs in Standalone Mode: every Harness 2.0 feature works on this computer, on your own models.`)]
      rows.push(
          h(
            "ol",
            { key: "s", className: "kh-dv-steps" },
            h("li", null, "Add an API key in ", h("b", null, "Models & API keys"), " below (OpenRouter, OpenAI, DeepSeek, Groq, …), load its models and add one or two; pick a head and a worker for Orchestration. Then restart kriya."),
            h("li", null, "Or run a free model on this computer: start Ollama, run ", h(Copy, { text: "ollama pull qwen2.5-coder:7b" }), " and restart kriya; it's found on its own."),
            h("li", null, "Or connect a Kriya account (cloud, or your own at localhost:6796): ", h(Copy, { text: "kriya login --url https://<your Kriya address>" }))
          )
        )
      return Section("Standalone Mode", rows)
    }

    // Local models (Kriya-Tavi docs/kriya-harness/LOCAL_MODELS.md): what Ollama or LM Studio has on
    // this computer, whether each can call tools and how much it reads, and the person's choice
    const kilo = (n) => (n >= 1024 ? `${Math.round(n / 1024)}k` : String(n))
    /** What Ollama or LM Studio has, loaded once and shared by the card and its dialog */
    function useLocalModels() {
      const [state, setState] = useState({ data: null, error: null, busy: false, saved: false })
      const call = useCallback(async (body) => {
        setState((s) => ({ ...s, busy: true, error: null }))
        try {
          const response = await fetch(MODELS_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
          const answer = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(answer.error || `Kriya Harness answered ${response.status}.`)
          setState({ data: answer.local, error: null, busy: false, saved: body.action === "local.choose" })
        } catch (e) {
          setState((s) => ({ ...s, busy: false, error: e.message }))
        }
      }, [])
      useEffect(() => {
        call({ action: "local.list" })
      }, [call])
      // Not offered (a Kriya account without local models): nothing to show
      const hidden = Boolean(state.error && !state.data && /aren't turned on/.test(state.error))
      return { ...state, call, hidden }
    }

    const localSummary = (local) => {
      if (local.hidden) return null
      if (!local.data) return [local.error ? "Couldn't look" : "Looking for Ollama and LM Studio…", local.error ? "bad" : undefined]
      const models = local.data.servers.flatMap((sv) => sv.models)
      if (!local.data.servers.length) return ["No Ollama or LM Studio running", ""]
      const usable = models.filter((m) => m.tools !== false && !m.small)
      return [`${local.data.servers.map((sv) => sv.name).join(", ")} · ${usable.length} usable model${usable.length === 1 ? "" : "s"}${local.data.chosen ? ` · default ${local.data.chosen}` : ""}`, usable.length ? "ok" : ""]
    }

    function LocalModels({ local }) {
      const { data, error, busy, saved, call, hidden } = local
      if (hidden) return null
      const rows = []
      if (error) rows.push(h("div", { key: "e", className: "kh-dv-error", role: "alert" }, error))
      if (!data && !error) rows.push(h("div", { key: "l", className: "kh-dv-empty" }, "Looking for Ollama and LM Studio…"))
      if (data && !data.servers.length)
        rows.push(
          h(
            "ol",
            { key: "s", className: "kh-dv-steps" },
            h("li", null, "Install Ollama (ollama.com) and start it."),
            h("li", null, "Get a free model that can use tools, for example ", h(Copy, { text: "ollama pull qwen2.5-coder:7b" })),
            h("li", null, "Restart Kriya Harness: it finds the model on its own."),
            h("li", null, h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => call({ action: "local.list" }) }, "Look again"))
          )
        )
      for (const server of data?.servers ?? []) {
        rows.push(h("p", { key: `h${server.url}`, className: "kh-dv-note" }, `${server.name} at ${server.url}`))
        if (!server.models.length) rows.push(h("p", { key: `n${server.url}`, className: "kh-dv-note" }, "No model yet: ", h(Copy, { text: "ollama pull qwen2.5-coder:7b" })))
        for (const m of server.models) {
          const inUse = data.running === m.name || data.running === `${m.name}-kriya`
          const chosen = data.chosen === m.name
          rows.push(
            h(
              "div",
              { key: `${server.url}${m.name}`, className: "kh-dv-row kh-dv-local" },
              h("span", { className: "kh-dv-mono kh-dv-grow" }, m.name),
              m.tools === true ? Pill("uses tools", "ok") : m.tools === false ? Pill("can't use tools", "bad") : Pill("tools unknown"),
              m.trained ? Pill(m.small ? `${kilo(m.trained)} window: too small` : `${kilo(m.trained)} window`, m.small ? "bad" : null) : null,
              inUse ? Pill("in use", "ok") : null,
              m.tools !== false && !m.small && !chosen && !inUse && h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => call({ action: "local.choose", name: m.name }) }, "Make default"),
              chosen && h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => call({ action: "local.choose", name: null }) }, "Default · pick automatically")
            )
          )
        }
      }
      if (saved) rows.push(h("p", { key: "saved", className: "kh-dv-note", role: "status" }, "Saved as your default: new sessions start on it from the next start. Every model that can use tools is already in the model picker."))
      if (data?.servers.length) rows.push(h("p", { key: "pick", className: "kh-dv-note" }, "Each model that can use tools is in the model picker under Local; choose it there for a session. A model you pull while Kriya Harness runs joins the picker at its next start."))
      if (data?.servers.some((sv) => sv.name === "Ollama"))
        rows.push(h("p", { key: "ctx", className: "kh-dv-note" }, "Ollama serves 4,096 tokens unless told more; Kriya Harness uses a copy named <model>-kriya with a larger window (same weights, nothing downloaded)."))
      return Section("Local models", rows, data ? h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => call({ action: "local.list" }) }, "Refresh") : null)
    }

    const MODEL_TABS = [["keys", "API keys"], ["models", "Models"], ["orchestra", "Orchestration"]]

    const COUNTED = "Counted from the cost your provider reports with each answer. OpenRouter does; one that reports none isn't counted, so set a limit on its own site too."
    const isLimit = (value) => /^\$?\d{1,4}(?:\.\d{1,6})?$/.test(value.trim())

    /** The daily limit, asked for with a new key while there is none (R4-10) */
    function KeyLimit({ cap, limit, setLimit }) {
      if (!cap || cap.limit) return null
      return h(
        React.Fragment,
        null,
        h("div", { className: "kh-dv-row" }, h("span", { className: "kh-dv-grow" }, "Daily limit in US dollars"), LimitInput(limit, setLimit)),
        h("p", { className: "kh-dv-note" }, "Your own paid models stop for the day when it's reached. Leave it empty for no limit: then nothing stops these models from spending. ", COUNTED)
      )
    }
    const LimitInput = (limit, setLimit, autoFocus = false) =>
      h("input", { autoFocus, className: "kh-dv-input", value: limit, onChange: (e) => setLimit(e.target.value), placeholder: "e.g. 2.00", "aria-label": "Daily limit in US dollars", inputMode: "decimal", autoComplete: "off", spellCheck: false })

    function OwnModels({ own, run, busy, changed, standalone, tab = "keys" }) {
      const [limit, setLimit] = useState("")
      const [limitOpen, setLimitOpen] = useState(false)
      const [keyFor, setKeyFor] = useState(null)
      const [key, setKey] = useState("")
      const [url, setUrl] = useState("")
      const [adding, setAdding] = useState("")
      const [provider, setProvider] = useState(() => own.providers.find((p) => p.saved)?.id ?? "")
      const [list, setList] = useState(null)
      const [model, setModel] = useState("")
      const [head, setHead] = useState(own.orchestra?.head ?? "")
      const [worker, setWorker] = useState(own.orchestra?.worker ?? "")
      // Cascade's third level: empty means two levels (Orchestration), as before
      const [coder, setCoder] = useState(own.orchestra?.coder ?? "")
      const saved = own.providers.filter((p) => p.saved)
      const unsaved = own.providers.filter((p) => !p.saved)
      useEffect(() => {
        if (!saved.some((p) => p.id === provider)) setProvider(saved[0]?.id ?? "")
      }, [own])
      const name = (id) => own.choices.find((c) => c.id === id)?.name ?? id
      const saveKey = async () => {
        const answer = await run({ action: "own.key.save", provider: keyFor, key, ...(keyFor === "custom" && { url }), ...(limit.trim() && { cap: limit }) })
        setKey("")
        if (answer) (setKeyFor(null), setAdding(""), setLimit(""))
      }
      const saveLimit = async (cap) => {
        if (await run({ action: "own.cap", cap })) (setLimitOpen(false), setLimit(""))
      }
      const load = async () => {
        setList(null)
        const answer = await run({ action: "own.models.list", provider })
        if (answer) setList(answer.models)
      }
      const picked = list?.find((m) => m.id === model)
      const rows = []
      const push = (k, node) => rows.push(h(React.Fragment, { key: k }, node))
      const keyForm = (p) =>
        h(
          "form",
          { className: "kh-dv-form", onSubmit: (e) => (e.preventDefault(), saveKey()) },
          p.id === "custom" && h("input", { className: "kh-dv-input", value: url, onChange: (e) => setUrl(e.target.value), placeholder: "https://api.example.com/v1", "aria-label": "Custom provider address", inputMode: "url", autoComplete: "off", spellCheck: false }),
          h(
            "div",
            { className: "kh-dv-row" },
            h("input", { className: "kh-dv-input", type: "password", value: key, onChange: (e) => setKey(e.target.value), placeholder: `${p.name} API key`, "aria-label": `${p.name} API key`, autoComplete: "off", spellCheck: false, autoFocus: true }),
            h("button", { type: "submit", className: "kh-dv-btn primary", disabled: busy || key.trim().length < 8 || Boolean(limit.trim() && !isLimit(limit)) }, "Save"),
            h("button", { type: "button", className: "kh-dv-btn", onClick: () => (setKeyFor(null), setAdding(""), setKey("")) }, "Cancel")
          ),
          h(KeyLimit, { cap: own.cap, limit, setLimit }),
          p.keysUrl && h("p", { className: "kh-dv-note" }, "Get a key at ", h("a", { className: "kh-dv-link", href: p.keysUrl, target: "_blank", rel: "noreferrer" }, new URL(p.keysUrl).host), ". It's saved on this computer only.")
        )

      if (tab === "keys") {
        push("i", h("p", { className: "kh-dv-note" }, "Calls go straight from this computer to the provider; Kriya never sees your key, and counts only calls and tokens, never content."))
        // Always in sight beside a paid key: how much a day may cost, or that nothing limits it
        if (own.cap && saved.length)
          push(
            "cap",
            h(
              "div",
              { className: "kh-dv-prov" },
              h("span", { className: "kh-dv-grow", style: { flexBasis: "9em" } }, "Spending on your own paid models"),
              own.cap.limit ? Pill(`${own.cap.limit} a day · ${own.cap.from==="project"?"This project":own.cap.from==="shell"?"Launch env":"Global"}`, "ok") : Pill("No daily limit", "bad"),
              own.cap.from !== "shell" && h("button", { type: "button", className: "kh-dv-btn", disabled: busy, "aria-expanded": limitOpen, onClick: () => (setLimitOpen(!limitOpen), setLimit("")) }, own.cap.from === "project" ? "Change global limit" : own.cap.limit ? "Change" : "Set a limit"),
              own.cap.from === "saved" && h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => saveLimit(null) }, "Remove limit"),
              limitOpen &&
                h(
                  "form",
                  { className: "kh-dv-row", style: { flexBasis: "100%" }, onSubmit: (e) => (e.preventDefault(), saveLimit(limit)) },
                  LimitInput(limit, setLimit, true),
                  h("button", { type: "submit", className: "kh-dv-btn primary", disabled: busy || !isLimit(limit) }, "Save limit")
                ),
              h("p", { className: "kh-dv-note", style: { flexBasis: "100%", margin: 0 } }, own.cap.limit ? null : "With no limit, nothing stops these models from spending. ", own.cap.from === "shell" ? "Set with KRIYA_DAILY_CAP_USD where kriya was started; change it there. " : null, COUNTED)
            )
          )
        // The keys you have, each in its own card; the rest are one choice away, not a list of buttons
        for (const p of saved)
          push(
            `p-${p.id}`,
            h(
              "div",
              { className: "kh-dv-prov" },
              h("span", { className: "kh-dv-grow", style: { flexBasis: "9em" } }, p.name, p.url && h("span", { className: "kh-dv-dim kh-dv-mono" }, ` · ${p.url}`)),
              Pill(`Key ••••${p.last4}`, "ok"),
              h("button", { type: "button", className: "kh-dv-btn", disabled: busy, "aria-expanded": keyFor === p.id, onClick: () => (setKeyFor(keyFor === p.id ? null : p.id), setKey(""), setUrl(p.url ?? "")) }, "Replace"),
              h("button", { type: "button", className: "kh-dv-btn", disabled: busy, "aria-label": `Remove the ${p.name} key`, onClick: () => run({ action: "own.key.remove", provider: p.id }) }, "Remove"),
              keyFor === p.id && h("div", { style: { flexBasis: "100%" } }, keyForm(p))
            )
          )
        if (!saved.length) push("none", h("p", { className: "kh-dv-note" }, "No key yet. Add one to use its models, alone or in an orchestration."))
        if (unsaved.length) {
          const p = own.providers.find((x) => x.id === adding)
          push("ah", h("h4", { className: "kh-dv-sub" }, saved.length ? "Add another provider" : "Add a provider"))
          push(
            "add",
            h(
              "div",
              { className: "kh-dv-add" },
              h("select", { className: "kh-dv-input", value: adding, "aria-label": "Provider to add", onChange: (e) => (setAdding(e.target.value), setKeyFor(e.target.value || null), setKey(""), setUrl("")) }, h("option", { value: "" }, "Choose a provider…"), ...unsaved.map((x) => h("option", { key: x.id, value: x.id }, x.name)))
            )
          )
          if (p && keyFor === p.id) push("af", keyForm(p))
        }
      }

      if (tab === "models") {
        if (!saved.length) push("mk", h("p", { className: "kh-dv-note" }, "Add an API key first (API keys tab), then load its models here."))
        else {
          for (const m of own.models)
            push(`m-${m.id}`, h("div", { className: "kh-dv-prov" }, h("span", { className: "kh-dv-val", title: m.name }, m.name, h("span", { className: "kh-dv-dim" }, ` · ${Math.round(m.contextWindow / 1000)}k`)), h("button", { type: "button", className: "kh-dv-btn", disabled: busy, "aria-label": `Remove ${m.name}`, onClick: () => run({ action: "own.model.remove", id: m.id }) }, "Remove")))
          if (!own.models.length) push("mn", h("p", { className: "kh-dv-note" }, "No model added yet."))
          push("mah", h("h4", { className: "kh-dv-sub" }, "Add a model"))
          push(
            "ma",
            h(
              "div",
              { className: "kh-dv-add" },
              h("select", { className: "kh-dv-input", value: provider, onChange: (e) => (setProvider(e.target.value), setList(null), setModel("")), "aria-label": "Provider" }, ...saved.map((p) => h("option", { key: p.id, value: p.id }, p.name))),
              h("button", { type: "button", className: "kh-dv-btn", disabled: busy || !provider, onClick: load }, list ? "Reload" : "Load models")
            )
          )
          if (list)
            push(
              "ml",
              h(
                "form",
                { className: "kh-dv-row", style: { marginTop: 8 }, onSubmit: (e) => (e.preventDefault(), run({ action: "own.model.add", provider, model, ...(picked?.contextWindow && { contextWindow: picked.contextWindow }) }).then((a) => a && setModel(""))) },
                h("input", { className: "kh-dv-input kh-dv-mono", list: "kh-dv-models", value: model, onChange: (e) => setModel(e.target.value), placeholder: `Search ${list.length} models`, "aria-label": "Model", autoComplete: "off", spellCheck: false }),
                h("datalist", { id: "kh-dv-models" }, ...list.slice(0, 1000).map((m) => h("option", { key: m.id, value: m.id }))),
                h("button", { type: "submit", className: "kh-dv-btn primary", disabled: busy || !list.some((m) => m.id === model) }, "Add")
              )
            )
        }
      }

      if (tab === "orchestra") {
        const coderClash = Boolean(coder) && (coder === head || coder === worker || coder === "local")
        const options = (role) => [
          h("option", { key: "", value: "" }, role === "head" ? "Choose the head…" : role === "coder" ? "None (two levels)" : "Choose the worker…"),
          ...own.choices.filter((c) => role === "worker" || c.id !== "local").map((c) => h("option", { key: c.id, value: c.id }, c.name)),
        ]
        push("on", h("p", { className: "kh-dv-note" }, `The head plans, reviews and takes over when the worker is stuck; the worker builds each step. Mix your models${standalone ? "" : ", Kriya's"} and a local one. Add a coder for Cascade: the head designs, the coder builds, the worker (your local model) scouts for free.`))
        push(
          "os",
          h(
            "div",
            { className: "kh-dv-grid" },
            h("label", { className: "kh-dv-field" }, h("span", { className: "kh-dv-dim" }, "Head"), h("select", { className: "kh-dv-input", value: head, "aria-label": "Head model", onChange: (e) => setHead(e.target.value) }, ...options("head"))),
            h("label", { className: "kh-dv-field" }, h("span", { className: "kh-dv-dim" }, "Worker"), h("select", { className: "kh-dv-input", value: worker, "aria-label": "Worker model", onChange: (e) => setWorker(e.target.value) }, ...options("worker"))),
            h("label", { className: "kh-dv-field" }, h("span", { className: "kh-dv-dim" }, "Coder (Cascade, optional)"), h("select", { className: "kh-dv-input", value: coder, "aria-label": "Coder model", onChange: (e) => setCoder(e.target.value) }, ...options("coder")))
          )
        )
        push(
          "ob",
          h(
            "div",
            { className: "kh-dv-row" },
            h("span", { className: "kh-dv-val kh-dv-dim kh-dv-wrap" }, own.orchestra ? (own.orchestra.coder ? `Saved (Cascade): ${name(own.orchestra.head)} designs, ${name(own.orchestra.coder)} builds, ${name(own.orchestra.worker)} scouts.` : `Saved: ${name(own.orchestra.head)} leads, ${name(own.orchestra.worker)} builds.`) : standalone ? "Not set: one model runs the whole session." : "Not set: Kriya's orchestration is used."),
            own.orchestra && h("button", { type: "button", className: "kh-dv-btn", disabled: busy, onClick: () => run({ action: "own.orchestra", orchestra: null }).then(() => (setHead(""), setWorker(""), setCoder(""))) }, "Clear"),
            h(
              "button",
              {
                type: "button",
                className: "kh-dv-btn primary",
                disabled: busy || !head || !worker || head === worker || coderClash || (own.orchestra?.head === head && own.orchestra?.worker === worker && (own.orchestra?.coder ?? "") === coder),
                onClick: () => run({ action: "own.orchestra", orchestra: { head, worker, ...(coder && { coder }) } }),
              },
              "Save"
            )
          )
        )
        if (head && head === worker) push("ow", h("p", { className: "kh-dv-note kh-dv-warn" }, "Choose two different models."))
        if (coderClash) push("oc", h("p", { className: "kh-dv-note kh-dv-warn" }, coder === "local" ? "The coder writes production code: choose a paid model; the local model scouts." : "The coder must differ from the head and the worker."))
      }
      if (changed) push("rs", h("p", { className: "kh-dv-note", role: "status" }, "Saved. Restart Kriya Harness to use these changes."))
      return Section("Your models", rows)
    }

    /** One line for the models card and the orchestration card */
    const modelsSummary = (own) => {
      const saved = own.providers.filter((p) => p.saved)
      if (!saved.length) return ["No API key yet", ""]
      return [`${saved.map((p) => p.name).join(", ")} · ${own.models.length} model${own.models.length === 1 ? "" : "s"}${own.cap ? ` · ${own.cap.limit ? `${own.cap.limit} a day${own.cap.from==="project"?" · This project":""}` : "no daily limit"}` : ""}`, "ok"]
    }
    const orchestraSummary = (own, standalone) => {
      const short = (id) => String(own.choices.find((c) => c.id === id)?.name ?? id).replace(/^[^·]*·\s*/, "").replace(/^[^/]*\//, "")
      const o = own.orchestra
      if (!o) return [standalone ? "Not set · one model per session" : "Not set · Kriya's orchestration", ""]
      return [o.coder ? `${short(o.head)} designs · ${short(o.coder)} builds · ${short(o.worker)} scouts` : `${short(o.head)} leads · ${short(o.worker)} builds`, "ok"]
    }

    // Settings → Models (in place of DSH's page, which can't save next to Kriya's own route):
    // the person's API keys, models and Orchestration, the same as the Developer tab, no session needed
    function SettingsModels() {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [changed, setChanged] = useState(false)
      const [tab, setTab] = useState("keys")
      const local = useLocalModels()
      const load = useCallback(async () => {
        try {
          const response = await fetch(MODELS_API, { credentials: "same-origin" })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(body.error || `Kriya Harness answered ${response.status}.`)
          setData(body)
        } catch (e) {
          setError(e.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : e.message)
        }
      }, [])
      useEffect(() => {
        load()
        window.addEventListener("kh-budget-changed", load)
        return () => window.removeEventListener("kh-budget-changed", load)
      }, [load])
      const run = async (body) => {
        setBusy(true)
        setError(null)
        try {
          const response = await fetch(MODELS_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
          const answer = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(answer.error || `Kriya Harness answered ${response.status}.`)
          if (body.action === "own.cap" || body.cap != null) window.dispatchEvent(new Event("kh-budget-changed"))
          // A limit applies at once: nothing to restart for
          if (!["own.models.list", "own.cap"].includes(body.action)) setChanged(true)
          if (answer.own) setData((d) => ({ ...d, own: answer.own }))
          return answer
        } catch (e) {
          setError(e.message)
          return null
        } finally {
          setBusy(false)
        }
      }
      const standalone = Boolean(data?.mode?.standalone)
      return h(
        "div",
        { className: "kh-dv kh-dv-settings" },
        h("h2", { className: "kh-dv-title" }, "Models"),
        h("p", { className: "kh-dv-note" }, standalone ? "Kriya Harness runs in Standalone Mode: use your own API keys (OpenRouter, OpenAI, …) or a local model, one at a time or as an Orchestration." : "Kriya's models come with your Kriya plan. Add your own API keys to use other models, alone or in your own Orchestration."),
        error && h("div", { className: "kh-dv-error", role: "alert" }, error),
        !data && !error && h("div", { className: "kh-dv-empty" }, "Loading…"),
        data && h(GetStarted, { mode: data.mode, own: data.own }),
        data?.own && h(Tabs, { label: "Your models", tabs: MODEL_TABS, value: tab, onChange: setTab }),
        data?.own && h(OwnModels, { own: data.own, run, busy, changed, standalone, tab }),
        data && h(LocalModels, { local }),
        data && !data.own && h("p", { className: "kh-dv-note" }, "Your own models aren't turned on for your Kriya account yet; ask your Kriya owner, or run kriya --standalone.")
      )
    }

    function DeveloperBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [failed, setFailed] = useState("") // why the last action didn't work; polling never clears it
      const [busy, setBusy] = useState(false)
      const [done, setDone] = useState(null)
      // An action waiting for the person's Confirm, shown in the tab (no native dialog)
      const [pending, setPending] = useState(null)

      const load = useCallback(
        async (fresh) => {
          if (!sessionId) return
          try {
            const q = new URLSearchParams({ session: sessionId, ...(fresh && { fresh: "1" }) })
            const response = await fetch(`${API}?${q}`, { credentials: "same-origin" })
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || `Kriya Harness answered ${response.status}.`)
            setData(body)
            setError(null)
          } catch (e) {
            setError(e.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : e.message)
          }
        },
        [sessionId]
      )
      useEffect(() => {
        if (!visible) return
        load()
        const timer = setInterval(() => document.hidden || load(), REFRESH_MS)
        const sync = () => load(false)
        window.addEventListener("kh-budget-changed", sync)
        return () => { clearInterval(timer); window.removeEventListener("kh-budget-changed", sync) }
      }, [visible, load])

      const act = (body, confirmText) => (confirmText ? setPending({ body, text: confirmText }) : run(body))
      const run = async (body) => {
        setPending(null)
        setBusy(true)
        setDone(null)
        setFailed("")
        try {
          const response = await fetch(API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, ...body }) })
          const answer = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(answer.error || `Kriya Harness answered ${response.status}.`)
          if (body.action === "own.cap" || body.cap != null) window.dispatchEvent(new Event("kh-budget-changed"))
          if (answer.url) setDone(answer.url)
          if (body.action.startsWith("own.") && body.action !== "own.cap") setChanged(body.action !== "own.models.list")
          await load(body.action === "github.create" || body.action === "switch")
          setBusy(false)
          return answer
        } catch (e) {
          setFailed(e.message)
        }
        setBusy(false)
        return null
      }
      // Own models: saved changes apply at the next start, which the section says
      const [changed, setChangedState] = useState(false)
      const setChanged = (v) => v && setChangedState(true)

      // The open dialog: which area, and the models tab it opened on
      const [open, setOpen] = useState(null)
      const [modelTab, setModelTab] = useState("keys")
      const local = useLocalModels()
      const show = (id, tab) => (tab && setModelTab(tab), setOpen(id))

      if (!sessionId) return h("div", { className: "kh-dv-empty" }, "Start or open a session to see this folder's GitHub, connections, servers and health.")
      if (error && !data) return h("div", { className: "kh-dv-error", role: "alert" }, error)
      if (!data) return h("div", { className: "kh-dv-empty" }, "Loading…")
      const standalone = Boolean(data.mode?.standalone)
      // The confirm, the error and a created link show where the person is looking: in the open dialog, else on top
      const notices = [
        (failed || error) && h("div", { key: "e", className: "kh-dv-error", role: "alert" }, failed || error),
        pending &&
          h(
            "div",
            { key: "p", className: "kh-dv-confirm", role: "alertdialog", "aria-label": "Confirm", "aria-describedby": "kh-dv-confirm-text" },
            h("p", { id: "kh-dv-confirm-text" }, pending.text),
            h("div", { className: "kh-dv-row" }, h("button", { type: "button", className: "kh-dv-btn primary", autoFocus: true, onClick: () => run(pending.body) }, "Confirm"), h("button", { type: "button", className: "kh-dv-btn", onClick: () => setPending(null) }, "Cancel"))
          ),
        done && h("div", { key: "d", className: "kh-dv-empty", role: "status" }, "Created: ", h("a", { className: "kh-dv-link", href: done, target: "_blank", rel: "noreferrer" }, done)),
      ]

      const g = data.github
      const githubSummary =
        g.state === "unavailable" ? ["Git isn't available", "bad"]
        : g.state === "not a repository" ? ["Not a git repository", ""]
        : [`${g.branch} · ${g.changed} changed · ${g.state === "no remote" ? "not on GitHub" : g.state === "remote, signed in" ? (g.pr ? `PR #${g.pr.number}` : "no pull request") : g.state === "remote, gh signed out" ? "GitHub signed out" : "on GitHub"}`, g.exposed?.length ? "bad" : g.state === "remote, signed in" ? "ok" : ""]
      const connSummary = data.connectionsError
        ? ["Couldn't check", "bad"]
        : [data.connections.map((c) => `${c.name} ${c.signedIn ? "✓" : c.installed ? "–" : "not installed"}`).join(" · "), data.connections.some((c) => c.signedIn) ? "ok" : ""]
      const sv = data.servers
      const serverSummary = sv.error ? ["Couldn't list", "bad"] : !sv.available ? ["Needs lsof", ""] : sv.list.length ? [`${sv.list.length} running · ${sv.list.flatMap((p) => p.ports.map((x) => `:${x}`)).join(" ")}`, "wait"] : ["None running", ""]
      const x = data.health
      const healthSummary = x.error ? ["Couldn't check", "bad"] : [`${x.check ? `Check: ${x.check}` : "No check confirmed"}${x.tracked.length || x.unignored.length ? " · secret files exposed" : ""}`, x.tracked.length || x.unignored.length ? "bad" : x.check ? "ok" : ""]
      const lsum = localSummary(local)

      const cards = []
      if (data.own) {
        const [ms, mt] = modelsSummary(data.own)
        const [os, ot] = orchestraSummary(data.own, standalone)
        cards.push(h(Card, { key: "models", title: "Models & API keys", glyph: ICON.key, summary: ms, tone: mt, onOpen: () => show("models", data.own.providers.some((p) => p.saved) ? "models" : "keys") }))
        cards.push(h(Card, { key: "orch", title: "Orchestration", glyph: ICON.layers, summary: os, tone: ot, onOpen: () => show("models", "orchestra") }))
      } else if (data.ownError) cards.push(h(Card, { key: "models", title: "Models & API keys", glyph: ICON.key, summary: data.ownError, tone: "bad", onOpen: () => show("models", "keys") }))
      if (lsum) cards.push(h(Card, { key: "local", title: "Local models", glyph: ICON.chip, summary: lsum[0], tone: lsum[1], onOpen: () => show("local") }))
      const project = [
        h(Card, { key: "gh", title: "GitHub", glyph: ICON.branch, summary: githubSummary[0], tone: githubSummary[1], onOpen: () => show("github") }),
        h(Card, { key: "conn", title: "Connections", glyph: ICON.plug, summary: connSummary[0], tone: connSummary[1], onOpen: () => show("connections") }),
        h(Card, { key: "srv", title: "Running servers", glyph: ICON.server, summary: serverSummary[0], tone: serverSummary[1], onOpen: () => show("servers") }),
        h(Card, { key: "hl", title: "Project health", glyph: ICON.pulse, summary: healthSummary[0], tone: healthSummary[1], onOpen: () => show("health") }),
      ]
      // Standalone, the models come first: nothing answers until one is set up
      const deck = standalone ? [...cards, ...project] : [project[0], ...cards, ...project.slice(1)]

      const close = () => (setOpen(null), setPending(null), setFailed(""))
      const DIALOGS = {
        models: () =>
          h(
            Dialog,
            { title: "Models & API keys", subtitle: standalone ? "Your own keys, models and orchestration. Everything runs from this computer." : "Your own keys and models, alone or in your orchestration, beside Kriya's.", onClose: close, top: notices, tabs: data.own && h(Tabs, { label: "Your models", tabs: MODEL_TABS, value: modelTab, onChange: setModelTab }) },
            data.own ? h(OwnModels, { own: data.own, run, busy, changed, standalone, tab: modelTab }) : h("p", { className: "kh-dv-note kh-dv-err", role: "alert" }, data.ownError)
          ),
        local: () => h(Dialog, { title: "Local models", subtitle: "Free models on this computer, through Ollama or LM Studio.", onClose: close, top: notices }, h(LocalModels, { local })),
        github: () => h(Dialog, { title: "GitHub", subtitle: data.folder, onClose: close, top: notices }, h(GitHub, { data, act, busy })),
        connections: () => h(Dialog, { title: "Connections", subtitle: "Each provider's own CLI login; Kriya never sees the token.", onClose: close, top: notices }, h(Connections, { data, act, busy, refresh: () => load(true) })),
        servers: () => h(Dialog, { title: "Running servers", subtitle: "Servers started in this folder.", onClose: close, top: notices }, h(Servers, { data, act, busy })),
        health: () => h(Dialog, { title: "Project health", subtitle: "How this project is checked, and whether secrets are safe from git.", onClose: close, top: notices }, h(Health, { data, act, busy })),
      }
      return h(
        "div",
        { className: "kh-dv" },
        !open && notices,
        h(GetStarted, { key: "gs", mode: data.mode, own: data.own }),
        h("div", { className: "kh-dv-deck" }, ...deck),
        open && DIALOGS[open]?.()
      )
    }

    // Another session is another page: nothing of the last one's stays, and a late answer for it lands nowhere
    const perSession = (Body) => (props) => h(Body, { ...props, key: props.sessionId ?? "" })

    const definition = {
      id: PLUGIN,
      kind: KIND,
      priority: "extension",
      title: () => "Developer",
      guide: [{ id: "developer", order: 6, title: () => "Developer", description: () => "GitHub, connections, running servers and project health", icon: () => icon(ICON.tab, 20) }],
    }

    const inject = ["slots", "sidebarRightTabs"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-cockpit: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-cockpit: type")
      ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, perSession(DeveloperBody))), "kriya-cockpit: body")
      // Settings → Models, where DSH's own section was (bundle/cordis.patch.yml turns that one off)
      ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: "models", order: 10, label: () => "Models" }, SettingsModels)), "kriya-cockpit: settings models")
    }

    return { apply, inject, DeveloperBody, definition, API, OwnModels, KeyLimit, modelsSummary, orchestraSummary, localSummary, MODEL_TABS }
  },
})
