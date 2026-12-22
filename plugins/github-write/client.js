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
.kh-gw-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 16px; margin: 0; }
.kh-gw-kv dt { color: var(--dsw-alias-label-secondary); }
.kh-gw-kv dd { margin: 0; overflow-wrap: anywhere; }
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
    const field = (label, control) => h("label", { className: "kh-page-field" }, h("span", null, label), control)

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
        "section",
        { className: "kh-page", "aria-label": "Post to GitHub" },
        h(
          "div",
          { className: "kh-page-in" },
          h("header", { className: "kh-page-head" }, h("div", null, h("h1", null, "Post to GitHub"), h("p", { className: "kh-page-sub" }, "Write on a pull request with your own gh login. You see exactly what will be sent before anything is posted. Kriya never merges, closes, deletes branches or force-pushes."))),
          readOnly ? h("div", { className: "kh-page-alert", role: "status" }, h("span", null, "Kriya was started in Read only mode, so nothing is posted from here.")) : null,
          error ? h("div", { className: "kh-page-alert bad", role: "alert" }, h("span", null, error)) : null,
          done ? h("div", { className: "kh-page-alert", role: "status" }, h("span", null, done)) : null,
          shown
            ? h(
                "section",
                { className: "kh-page-card wait", "aria-label": "Exactly what will be sent" },
                h("h2", null, shown.what),
                h("dl", { className: "kh-gw-kv" }, h("dt", null, "Where"), h("dd", null, shown.where), h("dt", null, "Length"), h("dd", null, `${shown.chars} characters`)),
                h("pre", { className: "kh-page-pre", tabIndex: 0 }, shown.body),
                h("p", { className: "kh-page-dim" }, "Approval code ", h("code", null, shown.hash.slice(0, 12)), ". Any change to the text needs a new preview."),
                h("div", { className: "kh-page-row" }, h("button", { type: "button", className: "kh-page-btn primary", disabled: busy || readOnly, onClick: post }, busy ? "Posting…" : "Post exactly this"), h("button", { type: "button", className: "kh-page-btn", disabled: busy, onClick: () => setShown(null) }, "Edit")),
              )
            : h(
                "form",
                { className: "kh-page-card", "aria-label": "What to post", onSubmit: (e) => (e.preventDefault(), previewIt()) },
                h(
                  "div",
                  { className: "kh-page-grid" },
                  field("What", h("select", { className: "kh-page-ctl", value: form.action, onChange: set("action") }, ...ACTIONS.map(([v, l]) => h("option", { key: v, value: v }, l)))),
                  field("Repository (owner/name)", h("input", { className: "kh-page-ctl", required: true, value: form.repo, onChange: set("repo"), placeholder: "octo-org/app", spellCheck: false })),
                  field("Pull request number", h("input", { className: "kh-page-ctl", required: true, value: form.pr, onChange: set("pr"), inputMode: "numeric" })),
                  form.action === "reply_review_comment" ? field("Review comment id", h("input", { className: "kh-page-ctl", required: true, value: form.commentId, onChange: set("commentId"), inputMode: "numeric" })) : null,
                  form.action === "submit_pr_review" ? field("Review", h("select", { className: "kh-page-ctl", value: form.event, onChange: set("event") }, ...EVENTS.map(([v, l]) => h("option", { key: v, value: v }, l)))) : null,
                ),
                form.action === "submit_pr_review" && form.event === "APPROVE" ? field(`To approve, type: approve #${form.pr || "<number>"}`, h("input", { className: "kh-page-ctl", value: form.confirm, onChange: set("confirm"), spellCheck: false, autoComplete: "off" })) : null,
                field(form.body.length > 12000 ? `Text (${16000 - form.body.length} characters left)` : "Text", h("textarea", { className: "kh-page-ctl", value: form.body, onChange: set("body"), maxLength: 16000 })),
                h("div", { className: "kh-page-row" }, h("button", { type: "submit", className: "kh-page-btn primary", disabled: busy || !form.body.trim() }, busy ? "Preparing…" : "Preview")),
              ),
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
