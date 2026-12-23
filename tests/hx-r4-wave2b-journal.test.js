import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { storeGuard } from "../plugins/keyguard/index.js"
import { checkHandler, handler } from "../plugins/progress/index.js"
import { changeNotes, decide, notesFile, touch } from "../src/decisions.js"
import { allOffers, chosen, declineEntry, forgetEntry, journalFile, JournalError, journalRoot, journalText, keepEntry, matches, offers, readJournal, stateOf, turnEnded, writePage } from "../src/journal.js"
import { markSessionUntrusted } from "../src/memory-local.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"
import { spikeRun } from "./fixtures/hx/spike.js"

// Harness 4.0 H4-14, the project journal (src/journal.js): offered at the end of a turn, kept only by the person,
// shown to a later session on the same files, stale once the code it is about is gone.

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: "ignore" })
const DATE = "export function parseDate(s) {\n  return new Date(s)\n}\n\nexport function format(d) {\n  return d.toISOString()\n}\n"
function repo() {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-journal-")))
  for (const [rel, text] of Object.entries({ "src/date.js": DATE, "src/other.js": "export const other = 1\n" })) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  git(dir, "init", "-q")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}
const fresh = () => ({ home: freshHome(), cwd: repo() })
const NOTE = { what: "parseDate uses the built-in Date", why: "The API sends one shape", rejected: ["MOMENTLIB: too large"], files: ["src/date.js"] }
const said = ({ cwd, home }, note = NOTE, session = "s1", ended = true) =>
  changeNotes(notesFile(cwd, session, home), (n) => {
    const id = decide(n, note, {})
    if (ended) turnEnded(n)
    return id
  })

test("H4-14a: a decision is offered only once its turn has ended, with its files and symbols, and nothing is kept by itself", () => {
  const at = fresh()
  said(at, NOTE, "s1", false)
  assert.deepEqual(offers(at.cwd, "s1", at.home), [])
  changeNotes(notesFile(at.cwd, "s1", at.home), turnEnded)
  const [offer] = offers(at.cwd, "s1", at.home)
  assert.deepEqual(offer.files, [{ path: "src/date.js", symbols: ["parseDate"] }])
  assert.deepEqual(offer.rejected, ["MOMENTLIB: too large"])
  assert.equal(existsSync(journalFile(at.cwd, at.home)), false)
  assert.deepEqual(readJournal(at.cwd, at.home), [])
})

test("H4-14b: what is kept is what was shown, with the commit; dropped is not offered again; a changed one needs another look", async () => {
  const at = fresh()
  said(at)
  const [{ id }] = offers(at.cwd, "s1", at.home)
  writeFileSync(join(at.cwd, "src/date.js"), DATE.replaceAll("parseDate", "readDate"))
  await assert.rejects(keepEntry(at.cwd, id, { home: at.home }), JournalError)
  writeFileSync(join(at.cwd, "src/date.js"), `${DATE}// more\n`)
  const kept = await keepEntry(at.cwd, id, { home: at.home })
  assert.match(kept.commit, /^[0-9a-f]{40}$/)
  assert.equal(kept.uncommitted, true)
  assert.deepEqual(readJournal(at.cwd, at.home).map((e) => e.what), [NOTE.what])
  assert.deepEqual(allOffers(at.cwd, at.home), [])
  // Decided otherwise later in the same session: the older entry goes
  said(at, { ...NOTE, what: "parseDate takes only ISO dates", replaces: "D1" })
  assert.equal((await keepEntry(at.cwd, offers(at.cwd, "s1", at.home)[0].id, { home: at.home })).replaced, 1)
  assert.deepEqual(readJournal(at.cwd, at.home).map((e) => e.what), ["parseDate takes only ISO dates"])
  said(at, { ...NOTE, what: "Never mind" }, "s2")
  declineEntry(at.cwd, allOffers(at.cwd, at.home)[0].id, { home: at.home })
  assert.deepEqual(allOffers(at.cwd, at.home), [])
  forgetEntry(at.cwd, readJournal(at.cwd, at.home)[0].id, at.home)
  assert.deepEqual(readJournal(at.cwd, at.home), [])
})

test("H4-14c: stale when the code is deleted or moved away, current again when it is back; partly gone is said", async () => {
  const at = fresh()
  said(at, { ...NOTE, what: "parseDate and format use Date" })
  const kept = await keepEntry(at.cwd, offers(at.cwd, "s1", at.home)[0].id, { home: at.home })
  const file = join(at.cwd, "src/date.js")
  assert.deepEqual(stateOf(at.cwd, kept), { stale: false, gone: [] })
  // Only a comment names it now: the code itself is gone
  writeFileSync(file, "// parseDate and format moved to lib\n")
  assert.equal(stateOf(at.cwd, kept).stale, true)
  assert.match(journalText(at.cwd, [kept], [kept.id]), /STALE: parseDate and format/)
  writeFileSync(file, DATE)
  assert.equal(stateOf(at.cwd, kept).stale, false)
  const two = { ...kept, files: [...kept.files, { path: "src/gone.js", symbols: [] }] }
  assert.deepEqual(stateOf(at.cwd, two), { stale: false, gone: ["src/gone.js"] })
})

test("H4-14d: only work on the same files brings an entry, and what is shown only grows", async () => {
  const at = fresh()
  said(at)
  const kept = [await keepEntry(at.cwd, offers(at.cwd, "s1", at.home)[0].id, { home: at.home })]
  for (const work of [{ paths: ["src/date.js"] }, { paths: ["src"] }, { said: "Fix src/date.js please" }, { said: "look at date.js." }]) assert.ok(matches(kept[0], work), JSON.stringify(work))
  for (const work of [{ paths: ["src/other.js", "src/date.jsx", "sr"] }, { said: "update.js or src/date.js/x" }, {}]) assert.ok(!matches(kept[0], work), JSON.stringify(work))
  assert.deepEqual(chosen(kept, [], { paths: ["src/other.js"] }), [])
  assert.deepEqual(chosen(kept, [kept[0].id], {}), [kept[0].id])
})

test("H4-14e: secrets, hidden characters and files outside the project don't get in; a session that read from outside is said", () => {
  const at = fresh()
  said(at, { ...NOTE, why: "the password is hunter2hunter2" })
  assert.deepEqual(offers(at.cwd, "s1", at.home), [])
  said(at, { ...NOTE, what: "Use\u202e Date", files: ["../../etc/passwd", "src/date.js"] }, "s2")
  markSessionUntrusted("s2", at.home)
  const [offer] = offers(at.cwd, "s2", at.home)
  assert.equal(offer.what, "Use\\u202e Date")
  assert.deepEqual(offer.files.map((f) => f.path), ["src/date.js"])
  assert.equal(offer.untrusted, true)
  said(at, { ...NOTE, files: ["../../etc/passwd"] }, "s3")
  assert.deepEqual(offers(at.cwd, "s3", at.home), [], "nothing of the project to tie it to")
  changeNotes(notesFile(at.cwd, "s3", at.home), (n) => touch(n, "src/other.js", ["other"]))
  assert.deepEqual(offers(at.cwd, "s3", at.home)[0].files, [{ path: "src/other.js", symbols: ["other"] }])
})

test("H4-14f: a damaged journal is never written over", async () => {
  const at = fresh()
  said(at)
  mkdirSync(dirname(journalFile(at.cwd, at.home)), { recursive: true })
  writeFileSync(journalFile(at.cwd, at.home), "{broken")
  await assert.rejects(keepEntry(at.cwd, offers(at.cwd, "s1", at.home)[0].id, { home: at.home }), /damaged/)
  assert.equal(readFileSync(journalFile(at.cwd, at.home), "utf8"), "{broken")
})

test("H4-14g: a worktree has its project's journal; a folder that only claims to be one doesn't", () => {
  const { cwd } = fresh()
  const tree = join(safeRealpath(mkdtempSync(join(tmpdir(), "kriya-tree-"))), "t")
  git(cwd, "worktree", "add", "-q", "--detach", tree)
  assert.equal(journalRoot(tree), cwd)
  const fake = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-fake-")))
  writeFileSync(join(fake, ".git"), readFileSync(join(tree, ".git")))
  assert.equal(journalRoot(fake), fake)
})

test("H4-14h: the page is written only on command, as plain text, and never over someone else's file", async () => {
  const at = fresh()
  said(at, { ...NOTE, what: "Use <img src=x> [here](http://x.invalid)" })
  await keepEntry(at.cwd, offers(at.cwd, "s1", at.home)[0].id, { home: at.home })
  const file = join(at.cwd, ".kriya", "journal.md")
  assert.equal(existsSync(file), false)
  assert.equal(writePage(at.cwd, at.home), file)
  assert.match(readFileSync(file, "utf8"), /Use \\<img src=x\\> \\\[here\\\]/)
  writePage(at.cwd, at.home)
  writeFileSync(file, "# Mine\n")
  assert.throws(() => writePage(at.cwd, at.home), JournalError)
  assert.equal(readFileSync(file, "utf8"), "# Mine\n")
})

test("H4-14i: no tool reaches the store, and a session's shell can list but not keep, drop, forget or write", () => {
  const at = fresh()
  said(at)
  const [{ id }] = offers(at.cwd, "s1", at.home)
  assert.match(storeGuard({ arguments: { command: "cat ~/.kriya/journal/x.json" } }, at.home), /project journal/)
  assert.equal(storeGuard({ arguments: { file_path: join(at.cwd, ".kriya", "journal.md") } }, at.home), undefined)
  const cli = (args, shell) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "journal", ...args], { cwd: at.cwd, encoding: "utf8", env: { ...process.env, KRIYA_HOME: at.home, KRIYA_AGENT_SHELL: shell } })
  for (const args of [["keep", id], ["drop", id], ["forget", id], ["write"]]) {
    const run = cli(args, "1")
    assert.equal(run.status, 1)
    assert.match(run.stdout, /yours alone/)
  }
  assert.match(cli([], "1").stdout, /Offered, not kept/)
  assert.deepEqual(readJournal(at.cwd, at.home), [])
  assert.match(cli(["keep", id], "").stdout, /^Kept: parseDate/)
  assert.match(cli([], "").stdout, /Kept for this project \(1\)/)
})

test("H4-14j: the Progress tab offers, keeps and forgets, for its own session only", async () => {
  const at = fresh()
  process.env.KRIYA_HOME = at.home
  said(at)
  const folderOf = async () => at.cwd
  const page = (id) => handler({ folderOf })(new Request(`http://x/?session=${id}`))
  const post = (body) => checkHandler({ folderOf })(new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
  const [{ id }] = (await page("s1")).journal.offered
  assert.equal((await page("s2")).journal, undefined)
  await assert.rejects(post({ session: "s2", keep: id }), /isn't offered/)
  assert.equal((await post({ session: "s1", keep: id })).kept, NOTE.what)
  assert.equal((await page("s2")).journal.kept.length, 1)
  assert.equal((await post({ session: "s1", forget: id })).forgot, NOTE.what)
  assert.equal((await page("s1")).journal, undefined)
})

test("H4-14k: on the real DSH a rejection kept by the person reaches a fresh session on the same file, late; unkept never; deleted code makes it stale", { timeout: 600_000 }, async () => {
  const at = fresh()
  const env = { KRIYA_CONTEXT_ENGINE: "on", KRIYA_DECISIONS: "on", KRIYA_ANCHOR: "off" }
  const text = (chats) => chats.filter((c) => c.body.tools?.length).map((c) => JSON.stringify(c.body.messages))
  const first = await spikeRun({
    ...{ home: at.home, dir: at.cwd, env, job: "Decide on dates" },
    chat: (body) => (!body.tools?.length ? { content: "Title" } : body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { toolCall: { name: "kriya_note", args: NOTE } }),
  })
  assert.equal(first.run.code, 0, first.run.stderr.slice(-800))
  const offered = allOffers(at.cwd, at.home)
  assert.equal(offered.length, 1, "offered when the turn ended")
  const later = (job = "Look at the parser") =>
    spikeRun({
      ...{ home: at.home, dir: at.cwd, env, job },
      chat: (body) => (!body.tools?.length ? { content: "Title" } : body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { toolCall: { name: "read", args: { file_path: join(at.cwd, "src/date.js") } } }),
    })
  assert.ok(!text((await later()).chats).join("").includes("MOMENTLIB"), "not kept, never shown")
  await keepEntry(at.cwd, offered[0].id, { home: at.home })
  const { chats } = await later()
  const work = text(chats)
  assert.ok(!work[0].includes("MOMENTLIB"), "not before the work is on that file")
  assert.match(work.at(-1), /Rejected: MOMENTLIB: too large/)
  const systems = new Set(chats.filter((c) => c.body.tools?.length).map((c) => JSON.stringify(c.body.messages.filter((m) => m.role === "system"))))
  assert.equal(systems.size, 1, "the system message never changes for it")
  assert.doesNotMatch([...systems][0], /MOMENTLIB/)
  writeFileSync(join(at.cwd, "src/date.js"), "export const nothing = 1\n")
  assert.match(text((await later("Plan src/date.js")).chats).at(-1), /STALE: parseDate uses the built-in Date/)
})
