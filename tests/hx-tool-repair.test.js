import assert from "node:assert/strict"
import { test } from "node:test"

import { closest, HINT_AFTER, insidePath, repairArgs, repairHook } from "../src/tool-repair.js"

// HXT-REP-01…08 (Harness 3.0 HX11, PERFORMANCE_ENGINE §4): repairs are derived by code, returned as
// the call to send again (DSH lets no listener rewrite arguments, HXR-37), recorded, and never touch
// what a write writes.

const ROOT = "/work/app"
const accept = async () => ({ kind: "accept" })
const failed = (text = "Invalid arguments") => ({ isError: true, content: [{ type: "text", text }] })
const host = (extra = {}) => ({
  root: async () => ROOT,
  names: () => ["read", "write", "edit", "bash", "kriya_plan", "kriya_step", "kriya_swarm", "mcp__docs__search"],
  schema: (name) => ({ kriya_plan: { parameters: { properties: { goal: { type: "string" }, steps: { type: "array" } } } }, kriya_swarm: { parameters: { properties: { parts: { type: "array" } } } } })[name],
  ...extra,
})
const run = (hook, exec, result = failed()) => hook({ agent: {}, ...exec }, result, accept)

test("HXT-REP-01: an absolute path inside the project becomes relative (DSH file tools and Kriya tools)", async () => {
  assert.equal(insidePath(ROOT, "/work/app/src/a.js"), "src/a.js")
  assert.deepEqual(repairArgs({ name: "read", args: { file_path: "/work/app/src/a.js" }, root: ROOT }), { args: { file_path: "src/a.js" }, repairs: [{ kind: "absolute-path", field: "file_path" }] })
  const r = repairArgs({ name: "kriya_step", args: { files: ["/work/app/a.js", "b.js"] }, root: ROOT })
  assert.deepEqual(r.args.files, ["a.js", "b.js"])
  const out = await run(repairHook(host()), { name: "read", arguments: { file_path: "/work/app/x.js" } })
  assert.match(out.content[0].text, /"file_path":"x\.js"/)
})

test("HXT-REP-02: an absolute path outside the project is left for the existing refusal", async () => {
  assert.equal(insidePath(ROOT, "/etc/passwd"), undefined)
  assert.equal(insidePath(ROOT, "/work/application/x"), undefined)
  assert.equal(repairArgs({ name: "read", args: { file_path: "/etc/passwd" }, root: ROOT }), undefined)
  const out = await run(repairHook(host()), { name: "read", arguments: { file_path: "/etc/passwd" } })
  assert.deepEqual(out, { kind: "accept" })
})

test("HXT-REP-03: a JSON object sent as a string to a Kriya tool is parsed once; not for other tools", () => {
  const r = repairArgs({ name: "kriya_plan", args: '{"goal":"g","steps":[]}', properties: { goal: {}, steps: {} } })
  assert.deepEqual(r.args, { goal: "g", steps: [] })
  const nested = repairArgs({ name: "kriya_plan", args: { goal: "g", steps: '[{"title":"a"}]' }, properties: { goal: { type: "string" }, steps: { type: "array" } } })
  assert.deepEqual(nested.args.steps, [{ title: "a" }])
  assert.equal(repairArgs({ name: "bash", args: '{"command":"ls"}' }), undefined)
})

test("HXT-REP-04: an unknown field on a Kriya tool is dropped and named in the reply", async () => {
  const out = await run(repairHook(host()), { name: "kriya_plan", arguments: { goal: "g", steps: [], priority: "high" } })
  assert.match(out.content[0].text, /dropped: priority/)
  assert.match(out.content[0].text, /\{"goal":"g","steps":\[\]\}/)
  // Unknown schema: nothing dropped
  assert.equal(repairArgs({ name: "kriya_other", args: { x: 1 } }), undefined)
})

test("HXT-REP-05: a documented default is filled (kriya_swarm part done_when)", () => {
  const r = repairArgs({ name: "kriya_swarm", args: { parts: [{ title: "a", task: "t", paths: ["a"] }] }, properties: { parts: { type: "array" } } })
  assert.equal(r.args.parts[0].done_when, "the project's check passes")
  assert.deepEqual(r.repairs, [{ kind: "default", field: "parts.done_when" }])
})

test("HXT-REP-06: an unknown tool close to a real one is refused with did you mean", async () => {
  assert.equal(closest("kriya_plna", ["kriya_plan", "read"]), "kriya_plan")
  assert.equal(closest("plan", ["kriya_plan"]), "kriya_plan")
  assert.equal(closest("deploy_everything", ["read", "write"]), undefined)
  // Found live (local model, lean belt without read): a different tool that ends the same way is never suggested
  assert.equal(closest("read", ["browser_read", "bash"]), undefined)
  assert.equal(closest("grpe", ["grep"]), undefined, "short names: one typo at most")
  assert.equal(closest("gerp", ["grep", "read"]), undefined)
  assert.equal(closest("kriya_verfy", ["kriya_verify"]), "kriya_verify")
  const out = await run(repairHook(host()), { name: "Read", arguments: {} })
  assert.match(out.content[0].text, /Did you mean `read`\?/)
})

test("HXT-REP-07: MCP calls get path normalisation only; no repair touches what a write writes; successes untouched", async () => {
  assert.equal(repairArgs({ name: "mcp__docs__search", args: { query: '{"a":1}', extra: 1 }, root: ROOT, properties: { query: {} } }), undefined)
  assert.deepEqual(repairArgs({ name: "mcp__docs__search", args: { path: "/work/app/d.md" }, root: ROOT }).args, { path: "d.md" })
  const w = repairArgs({ name: "write", args: { file_path: "/work/app/a.txt", content: "/work/app/keep" }, root: ROOT })
  assert.equal(w.args.content, "/work/app/keep")
  const ok = await repairHook(host())({ agent: {}, name: "read", arguments: { file_path: "/work/app/x" } }, { content: [] }, accept)
  assert.deepEqual(ok, { kind: "accept" })
})

test("HXT-REP-08: the third repair of one kind adds one short hint; recorded every time", async () => {
  const notes = []
  const hook = repairHook(host({ note: (_exec, f) => notes.push(f) }))
  const agent = {}
  const texts = []
  for (let i = 0; i < 4; i++) texts.push((await hook({ agent, name: "read", arguments: { file_path: `/work/app/f${i}` } }, failed(), accept)).content[0].text)
  assert.equal(HINT_AFTER, 3)
  assert.deepEqual(texts.map((t) => /Hint: give paths relative/.test(t)), [false, false, true, false])
  assert.equal(notes.length, 4)
  assert.deepEqual(notes[0], { tool: "read", repairs: ["absolute-path"] })
})
