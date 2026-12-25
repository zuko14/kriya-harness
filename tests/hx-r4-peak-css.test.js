import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { ROOT } from "./helpers.js"

// Harness 4.x Peak Alignment, HXR-261: which plugin's styles come last differs from start to start, so a page's own
// focus rule has to outweigh the shared one (plugins/brand), not follow it.

/** A selector's weight as [ids, classes, elements]; enough of CSS for Kriya's own rules */
function weight(selector) {
  let rest = selector
  const sum = [0, 0, 0]
  const add = (w) => w.forEach((n, i) => (sum[i] += n))
  // :is() and :not() weigh as their heaviest part, :where() nothing
  rest = rest.replace(/:(is|not|has|where)\(([^()]*)\)/g, (_m, name, list) => {
    if (name !== "where") add(list.split(",").map((s) => weight(s.trim())).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0])
    return ""
  })
  const count = (re) => {
    const n = rest.match(re)?.length ?? 0
    rest = rest.replace(re, " ")
    return n
  }
  sum[2] += count(/::[\w-]+/g)
  sum[0] += count(/#[\w-]+/g)
  sum[1] += count(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g)
  sum[2] += count(/[a-z][\w-]*/gi)
  return sum
}
const heavier = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

const clients = readdirSync(join(ROOT, "plugins")).map((d) => [d, join(ROOT, "plugins", d, "client.js")]).filter(([, f]) => existsSync(f)).map(([d, f]) => [d, readFileSync(f, "utf8")])
const SHARED = /^\s*(\.kh-page :is\(button, a, input, select, textarea, summary, \[tabindex\]\):focus-visible) \{ outline: 2px/m

test("PEAK-40: a page's rule that takes the shared focus ring away outweighs it, whichever style sheet comes last", () => {
  assert.deepEqual([weight(".a .b:focus-visible"), weight(".a button.b:focus-visible"), weight(".kh-page :is(button, [tabindex]):focus-visible"), weight(".a > input::after")], [[0, 3, 0], [0, 3, 1], [0, 3, 0], [0, 1, 2]])
  const shared = weight(SHARED.exec(clients.find(([d]) => d === "brand")[1])[1])
  const own = clients.flatMap(([d, text]) => [...text.matchAll(/^\s*([^{}\n]*:focus-visible) \{ outline: none; \}/gm)].map((m) => [d, m[1]]))
  for (const page of ["mission", "campaigns", "video"]) assert.ok(own.some(([d]) => d === page), page)
  for (const [d, selector] of own) for (const one of selector.split(/,\s*/)) assert.ok(heavier(weight(one), shared) > 0, `${d}: ${one} weighs no more than the shared rule`)
})

test("PEAK-41: the row's button is a button, and its ring is drawn once, around the whole row", () => {
  for (const [page, name] of [["mission", "kh-rb-open"], ["campaigns", "kh-ca-open"]]) {
    const text = clients.find(([d]) => d === page)[1]
    assert.match(text, new RegExp(`h\\("button", \\{ type: "button", className: "${name}"`))
    assert.match(text, new RegExp(`\\.kh-page \\.${name}:focus-visible::after \\{ outline: 2px solid`))
  }
})
