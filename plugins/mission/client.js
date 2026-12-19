// Mission Control, browser half (Harness 3.0 HX9, UX_SPEC §6 and §12): a page (sidebar entry
// "Run board", disambiguated from Harness 2.0's "Missions") with one card per session across
// projects, a top bar ("Running 2 of 3", tokens, the
// governor's pace), an Attention strip (approvals and questions, oldest first), New task (project,
// mode, prompt: DSH's own session API creates the session in that project and sends the prompt;
// past the cap it is queued and started here when a slot frees), and settings (how many run at
// once; OS notifications, off until the person turns them on for this computer). Notifications: a
// badge on the Run board entry and the tab title count, always; an OS notification per new item only
// with the person's opt-in, and never with code, file contents or project names.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-mission",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-mission"
    const PANEL_ID = "kriya-mission"
    const LABEL = "Run board"
    const API = "api/kriya.mission"
    const REFRESH_MS = 3000
    const NOTIFY_KEY = "kriya.mission.notify"

    const CSS = `
.kh-mc { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-mc-in { max-width: 1100px; margin: 0 auto; padding: 20px 16px 40px; }
.kh-mc-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 16px; margin-bottom: 14px; }
.kh-mc-top h1 { margin: 0; font-size: 20px; }
.kh-mc-dim { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.kh-mc-att { border: 1px solid var(--dsw-alias-state-warning-primary, #d97706); border-radius: 12px; padding: 10px 12px; margin-bottom: 14px; }
.kh-mc-att h2, .kh-mc-h2 { margin: 0 0 8px; font-size: 13px; font-weight: 600; }
.kh-mc-att li { min-height: 32px; display: flex; align-items: center; gap: 8px; }
.kh-mc-form { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 12px; margin-bottom: 16px; box-sizing: border-box; }
.kh-mc-form textarea { grid-column: 1 / -1; min-height: 72px; resize: vertical; }
.kh-mc-form .kh-mc-row { grid-column: 1 / -1; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.kh-mc-ctl { min-height: 44px; min-width: 0; box-sizing: border-box; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; }
.kh-mc-form .kh-mc-ctl { width: 100%; }
.kh-mc-btn { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid currentColor; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-mc-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-mc-ctl:focus-visible, .kh-mc-btn:focus-visible, .kh-mc-tog input:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-mc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.kh-mc-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kh-mc-card b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-mc-st { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
.kh-mc-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
.kh-mc-dot.running { background: #3b82f6; } .kh-mc-dot.verified { background: #16a34a; } .kh-mc-dot.failed { background: var(--dsw-alias-state-error-primary); } .kh-mc-dot.wait { background: #d97706; }
.kh-mc-set { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; margin-top: 18px; }
.kh-mc-tog { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; cursor: pointer; }
.kh-mc-tog input { width: 18px; height: 18px; }
.kh-mc-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; grid-column: 1 / -1; }
.kh-mc-note { grid-column: 1 / -1; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.kh-mc-badge { position: absolute; top: -4px; right: -6px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #d97706; color: #fff; font-size: 10px; line-height: 16px; text-align: center; font-weight: 700; }
@media (max-width: 600px) { .kh-mc-form { grid-template-columns: 1fr; } .kh-mc-grid { grid-template-columns: 1fr; } }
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

    // Shared across the page, the entry badge and the title count: one poll for all
    const listeners = new Set()
    let latest = null
    let timer = null
    let host = null
    let seenAttention = 0
    let starting = false
    const baseTitle = () => document.title.replace(/^\(\d+\) /, "")
    async function poll() {
      try {
        latest = await call()
      } catch {
        latest = latest && { ...latest, stale: true }
      }
      const n = latest?.summary?.attention ?? 0
      if (typeof document !== "undefined") document.title = n ? `(${n}) ${baseTitle()}` : baseTitle()
      // An OS notification per new item, only with the person's opt-in on this computer; no content
      if (n > seenAttention && localStorage.getItem(NOTIFY_KEY) === "on" && typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          new Notification("Kriya Harness", { body: `${n - seenAttention} item${n - seenAttention === 1 ? "" : "s"} waiting for you.`, tag: "kriya-mission" })
        } catch {}
      }
      seenAttention = n
      // A queued task whose turn has come starts from here, once (claimed on the host first)
      if (latest?.next && !starting && host) {
        starting = true
        try {
          const claimed = await call({ action: "claim", id: latest.next.id })
          if (claimed.start) await startTask(claimed.start)
        } catch {}
        starting = false
      }
      for (const fn of listeners) fn(latest)
    }
    function subscribe(fn) {
      listeners.add(fn)
      if (!timer) {
        poll()
        timer = setInterval(poll, REFRESH_MS)
      }
      return () => {
        listeners.delete(fn)
        if (!listeners.size && timer) {
          clearInterval(timer)
          timer = null
        }
      }
    }
    const useBoard = () => {
      const [data, setData] = useState(latest)
      useEffect(() => subscribe(setData), [])
      return data
    }

    /** DSH's own session API: a session in that project, its mode, then the prompt as the person's message */
    async function startTask(task) {
      const created = await host.remote.session.create({ workspaceId: task.workspaceId })
      if (!created.ok) throw new Error(`${created.error.message} (${created.error.code})`)
      const sessionId = created.value.sessionId
      if (task.mode && task.mode !== "auto") await host.remote.commands.execute(sessionId, `/work ${task.mode}`, [])
      const sent = await host.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: task.prompt }] })
      if (!sent.ok) throw new Error(`${sent.error.message} (${sent.error.code})`)
      return sessionId
    }

    const dot = (s) => (s === "running" ? "running" : s === "verified" ? "verified" : s === "failed" ? "failed" : s.startsWith("waiting") ? "wait" : "")
    const secs = (ms) => (ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m` : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.round(ms / 1000)}s`)
    const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n ?? 0))

    function MissionPage() {
      const data = useBoard()
      const [form, setForm] = useState({ workspaceId: "", mode: "auto", prompt: "" })
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [notify, setNotify] = useState(() => localStorage.getItem(NOTIFY_KEY) === "on")
      useEffect(() => {
        if (!form.workspaceId && data?.projects?.length) setForm((f) => ({ ...f, workspaceId: data.projects[0].id }))
      }, [data, form.workspaceId])
      const submit = useCallback(async (e) => {
        e.preventDefault()
        setError(null)
        setNote(null)
        try {
          const answer = await call({ action: "task", ...form })
          if (answer.start) {
            await startTask(answer.start)
            setNote("Started.")
          } else setNote(answer.note)
          setForm((f) => ({ ...f, prompt: "" }))
          poll()
        } catch (err) {
          setError(err.message)
        }
      }, [form])
      const toggleNotify = async (on) => {
        if (on && typeof Notification !== "undefined" && Notification.permission !== "granted") {
          const permission = await Notification.requestPermission()
          if (permission !== "granted") return setError("Notifications are blocked for this page in your browser.")
        }
        localStorage.setItem(NOTIFY_KEY, on ? "on" : "off")
        setNotify(on)
        call({ action: "settings", notifications: on }).catch(() => {})
      }
      if (!data) return h("div", { className: "kh-mc" }, h("div", { className: "kh-mc-in" }, h("h1", null, LABEL), h("p", { className: "kh-mc-dim" }, "Loading…")))
      const s = data.summary
      return h(
        "div",
        { className: "kh-mc" },
        h(
          "div",
          { className: "kh-mc-in" },
          h("div", { className: "kh-mc-top" }, h("h1", null, LABEL), h("span", null, s.text), h("span", { className: "kh-mc-dim" }, `${fmt(s.tokens)} tokens in these sessions`), h("span", { className: "kh-mc-dim" }, s.pacing), data.queue.length ? h("span", { className: "kh-mc-dim" }, `${data.queue.length} queued`) : null),
          data.attention.length > 0 &&
            h("section", { className: "kh-mc-att", "aria-label": "Waiting for you" }, h("h2", null, `Waiting for you · ${data.attention.length}`), h("ul", { style: { listStyle: "none", margin: 0, padding: 0 } }, ...data.attention.map((a) => h("li", { key: a.session }, h("span", { className: "kh-mc-dot wait" }), h("span", null, `${a.project ?? "A session"}: ${a.kind === "approval" ? "an approval" : "a question"}`), h("span", { className: "kh-mc-dim" }, "Open the session from the sidebar to answer."))))),
          h(
            "form",
            { className: "kh-mc-form", onSubmit: submit, "aria-label": "New task" },
            h("h2", { className: "kh-mc-h2", style: { gridColumn: "1 / -1" } }, "New task"),
            h("select", { className: "kh-mc-ctl", "aria-label": "Project", value: form.workspaceId, onChange: (e) => setForm({ ...form, workspaceId: e.target.value }) }, ...(data.projects.length ? data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title)) : [h("option", { key: "none", value: "" }, "No projects yet: open a folder first")])),
            h("select", { className: "kh-mc-ctl", "aria-label": "Mode", value: form.mode, onChange: (e) => setForm({ ...form, mode: e.target.value }) }, h("option", { value: "auto" }, "Mode: Auto"), ...data.modes.map((m) => h("option", { key: m, value: m }, `Mode: ${m}`))),
            h("textarea", { className: "kh-mc-ctl", "aria-label": "Task", placeholder: "What should Kriya do in this project?", value: form.prompt, onChange: (e) => setForm({ ...form, prompt: e.target.value }) }),
            error && h("div", { className: "kh-mc-err", role: "alert" }, error),
            note && h("div", { className: "kh-mc-note", role: "status" }, note),
            h("div", { className: "kh-mc-row" }, h("button", { type: "submit", className: "kh-mc-btn" }, "Start"), h("span", { className: "kh-mc-dim" }, s.running >= s.max ? "Queued: starts when one finishes." : `${s.max - s.running} slot${s.max - s.running === 1 ? "" : "s"} free`)),
          ),
          h("h2", { className: "kh-mc-h2" }, `Sessions · ${data.cards.length}`),
          data.cards.length
            ? h(
                "div",
                { className: "kh-mc-grid" },
                ...data.cards
                  .slice()
                  .sort((a, b) => (b.state === "running") - (a.state === "running") || a.elapsed - b.elapsed)
                  .map((c) => h("article", { key: c.session, className: "kh-mc-card", "aria-label": `${c.project}: ${c.state}` }, h("b", { title: c.project }, c.project), h("span", { className: "kh-mc-st" }, h("span", { className: `kh-mc-dot ${dot(c.state)}` }), c.state, c.verdict ? h("span", { className: "kh-mc-dim" }, ` · check ${c.verdict}`) : null), h("span", { className: "kh-mc-dim" }, [c.mode && `mode ${c.mode}`, c.model, secs(c.elapsed), `${fmt(c.tokens)} tokens (est.)`].filter(Boolean).join(" · ")), c.last && h("span", { className: "kh-mc-dim" }, `last: ${c.last}`))),
              )
            : h("p", { className: "kh-mc-dim" }, "No sessions yet. Start one above, or from any project."),
          // Insights (HX13): outcome counts from run records, by code
          data.insights?.length ? h("section", { "aria-label": "Insights", style: { marginTop: 16 } }, h("h2", { className: "kh-mc-h2" }, "Insights"), h("div", { className: "kh-mc-grid" }, ...data.insights.map((i) => h("article", { key: `${i.mode}-${i.model}`, className: "kh-mc-card" }, h("b", null, `${i.mode} · ${i.model}`), h("span", null, `${i.delivered} of ${i.runs} delivered`), h("span", { className: "kh-mc-dim" }, `about ${Math.max(1, Math.round(i.minutes))} min each`))))) : null,
          h(
            "div",
            { className: "kh-mc-set" },
            h("label", { className: "kh-mc-tog" }, "Run at most ", h("select", { className: "kh-mc-ctl", value: data.settings.maxSessions, onChange: (e) => call({ action: "settings", maxSessions: Number(e.target.value) }).then(poll).catch((err) => setError(err.message)) }, ...[1, 2, 3, 4, 5, 6].map((n) => h("option", { key: n, value: n }, String(n)))), " at once"),
            h("label", { className: "kh-mc-tog" }, h("input", { type: "checkbox", checked: notify, onChange: (e) => toggleNotify(e.target.checked) }), "Notify me on this computer (no content)"),
          ),
        ),
      )
    }

    function MissionIcon({ size = 20 }) {
      const data = useBoard()
      const n = data?.summary?.attention ?? 0
      return h(
        "span",
        { style: { position: "relative", display: "inline-flex" }, "aria-label": n ? `${LABEL}, ${n} waiting` : LABEL },
        h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("rect", { x: 3, y: 4, width: 7, height: 7, rx: 1.5 }), h("rect", { x: 14, y: 4, width: 7, height: 7, rx: 1.5 }), h("rect", { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }), h("rect", { x: 14, y: 14, width: 7, height: 7, rx: 1.5 })),
        n ? h("span", { className: "kh-mc-badge" }, String(Math.min(n, 99))) : null,
      )
    }

    const inject = ["slots", "remote", "remote.session", "remote.commands"]

    function apply(ctx) {
      host = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-mission: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, MissionPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.6, label: LABEL }, MissionIcon))
      // The title count and notifications work while the page is closed too
      if (typeof document !== "undefined") ctx.effect(() => subscribe(() => {}), "kriya-mission: poll")
    }

    return { apply, inject, MissionPage, MissionIcon, API, PANEL_ID, LABEL }
  },
})
