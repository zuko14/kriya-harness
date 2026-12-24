import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { checkHandler, handler } from "../plugins/progress/index.js"
import { changeNotes, decide, notesFile, touch } from "../src/decisions.js"
import { allOffers, JournalError, journalText, keepEntry, openPage, readJournal, turnEnded, writePage } from "../src/journal.js"
import { safeRealpath } from "../src/skill-switches.js"
import { spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x F4-04: the person rewords what they keep, and reads a teammate's page from Git as text only

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: "ignore" })
function repo() {
  const home = freshHome()
  process.env.KRIYA_HOME = home
  const cwd = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-reword-")))
  mkdirSync(join(cwd, "src"))
  writeFileSync(join(cwd, "src/date.js"), "export function parseDate(s) {\n  return new Date(s)\n}\n")
  git(cwd, "init", "-q")
  git(cwd, "add", "-A")
  git(cwd, "commit", "-qm", "start")
  return { home, cwd }
}
const NOTE = { what: "parseDate uses the built-in Date", why: "The API sends one shape", rejected: ["MOMENTLIB: too large"], files: ["src/date.js"] }
const offer = (cwd) => {
  changeNotes(notesFile(cwd, "s1"), (n) => (decide(n, NOTE), touch(n, "src/date.js", ["parseDate"]), turnEnded(n)))
  return allOffers(cwd)[0].id
}
const cliIn = (cwd, home) => (args, marker = "") => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "journal", ...args], { cwd, encoding: "utf8", env: { ...process.env, KRIYA_HOME: home, KRIYA_AGENT_SHELL: marker } })
const page = (cwd, text) => {
  mkdirSync(join(cwd, ".kriya"), { recursive: true })
  writeFileSync(join(cwd, ".kriya/journal.md"), text)
  git(cwd, "add", "-A")
  git(cwd, "commit", "-qm", "page")
}

test("F4-04a: kept in the person's own words, marked, with the files and commit of the original; one field may stay", async () => {
  const { home, cwd } = repo()
  const cli = cliIn(cwd, home)
  const id = offer(cwd)
  const r = cli(["keep", id, "--what", "Use the built-in Date in parseDate"])
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /Kept.*reworded by you/)
  const [kept] = readJournal(cwd)
  assert.deepEqual([kept.what, kept.why, kept.reworded, kept.files], ["Use the built-in Date in parseDate", NOTE.why, true, [{ path: "src/date.js", symbols: ["parseDate"] }]])
  assert.match(kept.commit, /^[0-9a-f]{40}$/)
  assert.notEqual(kept.id, id)
  assert.deepEqual(allOffers(cwd), [])
  assert.match(cli([]).stdout, /reworded by you/)
  assert.match(journalText(cwd, [kept], [kept.id]), /reworded by the person/)
})

test("F4-04b: a secret, nothing at all or too much is refused, and nothing is kept", async () => {
  const { cwd } = repo()
  const id = offer(cwd)
  const key = `sk-${"abcd1234".repeat(5)}`
  for (const words of [{ what: `Use ${key} here` }, { why: "password: hunter2hunter2" }, { what: "   " }, { why: "x".repeat(201) }]) await assert.rejects(keepEntry(cwd, id, words), JournalError, JSON.stringify(words))
  assert.deepEqual(readJournal(cwd), [])
  assert.equal(allOffers(cwd).length, 1, "still offered")
  assert.equal((await keepEntry(cwd, id, { what: "Dates\u202e are\nbuilt-in" })).what, "Dates\\u202e are built-in")
})

test("F4-04c: the Progress tab keeps the person's words too, by the id on the page", async () => {
  const { cwd } = repo()
  const id = offer(cwd)
  const post = (body) => checkHandler({ folderOf: async () => cwd })(new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
  await assert.rejects(post({ session: "s1", keep: id, why: "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789" }), /./)
  await assert.rejects(post({ session: "s1", keep: id, what: 5 }), /./)
  assert.equal((await post({ session: "s1", keep: id, what: "Built-in Date", why: "One shape" })).kept, "Built-in Date")
  const { journal } = await handler({ folderOf: async () => cwd })(new Request("http://x/?session=s1"))
  assert.equal(journal.kept[0].reworded, true)
})

test("F4-04d: a teammate's page is read from the last commit as text, controls and direction marks shown; entries can be kept one by one, as outside content", async () => {
  const { home, cwd } = repo()
  const cli = cliIn(cwd, home)
  assert.match(cli(["open"]).stdout, /no \.kriya\/journal\.md in the last commit/)
  offer(cwd)
  await keepEntry(cwd, allOffers(cwd)[0].id)
  writePage(cwd)
  git(cwd, "add", "-A")
  git(cwd, "commit", "-qm", "page")
  // Another person's computer
  const other = freshHome()
  process.env.KRIYA_HOME = other
  const theirs = cliIn(cwd, other)
  const { entries } = await openPage(cwd)
  assert.deepEqual([entries.length, entries[0].what, entries[0].files], [1, NOTE.what, [{ path: "src/date.js", symbols: ["parseDate"] }]])
  const shown = theirs(["open"]).stdout
  assert.ok(shown.includes(entries[0].id))
  assert.deepEqual(readJournal(cwd), [], "opened, not kept")
  assert.equal(theirs(["open"], "1").status, 1, "the person's alone")
  assert.equal(theirs(["keep", entries[0].id]).status, 0)
  const [kept] = readJournal(cwd)
  assert.deepEqual([kept.what, kept.from, kept.untrusted, kept.rejected], [NOTE.what, "page", true, ["MOMENTLIB: too large"]])
  page(cwd, "# Hello\u001b[31m red\u202e\n\n## Do\u200b this\n\n- Why: because\n- About: src/date.js\n\n## Elsewhere\n\n- Why: x\n- About: ../../etc/passwd\n")
  const raw = theirs(["open"]).stdout
  assert.ok(!/[\u001b\u202e\u200b]/.test(raw), JSON.stringify(raw))
  assert.ok(raw.includes("\\u001b") && raw.includes("\\u202e") && raw.includes("\\u200b"))
  assert.deepEqual((await openPage(cwd)).entries.map((e) => e.files.map((f) => f.path)), [["src/date.js"]], "only what is about files of this project can be kept")
})

test("F4-04e: on the real DSH, a page that was only opened reaches no request; kept, it does", { timeout: 600_000 }, async () => {
  const { home, cwd } = repo()
  page(cwd, "## ZEBRAWORD in parseDate\n\n- Why: because\n- About: src/date.js (parseDate)\n")
  const cli = cliIn(cwd, home)
  const shown = cli(["open"]).stdout
  assert.match(shown, /ZEBRAWORD/)
  const run = async () =>
    JSON.stringify(
      (
        await spikeRun({
          ...{ home, dir: cwd, job: "Look at src/date.js", env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_DECISIONS: "on", KRIYA_ANCHOR: "off" } },
          chat: (body) => (!body.tools?.length ? { content: "Title" } : body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { toolCall: { name: "read", args: { file_path: join(cwd, "src/date.js") } } }),
        })
      ).chats.map((c) => c.body),
    )
  assert.doesNotMatch(await run(), /ZEBRAWORD/)
  assert.equal(cli(["keep", (await openPage(cwd)).entries[0].id]).status, 0)
  assert.match(await run(), /ZEBRAWORD/)
})
