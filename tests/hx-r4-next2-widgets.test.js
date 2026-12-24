import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

import { browserTarget } from "../src/browser.js"
import { renderWidget } from "../src/inline-ui.js"
import { ROOT } from "./helpers.js"

// Harness 4.x Wave N2, F4-05 (closes HXR-155 for render_widget): a finished turn's widgets stay in sight under the
// answer, and the row they came from then has the title only. The real app, in a browser: status.md, Wave N2.

/** The client module with a stand-in for React: effects run at once, state doesn't re-render */
function load() {
  let factory
  const undo = []
  const React = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }), useState: (v) => [v, () => {}], useEffect: (f) => void undo.push(f()), useRef: () => ({ current: null }), useMemo: (f) => f(), useCallback: (f) => f }
  runInContext(readFileSync(join(ROOT, "plugins", "inline-ui", "client.js"), "utf8"), createContext({ window: { __ModuleLoader__: { load: (m) => (factory = m.factory) } } }))
  return { client: factory(() => React), unmount: () => undo.splice(0).forEach((f) => f?.()) }
}
const widget = (n) => {
  const { widget: w, srcdoc } = renderWidget({ kind: "table", title: `Table ${n}`, summary: "Plans.", data: { columns: ["Plan"], rows: [[String(n)]] } })
  return { callId: `c${n}`, meta: { kriyaWidget: 1, kind: w.kind, title: w.title, summary: w.summary, srcdoc, copy: "{}" }, content: [] }
}
const call = (root) => ({ root })
const tail = (client, calls) => client.TurnTail({ turn: { turn: 3 }, useCalls: (key, pick) => (assert.equal(key, "3"), pick(calls)) })
/** Every widget drawn in a tree */
const drawn = (client, node, out = []) => {
  if (Array.isArray(node)) node.forEach((n) => drawn(client, n, out))
  else if (node?.props?.meta && typeof node.type === "function") out.push(node.props.meta.title)
  else if (node?.children) drawn(client, node.children, out)
  return out
}

test("F4-05a: the turn's tail draws its finished widgets, the last three, also those made inside another call", () => {
  const { client } = load()
  assert.equal(tail(client, []), null)
  assert.equal(tail(client, undefined), null)
  assert.deepEqual(drawn(client, tail(client, [call(widget(1))])), ["Table 1"])
  assert.deepEqual(drawn(client, tail(client, [call({ callId: "r", subCalls: [widget(1), widget(2)] }), call({ callId: "x", meta: { other: 1 } }), call(widget(3))])), ["Table 1", "Table 2", "Table 3"])
  const five = tail(client, [1, 2, 3, 4, 5].map((n) => call(widget(n))))
  assert.deepEqual(drawn(client, five), ["Table 3", "Table 4", "Table 5"])
  assert.match(JSON.stringify(five), /2 earlier widgets are in this turn's steps/)
})

test("F4-05b: a refused widget, a forged document and one over the size aren't drawn there", () => {
  const { client } = load()
  const refused = { callId: "a", isError: true, content: [{ type: "text", text: "no" }], meta: widget(1).meta }
  const forged = { ...widget(2), meta: { ...widget(2).meta, srcdoc: "<html><script>parent.x()</script>" } }
  const big = { ...widget(3), meta: { ...widget(3).meta, srcdoc: widget(3).meta.srcdoc + "x".repeat(300 * 1024) } }
  assert.equal(tail(client, [refused, forged, big].map(call)), null)
  assert.match(JSON.stringify(client.WidgetCall({ phase: "result", callId: "a", block: refused })), /Widget refused/)
})

test("F4-05c: the row has the title only while the tail shows that widget, and the whole widget otherwise", () => {
  const { client, unmount } = load()
  const row = (n) => client.WidgetCall({ phase: "result", callId: `c${n}`, block: widget(n) })
  assert.deepEqual(drawn(client, row(5)), ["Table 5"], "while the turn runs there is no tail")
  const calls = [1, 2, 3, 4, 5].map((n) => call(widget(n)))
  // The tail's own parts tell the row: mounted here as React would
  const mount = (node) => (Array.isArray(node) ? node.forEach(mount) : node && typeof node.type === "function" && node.type !== client.Widget ? mount(node.type(node.props)) : node?.children && mount(node.children))
  mount(tail(client, calls))
  assert.deepEqual(drawn(client, row(5)), [])
  assert.match(JSON.stringify(row(5)), /Table 5/)
  assert.doesNotMatch(JSON.stringify(row(5)), /srcdoc|DOCTYPE/)
  assert.deepEqual(drawn(client, row(1)), ["Table 1"], "one the tail leaves out stays whole in its row")
  unmount()
  assert.deepEqual(drawn(client, row(5)), ["Table 5"])
})

test("F4-05d: saved files still show there, with or without a widget; one registration in the tail", () => {
  const { client } = load()
  const media = call({ callId: "m", meta: { kriyaMedia: 1, files: ["a.png"] } })
  const both = tail(client, [media, call(widget(1))])
  assert.deepEqual(drawn(client, both), ["Table 1"])
  const has = (node) => (Array.isArray(node) ? node.some(has) : node?.type === client.MediaTail || Boolean(node?.children && has(node.children)))
  assert.ok(has(both))
  assert.ok(has(tail(client, [media])))
  const slots = []
  const face = { inject: (_n, fn) => fn(), register: (s, c) => slots.push([s, c]) }
  client.apply({ effect: () => {}, slots: face, inject: (_names, fn) => fn({ slots: face }) })
  const tails = slots.filter(([s]) => s.name === "conversation.chat.turnTail")
  assert.equal(tails.length, 1)
  assert.equal(tails[0][1], client.TurnTail)
})

test("F4-05e: a widget's frame shrinks again once the chat is wide again, and still grows with what it holds (real Chromium)", { skip: !browserTarget() && "no Chrome or Chromium on this computer", timeout: 60_000 }, async () => {
  const { chromium } = await import("playwright-core")
  const browser = await chromium.launch({ ...browserTarget(), headless: true })
  try {
    const page = await browser.newPage()
    // The page's side, as client.js has it: a frame that takes the height it is told. An address of its own, answered here
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: '<!doctype html><iframe sandbox="allow-scripts" style="width:60px;height:80px;border:0"></iframe>' }))
    const height = async (spec) => {
      await page.goto("http://kriya.test/")
      return page.evaluate(async (srcdoc) => {
        const frame = document.querySelector("iframe")
        const heights = []
        addEventListener("message", (e) => e.data?.kriyaWidget === "height" && (heights.push(e.data.height), (frame.style.height = `${e.data.height}px`)))
        const settled = () => new Promise((done) => setTimeout(() => done(heights.at(-1)), 700))
        frame.srcdoc = srcdoc
        const narrow = await settled()
        frame.style.width = "600px"
        return { narrow, wide: await settled() }
      }, renderWidget(spec).srcdoc)
    }
    const words = await height({ kind: "table", title: "Plans", summary: "Plans.", data: { columns: ["Plan"], rows: [["a few words that wrap when there is no room for them"]] } })
    assert.ok(words.wide < words.narrow && words.wide < 160, JSON.stringify(words))
    const placed = await height({ kind: "html", title: "Placed", summary: "Placed.", html: '<div style="position:absolute;top:0;left:0;height:300px;width:20px">x</div>' })
    assert.ok(placed.wide >= 300, JSON.stringify(placed))
  } finally {
    await browser.close()
  }
})
