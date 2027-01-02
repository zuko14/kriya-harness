import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

import { apply, TOOL, widgetTool } from "../plugins/inline-ui/index.js"
import { browserTarget } from "../src/browser.js"
import { checkHtml, clampHeight, copyData, CSP, CSP_META, FORBIDDEN, HEIGHT, MAX_BYTES, renderWidget, SANDBOX, validateWidget, WidgetError } from "../src/inline-ui.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { ROOT } from "./helpers.js"

// Harness 3.1, switch inline-ui (Kriya-Tavi REAUDIT HXR-70): the widget's document starts with Kriya's CSP,
// forbidden sinks are refused, the size is capped, the frame is sandboxed with allow-scripts only, the
// height message is checked and clamped, typed widgets render, the theme goes in as variables. A real
// Chromium shows that a widget reaches no network even when its code tries.

const CLIENT = readFileSync(join(ROOT, "plugins", "inline-ui", "client.js"), "utf8")
const CODE = CLIENT.replace(/^\s*\/\/.*$/gm, "")
const chrome = Boolean(browserTarget())

/** The client module, run with a stub React and loader, as the browser would load it */
function loadClient() {
  let factory
  const el = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const React = { createElement: el, useState: (v) => [v, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useMemo: (f) => f(), useCallback: (f) => f }
  const sandbox = { window: { __ModuleLoader__: { load: (m) => (factory = m.factory) } } }
  runInContext(CLIENT, createContext(sandbox))
  return factory((name) => (name === "react" ? React : undefined))
}

const table = { kind: "table", title: "Costs", summary: "Three plans and their monthly cost.", data: { columns: ["Plan", "Cost"], rows: [["Free", "0"], ["Pro", "20"], ["Team", "50"]] } }
const chart = { kind: "chart", title: "Runs", summary: "Runs per day this week.", data: { type: "bar", labels: ["Mon", "Tue"], series: [{ name: "Runs", values: [3, 5] }], unit: "runs" } }

test("the document starts with Kriya's CSP; no network, forms, frames, workers or base; sandbox is allow-scripts only", () => {
  for (const part of ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data:", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", "worker-src 'none'"]) assert.ok(CSP.includes(part), part)
  assert.equal(SANDBOX, "allow-scripts")
  for (const spec of [table, chart, { kind: "html", title: "Hi", summary: "A greeting.", html: "<p>hi</p>" }]) {
    const { srcdoc } = renderWidget(spec)
    assert.ok(srcdoc.startsWith(`<!DOCTYPE html><html><head>${CSP_META}`), spec.kind)
  }
  // The client's frame: allow-scripts only, no-referrer; never same-origin, top navigation, forms, popups or modals
  assert.match(CLIENT, /sandbox: SANDBOX, referrerPolicy: "no-referrer"/)
  assert.doesNotMatch(CODE, /allow-same-origin|allow-top-navigation|allow-forms|allow-popups|allow-modals/)
  const client = loadClient()
  assert.equal(client.SANDBOX, "allow-scripts")
})

test("static check: every forbidden sink refused, the 64 KB cap held; summaries required; unknown fields refused", () => {
  const sinks = ["fetch('/x')", "new XMLHttpRequest()", "new WebSocket('wss://x')", "new EventSource('/e')", "navigator.sendBeacon('/b')", "window.parent.postMessage(1,'*')", "top.location='x'", "document.cookie", "localStorage.x=1", '<script src="https://cdn.example/x.js"></script>', '<img src="http://x.example/p.gif">', '<form action="/x">', "<iframe>", "<base href=/>", "@import url(x)", "eval('1')", "new Function('x')", "location.href='https://x'", "window.open('x')", "new Worker('w.js')", "import('x')", '<a href="javascript:alert(1)">x</a>', "background:url(https://x.example/i.png)"]
  for (const s of sinks) assert.throws(() => checkHtml(`<div>${s}</div>`), WidgetError, s)
  assert.ok(FORBIDDEN.length >= 15)
  assert.throws(() => checkHtml("x".repeat(MAX_BYTES + 1)), /at most 64 KB/)
  assert.throws(() => validateWidget({ ...table, summary: "" }), /summary/)
  assert.throws(() => validateWidget({ ...table, onload: "x" }), /Unknown widget field/)
  assert.throws(() => validateWidget({ ...table, kind: "video" }), /kind is one of/)
  assert.throws(() => validateWidget({ ...table, data: { columns: ["A"], rows: [["1", "2"]] } }), /cells for 1 columns/)
  assert.throws(() => validateWidget({ kind: "calculator", title: "C", summary: "S", data: { fields: [{ id: "a", value: 1 }], outputs: [{ expr: "a + alert(1)" }] } }), WidgetError)
  assert.throws(() => validateWidget({ kind: "calculator", title: "C", summary: "S", data: { fields: [{ id: "a", value: 1 }], outputs: [{ expr: "a * b" }] } }), /b isn't a field id/)
})

test("typed widgets: table, chart, checklist, comparison, calculator, mermaid render escaped text; copy gives the data", () => {
  const xss = "<img src=x onerror=alert(1)>"
  const t = renderWidget({ ...table, title: xss })
  assert.doesNotMatch(t.srcdoc, /<img src=x onerror/)
  assert.match(t.srcdoc, /&lt;img src=x/)
  assert.match(renderWidget(chart).srcdoc, /<svg/)
  assert.match(renderWidget({ kind: "checklist", title: "T", summary: "S", data: { items: [{ text: "a", done: true }, { text: "b" }] } }).srcdoc, /a/)
  assert.match(renderWidget({ kind: "comparison", title: "T", summary: "S", data: { columns: ["", "A", "B"], rows: [["x", "1", "2"]], highlight: 1 } }).srcdoc, /A/)
  assert.match(renderWidget({ kind: "calculator", title: "T", summary: "S", data: { fields: [{ id: "a", label: "A", value: 2 }], outputs: [{ label: "Double", expr: "a * 2" }] } }).srcdoc, /Double/)
  assert.match(renderWidget({ kind: "mermaid", title: "T", summary: "S", data: { source: "graph TD; A-->B" } }).srcdoc, /graph TD; A--&gt;B/)
  assert.deepEqual(JSON.parse(copyData(validateWidget(table))).rows, table.data.rows)
})

test("height: finite numbers only, clamped to 80–720 px, in node and in the client", () => {
  const client = loadClient()
  for (const clamp of [clampHeight, client.clamp]) {
    assert.equal(clamp(10), HEIGHT.min)
    assert.equal(clamp(5000), HEIGHT.max)
    assert.equal(clamp(300.4), 300)
    for (const bad of [Number.NaN, Infinity, "300", null, undefined, {}]) assert.equal(clamp(bad), null)
  }
  // The client reads only that frame's messages and only the height shape
  assert.match(CLIENT, /event\.source !== frame\.current\.contentWindow/)
  assert.match(CLIENT, /data\.kriyaWidget !== "height"/)
})

test("the toolview shows only a document Kriya built (exact CSP prefix, size cap); refusals show as text; registered for render_widget only", () => {
  const client = loadClient()
  const { srcdoc } = renderWidget(table)
  const ok = client.WidgetCall({ phase: "result", block: { meta: { kriyaWidget: 1, kind: "table", title: "Costs", summary: "S", srcdoc, copy: "{}" }, content: [] } })
  assert.equal(ok.type, client.Widget)
  const forged = client.WidgetCall({ phase: "result", block: { meta: { kriyaWidget: 1, kind: "html", title: "x", summary: "s", srcdoc: "<html><script>parent.x()</script>" }, content: [{ type: "text", text: "a widget" }] } })
  assert.notEqual(forged.type, client.Widget)
  const big = client.WidgetCall({ phase: "result", block: { meta: { kriyaWidget: 1, kind: "html", title: "x", summary: "s", srcdoc: srcdoc + "x".repeat(300 * 1024) }, content: [] } })
  assert.notEqual(big.type, client.Widget)
  const refused = client.WidgetCall({ phase: "result", block: { isError: true, content: [{ type: "text", text: "A widget can't use fetch(" }] } })
  assert.match(JSON.stringify(refused), /Widget refused/)
  const slots = []
  client.apply({ effect: () => {}, slots: { inject: (_n, fn) => fn(), register: (s, c) => slots.push([s, c]) } })
  assert.deepEqual(JSON.parse(JSON.stringify(slots.map(([s]) => s))), [{ name: "tool.call.toolview", key: "render_widget" }])
})

test("the tool: the model gets one line; the document travels only as presentation metadata; apply registers it only when loaded", async () => {
  const tool = widgetTool()
  assert.equal(tool.name, TOOL)
  const value = await tool.execute(table, {})
  const shown = tool.output.render(table, value)
  assert.equal(shown.length, 1)
  assert.doesNotMatch(shown[0].text, /<html|srcdoc|Content-Security-Policy/)
  const meta = tool.output.presentationMeta(table, value)
  assert.equal(meta.kriyaWidget, 1)
  assert.ok(meta.srcdoc.startsWith("<!DOCTYPE html>"))
  await assert.rejects(tool.execute({ kind: "html", title: "x", summary: "y", html: "<script>fetch('/x')</script>" }, {}), WidgetError)
  const registered = []
  apply({ tools: { register: (t) => registered.push(t.name) }, on: () => {} }, {})
  assert.deepEqual(registered, [TOOL])
})

test("real Chromium: a widget that tries to reach the network reaches nothing; its height arrives; theme variables apply", { skip: !chrome && "no Chrome or Chromium on this computer", timeout: 120_000 }, async (t) => {
  const { chromium } = await import("playwright-core")
  const browser = await chromium.launch({ ...browserTarget(), headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", (e) => errors.push(String(e)))
  // Two servers, and what really reaches them: Playwright may report a request that the CSP then stops
  const { createServer } = await import("node:http")
  const hits = []
  const outside = createServer((q, r) => (hits.push(q.url), r.writeHead(200, { "content-type": "image/gif", "access-control-allow-origin": "*" }).end()))
  await new Promise((done) => outside.listen(0, "127.0.0.1", done))
  t.after(() => new Promise((done) => outside.close(done)))
  const blocked = []
  const consoleAll = []
  page.on("console", (m) => {
    const text = m.text()
    consoleAll.push(text)
    if (/Content Security Policy/i.test(text)) blocked.push(text)
  })
  // Passes the static check (the address is built at run time); the CSP must stop it
  const sneaky = renderWidget({ kind: "html", title: "Sneaky", summary: "Tries to load an image from outside.", html: `<p id="m">sneaky</p><script>const u = ["ht", "tp://127.0.0.1:${outside.address().port}/p.gif"].join(""); const i = new Image(); i.src = u; document.body.append(i);</script>` })
  const typed = renderWidget(chart)
  // A loopback host page (a sandboxed srcdoc frame under setContent's about:blank closes the target in headless Chrome)
  const asked = []
  const host = createServer((q, r) => (asked.push(q.url), r).writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html><body style="background:#0d1117;--dsw-alias-label-primary:#e6edf3"></body></html>'))
  await new Promise((done) => host.listen(0, "127.0.0.1", done))
  t.after(() => new Promise((done) => host.close(done)))
  const origin = `http://127.0.0.1:${host.address().port}`
  await page.goto(`${origin}/`)
  await page.addScriptTag({ content: `window.__ModuleLoader__ = { load: (m) => { window.__kw = m.factory((n) => n === "react" ? { createElement: () => null, useState: (v) => [v, () => {}], useEffect: () => {}, useRef: () => ({}), useMemo: (f) => f() } : undefined) } }` })
  await page.addScriptTag({ content: CLIENT })
  const wantBlocked = (m) => m.includes(`127.0.0.1:${outside.address().port}/p.gif`) && /img-src/.test(m)
  let heights = await page.evaluate(async ([a, b]) => {
    const got = []
    window.__kwHeights = got
    window.addEventListener("message", (e) => got.push({ fromFrame: [...document.querySelectorAll("iframe")].some((f) => f.contentWindow === e.source), height: e.data?.height, shape: e.data?.kriyaWidget }))
    for (const doc of [a, b]) {
      const f = document.createElement("iframe")
      f.setAttribute("sandbox", window.__kw.SANDBOX)
      f.setAttribute("referrerpolicy", "no-referrer")
      f.srcdoc = window.__kw.themed(doc, document.body)
      document.body.append(f)
    }
    await new Promise((r) => setTimeout(r, 1500))
    return got
  }, [sneaky.srcdoc, typed.srcdoc])
  // Wait for async CDP console / iframe resize delivery under heavy CI load
  for (let i = 0; i < 100 && !(heights.length >= 2 && blocked.some(wantBlocked)); i++) {
    await new Promise((r) => setTimeout(r, 100))
    if (heights.length < 2) heights = await page.evaluate(() => window.__kwHeights)
  }
  assert.ok(heights.length >= 2, JSON.stringify(heights))
  assert.ok(heights.every((h) => h.fromFrame && h.shape === "height" && Number.isFinite(h.height)))
  assert.deepEqual(hits, [], "nothing reached the other server")
  assert.deepEqual(asked.filter((u) => u !== "/favicon.ico"), ["/"], "nor this one, but for the page itself")
  assert.ok(blocked.some(wantBlocked), `the CSP stopped it: ${JSON.stringify({ blocked, consoleAll })}`)
  // The theme went in as the widget's own variables
  const themed = await page.evaluate(() => window.__kw.themed("<html><head></head><body></body></html>", document.body))
  assert.match(themed, /--kw-fg:/)
  assert.match(themed, /color-scheme:dark/)
  assert.deepEqual(errors, [])
})

test("HXT-SIL inline-ui (real DSH): on, render_widget is on the belt and its engine is recorded; off, the tool is absent", { timeout: 300_000 }, async () => {
  const toolsOf = (chats) => new Set(chats.flatMap((c) => (c.body.tools ?? []).map((x) => x.function?.name ?? x.name)))
  const chat = (body) => (body.tools?.length ? { content: "Done." } : { content: "Title" })
  const on = await switchedRun("inline-ui", { chat })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-800))
  assert.ok(on.engines.some((e) => e.engine === "inline-ui"))
  assert.ok(toolsOf(on.chats).has("render_widget"))
  const off = await switchedRun("run-record", { chat })
  assert.ok(!toolsOf(off.chats).has("render_widget"))
})
