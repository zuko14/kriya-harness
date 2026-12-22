import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { noteTool, waveDEngines } from "../plugins/loop/index.js"
import { deleteSession } from "../plugins/sessions/index.js"
import { changeNotes, decide, learnBuilders, learnRuns, MAX_ENTRIES, NOTES_CHARS, notesFile, notesText, NoteError, readNotes, sessionMarks, symbolsAt, touch } from "../src/decisions.js"
import { compactions } from "../src/late-text.js"
import { folder, spikeRun, toolNames } from "./fixtures/hx/spike.js"
import { freshHome } from "./helpers.js"

// Session 1A, item 1: decision notes (src/decisions.js): what was decided, tried, dropped and found broken,
// kept word for word across compactions, and shown late so the cached prefix stays as it was.

const fresh = () => {
  const home = freshHome()
  const cwd = folder()
  return { home, cwd, file: notesFile(cwd, "s1", home) }
}
const run = (at, status, more = {}) => ({ at: `2026-12-22T10:00:0${at}.000Z`, step: "2 Parse dates", status, command: "npm test", exitCode: status === "pass" ? 0 : 1, ...more })

test("1A-DEC-01: a decision is kept word for word, survives a restart, and a newer one can replace it", () => {
  const { file } = fresh()
  const first = changeNotes(file, (n) => decide(n, { what: "Store dates as UTC strings", why: "The API sends UTC", rejected: ["Local time: breaks at DST"], files: ["src/date.js"] }, { seq: 5 }))
  assert.equal(first, "D1")
  assert.match(notesText(readNotes(file)), /D1: Store dates as UTC strings\. Why: The API sends UTC\. Not chosen: Local time: breaks at DST\. \(src\/date\.js\)/)
  const second = changeNotes(file, (n) => decide(n, { what: "Store dates as epoch milliseconds", why: "Sorting is wrong on strings", replaces: "D1" }, { seq: 9 }))
  assert.equal(second, "D2")
  const text = notesText(readNotes(file))
  assert.match(text, /D2 \(replaces D1\): Store dates as epoch milliseconds/)
  assert.doesNotMatch(text, /UTC strings/)
  // The old one is still in the file: the chain can be followed back
  assert.equal(readNotes(file).entries[0].replacedBy, "D2")
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600)
})

test("1A-DEC-02: a note needs a decision and a reason, can't replace what isn't there, and never holds a secret", () => {
  const { file } = fresh()
  for (const bad of [{}, { what: "x" }, { what: " ", why: "y" }, { what: "x", why: "y", replaces: "D9" }]) assert.throws(() => changeNotes(file, (n) => decide(n, bad, {})), NoteError, JSON.stringify(bad))
  assert.equal(existsSync(file), false, "a refused note writes nothing")
  changeNotes(file, (n) => decide(n, { what: "Use api_key=abcdefghijklmnop1234 for the sandbox", why: "It works" }, {}))
  assert.doesNotMatch(readFileSync(file, "utf8"), /abcdefghijklmnop1234/)
  // A damaged file starts over instead of stopping the session
  writeFileSync(file, "{broken")
  assert.deepEqual(readNotes(file).entries, [])
})

test("1A-DEC-03: failures come from the recorded checks, count up when repeated, and link to the change that fixed them", () => {
  const { file } = fresh()
  const learn = (runs) => changeNotes(file, (n) => learnRuns(n, runs, { seq: 1 }))
  const a = run(1, "fail", { kind: "assertion", sig: "aa", excerpt: "\n  expected 1 to equal 2\nmore" })
  learn([a])
  learn([a, run(2, "fail", { kind: "assertion", sig: "aa", excerpt: "expected 1 to equal 2" })])
  assert.equal(readNotes(file).entries.length, 1)
  assert.match(notesText(readNotes(file)), /F1, step 2 Parse dates: `npm test` failed twice \(assertion\): expected 1 to equal 2\. Still failing\./)
  changeNotes(file, (n) => touch(n, "src/date.js", ["parseDate"], { at: "2026-12-22T10:00:03.000Z", seq: 2 }))
  learn([run(4, "pass")])
  assert.match(notesText(readNotes(file)), /F1.*Passed after changes to src\/date\.js\./)
  // Read again (a resumed session): nothing is counted twice
  learn([a, run(2, "fail", { kind: "assertion", sig: "aa" }), run(4, "pass")])
  assert.equal(readNotes(file).entries.length, 1)
  assert.equal(readNotes(file).entries[0].count, 2)
})

test("1A-DEC-04: another failure of the same step follows from the one before it", () => {
  const { file } = fresh()
  changeNotes(file, (n) => learnRuns(n, [run(1, "fail", { kind: "syntax", sig: "aa", excerpt: "Unexpected token" }), run(2, "fail", { kind: "assertion", sig: "bb", excerpt: "wrong day" })], {}))
  const text = notesText(readNotes(file))
  assert.match(text, /F2 \(after F1\).*wrong day\. Still failing/)
  assert.match(text, /F1.*Unexpected token\. Then F2\./)
})

test("1A-DEC-05: an attempt that was undone is a rejected approach", () => {
  const { file } = fresh()
  const value = { step: 3, title: "Add login", builders: [{ attempt: 1, rolledBack: true }, { attempt: 2, setAside: true }, { attempt: 3 }] }
  changeNotes(file, (n) => learnBuilders(n, value, { seq: 1 }))
  const text = notesText(readNotes(file))
  assert.match(text, /step 3 Add login: attempt 1 broke the build and was undone/)
  assert.match(text, /attempt 2 failed further from passing than an earlier one and was set aside/)
  assert.doesNotMatch(text, /attempt 3/)
})

test("1A-DEC-06: the symbols a change touched are remembered with the file", () => {
  const source = "import x from 'y'\n\nexport function parseDate(s) {\n  const a = 1\n  return a\n}\n\nexport function format(d) {\n  return d\n}\n"
  assert.deepEqual(symbolsAt(source, ".js", "  return a\n"), ["parseDate"])
  assert.deepEqual(symbolsAt(source, ".js"), ["parseDate", "format"])
  assert.deepEqual(symbolsAt("text", ".md", "text"), [])
  const { file } = fresh()
  changeNotes(file, (n) => touch(n, "src/date.js", ["parseDate"], {}))
  changeNotes(file, (n) => touch(n, "src/date.js", ["format"], {}))
  assert.match(notesText(readNotes(file)), /src\/date\.js \(parseDate, format\)/)
})

test("1A-DEC-07: the notes stay bounded on disk and in the prompt, the newest decisions first, and say what's left out", () => {
  const { file } = fresh()
  changeNotes(file, (n) => {
    for (let i = 1; i <= MAX_ENTRIES + 40; i++) decide(n, { what: `Choice ${i} ${"x".repeat(80)}`, why: "Because" }, {})
  })
  const notes = readNotes(file)
  assert.equal(notes.entries.length, MAX_ENTRIES)
  const text = notesText(notes)
  assert.ok(text.length <= NOTES_CHARS + 200, String(text.length))
  assert.match(text, new RegExp(`Choice ${MAX_ENTRIES + 40} `))
  assert.match(text, /\d+ older notes? left out/)
  // An id is never used twice, so "replaces D3" always means one thing
  assert.equal(new Set(notes.entries.map((e) => e.id)).size, MAX_ENTRIES)
  assert.equal(notesText({ entries: [], files: {} }), "")
})

test("1A-DEC-13: deleting a session deletes its notes, in whichever project they are, and no other session's", async () => {
  const { home, cwd, file } = fresh()
  const other = notesFile(cwd, "s2", home)
  for (const f of [file, other]) changeNotes(f, (n) => decide(n, { what: "x", why: "y" }, {}))
  const root = join(home, "sessions")
  mkdirSync(join(root, "project", "s1"), { recursive: true })
  const noop = async () => {}
  await deleteSession("s1", { root, list: async () => [{ header: { id: "s1" } }, { header: { id: "s2" } }], archive: noop, unarchive: noop })
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(other), true)
})

const session = (events = []) => ({ id: "s1", seq: events.length, header: {}, events, snapshotEvents: () => events })
const listeners = () => {
  const on = {}
  return { ctx: { on: (name, fn) => (on[name] ??= []).push(fn) }, emit: (name, ...args) => (on[name] ?? []).forEach((fn) => fn(...args)) }
}
const done = (seq, error) => ({ type: "compaction/end", seq, data: { ...(error && { error }) } })
const cleared = (seq) => ({ type: "user/message", seq, data: { source: { kind: "kriya-clear" } } })

test("1A-DEC-08: compactions are counted from the log too, a failed one doesn't count, and /clear starts over", () => {
  const { ctx, emit } = listeners()
  const marks = sessionMarks(ctx)
  const s = session([done(3), done(6, "too long")])
  assert.equal(marks(s).since, 0)
  assert.equal(marks(s).condensed, 1)
  const key = marks(s).key
  emit("session/event", s, done(9, "failed"))
  assert.equal(marks(s).key, key)
  emit("session/event", s, done(12))
  assert.notEqual(marks(s).key, key)
  emit("session/event", s, cleared(15))
  assert.deepEqual([marks(s).condensed, marks(s).since], [0, 15])
  // The shared counter (src/late-text.js) had the same slip: a failed compaction rewrites nothing, so the prefix isn't new
  const other = listeners()
  const count = compactions(other.ctx)
  other.emit("session/event", s, done(1, "failed"))
  assert.equal(count(s), 0)
  other.emit("session/event", s, done(2))
  assert.equal(count(s), 1)
})

test("1A-DEC-09: notes made before a /clear stay out of the context after it", () => {
  const { file } = fresh()
  changeNotes(file, (n) => decide(n, { what: "Old choice", why: "Old reason" }, { seq: 4 }))
  changeNotes(file, (n) => decide(n, { what: "New choice", why: "New reason" }, { seq: 20 }))
  const text = notesText(readNotes(file), { since: 15 })
  assert.match(text, /New choice/)
  assert.doesNotMatch(text, /Old choice/)
})

test("1A-DEC-10: the engine loads only with both switches; a builder's edits and checks land in its lead's notes", async () => {
  const { home, cwd } = fresh()
  const arm = (env) => {
    const on = {}
    const late = {}
    const tools = []
    const ctx = {
      on: (name, fn) => (on[name] ??= []).push(fn),
      systemPrompt: { context: (e) => (late[e.name] = e), section: () => {} },
      tools: { register: (t) => tools.push(t.name ?? t) },
      get: () => undefined,
    }
    const builders = new Set()
    const engine = waveDEngines(ctx, { host: { cwd: async () => cwd }, folders: new WeakMap(), builders, readOnly: () => false, env, home })
    return { on, late, tools, builders, engine }
  }
  for (const env of [{}, { KRIYA_DECISIONS: "on" }, { KRIYA_CONTEXT_ENGINE: "on" }]) {
    const off = arm(env)
    assert.equal(off.late["kriya:decisions"], undefined, JSON.stringify(env))
    assert.deepEqual(off.tools, [])
  }
  const { on, late, tools, builders, engine } = arm({ KRIYA_CONTEXT_ENGINE: "on", KRIYA_DECISIONS: "on" })
  assert.equal(tools.length, 1)
  const agent = (id) => ({ id, session: { ...session(), id, header: { cwd } } })
  const lead = agent("lead1")
  const child = agent("child1")
  child.session.header.origin = "subagent"
  builders.add("child1")
  engine.builder("child1", lead, { n: 1 })
  writeFileSync(join(cwd, "date.js"), "export function parseDate(s) {\n  return s\n}\n")
  const exec = { name: "edit", arguments: { file_path: "date.js", old_string: "x", new_string: "  return s" }, agent: child }
  for (const fn of on["tools/post-execute"]) await fn(exec, { isError: false, value: {} }, async () => ({ kind: "accept" }))
  assert.deepEqual(readNotes(notesFile(cwd, "lead1", home)).files["date.js"].symbols, ["parseDate"])

  const shown = () => late["kriya:decisions"].text({ scope: lead })
  assert.equal(shown(), "", "before a compaction the conversation itself has it all")
  for (const fn of on["session/event"]) fn(lead.session, done(3))
  const text = shown()
  assert.match(text, /date\.js \(parseDate\)/)
  // Frozen until the next compaction: what's new since is in the conversation, and a changing text costs tokens
  changeNotes(notesFile(cwd, "lead1", home), (n) => decide(n, { what: "Later choice", why: "Later" }, { seq: 4 }))
  assert.equal(shown(), text)
  for (const fn of on["session/event"]) fn(lead.session, done(6))
  assert.match(shown(), /Later choice/)
  assert.equal(late["kriya:decisions"].text({ scope: child }), "", "a builder starts fresh by design")
})

test("1A-DEC-11: only the lead can write a note", async () => {
  const tool = noteTool({ note: async () => ({ id: "D1" }), lead: (exec) => exec.agent.id === "lead" })
  const args = { what: "x", why: "y" }
  await assert.rejects(async () => tool.execute(args, { agent: { id: "helper" } }), /Only the lead/)
  assert.deepEqual(await tool.execute(args, { agent: { id: "lead" } }), { id: "D1" })
})

const compacting = (body) => JSON.stringify(body.messages.at(-1) ?? "").includes("acting as a compaction engine")
const results = (body) => body.messages.filter((m) => m.role === "tool").length

test("1A-DEC-12: on the real DSH a decision outlives a summary that forgets it, and the system message never changes for it", { timeout: 600_000 }, async () => {
  const arm = async (env) => {
    let refused = false
    let step = 0
    const { run: ended, chats } = await spikeRun({
      env: { KRIYA_ANCHOR: "off", KRIYA_CONTEXT_ENGINE: "on", ...env },
      fake: { models: ["budget"], modelLimits: { budget: { contextWindow: 32768, maxOutputTokens: 16384 } } },
      chat: (body) => {
        if (compacting(body)) return { content: "## Primary Request and Intent\n- do the task\n\n## Current Work\n- commands ran" }
        if (!body.tools?.length) return { content: "Title" }
        step++
        if (step === 1 && toolNames(body).includes("kriya_note")) return { toolCall: { name: "kriya_note", args: { what: "Use ZEBRAPARSER for dates", why: "The built-in one drops the zone", rejected: ["MOMENTLIB: too large"] } } }
        if (results(body) < 4 && step < 6) return { toolCall: { name: process.platform === "win32" ? "pwsh" : "bash", args: { command: `echo ${"x".repeat(3000)}-${step}`, description: "Run it" } } }
        if (!refused) {
          refused = true
          return { error: { status: 400, error: "context_length_exceeded", message: "The conversation is longer than the model's context window." } }
        }
        return { content: "Finished." }
      },
    })
    assert.equal(ended.code, 0, ended.stderr.slice(-800))
    const at = chats.findIndex((c) => compacting(c.body))
    assert.ok(at > 0, "it compacted")
    const work = (list) => list.map((c) => c.body).filter((b) => b.tools?.length && !compacting(b))
    return { before: work(chats.slice(0, at)), after: work(chats.slice(at + 1)) }
  }
  const systemOf = (body) => JSON.stringify(body.messages.filter((m) => m.role === "system"))
  const text = (body) => JSON.stringify(body.messages)

  const on = await arm({ KRIYA_DECISIONS: "on" })
  assert.ok(on.after.length)
  for (const body of on.after) {
    assert.match(text(body), /Use ZEBRAPARSER for dates\. Why: The built-in one drops the zone\. Not chosen: MOMENTLIB: too large/)
    assert.doesNotMatch(systemOf(body), /ZEBRAPARSER/)
  }
  assert.equal(new Set(on.before.map(systemOf)).size, 1, "the system message is the same before the compaction")

  const off = await arm({})
  assert.ok(!off.before.some((b) => toolNames(b).includes("kriya_note")))
  assert.ok(!off.after.some((b) => text(b).includes("kept word for word")))
})
