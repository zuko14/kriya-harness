// GitHub pull request writes, browser half (Harness 3.1, switch github-write; Kriya-Tavi REAUDIT HXR-71): a
// left-sidebar page "Post to GitHub", apart from the Review page, which stays read-only (HXT-GH-04). The person
// writes a comment, a reply to a review comment or a review; "Preview" shows exactly what would be sent (repo,
// pull request, action, approval hash, size, full text); only "Post exactly this" sends it, and only while the
// hash still matches. APPROVE needs the person's own words "approve #<pr>". Repo and pull request are filled
// from the Review route when it answers. Off unless KRIYA_GITHUB_WRITE=on (the row is disabled).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-github-write",
  factory: (require) => {
    const React = require("react")
    const { useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-github-write"
    const PANEL_ID = "kriya-github-write"
    const API = "api/kriya.github-write"
    const REVIEW_API = "api/kriya.review"
    const ACTIONS = [
      ["post_pr_comment", "Comment on the pull request"],
      ["reply_review_comment", "Reply to a review comment"],
      ["submit_pr_review", "Submit a review"],
    ]
    const EVENTS = [
      ["COMMENT", "Comment"],
      ["REQUEST_CHANGES", "Request changes"],
      ["APPROVE", "Approve"],
    ]

    const CSS = `
.kh-gw { height: 100%; overflow: auto; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-gw-in { max-width: 760px; margin: 0 auto; padding: 20px 16px 40px; display: flex; flex-direction: column; gap: 12px; }
.kh-gw h1 { margin: 0; font-size: 20px; }
.kh-gw-dim { color: var(--dsw-alias-label-secondary); font-size: 12px; margin: 0; }
.kh-gw-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kh-gw-field > span { font-weight: 600; font-size: 12px; }
.kh-gw-ctl { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; min-width: 0; max-width: 100%; box-sizing: border-box; }
textarea.kh-gw-ctl { width: 100%; min-height: 120px; resize: vertical; }
.kh-gw-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.kh-gw-btn { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid currentColor; background: transparent; color: var(--dsw-alias-link); font: inherit; cursor: pointer; }
.kh-gw-btn.primary { background: var(--dsw-alias-button-primary-fill); border-color: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.kh-gw-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.kh-gw-ctl:focus-visible, .kh-gw-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-gw-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-gw-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.kh-gw-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 12px; margin: 0; }
.kh-gw-kv dt { color: var(--dsw-alias-label-secondary); }
.kh-gw-kv dd { margin: 0; overflow-wrap: anywhere; }
.kh-gw-exact { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; padding: 10px; border-radius: 8px; border: 1px dashed var(--dsw-alias-border-l2); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; max-height: 320px; overflow: auto; }
.kh-gw-err { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary)); font-size: 12px; margin: 0; }
.kh-gw-ok { color: var(--dsw-alias-label-secondary); font-size: 12px; margin: 0; overflow-wrap: anywhere; }
`
    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    async function call(method, body) {
      const response = await fetch(API, { method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined })
      const value = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(value.error || `Kriya answered ${response.status}.`)
      return value
    }
    const repoOf = (url) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(String(url ?? ""))?.[1] ?? ""
    const field = (label, control) => h("label", { className: "kh-gw-field" }, h("span", null, label), control)

    function WritePage() {
      const [info, setInfo] = useState(null)
      const [form, setForm] = useState({ action: "post_pr_comment", repo: "", pr: "", commentId: "", event: "COMMENT", confirm: "", body: "" })
      const [shown, setShown] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [done, setDone] = useState(null)
      useEffect(() => {
        call("GET").then(setInfo).catch((err) => setError(err.message))
        fetch(REVIEW_API, { credentials: "same-origin" })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => d?.number && setForm((f) => ({ ...f, repo: f.repo || repoOf(d.url), pr: f.pr || String(d.number) })))
          .catch(() => {}) // the Review route is optional here (review-loop may be off): the person types repo and number
      }, [])
      const set = (key) => (e) => (setForm({ ...form, [key]: e.target.value }), setShown(null), setDone(null))
      const write = () => ({ action: form.action, repo: form.repo.trim(), pr: Number(form.pr), body: form.body, ...(form.action === "reply_review_comment" && { commentId: Number(form.commentId) }), ...(form.action === "submit_pr_review" && { event: form.event, ...(form.event === "APPROVE" && { confirm: form.confirm }) }) })
      const act = (body, then) => {
        setBusy(true)
        setError(null)
        call("POST", body)
          .then(then)
          .catch((err) => setError(err.message))
          .finally(() => setBusy(false))
      }
      const previewIt = () => act({ action: "preview", write: write() }, (v) => setShown({ ...v.preview, write: write() }))
      const post = () => act({ action: "execute", write: shown.write, hash: shown.hash }, (v) => (setDone(v.url ? `Posted: ${v.url}` : "Posted (gh reported no address)."), setShown(null), setForm({ ...form, body: "", confirm: "" })))
      const readOnly = info?.readOnly
      return h(
        "div",
        { className: "kh-gw" },
        h(
          "div",
          { className: "kh-gw-in" },
          h("h1", null, "Post to GitHub"),
          h("p", { className: "kh-gw-dim" }, "Write to a pull request through your own gh login. You see exactly what will be sent before anything is posted. Kriya never merges, closes, deletes branches or force-pushes."),
          readOnly ? h("p", { className: "kh-gw-err", role: "status" }, "Kriya was started in Read only mode: nothing is posted from here.") : null,
          h(
            "div",
            { className: "kh-gw-grid" },
            field("What", h("select", { className: "kh-gw-ctl", value: form.action, onChange: set("action") }, ...ACTIONS.map(([v, l]) => h("option", { key: v, value: v }, l)))),
            field("Repository (owner/name)", h("input", { className: "kh-gw-ctl", value: form.repo, onChange: set("repo"), placeholder: "octo-org/app", spellCheck: false })),
            field("Pull request number", h("input", { className: "kh-gw-ctl", value: form.pr, onChange: set("pr"), inputMode: "numeric" })),
            form.action === "reply_review_comment" ? field("Review comment id", h("input", { className: "kh-gw-ctl", value: form.commentId, onChange: set("commentId"), inputMode: "numeric" })) : null,
            form.action === "submit_pr_review" ? field("Review", h("select", { className: "kh-gw-ctl", value: form.event, onChange: set("event") }, ...EVENTS.map(([v, l]) => h("option", { key: v, value: v }, l)))) : null,
          ),
          form.action === "submit_pr_review" && form.event === "APPROVE" ? field(`To approve, type: approve #${form.pr || "<number>"}`, h("input", { className: "kh-gw-ctl", value: form.confirm, onChange: set("confirm"), spellCheck: false, autoComplete: "off" })) : null,
          field(`Text (${form.body.length} / 16000)`, h("textarea", { className: "kh-gw-ctl", value: form.body, onChange: set("body"), maxLength: 16000 })),
          h("div", { className: "kh-gw-row" }, h("button", { className: "kh-gw-btn", disabled: busy || !form.body.trim(), onClick: previewIt }, "Preview")),
          error ? h("p", { className: "kh-gw-err", role: "alert" }, error) : null,
          done ? h("p", { className: "kh-gw-ok", role: "status" }, done) : null,
          shown
            ? h(
                "section",
                { className: "kh-gw-card", "aria-label": "Exactly what will be sent" },
                h("b", null, shown.what),
                h("dl", { className: "kh-gw-kv" }, h("dt", null, "Where"), h("dd", null, shown.where), h("dt", null, "Approval"), h("dd", null, shown.hash.slice(0, 12)), h("dt", null, "Size"), h("dd", null, `${shown.chars} characters`)),
                h("pre", { className: "kh-gw-exact" }, shown.body),
                h("div", { className: "kh-gw-row" }, h("button", { className: "kh-gw-btn primary", disabled: busy || readOnly, onClick: post }, "Post exactly this"), h("button", { className: "kh-gw-btn", disabled: busy, onClick: () => setShown(null) }, "Edit")),
              )
            : null,
        ),
      )
    }

    function WriteIcon({ size = 20 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-label": "Post to GitHub" }, h("path", { d: "M4 5h16v11H9l-5 4z" }), h("path", { d: "M8 10h8M8 13h5" }))
    }

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-github-write: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, WritePage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.96, label: "Post to GitHub" }, WriteIcon))
    }

    return { apply, inject, WritePage, API }
  },
})
