import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createContext, runInContext } from "node:vm"

// HXR-64: plugins/work/client.js must stop polling /api/kriya.work once HTTP 404 reports
// the route absent (modes3 off), without disabling polling on transient 5xx/network errors
// or breaking session switching when modes3 is on.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const CLIENT_SRC = readFileSync(join(ROOT, "plugins", "work", "client.js"), "utf8")

function mountWorkClient(fetchImpl, extra = {}) {
  let loaded = null
  let nextTimerId = 1
  const intervals = new Map()
  const states = []
  const refs = []
  const effects = []
  const memos = []
  let hookIdx = 0
  let refIdx = 0
  let effectIdx = 0
  let memoIdx = 0
  let currentProps = null

  const depsChanged = (prev, next) => !prev || prev.length !== next.length || next.some((v, i) => !Object.is(v, prev[i]))
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat().filter((c) => c !== null && c !== false && c !== undefined) })
  const react = {
    createElement: h,
    useState(init) {
      const i = hookIdx++
      if (!(i in states)) states[i] = typeof init === "function" ? init() : init
      const set = (next) => {
        states[i] = typeof next === "function" ? next(states[i]) : next
      }
      return [states[i], set]
    },
    useRef(init) {
      const i = refIdx++
      if (!(i in refs)) refs[i] = { current: init }
      return refs[i]
    },
    useCallback(fn, deps) {
      const i = memoIdx++
      const prev = memos[i]
      if (!prev || depsChanged(prev.deps, deps)) memos[i] = { fn, deps }
      return memos[i].fn
    },
    useEffect(fn, deps) {
      const i = effectIdx++
      const prev = effects[i]
      if (!prev || depsChanged(prev.deps, deps)) effects[i] = { fn, deps, cleanup: prev?.cleanup, pending: true }
    },
  }

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (mod) => {
          loaded = mod.factory((id) => (id === "react" ? react : id === "react-dom" ? (extra.reactDom ?? null) : null))
        },
      },
      ...extra.window,
    },
    document: extra.document ?? { addEventListener: () => {}, removeEventListener: () => {} },
    Math,
    fetch: fetchImpl,
    URLSearchParams,
    setInterval: (fn, ms) => {
      const id = nextTimerId++
      intervals.set(id, { fn, ms })
      return id
    },
    clearInterval: (id) => {
      intervals.delete(id)
    },
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
  }
  runInContext(CLIENT_SRC, createContext(sandbox))

  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }

  async function render(props = currentProps) {
    currentProps = props
    hookIdx = 0
    refIdx = 0
    effectIdx = 0
    memoIdx = 0
    const tree = loaded.ModeChip(props)
    for (const slot of effects) {
      if (slot?.pending) {
        slot.cleanup?.()
        slot.pending = false
        slot.cleanup = slot.fn()
      }
    }
    await flushMicrotasks()
    return tree
  }

  function rerenderSync() {
    hookIdx = 0
    refIdx = 0
    effectIdx = 0
    memoIdx = 0
    return loaded.ModeChip(currentProps)
  }

  async function tick() {
    for (const entry of [...intervals.values()]) entry.fn()
    await flushMicrotasks()
    return rerenderSync()
  }

  function unmount() {
    for (const slot of effects) {
      slot?.cleanup?.()
      if (slot) slot.cleanup = undefined
    }
  }

  return {
    loaded,
    render,
    rerenderSync,
    tick,
    unmount,
    activeTimers: () => intervals.size,
  }
}

const sampleState = (chosen = "auto", mode = "quick") => ({
  chosen,
  mode,
  groups: [
    {
      label: "Do",
      modes: [
        { id: "quick", label: "Quick", what: "Fast fix." },
        { id: "review", label: "Review", what: "Read-only review." },
      ],
    },
  ],
})

test("HXR-64: stops polling after the first HTTP 404, renders null, and does not re-probe on session switch", async () => {
  const calls = []
  const app = mountWorkClient(async (url) => {
    calls.push(url)
    return { ok: false, status: 404, json: async () => ({}) }
  })

  await app.render({ sessionId: "session-1", pick: async () => null })
  assert.equal(calls.length, 1)
  assert.equal(app.activeTimers(), 0)
  assert.equal(app.rerenderSync(), null)

  // Session switch on the same host does not send another 404 probe or start a timer
  await app.render({ sessionId: "session-2", pick: async () => null })
  assert.equal(calls.length, 1)
  assert.equal(app.activeTimers(), 0)
  assert.equal(app.rerenderSync(), null)
})

test("HXR-64: keeps polling normally on HTTP 200, updates mode chip state, and switches sessions cleanly", async () => {
  const calls = []
  let payload = sampleState("auto", "quick")
  const app = mountWorkClient(async (url) => {
    calls.push(url)
    return { ok: true, status: 200, json: async () => payload }
  })

  await app.render({ sessionId: "session-1", pick: async () => null })
  assert.equal(calls.length, 1)
  assert.equal(calls[0], "api/kriya.work?session=session-1")
  assert.equal(app.activeTimers(), 1)
  const initial = app.rerenderSync()
  assert.equal(initial.children[0].props["aria-label"], "Work mode: Auto · Quick. Change mode")

  payload = sampleState("review", "review")
  const updated = await app.tick()
  assert.equal(calls.length, 2)
  assert.equal(app.activeTimers(), 1)
  assert.equal(updated.children[0].props["aria-label"], "Work mode: Review. Change mode")

  await app.render({ sessionId: "session-2", pick: async () => null })
  assert.equal(calls.length, 3)
  assert.equal(calls[2], "api/kriya.work?session=session-2")
  assert.equal(app.activeTimers(), 1)

  app.unmount()
  assert.equal(app.activeTimers(), 0)
})

test("HXR-64: transient HTTP 500 and network errors do not permanently kill polling", async () => {
  let step = 0
  const calls = []
  const app = mountWorkClient(async (url) => {
    calls.push(url)
    step++
    if (step === 1) return { ok: false, status: 500, json: async () => ({ error: "temporary" }) }
    if (step === 2) throw new Error("network blip")
    return { ok: true, status: 200, json: async () => sampleState("quick", "quick") }
  })

  await app.render({ sessionId: "session-1", pick: async () => null })
  assert.equal(calls.length, 1)
  assert.equal(app.activeTimers(), 1)
  assert.equal(app.rerenderSync(), null)

  assert.equal(await app.tick(), null)
  assert.equal(calls.length, 2)
  assert.equal(app.activeTimers(), 1)

  const recovered = await app.tick()
  assert.equal(calls.length, 3)
  assert.equal(app.activeTimers(), 1)
  assert.equal(recovered.children[0].props["aria-label"], "Work mode: Quick. Change mode")

  app.unmount()
  assert.equal(app.activeTimers(), 0)
})

test("MODE-MENU-01: the mode menu opens in <body> (portal), fixed above the chip, so the activity dock can't cover it", async () => {
  const listeners = {}
  const body = { tag: "body" }
  const doc = { body, addEventListener: (k, fn) => (listeners[k] = fn), removeEventListener: (k) => delete listeners[k] }
  const win = { innerWidth: 1280, innerHeight: 900, addEventListener: () => {}, removeEventListener: () => {} }
  const reactDom = { createPortal: (el, into) => ({ portal: el, into }) }
  const app = mountWorkClient(async () => ({ ok: true, status: 200, json: async () => sampleState("learn", "learn") }), { reactDom, document: doc, window: win })
  const props = { sessionId: "s", pick: async () => null }
  await app.render(props)
  let tree = app.rerenderSync()
  // The chip's own box: near the bottom of the window, as in the composer
  tree.props.ref.current = { getBoundingClientRect: () => ({ left: 800, top: 1000 - 100, bottom: 932 }), contains: (t) => t === "chip", querySelector: () => null }
  const chip = tree.children[0]
  chip.props.onClick()
  await app.render(props)
  tree = app.rerenderSync()
  const portal = tree.children[1]
  assert.equal(portal.into, body)
  const style = portal.portal.props.style
  assert.equal(style.position, "fixed")
  assert.equal(style.bottom, 900 - 900 + 8)
  assert.equal(style.width, 360)
  assert.equal(style.left, 800)
  assert.equal(chip.props["aria-haspopup"], "menu")
  // Clicks inside the portalled menu don't close it; outside ones do
  portal.portal.props.ref.current = { contains: (t) => t === "inside" }
  listeners.pointerdown({ target: "inside" })
  assert.ok(app.rerenderSync().children[1], "still open after a click inside the menu")
  listeners.pointerdown({ target: "elsewhere" })
  assert.equal(app.rerenderSync().children[1], undefined, "closed after a click outside")
  app.unmount()
})

test("MODE-MENU-02: on a 360 px screen the menu stays inside the viewport", async () => {
  const win = { innerWidth: 360, innerHeight: 740, addEventListener: () => {}, removeEventListener: () => {} }
  const doc = { body: {}, addEventListener: () => {}, removeEventListener: () => {} }
  const app = mountWorkClient(async () => ({ ok: true, status: 200, json: async () => sampleState() }), { reactDom: { createPortal: (el) => ({ portal: el }) }, document: doc, window: win })
  const props = { sessionId: "s", pick: async () => null }
  await app.render(props)
  let tree = app.rerenderSync()
  tree.props.ref.current = { getBoundingClientRect: () => ({ left: 150, top: 660 }), contains: () => false, querySelector: () => null }
  tree.children[0].props.onClick()
  await app.render(props)
  const style = app.rerenderSync().children[1].portal.props.style
  assert.equal(style.width, 336)
  assert.equal(style.left, 12)
  assert.ok(style.left + style.width <= 360 - 12)
  assert.equal(style.maxHeight, 560)
  app.unmount()
})
