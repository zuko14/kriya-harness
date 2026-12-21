// The Harness 3.0 interface consolidation, browser half (HX16; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/UX_SPEC.md §3, §7, §8, §11, §12). Three surfaces, each through the seams
// the Context and Side tabs use, all off unless KRIYA_STEER=on (the row is disabled):
// - a label beside the composer while the agent works: DSH's own busy-Enter already queues on Enter and
//   steers on Ctrl/⌘+Enter (HXS-2); this only says so;
// - the Plan tab (a Design plan's versions, a comment on any section or step, Send comments, Approve and
//   build) and the Findings tab (a Review or Security answer's findings checked by code, grouped by
//   severity, how many were dropped, Address per group);
// - the Kriya features page (left sidebar): every 3.0 switch, on/off/unavailable and why, who set it,
//   this week's activations, and the person's own toggle for the switches they may save (HXD-20).
// Every message goes through DSH's session API as the person's own prompt; nothing here approves anything.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-ux",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-ux"
    const PLAN = "@kriya-ai/harness-ux/plan"
    const FINDINGS = "@kriya-ai/harness-ux/findings"
    const PANEL_ID = "kriya-features"
    const API = { ux: "api/kriya.ux", features: "api/kriya.features" }
    const REFRESH_MS = 3000
    const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "")

    async function call(url, body) {
      const response = await fetch(url, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }

    const CSS = `
.kh-ux { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-ux-in { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.kh-ux-dim { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.kh-ux-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.kh-ux-ok { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-ux-btn { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.kh-ux-btn.primary { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); font-weight: 600; }
.kh-ux-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ux-btn:disabled { opacity: .55; cursor: default; }
.kh-ux-btn:focus-visible, .kh-ux-ver:focus-visible, .kh-ux-tg:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-ux-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-ux-ver { min-height: 44px; min-width: 44px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.kh-ux-ver[aria-pressed="true"] { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); font-weight: 600; }
.kh-ux-sec { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.kh-ux-sec h3 { margin: 0; font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 8px; justify-content: space-between; }
.kh-ux-body { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-ux-step { display: flex; gap: 6px; align-items: flex-start; justify-content: space-between; overflow-wrap: anywhere; }
.kh-ux-step span { padding-top: 12px; }
.kh-ux-ta { width: 100%; box-sizing: border-box; min-height: 64px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1, transparent); color: inherit; font: inherit; padding: 8px; resize: vertical; }
.kh-ux-ta:focus-visible { outline: 2px solid var(--dsw-alias-link); }
.kh-ux-sev { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--dsw-alias-label-primary); padding-left: 8px; border-left: 3px solid var(--dsw-alias-label-tertiary); }
.kh-ux-sev.critical, .kh-ux-sev.high { border-left-color: var(--dsw-alias-state-error-primary); }
.kh-ux-sev.medium { border-left-color: var(--dsw-alias-state-warn-label); }
.kh-ux-code { margin: 0; padding: 6px 8px; border-radius: 8px; background: var(--dsw-alias-bg-layer-1); font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 11.5px; white-space: pre; overflow: auto; max-height: 180px; }
.kh-ux-loc { font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; }
.kh-ux-steer { display: inline-flex; align-items: center; min-height: 32px; padding: 0 10px; border-radius: 999px; font-size: 12px; color: var(--dsw-alias-label-secondary); border: 1px dashed var(--dsw-alias-border-l2); white-space: nowrap; }
.kh-ux-steer kbd { font: inherit; font-weight: 600; color: var(--dsw-alias-label-primary); }
.kh-ft { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-ft-in { max-width: 960px; margin: 0 auto; padding: 20px 16px 40px; }
.kh-ft h1 { margin: 0 0 4px; font-size: 20px; }
.kh-ft-list { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.kh-ft-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 10px 12px; display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; align-items: center; min-width: 0; }
.kh-ft-card b { font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 13px; overflow-wrap: anywhere; }
.kh-ft-meta { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.kh-ft-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; background: var(--dsw-alias-label-tertiary); }
.kh-ft-dot.on { background: #16a34a; } .kh-ft-dot.unavailable { background: var(--dsw-alias-state-error-primary); }
.kh-ux-tg { min-height: 44px; min-width: 88px; border-radius: 22px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; cursor: pointer; padding: 0 12px; }
.kh-ux-tg[aria-checked="true"] { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); font-weight: 600; }
.kh-ft-how { font-size: 12px; color: var(--dsw-alias-label-secondary); text-align: right; }
.kh-ft-how code { overflow-wrap: anywhere; }
@media (max-width: 520px) { .kh-ft-card { grid-template-columns: 1fr; } .kh-ft-how { text-align: left; } }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    // Set once in apply: DSH's own session API and commands, as the person
    let HOST = null
    const makeHost = (ctx) => ({
      send: async (sessionId, text, running) => {
        const result = await ctx.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode: running ? "steer" : "queue", content: [{ type: "text", text }] })
        if (!result.ok) throw new Error(`${result.error.message} (${result.error.code})`)
      },
      mode: async (sessionId, mode) => {
        const result = await ctx.remote.commands.execute(sessionId, `/work ${mode}`, [])
        if (!result.ok) throw new Error(`${result.error.message} (${result.error.code})`)
      },
      start: async (workspaceId, text) => {
        const created = await ctx.remote.session.create({ workspaceId })
        if (!created.ok) throw new Error(`${created.error.message} (${created.error.code})`)
        const sent = await ctx.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId: created.value.sessionId, mode: "queue", content: [{ type: "text", text }] })
        if (!sent.ok) throw new Error(`${sent.error.message} (${sent.error.code})`)
        return created.value.sessionId
      },
    })

    // `light`: only whether the session runs (the steer hint), not the plans and findings
    function useUx(sessionId, visible, light = false) {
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
          const got = await call(`${API.ux}?${new URLSearchParams({ session: sessionId, ...(light && { only: "running" }) })}`)
          if (current.current !== asked) return
          setData(got)
          setError(null)
        } catch (e) {
          if (current.current === asked) setError(e.message)
        }
      }, [sessionId, light])
      useEffect(() => {
        if (!visible) return
        load()
        // A hidden browser tab doesn't poll
        const timer = setInterval(() => (typeof document !== "undefined" && document.hidden ? undefined : load()), REFRESH_MS)
        return () => clearInterval(timer)
      }, [load, visible])
      return { data, error, load }
    }

    /* ── Steer label (UX_SPEC §1 composer; AGENTS §8) ── */
    function SteerHint({ sessionId }) {
      const { data } = useUx(sessionId, true, true)
      if (!data?.running) return null
      return h("span", { className: "kh-ux-steer", role: "note", title: "While the agent works: Enter adds your message for its next turn; the steer shortcut gives it before its next step." }, h("kbd", null, "Enter"), "\u00a0queues ·\u00a0", h("kbd", null, MAC ? "⌘↵" : "Ctrl+Enter"), "\u00a0steers")
    }

    /* ── Plan tab (UX_SPEC §7) ── */
    function PlanBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const { data, error, load } = useUx(sessionId, tab?.visible !== false)
      const [pick, setPick] = useState(null)
      const [open, setOpen] = useState({})
      const [notes, setNotes] = useState({})
      const [busy, setBusy] = useState(false)
      const [status, setStatus] = useState(null)
      const [confirm, setConfirm] = useState(false)
      // Another session: no draft, pick or note of the last one carries over
      useEffect(() => {
        setPick(null)
        setOpen({})
        setNotes({})
        setStatus(null)
        setConfirm(false)
      }, [sessionId])
      if (!sessionId) return h("div", { className: "kh-ux" }, h("div", { className: "kh-ux-in kh-ux-dim" }, "Open a session to see its plan."))
      if (!data) return h("div", { className: "kh-ux" }, h("div", { className: "kh-ux-in" }, error ? h("p", { className: "kh-ux-err", role: "alert" }, error, " ", h("button", { className: "kh-ux-btn", onClick: load }, "Retry")) : h("p", { className: "kh-ux-dim" }, "Loading…")))
      if (!data.plans.length) return h("div", { className: "kh-ux" }, h("div", { className: "kh-ux-in" }, h("p", { className: "kh-ux-dim" }, "No plan yet. Pick the Design mode and describe the feature: its plan shows here, with a comment box on every section and step.")))
      const version = data.plans.find((p) => p.v === pick) ?? data.plans.at(-1)
      const comments = Object.entries(notes).filter(([, t]) => t.trim()).map(([id, text]) => ({ id, text }))
      const act = async (fn, done) => {
        setBusy(true)
        setStatus(null)
        try {
          await fn()
          setStatus({ ok: done })
        } catch (e) {
          setStatus({ error: e.message })
        }
        setBusy(false)
      }
      const sendComments = () =>
        act(async () => {
          const { message } = await call(API.ux, { action: "comments", session: sessionId, v: version.v, comments })
          await HOST.send(sessionId, message, data.running)
          setNotes({})
          setOpen({})
        }, "Sent to the agent. Its revised plan shows here as a new version.")
      const build = () =>
        act(async () => {
          const plan = await call(API.ux, { action: "approve", session: sessionId, v: version.v })
          await HOST.mode(sessionId, plan.mode)
          await HOST.send(sessionId, plan.message, data.running)
          setConfirm(false)
        }, "Building: the session is in the build mode now.")
      const modeLabel = data.modes.find((m) => m.id === version.approve.mode)?.label ?? version.approve.mode
      const commentButton = (id, label) => h("button", { type: "button", className: "kh-ux-btn", "aria-expanded": open[id] ? "true" : "false", "aria-label": `Comment on ${label}`, onClick: () => setOpen({ ...open, [id]: !open[id] }) }, notes[id]?.trim() ? "Edit comment" : "Comment")
      const box = (id, label) => open[id] && h("textarea", { className: "kh-ux-ta", "aria-label": `Your comment on ${label}`, value: notes[id] ?? "", maxLength: 1000, onChange: (e) => setNotes({ ...notes, [id]: e.target.value }) })
      return h(
        "div",
        { className: "kh-ux" },
        h(
          "div",
          { className: "kh-ux-in" },
          h("div", { className: "kh-ux-row", role: "group", "aria-label": "Plan versions" }, ...data.plans.map((p) => h("button", { key: p.v, type: "button", className: "kh-ux-ver", "aria-pressed": p.v === version.v ? "true" : "false", onClick: () => setPick(p.v) }, `v${p.v}`)), h("span", { className: "kh-ux-dim" }, new Date(version.t).toLocaleString())),
          ...version.sections.map((s) =>
            h(
              "section",
              { key: s.id, className: "kh-ux-sec", "aria-label": s.title },
              h("h3", null, s.title, commentButton(s.id, s.title)),
              box(s.id, s.title),
              s.body && h("div", { className: "kh-ux-body" }, s.body),
              ...s.steps.map((step) => h(React.Fragment, { key: step.id }, h("div", { className: "kh-ux-step" }, h("span", null, `• ${step.text}`), commentButton(step.id, `${s.title}, ${step.text.slice(0, 40)}`)), box(step.id, step.text.slice(0, 40)))),
            ),
          ),
          status?.error && h("p", { className: "kh-ux-err", role: "alert" }, status.error),
          status?.ok && h("p", { className: "kh-ux-ok", role: "status" }, status.ok),
          h(
            "div",
            { className: "kh-ux-row" },
            h("button", { type: "button", className: "kh-ux-btn", disabled: busy || !comments.length, onClick: sendComments }, comments.length ? `Send ${comments.length} comment${comments.length === 1 ? "" : "s"}` : "Send comments"),
            confirm ? null : h("button", { type: "button", className: "kh-ux-btn primary", disabled: busy || version.v !== data.plans.at(-1).v, title: version.v !== data.plans.at(-1).v ? "Only the latest version can be approved" : undefined, onClick: () => setConfirm(true) }, "Approve and build"),
          ),
          confirm &&
            h(
              "div",
              { className: "kh-ux-sec", role: "alertdialog", "aria-label": "Approve and build" },
              h("span", null, `This switches the session to ${modeLabel} and sends "${version.approve.message}"`),
              h("div", { className: "kh-ux-row" }, h("button", { type: "button", className: "kh-ux-btn primary", disabled: busy, onClick: build, autoFocus: true }, `Build in ${modeLabel}`), h("button", { type: "button", className: "kh-ux-btn", onClick: () => setConfirm(false) }, "Cancel")),
            ),
          h("p", { className: "kh-ux-dim" }, "Your comments are input to the agent, never proof that anything works."),
        ),
      )
    }

    /* ── Findings tab (UX_SPEC §8) ── */
    const SEVERITIES = ["critical", "high", "medium", "low"]
    function FindingsBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const { data, error, load } = useUx(sessionId, tab?.visible !== false)
      const [status, setStatus] = useState(null)
      useEffect(() => setStatus(null), [sessionId])
      if (!sessionId) return h("div", { className: "kh-ux" }, h("div", { className: "kh-ux-in kh-ux-dim" }, "Open a session to see its findings."))
      if (!data) return h("div", { className: "kh-ux" }, h("div", { className: "kh-ux-in" }, error ? h("p", { className: "kh-ux-err", role: "alert" }, error, " ", h("button", { className: "kh-ux-btn", onClick: load }, "Retry")) : h("p", { className: "kh-ux-dim" }, "Loading…")))
      const f = data.findings
      if (!f) return h("div", { className: "kh-ux" }, h("div", { className: "kh-ux-in" }, h("p", { className: "kh-ux-dim" }, "No findings yet. Use the Review or Security mode: each finding the agent reports is checked against a real file and line before it shows here.")))
      const address = async (group) => {
        setStatus(null)
        try {
          const { message, workspaceId } = await call(API.ux, { action: "address", session: sessionId, group })
          await HOST.start(workspaceId, message)
          setStatus({ ok: `Started a new session for the ${group} findings.` })
        } catch (e) {
          setStatus({ error: e.message })
        }
      }
      return h(
        "div",
        { className: "kh-ux" },
        h(
          "div",
          { className: "kh-ux-in" },
          h("p", { className: "kh-ux-dim", role: "status" }, `${f.findings.length} finding${f.findings.length === 1 ? "" : "s"} from ${f.mode === "security" ? "Security" : "Review"}`, f.dropped ? ` · ${f.dropped} dropped: the file or line doesn't exist` : ""),
          status?.error && h("p", { className: "kh-ux-err", role: "alert" }, status.error),
          status?.ok && h("p", { className: "kh-ux-ok", role: "status" }, status.ok),
          ...SEVERITIES.filter((s) => f.findings.some((x) => x.severity === s)).map((sev) =>
            h(
              "section",
              { key: sev, className: "kh-ux-sec", "aria-label": `${sev} findings` },
              h("h3", null, h("span", { className: `kh-ux-sev ${sev}` }, `${sev} · ${f.findings.filter((x) => x.severity === sev).length}`), h("button", { type: "button", className: "kh-ux-btn", onClick: () => address(sev) }, "Address")),
              ...f.findings
                .filter((x) => x.severity === sev)
                .map((x, i) => h("div", { key: i, className: "kh-ux-sec" }, h("span", { className: "kh-ux-loc" }, `${x.file}:${x.line}${x.class ? ` · ${x.class}` : ""}`), x.text && h("span", { className: "kh-ux-body" }, x.text), x.context && h("pre", { className: "kh-ux-code", tabIndex: 0, "aria-label": `Code at ${x.file}:${x.line}` }, x.context.text))),
            ),
          ),
        ),
      )
    }

    /* ── Kriya features page (UX_SPEC §11) ── */
    function FeaturesPage() {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const refresh = useCallback(() => call(API.features).then((d) => (setData(d), setError(null))).catch((e) => setError(e.message)), [])
      useEffect(() => {
        refresh()
      }, [refresh])
      const toggle = (row, on) =>
        call(API.features, { switch: row.switch, on })
          .then((r) => (setNote(`${row.switch} ${on ? "on" : "off"}. ${r.note}`), refresh()))
          .catch((e) => setError(e.message))
      if (!data) return h("div", { className: "kh-ft" }, h("div", { className: "kh-ft-in" }, h("h1", null, "Kriya features"), error ? h("p", { className: "kh-ux-err", role: "alert" }, error, " ", h("button", { className: "kh-ux-btn", onClick: refresh }, "Retry")) : h("p", { className: "kh-ux-dim" }, "Loading…")))
      return h(
        "div",
        { className: "kh-ft" },
        h(
          "div",
          { className: "kh-ft-in" },
          h("h1", null, "Kriya features"),
          h("p", { className: "kh-ux-dim" }, "Kriya Harness 3.0's features, all off unless you or Kriya turned them on. The same check as kriya doctor --features. You can turn on the ones marked below for this computer; the rest are a flag when you start Kriya."),
          error && h("p", { className: "kh-ux-err", role: "alert" }, error),
          note && h("p", { className: "kh-ux-ok", role: "status" }, note),
          h(
            "ul",
            { className: "kh-ft-list" },
            ...data.switches.map((row) => {
              const want = row.saved ?? row.state !== "off"
              return h(
                "li",
                { key: row.switch, className: "kh-ft-card" },
                h("span", null, h("span", { className: `kh-ft-dot ${row.state}`, "aria-hidden": true }), h("b", null, row.switch), h("span", { className: "kh-ux-dim" }, ` · ${row.state}`)),
                row.saveable
                  ? h("button", { type: "button", role: "switch", className: "kh-ux-tg", "aria-checked": want ? "true" : "false", "aria-label": `${row.switch} at the next start`, onClick: () => toggle(row, !want) }, want ? "On" : "Off")
                  : h("span", { className: "kh-ft-how" }, "Start with ", h("code", null, `--${row.switch}`)),
                h("span", { className: "kh-ft-meta" }, h("span", null, row.reason), h("span", null, `Set by: ${row.setBy}`), h("span", null, `This week: ${row.activations} activation${row.activations === 1 ? "" : "s"}`), row.saved !== null && row.saved !== (row.state !== "off") ? h("span", null, "Changes at the next start") : null),
              )
            }),
          ),
        ),
      )
    }

    function FeaturesIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Kriya features" }, h("path", { d: "M4 7h10M18 7h2M4 17h4M12 17h8" }), h("circle", { cx: 16, cy: 7, r: 2 }), h("circle", { cx: 10, cy: 17, r: 2 }))
    }
    const PlanIcon = ({ size = 20 }) => h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M7 4h10a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V6a2 2 0 0 1 2-2Z" }), h("path", { d: "M9 9h6M9 13h4" }))
    const FindingsIcon = ({ size = 20 }) => h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("circle", { cx: 11, cy: 11, r: 6 }), h("path", { d: "m20 20-4.5-4.5M11 8v3M11 14h.01" }))

    const tabs = [
      { id: PLAN, kind: "kriya-plan", title: () => "Plan", guide: [{ id: "plan", order: 16, title: () => "Plan", description: () => "A Design plan: comment, revise, approve and build", icon: PlanIcon }], body: PlanBody },
      { id: FINDINGS, kind: "kriya-findings", title: () => "Findings", guide: [{ id: "findings", order: 17, title: () => "Findings", description: () => "Review findings, checked against real lines", icon: FindingsIcon }], body: FindingsBody },
    ]

    const inject = ["slots", "sidebarRightTabs", "remote", "remote.session", "remote.commands"]

    function apply(ctx) {
      HOST = makeHost(ctx)
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-ux: styles")
      for (const { body, ...definition } of tabs) {
        ctx.effect(() => ctx.sidebarRightTabs.register({ ...definition, priority: "extension" }), `kriya-ux: ${definition.kind}`)
        ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: definition.id }, body)), `kriya-ux: ${definition.kind} body`)
      }
      ctx.slots.inject("conversation.input.left", () => ctx.slots.register({ name: "conversation.input.left", id: "kriya.steer-hint", order: 30, inject: (sessionId) => ({ sessionId }) }, SteerHint))
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, FeaturesPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 6.1, label: "Kriya features" }, FeaturesIcon))
    }

    return { apply, inject, PlanBody, FindingsBody, FeaturesPage, SteerHint, API }
  },
})
