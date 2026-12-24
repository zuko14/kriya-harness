import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { test } from "node:test"

import { COMPACTION_AUTO_JS, COMPACTION_RETAIN_JS, COMPACTION_THRESHOLD_JS } from "../src/compact-controls.js"
import { BEGIN, BUNDLE, dshPresetText, END, KRIYA_PRESETS } from "../src/presets.js"

// H4-21 (Harness 4.x Wave N1): in the app, Kriya's own presets run with the settings the terminal has had since
// 2026-12-05. DSH's presets, which signed-in people start in, stay DSH's (Q3).

const bundle = readFileSync(BUNDLE, "utf8")
const block = bundle.slice(bundle.indexOf(BEGIN), bundle.indexOf(END))
const LEAN = ["compaction-basic", "tool-result-pruner", "tool-skill"]

/** The `config:` of the row `id` in a text, without its indentation; undefined when it has none */
function config(text, id) {
  const lines = text.split("\n")
  const at = lines.findIndex((l) => l.trim() === `- id: ${id}`)
  assert.ok(at >= 0, `no row ${id}`)
  const indent = lines[at].indexOf("-") + 2
  const until = lines.findIndex((l, i) => i > at && l.trim() && l.search(/\S/) < indent)
  const row = lines.slice(at + 1, until < 0 ? undefined : until)
  const from = row.findIndex((l) => l === `${" ".repeat(indent)}config:`)
  if (from < 0) return undefined
  const end = row.findIndex((l, i) => i > from && l.trim() && l.search(/\S/) <= indent)
  return row.slice(from + 1, end < 0 ? undefined : end).map((l) => l.slice(indent + 2)).join("\n").trimEnd()
}
const presetBlock = (id) => {
  const at = block.indexOf(`    - id: preset-${id}\n`)
  const next = block.indexOf("\n    - id: preset-", at + 1)
  return block.slice(at, next < 0 ? undefined : next)
}

test("H4-21a: each of Kriya's presets has the terminal's skill list, pruner and compaction, word for word", () => {
  const outside = bundle.replace(block, "")
  const seen = Object.fromEntries(LEAN.map((id) => [id, config(outside, id)]))
  assert.equal(seen["tool-skill"], "catalogDescriptionMaxLength: 160")
  assert.equal(seen["tool-result-pruner"], "thresholdChars: 6000\nheadChars: 3000\ntailChars: 1500")
  assert.match(seen["compaction-basic"], /^modelPolicies: !!js >-$/m)
  // What hx-compact-controls.test.js evaluates is what ships
  for (const js of [COMPACTION_AUTO_JS, COMPACTION_THRESHOLD_JS, COMPACTION_RETAIN_JS]) assert.ok(seen["compaction-basic"].includes(js), js)
  for (const preset of Object.keys(KRIYA_PRESETS)) for (const id of LEAN) assert.equal(config(presetBlock(preset), id), seen[id], `${preset}: ${id}`)
})

test("H4-21b: DSH's own presets are as DSH ships them", () => {
  for (const from of ["standard", "ptc"]) {
    const text = dshPresetText(from)
    assert.equal(config(text, "tool-skill"), undefined, from)
    assert.equal(config(text, "compaction-basic"), undefined, from)
    assert.match(config(text, "tool-result-pruner"), /^thresholdChars: 8192$/m, from)
  }
  assert.doesNotMatch(bundle.replace(block, ""), /preset-(standard|ptc|minimal)\b/, "Kriya's bundle names none of them")
})

/* ───────────────── where a conversation is compacted, by DSH's own function ───────────────── */

const { default: Engine, resolveCompactSpec, resolveTargetPolicy, resolveConfig } = await (async () => {
  // The functions aren't exported: named here in memory, while loading; the package on disk isn't touched
  const url = import.meta.resolve("@deepseek-ai/dsh-compaction-basic")
  const hooks = registerHooks({
    load: (at, context, next) => {
      const loaded = next(at, context)
      if (at !== `${url}?spec`) return loaded
      return { ...loaded, source: `${loaded.source}\nexport { resolveCompactSpec, resolveConfig, resolveTargetPolicy }\n` }
    },
  })
  try {
    return await import(`${url}?spec`)
  } finally {
    hooks.deregister()
  }
})()

/** The config a preset's row has under these variables, as the loader evaluates its `!!js` values */
function evaluated(text, env) {
  const out = {}
  for (const [, key, value] of (text ?? "").matchAll(/^(\w+): ?((?:.*)(?:\n .*)*)/gm)) {
    const js = /^!!js (?:>-\n)?([\s\S]*)$/.exec(value)?.[1]
    const said = js?.startsWith('"') ? JSON.parse(js) : js
    out[key] = said === undefined ? Number(value) : new Function("process", `return (${said.replace(/\n\s*/g, " ")})`)({ env })
  }
  return out
}
const compactsAt = (row, { env, model, window, output }) => {
  const policy = resolveTargetPolicy(resolveConfig(evaluated(row, env)), { provider: "kriya", model })
  try {
    return resolveCompactSpec(policy, window, output).thresholdTokens
  } catch (error) {
    assert.match(error.message, /leaving no pressure budget/)
    return "never"
  }
}
const local = (window) => ({ env: { KRIYA_LOCAL_MODEL_ID: "m", KRIYA_LOCAL_CONTEXT: String(window) }, model: "local", window, output: 8192 })
const own = (window) => ({ env: { KRIYA_OWN_MODELS: JSON.stringify([{ id: "own-1", contextWindow: window }]) }, model: "own-1", window, output: Math.min(16384, Math.floor(window / 4)) })

test("H4-21c: small windows compact in Kriya's presets where DSH's own headroom never let them; large ones as before", () => {
  assert.equal(typeof Engine, "function")
  const was = config(dshPresetText("standard"), "compaction-basic")
  // window, before, now: FEATURES_NEXT.md's table
  const TABLE = [
    [local(32_768), "never", 16_384],
    [local(65_536), "never", 40_960],
    [own(65_536), "never", 32_768],
    [own(100_000), 18_080, 58_616],
    [own(131_072), 49_152, 81_920],
    [own(200_000), 118_080, 133_616],
    [own(262_144), 180_224, 180_224],
    [own(1_000_000), 800_000, 733_616],
  ]
  for (const [at, before, now] of TABLE) {
    const name = `${at.model} ${at.window}`
    assert.equal(compactsAt(was, at), before, `${name}, before`)
    for (const preset of Object.keys(KRIYA_PRESETS)) assert.equal(compactsAt(config(presetBlock(preset), "compaction-basic"), at), now, `${name}, ${preset}`)
    assert.equal(compactsAt(config(bundle.replace(block, ""), "compaction-basic"), at), now, `${name}, the terminal`)
  }
})
