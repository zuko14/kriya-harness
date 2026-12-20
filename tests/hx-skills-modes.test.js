import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { handler } from "../plugins/context/index.js"
import { router } from "../plugins/router/index.js"
import { sideRoute } from "../plugins/side/index.js"
import { MODE_SKILLS, pickSkills } from "../src/intent.js"
import { pickerModels, saveSideModel } from "../src/side.js"
import { _reset, usageOf } from "../src/usage.js"

// 2026-12-20 (owner, Harness 3.0 screenshots): "0 used of 31 installed" in every session, the Side
// tab's model picker showing bare ids, and the mode menu under the activity dock.

const CATALOG = [
  { name: "kriya-research", description: "Use when the answer must be found rather than known: split the question, read primary sources." },
  { name: "kriya-debug", description: "Use when something fails: reproduce it, read the real error, fix the cause." },
  { name: "kriya-visual", description: "Use when a page, screen, chart or 3D scene has to look right: render it, look, fix." },
  { name: "kriya-browser-test", description: "Use when building or fixing a web app: run it locally and check it in the browser." },
  { name: "ponytail-audit", description: "Quality audit of a whole repo codebase: bugs, security holes." },
]

// The mode skills are Harness 3.0 tuning: only with modes3, like the rest of src/intent.js's (HXT-REG-02)
const withModes3 = (fn) => async () => {
  const before = process.env.KRIYA_MODES3
  process.env.KRIYA_MODES3 = "on"
  try {
    await fn()
  } finally {
    if (before === undefined) delete process.env.KRIYA_MODES3
    else process.env.KRIYA_MODES3 = before
  }
}

test("SKL-MODE-00: modes3 off, a mode changes no pick (the 2.6.0 picks, HXT-REG-02)", () => {
  const before = process.env.KRIYA_MODES3
  delete process.env.KRIYA_MODES3
  try {
    for (const q of ["explain the codebase to me", "make it nicer", "why does it fail"])
      assert.deepEqual(pickSkills(q, CATALOG, undefined, "learn"), pickSkills(q, CATALOG))
  } finally {
    if (before !== undefined) process.env.KRIYA_MODES3 = before
  }
})

test("SKL-MODE-01: a work mode's own skills come first, past the keyword gates, only when the catalog has them", withModes3(() => {
  // Learn mode names kriya-research though "explain the codebase" shares no two words with it
  assert.equal(pickSkills("explain the codebase to me", CATALOG, undefined, "learn")[0], "kriya-research")
  // No mode: exactly as before
  assert.ok(!pickSkills("explain the codebase to me", CATALOG).includes("kriya-research"))
  // Frontend is the UI work the browser-test gate waits for
  assert.deepEqual(pickSkills("make it nicer", CATALOG, undefined, "frontend").slice(0, 2), ["kriya-visual", "kriya-browser-test"])
  // A skill turned off (absent from the catalog) is never offered by a mode
  assert.ok(!pickSkills("why does it fail", CATALOG.filter((s) => s.name !== "kriya-debug"), undefined, "investigate").includes("kriya-debug"))
  // A skill the model may not invoke stays out
  assert.ok(!pickSkills("x", [{ ...CATALOG[0], invocation: { modelInvocable: false } }], undefined, "learn").includes("kriya-research"))
  // Unknown and custom modes name none
  assert.deepEqual(pickSkills("hello there", CATALOG, undefined, "my-custom"), [])
  // Every mode maps only to shipped kriya-* skills
  assert.ok(Object.values(MODE_SKILLS).flat().every((n) => n.startsWith("kriya-")))
}))

test("SKL-MODE-02: the router inlines the mode's skill and counts it as used (the Context tab's 'used')", withModes3(async () => {
  _reset()
  const agent = { id: "sess-learn" }
  const r = router({
    listSkills: async () => CATALOG,
    toolNames: () => ["read", "grep", "skill"],
    getSkill: async (name) => ({ name, content: `Body of ${name}.` }),
    modeOf: () => "learn",
  })
  await r.onMessage({ agent, message: { source: { kind: "user" }, content: [{ type: "text", text: "explain the codebase to me" }] } })
  const text = r.text(agent)
  assert.match(text, /<skill_content name="kriya-research">\nBody of kriya-research\.\n<\/skill_content>/)
  assert.match(text, /Skills likely to help: kriya-research/)
  assert.deepEqual(usageOf("sess-learn").skills.find((s) => s.name === "kriya-research (inlined)")?.count, 1)
  // A host whose mode lookup throws still routes (a broken seam never stops the brief)
  const broken = router({ listSkills: async () => CATALOG, toolNames: () => ["skill"], modeOf: () => { throw new Error("x") } })
  await broken.onMessage({ agent: {}, message: { source: { kind: "user" }, content: [{ type: "text", text: "fix the crash, it fails" }] } })
}))

test("SKL-CTX-01: the Context tab lists skills for the session (its agent's scope), not the launch folder alone", async () => {
  const seen = []
  const route = handler({ live: () => ({ header: { cwd: "/p" } }), window: () => 1000, skills: async (cwd, id) => (seen.push([cwd, id]), CATALOG), mcp: () => [] })
  const body = await route(new Request("http://x/api/kriya.context?session=abc"))
  assert.deepEqual(seen, [["/p", "abc"]])
  assert.equal(body.skills.length, CATALOG.length)
})

test("SIDE-MODELS-01: the side picker offers the main picker's models with their names", async () => {
  const llm = { listModels: async (provider) => (assert.equal(provider, "kriya"), [{ provider: "kriya", id: "own-1", name: "OpenRouter · gemini" }, { provider: "kriya", id: "local", name: "Local · qwen" }]) }
  assert.deepEqual(await pickerModels(llm, {}), [{ id: "own-1", name: "OpenRouter · gemini" }, { id: "local", name: "Local · qwen" }])
  // No catalog (or it throws): the launcher's ids, named from KRIYA_MODEL_NAMES
  const env = { KRIYA_ALLOWED_TIERS: "none", KRIYA_OWN_MODEL_IDS: "own-1,own-3", KRIYA_MODEL_NAMES: JSON.stringify({ "own-1": "OpenRouter · gemini" }) }
  assert.deepEqual(await pickerModels({ listModels: async () => { throw new Error("down") } }, env), [{ id: "own-1", name: "OpenRouter · gemini" }, { id: "own-3", name: "own-3" }])
  assert.deepEqual(await pickerModels(undefined, { ...env, KRIYA_MODEL_NAMES: "{bad" }), [{ id: "own-1", name: "own-1" }, { id: "own-3", name: "own-3" }])
})

test("SIDE-MODELS-02: the route sends { id, name } and saves only a model the picker offers", async () => {
  const h = mkdtempSync(join(tmpdir(), "kriya-side-models-"))
  const models = async () => [{ id: "own-1", name: "OpenRouter · gemini" }, { id: "local", name: "Local · qwen" }]
  const route = sideRoute({ engine: { isRunning: () => false, digestOf: () => "" }, leadOf: () => undefined, env: {}, home: h, models })
  const get = await (await route(new Request("http://x/api/kriya.side?session=s1"))).json()
  assert.deepEqual(get.models, await models())
  const post = (body) => route(new Request("http://x/api/kriya.side?session=s1", { method: "POST", body: JSON.stringify(body) }))
  // "local" is in the main picker though no launcher env lists it
  assert.equal((await (await post({ action: "model", model: "local" })).json()).settings.model, "local")
  assert.equal((await post({ action: "model", model: "own-9" })).status, 400)
  assert.equal((await (await post({ action: "model", model: null })).json()).settings.model, null)
  assert.throws(() => saveSideModel("own-1", { home: h, env: {}, offered: [] }), /isn't one Kriya offers/)
})
