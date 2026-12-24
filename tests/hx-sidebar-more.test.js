import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { createContext, runInContext } from "node:vm"

// Harness 3.1 tidy sidebar (switch sidebar-more; Kriya-Tavi REAUDIT HXR-80): DSH's own More launcher gets
// Kriya's entry, the default and saved choices are applied through the sidebar's own setPinned, Plugins is
// never folded, a broken or foreign localStorage value falls back to the default, and no DSH file is touched.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const SOURCE = readFileSync(join(ROOT, "plugins", "sidebar-more", "client.js"), "utf8")

function load(storage = new Map()) {
  let loaded
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), Fragment: "Fragment" }
  const MenuItemButton = "MenuItemButton"
  const localStorage = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) }
  const sandbox = {
    window: { __ModuleLoader__: { load: (m) => { loaded = m.factory((id) => (id === "react" ? react : id === "@deepseek-ai/dsh-client-ui-primitives" ? { MenuItemButton } : null)) } } },
    localStorage,
    JSON,
    Object,
    Array,
  }
  runInContext(SOURCE, createContext(sandbox))
  return { plugin: loaded, storage }
}

// Objects made inside the vm context belong to another realm: compare their JSON
const plain = (v) => JSON.parse(JSON.stringify(v))

const PAGES = ["kriya-projects", "kriya-edit", "kriya-skills", "kriya-crew", "kriya-mcp-servers", "kriya-mission", "kriya-automations", "kriya-memory", "kriya-hooks", "kriya-settings", "schedules", "plugins"]

function host(pages = PAGES) {
  const pins = new Map()
  const listeners = new Map()
  const registered = []
  const ctx = {
    slots: {
      entriesOfSlot: (key) =>
        key === "sidebar" ? [{ inject: () => ({ setPinned: (id, pinned) => (id === "plugins" ? undefined : pins.set(id, pinned)) }) }] : key === "sidebar.panellist" ? pages.map((id) => ({ options: { id } })) : [],
      subscribe: (key, fn) => {
        listeners.set(key, fn)
        return () => listeners.delete(key)
      },
      inject: (_key, fn) => fn(),
      register: (options, component) => registered.push({ options, component }),
    },
    effect: (fn) => fn(),
  }
  return { ctx, pins, listeners, registered }
}

test("default: five everyday pages stay; every other page folds into More; Plugins is never folded", () => {
  const { plugin } = load()
  const { ctx, pins, listeners, registered } = host()
  plugin.apply(ctx)
  assert.deepEqual([...pins].filter(([, shown]) => shown).map(([id]) => id), ["kriya-projects", "kriya-edit", "kriya-skills", "kriya-mission", "kriya-automations"])
  assert.deepEqual([...pins].filter(([, shown]) => !shown).map(([id]) => id), ["kriya-crew", "kriya-mcp-servers", "kriya-memory", "kriya-hooks", "kriya-settings", "schedules"])
  assert.ok(!pins.has("plugins"))
  // DSH's More launcher appears only while this slot has an entry
  assert.deepEqual(plain(registered.map((r) => r.options)), [{ name: "sidebar.panellist.actions", id: "kriya.sidebar-more" }])
  // Re-applied when pages come or go and when the sidebar registers
  assert.deepEqual([...listeners.keys()].sort(), ["sidebar", "sidebar.panellist"])
})

test("saved choices win over the default and survive a reload; a broken value falls back to the default", () => {
  const storage = new Map([["kriya.sidebar.pins.v1", JSON.stringify({ "kriya-crew": true, "kriya-edit": false, junk: "yes" })]])
  const { plugin } = load(storage)
  const { ctx, pins } = host()
  plugin.apply(ctx)
  assert.equal(pins.get("kriya-crew"), true)
  assert.equal(pins.get("kriya-edit"), false)
  assert.deepEqual(plain(plugin.readPrefs({ getItem: () => "{not json" })), {})
  assert.deepEqual(plain(plugin.readPrefs({ getItem: () => "[1,2]" })), {})
  assert.deepEqual(plain(plugin.readPrefs({ getItem: () => { throw new Error("denied") } })), {})
  plugin.writePrefs({}, { removeItem: (k) => storage.delete(k) })
  assert.ok(!storage.has("kriya.sidebar.pins.v1"), "an empty choice removes the key")
})

test("More menu: the folded pages open (closing the menu first), the active one is marked, Edit sidebar… is last", () => {
  const { plugin } = load()
  const opened = []
  let dismissed = 0
  const entries = [
    { id: "kriya-projects", label: "Projects", pinned: true, active: false },
    { id: "kriya-crew", label: "Crew", pinned: false, active: true },
    { id: "kriya-hooks", label: "Hooks", pinned: false, active: false },
  ]
  const tree = plugin.MoreMenu({ entries, onOpen: (id) => opened.push(id), onDismiss: () => dismissed++ })
  const rows = tree.children
  assert.deepEqual(rows.map((r) => r.children[0]), ["Crew", "Hooks", "Edit sidebar…"])
  assert.equal(rows[0].props.current, true)
  assert.equal(rows[1].props.current, false)
  assert.equal(rows[2].props.separatorBefore, true)
  rows[1].props.onSelect()
  assert.deepEqual(opened, ["kriya-hooks"])
  assert.equal(dismissed, 1)
  // Nothing folded: just Edit sidebar…, with no separator
  const none = plugin.MoreMenu({ entries: [entries[0]] }).children
  assert.equal(none.length, 1)
  assert.equal(none[0].props.separatorBefore, false)
})

test("no DSH file is edited; the CSS only touches the sidebar column while it's wide and keeps 44 px targets", () => {
  assert.doesNotMatch(SOURCE, /node_modules/)
  assert.match(SOURCE, /\.hHd-Xa_root:not\(\.hHd-Xa_collapsed\) \.hHd-Xa_panelList \{ flex: 0 1 auto;/)
  assert.match(SOURCE, /min-height: 44px/)
  const pkg = JSON.parse(readFileSync(join(ROOT, "plugins", "sidebar-more", "package.json"), "utf8"))
  assert.equal(pkg.name, "@kriya-ai/harness-sidebar-more")
  assert.equal(pkg.dsh.client.platform, "web")
})

test("H4-43r: with Video there, the Editing Studio has no row of its own, not in More nor in the editor, and no saved choice brings it back", () => {
  const saved = JSON.stringify({ "kriya-edit": true, "kriya-crew": true })
  const storage = new Map([["kriya.sidebar.pins.v1", saved]])
  const { plugin } = load(storage)
  const withVideo = host([...PAGES, "kriya-video"])
  plugin.apply(withVideo.ctx)
  assert.deepEqual([withVideo.pins.get("kriya-edit"), withVideo.pins.get("kriya-video"), withVideo.pins.get("kriya-crew")], [false, true, true])
  assert.equal(storage.get("kriya.sidebar.pins.v1"), saved, "what was saved stays, for the day Video isn't there")
  const { component: More } = withVideo.registered[0]
  const said = (ids) => JSON.stringify(More({ entries: ids.map((id) => ({ id, label: `Label of ${id}`, pinned: false })), onOpen() {}, onDismiss() {} }))
  assert.ok(!said(["kriya-edit", "kriya-video", "kriya-crew"]).includes("Label of kriya-edit"))
  assert.ok(said(["kriya-edit", "kriya-crew"]).includes("Label of kriya-edit"), "without Video it is listed as before")
  const without = host()
  plugin.apply(without.ctx)
  assert.equal(without.pins.get("kriya-edit"), true)
})

test("H4-43r: Video folds the Studio's row away itself, also with the tidy sidebar off, and gives it back when it goes", () => {
  let video
  const source = readFileSync(join(ROOT, "plugins", "video", "client.js"), "utf8")
  runInContext(source, createContext({ window: { __ModuleLoader__: { load: (m) => (video = m.factory(() => ({ createElement: () => null }))) } } }))
  const h = host([...PAGES, "kriya-video"])
  const undo = []
  video.apply({ ...h.ctx, effect: (fn) => undo.push(fn()) })
  assert.equal(h.pins.get("kriya-edit"), false)
  assert.ok(h.registered.some((r) => r.options.id === "kriya-video"))
  // The sidebar came later, or the person's choices were applied again
  h.pins.set("kriya-edit", true)
  h.listeners.get("sidebar.panellist")()
  assert.equal(h.pins.get("kriya-edit"), false)
  undo.forEach((d) => d?.())
  assert.equal(h.pins.get("kriya-edit"), true)
})
