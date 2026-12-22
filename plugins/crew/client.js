// Crew, browser half (Kriya-Tavi docs/kriya-harness/crew/CREW.md): a "Crew"
// row in the sidebar's panel list and its page in the main slot. Two views of
// the same records: Story (what each role is doing, in words) and Under the
// hood (the cartridge, tier, command and files the loop really used). Every
// figure comes from index.js, which reads the loop's ledger only; colour is
// never the only signal; every target is 44 px. Brand tokens only.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-crew",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-crew"
    const PANEL_ID = "kriya-crew"
    const API = { board: "api/kriya.crew", pin: "api/kriya.crew.pin" }
    const POLL_MS = 3000
    const VIEW_KEY = "kriya-crew-view"

    const CSS = `
.kh-cw { height: 100%; overflow: auto; box-sizing: border-box; padding: clamp(20px, 4vw, 40px) clamp(16px, 4vw, 48px) 56px; color: var(--dsw-alias-label-primary); font-size: 14px; }
.kh-cw-in { max-width: 1180px; margin: 0 auto; }
.kh-cw * { box-sizing: border-box; }
.kh-cw-head { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: flex-end; justify-content: space-between; margin-bottom: 22px; }
.kh-cw-title { margin: 0 0 8px; font-family: var(--dsw-font-family-brand); font-size: 30px; line-height: 36px; font-weight: 420; font-variation-settings: "opsz" 72, "SOFT" 80; letter-spacing: -0.016em; text-wrap: balance; }
.kh-cw-sub { margin: 0; max-width: 62ch; color: var(--dsw-alias-label-secondary); line-height: 1.55; text-wrap: pretty; }
.kh-cw-seg { display: inline-flex; padding: 3px; border-radius: 14px; background: var(--kh-chip, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l3)); }
.kh-cw-seg button { min-height: 44px; min-width: 44px; padding: 0 16px; border: 0; border-radius: 11px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-weight: 500; cursor: pointer; transition: background-color .16s ease-out, color .16s ease-out; }
.kh-cw-seg button[aria-pressed="true"] { background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); box-shadow: 0 1px 2px rgb(0 0 0 / .18), inset 0 0 0 1px var(--dsw-alias-border-l3); }
.kh-cw button:focus-visible, .kh-cw select:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-cw-h2 { margin: 32px 0 12px; font-size: 13px; line-height: 20px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.kh-cw-team { display: grid; grid-template-columns: repeat(auto-fill, minmax(208px, 1fr)); gap: 10px; }
.kh-cw-role { position: relative; min-width: 0; display: grid; grid-template-columns: 40px 1fr; gap: 4px 12px; align-items: start; padding: 12px 14px; border-radius: 16px; background: var(--kh-chip, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l3)); overflow: hidden; }
.kh-cw-role[data-working="true"] { box-shadow: inset 0 0 0 1.5px hsl(var(--kh-h) 70% 56%); }
.kh-cw-role[data-working="true"]::after { content: ""; position: absolute; inset: 0 0 auto 0; height: 2px; background: linear-gradient(90deg, transparent, hsl(var(--kh-h) 80% 60%), transparent); background-size: 50% 100%; background-repeat: no-repeat; animation: kh-cw-sweep 1.6s ease-in-out infinite; }
@keyframes kh-cw-sweep { from { background-position: -50% 0; } to { background-position: 150% 0; } }
.kh-cw-mark { grid-row: span 2; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 13px; font-weight: 700; letter-spacing: .02em; color: hsl(var(--kh-h) 85% 26%); background: hsl(var(--kh-h) 70% 55% / .14); box-shadow: inset 0 0 0 1px hsl(var(--kh-h) 70% 55% / .35); }
[data-ds-dark-theme] .kh-cw-mark { color: hsl(var(--kh-h) 80% 74%); }
.kh-cw-mark[data-small="true"] { width: 28px; height: 28px; border-radius: 9px; font-size: 11px; grid-row: auto; flex: none; }
.kh-cw-mark[data-predicted="true"] { background: transparent; box-shadow: inset 0 0 0 1.5px hsl(var(--kh-h) 70% 55% / .55); border: 0; outline: 1.5px dashed hsl(var(--kh-h) 70% 55% / .55); outline-offset: -1.5px; }
.kh-cw-rname { font-weight: 600; line-height: 1.3; }
.kh-cw-rline { color: var(--dsw-alias-label-secondary); font-size: 12.5px; line-height: 1.4; }
.kh-cw-rfoot { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.kh-cw-pill { font-variant-numeric: tabular-nums; display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 2px 9px; border-radius: 11px; font-size: 11.5px; line-height: 1.35; color: var(--dsw-alias-label-secondary); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); max-width: 100%; overflow-wrap: anywhere; }
.kh-cw-pill[data-tone="live"] { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); box-shadow: inset 0 0 0 1px var(--dsw-alias-state-warn-primary); }
.kh-cw-pill[data-tone="ok"] { color: var(--dsw-alias-link); box-shadow: inset 0 0 0 1px var(--dsw-alias-link); }
.kh-cw-pill[data-tone="bad"] { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); box-shadow: inset 0 0 0 1px var(--dsw-alias-state-error-primary); }
.kh-cw-mono { font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12px; font-variant-numeric: tabular-nums; }
.kh-cw-card { margin-bottom: 16px; padding: 18px 20px 20px; border-radius: 20px; background: var(--kh-chip, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l3)); }
.kh-cw-ph { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.kh-cw-pname { font-size: 17px; font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.kh-cw-goal { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); line-height: 1.45; }
.kh-cw-lead { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.kh-cw-lead select { min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 12px; border: 0; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.kh-cw-meter { position: relative; height: 6px; margin: 14px 0 4px; border-radius: 999px; background: var(--dsw-alias-border-l2); overflow: hidden; }
.kh-cw-meter > span { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--dsw-alias-link); transition: width .3s ease-out; }
.kh-cw-flow { list-style: none; margin: 14px 0 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(232px, 1fr)); gap: 10px; counter-reset: none; }
.kh-cw-step { position: relative; display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: 14px; background: var(--dsw-alias-bg-layer-2, transparent); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); min-width: 0; }
.kh-cw-step[data-state="working"] { box-shadow: inset 0 0 0 1.5px var(--dsw-alias-state-warn-primary); }
.kh-cw-step[data-state="passed"] { box-shadow: inset 0 0 0 1px var(--dsw-alias-link); }
.kh-cw-step[data-state="failed"], .kh-cw-step[data-state="blocked"] { box-shadow: inset 0 0 0 1px var(--dsw-alias-state-error-primary); }
.kh-cw-srow { display: flex; gap: 10px; align-items: center; min-width: 0; }
.kh-cw-stitle { font-weight: 550; line-height: 1.35; min-width: 0; overflow-wrap: anywhere; }
.kh-cw-sn { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.kh-cw-who { color: var(--dsw-alias-label-secondary); font-size: 12.5px; line-height: 1.4; }
.kh-cw-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.kh-cw-hood { display: grid; grid-template-columns: 6.5em 1fr; gap: 3px 8px; padding-top: 8px; border-top: 1px dashed var(--dsw-alias-border-l2); font-size: 12px; color: var(--dsw-alias-label-secondary); }
.kh-cw-hood > :nth-child(odd) { color: var(--dsw-alias-label-secondary); font-weight: 500; }
.kh-cw-hood > * { min-width: 0; overflow-wrap: anywhere; }
.kh-cw-note { color: var(--dsw-alias-label-secondary); line-height: 1.55; text-wrap: pretty; }
.kh-cw-error { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-cw-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 10px; color: var(--dsw-alias-label-secondary); font-size: 12.5px; font-variant-numeric: tabular-nums; }
@media (max-width: 767px) {
  .kh-cw { padding: 20px 16px; }
  .kh-cw-title { font-size: 26px; line-height: 32px; }
  .kh-cw-team { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kh-cw-rname { overflow-wrap: anywhere; }
  .kh-cw-role { grid-template-columns: 1fr; padding: 10px; }
  .kh-cw-role .kh-cw-mark { grid-row: auto; }
  .kh-cw-rline { display: none; }
  .kh-cw-flow { grid-template-columns: minmax(0, 1fr); }
  .kh-cw-lead { width: 100%; }
  .kh-cw-lead select { flex: 1; }
}
@media (prefers-reduced-motion: reduce) { .kh-cw-role[data-working="true"]::after { animation: none; } .kh-cw-meter > span, .kh-cw-seg button { transition: none; } }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    /* ─────────────────────────────── data ─────────────────────────────── */

    const message = (e) => (e?.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : String(e?.message ?? e))
    async function getJson(url, init) {
      const response = await fetch(url, { credentials: "same-origin", ...init })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
      return body
    }
    const post = (url, body) => getJson(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

    function usePoll(url, ms) {
      const [state, setState] = useState({ data: null, error: null })
      const reload = useCallback(() => getJson(url).then((data) => setState({ data, error: null }), (e) => setState((s) => ({ data: s.data, error: message(e) }))), [url])
      useEffect(() => {
        reload()
        const timer = setInterval(() => (typeof document === "undefined" || !document.hidden) && reload(), ms)
        return () => clearInterval(timer)
      }, [reload, ms])
      return { ...state, reload }
    }

    // The view is a per-viewer convenience: the page works without storage
    const readView = () => {
      try {
        return globalThis.localStorage?.getItem(VIEW_KEY) === "hood" ? "hood" : "story"
      } catch {
        return "story"
      }
    }
    const saveView = (v) => {
      try {
        globalThis.localStorage?.setItem(VIEW_KEY, v)
      } catch {
        // Private window: the choice lasts this visit
      }
    }

    /* ─────────────────────────────── words ─────────────────────────────── */

    const STATE = {
      working: { glyph: "◐", word: "working", tone: "live" },
      passed: { glyph: "✓", word: "passed its checks", tone: "ok" },
      failed: { glyph: "×", word: "failed a check", tone: "bad" },
      blocked: { glyph: "■", word: "blocked: needs you", tone: "bad" },
      waiting: { glyph: "○", word: "waiting", tone: "" },
    }
    const STORY = {
      working: (r) => `${r} is building this now.`,
      passed: (r) => `${r} built it and every check passed.`,
      failed: (r) => `${r} tried; a check failed, so it tries again.`,
      blocked: (r) => `${r} stopped after its attempts. Open the session to decide.`,
      waiting: (r) => `${r} takes this when its turn comes.`,
    }

    const hueOf = (role) => ({ "--kh-h": String(role?.hue ?? 220) })

    function Mark({ role, small = false, predicted = false }) {
      const label = role ? `${role.label}${predicted ? " (likely)" : ""}` : "No role"
      return h("span", { className: "kh-cw-mark", "data-small": small, "data-predicted": predicted, style: hueOf(role), role: "img", "aria-label": label, title: label }, role ? role.mark : "··")
    }

    function Pill({ tone = "", children }) {
      return h("span", { className: "kh-cw-pill", "data-tone": tone }, children)
    }

    /* ─────────────────────────────── parts ─────────────────────────────── */

    function RoleTile({ r }) {
      const status = r.working ? h(Pill, { tone: "live" }, `◐ working on ${r.working}`) : r.passed ? h(Pill, { tone: "ok" }, `✓ ${r.passed} step${r.passed === 1 ? "" : "s"} passed`) : h(Pill, null, "ready")
      return h(
        "li",
        { className: "kh-cw-role", "data-working": r.working > 0, style: hueOf(r) },
        h(Mark, { role: r }),
        h("div", { className: "kh-cw-rname" }, r.label),
        h("div", { className: "kh-cw-rline" }, r.line),
        h("div", { className: "kh-cw-rfoot" }, status, ...r.gates.slice(0, 2).map((g) => h(Pill, { key: g.id }, g.words)))
      )
    }

    function Step({ s, roles, hood }) {
      const role = roles.get(s.role)
      const st = STATE[s.state] ?? STATE.waiting
      const who = role ? role.label : "The agent"
      return h(
        "li",
        { className: "kh-cw-step", "data-state": s.state },
        h(
          "div",
          { className: "kh-cw-srow" },
          h(Mark, { role, small: true, predicted: s.predicted }),
          h("div", { style: { minWidth: 0 } }, h("div", { className: "kh-cw-sn" }, `Step ${s.n}`), h("div", { className: "kh-cw-stitle" }, s.title))
        ),
        h("div", { className: "kh-cw-chips" }, h(Pill, { tone: st.tone }, `${st.glyph} ${st.word}`), s.attempts > 0 && h(Pill, null, `attempt ${s.attempts}`)),
        hood
          ? h(
              "div",
              { className: "kh-cw-hood" },
              h("span", null, "Role"),
              h("span", null, role ? `${role.label}${s.predicted ? " (predicted)" : ""}` : "none"),
              h("span", null, "Cartridge"),
              h("span", { className: "kh-cw-mono" }, s.detail.cartridge ?? "not built yet"),
              h("span", null, "Model level"),
              h("span", null, s.detail.tier ?? "–"),
              h("span", null, "Check"),
              h("span", { className: "kh-cw-mono" }, s.detail.command ?? "–"),
              h("span", null, "Done when"),
              h("span", null, s.doneWhen || "–"),
              s.detail.files.length > 0 && h("span", null, "Files"),
              s.detail.files.length > 0 && h("span", { className: "kh-cw-mono" }, s.detail.files.join(", "))
            )
          : h("div", { className: "kh-cw-who" }, STORY[s.state]?.(who) ?? ""),
        s.gates.length > 0 && h("div", { className: "kh-cw-chips", "aria-label": "Checks" }, ...s.gates.map((g) => h(Pill, { key: g.id, tone: g.state === "passed" ? "ok" : g.state === "failed" ? "bad" : g.state === "running" ? "live" : "" }, g.text)))
      )
    }

    function Project({ p, roles, pinnable, hood, onPin, busy }) {
      const lane = p.lane
      const pct = lane && lane.of ? Math.round((lane.done / lane.of) * 100) : 0
      const leadId = `kh-cw-lead-${p.root.replace(/[^A-Za-z0-9]/g, "-")}`
      return h(
        "article",
        { className: "kh-cw-card", "aria-label": p.project },
        h(
          "div",
          { className: "kh-cw-ph" },
          h("div", { style: { minWidth: 0 } }, h("div", { className: "kh-cw-pname", title: p.root }, p.project), lane?.goal && h("p", { className: "kh-cw-goal" }, lane.goal)),
          h(
            "div",
            { className: "kh-cw-lead" },
            h("label", { htmlFor: leadId }, "Lead"),
            h(
              "select",
              { id: leadId, value: p.pin ?? "", disabled: busy || !p.exists, onChange: (e) => onPin(p.root, e.target.value || null) },
              h("option", { value: "" }, "Picked per step"),
              ...pinnable.map((id) => h("option", { key: id, value: id }, roles.get(id)?.label ?? id))
            )
          )
        ),
        lane
          ? [
              h("div", { key: "m", className: "kh-cw-meter", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": lane.of, "aria-valuenow": lane.done, "aria-label": `${lane.done} of ${lane.of} steps passed` }, h("span", { style: { width: `${pct}%` } })),
              h("div", { key: "c", className: "kh-cw-legend" }, h("span", null, `${lane.done} of ${lane.of} steps passed`), lane.running ? h("span", null, "◐ running now") : h("span", null, "idle"), p.sessions > 1 && h("span", null, `${p.sessions} sessions`)),
              h("ol", { key: "f", className: "kh-cw-flow" }, ...lane.steps.map((s) => h(Step, { key: s.n, s, roles, hood }))),
            ]
          : h("p", { className: "kh-cw-note" }, "No plan yet in this project. Ask for something with steps and the crew appears here."),
        !p.exists && h("p", { className: "kh-cw-note" }, "This folder isn't on this computer any more.")
      )
    }

    /* ─────────────────────────────── page ─────────────────────────────── */

    function CrewPage() {
      const poll = usePoll(API.board, POLL_MS)
      const [view, setView] = useState(readView)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const choose = (v) => {
        setView(v)
        saveView(v)
      }
      const onPin = (root, role) => {
        setBusy(true)
        setError(null)
        post(API.pin, { root, role })
          .then(() => poll.reload(), (e) => setError(message(e)))
          .finally(() => setBusy(false))
      }
      const head = h(
        "div",
        { className: "kh-cw-head" },
        h(
          "div",
          null,
          h("h1", { className: "kh-cw-title" }, "Crew"),
          h("p", { className: "kh-cw-sub" }, "Sixteen specialists, one per discipline. Kriya Harness picks the right one for every step, and each is held to its discipline's checks. Pin a lead to a project to choose it yourself.")
        ),
        h(
          "div",
          { className: "kh-cw-seg", role: "group", "aria-label": "View" },
          h("button", { type: "button", "aria-pressed": view === "story", onClick: () => choose("story") }, "Story"),
          h("button", { type: "button", "aria-pressed": view === "hood", onClick: () => choose("hood") }, "Under the hood")
        )
      )
      if (poll.error && !poll.data) return h("div", { className: "kh-cw" }, h("div", { className: "kh-cw-in" }, head, h("p", { className: "kh-cw-error", role: "alert" }, poll.error)))
      if (!poll.data) return h("div", { className: "kh-cw" }, h("div", { className: "kh-cw-in" }, head, h("p", { className: "kh-cw-note" }, "Loading…")))
      const d = poll.data
      const roles = new Map(d.roles.map((r) => [r.role, r]))
      return h(
        "div",
        { className: "kh-cw" },
        h(
          "div",
          { className: "kh-cw-in" },
        head,
        error && h("p", { className: "kh-cw-error", role: "alert" }, error),
        // What is happening first, then who can do it
        h("h2", { className: "kh-cw-h2" }, "Projects"),
        d.projects.length
          ? d.projects.map((p) => h(Project, { key: p.root, p, roles, pinnable: d.pinnable, hood: view === "hood", onPin, busy }))
          : h("p", { className: "kh-cw-note" }, "Nothing yet. Open a folder, ask for a piece of work, and each step shows here with the specialist doing it."),
        h("div", { className: "kh-cw-legend" }, h("span", null, "A dashed badge: the role the next step would likely get."), h("span", null, "Checks come from real runs, never from the model's words.")),
        h("h2", { className: "kh-cw-h2" }, "The team"),
        h("ul", { className: "kh-cw-team", style: { listStyle: "none", margin: 0, padding: 0 } }, ...d.roles.map((r) => h(RoleTile, { key: r.role, r })))
        )
      )
    }

    const CrewIcon = ({ size = 20 }) =>
      h(
        "svg",
        { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("circle", { cx: 9, cy: 8, r: 3 }),
        h("circle", { cx: 17, cy: 9.5, r: 2.3 }),
        h("path", { d: "M3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8" }),
        h("path", { d: "M15 14.6c.6-.2 1.3-.3 2-.3 2.2 0 3.8 1.4 4.3 3.7" })
      )

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-crew: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, CrewPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.5, label: "Crew" }, CrewIcon))
    }

    return { apply, inject, CrewPage, RoleTile, Step, Project, STATE, STORY, API, CSS }
  },
})
