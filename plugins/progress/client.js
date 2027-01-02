// The Progress tab, browser half: a right-sidebar page showing what the
// Kriya loop did in this session, from its verified records (index.js):
// goal → plan → build → verify → verdict, each step with its status and
// attempts, and every check run with its exit code. Plain React and DSH's
// theme tokens; no DSH file is edited (HD-02).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-progress",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-progress"
    const KIND = "kriya-progress"
    const API = "api/kriya.progress"
    const CHECK_API = "api/kriya.progress.check"
    const REFRESH_MS = 3000
    const MAX_ATTEMPTS = 4
    // Harness 2.0 W18: with --runstrip, plugins/runstrip names the four tracks and adds each one's section; absent, nothing changes
    const tracks = () => globalThis.__kriyaTracks

    const CSS = `
.kh-pg { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; padding-bottom: 16px; }
.kh-pg-sec { padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-pg-sec:last-child { border-bottom: 0; }
.kh-pg-h { display: flex; align-items: center; justify-content: space-between; margin: 0 0 8px; font-size: 13px; font-weight: 560; color: var(--dsw-alias-label-secondary); }
.kh-pg-flow { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin: 2px 0 10px; }
.kh-pg-stage { font-size: 12px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-tertiary); }
.kh-pg-stage.done { color: var(--dsw-alias-label-secondary); }
.kh-pg-stage.now { color: var(--dsw-alias-link); border-color: currentColor; font-weight: 560; }
.kh-pg-arrow { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.kh-pg-verdict { display: inline-flex; align-items: center; gap: 6px; font-weight: 560; }
.kh-pg-verdict.verified { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-pg-verdict.failed, .kh-pg-verdict.blocked { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-pg-verdict.stale, .kh-pg-verdict.not-checked, .kh-pg-verdict.partial { color: var(--dsw-alias-state-warn-label); }
.kh-pg-goal { line-height: 1.45; margin: 6px 0 0; }
.kh-pg-check { margin-top: 6px; color: var(--dsw-alias-label-tertiary); }
.kh-pg .kh-pg-refused { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-pg-use { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.kh-pg-usebtn { min-width: 44px; min-height: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; font: inherit; font-size: 13px; display: inline-flex; align-items: center; gap: 6px; max-width: 100%; }
.kh-pg-usebtn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-pg-usebtn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-pg-usebtn:disabled { opacity: .6; cursor: default; }
.kh-pg-mono { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; }
.kh-pg-step { display: grid; grid-template-columns: 20px 1fr auto; gap: 8px; align-items: start; padding: 6px 0; }
.kh-pg-step + .kh-pg-step { border-top: 1px dashed var(--dsw-alias-border-l2); }
.kh-pg-ico { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 600; margin-top: 1px; border: 1.5px solid var(--dsw-alias-label-tertiary); color: var(--dsw-alias-label-tertiary); }
.kh-pg-ico.pass { border-color: var(--dsw-alias-state-success-primary); background: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-bg-layer-0, #fff); }
.kh-pg-ico.fail { border-color: var(--dsw-alias-state-warn-label); color: var(--dsw-alias-state-warn-label); }
.kh-pg-ico.blocked { border-color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-bg-layer-0, #fff); }
.kh-pg-ico.skipped { border-style: dashed; }
.kh-pg-ico.next { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); }
.kh-pg-ico.building { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); border-style: dotted; }
.kh-pg-title { font-weight: 500; }
.kh-pg-sub { color: var(--dsw-alias-label-tertiary); font-size: 12px; margin-top: 2px; line-height: 1.4; }
.kh-pg-tag { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.kh-pg-run { display: grid; grid-template-columns: 14px 1fr auto; gap: 8px; align-items: center; min-height: 28px; }
.kh-pg-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-error-primary); justify-self: center; }
.kh-pg-dot.pass { background: var(--dsw-alias-state-success-primary); }
.kh-pg-dim { color: var(--dsw-alias-label-tertiary); }
.kh-pg-val { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-pg-btn { min-width: 44px; min-height: 44px; margin: -12px -10px -12px 0; border: 0; border-radius: 10px; background: transparent; color: inherit; cursor: pointer; display: grid; place-items: center; }
.kh-pg-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-pg-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-pg-exp { margin-top: 8px; padding: 10px 0; border-top: 1px dashed var(--dsw-alias-border-l2); display: grid; gap: 8px; min-width: 0; }
.kh-pg-exp > .kh-pg-usebtn { justify-self: start; }
.kh-pg-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 8px; }
.kh-pg-pair > div { min-width: 0; }
.kh-pg-old { margin: 2px 0 0; padding: 8px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover); font: 12px/1.5 var(--ds-font-family-code, ui-monospace, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
.kh-pg-reword { flex: 1 1 100%; min-width: 0; display: grid; gap: 8px; margin-top: 6px; }
.kh-pg-field { display: grid; gap: 4px; }
.kh-pg-field textarea { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; resize: vertical; width: 100%; box-sizing: border-box; }
.kh-pg-field textarea:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-pg-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.kh-pg-cmd { display: block; overflow-wrap: anywhere; white-space: pre-wrap; user-select: all; }
.kh-pg-sent > summary { min-height: 44px; display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; overflow-wrap: anywhere; }
.kh-pg-sent > summary:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; border-radius: 8px; }
.kh-pg-sent ul { list-style: none; margin: 0 0 8px; padding: 0; max-height: 320px; overflow: auto; }
.kh-pg-sent li { padding: 4px 0; overflow-wrap: anywhere; }
.kh-pg-note { padding: 14px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.kh-pg-error { padding: 10px 14px; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    const svg = (paths, size = 16) =>
      h(
        "svg",
        { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        ...paths.map((d, i) => h("path", { key: i, d }))
      )
    const TabIcon = ({ size = 20 }) => svg(["M9 6h11", "M9 12h11", "M9 18h11", "M4 6l1 1 2-2", "M4 12l1 1 2-2", "M4 18h2"], size)
    const REFRESH = ["M20 11a8 8 0 1 0-2.3 5.7", "M20 4v7h-7"]

    const VERDICT = { verified: "Verified", partial: "Partly done", failed: "Failing", blocked: "Blocked", "not checked": "Not checked" }
    const STEP_ICON = { pass: "✓", fail: "!", blocked: "×", skipped: "–", built: "○", "not started": "", next: "›", building: "…" }
    // A builder at work: its run, steps so far, minutes and latest tool (live, from the loop)
    const buildingTag = (b) => `building · run ${b.attempt}`
    const buildingLine = (b) =>
      [`Builder at work: ${b.steps} step${b.steps === 1 ? "" : "s"}`, `${Math.max(0, Math.floor((Date.now() - b.startedAt) / 60_000))} min`, b.last && `last: ${b.last}`].filter(Boolean).join(" · ")

    /** Where the work stands: the stages a session moves through, and which one it is in */
    function stages(data) {
      const v = data.verdict
      const plan = data.plan
      const ran = data.runs.length > 0
      const allDone = plan ? plan.steps.every((s) => ["pass", "blocked", "skipped", "built"].includes(s.status)) : v.status === "verified"
      const building = plan?.steps.some((s) => s.building)
      const now = building ? 2 : v.status === "verified" && !v.stale ? 4 : allDone && ran ? 3 : ran ? (plan ? 2 : 3) : plan ? 1 : 0
      return { now, list: ["Goal", "Plan", "Build", "Verify", "Done"] }
    }

    function Flow({ data }) {
      const { now, list } = stages(data)
      return h(
        "div",
        { className: "kh-pg-flow", role: "list", "aria-label": "Where the work stands" },
        ...list.flatMap((label, i) => [
          i > 0 && h("span", { key: `a${i}`, className: "kh-pg-arrow", "aria-hidden": true }, "→"),
          h("span", { key: label, role: "listitem", className: `kh-pg-stage${i < now ? " done" : i === now ? " now" : ""}`, "aria-current": i === now ? "step" : undefined }, label),
        ])
      )
    }

    function Verdict({ v }) {
      if (!v.stale && v.status === "verified" && (["not_checked", "fail"].includes(v.gate) || ["unavailable", "incomplete"].includes(v.review)))
        return h("span", { className: "kh-pg-verdict partial" }, "Partial")
      const cls = v.stale ? "stale" : v.status.replace(" ", "-")
      return h("span", { className: `kh-pg-verdict ${cls}` }, v.stale ? "Changed since the last pass" : v.status === "verified" && v.starter ? `Starter check: ${v.starter} behaviour${v.starter === 1 ? "" : "s"}` : v.status === "verified" && v.approved ? `Verified with ${v.approved} expectation${v.approved === 1 ? "" : "s"} you approved` : VERDICT[v.status] ?? v.status)
    }

    function Steps({ plan }) {
      const next = plan.steps.find((s) => s.status === "not started" && (s.after ?? []).every((d) => ["pass", "built"].includes(plan.steps[d - 1]?.status)))
      return plan.steps.map((s) => {
        const state = s.building ? "building" : s === next ? "next" : s.status
        const tag = s.building
          ? buildingTag(s.building)
          : s.status === "fail"
            ? `attempt ${s.attempts} of ${MAX_ATTEMPTS} failed`
            : s.status === "pass"
              ? `passed${s.attempts > 1 ? ` on run ${s.attempts}` : ""}`
              : s.status === "blocked"
                ? `blocked after ${s.attempts}`
                : s.status === "skipped"
                  ? "skipped"
                  : s.status === "built"
                    ? "built, not checked"
                  : s === next
                    ? "next"
                    : ""
        return h(
          "div",
          { key: s.n, className: "kh-pg-step" },
          h("span", { className: `kh-pg-ico ${state}`, "aria-hidden": true }, STEP_ICON[state] ?? ""),
          h(
            "div",
            null,
            h("div", { className: "kh-pg-title" }, `${s.n}. ${s.title}`),
            h("div", { className: "kh-pg-sub" }, `Done when ${s.doneWhen}`),
            s.after?.length ? h("div", { className: "kh-pg-sub" }, `After step ${s.after.join(", ")}`) : null,
            s.building ? h("div", { className: "kh-pg-sub", role: "status" }, buildingLine(s.building)) : null
          ),
          h("span", { className: "kh-pg-tag", "aria-label": `Step ${s.n}: ${s.status}` }, tag)
        )
      })
    }

    // The exact names a request asks for, compared with the files by code (src/named.js). It never changes the verdict
    const NAMED = { waiting: ["", "", "not compared yet"], found: ["pass", "✓", "found"], missing: ["fail", "!", "differs"], struck: ["skipped", "–", "struck"] }
    function Named({ items, copies, busy, strike }) {
      const row = (key, [cls, mark, state], text, why, button) =>
        h("div", { key, className: "kh-pg-step" }, h("span", { className: `kh-pg-ico ${cls}`, "aria-hidden": true }, mark), h("div", { style: { minWidth: 0, overflowWrap: "anywhere" } }, text, h("div", { className: "kh-pg-sub" }, why ?? state)), button)
      return h(
        React.Fragment,
        null,
        ...items.map((i) =>
          row(
            `${i.kind} ${i.text}`,
            i.kind === "untouched" && i.state === "found" ? ["pass", "✓", "left as it is"] : NAMED[i.state] ?? NAMED.waiting,
            h("div", null, i.kind === "untouched" && "Leave as it is: ", h("span", { className: "kh-pg-mono" }, i.text), i.from === "plan" && h("span", { className: "kh-pg-dim" }, " · from the plan")),
            i.why,
            i.state === "struck" ? null : h("button", { type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => strike(i.text), "aria-label": `Strike ${i.text}`, title: "Only an example: don't look for it" }, "Strike")
          )
        ),
        ...copies.map((why) => row(why, NAMED.missing, h("div", null, "Written twice"), why))
      )
    }

    // What the mode had to show when the turn ended, looked at by code (src/exit-checks.js). "Not checked" is no pass
    const EXIT = { pass: ["pass", "✓", "shown"], failed: ["fail", "!", "not shown"], "not checked": ["skipped", "–", "not checked"] }
    function Exits({ exits }) {
      return h(
        React.Fragment,
        null,
        exits.stale && h("div", { className: "kh-pg-check" }, "The files changed since this look."),
        ...exits.results.map((r) => {
          const [cls, mark, state] = EXIT[r.state] ?? EXIT["not checked"]
          return h(
            "div",
            { key: r.name, className: "kh-pg-step" },
            h("span", { className: `kh-pg-ico ${cls}`, "aria-hidden": true }, mark),
            h(
              "div",
              { style: { minWidth: 0, overflowWrap: "anywhere" } },
              h("div", { className: "kh-pg-title" }, `${r.title}: ${state}`),
              h("div", { className: "kh-pg-sub" }, r.why),
              r.confirm?.length > 0 && h("div", { className: "kh-pg-sub" }, "To confirm, in neither the result nor the answer:"),
              ...(r.confirm ?? []).map((line) => h("div", { key: line, className: "kh-pg-sub kh-pg-mono" }, line))
            )
          )
        })
      )
    }

    // Tests the check passes only with: old beside new, and the person's Approve for exactly that change. What was
    // deleted, skipped or weakened stands apart, with no button (src/expectations.js)
    function Expectation({ e, busy, approve }) {
      const lines = (list, label) => h("pre", { className: "kh-pg-old", tabIndex: 0, "aria-label": `${label}, ${e.path}` }, list.join("\n") || " ")
      return h(
        "div",
        { className: "kh-pg-exp" },
        h("div", { style: { overflowWrap: "anywhere" } }, h("span", { className: "kh-pg-mono" }, e.path), h("div", { className: "kh-pg-sub" }, e.kind === "apart" ? e.why : e.approved ? "Approved by you" : e.kind === "new" ? "A new file: approve it only if a changed test uses it" : `${e.n} expectation${e.n === 1 ? "" : "s"}`)),
        ...(e.places ?? []).map((p) =>
          h(
            "div",
            { key: `${p.at} ${p.old.length}` },
            h("div", { className: "kh-pg-sub" }, `Line ${p.at}${p.test ? `, in ${p.test}` : ""}`),
            h("div", { className: "kh-pg-pair" }, h("div", null, h("div", { className: "kh-pg-sub" }, "Before"), lines(p.old, "Before")), h("div", null, h("div", { className: "kh-pg-sub" }, "Now"), lines(p.now, "Now")))
          )
        ),
        e.long ? h("div", { className: "kh-pg-sub" }, "Too long to read here: run kriya verify expectations in a terminal.") : null,
        e.hash && !e.approved ? h("button", { type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => approve(e.hash), "aria-label": `Approve exactly this change to ${e.path}` }, "Approve exactly this") : null
      )
    }
    function Expectations({ list, busy, approve }) {
      const apart = list.filter((e) => e.kind === "apart")
      const open = list.filter((e) => e.kind !== "apart")
      const all = (some) => some.map((e) => h(Expectation, { key: e.path, e, busy, approve }))
      return h(
        React.Fragment,
        null,
        open.length > 0 && h("div", { className: "kh-pg-check" }, open.every((e) => e.approved) ? apart.length > 0 ? "Approved. The files below still count as they were committed." : "Approved. Tell the agent to check again." : "The check passes only with these changed. Is this what you asked for? One more changed character needs your approval again."),
        ...all(open),
        apart.length > 0 && h("div", { className: "kh-pg-check" }, "Can't be approved here. Have the agent put these back, or commit them yourself if you want them:"),
        ...all(apart)
      )
    }

    // The person's own steps (src/steps.js): Kriya looks, and never runs one. "Checked" only where a look saw it
    const WAITING = { open: ["next", "›"], verified: ["pass", "✓"], said: ["building", "○"], ran: ["pass", "✓"] }
    function Waiting({ waiting, busy, act }) {
      return h(
        React.Fragment,
        null,
        ...waiting.steps.map((s, i) => {
          const [cls, mark] = WAITING[s.state] ?? WAITING.open
          const open = s.state === "open"
          return h(
            "div",
            { key: s.id, className: "kh-pg-step", style: { gridTemplateColumns: "20px 1fr" } },
            h("span", { className: `kh-pg-ico ${cls}`, "aria-hidden": true }, mark),
            h(
              "div",
              { style: { minWidth: 0, overflowWrap: "anywhere" } },
              h("code", { className: "kh-pg-mono kh-pg-cmd" }, s.command),
              h("div", { className: "kh-pg-sub" }, `Step ${i + 1}: ${s.label}. It ${s.why}.`),
              open && h("div", { className: "kh-pg-sub" }, `Before: ${s.before}`),
              open && h("div", { className: "kh-pg-sub" }, `After: ${s.after}`),
              open && s.note && h("div", { className: "kh-pg-sub", role: "status" }, `Last look: ${s.note}`),
              open &&
                h(
                  "div",
                  { className: "kh-pg-acts" },
                  h("button", { type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => act({ done: s.id }), "aria-label": `I did step ${i + 1}` }, "I did it"),
                  h("button", { type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => act({ drop: s.id }), "aria-label": `Step ${i + 1} isn't needed` }, "Not needed")
                )
            )
          )
        }),
        waiting.steps.some((s) => s.state === "open") && h("div", { className: "kh-pg-acts" }, h("button", { type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => act({ look: true }), title: "Read-only: Kriya never runs a step" }, "Look again"))
      )
    }

    // Is production still working (src/recheck.js)? A check nobody ran is never shown as a pass
    const STILL = { pass: ["pass", "✓"], fail: ["fail", "!"], waiting: ["skipped", "○"] }
    const Still = ({ still }) =>
      still.slots.map((s) => {
        const [cls, mark] = STILL[s.state] ?? ["fail", "?"]
        return h("div", { key: s.slot, className: "kh-pg-step", style: { gridTemplateColumns: "20px 1fr" } }, h("span", { className: `kh-pg-ico ${cls}`, "aria-hidden": true }, mark), h("div", { style: { minWidth: 0, overflowWrap: "anywhere" } }, `${s.slot[0].toUpperCase()}${s.slot.slice(1)} later: ${s.text}`))
      })

    // The project journal (src/journal.js): what this session decided, offered to the person, and what they kept
    function Entry({ e, mark, children }) {
      const [cls, sign] = mark
      const about = e.files.map((f) => `${f.path}${f.symbols.length ? ` (${f.symbols.join(", ")})` : ""}`).join(", ")
      return h(
        "div",
        { className: "kh-pg-step", style: { gridTemplateColumns: "20px 1fr" } },
        h("span", { className: `kh-pg-ico ${cls}`, "aria-hidden": true }, sign),
        h(
          "div",
          { style: { minWidth: 0, overflowWrap: "anywhere" } },
          h("div", null, e.stale && h("span", { className: "kh-pg-tag" }, "Stale"), e.stale ? " " : null, e.what),
          h("div", { className: "kh-pg-sub" }, `Why: ${e.why}`),
          ...e.rejected.map((r, i) => h("div", { key: i, className: "kh-pg-sub" }, `Rejected: ${r}`)),
          h("div", { className: "kh-pg-sub kh-pg-mono" }, about),
          (e.reworded || e.from === "page") && h("div", { className: "kh-pg-sub" }, [e.reworded && "Reworded by you", e.from === "page" && "From the page in Git"].filter(Boolean).join(" · ")),
          e.gone?.length > 0 && h("div", { className: "kh-pg-sub" }, `Gone since: ${e.gone.join(", ")}`),
          e.untrusted && h("div", { className: "kh-pg-sub" }, e.from === "page" ? "Someone else may have written this: read it with care." : "This session read text from outside (web pages, connectors): read this one with care."),
          h("div", { className: "kh-pg-acts" }, children)
        )
      )
    }
    // F4-04: the same decision in the person's own words, before it is kept
    function Reword({ e, busy, act, done }) {
      const [what, setWhat] = useState(e.what)
      const [why, setWhy] = useState(e.why)
      const field = (label, value, set) => h("label", { className: "kh-pg-field" }, h("span", { className: "kh-pg-sub" }, label), h("textarea", { rows: 2, maxLength: 200, value, disabled: busy, dir: "auto", onChange: (ev) => set(ev.target.value) }))
      return h(
        "form",
        { className: "kh-pg-reword", onSubmit: (ev) => (ev.preventDefault(), act({ keep: e.id, what, why })) },
        field("What was decided", what, setWhat),
        field("Why", why, setWhy),
        h("div", { className: "kh-pg-acts" }, h("button", { type: "submit", className: "kh-pg-usebtn", disabled: busy || !what.trim() || !why.trim() }, "Keep in my words"), h("button", { type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: done }, "Cancel"))
      )
    }
    function Offer({ e, busy, act, button }) {
      const [open, setOpen] = useState(false)
      return h(Entry, { e, mark: ["next", "›"] }, open ? h(Reword, { e, busy, act, done: () => setOpen(false) }) : [button("Keep", { keep: e.id }, e), h("button", { key: "reword", type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => setOpen(true), "aria-label": `Reword: ${e.what}` }, "Reword"), button("Drop", { decline: e.id }, e)])
    }
    function Journal({ journal, busy, act }) {
      const button = (label, what, e) => h("button", { key: label, type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => act(what), "aria-label": `${label}: ${e.what}` }, label)
      return h(
        React.Fragment,
        null,
        journal.error && h("div", { className: "kh-pg-check kh-pg-refused", role: "alert" }, journal.error),
        journal.offered.length > 0 && h("div", { className: "kh-pg-check" }, "Decided in this session. Keep one, and later sessions that work on these files are told. Nothing is kept until you say so."),
        ...journal.offered.map((e) => h(Offer, { key: e.id, e, busy, act, button })),
        journal.kept.length > 0 &&
          h(
            "details",
            { className: "kh-pg-sent", open: journal.kept.some((e) => e.stale) || undefined },
            h("summary", null, h("span", null, "Kept for this project"), h("span", { className: "kh-pg-tag" }, `${journal.kept.length}${journal.kept.some((e) => e.stale) ? `, ${journal.kept.filter((e) => e.stale).length} stale` : ""}`)),
            ...journal.kept.map((e) => h(Entry, { key: e.id, e, mark: e.stale ? ["building", "○"] : ["pass", "✓"] }, button("Forget", { forget: e.id }, e)))
          )
      )
    }

    // Which project files went to which model or connector (src/egress.js): names and hashes, never their text
    function Sent({ sent }) {
      return h(
        React.Fragment,
        null,
        ...sent.places.map((p) =>
          h(
            "details",
            { key: p.to, className: "kh-pg-sent" },
            h("summary", null, h("span", null, p.to), h("span", { className: "kh-pg-tag" }, `${p.count} file${p.count === 1 ? "" : "s"}`)),
            h("ul", null, ...p.files.map((f) => h("li", { key: `${f.path} ${f.sha256}` }, h("span", { className: "kh-pg-mono" }, f.path), h("div", { className: "kh-pg-sub" }, `sha256 ${f.sha256.slice(0, 12)} · ${time(f.at)}${f.how === "named" ? " · named by a tool call" : ""}`))), p.count > p.files.length && h("li", { className: "kh-pg-sub" }, `and ${p.count - p.files.length} more: run kriya sent in a terminal`))
          )
        ),
        h("div", { className: "kh-pg-sub" }, sent.note)
      )
    }

    const time = (iso) => {
      const d = new Date(iso)
      return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    }
    const secs = (ms) => (typeof ms === "number" ? (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`) : "")

    function Runs({ runs }) {
      return runs.map((r, i) =>
        h(
          React.Fragment,
          { key: `${r.at}-${i}` },
          h(
            "div",
            { className: "kh-pg-run", title: `${r.step}: ${r.status}, exit ${r.exitCode ?? "none"}` },
            h("span", { className: `kh-pg-dot ${r.status}`, "aria-hidden": true }),
            h("span", { className: "kh-pg-val" }, h("span", null, r.step), r.kind && h("span", { className: "kh-pg-dim" }, ` · ${r.kind}`), r.timedOut && h("span", { className: "kh-pg-dim" }, " · timed out")),
            h("span", { className: "kh-pg-dim kh-pg-mono" }, `${r.status === "pass" ? "exit 0" : `exit ${r.exitCode ?? "–"}`} · ${secs(r.durationMs)} · ${time(r.at)}`)
          ),
          // H4-32: a line of its own, since the row above cuts long text off
          r.flaky && h("div", { className: "kh-pg-sub", style: { overflowWrap: "anywhere" } }, r.flaky)
        )
      )
    }

    function ProgressBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [refused, setRefused] = useState("") // why the last pick didn't take; polling never clears it
      const [unapproved, setUnapproved] = useState("") // the same for an approval

      const load = useCallback(async () => {
        if (!sessionId) return
        try {
          const response = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, { credentials: "same-origin" })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
          setData(body)
          setError(null)
        } catch (e) {
          setError(e.message === "Failed to fetch" ? "Kriya Harness isn't answering; is it still running?" : e.message)
        }
      }, [sessionId])

      // The person picks one of the checks the harness found: from now on every step is judged by it
      const useCheck = useCallback(
        async (command) => {
          setBusy(true)
          setRefused("")
          try {
            const response = await fetch(CHECK_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, command }) })
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
            await load()
          } catch (e) {
            setRefused(e.message)
          } finally {
            setBusy(false)
          }
        },
        [sessionId, load]
      )

      // An item Kriya read from the request that was only an example: never looked for again
      const strike = useCallback(
        async (text) => {
          setBusy(true)
          setRefused("")
          try {
            const response = await fetch(CHECK_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, strike: text }) })
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
            await load()
          } catch (e) {
            setError(e.message)
          } finally {
            setBusy(false)
          }
        },
        [sessionId, load]
      )

      // The person accepts one changed test, by the hash of what this page shows
      const approve = useCallback(
        async (hash) => {
          setBusy(true)
          setUnapproved("")
          try {
            const response = await fetch(CHECK_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, approve: hash }) })
            const body = await response.json().catch(() => ({}))
            await load()
            if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
          } catch (e) {
            setUnapproved(e.message)
          } finally {
            setBusy(false)
          }
        },
        [sessionId, load]
      )

      // The person's own steps: look again, I did it, not needed
      const [notDone, setNotDone] = useState("")
      const act = useCallback(
        async (what) => {
          setBusy(true)
          setNotDone("")
          try {
            const response = await fetch(CHECK_API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, ...what }) })
            const body = await response.json().catch(() => ({}))
            await load()
            if (!response.ok) throw new Error(body.error || `Kriya answered ${response.status}.`)
          } catch (e) {
            setNotDone(e.message)
          } finally {
            setBusy(false)
          }
        },
        [sessionId, load]
      )

      useEffect(() => {
        if (!visible) return
        load()
        const timer = setInterval(() => document.hidden || load(), REFRESH_MS)
        return () => clearInterval(timer)
      }, [visible, load])

      if (!sessionId) return h("div", { className: "kh-pg-note" }, "Start or open a session to see its progress.")
      if (error && !data) return h("div", { className: "kh-pg-error", role: "alert" }, error)
      if (!data) return h("div", { className: "kh-pg-note" }, "Loading…")
      const refresh = h("button", { type: "button", className: "kh-pg-btn", onClick: load, "aria-label": "Refresh the progress", title: "Refresh" }, svg(REFRESH))
      return h(
        "div",
        { className: "kh-pg" },
        error && h("div", { className: "kh-pg-error", role: "alert" }, error),
        h(
          "section",
          { className: "kh-pg-sec", "aria-label": "Verdict" },
          h("h3", { className: "kh-pg-h" }, tracks()?.title[KIND] ?? "Progress", refresh),
          h(Flow, { data }),
          h(Verdict, { v: data.verdict }),
          data.verdict.check && h("div", { className: "kh-pg-check" },
            ["check", "gate", "review"].map(key => key[0].toUpperCase() + key.slice(1) + " " + String(data.verdict[key] ?? "off").replaceAll("_", " ")).join(" · ")),
          data.plan && h("p", { className: "kh-pg-goal" }, data.plan.goal),
          h(
            "div",
            { className: "kh-pg-check" },
            data.check
              ? h(React.Fragment, null, "Checked by ", h("span", { className: "kh-pg-mono" }, data.check.command), data.check.auto ? h("span", { className: "kh-pg-dim" }, ` · ${data.check.source}; pick another below to change it`) : null)
              : data.suggestions?.length
                ? "No check confirmed, so no step can pass. Pick the command that proves the work, and every step is judged by it:"
                : "No check confirmed for this project: run kriya verify use \"<command>\" in a terminal."
          ),
          (!data.check || data.check.auto) &&
            data.suggestions?.length > 0 &&
            h(
              "div",
              { className: "kh-pg-use", role: "group", "aria-label": "Checks found for this project" },
              ...data.suggestions.map((s) =>
                h(
                  "button",
                  { key: s.command, type: "button", className: "kh-pg-usebtn", disabled: busy, onClick: () => useCheck(s.command), title: `Found in ${s.source}` },
                  "Use ",
                  h("span", { className: "kh-pg-mono" }, s.command)
                )
              )
            ),
          refused && h("div", { className: "kh-pg-check kh-pg-refused", role: "alert" }, `Couldn't use that check: ${refused}`),
          data.verdict.touched && h("div", { className: "kh-pg-check" }, `The passing work changed test or check files: ${data.verdict.touched.join(", ")}.`)
        ),
        data.stillWorking &&
          h("section", { className: "kh-pg-sec", "aria-label": "Still working?" }, h("h3", { className: "kh-pg-h" }, "Still working?"), h("div", { className: "kh-pg-sub" }, `${data.stillWorking.host}, commit ${data.stillWorking.commit.slice(0, 7)}`), h(Still, { still: data.stillWorking })),
        data.waiting &&
          h(
            "section",
            { className: "kh-pg-sec", "aria-label": "Your steps" },
            h("h3", { className: "kh-pg-h" }, `${data.waiting.text[0].toUpperCase()}${data.waiting.text.slice(1)}`),
            h(Waiting, { waiting: data.waiting, busy, act }),
            notDone && h("div", { className: "kh-pg-check kh-pg-refused", role: "alert" }, notDone)
          ),
        data.journal &&
          h(
            "section",
            { className: "kh-pg-sec", "aria-label": "Project journal" },
            h("h3", { className: "kh-pg-h" }, "Project journal"),
            h(Journal, { journal: data.journal, busy, act }),
            !data.waiting && notDone && h("div", { className: "kh-pg-check kh-pg-refused", role: "alert" }, notDone)
          ),
        data.expectations?.length > 0 &&
          h("section", { className: "kh-pg-sec", "aria-label": "Changed expectations" }, h("h3", { className: "kh-pg-h" }, "Changed expectations"), h(Expectations, { list: data.expectations, busy, approve }), unapproved && h("div", { className: "kh-pg-check kh-pg-refused", role: "alert" }, `Not approved: ${unapproved}`)),
        data.plan
          ? h("section", { className: "kh-pg-sec", "aria-label": "Plan" }, h("h3", { className: "kh-pg-h" }, `Plan · ${data.plan.steps.length} step${data.plan.steps.length === 1 ? "" : "s"}${data.earlierPlans ? ` · plan ${data.earlierPlans + 1}` : ""}`), h(Steps, { plan: data.plan }))
          : h("section", { className: "kh-pg-sec" }, h("h3", { className: "kh-pg-h" }, "Plan"), h("div", { className: "kh-pg-dim" }, "No plan: the agent plans with kriya_plan when a task has several parts.")),
        data.exits && h("section", { className: "kh-pg-sec", "aria-label": "At the end of the turn" }, h("h3", { className: "kh-pg-h" }, `At the end of the turn · ${data.exits.mode}`), h(Exits, { exits: data.exits })),
        (data.named?.length > 0 || data.copies?.length > 0) &&
          h(
            "section",
            { className: "kh-pg-sec", "aria-label": "Named in your request" },
            h("h3", { className: "kh-pg-h" }, "Named in your request"),
            h(Named, { items: data.named ?? [], copies: data.copies ?? [], busy, strike })
          ),
        h(
          "section",
          { className: "kh-pg-sec", "aria-label": "Check runs" },
          h("h3", { className: "kh-pg-h" }, `Check runs${data.runs.length ? ` · ${data.runs.length}` : ""}`),
          data.runs.length ? h(Runs, { runs: data.runs }) : h("div", { className: "kh-pg-dim" }, "None yet. Only these runs decide whether the work passes.")
        ),
        data.sent && h("section", { className: "kh-pg-sec", "aria-label": "What left this computer" }, h("h3", { className: "kh-pg-h" }, "What left this computer"), h(Sent, { sent: data.sent })),
        tracks() && h(tracks().Proof, { sessionId })
      )
    }

    // Another session is another page: nothing of the last one's stays, and a late answer for it lands nowhere
    const perSession = (Body) => (props) => h(Body, { ...props, key: props.sessionId ?? "" })

    const definition = {
      id: PLUGIN,
      kind: KIND,
      priority: "extension",
      title: () => tracks()?.title[KIND] ?? "Progress",
      guide: [{ id: "progress", get order() { return tracks()?.order[KIND] ?? 6 }, title: () => tracks()?.title[KIND] ?? "Progress", description: () => "Goal, plan, each step's check and the verdict", icon: TabIcon }],
    }

    const inject = ["slots", "sidebarRightTabs"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-progress: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-progress: type")
      ctx.effect(
        () => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, perSession(ProgressBody))),
        "kriya-progress: body"
      )
    }

    return { apply, inject, ProgressBody, definition, API, stages }
  },
})
