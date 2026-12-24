// The Changes tab, browser half: a right-sidebar page (the seat DSH's own
// Files tab uses: ctx.sidebarRightTabs.register plus the keyed
// sidebar.right.pane.tab body) listing every file changed in the session's
// folder against HEAD, with lines added and removed, and each file's diff.
// It talks only to this plugin's routes (index.js) on the shared /api
// channel. Plain React and DSH's theme tokens; no DSH file is edited (HD-02).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-changes",
  factory: (require) => {
    const React = require("react")
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-changes"
    // Harness 2.0 W18: with --runstrip, plugins/runstrip names the four tracks and adds each one's section; absent, nothing changes
    const tracks = () => globalThis.__kriyaTracks
    const KIND = "kriya-changes"
    const API = { list: "api/kriya.changes", diff: "api/kriya.changes.diff", rewind: "api/kriya.changes.rewind", look: "api/kriya.changes.look", ux: "api/kriya.ux" }
    // While the tab is on screen; a hidden tab doesn't poll
    const REFRESH_MS = 4000

    async function call(url, body) {
      const response = await fetch(url, body ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw Object.assign(new Error(data.error || `Kriya answered ${response.status}.`), { status: response.status })
      return data
    }

    // Harness 3.0 (HX16, UX_SPEC §8–§9): Rewind and diff comments, drawn only when the steer switch's
    // route answers (KRIYA_STEER=on); without it the tab is exactly as before
    let HOST = null
    const rewindOn = new Map()
    async function probeRewind(sessionId) {
      if (rewindOn.has(sessionId)) return rewindOn.get(sessionId)
      const on = await call(API.rewind, { action: "timeline", session: sessionId, events: [] }).then(
        () => true,
        (e) => e.status !== 404
      )
      rewindOn.set(sessionId, on)
      return on
    }
    // The person's turns from DSH's own history (turn/start, user/message), oldest first
    async function sessionEvents(sessionId) {
      const handle = HOST.remote.session.follow({ address: { kind: "session", sessionId }, maxMessages: 400, turnWindow: { minMessages: 1, minTurns: 200 } })
      try {
        for await (const frame of handle) {
          if (frame?.type !== "snapshot") continue
          return frame.records
            .map((r) => r?.event)
            .filter((e) => e && (e.type === "turn/start" || e.type === "user/message"))
            .map((e) => ({ type: e.type, seq: e.seq, time: e.time, turn: e.data?.turn, text: e.type === "user/message" ? (e.data?.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join(" ") : undefined }))
        }
        return []
      } finally {
        handle.dispose()
      }
    }

    const CSS = `
.kh-ch { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--dsw-alias-label-primary); font-size: 13px; }
.kh-ch-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-ch-sum { flex: 1; min-width: 0; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-ch-sum b { color: var(--dsw-alias-label-primary); font-weight: 560; }
.kh-ch-btn { min-width: 44px; min-height: 44px; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit; cursor: pointer; display: grid; place-items: center; }
.kh-ch-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ch-btn:focus-visible, .kh-ch-row:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-ch-list { overflow: auto; flex: 0 1 auto; max-height: 45%; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-ch-list.full { max-height: none; flex: 1; border-bottom: 0; }
.kh-ch-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 4px 12px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.kh-ch-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ch-row[aria-current="true"] { background: var(--dsw-specific-sidebar-nav-item-active, var(--dsw-alias-interactive-bg-active)); }
.kh-ch-st { flex: none; width: 18px; height: 18px; border-radius: 5px; display: grid; place-items: center; font-size: 11px; font-weight: 600; font-family: var(--ds-font-family-code, ui-monospace, monospace); }
.kh-ch-st.added { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); background: var(--dsw-alias-state-success-tertiary); }
.kh-ch-st.deleted, .kh-ch-st.conflict { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); background: var(--dsw-alias-interactive-bg-hover-danger); }
.kh-ch-st.modified, .kh-ch-st.renamed { color: var(--dsw-alias-state-warn-label); background: var(--dsw-alias-state-warn-tertiary); }
.kh-ch-path { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; direction: rtl; text-align: left; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; }
.kh-ch-path span { direction: ltr; unicode-bidi: plaintext; }
.kh-ch-dir { color: var(--dsw-alias-label-tertiary); }
.kh-ch-n { flex: none; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; }
.kh-ch-plus { color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-ch-minus { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); margin-left: 6px; }
.kh-ch-diff { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 8px 0; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; line-height: 1.55; }
.kh-ch-line { display: block; padding: 0 12px; white-space: pre; min-width: max-content; }
.kh-ch-line.add { background: var(--dsw-alias-state-success-tertiary); }
.kh-ch-line.del { background: var(--dsw-alias-interactive-bg-hover-danger); }
.kh-ch-line.hunk { color: var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-layer-1); }
.kh-ch-line.meta { color: var(--dsw-alias-label-tertiary); }
.kh-ch-note { padding: 16px 12px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.kh-ch-error { padding: 12px; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
.kh-ch-line.can { cursor: pointer; }
.kh-ch-line.can:hover, .kh-ch-line.can:focus-visible { outline: 1px solid var(--dsw-alias-link); outline-offset: -1px; }
.kh-ch-line.noted { box-shadow: inset 3px 0 0 var(--dsw-alias-link); }
@media (max-width: 760px), (pointer: coarse) { .kh-ch-row { min-height: 44px; } }
@media (max-width: 520px) { .kh-ch-line.can { min-height: 44px; display: flex; align-items: center; } }
.kh-ch-cbox { display: block; padding: 6px 12px; white-space: normal; font-family: inherit; }
.kh-ch-cbox textarea { width: 100%; box-sizing: border-box; min-height: 56px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1, transparent); color: inherit; font: inherit; font-size: 12px; padding: 6px; }
.kh-ch-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-ch-act { min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.kh-ch-act.primary { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); font-weight: 560; }
.kh-ch-act:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ch-act:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 1px; }
.kh-ch-act:disabled { opacity: .55; cursor: default; }
.kh-ch-tl { list-style: none; margin: 0; padding: 0 0 12px; overflow: auto; flex: 1; }
.kh-ch-tl li { padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l2); display: flex; flex-direction: column; gap: 6px; }
.kh-ch-tl .cp { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.kh-ch-tl .turn { overflow-wrap: anywhere; }
.kh-ch-what { font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.kh-ch-look { flex: 0 1 auto; max-height: 45%; overflow: auto; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.kh-ch-look h3 { margin: 0; padding: 10px 12px 2px; font-size: 13px; font-weight: 560; }
.kh-ch-look ol { list-style: none; margin: 0; padding: 0; }
.kh-ch-look button { display: block; width: 100%; min-height: 44px; padding: 6px 12px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.kh-ch-look button:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-ch-look button:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-ch-look .p { display: block; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; }
.kh-ch-look .kh-ch-what { display: block; }
.kh-ch-look p { margin: 0; padding: 4px 12px 10px; }
.kh-ch-ok { padding: 8px 12px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    // Two pages with a plus and a minus: what changed
    function ChangesIcon({ size = 20 }) {
      return h(
        "svg",
        { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: "M8 3h7l4 4v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" }),
        h("path", { d: "M10 9.5h5M12.5 7v5" }),
        h("path", { d: "M10 15.5h5" })
      )
    }

    function RefreshIcon() {
      return h(
        "svg",
        { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: "M20 11a8 8 0 1 0-2.3 5.7" }),
        h("path", { d: "M20 4v7h-7" })
      )
    }

    const LETTER = { added: "A", modified: "M", deleted: "D", renamed: "R", conflict: "U" }

    function splitPath(path) {
      const at = path.lastIndexOf("/")
      return at < 0 ? ["", path] : [path.slice(0, at + 1), path.slice(at + 1)]
    }

    function HistoryIcon() {
      return h(
        "svg",
        { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: "M3 12a9 9 0 1 0 3-6.7L3 8" }),
        h("path", { d: "M3 3v5h5M12 7v5l3 2" })
      )
    }

    // The new-file line number of each diff line (none for removed lines and headers)
    function lineNumbers(diff) {
      const out = []
      let next
      for (const line of diff.split("\n")) {
        const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/)
        if (m) {
          next = Number(m[1])
          out.push(undefined)
        } else if (next === undefined || line === "" || line.startsWith("-") || line.startsWith("\\")) out.push(undefined)
        else out.push(next++)
      }
      return out
    }

    /** Rewind (UX_SPEC §9): checkpoints and turns; each choice says exactly what it changes before it runs */
    function Rewind({ sessionId, onClose }) {
      const [items, setItems] = useState(null)
      const [error, setError] = useState(null)
      const [chosen, setChosen] = useState(null)
      const [preview, setPreview] = useState(null)
      const [busy, setBusy] = useState(false)
      const [done, setDone] = useState(null)
      const [events, setEvents] = useState([])
      useEffect(() => {
        let gone = false
        ;(async () => {
          try {
            const evs = await sessionEvents(sessionId)
            const t = await call(API.rewind, { action: "timeline", session: sessionId, events: evs })
            if (!gone) (setEvents(evs), setItems(t.items))
          } catch (e) {
            if (!gone) setError(e.message)
          }
        })()
        return () => {
          gone = true
        }
      }, [sessionId])
      const choose = async (item, how) => {
        setChosen({ item, how })
        setPreview(null)
        setDone(null)
        setError(null)
        const ref = item.kind === "checkpoint" ? item.ref : item.checkpoint
        if (how !== "conversation" && ref) {
          try {
            setPreview(await call(API.rewind, { action: "preview", session: sessionId, ref, events }))
          } catch (e) {
            setError(e.message)
          }
        }
      }
      const run = async () => {
        const { item, how } = chosen
        setBusy(true)
        setError(null)
        try {
          const notes = []
          if (how !== "conversation") {
            const r = await call(API.rewind, { action: "restore", session: sessionId, ref: item.kind === "checkpoint" ? item.ref : item.checkpoint, events })
            notes.push(r.changed ? `Files put back (${r.changed} changed); what they replaced is kept, so kriya undo can bring it back.` : "The files were already like that.")
          }
          if (how !== "files") {
            const forked = await HOST.remote.session.fork({ sessionId, atSeq: item.forkAt })
            if (!forked.ok) throw new Error(`${forked.error.message} (${forked.error.code})`)
            notes.push(`A new conversation with turns 1–${item.n} is in your sessions; this one stays as it is.`)
          }
          setDone(notes.join(" "))
          setChosen(null)
        } catch (e) {
          setError(e.message)
        }
        setBusy(false)
      }
      const describe = ({ item, how }) => {
        const files = preview ? (preview.files.length ? `${preview.files.length} file${preview.files.length === 1 ? "" : "s"} change: ${preview.files.slice(0, 8).map((f) => f.path).join(", ")}${preview.files.length > 8 ? "…" : ""}. What they replace is kept (kriya undo).` : "No file changes: they're already like that.") : "Reading which files change…"
        const convo = `Starts a new conversation holding turns 1–${item.n}; this conversation isn't changed.`
        return how === "files" ? files : how === "conversation" ? convo : `${files} ${convo}`
      }
      return h(
        "div",
        { className: "kh-ch", role: "region", "aria-label": "Rewind" },
        h("div", { className: "kh-ch-bar" }, h("b", { style: { flex: 1 } }, "Rewind"), h("button", { type: "button", className: "kh-ch-act", onClick: onClose }, "Back to changes")),
        error && h("div", { className: "kh-ch-error", role: "alert" }, error),
        done && h("div", { className: "kh-ch-ok", role: "status" }, done),
        chosen &&
          h(
            "div",
            { className: "kh-ch-bar", role: "alertdialog", "aria-label": "Confirm rewind" },
            h("span", { className: "kh-ch-what", style: { flexBasis: "100%" } }, describe(chosen)),
            h("button", { type: "button", className: "kh-ch-act primary", disabled: busy || (chosen.how !== "conversation" && !preview), onClick: run, autoFocus: true }, chosen.how === "files" ? "Put the files back" : chosen.how === "conversation" ? "Start the new conversation" : "Do both"),
            h("button", { type: "button", className: "kh-ch-act", onClick: () => setChosen(null) }, "Cancel")
          ),
        !items
          ? !error && h("div", { className: "kh-ch-note" }, "Reading this session's checkpoints and turns…")
          : !items.length
            ? h("div", { className: "kh-ch-note" }, "Nothing to rewind yet: checkpoints appear once the agent changes files.")
            : h(
                "ol",
                { className: "kh-ch-tl", "aria-label": "Checkpoints and turns, newest first" },
                ...items.map((item, i) =>
                  item.kind === "checkpoint"
                    ? h("li", { key: `c${i}` }, h("span", { className: "cp" }, `Checkpoint · ${item.label} · ${new Date(item.at).toLocaleTimeString()}`), h("div", { className: "kh-ch-bar", style: { padding: 0, border: 0 } }, h("button", { type: "button", className: "kh-ch-act", onClick: () => choose(item, "files") }, "Files only")))
                    : h(
                        "li",
                        { key: `t${i}` },
                        h("span", { className: "turn" }, h("b", null, `Turn ${item.n}`), ` · ${item.text || "(no text)"}`),
                        h(
                          "div",
                          { className: "kh-ch-bar", style: { padding: 0, border: 0 } },
                          item.checkpoint && h("button", { type: "button", className: "kh-ch-act", onClick: () => choose(item, "files") }, "Files only"),
                          item.forkAt !== null && h("button", { type: "button", className: "kh-ch-act", onClick: () => choose(item, "conversation") }, "Conversation only"),
                          item.checkpoint && item.forkAt !== null && h("button", { type: "button", className: "kh-ch-act", onClick: () => choose(item, "both") }, "Both"),
                          !item.checkpoint && item.forkAt === null && h("span", { className: "kh-ch-what" }, "The latest turn: nothing after it to rewind.")
                        )
                      )
                )
              )
      )
    }

    function lineClass(line) {
      if (line.startsWith("@@")) return "kh-ch-line hunk"
      if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode)/.test(line)) return "kh-ch-line meta"
      if (line.startsWith("+")) return "kh-ch-line add"
      if (line.startsWith("-")) return "kh-ch-line del"
      return "kh-ch-line"
    }

    function ChangesBody({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const visible = tab?.visible !== false
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [selected, setSelected] = useState(null)
      const [diff, setDiff] = useState(null)
      const [diffError, setDiffError] = useState(null)
      const [ux, setUx] = useState(false)
      const [rewinding, setRewinding] = useState(false)
      const [notes, setNotes] = useState({})
      const [editing, setEditing] = useState(null)
      const [sent, setSent] = useState(null)
      useEffect(() => {
        if (!sessionId || !visible) return
        let gone = false
        probeRewind(sessionId).then((on) => !gone && setUx(on))
        return () => {
          gone = true
        }
      }, [sessionId, visible])
      // Harness 4.0 H4-04: the files to look at first, asked for again when the list of changes moves
      const [look, setLook] = useState(null)
      const moved = data?.files?.map((f) => `${f.path}:${f.status}:${f.added}:${f.deleted}`).join("|") ?? ""
      useEffect(() => {
        if (!ux || !visible || !moved) return setLook(null)
        let gone = false
        call(`${API.look}?${new URLSearchParams({ session: sessionId })}`).then(
          (d) => !gone && setLook(d),
          (e) => !gone && setLook({ files: [], limits: [`Kriya couldn't order the changes: ${e.message}`] })
        )
        return () => {
          gone = true
        }
      }, [ux, visible, moved, sessionId])
      const comments = Object.values(notes).filter((c) => c.text.trim())
      const sendComments = async () => {
        setSent(null)
        try {
          const { message } = await call(API.ux, { action: "diff-comments", comments })
          const result = await HOST.remote.session.prompt({ requestId: crypto.randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: message }] })
          if (!result.ok) throw new Error(`${result.error.message} (${result.error.code})`)
          setNotes({})
          setSent({ ok: "Sent to the agent as one message." })
        } catch (e) {
          setSent({ error: e.message })
        }
      }

      const load = useCallback(async () => {
        if (!sessionId) return
        try {
          setData(await call(`${API.list}?${new URLSearchParams({ session: sessionId })}`))
          setError(null)
        } catch (e) {
          setError(e.message)
        }
      }, [sessionId])

      useEffect(() => {
        if (!visible) return
        load()
        const timer = setInterval(() => document.hidden || load(), REFRESH_MS)
        return () => clearInterval(timer)
      }, [load, visible])

      // The open file's diff follows the list: reloaded when its counts move
      const current = data?.files?.find((f) => f.path === selected)
      const stamp = current ? `${current.status}:${current.added}:${current.deleted}` : null
      useEffect(() => {
        if (!selected || !stamp) {
          setDiff(null)
          return
        }
        let gone = false
        call(`${API.diff}?${new URLSearchParams({ session: sessionId, path: selected })}`).then(
          (d) => !gone && (setDiff(d), setDiffError(null)),
          (e) => !gone && setDiffError(e.message)
        )
        return () => {
          gone = true
        }
      }, [selected, stamp, sessionId])

      const head = h(
        "div",
        { className: "kh-ch-head" },
        h(
          "div",
          { className: "kh-ch-sum", role: "status" },
          data?.git
            ? [
                h("b", { key: "n" }, `${data.files.length}${data.truncated ? "+" : ""} file${data.files.length === 1 ? "" : "s"}`),
                " changed ",
                h("span", { key: "a", className: "kh-ch-plus" }, `+${data.added}`),
                h("span", { key: "d", className: "kh-ch-minus" }, `−${data.deleted}`),
                data.branch ? ` · ${data.branch}` : data.shadow ? " · this session" : "",
              ]
            : "Changes"
        ),
        ux && h("button", { className: "kh-ch-btn", type: "button", onClick: () => setRewinding(true), "aria-label": "Rewind", title: "Rewind" }, h(HistoryIcon)),
        h("button", { className: "kh-ch-btn", type: "button", onClick: load, "aria-label": "Refresh changes", title: "Refresh" }, h(RefreshIcon))
      )
      if (ux && rewinding) return h(Rewind, { sessionId, onClose: () => (setRewinding(false), load()) })

      let body
      if (error) body = h("div", { className: "kh-ch-error", role: "alert" }, error)
      else if (!data) body = h("div", { className: "kh-ch-note" }, "Reading changes…")
      else if (!data.git) body = h("div", { className: "kh-ch-note" }, "Kriya doesn't track changes in your home folder or a drive root. Open a project folder to see what the agent changes.")
      else if (data.files.length === 0)
        body = h(
          "div",
          { className: "kh-ch-note" },
          data.shadow
            ? "Nothing changed in this session yet. This folder isn't a git repository, so Kriya keeps its own record from the agent's first change; your folder gets no .git."
            : "No changes against the last commit."
        )
      else
        body = [
          !selected &&
            look &&
            (look.files.length > 0 || look.limits.length > 0) &&
            h(
              "section",
              { key: "look", className: "kh-ch-look", "aria-label": "Where to look first" },
              h("h3", null, "Where to look first"),
              look.files.length > 0 && h("ol", null, ...look.files.map((f) => h("li", { key: f.path }, h("button", { type: "button", onClick: () => setSelected(f.path) }, h("span", { className: "p" }, f.path), h("span", { className: "kh-ch-what" }, f.text))))),
              look.limits.length > 0 && h("p", { className: "kh-ch-what" }, look.limits.join(" "))
            ),
          h(
            "nav",
            { key: "list", className: selected ? "kh-ch-list" : "kh-ch-list full", "aria-label": "Changed files" },
            ...data.files.map((f) => {
              const [dir, base] = splitPath(f.path)
              return h(
                "button",
                {
                  key: f.path,
                  type: "button",
                  className: "kh-ch-row",
                  "aria-current": selected === f.path ? "true" : undefined,
                  "aria-label": `${f.path}, ${f.status}${f.binary ? ", binary" : f.added === undefined ? "" : `, ${f.added} added, ${f.deleted} removed`}`,
                  title: f.from ? `${f.from} → ${f.path}` : f.path,
                  onClick: () => setSelected(selected === f.path ? null : f.path),
                },
                h("span", { className: `kh-ch-st ${f.status}`, "aria-hidden": true }, LETTER[f.status] ?? "M"),
                h("span", { className: "kh-ch-path" }, h("span", null, h("span", { className: "kh-ch-dir" }, dir), base)),
                h(
                  "span",
                  { className: "kh-ch-n", "aria-hidden": true },
                  f.binary ? "binary" : f.added === undefined ? "" : [h("span", { key: "a", className: "kh-ch-plus" }, `+${f.added}`), h("span", { key: "d", className: "kh-ch-minus" }, `−${f.deleted}`)]
                )
              )
            })
          ),
          selected &&
            (diffError
              ? h("div", { key: "e", className: "kh-ch-error", role: "alert" }, diffError)
              : !diff
                ? h("div", { key: "l", className: "kh-ch-note" }, "Loading the diff…")
                : diff.binary
                  ? h("div", { key: "b", className: "kh-ch-note" }, "A binary file: no line diff.")
                  : h(
                      "pre",
                      { key: "d", className: "kh-ch-diff", tabIndex: 0, "aria-label": `Diff of ${selected}` },
                      ...(() => {
                        const numbers = ux ? lineNumbers(diff.diff) : []
                        return diff.diff.split("\n").flatMap((line, i) => {
                          const n = numbers[i]
                          if (!ux || n === undefined) return [h("span", { key: i, className: lineClass(line) }, line || " ")]
                          const key = `${selected}:${n}`
                          const note = notes[key]
                          return [
                            h("span", { key: i, className: `${lineClass(line)} can${note?.text.trim() ? " noted" : ""}`, role: "button", tabIndex: 0, "aria-label": `Comment on line ${n}`, onClick: () => setEditing(editing === key ? null : key), onKeyDown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setEditing(editing === key ? null : key)) }, line || " "),
                            editing === key && h("span", { key: `c${i}`, className: "kh-ch-cbox" }, h("textarea", { "aria-label": `Your comment on ${selected} line ${n}`, autoFocus: true, maxLength: 1000, value: note?.text ?? "", onChange: (e) => setNotes({ ...notes, [key]: { path: selected, line: n, code: line.slice(1), text: e.target.value } }) })),
                          ]
                        })
                      })(),
                      diff.truncated && h("span", { className: "kh-ch-line meta" }, "… the rest of this diff is too long to show here.")
                    )),
          ux && (comments.length || sent) && h("div", { key: "cm", className: "kh-ch-bar" }, sent?.error && h("span", { className: "kh-ch-error", role: "alert" }, sent.error), sent?.ok && h("span", { className: "kh-ch-what", role: "status" }, sent.ok), comments.length > 0 && h("button", { type: "button", className: "kh-ch-act primary", onClick: sendComments }, `Send ${comments.length} comment${comments.length === 1 ? "" : "s"} to the agent`), comments.length > 0 && h("button", { type: "button", className: "kh-ch-act", onClick: () => setNotes({}) }, "Discard")),
        ]

      return h("div", { className: "kh-ch" }, head, tracks() && h(tracks().Changes, { sessionId }), body)
    }

    // Another session is another page: nothing of the last one's stays, and a late answer for it lands nowhere
    const perSession = (Body) => (props) => h(Body, { ...props, key: props.sessionId ?? "" })

    const definition = {
      id: PLUGIN,
      kind: KIND,
      priority: "extension",
      title: () => tracks()?.title[KIND] ?? "Changes",
      guide: [{ id: "changes", get order() { return tracks()?.order[KIND] ?? 15 }, title: () => tracks()?.title[KIND] ?? "Changes", description: () => "What changed in this folder, file by file", icon: ChangesIcon }],
    }

    const inject = ["slots", "sidebarRightTabs", "remote", "remote.session"]

    function apply(ctx) {
      HOST = ctx
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-changes: styles")
      ctx.effect(() => ctx.sidebarRightTabs.register(definition), "kriya-changes: type")
      ctx.effect(
        () => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: PLUGIN }, perSession(ChangesBody))),
        "kriya-changes: body"
      )
    }

    return { apply, inject, ChangesBody, definition, API, lineClass, lineNumbers }
  },
})
