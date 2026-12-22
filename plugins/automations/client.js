// Automations, browser half (Harness 3.0 HX10, UX_SPEC §1, §2): a page (sidebar entry "Automations").
// What waits for the person comes first: finished runs with a change, each with its diff and the person's
// Apply (a new branch kriya/auto-<id>, never the current one, never pushed) or Discard. Then the
// automations, grouped by project, with what runs now, the next time and the last results; then the
// finished runs. The form opens on request. Shared page styles: plugins/brand (`.kh-page`).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-automations",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-automations"
    const PANEL_ID = "kriya-automations"
    const API = "api/kriya.automations"
    const RUNNING_MS = 2000
    const IDLE_MS = 10000
    const DIFF_CHARS = 200000

    const CSS = `
.kh-au-group { display: flex; flex-direction: column; gap: 8px; }
.kh-au-past { display: inline-flex; gap: 4px; align-items: center; }
.kh-au-past i { width: 9px; height: 9px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); }
.kh-au-past i.bad { background: var(--dsw-alias-state-error-primary); border-radius: 1px; }
.kh-au-past i.wait { background: var(--dsw-alias-state-warn-primary); }
.kh-au-diff { white-space: pre; overflow-wrap: normal; }
.kh-au-diff span { display: block; }
.kh-au-diff .add { background: var(--dsw-alias-state-success-tertiary); }
.kh-au-diff .del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); }
.kh-au-diff .at { color: var(--dsw-alias-label-secondary); }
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

    /* ─────────────────────────────── words ──────────────────────────────── */

    const DAY = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" }
    const MODE = { read: "Read only", ask: "Ask" }
    const folderName = (path) => String(path).split(/[\\/]/).filter(Boolean).at(-1) ?? path
    const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`

    /** "daily 09:00" → "Every day at 9:00 am", in the person's own clock format */
    function scheduleText(schedule) {
      const [, day, hour, minute] = /^(?:daily|weekly (\w+)) (\d+):(\d+)$/.exec(schedule) ?? []
      if (hour === undefined) return schedule
      const time = new Date(2000, 0, 1, Number(hour), Number(minute)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      return `${day ? `Every ${DAY[day]}` : "Every day"} at ${time}`
    }

    /** A time the person reads at a glance: "today, 9:00 am", "tomorrow, …", else the date */
    function when(iso, now = new Date()) {
      const at = new Date(iso)
      const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
      const days = Math.round((day(at) - day(now)) / 86400000)
      const name = days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : at.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })
      return `${name}, ${time}`
    }

    const minutesText = (minutes) => (minutes < 1 ? "under a minute" : plural(Math.round(minutes), "minute"))

    /** A finished run in one word and its tone; the review state outranks the verdict */
    function outcome(entry) {
      if (entry.status === "review") return ["wait", "Waiting for you"]
      if (entry.status === "applied") return ["ok", "Applied"]
      if (entry.status === "discarded") return ["", "Discarded"]
      if (entry.status === "couldn't run") return ["bad", "Couldn't run"]
      if (entry.verdict === "failed") return ["bad", "Failed"]
      if (entry.verdict === "stopped: budget") return ["wait", "Stopped at its time limit"]
      if (entry.verdict === "stopped") return ["wait", "Stopped"]
      return ["ok", "Finished, no changes"]
    }

    /* ─────────────────────────────── pieces ─────────────────────────────── */

    const Tag = ({ tone = "", children }) => h("span", { className: `kh-page-tag ${tone}` }, children)

    function Diff({ text }) {
      const cut = text.length > DIFF_CHARS
      const lines = (cut ? text.slice(0, DIFF_CHARS) : text).split("\n")
      const kind = (l) => (l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") || l.startsWith("diff ") ? "at" : undefined)
      return h(
        React.Fragment,
        null,
        h("pre", { className: "kh-page-pre kh-au-diff", "aria-label": "Diff", tabIndex: 0 }, ...lines.map((l, i) => h("span", { key: i, className: kind(l) }, l || " "))),
        cut ? h("p", { className: "kh-page-dim" }, "The diff is longer than this page shows. Apply puts all of it on the new branch.") : null,
      )
    }

    /** A button whose first click asks and whose second does it: the thing goes for good. Left alone it asks again */
    function Sure({ label, sure, disabled, onSure, name }) {
      const [asked, setAsked] = useState(false)
      useEffect(() => {
        if (!asked) return
        const timer = setTimeout(() => setAsked(false), 5000)
        return () => clearTimeout(timer)
      }, [asked])
      return h("button", { type: "button", className: "kh-page-btn quiet danger", disabled, "aria-label": name ? `${asked ? sure : label}: ${name}` : undefined, onBlur: () => setAsked(false), onClick: () => (asked ? (setAsked(false), onSure()) : setAsked(true)) }, asked ? sure : label)
    }

    /** One finished run; `busy` is the action under way, so a click never goes twice */
    function Entry({ entry, refresh }) {
      const [patch, setPatch] = useState(null)
      const [busy, setBusy] = useState("")
      const [error, setError] = useState("")
      const act = async (action) => {
        setBusy(action)
        setError("")
        try {
          const answer = await call({ action, id: entry.id })
          if (action === "show") setPatch(answer.entry.patch || "(no change)")
          else await refresh()
        } catch (e) {
          setError(e.message)
        }
        setBusy("")
      }
      const [tone, word] = outcome(entry)
      const review = entry.status === "review"
      return h(
        "li",
        { className: `kh-page-card ${review ? "wait" : ""}` },
        h("div", { className: "kh-page-bar" }, h("h3", null, entry.name), h(Tag, { tone }, word)),
        h("p", { className: "kh-page-dim" }, [folderName(entry.project), when(entry.at), minutesText(entry.minutes), entry.files.length ? `${plural(entry.files.length, "file")} changed` : null, MODE[entry.mode]].filter(Boolean).join(" · ")),
        entry.status === "applied" && entry.branch ? h("p", { className: "kh-page-dim" }, "On the new branch ", h("code", null, entry.branch), ". Nothing was pushed.") : null,
        entry.status === "couldn't run" ? h("p", { className: "kh-page-err" }, entry.report) : null,
        entry.note ? h("p", { className: "kh-page-dim" }, entry.note) : null,
        entry.files.length ? h("p", { className: "kh-page-mono" }, entry.files.slice(0, 8).join(", ") + (entry.files.length > 8 ? ` and ${entry.files.length - 8} more` : "")) : null,
        entry.report && entry.status !== "couldn't run" ? h("details", { className: "kh-page-more" }, h("summary", null, "What it said"), h("pre", { className: "kh-page-pre", tabIndex: 0 }, entry.report)) : null,
        patch !== null ? h(Diff, { text: patch }) : null,
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        review
          ? h(
              "div",
              { className: "kh-page-row" },
              h("button", { type: "button", className: "kh-page-btn primary", disabled: Boolean(busy), onClick: () => act("apply") }, busy === "apply" ? "Applying…" : "Apply to a new branch"),
              patch === null
                ? h("button", { type: "button", className: "kh-page-btn", disabled: Boolean(busy), onClick: () => act("show") }, busy === "show" ? "Opening…" : "Show diff")
                : h("button", { type: "button", className: "kh-page-btn", onClick: () => setPatch(null) }, "Hide diff"),
              // Discard deletes the change for good: the second click is the one that does it
              h(Sure, { label: "Discard", sure: "Discard for good", name: entry.name, disabled: Boolean(busy), onSure: () => act("discard") }),
            )
          : null,
      )
    }

    function Automation({ a, running, past, refresh, blocked }) {
      const [busy, setBusy] = useState("")
      // The run asked to stop: it says so until it has ended, which can take a few seconds
      const [stopped, setStopped] = useState(null)
      const ending = Boolean(running) && stopped === running.queued
      const [error, setError] = useState("")
      const act = async (action) => {
        setBusy(action)
        setError("")
        try {
          await call({ action, id: a.id })
          if (action === "stop") setStopped(running.queued)
          await refresh()
        } catch (e) {
          setError(e.message)
        }
        setBusy("")
      }
      const state = running ? (running.started ? ["run", `Running since ${when(running.started).replace(/^today, /, "")}`] : ["run", "Waiting its turn"]) : a.paused ? ["", "Paused"] : ["", `Next ${when(a.next)}`]
      const button = (action, label, doing, extra = {}) => h("button", { type: "button", className: "kh-page-btn", disabled: Boolean(busy), onClick: () => act(action), ...extra }, busy === action ? doing : label)
      return h(
        "li",
        { className: "kh-page-card" },
        h("div", { className: "kh-page-bar" }, h("h3", null, a.name), h(Tag, { tone: state[0] }, state[1])),
        h("p", { className: "kh-page-dim" }, [scheduleText(a.schedule), MODE[a.mode], `up to ${plural(a.budget, "minute")}`].join(" · ")),
        past.length
          ? h(
              "p",
              { className: "kh-page-row kh-page-dim" },
              h("span", { className: "kh-au-past", "aria-hidden": true }, ...past.slice(0, 7).reverse().map((e) => h("i", { key: e.id, className: outcome(e)[0], title: `${when(e.at)}: ${outcome(e)[1]}` }))),
              `Last ${when(past[0].at)}: ${outcome(past[0])[1].toLowerCase()}, ${minutesText(past[0].minutes)}`,
            )
          : h("p", { className: "kh-page-dim" }, "Hasn't run yet."),
        h("details", { className: "kh-page-more" }, h("summary", null, "What it does each time"), h("pre", { className: "kh-page-pre" }, a.prompt)),
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        h(
          "div",
          { className: "kh-page-row" },
          running ? button("stop", ending ? "Stopping…" : "Stop", "Stopping…", { disabled: Boolean(busy || ending) }) : button("run", "Run now", "Starting…", { disabled: Boolean(busy || blocked) }),
          a.paused ? button("resume", "Resume", "Resuming…") : button("pause", "Pause", "Pausing…"),
          h(Sure, { label: "Remove", sure: "Remove for good", name: a.name, disabled: Boolean(busy), onSure: () => act("remove") }),
        ),
      )
    }

    const EMPTY = { name: "", project: "", other: "", when: "daily", day: "mon", time: "09:00", mode: "read", prompt: "", budget: 20 }
    const OTHER = "\n"

    function NewAutomation({ projects, close, refresh }) {
      const [form, setForm] = useState({ ...EMPTY, project: projects[0] ?? OTHER })
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState("")
      const first = useRef(null)
      useEffect(() => first.current?.focus(), [])
      const set = (key) => (e) => setForm({ ...form, [key]: e.target.value })
      const submit = async (e) => {
        e.preventDefault()
        setBusy(true)
        setError("")
        try {
          const schedule = form.when === "daily" ? `daily ${form.time}` : `weekly ${form.day} ${form.time}`
          await call({ action: "add", name: form.name || undefined, project: (form.project === OTHER ? form.other : form.project).trim(), schedule, mode: form.mode, prompt: form.prompt, budget: Number(form.budget) })
          await refresh()
          close()
        } catch (err) {
          setError(err.message)
          setBusy(false)
        }
      }
      const field = (label, control, className = "") => h("label", { className: `kh-page-field ${className}` }, label, control)
      return h(
        "form",
        { className: "kh-page-card", onSubmit: submit, "aria-label": "New automation", onKeyDown: (e) => e.key === "Escape" && !busy && close() },
        field("What should Kriya do each time?", h("textarea", { ref: first, className: "kh-page-ctl", required: true, placeholder: "Review yesterday's changes for bugs and list what you'd fix.", value: form.prompt, onChange: set("prompt") })),
        h(
          "div",
          { className: "kh-page-grid" },
          field("Project", h("select", { className: "kh-page-ctl", value: form.project, onChange: set("project") }, ...projects.map((p) => h("option", { key: p, value: p }, folderName(p))), h("option", { value: OTHER }, "Another folder…"))),
          form.project === OTHER ? field("Folder path", h("input", { className: "kh-page-ctl", required: true, placeholder: "/Users/you/code/app", value: form.other, onChange: set("other") })) : null,
          field("Repeats", h("select", { className: "kh-page-ctl", value: form.when, onChange: set("when") }, h("option", { value: "daily" }, "Every day"), h("option", { value: "weekly" }, "Every week"))),
          form.when === "weekly" ? field("Day", h("select", { className: "kh-page-ctl", value: form.day, onChange: set("day") }, ...Object.entries(DAY).map(([id, name]) => h("option", { key: id, value: id }, name)))) : null,
          field("Time", h("input", { className: "kh-page-ctl", type: "time", required: true, value: form.time, onChange: set("time") })),
          field("Permission", h("select", { className: "kh-page-ctl", value: form.mode, onChange: set("mode") }, h("option", { value: "read" }, "Read only: reports, no changes"), h("option", { value: "ask" }, "Ask: may change its own copy"))),
          field("Stop after (minutes)", h("input", { className: "kh-page-ctl", type: "number", min: 1, max: 120, required: true, value: form.budget, onChange: set("budget") })),
          field("Name (optional)", h("input", { className: "kh-page-ctl", maxLength: 80, value: form.name, onChange: set("name") })),
        ),
        form.mode === "ask" ? h("p", { className: "kh-page-dim" }, "Nobody is there to answer, so anything that needs your approval is refused.") : null,
        error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null,
        h("div", { className: "kh-page-row" }, h("button", { type: "submit", className: "kh-page-btn primary", disabled: busy }, busy ? "Adding…" : "Add automation"), h("button", { type: "button", className: "kh-page-btn quiet", disabled: busy, onClick: close }, "Cancel")),
      )
    }

    /* ──────────────────────────────── page ──────────────────────────────── */

    /** Polls while the page is on screen: often while something runs, seldom otherwise; `error` clears on the next answer */
    function useAutomations() {
      const [data, setData] = useState(null)
      const [error, setError] = useState("")
      const alive = useRef(true)
      const refresh = useCallback(async () => {
        try {
          const next = await call()
          if (!alive.current) return
          setData(next)
          setError("")
        } catch (e) {
          if (alive.current) setError(e.message)
        }
      }, [])
      const running = Boolean(data?.running?.length)
      useEffect(() => {
        alive.current = true
        return () => void (alive.current = false)
      }, [])
      useEffect(() => {
        const look = () => document.hidden || refresh()
        look()
        const timer = setInterval(look, running ? RUNNING_MS : IDLE_MS)
        document.addEventListener("visibilitychange", look)
        return () => {
          clearInterval(timer)
          document.removeEventListener("visibilitychange", look)
        }
      }, [refresh, running])
      return { data, error, refresh }
    }

    const NO_WORKSPACES = Object.freeze({ items: [] })

    function makePage(ctx) {
      const list = ctx?.workspaces?.list
      const subscribe = (fn) => list?.subscribe(fn) ?? (() => {})
      const snapshot = () => list?.getSnapshot() ?? NO_WORKSPACES

      return function AutomationsPage() {
        const { data, error, refresh } = useAutomations()
        const open = useSyncExternalStore(subscribe, snapshot)
        const [adding, setAdding] = useState(false)
        const [project, setProject] = useState("")
        const addRef = useRef(null)

        const projects = useMemo(() => [...new Set([...(data?.automations ?? []).map((a) => a.project), ...open.items.map((w) => w.path)])], [data, open])
        const used = useMemo(() => [...new Set([...(data?.automations ?? []), ...(data?.queue ?? [])].map((x) => x.project))], [data])
        const picked = used.includes(project) ? project : ""
        const mine = (x) => !picked || x.project === picked
        const automations = (data?.automations ?? []).filter(mine)
        const queue = (data?.queue ?? []).filter(mine)
        const waiting = queue.filter((e) => e.status === "review")
        const done = queue.filter((e) => e.status !== "review")
        const groups = [...new Set(automations.map((a) => a.project))]
        const close = () => {
          setAdding(false)
          addRef.current?.focus()
        }

        return h(
          "section",
          { className: "kh-page", "aria-labelledby": "kh-au-title" },
          h(
            "div",
            { className: "kh-page-in" },
            h(
              "header",
              { className: "kh-page-head" },
              h("div", null, h("h1", { id: "kh-au-title" }, "Automations"), h("p", { className: "kh-page-sub" }, "Kriya does these on a schedule while it is open, each time in a fresh copy of the project. Changes wait here for you. Nothing is pushed, merged or deployed.")),
              data && !adding ? h("button", { ref: addRef, type: "button", className: "kh-page-btn primary", onClick: () => setAdding(true) }, "New automation") : null,
            ),
            error ? h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, data ? `This page may be out of date: ${error}` : `Couldn't load your automations: ${error}`), h("button", { type: "button", className: "kh-page-btn", onClick: refresh }, "Try again")) : null,
            data?.blocked && data.blocked !== "off" ? h("div", { className: "kh-page-alert", role: "status" }, h("span", null, `Automations aren't running now: ${data.blocked}.`)) : null,
            data?.refused?.length ? h("div", { className: "kh-page-alert bad" }, h("span", null, `${plural(data.refused.length, "automation")} can't run: ${data.refused.map((r) => `${r.id} (${r.reason})`).join("; ")}`)) : null,
            adding ? h(NewAutomation, { projects, close, refresh }) : null,
            !data && !error ? h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading automations" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })) : null,
            used.length > 1
              ? h("div", { className: "kh-page-seg", role: "group", "aria-label": "Show one project", style: { alignSelf: "flex-start" } }, ...["", ...used].map((p) => h("button", { key: p, type: "button", title: p || undefined, "aria-pressed": picked === p, onClick: () => setProject(p) }, p ? folderName(p) : "All projects")))
              : null,
            waiting.length ? h("section", { className: "kh-page-sec", "aria-label": "Waiting for you" }, h("h2", null, "Waiting for you", h("span", { className: "kh-page-dim" }, waiting.length)), h("ul", { className: "kh-page-list" }, ...waiting.map((e) => h(Entry, { key: e.id, entry: e, refresh })))) : null,
            data && automations.length
              ? h(
                  "section",
                  { className: "kh-page-sec", "aria-label": "Your automations" },
                  h("h2", null, "Your automations", h("span", { className: "kh-page-dim" }, automations.length)),
                  ...groups.map((p) =>
                    h(
                      "div",
                      { key: p, className: "kh-au-group" },
                      h("p", { className: "kh-page-dim", title: p }, h("b", null, folderName(p)), ` · ${p}`),
                      h("ul", { className: "kh-page-cards" }, ...automations.filter((a) => a.project === p).map((a) => h(Automation, { key: a.id, a, running: (data.running ?? []).find((r) => r.id === a.id), past: (data.queue ?? []).filter((e) => e.automation === a.id), refresh, blocked: data.blocked }))),
                    ),
                  ),
                )
              : null,
            data && !data.automations.length && !adding
              ? h("div", { className: "kh-page-empty" }, h("b", null, "No automations yet"), h("p", null, "Give Kriya a job it should do every day or every week, like reviewing yesterday's changes or updating a changelog."), h("button", { type: "button", className: "kh-page-btn", onClick: () => setAdding(true) }, "New automation"))
              : null,
            done.length ? h("section", { className: "kh-page-sec", "aria-label": "Finished runs" }, h("h2", null, "Finished runs", h("span", { className: "kh-page-dim" }, done.length)), h("ul", { className: "kh-page-list" }, ...done.map((e) => h(Entry, { key: e.id, entry: e, refresh })))) : null,
          ),
        )
      }
    }

    function AutomationsIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Automations" }, h("circle", { cx: 12, cy: 13, r: 8 }), h("path", { d: "M12 9v4l2.5 2.5M9 2h6" }))
    }

    const inject = ["slots", "workspaces"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-automations: styles")
      const AutomationsPage = makePage(ctx)
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, AutomationsPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.7, label: "Automations" }, AutomationsIcon))
    }

    return { apply, inject, makePage, scheduleText, when, outcome, API }
  },
})
