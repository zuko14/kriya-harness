// The MCP page, browser half (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md):
// an "MCP" row in the sidebar and its page. Your servers with their live
// state, trust and switch; Playwright as a one-click preset; a form for any
// other server. Every write is the person's click. Brand tokens only; every
// target 44 px; colour never the only signal.
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-mcp-servers",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-mcp-servers"
    const PANEL_ID = "kriya-mcp-servers"
    const API = { list: "api/kriya.mcp.servers", add: "api/kriya.mcp.add", update: "api/kriya.mcp.update", remove: "api/kriya.mcp.remove", searchKey: "api/kriya.search.key", searchClear: "api/kriya.search.clear", serverKey: "api/kriya.mcp.key", login: "api/kriya.mcp.login", logout: "api/kriya.mcp.logout", accept: "api/kriya.mcp.accept" }
    const POLL_MS = 2500

    const CSS = `
.kh-mp { height: 100%; overflow: auto; box-sizing: border-box; padding: clamp(20px, 4vw, 40px) clamp(16px, 4vw, 48px) 56px; color: var(--dsw-alias-label-primary); font-size: 14px; }
.kh-mp-in { max-width: 920px; margin: 0 auto; }
.kh-mp * { box-sizing: border-box; }
.kh-mp-title { margin: 0 0 8px; font-family: var(--dsw-font-family-brand); font-size: 30px; line-height: 36px; font-weight: 420; font-variation-settings: "opsz" 72, "SOFT" 80; letter-spacing: -0.016em; text-wrap: balance; }
.kh-mp-sub { margin: 0; max-width: 62ch; color: var(--dsw-alias-label-secondary); line-height: 1.55; text-wrap: pretty; }
.kh-mp-h2 { margin: 32px 0 12px; font-size: 13px; line-height: 20px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.kh-mp-card { margin-bottom: 12px; padding: 16px 18px; border-radius: 18px; background: var(--kh-chip, var(--dsw-alias-bg-layer-1)); box-shadow: var(--kh-rim, inset 0 0 0 1px var(--dsw-alias-border-l3)); }
.kh-mp-row { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; justify-content: space-between; }
.kh-mp-name { font-weight: 600; font-size: 15px; min-width: 0; overflow-wrap: anywhere; }
.kh-mp-what { color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; margin-top: 4px; }
.kh-mp-state { font-variant-numeric: tabular-nums; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; min-height: 26px; padding: 0 10px; border-radius: 999px; font-size: 12.5px; box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); color: var(--dsw-alias-label-secondary); }
.kh-mp-state[data-state="connected"] { color: var(--dsw-alias-link); box-shadow: inset 0 0 0 1px var(--dsw-alias-link); }
.kh-mp-state[data-state="failed"] { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); box-shadow: inset 0 0 0 1px var(--dsw-alias-state-error-primary); }
.kh-mp-state[data-state="connecting"], .kh-mp-state[data-state="waiting"], .kh-mp-state[data-state="needs-key"] { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); box-shadow: inset 0 0 0 1px var(--dsw-alias-state-warn-primary); }
.kh-mp-err { margin: 8px 0 0; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); font-size: 12.5px; overflow-wrap: anywhere; }
.kh-mp-tools { margin-top: 10px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.kh-mp-ctl { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
.kh-mp button, .kh-mp select, .kh-mp input, .kh-mp textarea { min-height: 44px; min-width: 44px; border-radius: 12px; font: inherit; color: var(--dsw-alias-label-primary); }
.kh-mp button { padding: 0 14px; border: 0; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); cursor: pointer; }
.kh-mp button.primary { background: var(--dsw-alias-link); color: var(--dsw-alias-label-primary-foreground, #fff); box-shadow: none; font-weight: 600; }
.kh-mp button.danger { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-mp button:disabled { opacity: .55; cursor: default; }
.kh-mp select, .kh-mp input, .kh-mp textarea { padding: 0 12px; border: 0; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3); }
.kh-mp textarea { padding: 10px 12px; min-height: 88px; width: 100%; font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12.5px; }
.kh-mp input { width: 100%; }
.kh-mp :is(button, select, input, textarea):focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-mp-form { display: grid; gap: 10px; max-width: 640px; }
.kh-mp-form label { display: grid; gap: 4px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.kh-mp-note { color: var(--dsw-alias-label-secondary); line-height: 1.55; font-size: 13px; text-wrap: pretty; }
.kh-mp-alert { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-mp-more { margin-top: 10px; }
.kh-mp-more > summary { display: inline-flex; align-items: center; min-height: 44px; color: var(--dsw-alias-label-secondary); font-size: 13px; cursor: pointer; border-radius: 10px; }
.kh-mp-more > summary:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.kh-mp-more[open] > summary { color: var(--dsw-alias-label-primary); }
.kh-mp-keys { display: grid; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
.kh-mp-key { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.kh-mp-key > code { font-family: var(--dsw-font-code, ui-monospace, monospace); font-size: 12.5px; min-width: 7em; }
.kh-mp-key input { flex: 1 1 14em; width: auto; }
.kh-mp-key .kh-mp-set { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
@media (max-width: 767px) { .kh-mp { padding: 20px 16px; } .kh-mp-title { font-size: 26px; line-height: 32px; } .kh-mp-ctl > * { flex: 1 1 auto; } }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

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
      return { ...state, reload, set: (data) => setState({ data, error: null }) }
    }

    const STATE = {
      connected: (s) => `✓ connected · ${s.tools} tool${s.tools === 1 ? "" : "s"}`,
      connecting: () => "◐ starting…",
      waiting: () => "◐ starting…",
      failed: () => "× not connected",
      "needs-key": (s) => (s.error?.includes("sign in") ? "○ needs you to sign in" : `○ waiting for its ${s.error?.includes("(token)") ? "token" : "key"}`),
      off: () => "○ off",
    }

    /** One key of one server: set (last four shown) or a field to paste it. Never the value. */
    function KeyRow({ s, k, busy, act }) {
      const [value, setValue] = useState("")
      const id = `kh-mp-key-${s.id}-${k.name}`
      const label = k.name === "token" ? "Token" : k.name
      return h(
        "form",
        { className: "kh-mp-key", onSubmit: (e) => (e.preventDefault(), act(API.serverKey, { id: s.id, name: k.name, value }).then((ok) => ok && setValue(""))) },
        h("label", { htmlFor: id }, h("code", null, label)),
        k.set ? h("span", { className: "kh-mp-set" }, `set · ends in ${k.last4}`) : null,
        h("input", { id, type: "password", value, onChange: (e) => setValue(e.target.value), placeholder: k.set ? "Paste a new one to replace it" : "Paste it here", autoComplete: "off", spellCheck: false }),
        h("button", { type: "submit", disabled: busy || !value.trim() }, k.set ? "Replace" : "Save"),
        k.set && h(Sure, { sure: "Remove this key", name: `${k.name} of ${s.name ?? s.id}`, disabled: busy, onSure: () => act(API.serverKey, { id: s.id, name: k.name, value: "" }) })
      )
    }

    /** A removal takes two clicks: the button first says what it will do; looking away or five seconds put it back */
    function Sure({ sure, name, disabled, onSure }) {
      const [asked, setAsked] = useState(false)
      useEffect(() => {
        if (!asked) return
        const timer = setTimeout(() => setAsked(false), 5000)
        return () => clearTimeout(timer)
      }, [asked])
      return h("button", { type: "button", className: "danger", disabled, "aria-label": `${asked ? sure : "Remove"}: ${name}`, onBlur: () => setAsked(false), onClick: () => (asked ? (setAsked(false), onSure()) : setAsked(true)) }, asked ? sure : "Remove")
    }

    // H4-20: at most so many paid calls, or so much, in one session. Each call still asks
    function Limit({ s, busy, act }) {
      const amount = s.limit?.micros === undefined ? "" : String(s.limit.micros / 1e6)
      const [calls, setCalls] = useState(s.limit?.calls === undefined ? "" : String(s.limit.calls))
      const [spend, setSpend] = useState(amount)
      const id = `kh-mp-limit-${s.id}`
      const now = [s.limit?.calls !== undefined && `${s.limit.calls} paid call${s.limit.calls === 1 ? "" : "s"}`, amount && `${amount} spent`].filter(Boolean).join(" and ")
      return h(
        "form",
        { className: "kh-mp-keys", onSubmit: (e) => (e.preventDefault(), act(API.update, { id: s.id, limit: calls.trim() || spend.trim() ? { calls, amount: spend } : null })) },
        h("div", { className: "kh-mp-note", role: "status" }, now ? `Limit for one session: at most ${now}.` : "No limit for one session. Set one, and Kriya refuses the next paid call past it."),
        h(
          "div",
          { className: "kh-mp-key" },
          h("label", { htmlFor: `${id}-calls` }, "Paid calls"),
          h("input", { id: `${id}-calls`, value: calls, onChange: (e) => setCalls(e.target.value), inputMode: "numeric", placeholder: "e.g. 5", autoComplete: "off", style: { flex: "0 1 7em" } }),
          h("label", { htmlFor: `${id}-spend` }, "Amount"),
          h("input", { id: `${id}-spend`, value: spend, onChange: (e) => setSpend(e.target.value), inputMode: "decimal", placeholder: "optional", autoComplete: "off", "aria-describedby": `${id}-help`, style: { flex: "0 1 8em" } }),
          h("button", { type: "submit", disabled: busy }, "Save limit")
        ),
        h("div", { id: `${id}-help`, className: "kh-mp-note" }, "The amount counts only what the service reports in its answers; the number of calls always holds. Empty both to have no limit.")
      )
    }

    function Server({ s, busy, act }) {
      const st = s.status ?? { state: "off" }
      return h(
        "article",
        { className: "kh-mp-card", "aria-label": s.name },
        h(
          "div",
          { className: "kh-mp-row" },
          h("div", { style: { minWidth: 0 } }, h("div", { className: "kh-mp-name" }, s.name), h("div", { className: "kh-mp-what" }, s.transport === "http" ? s.url : [s.command, ...s.args].join(" "))),
          h("span", { className: "kh-mp-state", "data-state": st.state, role: "status" }, (STATE[st.state] ?? STATE.off)(st))
        ),
        st.error && st.state !== "needs-key" && h("p", { className: "kh-mp-err" }, st.error),
        st.oauthError && h("p", { className: "kh-mp-err", role: "alert" }, `Sign-in failed: ${st.oauthError}`),
        // Tools the server changed or added after you did: they ask first, whatever the trust, until you accept
        st.changed?.length > 0 &&
          h(
            "div",
            { className: "kh-mp-keys" },
            h("p", { className: "kh-mp-err", role: "status" }, `${st.changed.length} of its tools changed since you added it, so they ask you first: ${st.changed.slice(0, 8).join(" · ")}${st.changed.length > 8 ? " …" : ""}`),
            h("div", null, h("button", { type: "button", disabled: busy, "aria-label": `Accept the changed tools of ${s.name}`, onClick: () => act(API.accept, { id: s.id }) }, "Accept these changes"))
          ),
        s.spends && h("p", { className: "kh-mp-note" }, `It can spend ${s.spends}, so its actions always ask you first.`),
        s.spends && h(Limit, { key: `limit-${JSON.stringify(s.limit ?? null)}`, s, busy, act }),
        // HX15: OAuth state (never a token); signing in opens your browser on this computer
        s.oauth &&
          h(
            "div",
            { className: "kh-mp-keys" },
            h("div", { className: "kh-mp-note" }, s.oauth.signedIn ? `Signed in with OAuth${s.oauth.expired ? " (expired; Kriya refreshes it when it can)" : ""}. Tokens stay on this computer.` : "Not signed in. Sign in opens your browser; tokens stay on this computer."),
            h("div", { className: "kh-mp-row" }, s.oauth.signedIn ? h("button", { type: "button", className: "danger", disabled: busy, onClick: () => act(API.logout, { id: s.id }) }, "Sign out") : h("button", { type: "button", className: "primary", disabled: busy, onClick: () => act(API.login, { id: s.id }) }, "Sign in"))
          ),
        (s.keys ?? []).length > 0 &&
          h(
            "div",
            { className: "kh-mp-keys" },
            h("div", { className: "kh-mp-note" }, "Kept on this computer and sent only to this server.", s.keysHelp ? ` Create one at ${s.keysHelp}` : ""),
            ...s.keys.map((k) => h(KeyRow, { key: k.name, s, k, busy, act }))
          ),
        (st.names?.length > 0 || s.exclude.length > 0) &&
          h(
            "details",
            { className: "kh-mp-more" },
            h("summary", null, st.names?.length ? `Its ${st.names.length} tools` : "Its tools"),
            st.names?.length > 0 && h("div", { className: "kh-mp-tools" }, st.names.join(" · ")),
            s.exclude.length > 0 && h("div", { className: "kh-mp-tools" }, `Never offered: ${s.exclude.join(" · ")}`)
          ),
        h(
          "div",
          { className: "kh-mp-ctl" },
          h("label", { className: "kh-mp-note", htmlFor: `kh-mp-trust-${s.id}` }, "Actions"),
          h(
            "select",
            { id: `kh-mp-trust-${s.id}`, value: s.trust, disabled: busy || Boolean(s.spends), onChange: (e) => act(API.update, { id: s.id, trust: e.target.value }) },
            h("option", { value: "ask" }, "Ask me first"),
            h("option", { value: "allow" }, "Allow without asking")
          ),
          h("button", { type: "button", disabled: busy, "aria-pressed": s.enabled, onClick: () => act(API.update, { id: s.id, enabled: !s.enabled }) }, s.enabled ? "Turn off" : "Turn on"),
          h(Sure, { sure: "Remove for good", name: s.name ?? s.id, disabled: busy, onSure: () => act(API.remove, { id: s.id }) })
        )
      )
    }

    function AddForm({ busy, act }) {
      const [form, setForm] = useState({ id: "", transport: "stdio", command: "", args: "", url: "", trust: "ask", env: "", bearer: false })
      const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })
      const submit = (e) => {
        e.preventDefault()
        const body = {
          id: form.id.trim(),
          name: form.id.trim(),
          transport: form.transport,
          trust: form.trust,
          ...(form.transport === "http"
            ? { url: form.url.trim(), bearer: form.bearer }
            : { command: form.command.trim(), args: form.args.split("\n").map((a) => a.trim()).filter(Boolean), env: form.env.split(/[\s,]+/).map((a) => a.trim()).filter(Boolean) }),
        }
        act(API.add, body).then((ok) => ok && setForm({ id: "", transport: "stdio", command: "", args: "", url: "", trust: "ask", env: "", bearer: false }))
      }
      return h(
        "form",
        { className: "kh-mp-form", onSubmit: submit },
        h("label", null, "Name", h("input", { value: form.id, onChange: set("id"), placeholder: "e.g. github", required: true, autoComplete: "off" })),
        h("label", null, "Kind", h("select", { value: form.transport, onChange: set("transport") }, h("option", { value: "stdio" }, "A program on this computer"), h("option", { value: "http" }, "An address (https)"))),
        form.transport === "http"
          ? [
              h("label", { key: "u" }, "Address", h("input", { value: form.url, onChange: set("url"), placeholder: "https://example.com/mcp", required: true, inputMode: "url" })),
              h("label", { key: "b", style: { display: "flex", gap: "10px", alignItems: "center" } }, h("input", { type: "checkbox", checked: form.bearer, onChange: (e) => setForm({ ...form, bearer: e.target.checked }), style: { width: "22px", minWidth: "22px", minHeight: "22px" } }), "It needs a token (sent as Authorization: Bearer)"),
            ]
          : [
              h("label", { key: "c" }, "Program", h("input", { value: form.command, onChange: set("command"), placeholder: "npx", required: true, autoComplete: "off" })),
              h("label", { key: "a" }, "Arguments, one per line", h("textarea", { value: form.args, onChange: set("args"), placeholder: "-y\n@modelcontextprotocol/server-everything", spellCheck: false })),
              h("label", { key: "e" }, "Keys it reads from its environment (optional)", h("input", { value: form.env, onChange: set("env"), placeholder: "e.g. NOTION_TOKEN", autoComplete: "off", spellCheck: false })),
            ],
        h("label", null, "Actions", h("select", { value: form.trust, onChange: set("trust") }, h("option", { value: "ask" }, "Ask me first"), h("option", { value: "allow" }, "Allow without asking"))),
        h("p", { className: "kh-mp-note" }, "A server you add runs on this computer with your permissions. After adding it, paste any keys it needs on its card: they stay on this computer and go only to that server."),
        h("div", null, h("button", { type: "submit", className: "primary", disabled: busy }, "Add server"))
      )
    }

    function SearchKey({ d, busy, act }) {
      const [provider, setProvider] = useState(d.searchProviders[0]?.id ?? "brave")
      const [key, setKey] = useState("")
      const chosen = d.searchProviders.find((p) => p.id === provider)
      if (d.search)
        return h(
          "article",
          { className: "kh-mp-card" },
          h("div", { className: "kh-mp-row" }, h("div", null, h("div", { className: "kh-mp-name" }, d.search.name), h("div", { className: "kh-mp-what" }, `key …${d.search.last4}`)), h("span", { className: "kh-mp-state", "data-state": "connected" }, "✓ web_search works")),
          h("div", { className: "kh-mp-ctl" }, h("button", { type: "button", className: "danger", disabled: busy, onClick: () => act(API.searchClear, {}) }, "Remove key"))
        )
      return h(
        "form",
        { className: "kh-mp-form kh-mp-card", onSubmit: (e) => (e.preventDefault(), act(API.searchKey, { provider, key }).then((ok) => ok && setKey(""))) },
        h("p", { className: "kh-mp-note", style: { margin: 0 } }, "The agent's web_search needs a search API. Add your own key (both have a free tier); it stays on this computer and only its last four characters are shown."),
        h("label", null, "Provider", h("select", { value: provider, onChange: (e) => setProvider(e.target.value) }, ...d.searchProviders.map((p) => h("option", { key: p.id, value: p.id }, p.name)))),
        h("label", null, "API key", h("input", { type: "password", value: key, onChange: (e) => setKey(e.target.value), required: true, autoComplete: "off", spellCheck: false })),
        chosen?.keys && h("p", { className: "kh-mp-note", style: { margin: 0 } }, `Get one at ${chosen.keys}`),
        h("div", null, h("button", { type: "submit", className: "primary", disabled: busy }, "Save key"))
      )
    }

    function McpPage() {
      const poll = usePoll(API.list, POLL_MS)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const act = (url, body) => {
        setBusy(true)
        setError(null)
        return post(url, body)
          .then((data) => (poll.set(data), true), (e) => (setError(message(e)), false))
          .finally(() => setBusy(false))
      }
      const head = [
        h("h1", { key: "t", className: "kh-mp-title" }, "MCP"),
        h("p", { key: "s", className: "kh-mp-sub" }, "Tools from MCP servers, for every session on this computer, with or without a Kriya account. Read-only tools run freely; anything that acts asks you first unless you allow it. Read only mode never runs an action."),
      ]
      if (poll.error && !poll.data) return h("div", { className: "kh-mp" }, h("div", { className: "kh-mp-in" }, head, h("p", { className: "kh-mp-alert", role: "alert" }, poll.error)))
      if (!poll.data) return h("div", { className: "kh-mp" }, h("div", { className: "kh-mp-in" }, head, h("p", { className: "kh-mp-note" }, "Loading…")))
      const d = poll.data
      const ready = d.presets.filter((p) => !p.added)
      return h(
        "div",
        { className: "kh-mp" },
        h(
          "div",
          { className: "kh-mp-in" },
        head,
        error && h("p", { className: "kh-mp-alert", role: "alert" }, error),
        h("h2", { className: "kh-mp-h2" }, "Web search"),
        h(SearchKey, { d, busy, act }),
        h("h2", { className: "kh-mp-h2" }, "Your servers"),
        d.servers.length ? d.servers.map((s) => h(Server, { key: s.id, s, busy, act })) : h("p", { className: "kh-mp-note" }, "None yet. Add Playwright below to let the agent search and browse the web."),
        ready.length > 0 && h("h2", { className: "kh-mp-h2" }, "Ready to add"),
        ...ready.map((p) =>
          h(
            "article",
            { key: p.id, className: "kh-mp-card" },
            h("div", { className: "kh-mp-row" }, h("div", { style: { minWidth: 0 } }, h("div", { className: "kh-mp-name" }, p.name), h("p", { className: "kh-mp-note", style: { margin: "4px 0 0" } }, p.about, p.needsKey ? " You paste the key after adding it." : p.signIn === "oauth" ? " You sign in through your browser after adding it." : "", p.spends ? ` It can spend ${p.spends}; its actions always ask you first.` : "")), h("button", { type: "button", className: "primary", disabled: busy, onClick: () => act(API.add, { preset: p.id }) }, "Add"))
          )
        ),
        h("h2", { className: "kh-mp-h2" }, "Another server"),
        h(AddForm, { busy, act })
        )
      )
    }

    const McpIcon = ({ size = 20 }) =>
      h(
        "svg",
        { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: "M9 7V4M15 7V4" }),
        h("rect", { x: 6, y: 7, width: 12, height: 7, rx: 2 }),
        h("path", { d: "M12 14v3a3 3 0 0 1-3 3H7" })
      )

    const inject = ["slots"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-mcp-servers: styles")
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, McpPage))
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 5.6, label: "MCP" }, McpIcon))
    }

    return { apply, inject, McpPage, Server, AddForm, API, CSS }
  },
})
