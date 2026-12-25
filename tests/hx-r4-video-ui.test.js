import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { test } from "node:test"

import { videoRoute } from "../plugins/video/index.js"
import { readServers } from "../src/my-mcp.js"
import { safeRealpath } from "../src/skill-switches.js"
import { BRIDGES } from "../src/video-bridges.js"
import { bind } from "../src/video-session.js"
import { addProject } from "../src/video-store.js"
import { freshHome, ROOT } from "./helpers.js"

// HXR-256 (Harness 4.x Video): the Video page and its connector hub as a person meets them. The page's own module runs on
// a small stand-in for React that keeps state between draws; what it shows and what a click does come from the real
// route. No browser, no DSH, nothing leaves this machine.

const SOURCE = readFileSync(join(ROOT, "plugins", "video", "client.js"), "utf8")

/** React as far as the page uses it: state by place in the tree, effects left out (the test asks for the data itself) */
function reactFor() {
  const kept = new Map()
  let at = ""
  let n = 0
  const cell = (first) => {
    const id = `${at}#${n++}`
    if (!kept.has(id)) kept.set(id, first())
    return id
  }
  const react = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: { ...props, ...(children.length && { children: children.length === 1 ? children[0] : children }) } }),
    useState: (v) => {
      const id = cell(() => (typeof v === "function" ? v() : v))
      return [kept.get(id), (next) => void kept.set(id, typeof next === "function" ? next(kept.get(id)) : next)]
    },
    useRef: (current) => kept.get(cell(() => ({ current }))),
    useMemo: (f) => f(),
    useCallback: (f) => f,
    useEffect: () => {},
    useSyncExternalStore: (_subscribe, get) => get(),
  }
  /** Everything drawn: its elements in order, each with its own text */
  function draw(node, path = "", out = []) {
    if (node === null || node === undefined || typeof node === "boolean") return ""
    if (typeof node === "string" || typeof node === "number") return String(node)
    if (Array.isArray(node)) {
      const keys = node.map((c) => c?.props?.key).filter((k) => k !== undefined)
      assert.equal(new Set(keys).size, keys.length, `two siblings share a key: ${keys}`)
      return node.map((c, i) => draw(c, `${path}/${c?.props?.key ?? i}`, out)).join(" ")
    }
    if (typeof node.type === "function") {
      at = `${path}<${node.type.name}>`
      n = 0
      return draw(node.type(node.props), at, out)
    }
    const el = { ...node.props, type: node.type }
    if (node.type !== "fragment") out.push(el)
    el.text = draw(node.props.children, `${path}<${node.type}>`, out).replace(/\s+/g, " ").trim()
    return el.text
  }
  return { react, draw }
}

const ENV = { PATH: "", KRIYA_MCP_OAUTH: "on", KRIYA_AUTOMATIONS: "on" }
// The catalogue is this process's own, as when `kriya --mcp-oauth` started it
process.env.KRIYA_MCP_OAUTH = "on"
/** The page over its real route, in a home of its own */
function open({ home = freshHome(), env = {}, ...more } = {}) {
  const route = videoRoute({ sessions: { live: new Map() }, home, env: { ...ENV, ...env }, sync: async () => {}, status: () => [], look: () => null, ...more })
  const asked = []
  let down = false
  const net = async (url, init = {}) => {
    asked.push({ url, ...(init.body && { body: JSON.parse(init.body) }) })
    if (down) throw new TypeError("fetch failed")
    return route.page(new Request(`http://127.0.0.1/${url}`, { method: init.method, headers: init.headers, body: init.body }))
  }
  const { react, draw } = reactFor()
  let video
  const window = { __ModuleLoader__: { load: (m) => (video = m.factory((id) => (id === "react" ? react : assert.fail(`the page asks for ${id}`)))) } }
  new Function("window", "fetch", "requestAnimationFrame", SOURCE)(window, net, () => {})
  const page = () => {
    const out = []
    const text = draw({ type: video.VideoPage, props: {} }, "", out).replace(/\s+/g, " ").trim()
    const all = (type, name) => out.filter((e) => e.type === type && (name === undefined || (name instanceof RegExp ? name.test(e["aria-label"] ?? e.text) : (e["aria-label"] ?? e.text) === name)))
    const one = (type, name) => {
      const found = all(type, name)
      assert.equal(found.length, 1, `${found.length} × ${type} ${name}; there is: ${all(type).map((e) => e["aria-label"] ?? e.text).join(" | ")}`)
      return found[0]
    }
    return { text, out, all, one }
  }
  /** Presses a button and waits until what it started is done: every handler of the page returns its work */
  const press = async (name) => {
    const button = page().one("button", name)
    assert.ok(!button.disabled, `${name} is off`)
    await button.onClick({})
    return page()
  }
  const load = async () => (await net(video.API)).json()
  /** What the page's own first look does */
  const start = async () => ((video.store.data = await load()), page())
  return { home, video, asked, page, press, start, down: (v) => (down = v) }
}

function shoot() {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-shoot-")))
  mkdirSync(join(dir, "footage"))
  for (const f of ["one.mp4", "two.wav", "three.png"]) writeFileSync(join(dir, "footage", f), f)
  return dir
}

test("VIDEO-UI-01: one page, two tabs that name their panel, five views; loading and failing are said, and old data stays with a warning", async () => {
  const p = open()
  let now = p.page()
  assert.deepEqual(now.all("h1").map((e) => e.text), ["Video"])
  assert.equal(now.all("div", "Loading").length, 1)
  p.video.store.error = "Kriya Harness isn't answering; is it still running?"
  now = p.page()
  assert.match(now.out.find((e) => e.role === "alert").text, /^Video couldn't be loaded: .*Try again$/)
  assert.equal(now.all("div", "Loading").length, 0, "a failure isn't still loading")
  now = await p.start()
  assert.match(now.text, /This page may be out of date: Kriya Harness isn't answering/)
  assert.match(now.text, /Start with your footage/)
  p.video.store.error = ""
  now = p.page()
  assert.doesNotMatch(now.text, /out of date|couldn't be loaded/)

  const tabs = now.out.filter((e) => e.role === "tab")
  assert.deepEqual(tabs.map((t) => [t.id, t["aria-selected"], t.tabIndex, t["aria-controls"]]), [["kh-vd-tab-agent", true, 0, "kh-vd-panel"], ["kh-vd-tab-studio", false, -1, "kh-vd-panel"]])
  assert.equal(now.out.find((e) => e.id === "kh-vd-panel")["aria-labelledby"], "kh-vd-tab-agent")
  const views = now.one("div", "Video Agent")
  assert.equal(views.role, "group")
  assert.equal(views.text, "Projects New session Styles and notes Connectors Sessions")
  for (const [view, says] of [["New session", /A session works in a project/], ["Styles and notes", /./], ["Connectors", /What Video sessions can reach outside their folder/], ["Sessions", /No session yet/], ["Projects", /Start with your footage/]]) {
    now = await p.press(view)
    assert.match(now.text, says, view)
    assert.deepEqual(now.all("button").filter((b) => b["aria-pressed"] === true && ["Projects", "New session", "Styles and notes", "Connectors", "Sessions"].includes(b.text)).map((b) => b.text), [view])
    // Nothing a screen reader meets without a name
    for (const e of now.out.filter((x) => ["button", "input", "select", "textarea"].includes(x.type) && !x.hidden)) assert.ok(e["aria-label"] || e.text || e.type !== "button", `a nameless button in ${view}`)
  }
  // The arrow keys move between the two tabs
  const bar = now.one("div", "Two ways to edit")
  assert.equal(bar.role, "tablist")
  bar.onKeyDown({ key: "ArrowRight" })
  assert.equal(p.page().out.find((e) => e.role === "tab" && e["aria-selected"]).id, "kh-vd-tab-studio")
  bar.onKeyDown({ key: "Tab" })
  assert.equal(p.video.store.half, "studio")
})

test("VIDEO-UI-02: a project opens as its own footage, each clip with a name; leaving the list needs a second yes and touches no file", async () => {
  const home = freshHome()
  const folder = shoot()
  const { id } = addProject({ folder, name: "Kyoto" }, home)
  const p = open({ home })
  let now = await p.start()
  assert.match(now.one("section", "Projects").text, /Kyoto/)
  now = await p.press("Kyoto")
  assert.deepEqual([p.video.store.project, p.asked.at(-1).url], [id, `api/kriya.video?project=${id}`])
  assert.deepEqual(now.all("ul", "Footage, each clip as wide as it is long").length, 1)
  assert.deepEqual(now.all("button").filter((b) => b.className === "kh-vd-clip").map((b) => b["aria-label"]).sort(), ["one.mp4, length not known", "three.png, a picture", "two.wav, length not known"])
  assert.match(now.text, /Sessions may only read these\./)
  assert.match(now.text, /None yet\. The first one starts from the brief above\./)
  now = await p.press("one.mp4, length not known")
  assert.match(now.one("div", "one.mp4").text, /Length, frame and sound need ffprobe, which isn't on this computer\./)
  now = await p.press("Remove")
  assert.equal(p.asked.filter((a) => a.body).length, 0, "one press asks, it does nothing")
  now = await p.press("Remove from Video")
  assert.deepEqual(p.asked.filter((a) => a.body).map((a) => a.body), [{ action: "project.remove", id }])
  assert.match(now.text, /Start with your footage/)
  assert.deepEqual(readdirSync(join(folder, "footage")).sort(), ["one.mp4", "three.png", "two.wav"])
})

test("VIDEO-UI-03: each state of a session has its own words and tone, touched footage is said, and a record it can't read is shown as that", async () => {
  const home = freshHome()
  const { id } = addProject({ folder: shoot(), name: "Kyoto" }, home)
  const states = { running: ["Working", "run"], "waiting for approval": ["Needs your approval", "wait"], "waiting for you": ["Needs your answer", "wait"], failed: ["Stopped by an error", "bad"], stopped: ["Stopped", ""], verified: ["Check passed", "ok"], idle: ["Idle", ""] }
  const board = []
  for (const state of Object.keys(states)) {
    const { session } = await bind({ project: id, styles: [], title: state, tools: [] }, home)
    if (state !== "idle") board.push({ session, state, ...(state === "failed" && { error: "The model stopped answering." }) })
  }
  const p = open({ home, board: () => board })
  await p.start()
  let now = await p.press("Sessions")
  const cards = now.all("li").filter((e) => e.className?.startsWith("kh-page-card"))
  assert.equal(cards.length, 7)
  for (const [state, [word, tone]] of Object.entries(states)) {
    const card = cards.find((c) => c.text.startsWith(`${state} `))
    assert.ok(card.text.startsWith(`${state} ${word} `), card.text)
    assert.equal(card.className, `kh-page-card${tone === "wait" ? " wait" : ""}`, state)
    assert.ok(now.all("span").some((s) => s.className === `kh-page-tag ${tone}`.trim() && s.text === word), state)
  }
  assert.match(cards.find((c) => c.text.startsWith("failed ")).text, /The model stopped answering\./)
  const [first, second] = p.video.store.data.sessions
  Object.assign(first, { changed: ["footage/one.mp4"] })
  Object.assign(second, { damaged: "It can't be read (Unexpected end of JSON input)." })
  now = p.page()
  assert.match(now.text, /Look at your footage: footage\/one\.mp4 changed or went missing while this session worked\./)
  assert.match(now.text, /A session Kriya can't read It can't be read/)
})

test("VIDEO-UI-04: the hub shows every connector once, under its group, with who is behind it; a search and a kind narrow it", async () => {
  const p = open()
  await p.start()
  let now = await p.press("Connectors")
  const { words, connectors } = p.video.store.data
  assert.ok(connectors.bridges.length >= BRIDGES.length)
  const names = () => now.out.filter((e) => e.type === "button" && e.className === "kh-vd-open").map((e) => e.text)
  assert.deepEqual(names().sort(), connectors.bridges.map((b) => b.name).sort())
  for (const g of words.groups) {
    const group = now.one("div", g.label)
    for (const b of connectors.bridges.filter((x) => g.categories.includes(x.category))) {
      assert.ok(group.text.includes(b.name), `${b.name} under ${g.label}`)
      assert.ok(group.text.includes(words.tiers[b.tier][0]), b.name)
    }
  }
  // Track E rule 8: named only to say they aren't part of Kriya
  assert.ok(!names().some((n) => /remotion|gsap/i.test(n)))
  assert.match(now.one("section", "Your own").text, /Remotion and GSAP aren't part of Kriya/)

  const search = (value) => (now.one("input", "Search connectors").onChange({ target: { value } }), (now = p.page()))
  search("blender")
  assert.ok(names().length >= 1 && names().length < connectors.bridges.length)
  assert.ok(names().some((n) => /blender/i.test(n)))
  assert.match(now.out.find((e) => e.role === "status" && /found/.test(e.text)).text, /^\d+ connectors? found$/)
  search("no such thing at all")
  assert.deepEqual(names(), [])
  assert.match(now.text, /Nothing here goes by that/)
  search("")
  const [category, label] = Object.entries(words.categories)[0]
  now = await p.press(label)
  assert.deepEqual(names().sort(), connectors.bridges.filter((b) => b.category === category).map((b) => b.name).sort())
})

test("VIDEO-UI-05: opening a connector adds nothing; adding it is one click, always asks, and then it is Video's own and off again", async () => {
  const p = open()
  await p.start()
  await p.press("Connectors")
  const official = p.video.store.data.connectors.bridges.find((b) => b.tier === "official" && !b.program && !b.form)
  let now = await p.press(official.name)
  const drawer = now.one("dialog")
  assert.equal(now.out.find((e) => e.id === drawer["aria-labelledby"]).text, official.name)
  assert.ok(drawer.text.includes(official.source.replace(/^https:\/\//, "")))
  assert.deepEqual(p.asked.filter((a) => a.body), [], "looking is not adding")
  assert.deepEqual(readServers(p.home), [])
  now = await p.press("Add to Video")
  assert.deepEqual(p.asked.filter((a) => a.body).map((a) => a.body), [{ action: "connector.add", preset: official.id }])
  const [made] = readServers(p.home)
  assert.deepEqual([made.scope, made.trust], ["video", "ask"])
  assert.match(now.one("section", "In Video").text, new RegExp(`${made.name}.*Asks before it acts`))
  now = await p.press("Close")
  assert.equal(now.all("dialog").length, 0)

  // Without the switch the hub can be looked at, says how to turn it on, and adds nothing
  const off = open({ env: { KRIYA_MCP_OAUTH: undefined } })
  await off.start()
  now = await off.press("Connectors")
  assert.match(now.text, /You can look at everything here\. The checked ones are added when Kriya Harness is started with kriya --mcp-oauth\./)
  now = await off.press(official.name)
  assert.equal(now.one("button", "Add to Video").disabled, true)
  assert.match(now.one("dialog").text, /Checked connectors are added when Kriya Harness is started with kriya --mcp-oauth\./)
})

test("VIDEO-UI-06: a connector's state is said in the route's words, and what the route refuses is said, not hidden", async () => {
  const p = open()
  await p.start()
  await p.press("Connectors")
  const official = p.video.store.data.connectors.bridges.find((b) => b.tier === "official" && !b.program && !b.form)
  await p.press(official.name)
  await p.press("Add to Video")
  await p.press("Close")
  const [server] = p.video.store.data.connectors.servers
  for (const [state, [word, tone]] of Object.entries(p.video.store.data.words.states)) {
    server.state = state
    const row = p.page().one("section", "In Video")
    assert.ok(row.text.endsWith(word), `${state}: ${row.text}`)
    assert.ok(p.page().out.some((e) => e.type === "i" && e.className === `kh-vd-sock ${tone}`), state)
  }
  // The server went away while the page was open
  const other = p.video.store.data.connectors.bridges.find((b) => b.tier === "official" && !b.program && !b.form && b.id !== official.id)
  await p.press(other.name)
  p.down(true)
  assert.match((await p.press("Add to Video")).one("dialog").text, /Kriya Harness isn't answering; is it still running\?/)
  assert.equal(readServers(p.home).length, 1)
  p.down(false)
  p.video.store.data.connectors.damage = "mcp-servers.json can't be read."
  assert.equal(p.page().one("button", "Add to Video").disabled, true)
  assert.match(p.page().text, /mcp-servers\.json can't be read\./)
})

test("VIDEO-UI-07: the Studio half says what this computer can do, and its button asks the Studio's own route for an address and nothing more", async () => {
  const says = { ready: /Open the Editing Studio/, off: /turned off on this computer\. To use it, start Kriya Harness with kriya --edit\./, untried: /isn't offered on Intel Macs yet/, none: /doesn't run on this kind of computer/ }
  for (const [env, platform, state] of [[{ KRIYA_EDIT: "on" }, "darwin-arm64", "ready"], [{}, "darwin-arm64", "off"], [{}, "darwin-x64", "untried"], [{}, "linux-x64", "none"]]) {
    const p = open({ env, platform })
    await p.start()
    assert.equal(p.video.store.data.studio, state)
    const now = await p.press(/^Editing Studio/)
    assert.match(now.one("section", "Editing Studio").text, says[state])
    assert.equal(now.all("button", "Open the Editing Studio").length, state === "ready" ? 1 : 0, state)
    assert.match(now.text, /They share nothing: no projects, no memory, no connectors, no sessions\./)
  }
  const { video } = open()
  const calls = []
  const went = []
  const reply = (value, status = 200) => async (url, init) => (calls.push([url, init.method, init.body]), new Response(JSON.stringify(value), { status }))
  await video.openStudio(reply({ url: "http://127.0.0.1:1/x" }), (url) => went.push(url))
  assert.deepEqual([calls, went], [[["api/kriya.edit.launch", "POST", "{}"]], ["http://127.0.0.1:1/x"]])
  await assert.rejects(video.openStudio(reply({ error: "FFmpeg is missing." }, 500), (url) => went.push(url)), /FFmpeg is missing\./)
  await assert.rejects(video.openStudio(async () => Promise.reject(new TypeError("x")), (url) => went.push(url)), /couldn't reach the Editing Studio/)
  assert.equal(went.length, 1, "nobody is sent anywhere on a failure")
})

test("VIDEO-UI-08: one row in the sidebar for both halves, whichever comes first, and the Studio's own comes back when Video goes", () => {
  const { video } = open()
  const run = (sidebarThere) => {
    const pins = []
    const listeners = {}
    const registered = []
    const undo = []
    let there = sidebarThere
    video.apply({
      effect: (fn) => undo.push(fn()),
      slots: {
        inject: (_slot, fn) => fn(),
        register: (options) => registered.push(options),
        entriesOfSlot: (slot) => (slot === "sidebar" && there ? [{ inject: () => ({ setPinned: (id, shown) => pins.push([id, shown]) }) }] : []),
        subscribe: (slot, fn) => ((listeners[slot] = fn), () => delete listeners[slot]),
      },
    })
    return { pins, listeners, registered, stop: () => undo.forEach((d) => d?.()), arrive: () => ((there = true), listeners.sidebar()) }
  }
  const usual = run(true)
  assert.deepEqual(usual.registered.map((r) => [r.name, r.key ?? r.id, r.label]), [["main", "kriya-video", undefined], ["sidebar.panellist", "kriya-video", "Video"]])
  assert.deepEqual(usual.pins, [["kriya-edit", false]])
  usual.listeners["sidebar.panellist"]()
  assert.deepEqual(usual.pins.at(-1), ["kriya-edit", false], "again when the list of pages changes")
  usual.stop()
  assert.deepEqual([usual.pins.at(-1), Object.keys(usual.listeners)], [["kriya-edit", true], []])
  // The sidebar registers after Video
  const late = run(false)
  assert.deepEqual(late.pins, [])
  late.arrive()
  assert.deepEqual(late.pins, [["kriya-edit", false]])
  assert.ok([...usual.pins, ...late.pins].every(([id]) => id === "kriya-edit"), "no other page's row is touched")
})

const IMPORT = /(?:^\s*(?:import|export)\b[^"'`;]*?from\s*|^\s*import\s*|\bimport\s*\(\s*)["']([^"']+)["']/gm
const here = (file) => relative(ROOT, file).split(sep).join("/")
/** Every file of ours these load, by any import, with who loads it */
function loadedBy(starts) {
  const seen = new Map(starts.map((f) => [join(ROOT, f), undefined]))
  for (const file of seen.keys())
    for (const [, from] of readFileSync(file, "utf8").matchAll(IMPORT)) if (from.startsWith(".")) {
      const next = resolve(dirname(file), from)
      if (!seen.has(next) && next.endsWith(".js")) seen.set(next, file)
    }
  return new Map([...seen].map(([file, by]) => [here(file), by && here(by)]))
}
const filesIn = (dir) => readdirSync(join(ROOT, dir), { recursive: true }).map((f) => `${dir}/${f.split(sep).join("/")}`).filter((f) => f.endsWith(".js"))

test("VIDEO-UI-09: Video and the Editing Studio load nothing of each other, by no path; the page knows only the Studio's row and route", () => {
  const video = ["plugins/video/index.js", ...filesIn("src").filter((f) => /^src\/video-[\w-]+\.js$/.test(f))]
  assert.ok(video.length >= 7, video.join())
  const studio = (f) => /^src\/edit\/|^plugins\/edit\//.test(f)
  const ofVideo = (f) => /^src\/video-|^plugins\/video\//.test(f)
  const loaded = loadedBy(video)
  assert.ok(loaded.size > video.length + 10, "the walk goes past the first files")
  assert.deepEqual([...loaded].filter(([f]) => studio(f)), [])
  const edit = [...filesIn("src/edit"), "plugins/edit/index.js"]
  assert.ok(edit.length > 20)
  assert.deepEqual([...loadedBy(edit)].filter(([f]) => ofVideo(f)), [])
  // The walk does see a path where there is one: the command line loads both, each when it is asked for
  const cli = [...loadedBy(["bin/kriya.js"]).keys()]
  assert.ok(cli.some(studio) && cli.some(ofVideo))
  // In the browser: three words for the Studio, and no module of it
  assert.deepEqual([...new Set(SOURCE.match(/["'`](?:api\/)?kriya[.-]edit[\w.-]*["'`]/g))].sort(), ['"api/kriya.edit.launch"', '"kriya-edit"', '"kriya-edit-left"'])
  assert.deepEqual([...SOURCE.matchAll(/\brequire\(([^)]*)\)/g)].map((m) => m[1]), ['"react"'])
})
