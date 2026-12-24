import assert from "node:assert/strict"
import { test } from "node:test"

import { joinContextSections, renderContextSections } from "@deepseek-ai/dsh-system-prompt"

import { composition } from "../src/context-meter.js"
import { lateText } from "../src/late-text.js"

// Harness 4.x Wave N2, H4-22 (Kriya-Tavi docs/kriya-harness/upgrade_4.0/FEATURES_NEXT.md): only the late text that
// changed is sent again. The stand-in below does what DSH's agent loop does with runtime context
// (dsh-agent-loop RuntimeContextProjection, dsh-system-prompt refreshContext); hx-r4-next2-run.test.js has the real one.

const ON = { KRIYA_CONTEXT_ENGINE: "on" }
const POINTER = /: unchanged; the text under this name in the snapshot before this one still holds/

function dsh() {
  const entries = []
  const listeners = []
  const ctx = {
    on: (name, fn) => name === "session/event" && listeners.push(fn),
    systemPrompt: { context: (e) => entries.push({ kind: "context", ...e }), section: (e) => entries.push({ kind: "section", ...e }) },
  }
  const open = (id) => {
    const session = { id, seq: 0 }
    const agent = { id, session }
    let retained
    const append = (type, data, more = {}) => {
      const event = { seq: session.seq++, type, data, ...more }
      if (event.sourceEventSeqs?.includes(retained?.seq)) retained = undefined
      for (const fn of listeners) fn(session, event)
      return event
    }
    const pass = () => renderContextSections({ contexts: entries.filter((e) => e.kind === "context").sort((a, b) => a.order - b.order).map((e) => ({ name: e.name, text: e.text({ scope: agent }), interpolate: e.interpolate })) })
    return {
      agent,
      session,
      append,
      snapshots: [],
      /** One step: assembled, assembled again, and committed only when the bytes differ. @returns the text that was added */
      step({ commit = true } = {}) {
        pass()
        const sections = pass()
        const text = joinContextSections(sections)
        if (!commit || retained?.text === text || (!retained && !text)) return ""
        const event = append("user/message", { source: { kind: "runtime-context", form: "snapshot", sections }, content: [{ type: "text", text }] })
        retained = { seq: event.seq, text }
        this.snapshots.push({ text, sections, seq: event.seq })
        return text
      },
      compact({ error } = {}) {
        if (!error) append("user/message", { source: { kind: "compact-checkpoint" } }, { surfaceOp: { op: "replace" }, sourceEventSeqs: this.snapshots.map((s) => s.seq) })
        append("compaction/end", error ? { error } : {})
      },
      clear() {
        append("user/message", { source: { kind: "kriya-clear" } }, { surfaceOp: { op: "replace" }, sourceEventSeqs: this.snapshots.map((s) => s.seq) })
      },
    }
  }
  return { ctx, entries, open }
}

const text = (name, size) => `${name} text. ${"x".repeat(size)}`
const PLAN = (done) => `Plan state: ${[1, 2, 3, 4, 5].map((n) => `${n}. step ${n}: ${n <= done ? "pass" : "open"}`).join("; ")}`

/** The entries of a real session: a plan that moves, and five texts that don't */
function working() {
  const d = dsh()
  const state = { done: 0, texts: { "kriya:digest": text("Constraints", 5900), "kriya:router": text("Brief", 3900), "kriya:decisions": text("Decisions", 3000), "kriya:journal": text("Journal", 1600), "kriya:ci": "CI is green." } }
  lateText(d.ctx, { name: "kriya:loop-state", order: 1, text: () => PLAN(state.done) }, ON)
  Object.keys(state.texts).forEach((name, i) => lateText(d.ctx, { name, order: i + 2, text: () => state.texts[name] }, ON))
  return { ...d, state }
}

test("H4-22a: a five-step plan: the first snapshot is whole, each later one has the plan in full and one line for each long text that didn't change", () => {
  const { open, state } = working()
  const s = open("a")
  const first = s.step()
  for (const t of Object.values(state.texts)) assert.ok(first.includes(t))
  assert.equal(s.step(), "", "nothing changed: the same bytes, so DSH adds nothing")
  const before = []
  const after = []
  for (state.done = 1; state.done <= 5; state.done++) {
    const added = s.step()
    assert.ok(added.includes(PLAN(state.done)), "what changed is there in full")
    assert.ok(added.includes("CI is green."), "a short text is never replaced")
    for (const name of ["Constraints", "Brief", "Decisions", "Journal"]) assert.match(added, new RegExp(`"${name} text\\.[^"]*"${POINTER.source}`), name)
    assert.equal(s.step(), "", "and then nothing again")
    before.push(first.length)
    after.push(added.length)
  }
  console.log(`H4-22a characters added per plan step: before ${before.join(", ")}; after ${after.join(", ")}`)
  assert.ok(Math.max(...after) < Math.min(...before) / 8, String(after))
})

test("H4-22b: after a compaction, a resume and /clear every text goes in full again; a failed compaction changes nothing", () => {
  const { open, state } = working()
  const s = open("a")
  const whole = (added) => Object.values(state.texts).every((t) => added.includes(t))
  s.step()
  state.done = 1
  assert.ok(!whole(s.step()))
  s.compact({ error: "refused" })
  assert.equal(s.step(), "")
  state.done = 2
  assert.ok(!whole(s.step()), "a compaction that failed left the conversation as it was")
  s.compact()
  assert.ok(whole(s.step()), "compaction")
  state.done = 3
  assert.ok(!whole(s.step()))
  s.clear()
  assert.ok(whole(s.step()), "/clear")
  // A resumed session: DSH reads the last snapshot from the log, Kriya's process knows nothing yet
  const again = working()
  again.state.done = 3
  assert.ok(whole(again.open("a").step()), "resume")
})

test("H4-22c: a compaction that leaves the last snapshot standing still sends the texts it only pointed at", () => {
  const { open, state } = working()
  const s = open("a")
  s.step()
  state.done = 1
  s.step()
  // Only the first snapshot was condensed away: the one that stands says "unchanged" about texts nobody has any more
  s.append("user/message", { source: { kind: "compact-checkpoint" } }, { surfaceOp: { op: "replace" }, sourceEventSeqs: [s.snapshots[0].seq] })
  s.append("compaction/end", {})
  const added = s.step()
  for (const t of Object.values(state.texts)) assert.ok(added.includes(t))
})

test("H4-22d: each agent has its own state: a helper's first snapshot is whole, and what one was sent never counts for another", () => {
  const { open, state } = working()
  const lead = open("lead")
  const helper = open("helper")
  lead.step()
  state.done = 1
  lead.step()
  const first = helper.step()
  for (const t of Object.values(state.texts)) assert.ok(first.includes(t), "the helper never had it")
  // Two sessions with the same id (a copy opened again) aren't one conversation either
  assert.ok(open("lead").step().includes(state.texts["kriya:digest"]))
})

test("H4-22e: what was assembled but never sent doesn't count as sent", () => {
  const { open, state } = working()
  const s = open("a")
  s.step()
  state.texts["kriya:journal"] = text("Newer journal", 1600)
  s.step({ commit: false })
  s.step({ commit: false })
  const added = s.step()
  assert.ok(added.includes(state.texts["kriya:journal"]), "the change reaches the model though earlier assemblies were dropped")
})

test("H4-22f: constraints up to the limit always go in full; longer ones stay in the conversation, and each snapshot points at them", () => {
  for (const size of [120, 900]) {
    const d = dsh()
    let done = 0
    const constraints = `Constraints: ${"c".repeat(size)}`
    lateText(d.ctx, { name: "plan", order: 1, text: () => PLAN(done) }, ON)
    lateText(d.ctx, { name: "digest", order: 2, text: () => `${constraints}\n\nLedger ${"l".repeat(900)}`, always: () => constraints }, ON)
    const s = d.open("a")
    s.step()
    for (done = 1; done <= 5; done++) {
      const added = s.step()
      assert.ok(added.includes(constraints), `${size} characters, step ${done}`)
      assert.match(added, POINTER, "the rest of that text is still a pointer")
      assert.doesNotMatch(added, /l{100}/)
    }
  }
  for (const size of [1000, 3000, 6000]) {
    const { open, state } = working()
    const long = (state.texts["kriya:digest"] = text("Constraints", size))
    const s = open("a")
    s.step()
    for (state.done = 1; state.done <= 5; state.done++) assert.match(s.step(), new RegExp(`"Constraints text\\.[^"]*"${POINTER.source}`))
    assert.equal(s.snapshots.filter((x) => x.text.includes(long)).length, 1)
    assert.ok(s.snapshots.every((x) => x.sections.some((e) => e.name === "kriya:digest")), "never missing from a snapshot")
    // Once it changes it is whole again, and one that is gone is gone
    state.texts["kriya:digest"] = `${long} And one more.`
    assert.ok(s.step().includes("And one more."))
    state.texts["kriya:digest"] = ""
    assert.doesNotMatch(s.step(), /Constraints/)
  }
})

test("H4-22g: the names stay, so the Context tab still counts each part", () => {
  const { open, state } = working()
  const s = open("a")
  s.step()
  state.done = 1
  s.step()
  assert.deepEqual(s.snapshots[1].sections.map((e) => e.name), s.snapshots[0].sections.map((e) => e.name))
  const messages = s.snapshots.map((x) => ({ role: "user", content: [{ type: "text", text: x.text }], source: { kind: "runtime-context", sections: x.sections } }))
  const all = JSON.stringify(composition({ messages }))
  assert.notEqual(all, JSON.stringify(composition({ messages: messages.slice(0, 1) })))
})

test("H4-22h: each text is worked out once in a pass, however many there are", () => {
  const d = dsh()
  let calls = 0
  for (let i = 0; i < 9; i++) lateText(d.ctx, { name: `t${i}`, order: i, text: () => (calls++, `text ${i}`) }, ON)
  d.open("a").step()
  assert.equal(calls, 18, "two passes of nine")
})

test("H4-22i: context-engine off: the section DSH gets is the caller's own, and nothing listens", () => {
  const seen = []
  const entry = { name: "x", order: 1, text: () => "t", always: () => "t" }
  lateText({ on: () => assert.fail("a listener"), systemPrompt: { section: (e) => seen.push(e), context: () => assert.fail("context") } }, entry, {})
  assert.equal(seen[0].text, entry.text)
  assert.deepEqual(Object.keys(seen[0]).sort(), ["interpolate", "name", "order", "text"])
})

test("H4-22j: a text that was assembled but never sent isn't counted as sent, also when another one changes next", () => {
  const { open, state } = working()
  const s = open("a")
  s.step()
  const fresh = text("New constraints", 2000)
  state.texts["kriya:digest"] = fresh
  s.step({ commit: false })
  state.done = 1
  assert.ok(s.step().includes(fresh))
})
