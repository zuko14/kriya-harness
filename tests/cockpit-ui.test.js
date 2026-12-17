import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"

import { ROOT } from "./helpers.js"

// The Developer tab's browser half (CK-UI-*): areas are cards with a one-line state,
// and the controls open in a dialog. The keys tab lists saved keys only and offers
// the other providers as one choice, not a row of buttons each.

const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  Fragment: "f",
  useState: (v) => [typeof v === "function" ? v() : v, () => {}],
  useEffect: () => {},
  useCallback: (f) => f,
  useRef: () => ({}),
}
const render = (node) => {
  if (Array.isArray(node)) return node.map(render)
  if (!node || typeof node !== "object") return node
  if (typeof node.type === "function") return render(node.type({ ...node.props, children: node.children }))
  return { ...node, children: node.children.map(render) }
}
const text = (n) => (n === null || n === undefined || n === false ? "" : typeof n !== "object" ? String(n) : Array.isArray(n) ? n.map(text).join("") : text(n.children))
const all = (n, pred, out = []) => {
  if (Array.isArray(n)) n.forEach((x) => all(x, pred, out))
  else if (n && typeof n === "object") (pred(n) && out.push(n), all(n.children, pred, out))
  return out
}
let spec
vm.runInNewContext(readFileSync(join(ROOT, "plugins", "cockpit", "client.js"), "utf8"), { window: { __ModuleLoader__: { load: (s) => (spec = s) } }, URL, URLSearchParams })
const C = spec.factory((name) => (name === "react" ? react : assert.fail(name)))

const NAMES = { openrouter: "OpenRouter", openai: "OpenAI", deepseek: "DeepSeek", groq: "Groq", together: "Together AI", mistral: "Mistral", custom: "Custom" }
const own = (saved = ["openrouter"], extra = {}) => ({
  providers: Object.entries(NAMES).map(([id, name]) => ({ id, name, saved: saved.includes(id), ...(saved.includes(id) && { last4: "abcd" }), keysUrl: id === "custom" ? undefined : `https://${id}.example/keys` })),
  models: [{ id: "or:a", name: "OpenRouter · vendor/model-a", contextWindow: 128000 }],
  choices: [{ id: "or:a", name: "OpenRouter · vendor/model-a" }, { id: "or:b", name: "OpenRouter · vendor/model-b" }, { id: "local", name: "Local · qwen" }],
  orchestra: null,
  ...extra,
})
const view = (o, tab) => render(react.createElement(C.OwnModels, { own: o, run: async () => null, busy: false, changed: false, standalone: true, tab }))
const buttons = (t) => all(t, (n) => n.type === "button").map(text)

test("CK-UI-01 keys tab: saved keys as cards, every other provider in one choice, no row of Add key buttons", () => {
  const t = view(own(), "keys")
  const b = buttons(t)
  assert.deepEqual(b, ["Replace", "Remove"])
  assert.ok(!text(t).includes("Add key"))
  const select = all(t, (n) => n.type === "select")
  assert.equal(select.length, 1)
  assert.deepEqual(all(select[0], (n) => n.type === "option").map((o) => o.props.value), ["", "openai", "deepseek", "groq", "together", "mistral", "custom"])
  assert.ok(text(t).includes("••••abcd"))
  assert.ok(!all(t, (n) => n.type === "select" && n.props["aria-label"] === "Head model").length, "orchestration is its own tab")
})

test("CK-UI-02 every provider saved: no add choice; none saved: the add choice only", () => {
  assert.equal(all(view(own(Object.keys(NAMES)), "keys"), (n) => n.type === "select").length, 0)
  const none = view(own([]), "keys")
  assert.deepEqual(buttons(none), [])
  assert.ok(text(none).includes("Add a provider"))
})

test("CK-UI-03 models and orchestration tabs show only their own controls", () => {
  const m = view(own(), "models")
  assert.ok(buttons(m).includes("Load models"))
  assert.ok(!text(m).includes("••••"))
  const o = view(own(), "orchestra")
  assert.deepEqual(all(o, (n) => n.type === "select").map((s) => s.props["aria-label"]), ["Head model", "Worker model", "Coder model"])
  // The local model never leads or codes
  const head = all(o, (n) => n.type === "select" && n.props["aria-label"] === "Head model")[0]
  assert.ok(!all(head, (n) => n.type === "option").some((x) => x.props.value === "local"))
})

test("CK-UI-04 card summaries are one line from the saved state", () => {
  assert.deepEqual([...C.modelsSummary(own([]))], ["No API key yet", ""])
  assert.deepEqual([...C.modelsSummary(own())], ["OpenRouter · 1 model", "ok"])
  assert.deepEqual([...C.orchestraSummary(own(), true)], ["Not set · one model per session", ""])
  assert.deepEqual([...C.orchestraSummary(own(["openrouter"], { orchestra: { head: "or:a", worker: "or:b" } }), true)], ["model-a leads · model-b builds", "ok"])
  assert.deepEqual([...C.orchestraSummary(own(["openrouter"], { orchestra: { head: "or:a", worker: "local", coder: "or:b" } }), false)], ["model-a designs · model-b builds · qwen scouts", "ok"])
  assert.equal(C.localSummary({ hidden: true }), null)
  assert.deepEqual([...C.localSummary({ data: { servers: [] } })], ["No Ollama or LM Studio running", ""])
  assert.deepEqual([...C.localSummary({ data: { servers: [{ name: "Ollama", models: [{ name: "a", tools: true }, { name: "b", tools: false }] }], chosen: "a" } })], ["Ollama · 1 usable model · default a", "ok"])
})
