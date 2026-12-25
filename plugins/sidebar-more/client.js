// Tidy sidebar, browser half (Harness 3.1, switch sidebar-more; Kriya-Tavi REAUDIT HXR-80). Kriya adds many
// pages to DSH's panel list, which DSH draws at full height, so the session list between it and the foot
// had no room and Settings was pushed to the window's edge. DSH already folds unpinned pages into its own
// "More" launcher once a `sidebar.panellist.actions` entry exists (its README: pin choices are in memory
// only, "available to other registrations"). This entry fills that menu (the folded pages, then "Edit
// sidebar…"), keeps the person's choices in this browser's localStorage, and re-applies them through the
// sidebar's own setPinned on every load. CSS only keeps the list and the sessions apart on short windows.
// No DSH file is edited. Off unless KRIYA_SIDEBAR_MORE=on (the row is disabled).
window.__ModuleLoader__.load({
  id: "@kriya-ai/harness-sidebar-more",
  factory: (require) => {
    const React = require("react")
    const { MenuItemButton } = require("@deepseek-ai/dsh-client-ui-primitives")
    const h = React.createElement

    const KEY = "kriya.sidebar.pins.v1"
    // Shown by default: the pages people open most. Every other page (and any added later) starts in More.
    const VISIBLE = Object.freeze(["kriya-projects", "kriya-edit", "kriya-video", "kriya-skills", "kriya-mission", "kriya-campaigns", "kriya-automations", "kriya-stats"])
    // DSH never folds its Plugins page (setPinned ignores it)
    const FIXED = "plugins"
    // A page that another one holds has no row of its own, nor a place here, while that one is there: the Editing Studio
    // is one of the two halves of Video (H4-43 D1). What the person saved about it stays saved
    const HELD = Object.freeze({ "kriya-edit": "kriya-video" })
    const heldBy = (id, ids) => Object.hasOwn(HELD, id) && ids.includes(HELD[id])

    function readPrefs(storage = globalThis.localStorage) {
      try {
        const value = JSON.parse(storage?.getItem(KEY) ?? "{}")
        return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "boolean")) : {}
      } catch {
        return {}
      }
    }
    function writePrefs(prefs, storage = globalThis.localStorage) {
      try {
        if (Object.keys(prefs).length) storage?.setItem(KEY, JSON.stringify(prefs))
        else storage?.removeItem(KEY)
      } catch {
        // Private mode or a full quota: the choice still applies until reload
      }
    }
    const shown = (id, prefs) => id === FIXED || (typeof prefs[id] === "boolean" ? prefs[id] : VISIBLE.includes(id))

    const CSS = `
/* The page list shrinks and scrolls before the sessions do; the sessions always keep room; the foot stays clear of the edge */
.hHd-Xa_root:not(.hHd-Xa_collapsed) .hHd-Xa_panelList { flex: 0 1 auto; min-height: 88px; overflow-y: auto; overscroll-behavior: contain; }
.hHd-Xa_root:not(.hHd-Xa_collapsed) .hHd-Xa_regionArea { min-height: 160px; }
.hHd-Xa_root:not(.hHd-Xa_collapsed) .hHd-Xa_footArea { padding-bottom: 8px; }
.kriya-sidebar-edit { width: min(400px, calc(100vw - 24px)); max-height: min(640px, calc(100vh - 48px)); box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; padding: 18px; background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary); }
.kriya-sidebar-edit[open] { display: flex; flex-direction: column; gap: 10px; }
.kriya-sidebar-edit::backdrop { background: rgb(0 0 0 / .32); }
.kriya-sidebar-edit h2 { margin: 0; font-size: 15px; }
.kriya-sidebar-edit p { margin: 0; font-size: 13px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.kriya-sidebar-edit ul { list-style: none; margin: 0; padding: 0; overflow-y: auto; min-height: 0; }
.kriya-sidebar-edit label { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 6px; border-radius: 10px; cursor: pointer; font-size: 14px; }
.kriya-sidebar-edit label:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kriya-sidebar-edit input { width: 18px; height: 18px; margin: 0; accent-color: var(--dsw-alias-link); flex: none; }
.kriya-sidebar-edit .row { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.kriya-sidebar-edit button { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; cursor: pointer; font: inherit; font-size: 14px; }
.kriya-sidebar-edit button.primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary)); color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1, #fff)); border-color: transparent; }
.kriya-sidebar-edit :focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
@media (max-width: 760px), (pointer: coarse) { .hHd-Xa_moreMenu [role^="menuitem"] { min-height: 44px; } }
`

    let applyAll = () => {}

    /** The person's own choice of what the sidebar shows, in a native <dialog>; each tick applies at once */
    function openEditor(entries) {
      const dialog = document.createElement("dialog")
      dialog.className = "kriya-sidebar-edit"
      dialog.setAttribute("aria-labelledby", "kriya-sidebar-edit-title")
      const title = document.createElement("h2")
      title.id = "kriya-sidebar-edit-title"
      title.textContent = "Edit sidebar"
      const text = document.createElement("p")
      text.textContent = "Ticked pages show in the sidebar; the rest stay one click away under More. Saved in this browser."
      const list = document.createElement("ul")
      const boxes = []
      for (const entry of entries) {
        const item = document.createElement("li")
        const label = document.createElement("label")
        const box = document.createElement("input")
        box.type = "checkbox"
        box.checked = shown(entry.id, readPrefs())
        // DSH never folds Plugins: shown ticked and disabled, so the dialog never offers a choice it ignores
        if (entry.id === FIXED) {
          box.disabled = true
          label.title = "Always shown"
        }
        box.addEventListener("change", () => {
          const prefs = readPrefs()
          prefs[entry.id] = box.checked
          writePrefs(prefs)
          applyAll()
        })
        if (entry.id !== FIXED) boxes.push([entry.id, box])
        const name = document.createElement("span")
        name.textContent = entry.id === FIXED ? `${entry.label} (always shown)` : entry.label
        label.append(box, name)
        item.append(label)
        list.append(item)
      }
      const row = document.createElement("div")
      row.className = "row"
      const reset = document.createElement("button")
      reset.type = "button"
      reset.textContent = "Reset to default"
      reset.onclick = () => {
        writePrefs({})
        applyAll()
        for (const [id, box] of boxes) box.checked = shown(id, {})
      }
      const done = document.createElement("button")
      done.type = "button"
      done.className = "primary"
      done.textContent = "Done"
      done.onclick = () => dialog.close()
      row.append(reset, done)
      dialog.append(title, text, list, row)
      dialog.addEventListener("close", () => dialog.remove())
      document.body.append(dialog)
      dialog.showModal()
      done.focus()
    }

    /** The More menu's rows: the folded pages, then Edit sidebar… */
    function MoreMenu({ entries: all = [], onOpen, onDismiss }) {
      const ids = all.map((entry) => entry.id)
      const entries = all.filter((entry) => !heldBy(entry.id, ids))
      const folded = entries.filter((entry) => !entry.pinned)
      return h(
        React.Fragment,
        null,
        ...folded.map((entry) =>
          h(MenuItemButton, { key: entry.id, current: entry.active === true, onSelect: () => { onDismiss?.(); onOpen?.(entry.id) } }, entry.label)
        ),
        h(MenuItemButton, { key: "kriya-edit-sidebar", separatorBefore: folded.length > 0, onSelect: () => { onDismiss?.(); openEditor(entries) } }, "Edit sidebar…")
      )
    }

    const inject = ["slots"]
    function apply(ctx) {
      // The sidebar's own pin callback, from its slot registration's typed `inject` (StoredEntry.inject)
      const setPinned = () => ctx.slots.entriesOfSlot("sidebar")[0]?.inject?.()?.setPinned
      applyAll = () => {
        const pin = setPinned()
        if (typeof pin !== "function") return
        const prefs = readPrefs()
        const ids = ctx.slots.entriesOfSlot("sidebar.panellist").map((entry) => entry.options?.id)
        for (const id of ids) if (typeof id === "string" && id !== FIXED) pin(id, !heldBy(id, ids) && shown(id, prefs))
      }
      if (typeof document !== "undefined")
        ctx.effect(() => {
          const style = document.createElement("style")
          style.dataset.plugin = "@kriya-ai/harness-sidebar-more"
          style.textContent = CSS
          document.head.append(style)
          return () => style.remove()
        }, "kriya-sidebar-more: styles")
      // Re-apply whenever pages come or go, and once the sidebar itself is registered
      ctx.effect(() => ctx.slots.subscribe("sidebar.panellist", applyAll), "kriya-sidebar-more: pages")
      ctx.effect(() => ctx.slots.subscribe("sidebar", applyAll), "kriya-sidebar-more: sidebar")
      ctx.slots.inject("sidebar.panellist.actions", () =>
        ctx.slots.register({ name: "sidebar.panellist.actions", id: "kriya.sidebar-more" }, MoreMenu)
      )
      applyAll()
    }
    return { apply, inject, MoreMenu, openEditor, readPrefs, writePrefs, shown, KEY, VISIBLE }
  },
})
