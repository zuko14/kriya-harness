// Automations, browser half (Harness 3.0 HX10, UX_SPEC §1, §2): a page (sidebar entry "Automations")
// listing the person's automations with their next run, a form to add one (project folder, daily or
// weekly time, Read only or Ask, prompt, minutes), and the review queue: each finished run's verdict,
// report and changed files, with the diff on request and the person's Apply (a new branch
// kriya/auto-<id>, never the current one, never pushed) or Discard.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-automations",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-automations"
    const PANEL_ID = "kriya-automations"
    const API = "api/kriya.automations"
    const REFRESH_MS = 5000

    const CSS = `
.kh-au { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-au-in { max-width: 960px; margin: 0 auto; padding: 20px 16px 40px; }
.kh-au h1 { margin: 0 0 4px; font-size: 20px; }
.kh-au h2 { margin: 18px 0 8px; font-size: 13px; font-weight: 600; }
.kh-au-dim { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.kh-au-form { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 12px; }
.kh-au-form .kh-au-wide { grid-column: 1 / -1; }
.kh-au-ctl { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; min-width: 0; }
textarea.kh-au-ctl { min-height: 72px; resize: vertical; }
.kh-au-btn { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid currentColor; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-au-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-au-btn.danger { color: var(--dsw-alias-state-error-primary); }
.kh-au-ctl:focus-visible, .kh-au-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-au-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.kh-au-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.kh-au-card b { overflow-wrap: anywhere; }
.kh-au-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-au-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); margin-right: 6px; }
.kh-au-dot.ok { background: #16a34a; } .kh-au-dot.bad { background: var(--dsw-alias-state-error-primary); } .kh-au-dot.wait { background: #d97706; }
.kh-au pre { margin: 0; padding: 8px; max-height: 280px; overflow: auto; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.kh-au-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.kh-au-note { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.kh-au-warn { border: 1px solid var(--dsw-alias-state-warning-primary, #d97706); border-radius: 12px; padding: 10px 12px; margin: 10px 0; }
@media (max-width: 600px) { .kh-au-form { grid-template-columns: 1fr; } }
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

    const when = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "never")
    const dot = (v) => (v === "finished" ? "ok" : v === "failed" ? "bad" : "wait")
    const EMPTY = { name: "", project: "", when: "daily", day: "mon", time: "09:00", mode: "read", prompt: "", budget: 20 }

    function Entry({ entry, refresh, setError }) {
      const [patch, setPatch] = useState(null)
      const [note, setNote] = useState(null)
      const act = async (action) => {
        setError(null)
        try {
          const answer = await call({ action, id: entry.id })
          if (action === "show") return setPatch(answer.entry.patch || "(no change)")
          setNote(action === "apply" ? `Applied to the new branch ${answer.branch}. Nothing was pushed.` : "Discarded.")
          refresh()
        } catch (err) {
          setError(err.message)
        }
      }
      return h(
        "li",
        { className: "kh-au-card" },
        h("b", null, h("span", { className: `kh-au-dot ${dot(entry.verdict)}`, "aria-hidden": true }), entry.name),
        h("span", { className: "kh-au-dim" }, [entry.verdict, entry.mode === "read" ? "Read only" : "Ask", when(entry.at), `${entry.minutes} min`, `${entry.files.length} file${entry.files.length === 1 ? "" : "s"}`, entry.status].join(" · ")),
        entry.report ? h("pre", { "aria-label": "Report" }, entry.report.slice(-1200)) : null,
        entry.files.length ? h("span", { className: "kh-au-dim" }, entry.files.slice(0, 8).join(", ") + (entry.files.length > 8 ? " …" : "")) : null,
        entry.note ? h("span", { className: "kh-au-note" }, entry.note) : null,
        patch !== null ? h("pre", { "aria-label": "Diff" }, patch) : null,
        note ? h("span", { className: "kh-au-note", role: "status" }, note) : null,
        entry.status === "review" &&
          h("div", { className: "kh-au-row" }, h("button", { className: "kh-au-btn", onClick: () => act("show") }, "Show diff"), h("button", { className: "kh-au-btn", onClick: () => act("apply") }, "Apply to a new branch"), h("button", { className: "kh-au-btn danger", onClick: () => act("discard") }, "Discard")),
      )
    }

    function AutomationsPage() {
      const [data, setData] = useState(null)
      const [form, setForm] = useState(EMPTY)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const refresh = useCallback(() => call().then(setData).catch((err) => setError(err.message)), [])
      useEffect(() => {
        refresh()
        const timer = setInterval(refresh, REFRESH_MS)
        return () => clearInterval(timer)
      }, [refresh])
      const submit = async (e) => {
        e.preventDefault()
        setError(null)
        setNote(null)
        try {
          const schedule = form.when === "daily" ? `daily ${form.time}` : `weekly ${form.day} ${form.time}`
          await call({ action: "add", name: form.name || undefined, project: form.project.trim(), schedule, mode: form.mode, prompt: form.prompt, budget: Number(form.budget) })
          setForm(EMPTY)
          setNote("Added.")
          refresh()
        } catch (err) {
          setError(err.message)
        }
      }
      const act = (body, done) => call(body).then(() => (done && setNote(done), refresh())).catch((err) => setError(err.message))
      const set = (key) => (e) => setForm({ ...form, [key]: e.target.value })
      if (!data) return h("div", { className: "kh-au" }, h("div", { className: "kh-au-in" }, h("h1", null, "Automations"), error ? h("p", { className: "kh-au-err", role: "alert" }, error, " ", h("button", { className: "kh-au-btn", onClick: refresh }, "Retry")) : h("p", { className: "kh-au-dim" }, "Loading…")))
      return h(
        "div",
        { className: "kh-au" },
        h(
          "div",
          { className: "kh-au-in" },
          h("h1", null, "Automations"),
          h("p", { className: "kh-au-dim" }, "Runs on a schedule while Kriya is open, in Read only or Ask, each in a fresh copy of the project. Every result waits here for you; nothing is pushed, merged or deployed."),
          data.blocked && data.blocked !== "off" ? h("div", { className: "kh-au-warn", role: "status" }, `Not running now: ${data.blocked}.`) : null,
          h(
            "form",
            { className: "kh-au-form", onSubmit: submit, "aria-label": "New automation" },
            h("input", { className: "kh-au-ctl kh-au-wide", "aria-label": "Project folder (absolute path)", placeholder: "Project folder, e.g. /Users/you/code/app", value: form.project, onChange: set("project") }),
            h("select", { className: "kh-au-ctl", "aria-label": "How often", value: form.when, onChange: set("when") }, h("option", { value: "daily" }, "Every day"), h("option", { value: "weekly" }, "Every week")),
            form.when === "weekly" ? h("select", { className: "kh-au-ctl", "aria-label": "Day", value: form.day, onChange: set("day") }, ...["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => h("option", { key: d, value: d }, d))) : h("span", { className: "kh-au-dim", style: { alignSelf: "center" } }, "at"),
            h("input", { className: "kh-au-ctl", type: "time", "aria-label": "Time (local)", value: form.time, onChange: set("time") }),
            h("select", { className: "kh-au-ctl", "aria-label": "Permission", value: form.mode, onChange: set("mode") }, h("option", { value: "read" }, "Read only"), h("option", { value: "ask" }, "Ask (unanswered questions are refused)")),
            h("input", { className: "kh-au-ctl", type: "number", min: 1, max: 120, "aria-label": "Minutes at most", value: form.budget, onChange: set("budget") }),
            h("input", { className: "kh-au-ctl", "aria-label": "Name (optional)", placeholder: "Name (optional)", value: form.name, onChange: set("name") }),
            h("textarea", { className: "kh-au-ctl kh-au-wide", "aria-label": "Prompt", placeholder: "What should Kriya do each time? e.g. Review yesterday's changes for bugs.", value: form.prompt, onChange: set("prompt") }),
            error ? h("div", { className: "kh-au-err kh-au-wide", role: "alert" }, error) : null,
            note ? h("div", { className: "kh-au-note kh-au-wide", role: "status" }, note) : null,
            h("div", { className: "kh-au-row kh-au-wide" }, h("button", { type: "submit", className: "kh-au-btn" }, "Add automation")),
          ),
          h("h2", null, `Your automations · ${data.automations.length}`),
          data.automations.length
            ? h("ul", { className: "kh-au-list" }, ...data.automations.map((a) => h("li", { key: a.id, className: "kh-au-card" }, h("b", null, a.name), h("span", { className: "kh-au-dim" }, [a.schedule, a.mode === "read" ? "Read only" : "Ask", `up to ${a.budget} min`, `next ${when(a.next)}`, `last ${when(a.lastRun)}`].join(" · ")), h("span", { className: "kh-au-dim" }, a.project), h("div", { className: "kh-au-row" }, h("button", { className: "kh-au-btn", onClick: () => act({ action: "run", id: a.id }, "Started; the result appears below when it finishes.") }, "Run now"), h("button", { className: "kh-au-btn danger", onClick: () => act({ action: "remove", id: a.id }) }, "Remove")))))
            : h("p", { className: "kh-au-dim" }, "None yet. Add one above."),
          data.refused.length ? h("p", { className: "kh-au-err" }, `Refused (never run): ${data.refused.map((r) => `${r.id}: ${r.reason}`).join("; ")}`) : null,
          h("h2", null, `Review queue · ${data.queue.filter((e) => e.status === "review").length} waiting`),
          data.queue.length ? h("ul", { className: "kh-au-list" }, ...data.queue.map((e) => h(Entry, { key: e.id, entry: e, refresh, setError }))) : h("p", { className: "kh-au-dim" }, "No runs yet."),
        ),
      )
    }

    function AutomationsIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Automations" }, h("circle", { cx: 12, cy: 13, r: 8 }), h("path", { d: "M12 9v4l2.5 2.5M9 2h6" }))
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-automations: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, AutomationsPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.7, label: "Automations" }, AutomationsIcon))
    }

    return { apply, inject, AutomationsPage, API }
  },
})
