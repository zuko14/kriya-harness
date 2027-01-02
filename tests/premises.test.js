import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { saveMemory, confirmMemory, alwaysMemory, promptNotes, forgetMemory, searchMemory } from "../src/memory-local.js"
import { reviewPremises } from "../src/premises.js"
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "prem-")),
    home = join(cwd, "home")
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, text) => writeFileSync(join(cwd, file), text)
  for (const dir of ["a", "b"]) {
    mkdirSync(join(cwd, dir))
    write(dir + "/policy.js", "export const LIMIT = 5\n")
    write(dir + "/config.json", '{"limit":"5"}')
  }
  const bind = (scope, file = "policy.js", extra = {}) => {
    const { id } = saveMemory({ cwd, home, content: "Old assertion " + scope + file })
    const path = scope + "/" + file,
      json = file.endsWith(".json")
    confirmMemory(cwd, id, {
      home,
      approvedFiles: [path],
      premise: {
        public: true,
        scope,
        subject: "build",
        predicate: "limit",
        typedValue: json ? "5" : 5,
        evidencePointer: { file: path, ...(json ? { pointer: "/limit" } : { symbol: "LIMIT" }) },
        reviewBy: Date.now() + 600000,
        ...extra,
      },
    })
    return id
  }
  return { cwd, home, bind, write, review: (opts) => reviewPremises(cwd, home, opts) }
}
test("H41-05 stable name changed value suppresses even a pin, unrelated edits survive", (t) => {
  const { cwd, home, bind, write, review } = fixture(t)
  const id = bind("a")
  alwaysMemory(cwd, id, true, home)
  write("a/policy.js", "export const LIMIT = 5\nconst other = 3")
  assert.equal(promptNotes(cwd, home).length, 1)
  write("a/policy.js", "export const LIMIT = 6\n")
  assert.equal(promptNotes(cwd, home).length, 0)
  assert.equal(searchMemory({ cwd, home, query: "Old" }).length, 0)
  assert.equal(review()[0].reason, "changed")
})
test("H41-05 typed conflicts across scripts, sibling packages and forget", (t) => {
  const { cwd, home, bind, review } = fixture(t)
  bind("a")
  const conflict = bind("a", "config.json")
  const b = bind("b")
  assert.deepEqual(
    promptNotes(cwd, home).map((e) => e.id),
    [b],
  )
  forgetMemory(cwd, conflict, home)
  assert.equal(review().length, 2)
  assert.equal(promptNotes(cwd, home).length, 2)
})
test("H41-05 clock, extractor, scope case and file approval fail closed", (t) => {
  const { bind, review, cwd, home } = fixture(t)
  bind("a")
  assert.equal(review({ now: 1 })[0].reason, "clock")
  assert.equal(review({ extractor: null })[0].reason, "extractor")
  assert.equal(review({ now: Date.now() + 700000 })[0].reason, "overdue")
  assert.throws(() => bind("b", "policy.js", { public: false }))
  mkdirSync(join(cwd, "A"), { recursive: true })
  writeFileSync(join(cwd, "A/policy.js"), "export const LIMIT = 5\n")
  assert.throws(() => bind("A"), /case/)
  const [row] = review()
  assert.equal(
    review({
      now: Date.now() + 700001,
      memory: [
        { id: "1", confirmed: true, premise: { ...row, reviewBy: Date.now() + 800000 } },
        { id: "2", confirmed: true, premise: { ...row, scope: "A", reviewBy: Date.now() + 800000 } },
      ],
    })[0].reason,
    "case",
  )
  assert.equal(promptNotes(cwd, home).length, 0)
})

test("H41-05 kept decisions rechecked in the journal, compaction and recall; forgetting detaches the note", async (t) => {
  const { cwd, home, write, review } = fixture(t)
  const original = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  t.after(() => {
    if (original === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = original
  })
  const { changeNotes, decide, notesFile, notesText, readNotes } = await import("../src/decisions.js")
  const { turnEnded, offers, keepEntry, journalText, readJournal, forgetEntry, chosen } = await import("../src/journal.js")
  const { labelRecall } = await import("../src/recall.js")
  const session = "premise-test",
    file = notesFile(cwd, session, home)
  const what = "Use the previous build allowance"
  changeNotes(file, (n) => {
    decide(n, { what, why: "build requirements", files: ["a/policy.js"] })
    turnEnded(n)
  })
  const [offer] = offers(cwd, session, home)
  const premise = {
    scope: "a",
    subject: "build",
    predicate: "limit",
    typedValue: 5,
    evidencePointer: { file: "a/policy.js", symbol: "LIMIT" },
    reviewBy: Date.now() + 100000,
    public: true,
  }
  const saved = await keepEntry(cwd, offer.id, { home, session, premise, approvedFiles: ["a/policy.js"] })
  const kept = readJournal(cwd, home)
  assert.deepEqual(chosen(kept, [], { said: "LIMIT", root: cwd }), [saved.id])
  assert.match(journalText(cwd, kept, [saved.id], home), /limit = 5/)
  assert.doesNotMatch(notesText(readNotes(file)), /previous build/)
  write("a/policy.js", "export const LIMIT = 9")
  assert.doesNotMatch(journalText(cwd, kept, [saved.id], home), /limit = 5|previous build/)
  const result = await labelRecall(
    { name: "session_search", agent: { session: { header: { cwd } } } },
    { content: [{ type: "text", text: what }] },
    async () => ({ kind: "accept" }),
  )
  assert.doesNotMatch(JSON.stringify(result), /previous build/)
  forgetEntry(cwd, saved.id, home)
  assert.equal(review().length, 0)
  assert.equal(readNotes(file).entries[0].bound, undefined)
})

test("H41-05 only changed references after committed late context, withdrawal and compaction", async () => {
  const { lateText } = await import("../src/late-text.js")
  let render,
    event,
    text = "[111] one\n[222] two"
  const session = {},
    context = { scope: { session } }
  lateText(
    { on: (_, f) => (event = f), systemPrompt: { context: (e) => (render = e.text) } },
    { name: "kriya:premises", text: () => text },
    { KRIYA_CONTEXT_ENGINE: "on" },
  )
  const commit = () => {
    const shown = render(context)
    event(session, { type: "user/message", data: { source: { kind: "runtime-context", sections: [{ name: "kriya:premises", text: shown }] } } })
    return shown
  }
  assert.equal(commit(), text)
  text = "[111] one\n[333] three"
  assert.equal(commit(), "Withdraw [222]\n[333] three")
  event(session, { type: "compaction/end", data: {} })
  assert.equal(commit(), text)
})

test("H41-05 a late binding withdraws cached prose and keeps local coding facts out of Video", async (t) => {
  const { cwd, home, write } = fixture(t)
  const { apply } = await import("../plugins/memory/index.js")
  const { excludePremises } = await import("../src/late-text.js")
  const original = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  t.after(() => {
    if (original === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = original
  })
  const sections = new Map()
  const add = ({ name, text }) => sections.set(name, text)
  apply(
    { on() {}, inject() {}, tools: {}, systemPrompt: { section: add, context: add } },
    { KRIYA_STANDALONE: "on", KRIYA_LOCAL_MEMORY: "on", KRIYA_CONTEXT_ENGINE: "on" },
  )
  const scope = { session: { id: "session", header: { cwd } } }
  const memory = () => sections.get("kriya:memory")({ scope })
  const facts = () => sections.get("kriya:premises")({ scope })
  const { id } = saveMemory({ cwd, home, content: "Legacy cached decision" })
  confirmMemory(cwd, id, { home })
  assert.match(memory(), /Legacy cached/)
  const premise = {
    public: true, scope: "a", subject: "build", predicate: "limit", typedValue: 5, reviewBy: Date.now() + 60000,
    evidencePointer: { file: "a/policy.js", symbol: "LIMIT" },
  }
  assert.throws(() => confirmMemory(cwd, id, { home, premise, approvedFiles: ["b/policy.js"] }))
  confirmMemory(cwd, id, { home, premise, approvedFiles: ["a/policy.js"] })
  assert.equal(memory(), "")
  assert.match(facts(), /limit = 5/)
  const restore = excludePremises(scope.session)
  assert.equal(facts(), "")
  restore()
  assert.match(facts(), /limit = 5/)
  write("a/policy.js", "export const LIMIT = 15")
  assert.equal(facts(), "")
})

test("Audit H41-05/10 an unchanged first line cannot hide a changed multiline initializer", (t) => {
  const { bind, write, review } = fixture(t)
  bind("a")
  write("a/policy.js", "export const LIMIT = 5\n  + 1\n")
  assert.ok(review()[0].reason)
  write("a/policy.js", "export const LIMIT = 5\nif (")
  assert.ok(review()[0].reason)
})
