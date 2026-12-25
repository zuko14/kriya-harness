// Run board, browser half (Harness 3.0 HX9, UX_SPEC §6, §12; kept distinct from the milestone "Missions"
// page): a page (sidebar entry with a badge) of every session across open projects. What needs the person
// comes first (approvals and questions, oldest first, then failed checks), then what runs; a click opens
// the session. New tasks go through DSH's session API (a session in the chosen project, its mode, then the
// prompt) when a slot is free, else they queue; one that can't start stays there with its reason. The
// waiting count shows in the page title; OS notifications only when the person turned them on here, and
// never with content. Shared page styles: plugins/brand (`.kh-page`).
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
    // A hidden tab still counts what waits and starts queued tasks, at a fifth of the pace
    const HIDDEN_EVERY = 5
    const NOTIFY_KEY = "kriya.mission.notify"

    const CSS = `
.kh-rb-card { position: relative; gap: 6px; }
.kh-rb-card:hover { background: var(--kh-chip-hover, var(--dsw-alias-bg-layer-2)); }
/* The whole card opens its session; the button's name is the session's */
.kh-rb-open { all: unset; cursor: pointer; font-size: 14px; line-height: 20px; font-weight: 560; letter-spacing: -0.01em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-rb-open::after { content: ""; position: absolute; inset: 0; border-radius: 16px; }
.kh-page button.kh-rb-open:focus-visible { outline: none; }
.kh-page .kh-rb-open:focus-visible::after { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-rb-line { display: flex; gap: 8px; align-items: center; justify-content: space-between; min-width: 0; }
.kh-rb-line > .kh-page-tag { flex: none; }
.kh-rb-queued { flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.kh-rb-meter { flex: 1 1 120px; height: 6px; border-radius: 3px; background: var(--kh-well, var(--dsw-alias-border-l2)); overflow: hidden; }
.kh-rb-meter > i { display: block; height: 100%; border-radius: 3px; background: var(--dsw-alias-state-success-primary); }
.kh-page .kh-rb-max { width: auto; }
.kh-rb-tog { display: inline-flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
.kh-rb-tog input { width: 18px; height: 18px; accent-color: var(--dsw-alias-link); }
.kh-mc-badge { position: absolute; top: -8px; right: -5px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--dsw-alias-state-warn-label, #8f4c1f); color: var(--dsw-alias-label-primary-inverted, #fff); font-size: 11px; line-height: 16px; text-align: center; font-weight: 600; box-sizing: border-box; }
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
    let failure = ""
    let timer = null
    let host = null
    let seenAttention = 0
    let starting = false
    let beats = 0
    const baseTitle = () => document.title.replace(/^\(\d+\) /, "")
    async function poll() {
      try {
        latest = await call()
        failure = ""
      } catch (error) {
        failure = error.message
      }
      const n = latest?.summary?.attention ?? 0
      const title = n ? `(${n}) ${baseTitle()}` : baseTitle()
      if (document.title !== title) document.title = title
      // An OS notification per new item, only with the person's opt-in on this computer; no content
      if (n > seenAttention && localStorage.getItem(NOTIFY_KEY) === "on" && typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          new Notification("Kriya Harness", { body: `${n - seenAttention} item${n - seenAttention === 1 ? "" : "s"} waiting for you.`, tag: "kriya-mission" })
        } catch {}
      }
      seenAttention = n
      // A queued task whose turn has come starts from here, once (claimed on the host first)
      if (!failure && latest?.next && !starting && host) {
        starting = true
        let task = null
        try {
          task = (await call({ action: "claim", id: latest.next.id })).start
          if (task) await startTask(task)
        } catch (error) {
          // Claimed and not started: back in the queue with the reason, never lost
          if (task) await call({ action: "failed", workspaceId: task.workspaceId, mode: task.mode, prompt: task.prompt, error: error.message }).catch(() => (failure = `A queued task couldn't start: ${error.message}`))
        }
        starting = false
      }
      for (const fn of listeners) fn(latest)
    }
    function subscribe(fn) {
      listeners.add(fn)
      if (!timer) {
        poll()
        timer = setInterval(() => (document.hidden && ++beats % HIDDEN_EVERY) || poll(), REFRESH_MS)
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
      const [, render] = useState(0)
      useEffect(() => subscribe((next) => (setData(next), render((n) => n + 1))), [])
      return data
    }

    /** DSH's own session API: a session in that project, its mode, then the prompt as the person's message */
    async function startTask(task) {
      const created = await host.remote.session.create({ workspaceId: task.workspaceId })
      if (!created.ok) throw new Error(`${created.error.message} (${created.error.code})`)
      const sessionId = created.value.sessionId
      if (task.mode && task.mode !== "auto") {
        const moded = await host.remote.commands.execute(sessionId, `/work ${task.mode}`, [])
        if (moded?.ok === false) throw new Error(`The mode couldn't be set: ${moded.error?.message ?? "unknown reason"}`)
      }
      const sent = await host.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: task.prompt }] })
      if (!sent.ok) throw new Error(`${sent.error.message} (${sent.error.code})`)
      return sessionId
    }

    /* ─────────────────────────────── words ──────────────────────────────── */

    const TONE = { running: "run", verified: "ok", failed: "bad", "waiting for approval": "wait", "waiting for you": "wait" }
    const WORD = { running: "Running", verified: "Check passed", failed: "Check failed", "waiting for approval": "Needs your approval", "waiting for you": "Needs your answer", stopped: "Stopped", idle: "Idle", queued: "Queued" }
    const secs = (ms) => (ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min` : ms >= 60_000 ? `${Math.floor(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`)
    const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n ?? 0))
    const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`

    /** Waiting on the person first (oldest first), then failed, then running, then the rest, latest first */
    const RANK = { "waiting for approval": 0, "waiting for you": 0, failed: 1, running: 2 }
    const byNeed = (a, b) => (RANK[a.state] ?? 3) - (RANK[b.state] ?? 3) || (a.since ?? 0) - (b.since ?? 0) || (b.ended ?? Infinity) - (a.ended ?? Infinity) || 0

    /** The session as the sidebar names it; its row can arrive after the board's */
    const rowOf = (session) => host?.sessions?.list?.getSnapshot()?.byId?.[session]
    const openSession = (session) => host?.uiWorkspace?.openSession(session)

    /* ─────────────────────────────── pieces ─────────────────────────────── */

    function Card({ c, label }) {
      const title = rowOf(c.session)?.displayTitle ?? c.project
      const word = c.error && c.state === "failed" ? "Stopped by an error" : (WORD[c.state] ?? c.state)
      return h(
        "li",
        { className: `kh-page-card kh-rb-card ${TONE[c.state] === "wait" ? "wait" : ""}` },
        h("div", { className: "kh-rb-line" }, h("button", { type: "button", className: "kh-rb-open", title, "aria-label": `Open ${title}: ${word}`, onClick: () => openSession(c.session) }, title), h("span", { className: `kh-page-tag ${TONE[c.state] ?? ""}` }, word)),
        h("span", { className: "kh-page-dim" }, [c.project !== title && c.project, c.mode && `${label(c.mode)} mode`, c.model].filter(Boolean).join(" · ")),
        h("span", { className: "kh-page-dim" }, [c.elapsed ? secs(c.elapsed) : null, c.tokens ? `about ${fmt(c.tokens)} tokens` : null, c.last && `last tool: ${c.last}`].filter(Boolean).join(" · ") || "From before Kriya was last started"),
        c.error && c.state === "failed" ? h("span", { className: "kh-page-err kh-page-dim" }, c.error) : null,
      )
    }

    function Queued({ q, label }) {
      const [busy, setBusy] = useState(false)
      const act = (action) => {
        setBusy(true)
        call({ action, id: q.id })
          .catch((error) => (failure = error.message))
          .then(poll)
          .then(() => setBusy(false))
      }
      return h(
        "li",
        { className: "kh-page-card" },
        h(
          "div",
          { className: "kh-page-bar" },
          h("div", { className: "kh-rb-queued" }, h("h3", null, q.prompt), h("span", { className: "kh-page-dim" }, [q.project, q.mode === "auto" ? "Auto mode" : `${label(q.mode)} mode`].join(" · ")), q.error ? h("p", { className: "kh-page-err" }, `Couldn't start: ${q.error}`) : null),
          h("div", { className: "kh-page-row" }, q.error ? h("button", { type: "button", className: "kh-page-btn", disabled: busy, onClick: () => act("retry") }, "Try again") : null, h("button", { type: "button", className: "kh-page-btn quiet danger", disabled: busy, "aria-label": `Remove from the queue: ${q.prompt}`, onClick: () => act("remove") }, "Remove")),
        ),
      )
    }

    function MissionPage() {
      const data = useBoard()
      const [form, setForm] = useState({ workspaceId: "", mode: "auto", prompt: "" })
      const [error, setError] = useState("")
      const [note, setNote] = useState({ text: "", session: "" })
      const [busy, setBusy] = useState(false)
      const [notify, setNotify] = useState(() => localStorage.getItem(NOTIFY_KEY) === "on")
      useEffect(() => {
        if (data?.projects?.length && !data.projects.some((p) => p.id === form.workspaceId)) setForm((f) => ({ ...f, workspaceId: data.projects[0].id }))
      }, [data, form.workspaceId])
      const submit = useCallback(async (e) => {
        e.preventDefault()
        setError("")
        setNote({ text: "", session: "" })
        setBusy(true)
        try {
          const answer = await call({ action: "task", ...form })
          if (answer.start) setNote({ text: "Started.", session: await startTask(answer.start) })
          else setNote({ text: answer.note, session: "" })
          setForm((f) => ({ ...f, prompt: "" }))
          await poll()
        } catch (err) {
          setError(err.message)
        }
        setBusy(false)
      }, [form])
      const toggleNotify = async (on) => {
        setError("")
        if (on && typeof Notification !== "undefined" && Notification.permission !== "granted") {
          const permission = await Notification.requestPermission()
          if (permission !== "granted") return setError("Notifications are blocked for this page in your browser.")
        }
        localStorage.setItem(NOTIFY_KEY, on ? "on" : "off")
        setNotify(on)
        call({ action: "settings", notifications: on }).catch((err) => setError(err.message))
      }
      const alert = (text) => h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, text), h("button", { type: "button", className: "kh-page-btn", onClick: poll }, "Try again"))
      const page = (...children) => h("section", { className: "kh-page", "aria-label": LABEL }, h("div", { className: "kh-page-in" }, ...children))
      const sub = "Every session in your open projects, with what needs you first."
      if (!data)
        return page(
          h("header", { className: "kh-page-head" }, h("div", null, h("h1", null, LABEL), h("p", { className: "kh-page-sub" }, sub))),
          failure ? alert(`Couldn't load the board: ${failure}`) : h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading the board" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })),
        )
      const s = data.summary
      const label = (mode) => data.modeLabels?.[mode] ?? mode
      const free = s.max - s.running
      const cards = data.cards.filter((c) => c.ran && !rowOf(c.session)?.blank).sort(byNeed)
      const needs = cards.filter((c) => (RANK[c.state] ?? 3) < 2)
      const rest = cards.filter((c) => (RANK[c.state] ?? 3) >= 2)
      const field = (text, control, className = "") => h("label", { className: `kh-page-field ${className}` }, text, control)
      const cardList = (list) => h("ul", { className: "kh-page-cards" }, ...list.map((c) => h(Card, { key: c.session, c, label })))
      return page(
        h(
          "header",
          { className: "kh-page-head" },
          h("div", null, h("h1", null, LABEL), h("p", { className: "kh-page-sub" }, sub)),
          h("div", { className: "kh-page-row" }, h("span", { className: `kh-page-tag ${s.running ? "run" : ""}` }, s.text), h("span", { className: "kh-page-tag" }, `${fmt(s.tokens)} tokens`), s.pacing === "pacing: off" ? null : h("span", { className: "kh-page-tag" }, s.pacing)),
        ),
        failure ? alert(`This board may be out of date: ${failure}`) : null,
        data.campaigns ? h("div", { className: "kh-page-alert", role: "status" }, h("span", null, `${plural(data.campaigns, "campaign phase")} ${data.campaigns === 1 ? "needs" : "need"} you.`), host?.layout ? h("button", { type: "button", className: "kh-page-btn", onClick: () => host.layout.selectPanel("kriya-campaigns") }, "Open Campaigns") : null) : null,
        needs.length ? h("section", { className: "kh-page-sec", "aria-label": "Needs you" }, h("h2", null, "Needs you", h("span", { className: "kh-page-dim" }, String(needs.length))), cardList(needs)) : null,
        h(
          "form",
          { className: "kh-page-card", onSubmit: submit, "aria-label": "New task" },
          h("h2", null, "New task", h("span", { className: "kh-page-dim" }, free > 0 ? `starts now, ${plural(free, "slot")} free` : "waits until a session finishes")),
          data.projects.length ? null : h("p", { className: "kh-page-dim" }, "Open a project first, from the sidebar or the Projects page."),
          field("What should Kriya do?", h("textarea", { className: "kh-page-ctl", required: true, maxLength: 8000, value: form.prompt, onChange: (e) => setForm({ ...form, prompt: e.target.value }) })),
          h(
            "div",
            { className: "kh-page-grid" },
            field("Project", h("select", { className: "kh-page-ctl", disabled: !data.projects.length, value: form.workspaceId, onChange: (e) => setForm({ ...form, workspaceId: e.target.value }) }, ...data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title)))),
            field("Mode", h("select", { className: "kh-page-ctl", value: form.mode, onChange: (e) => setForm({ ...form, mode: e.target.value }) }, h("option", { value: "auto" }, "Auto (Kriya picks)"), ...data.modes.map((m) => h("option", { key: m, value: m }, label(m))))),
          ),
          error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
          h(
            "div",
            { className: "kh-page-row" },
            h("button", { type: "submit", className: "kh-page-btn primary", disabled: busy || !data.projects.length }, busy ? "Starting…" : free > 0 ? "Start" : "Add to queue"),
            note.text ? h("span", { className: "kh-page-dim", role: "status" }, note.text) : null,
            note.session ? h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => openSession(note.session) }, "Open it") : null,
          ),
        ),
        data.queue.length ? h("section", { className: "kh-page-sec", "aria-label": "Queue" }, h("h2", null, "Queue", h("span", { className: "kh-page-dim" }, String(data.queue.length))), h("ul", { className: "kh-page-list" }, ...data.queue.map((q) => h(Queued, { key: q.id, q, label })))) : null,
        h(
          "section",
          { className: "kh-page-sec", "aria-label": "Sessions" },
          h("h2", null, "Sessions", h("span", { className: "kh-page-dim" }, String(rest.length))),
          rest.length ? cardList(rest) : h("div", { className: "kh-page-empty" }, h("b", null, needs.length ? "Nothing else is running" : "No sessions yet"), h("p", null, "Sessions you start here or from any project show up with their state, time and tokens.")),
        ),
        // Insights (HX13): outcome counts from run records, by code
        data.insights?.length
          ? h(
              "section",
              { className: "kh-page-sec", "aria-label": "Insights" },
              h("h2", null, "How each mode does", h("span", { className: "kh-page-dim" }, "sessions whose last check passed")),
              h("ul", { className: "kh-page-cards" }, ...data.insights.map((i) => h("li", { key: `${i.mode}-${i.model}`, className: "kh-page-card" }, h("h3", null, `${i.mode === "auto" ? "Auto" : label(i.mode)} on ${i.model}`), h("div", { className: "kh-page-row" }, h("span", null, `${i.delivered} of ${i.runs}`), h("span", { className: "kh-rb-meter", "aria-hidden": true }, h("i", { style: { width: `${Math.round((i.delivered / i.runs) * 100)}%` } })), h("span", { className: "kh-page-dim" }, `about ${Math.max(1, Math.round(i.minutes))} min each`))))),
            )
          : null,
        h(
          "div",
          { className: "kh-page-row", style: { gap: "8px 24px" } },
          h("label", { className: "kh-rb-tog" }, "Sessions at once", h("select", { className: "kh-page-ctl kh-rb-max", value: data.settings.maxSessions, onChange: (e) => call({ action: "settings", maxSessions: Number(e.target.value) }).then(poll).catch((err) => setError(err.message)) }, ...[1, 2, 3, 4, 5, 6].map((n) => h("option", { key: n, value: n }, String(n))))),
          h("label", { className: "kh-rb-tog" }, h("input", { type: "checkbox", checked: notify, onChange: (e) => toggleNotify(e.target.checked) }), "Notify me on this computer when something needs me"),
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

    const inject = ["slots", "remote", "remote.session", "remote.commands", "sessions", "uiWorkspace", "layout"]

    function apply(ctx) {
      host = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-mission: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, MissionPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.6, label: LABEL }, MissionIcon))
      // The title count and notifications work while the page is closed too
      if (typeof document !== "undefined") ctx.effect(() => subscribe(() => {}), "kriya-mission: poll")
    }

    return { apply, inject, MissionPage, MissionIcon, byNeed, API, PANEL_ID, LABEL }
  },
})
