// The mode chip, browser half (Harness 3.0 HX3, UX_SPEC §3): a compact control at the left of the
// composer showing the session's work mode, opening a picker: Auto first, then Do / Make / Check / Ship
// and Yours. In a narrow composer the chip keeps only the name, so the row stays one row. Picking runs the mode's own slash command through DSH's command registry, so the
// chip and typing /review do the same thing. It reads only this plugin's route (index.js), which
// exists only with modes3 on: without it the chip draws nothing. No DSH file is edited (HD-02).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-work",
  factory: (require) => {
    const React = require("react")
    // The menu is portalled to <body> (as DSH's model picker does): inside the composer it sat under the
    // activity dock above it, whatever its z-index (the composer is its own stacking context)
    const ReactDOM = require("react-dom")
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const PLUGIN = "@kriya-ai/harness-work"
    const API = "api/kriya.work"
    const REFRESH_MS = 3000
    const NARROW = 420

    const CSS = `
.kh-wm { position: relative; display: inline-flex; }
.kh-wm-chip { min-height: 32px; min-width: 44px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.kh-wm-chip::before { content: ""; position: absolute; inset: -6px 0; }
.kh-wm-chip:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-wm-chip:focus-visible, .kh-wm-row:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: -2px; }
.kh-wm-chip b { color: var(--dsw-alias-label-primary); font-weight: 560; }
.kh-wm-chip.on { border-color: var(--dsw-alias-link); }
.kh-wm-pop { position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 1000; box-sizing: border-box; width: min(360px, calc(100vw - 24px)); max-height: min(50vh, 560px); overflow: auto; padding: 6px; border-radius: 12px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-l1, var(--dsw-alias-bg-primary, Canvas)); color: var(--dsw-alias-label-primary); box-shadow: 0 8px 28px rgba(0,0,0,.18); }
.kh-wm-group { margin: 10px 10px 2px; font-size: 12px; font-weight: 560; color: var(--dsw-alias-label-secondary); }
.kh-wm-row { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; min-height: 44px; padding: 7px 10px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.kh-wm-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kh-wm-row[aria-checked="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.kh-wm-row[aria-checked="true"] .kh-wm-name::after { content: " ✓"; color: var(--dsw-alias-link); }
.kh-wm-name { font-size: 13px; font-weight: 560; }
.kh-wm-what { font-size: 12px; line-height: 1.4; color: var(--dsw-alias-label-secondary); }
.kh-wm-guar { font-size: 12px; line-height: 1.4; color: var(--dsw-alias-link); }
.kh-wm-err { position: sticky; top: -6px; z-index: 1; margin: -6px -6px 4px; padding: 10px 16px; border-radius: 12px 12px 0 0; background: inherit; font-size: 13px; line-height: 1.4; color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary)); }
`

    function installStyles() {
      const tag = document.createElement("style")
      tag.dataset.plugin = PLUGIN
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    /** The element, in <body> where react-dom is there (always in DSH's web app), else in place */
    const portal = (...args) => {
      const el = h(...args)
      return ReactDOM?.createPortal && typeof document !== "undefined" && document.body ? ReactDOM.createPortal(el, document.body) : el
    }

    // Set once /api/kriya.work answers 404 (route absent because modes3 is off) so polling stops
    // for this page load without masking transient 5xx/network errors.
    let routeMissing = false

    function ModeChip({ sessionId, pick }) {
      const [state, setState] = useState(null)
      const [open, setOpen] = useState(false)
      const [error, setError] = useState(null)
      const box = useRef(null)
      const pop = useRef(null)
      const [pos, setPos] = useState(null)
      const mounted = useRef(true)
      // The session on screen now: an answer for one the person already left is dropped
      const current = useRef(sessionId)
      current.current = sessionId
      const [narrow, setNarrow] = useState(false)
      const timerRef = useRef(null)
      const stopPolling = useCallback(() => {
        if (timerRef.current !== null) {
          clearInterval(timerRef.current)
          timerRef.current = null
        }
      }, [])
      const load = useCallback(async () => {
        if (!sessionId || routeMissing) {
          if (routeMissing) stopPolling()
          if (mounted.current) setState(null)
          return
        }
        try {
          const response = await fetch(`${API}?${new URLSearchParams({ session: sessionId })}`, { credentials: "same-origin" })
          if (response.status === 404) {
            // No route: modes3 is off on this host, stop polling and draw nothing
            routeMissing = true
            stopPolling()
            if (mounted.current) setState(null)
            return
          }
          const next = response.ok ? await response.json() : null
          if (mounted.current && current.current === sessionId) setState(next)
        } catch {
          if (mounted.current && current.current === sessionId) setState(null)
        }
      }, [sessionId, stopPolling])
      useEffect(() => {
        mounted.current = true
        if (!sessionId || routeMissing) {
          setState(null)
          return () => {
            mounted.current = false
          }
        }
        load()
        timerRef.current = setInterval(() => document.hidden || load(), REFRESH_MS)
        return () => {
          mounted.current = false
          stopPolling()
        }
      }, [sessionId, load, stopPolling])
      // The composer's row, not the window: with the right sidebar open it is as narrow as on a phone
      const drawn = Boolean(state?.groups)
      useEffect(() => {
        let row = box.current
        if (!row || typeof ResizeObserver === "undefined") return
        while (row.parentElement && getComputedStyle(row).flexWrap !== "wrap") row = row.parentElement
        const watch = new ResizeObserver(() => setNarrow(row.clientWidth < NARROW))
        watch.observe(row)
        return () => watch.disconnect()
      }, [drawn])
      // Above the chip, inside the viewport: fixed, from the chip's own box (the menu lives in <body>)
      const place = useCallback(() => {
        const chip = box.current?.getBoundingClientRect?.()
        if (!chip || typeof window === "undefined") return
        const width = Math.min(360, window.innerWidth - 24)
        setPos({
          position: "fixed",
          left: Math.max(12, Math.min(chip.left, window.innerWidth - width - 12)),
          bottom: Math.max(8, window.innerHeight - chip.top + 8),
          width,
          maxHeight: Math.max(160, Math.min(560, chip.top - 16)),
        })
      }, [])
      useEffect(() => {
        if (!open) return
        place()
        const away = (e) => !box.current?.contains(e.target) && !pop.current?.contains(e.target) && setOpen(false)
        const esc = (e) => {
          if (e.key !== "Escape") return
          setOpen(false)
          box.current?.querySelector?.("button")?.focus()
        }
        document.addEventListener("pointerdown", away)
        document.addEventListener("keydown", esc)
        window.addEventListener("resize", place)
        window.addEventListener("scroll", place, true)
        // Keyboard users land in the menu, on the current mode
        const current = pop.current?.querySelector?.('[aria-checked="true"]') ?? pop.current?.querySelector?.("button")
        current?.focus?.({ preventScroll: true })
        return () => {
          document.removeEventListener("pointerdown", away)
          document.removeEventListener("keydown", esc)
          window.removeEventListener("resize", place)
          window.removeEventListener("scroll", place, true)
        }
      }, [open, place])
      if (!sessionId || !state?.groups) return null
      const modes = state.groups.flatMap((g) => g.modes)
      const label = (id) => modes.find((m) => m.id === id)?.label ?? id
      const shown = state.chosen !== "auto" ? label(state.chosen) : state.mode ? `Auto · ${label(state.mode)}` : "Auto"
      const close = () => {
        setOpen(false)
        setError(null)
        box.current?.querySelector?.("button")?.focus?.()
      }
      const choose = async (id) => {
        setError(null)
        // Shown at once; the route's next answer puts the real one back if the command is refused
        setState((s) => s && { ...s, chosen: id })
        // /work takes every mode, a custom one too (it has no command of its own)
        const failure = await pick(`/work ${id}`)
        if (failure) setError(failure)
        else close()
        load()
      }
      // The menu pattern: arrows move, Home and End jump, Tab leaves
      const onKeyDown = (e) => {
        if (e.key === "Tab") return close()
        const rows = [...(pop.current?.querySelectorAll("[role=menuitemradio]") ?? [])]
        const at = rows.indexOf(document.activeElement)
        const to = { ArrowDown: (at + 1) % rows.length, ArrowUp: (at - 1 + rows.length) % rows.length, Home: 0, End: rows.length - 1 }[e.key]
        if (to === undefined) return
        e.preventDefault()
        rows[to]?.focus()
      }
      const row = (m, checked) =>
        h(
          "button",
          { key: m.id, type: "button", role: "menuitemradio", "aria-checked": checked, className: "kh-wm-row", onClick: () => choose(m.id) },
          h("span", { className: "kh-wm-name" }, m.label),
          h("span", { className: "kh-wm-what" }, m.what),
          m.guarantee ? h("span", { className: "kh-wm-guar" }, `${m.guarantee[0].toUpperCase()}${m.guarantee.slice(1)}`) : null,
        )
      return h(
        "span",
        { className: "kh-wm", ref: box },
        h("button", { type: "button", className: `kh-wm-chip${state.chosen !== "auto" ? " on" : ""}`, "aria-haspopup": "menu", "aria-expanded": open, "aria-label": `Work mode: ${shown}. Change mode`, title: `Work mode: ${shown}`, onClick: () => {
          // Placed before it opens, so its first frame is already above the chip
          if (!open) place()
          setError(null)
          setOpen((o) => !o)
        } }, narrow ? null : "Mode ", h("b", null, narrow && state.chosen === "auto" ? "Auto" : shown)),
        open &&
          portal(
            "div",
            { ref: pop, className: "kh-wm-pop", role: "menu", "aria-label": "Work mode", style: pos ?? undefined, onKeyDown },
            error ? h("div", { key: "e", className: "kh-wm-err", role: "alert" }, `The mode didn't change: ${error}`) : null,
            row({ id: "auto", label: "Auto", what: `Kriya picks a mode for each message from what you ask.${state.chosen === "auto" && state.mode ? ` The last one ran in ${label(state.mode)}.` : ""}` }, state.chosen === "auto"),
            ...state.groups.flatMap((g) => (g.modes.length ? [h("div", { key: `g-${g.label}`, className: "kh-wm-group", role: "presentation" }, g.label), ...g.modes.map((m) => row(m, state.chosen === m.id))] : [])),
          ),
      )
    }

    const inject = ["slots", "remote", "remote.commands"]

    function apply(ctx) {
      if (typeof document !== "undefined") ctx.effect(installStyles, "kriya-work: styles")
      ctx.slots.inject("conversation.input.left", () =>
        ctx.slots.register(
          {
            name: "conversation.input.left",
            id: "kriya.work-mode",
            order: 20,
            inject: (sessionId) => ({
              sessionId,
              pick: async (command) => {
                // The whole command line, as DSH's own plan chip sends "/plan off"
                const result = await ctx.remote.commands.execute(sessionId, command, [])
                if (!result.ok) return `${result.error.message} (${result.error.code})`
                return result.value === undefined ? `unknown command: ${command}` : null
              },
            }),
          },
          ModeChip,
        ),
      )
    }

    return { apply, inject, ModeChip, API }
  },
})
