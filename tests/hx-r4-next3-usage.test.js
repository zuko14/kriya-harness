import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { test } from "node:test"

import { engineView, handler } from "../plugins/context/index.js"
import { recorder } from "../plugins/features/index.js"
import { cacheTracker, CACHE_BLOCK, PAUSE_MS } from "../src/cache-tracker.js"
import { composition, toolCategory } from "../src/context-meter.js"
import { runsFrom } from "../src/forecast.js"
import { readRecord, record, recordFile } from "../src/runrecord.js"
import { addUp, readSession, usageText } from "../src/session-usage.js"
import { folder, kriya } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// H4-26 (Harness 4.x Wave N3): where a session's tokens went. Token totals are the provider's; the split is by
// characters, says "about", and always adds up to the reported total.

const tool = (name, n = 100) => ({ name, description: "d".repeat(n - name.length - 2), parameters: {} })
const text = (t) => [{ type: "text", text: t }]
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0)

test("H4-26a: GitHub, pull-request, CI, schedule and session tools are Kriya's; the skill list is skills", () => {
  for (const name of ["gh_issue_list", "pr_create", "pr_review", "ci_logs", "issue_read", "schedule_create", "session_search", "session_event_search", "release_check", "api_lookup", "what_changed", "web_browse_open"]) assert.equal(toolCategory(name), "kriyaTools", name)
  for (const name of ["read", "bash", "print", "prune", "scheduler", "sessions"]) assert.equal(toolCategory(name), "systemTools", name)
  const c = composition({ messages: [{ role: "user", source: { kind: "skill-catalog" }, content: text("s".repeat(500)) }, { role: "user", source: { kind: "user" }, content: text("hi") }], tools: [] })
  assert.equal(c.chars.skills, 500)
  assert.equal(c.chars.messages, 2)
})

test("H4-26b: a request's parts add up to its own total, with sizes by tool; a picture is counted, never measured", () => {
  const c = composition({
    system: "S".repeat(50),
    messages: [
      { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "u".repeat(10) }, { type: "image", attachment: { name: "a-long-file-name.png", mediaType: "image/png" } }] },
      { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", arguments: "{}" }, { type: "tool-call", id: "c2", name: "bash", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: text("r".repeat(300)) },
      { role: "tool", toolCallId: "c2", content: text("b".repeat(40)) },
      { role: "tool", toolCallId: "gone", content: text("g".repeat(5)) },
    ],
    tools: [tool("read"), tool("gh_issue_list", 200), { ...tool("mcp__big__x", 900), deferLoading: true }],
  })
  assert.equal(sum(c.chars), c.total)
  assert.equal(c.total, 50 + 10 + ("read{}".length + "bash{}".length) + 345 + 300)
  assert.deepEqual(c.tools, { read: 100, gh_issue_list: 200 }, "a tool that wasn't sent costs nothing")
  assert.deepEqual(c.results, { read: 300, bash: 40, other: 5 })
  assert.equal(c.images, 1)
})

const TOOLS = [{ name: "read", description: "Read", parameters: {} }]
const said = (...texts) => texts.map((t, i) => ({ role: i % 2 ? "assistant" : "user", content: text(t) }))
const usage = (input, read) => ({ inputTokens: input, cacheReadTokens: read, outputTokens: 5 })

test("H4-26c: a lost cache has a size and one cause: the model, a compaction, the tools, a section, earlier messages, a pause, or none known", () => {
  let now = 0
  const sections = new Map([["tool:bash", `Bash guidance ${"x".repeat(60)}`]])
  const t = cacheTracker({ sections, now: () => now })
  const ask = (over, spent, id = "s") => {
    t.request(id, { model: "m", system: [...sections.values()].join(""), messages: said("a"), tools: TOOLS, ...over })
    return t.usage(id, spent)
  }
  assert.equal(ask({}, usage(50_000, 0)), undefined, "the first request had nothing to lose")
  assert.equal(ask({ messages: said("a", "b", "c") }, usage(1_000, 49_500)), undefined, "cached")
  assert.equal(ask({ messages: said("a", "b", "c") }, usage(50_500 - 49_600, 49_600)), undefined, "a provider caches in blocks: a remainder is no loss")
  assert.ok(CACHE_BLOCK >= 1024)
  assert.deepEqual(ask({ model: "m2", messages: said("a", "b", "c") }, usage(50_500, 0)), { tokens: 50_500, cause: "model" })
  assert.deepEqual(ask({ model: "m2", messages: said("a", "b", "c"), tools: [...TOOLS, { name: "bash", description: "B", parameters: {} }] }, usage(50_500, 0)), { tokens: 50_500, cause: "tools" })
  sections.set("tool:bash", `Bash guidance changed ${"x".repeat(60)}`)
  const more = { model: "m2", tools: [...TOOLS, { name: "bash", description: "B", parameters: {} }] }
  assert.deepEqual(ask({ ...more, messages: said("a", "b", "c") }, usage(50_500, 0)), { tokens: 50_500, cause: "section:tool:bash" })
  assert.deepEqual(ask({ ...more, messages: said("a", "B", "c") }, usage(30_500, 20_000)), { tokens: 30_500, cause: "history" })
  now += PAUSE_MS + 1
  assert.deepEqual(ask({ ...more, messages: said("a", "B", "c") }, usage(50_500, 0)), { tokens: 50_500, cause: "pause" })
  assert.deepEqual(ask({ ...more, messages: said("a", "B", "c") }, usage(50_500, 0)), { tokens: 50_500, cause: "unknown" })
  const checkpoint = { role: "user", source: { kind: "compact-checkpoint", compactionId: "1" }, content: text("summary") }
  assert.deepEqual(ask({ ...more, messages: [checkpoint, ...said("c")] }, usage(9_000, 0)), { tokens: 9_000, cause: "compaction" })
  // Not reported is not zero
  assert.equal(ask({ messages: said("a") }, { inputTokens: 9_000, outputTokens: 1 }, "q"), undefined)
  assert.equal(ask({ messages: said("a") }, { inputTokens: 9_000, outputTokens: 1 }, "q"), undefined)
})

const stream = (chunks) => async function* () { yield* chunks }
const drain = async (it) => { for await (const _ of it) void _ }

test("H4-26d: the record gets whole numbers by category and tool with each answer; off, exactly the events of before", async () => {
  const dir = folder()
  const ask = async (env) => {
    const home = freshHome()
    const r = recorder({ cwdOf: () => dir, parentOf: () => "lead-1", write: (...a) => record(...a, { home }), env })
    const options = { sessionId: "s1", model: "m", system: "", messages: [{ role: "user", source: { kind: "user" }, content: text("CANARY words") }], tools: Array.from({ length: 70 }, (_, i) => tool(`t${i}`, 20)) }
    await drain(r.stream(options, stream([{ type: "usage", usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 7 } }])))
    await drain(r.stream(options, stream([{ type: "text-delta", text: "no counts" }])))
    await drain(r.stream({ ...options, purpose: "compaction" }, stream([{ type: "usage", usage: { inputTokens: 40, outputTokens: 2 } }])))
    return readRecord(recordFile(dir, "s1", home))
  }
  const on = await ask({ KRIYA_CONTEXT_ENGINE: "on" })
  const [first] = on.filter((e) => e.kind === "usage")
  assert.equal(on.filter((e) => e.kind === "usage").length, 1, "one usage event an answer: the forecast counts them")
  assert.equal(sum(first.parts), first.chars)
  assert.equal(first.parts.messages, "CANARY words".length)
  assert.equal(first.parts.systemTools, 1400)
  const belt = on.filter((e) => e.kind === "belt")
  assert.equal(Object.keys(Object.assign({}, ...belt.map((b) => b.tools))).length, 70, "all of them, past the record's 64 a list")
  assert.equal(belt.length, 2, "written once: the list never changed")
  assert.equal(on.filter((e) => e.kind === "uncounted").length, 1)
  assert.deepEqual(on.filter((e) => e.kind === "aside").map((e) => [e.purpose, e.inputTokens]), [["compaction", 40]])
  assert.equal(on.find((e) => e.kind === "session").parent, "lead-1")
  assert.doesNotMatch(JSON.stringify(on), /CANARY/)
  const off = await ask({})
  assert.deepEqual(off.map((e) => e.kind), ["session", "usage"])
  assert.deepEqual(Object.keys(off[1]).sort(), ["cacheReadTokens", "inputTokens", "kind", "model", "outputTokens", "t", "v"])
  assert.equal("parent" in off[0], false)
})

// A record whose answer is known by hand: three requests of 1,000, 2,000 and 3,000 tokens over characters that divide evenly
const AT = Date.UTC(2026, 11, 24)
const ev = (min, kind, fields) => ({ v: 3, t: AT + min * 60_000, kind, ...fields })
const KNOWN = [
  ev(0, "session", { model: "m" }),
  ev(0, "belt", { part: 1, tools: { read: 100, mcp__play__go: 300 } }),
  ev(1, "usage", { inputTokens: 1000, outputTokens: 10, chars: 1000, parts: { system: 200, systemTools: 100, mcpTools: 300, messages: 400 } }),
  ev(1, "tool", { name: "read", ok: true }),
  ev(2, "usage", { inputTokens: 1000, cacheReadTokens: 1000, outputTokens: 20, chars: 1000, parts: { system: 200, systemTools: 100, mcpTools: 300, messages: 200, toolResults: 200 }, results: { read: 200 } }),
  ev(3, "verify", { status: "fail", step: "1 parser" }),
  ev(4, "usage", { inputTokens: 3000, cacheReadTokens: 0, outputTokens: 30, chars: 1500, parts: { system: 200, systemTools: 100, mcpTools: 300, messages: 400, toolResults: 500 }, results: { read: 500 }, lost: 2000, cause: "model" }),
  ev(5, "verify", { status: "pass", step: "1 parser" }),
  ev(6, "aside", { purpose: "compaction", inputTokens: 70, outputTokens: 5 }),
]

test("H4-26e: a record with a known answer: categories, tools, lost cache and repeated attempts, to the token", () => {
  const u = addUp(KNOWN)
  assert.deepEqual([u.requests, u.prompt, u.cached, u.output], [3, 6000, 1000, 60])
  assert.deepEqual(Object.fromEntries(u.categories.map((c) => [c.id, c.tokens])), {
    // 200/1000 of 1000, 200/1000 of 2000, 200/1500 of 3000
    system: 200 + 400 + 400,
    systemTools: 100 + 200 + 200,
    mcpTools: 300 + 600 + 600,
    messages: 400 + 400 + 800,
    toolResults: 400 + 1000,
  })
  assert.equal(u.notExplained, 0)
  assert.deepEqual(u.tools.map((t) => [t.name, t.calls, t.schema, t.results]), [["read", 1, 500, 1400], ["mcp__play__go", 0, 1500, 0]])
  assert.deepEqual(u.lost, [{ cause: "model", times: 1, tokens: 2000 }])
  assert.deepEqual(u.repeated, { steps: 1, requests: 1, tokens: 3030 })
  assert.deepEqual(u.aside, [{ purpose: "compaction", times: 1, tokens: 75 }])
  assert.equal(u.costMicroUsd, null, "no cost was reported, so there is none")
  assert.equal(addUp([ev(1, "usage", { inputTokens: 1, outputTokens: 1, reportedCostMicroUsd: 7 })]).costMicroUsd, 7)
  assert.equal(addUp([ev(1, "usage", { inputTokens: 1, reportedCostMicroUsd: 7 }), ev(2, "usage", { inputTokens: 1 })]).costMicroUsd, null, "a part of a cost would understate it")
})

test("H4-26f: the parts always add up to what the provider reported: rounding, a remainder, a tool counted twice, a picture", () => {
  const whole = (u) => u.categories.reduce((n, c) => n + c.tokens, 0) + u.notExplained
  const one = (fields) => addUp([ev(1, "usage", { outputTokens: 0, ...fields })])
  const thirds = one({ inputTokens: 1000, chars: 3, parts: { system: 1, messages: 1, skills: 1 } })
  assert.equal(whole(thirds), 1000)
  assert.equal(thirds.notExplained, 0)
  const missing = one({ inputTokens: 1000, chars: 1000, parts: { system: 600 } })
  assert.deepEqual([missing.categories[0].tokens, missing.notExplained], [600, 400])
  // Planted break: `gh_x` in both "System tools" and "Kriya tools": 1,200 characters of parts in a 1,000 character request
  const twice = one({ inputTokens: 1000, chars: 1000, parts: { system: 800, systemTools: 200, kriyaTools: 200 } })
  assert.deepEqual([twice.categories, twice.notExplained], [[], 1000], "a split that can't be right is not shown as one")
  const old = one({ inputTokens: 1000 })
  assert.equal(old.notExplained, 1000, "a session recorded before this")
  // Four characters a token, and the rest is the picture's or unknown
  const picture = one({ inputTokens: 1000, chars: 400, images: 1, parts: { messages: 400 } })
  assert.deepEqual([picture.categories[0].tokens, picture.notExplained], [100, 900])
})

// Each suggestion by its own rule, and the case next to it where it says nothing
const session = (n, parts, extra = {}) => Array.from({ length: n }, (_, i) => ev(i, "usage", { inputTokens: 10_000, outputTokens: 0, chars: sum(parts), parts, ...extra }))
const belt = (tools) => ev(0, "belt", { part: 1, tools })
const tips = (events, servers = ["play"]) => addUp(events, { servers }).tips

test("H4-26g: suggestion 1: an MCP server that was sent and never called; quiet when called, small, new or not Kriya's to turn off", () => {
  const parts = { mcpTools: 21_400, messages: 18_600 }
  const on = [belt({ mcp__play__go: 21_400 }), ...session(63, parts)]
  assert.deepEqual(tips(on), ["`play`: 21,400 characters of tools on 63 requests, never called: about 337,050 tokens. `kriya mcp off play`"])
  assert.deepEqual(tips([...on, ev(9, "tool", { name: "mcp__play__go", ok: false })]), [])
  assert.deepEqual(tips([belt({ mcp__play__go: 900 }), ...session(63, { mcpTools: 900, messages: 39_100 })]), [])
  assert.deepEqual(tips([belt({ mcp__play__go: 21_400 }), ...session(9, parts)]), [])
  assert.deepEqual(tips(on, []), [])
})

test("H4-26h: suggestion 2: a long skill list no skill was loaded from; quiet when one was, or it is short", () => {
  const on = session(20, { skills: 30_000, messages: 10_000 })
  assert.match(tips(on)[0], /^The skill list: 30,000 characters on 20 requests, no skill loaded: about 150,000 tokens\. `kriya skills`/)
  assert.deepEqual(tips([...on, ev(3, "tool", { name: "skill", ok: true })]), [])
  assert.deepEqual(tips(session(20, { skills: 7_000, messages: 33_000 })), [])
})

test("H4-26i: suggestion 3: one tool's answers fill the conversation; quiet when they are a small part or the session is short", () => {
  const parts = { toolResults: 30_000, messages: 10_000 }
  const on = session(20, parts, { results: { bash: 25_000, read: 5_000 } })
  assert.match(tips(on)[0], /^What `bash` answered is about 125,000 of 200,000 tokens sent, again with every request\. `\/compact`/)
  assert.deepEqual(tips(session(20, parts, { results: { bash: 8_000, read: 7_000, grep: 7_500, glob: 7_500 } })), [])
  assert.deepEqual(tips(session(9, parts, { results: { bash: 25_000 } })), [])
})

test("H4-26j: suggestion 4: the cache lost to pauses; quiet for another cause, once, or a small loss. Three suggestions at most", () => {
  const parts = { messages: 40_000 }
  const paused = [...session(12, parts), ev(20, "usage", { inputTokens: 30_000, lost: 30_000, cause: "pause", chars: 40_000, parts }), ev(40, "usage", { inputTokens: 30_000, lost: 30_000, cause: "pause", chars: 40_000, parts })]
  assert.match(tips(paused)[0], /^2 pauses of over 5 minutes lost the cache: about 60,000 tokens read again at full price\./)
  assert.deepEqual(tips(paused.map((e) => (e.cause ? { ...e, cause: "model" } : e))), [])
  assert.deepEqual(tips(paused.slice(0, -1)), [])
  assert.deepEqual(tips(paused.map((e) => (e.cause ? { ...e, lost: 2_000 } : e))), [])
  const all = [belt({ mcp__play__go: 10_000, mcp__two__go: 9_000 }), ...session(20, { mcpTools: 19_000, skills: 20_000, toolResults: 41_000 }, { results: { bash: 41_000 } })]
  assert.equal(tips(all, ["play", "two"]).length, 3)
})

test("H4-26k: the text says about, names what isn't explained, and never a price; helpers have their own line", () => {
  const home = freshHome()
  const cwd = folder()
  const put = (id, events) => {
    const file = recordFile(cwd, id, home)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n"))
  }
  put("lead", KNOWN)
  put("kid", [ev(1, "session", { parent: "lead" }), ev(3.5, "usage", { inputTokens: 500, outputTokens: 5 })])
  put("grandkid", [ev(1, "session", { parent: "kid" }), ev(8, "usage", { inputTokens: 40, outputTokens: 1 })])
  put("other", [ev(1, "session", {}), ev(2, "usage", { inputTokens: 9999, outputTokens: 5 })])
  const u = readSession(cwd, "lead", { home, servers: [] })
  assert.deepEqual(u.helpers, { sessions: 2, requests: 2, tokens: 546 })
  assert.deepEqual(u.repeated, { steps: 1, requests: 2, tokens: 3535 }, "the builder's request in between counts")
  const shown = usageText(u)
  assert.match(shown, /6,000 tokens sent in 3 requests \(1,000 from the cache\), 60 written/)
  assert.match(shown, /About \(split by characters\):/)
  assert.match(shown, /Tool results +1,400 +23%/)
  assert.match(shown, /The model changed: 2,000 tokens, once/)
  assert.match(shown, /no cost reported/)
  assert.doesNotMatch(shown, /[$₹]/)
  assert.equal(readSession(cwd, "nobody", { home }), null)
  assert.equal(runsFrom(KNOWN.map((e) => ({ ...e, session: "lead" })))[0].requests, 3, "the forecast counts as before")
})

test("H4-26l: the Context tab carries the same sums inside the engine block, and nothing with the engine off", async () => {
  const home = freshHome()
  const cwd = folder()
  for (const { v: _v, t, kind, ...fields } of KNOWN) record(cwd, "lead", kind, fields, { home, now: t })
  const tracker = cacheTracker({ sections: new Map() })
  const live = { id: "lead", header: { cwd } }
  const base = { live: () => live, window: () => 1000, skills: async () => [], mcp: () => [] }
  const on = await handler({ ...base, engine: (id, session, installed, last) => engineView({ id, session, installed, last, tracker, home, env: { KRIYA_RUN_RECORD: "on" } }) })(new Request("http://x/api/kriya.context?session=lead"))
  assert.equal(on.engine.went.prompt, 6000)
  assert.equal(on.engine.went.categories.find((c) => c.id === "mcpTools").tokens, 1500)
  assert.equal(engineView({ id: "lead", session: live, installed: [], tracker, home, env: {} }).went, undefined, "no record, no sums")
  const off = await handler(base)(new Request("http://x/api/kriya.context?session=lead"))
  assert.equal("engine" in off, false)
})

test("H4-26m: kriya usage --session, signed out: the newest session that isn't a helper's, one by id, JSON, and what it says with none", async () => {
  const home = freshHome()
  const cwd = folder()
  const ask = async (...args) => kriya(["usage", ...args], cwd, { KRIYA_HOME: home })
  const none = await ask("--session")
  assert.equal(none.code, 1)
  assert.match(none.stdout, /No session of this project has a record yet/)
  for (const { v: _v, t, kind, ...fields } of KNOWN) record(cwd, "lead", kind, fields, { home, now: t })
  record(cwd, "kid", "session", { parent: "lead" }, { home })
  record(cwd, "kid", "usage", { inputTokens: 5, outputTokens: 1 }, { home })
  const newest = await ask("--session")
  assert.equal(newest.code, 0, newest.stderr)
  assert.match(newest.stdout, /^Session lead: 6,000 tokens sent in 3 requests/)
  const json = JSON.parse((await ask("--session", "lead", "--json")).stdout)
  assert.deepEqual([json.prompt, json.notExplained, json.helpers.tokens], [6000, 0, 6])
  assert.equal((await ask("--session", "../../x")).code, 1)
  assert.match((await ask("--session", "nobody")).stdout, /No record of session nobody in this project/)
})
