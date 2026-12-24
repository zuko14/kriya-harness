// Memory, browser half (Harness 3.0 HX13, UX_SPEC §1, LEARNING_AND_MEMORY §1–§5): a page (sidebar entry
// "Memory") of what Kriya proposes to remember and learn. Notes: this project's and the personal ones
// apart, each with its state in words, found by search in any script; the person confirms, edits or
// forgets them, bulk confirm takes only the trusted notes on screen, and the exact text new sessions read
// is one click away. Then proposed rules, and skills drafted from verified runs. Nothing here is reachable
// by the agent. Shared page styles: plugins/brand (`.kh-page`).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-memory",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-memory"
    const PANEL_ID = "kriya-memory"
    const API = "api/kriya.memory"
    const REFRESH_MS = 15000

    const CSS = `
.kh-me-note { gap: 10px; }
.kh-page .kh-me-seg button { min-height: 44px; }
.kh-me-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 12px; }
.kh-me-pair p { margin: 6px 0 0; overflow-wrap: anywhere; }
.kh-me-note > p { overflow-wrap: anywhere; }
.kh-me-foot { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; justify-content: space-between; }
.kh-me-draft { min-height: 200px; font-family: var(--dsw-font-family-code, ui-monospace, monospace); font-size: 12.5px; }
.kh-page .kh-me-project { width: auto; max-width: 100%; text-overflow: ellipsis; }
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

    /* ─────────────────────────────── words ──────────────────────────────── */

    const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`

    // One spelling for what looks the same on screen: composed letters, no joiners (Devanagari, Telugu, Malayalam)
    const plain = (text) => String(text).normalize("NFC").replace(/[\u200c\u200d]/g, "").toLowerCase()
    /** Whether a note has every word of the search, in any script, in any order */
    function matches(note, query) {
      const text = plain(note.content)
      return plain(query).split(/\s+/).filter(Boolean).every((word) => text.includes(word))
    }

    const stateOf = (n) => (n.confirmed ? "confirmed" : n.untrusted ? "untrusted" : "review")
    const STATE = { confirmed: ["ok", "Confirmed"], review: ["wait", "Needs review"], untrusted: ["bad", "Untrusted — read first"] }

    function saved(iso, now = Date.now()) {
      const days = Math.floor((now - Date.parse(iso)) / 86400000)
      if (!Number.isFinite(days)) return ""
      return days < 1 ? "saved today" : days === 1 ? "saved yesterday" : days < 31 ? `saved ${days} days ago` : `saved ${new Date(iso).toLocaleDateString([], { month: "short", year: "numeric" })}`
    }

    /* ─────────────────────────────── pieces ─────────────────────────────── */

    /** One action at a time per item, its error beside it */
    function useAct(act) {
      const [busy, setBusy] = useState("")
      const [error, setError] = useState("")
      const run = async (name, body, done) => {
        setBusy(name)
        setError("")
        try {
          await act(body, done)
          return true
        } catch (e) {
          setError(e.message)
          return false
        } finally {
          setBusy("")
        }
      }
      return { busy, error, run }
    }
    const Problem = ({ error }) => (error ? h("p", { className: "kh-page-err", role: "alert" }, error) : null)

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

    function Note({ note, act, inPrompt, live, gone }) {
      const { busy, error, run } = useAct(act)
      const [text, setText] = useState(null)
      const editRef = useRef(null)
      const field = useRef(null)
      const editing = text !== null
      useEffect(() => {
        if (editing) field.current?.focus()
      }, [editing])
      const close = () => {
        setText(null)
        setTimeout(() => editRef.current?.focus())
      }
      const save = async () => (await run("edit", { action: "edit", n: note.id, text }, "Saved.")) && close()
      const state = stateOf(note)
      const [tone, word] = STATE[state]
      const short = note.content.slice(0, 60)
      return h(
        "li",
        { className: "kh-page-card kh-me-note" },
        editing
          ? h("textarea", {
              ref: field,
              className: "kh-page-ctl",
              "aria-label": "Edit this note",
              maxLength: 1000,
              value: text,
              onChange: (e) => setText(e.target.value),
              onKeyDown: (e) => {
                if (e.key === "Escape") close()
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save()
              },
            })
          : h("p", { dir: "auto" }, note.content),
        state === "untrusted" && !editing ? h("p", { className: "kh-page-dim" }, "Saved after Kriya read something from outside: the web, a server or another session. Confirm it only if you know it's right.") : null,
        gone && !editing ? h("p", { className: "kh-page-dim" }, `Not sent: what it is about is gone (${gone.join(", ")}).`) : null,
        h(Problem, { error }),
        h(
          "div",
          { className: "kh-me-foot" },
          h("div", { className: "kh-page-row" }, h("span", { className: `kh-page-tag ${tone}` }, word), h("span", { className: "kh-page-dim" }, [saved(note.at), live && note.always ? "always sent first" : live && note.confirmed && !gone && !inPrompt ? "no room, unless a session starts about it" : ""].filter(Boolean).join(" · "))),
          editing
            ? h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-page-btn primary", disabled: Boolean(busy) || !text.trim(), onClick: save }, busy === "edit" ? "Saving…" : "Save"), h("button", { type: "button", className: "kh-page-btn quiet", disabled: Boolean(busy), onClick: close }, "Cancel"))
            : h(
                "div",
                { className: "kh-page-row" },
                note.confirmed ? null : h("button", { type: "button", className: "kh-page-btn", disabled: Boolean(busy), "aria-label": `Confirm: ${short}`, onClick: () => run("confirm", { action: "confirm", n: note.id, untrusted: note.untrusted }, "Confirmed.") }, busy === "confirm" ? "Confirming…" : note.untrusted ? "I've read it, confirm" : "Confirm"),
                note.confirmed && live ? h("button", { type: "button", className: "kh-page-btn quiet", disabled: Boolean(busy), "aria-pressed": Boolean(note.always), "aria-label": `Always send: ${short}`, onClick: () => run("always", { action: "always", n: note.id, always: !note.always }, note.always ? "Ranked with the rest again." : "Sent first to every new session.") }, note.always ? "Always ✓" : "Always") : null,
                h("button", { ref: editRef, type: "button", className: "kh-page-btn quiet", disabled: Boolean(busy), "aria-label": `Edit: ${short}`, onClick: () => setText(note.content) }, "Edit"),
                h(Sure, { label: "Forget", sure: "Forget for good", name: short, disabled: Boolean(busy), onSure: () => run("forget", { action: "forget", n: note.id }, "Forgotten.") }),
              ),
        ),
      )
    }

    const FILTERS = [["all", "All"], ["review", "Needs review"], ["confirmed", "Confirmed"]]

    /** Two notes, or a note and a rule, that can't both hold: side by side. Code points; the person edits or forgets one below */
    function Conflicts({ list }) {
      return h(
        "section",
        { className: "kh-page-sec", "aria-label": "Notes that disagree" },
        h("h2", null, "These disagree", h("span", { className: "kh-page-dim" }, "both are kept until you edit or forget one")),
        h("ul", { className: "kh-page-list" }, ...list.map((c, i) => h("li", { key: i, className: "kh-page-card wait" }, h("p", { className: "kh-page-dim" }, `About ${c.subject}`), h("div", { className: "kh-me-pair" }, ...[c.a, c.b].map((side) => h("div", { key: side.id }, h("span", { className: "kh-page-tag" }, side.rule ? "Rule" : "Note"), h("p", { dir: "auto" }, side.text))))))),
      )
    }

    function Notes({ data, act }) {
      const [query, setQuery] = useState("")
      const [filter, setFilter] = useState("all")
      const { busy, error, run } = useAct(act)
      const { notes, prompt, switches } = data
      const live = switches.standalone
      const used = new Set(prompt.ids)
      const gone = new Map((data.stale ?? []).map((s) => [s.id, s.gone]))
      const conflicts = data.conflicts ?? []
      const count = { all: notes.length, review: notes.filter((n) => !n.confirmed).length, confirmed: notes.filter((n) => n.confirmed).length }
      const shown = useMemo(() => notes.filter((n) => (filter === "all" || (filter === "confirmed") === n.confirmed) && matches(n, query)), [notes, filter, query])
      const bulk = shown.filter((n) => stateOf(n) === "review")
      const left = shown.filter((n) => stateOf(n) === "untrusted").length
      // What waits first, then newest first (the store's order)
      const group = (title, scope, about) => {
        const list = shown.filter((n) => (n.scope === "personal" ? "personal" : "project") === scope).sort((a, b) => a.confirmed - b.confirmed)
        return list.length ? h("section", { key: scope, className: "kh-page-sec", "aria-label": title }, h("h2", null, title, h("span", { className: "kh-page-dim" }, `${list.length} · ${about}`)), h("ul", { className: "kh-page-list" }, ...list.map((n) => h(Note, { key: n.id, note: n, act, inPrompt: used.has(n.id), live, gone: gone.get(n.id) })))) : null
      }
      if (!notes.length) return h("div", { className: "kh-page-empty" }, h("b", null, "No notes yet"), h("p", null, "When Kriya learns something worth keeping, like how this project runs its tests, it saves a note here for you to confirm."))
      return h(
        React.Fragment,
        null,
        live
          ? h(
              "details",
              { className: "kh-page-more" },
              h("summary", null, count.confirmed ? `${prompt.sent} of ${count.confirmed} notes are sent to a new session` : "New sessions here read no notes yet"),
              prompt.text ? h("pre", { className: "kh-page-pre", tabIndex: 0, "aria-label": "What the agent reads" }, prompt.text) : null,
              h("p", { className: "kh-page-dim" }, "Only confirmed notes, up to 2,000 characters. A session's first message decides: notes it is about come first, the newest others keep half the room, and one you mark Always is in every session. This is what goes out when it is about none of them. Everything else stays on this page: the agent can't read a note you haven't confirmed, except in the session that saved it."),
            )
          : h("div", { className: "kh-page-alert" }, h("span", null, "You're signed in, so the agent uses the memory you confirm in Kriya. These notes are for Standalone Mode.")),
        h(
          "div",
          { className: "kh-page-bar" },
          h("div", { className: "kh-page-seg kh-me-seg", role: "group", "aria-label": "Show" }, ...FILTERS.map(([id, label]) => h("button", { key: id, type: "button", "aria-pressed": filter === id, onClick: () => setFilter(id) }, `${label} ${count[id]}`))),
          h("input", { className: "kh-page-ctl kh-page-search", type: "search", placeholder: "Search notes", "aria-label": "Search notes", value: query, onChange: (e) => setQuery(e.target.value) }),
        ),
        bulk.length > 1
          ? h(
              "div",
              { className: "kh-page-alert" },
              h("span", null, `${plural(bulk.length, "note")} to review${left ? `, and ${left} untrusted that you confirm one by one` : ""}.`),
              h("button", { type: "button", className: "kh-page-btn", disabled: Boolean(busy), onClick: () => run("all", { action: "confirm-all", ids: bulk.map((n) => n.id) }, `Confirmed ${plural(bulk.length, "note")}.`) }, busy ? "Confirming…" : `Confirm these ${bulk.length}`),
            )
          : null,
        h(Problem, { error }),
        conflicts.length ? h(Conflicts, { key: "conflicts", list: conflicts }) : null,
        shown.length
          ? [group("This project", "project", "read first in this project"), group("Personal", "personal", "read in every project")]
          : h("div", { className: "kh-page-empty" }, h("b", null, "Nothing matches"), h("p", null, query ? `No ${filter === "all" ? "" : filter === "review" ? "waiting " : "confirmed "}note has “${query}”.` : "No notes in this view."), h("button", { type: "button", className: "kh-page-btn", onClick: () => (setQuery(""), setFilter("all")) }, "Show all notes")),
      )
    }

    function Rule({ text, act }) {
      const { busy, error, run } = useAct(act)
      const button = (name, label, body, done) => h("button", { type: "button", className: "kh-page-btn", disabled: Boolean(busy), onClick: () => run(name, { ...body, rule: text }, done) }, busy === name ? "Saving…" : label)
      return h(
        "li",
        { className: "kh-page-card wait" },
        h("p", { dir: "auto" }, text),
        h(Problem, { error }),
        h("div", { className: "kh-page-row" }, button("project", "Keep for this project", { action: "rule-confirm", scope: "project" }, "Kept for this project."), button("personal", "Keep everywhere", { action: "rule-confirm", scope: "personal" }, "Kept for every project."), h("button", { type: "button", className: "kh-page-btn quiet danger", disabled: Boolean(busy), onClick: () => run("dismiss", { action: "rule-dismiss", rule: text }, "Dismissed; it won't be proposed again.") }, "Dismiss")),
      )
    }

    function Eligible({ run: done, act }) {
      const { busy, error, run } = useAct(act)
      const [name, setName] = useState("")
      const submit = (e) => {
        e.preventDefault()
        run("draft", { action: "draft", session: done.session, name: name.trim() }, "Drafted. Review it below.")
      }
      return h(
        "li",
        { className: "kh-page-card" },
        h("h3", null, done.goal),
        h("p", { className: "kh-page-dim" }, `${plural(done.steps, "step")}, all verified${done.mode ? ` · ${done.mode} mode` : ""}`),
        h(Problem, { error }),
        h("form", { className: "kh-page-row", onSubmit: submit }, h("input", { className: "kh-page-ctl kh-page-search", "aria-label": `Skill name for ${done.goal}`, placeholder: "skill-name", required: true, value: name, onChange: (e) => setName(e.target.value) }), h("button", { type: "submit", className: "kh-page-btn", disabled: Boolean(busy) }, busy ? "Drafting…" : "Draft a skill")),
      )
    }

    function Draft({ draft, act }) {
      const { busy, error, run } = useAct(act)
      const [text, setText] = useState(draft.text)
      return h(
        "li",
        { className: "kh-page-card wait" },
        h("h3", null, draft.name),
        h("textarea", { className: "kh-page-ctl kh-me-draft", "aria-label": `Edit draft ${draft.name}`, value: text, onChange: (e) => setText(e.target.value) }),
        h(Problem, { error }),
        h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-page-btn primary", disabled: Boolean(busy), onClick: () => run("approve", { action: "draft-approve", name: draft.name, text }, `${draft.name} is now one of your skills.`) }, busy === "approve" ? "Approving…" : "Approve as a skill"), h(Sure, { label: "Discard", sure: "Discard for good", name: draft.name, disabled: Boolean(busy), onSure: () => run("discard", { action: "draft-discard", name: draft.name }, "Discarded.") })),
      )
    }

    /* ──────────────────────────────── page ──────────────────────────────── */

    function MemoryPage() {
      const [data, setData] = useState(null)
      const [project, setProject] = useState(null)
      const [error, setError] = useState("")
      const [note, setNote] = useState("")
      // The latest question asked: an answer for a project the person already left is dropped
      const asked = useRef(0)
      const refresh = useCallback(async () => {
        const mine = ++asked.current
        try {
          const next = await call(null, project ? `?project=${encodeURIComponent(project)}` : "")
          if (mine !== asked.current) return
          setData(next)
          setError("")
          if (next.project) setProject(next.project)
        } catch (e) {
          if (mine === asked.current) setError(e.message)
        }
      }, [project])
      useEffect(() => {
        const look = () => document.hidden || refresh()
        look()
        const timer = setInterval(look, REFRESH_MS)
        document.addEventListener("visibilitychange", look)
        return () => {
          asked.current++
          clearInterval(timer)
          document.removeEventListener("visibilitychange", look)
        }
      }, [refresh])
      const act = async (body, done) => {
        setNote("")
        await call({ project, ...body })
        if (done) setNote(done)
        await refresh()
      }
      const page = (head, ...children) =>
        h("section", { className: "kh-page", "aria-labelledby": "kh-me-title" }, h("div", { className: "kh-page-in" }, h("header", { className: "kh-page-head" }, h("div", null, h("h1", { id: "kh-me-title" }, "Memory"), h("p", { className: "kh-page-sub" }, "What Kriya wants to remember and learn. Nothing here reaches the agent until you confirm it.")), head), error ? h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, error), h("button", { type: "button", className: "kh-page-btn", onClick: refresh }, "Try again")) : null, h("p", { className: "kh-page-sr", role: "status" }, note), ...children))
      if (!data) return page(null, error ? null : h("div", { className: "kh-page-list", role: "status", "aria-label": "Loading memory" }, h("div", { className: "kh-page-skel" }), h("div", { className: "kh-page-skel" })))
      const s = data.switches
      const { proposed, confirmed, review } = data.rules
      const count = (n) => h("span", { className: "kh-page-dim" }, String(n))
      return page(
        data.projects.length ? h("select", { className: "kh-page-ctl kh-me-project", "aria-label": "Project", value: project ?? "", onChange: (e) => (setNote(""), setProject(e.target.value)) }, ...data.projects.map((p) => h("option", { key: p.id, value: p.id }, p.title))) : null,
        data.projects.length ? null : h("div", { className: "kh-page-empty" }, h("b", null, "Open a project first"), h("p", null, "Memory is kept per project. Open one from the sidebar or the Projects page.")),
        s.localMemory && data.project ? h(Notes, { key: data.project, data, act }) : null,
        data.project
          ? h(
              "section",
              { className: "kh-page-sec", "aria-label": "Rules" },
              h("h2", null, "Proposed rules", count(proposed.length)),
              proposed.length ? h("ul", { className: "kh-page-list" }, ...proposed.map((text) => h(Rule, { key: text, text, act }))) : h("p", { className: "kh-page-dim" }, s.rules2 ? "None now. Kriya proposes a rule when the same failure comes back, or when a fix is verified." : "None now. A failure seen twice becomes a proposal."),
              confirmed.length ? h("p", { className: "kh-page-dim" }, `${plural(confirmed.length, "rule")} kept for this project.`) : null,
              review.length ? h("details", { className: "kh-page-more" }, h("summary", null, `${plural(review.length, "rule")} unused for 60 days`), h("ul", null, ...review.map((r) => h("li", { key: r.text }, r.text)))) : null,
            )
          : null,
        s.skillDrafts
          ? h(
              "section",
              { className: "kh-page-sec", "aria-label": "Skills from verified runs" },
              h("h2", null, "Skills from verified runs", count(data.drafts.length + data.eligible.length)),
              ...data.offers.map((o) => h("div", { key: o.pattern, className: "kh-page-alert" }, h("span", null, `You've finished three or more ${o.mode} runs in ${o.area}. Consider saving the next one as a skill.`), h("button", { type: "button", className: "kh-page-btn quiet", onClick: () => act({ action: "offer-dismiss", pattern: o.pattern }).catch((e) => setError(e.message)) }, "Not now"))),
              data.drafts.length ? h("ul", { className: "kh-page-list" }, ...data.drafts.map((d) => h(Draft, { key: d.name, draft: d, act }))) : null,
              data.eligible.length ? h("ul", { className: "kh-page-list" }, ...data.eligible.map((r) => h(Eligible, { key: r.session, run: r, act }))) : null,
              data.drafts.length || data.eligible.length ? null : h("p", { className: "kh-page-dim" }, "None now. A run with three or more verified steps can be saved here as a skill."),
            )
          : null,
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

    return { apply, inject, MemoryPage, matches, API }
  },
})
