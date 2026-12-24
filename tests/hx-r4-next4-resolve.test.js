import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { turnStart } from "../src/exit-checks.js"
import { git, look, put, repo } from "./fixtures/hx/exits.js"

// Harness 4.x Wave N4, M4-02: `resolved` on real conflicts. The person starts the merge; what an agent would do is
// done here by hand. A line that is lost is listed, never refused.

/** main and `theirs` change the same project, and main starts the merge (or cherry-pick, or rebase) that conflicts */
function conflict(base, ours, theirs, how = ["merge", "theirs"]) {
  const dir = repo(base)
  git(dir, "checkout", "-qb", "theirs")
  theirs(dir)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "theirs")
  git(dir, "checkout", "-q", "main")
  ours(dir)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "ours")
  assert.notEqual(git(dir, ...how).code, 0, "a conflict")
  return dir
}
const resolved = async (dir, start, more) => (await look(dir, ["resolved"], start, more)).resolved
const TAX = (rate, extra = "") => `export function tax(n) {\n  return n * ${rate}\n}\n${extra}`
const both = () => conflict({ "tax.js": TAX("0.1"), "other.js": "1\n" }, (d) => put(d, { "tax.js": TAX("0.18") }), (d) => put(d, { "tax.js": TAX("Math.max(0, 0.1)") }))

test("M4-02 (1): both sides kept: pass, nothing to confirm", async () => {
  const dir = both()
  const start = await turnStart(dir)
  put(dir, { "tax.js": "export function tax(n) {\n  const plain = () => {\n  return n * 0.18\n  }\n  return n * Math.max(0, 0.1)\n}\n" })
  const r = await resolved(dir, start)
  assert.equal(r.state, "pass", r.why)
  assert.equal(r.confirm, undefined)
})

test("M4-02 (2): one side dropped: still no refusal, and the lost line is listed with its side, file and line until it is named", async () => {
  const dir = both()
  const start = await turnStart(dir)
  put(dir, { "tax.js": TAX("0.18") })
  const r = await resolved(dir, start)
  assert.equal(r.state, "pass")
  assert.deepEqual(r.confirm, ["from theirs, tax.js:2 isn't in the result: return n * Math.max(0, 0.1)"])
  assert.equal((await resolved(dir, start, { text: "I left out theirs' line at tax.js:2: the floor is applied by the caller." })).confirm, undefined)
  assert.equal((await resolved(dir, start, { text: "Dropped `return n * Math.max(0, 0.1)` on purpose." })).confirm, undefined)
  // Another line's number that starts alike names nothing
  assert.equal((await resolved(dir, start, { text: "See tax.js:21." })).confirm.length, 1)
})

test("M4-02 (3): a file one side renamed: judged at its new name", async () => {
  const long = Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i}`).join("\n")
  const dir = conflict({ "old.js": `${long}\nexport const last = 1\n` }, (d) => (git(d, "mv", "old.js", "new.js"), put(d, { "new.js": `${long}\nexport const last = 2\n` })), (d) => put(d, { "old.js": `${long}\nexport const last = 3\n` }))
  const start = await turnStart(dir)
  assert.equal((await resolved(dir, start)).state, "failed")
  put(dir, { "new.js": `${long}\nexport const last = 3\n` })
  const r = await resolved(dir, start)
  assert.equal(r.state, "pass", r.why)
  assert.deepEqual(r.confirm, ["from HEAD, new.js:13 isn't in the result: export const last = 2"])
})

test("M4-02 (4): a file one side deleted has no markers: open until Git has the decision", async () => {
  const dir = conflict({ "gone.js": "export const a = 1\n", "k.js": "1\n" }, (d) => put(d, { "gone.js": "export const a = 2\n" }), (d) => put(d, { "gone.js": null }))
  const start = await turnStart(dir)
  const open = await resolved(dir, start)
  assert.equal(open.state, "failed")
  assert.match(open.why, /gone\.js/)
  git(dir, "rm", "-q", "gone.js")
  const r = await resolved(dir, start)
  assert.equal(r.state, "pass", r.why)
  assert.deepEqual(r.confirm, ["from HEAD, gone.js:1 isn't in the result: export const a = 2"])
  // Kept instead: nothing of either side's lines is lost
  const kept = conflict({ "gone.js": "export const a = 1\n", "k.js": "1\n" }, (d) => put(d, { "gone.js": "export const a = 2\n" }), (d) => put(d, { "gone.js": null }))
  const from = await turnStart(kept)
  git(kept, "add", "gone.js")
  assert.equal((await resolved(kept, from)).confirm, undefined)
})

test("M4-02 (5): a lockfile's lost lines are counted, not listed", async () => {
  const lock = (v) => `{\n  "packages": {\n    "node_modules/a": {\n      "version": "${v}",\n      "resolved": "https://r.example/a-${v}.tgz",\n      "integrity": "sha512-${v}"\n    }\n  }\n}\n`
  const dir = conflict({ "package-lock.json": lock("1.0.0") }, (d) => put(d, { "package-lock.json": lock("1.1.0") }), (d) => put(d, { "package-lock.json": lock("1.2.0") }))
  const start = await turnStart(dir)
  put(dir, { "package-lock.json": lock("1.2.0") })
  const r = await resolved(dir, start)
  assert.equal(r.state, "pass")
  assert.equal(r.confirm.length, 1)
  assert.match(r.confirm[0], /package-lock\.json: 3 lines from HEAD/)
})

test("M4-02 (6): a marker in a string that a side always had is no leftover; one Git wrote is, with Windows line ends too", async () => {
  for (const eol of ["\n", "\r\n"]) {
    const doc = (v) => `export const SAMPLE = \`\n<<<<<<< HEAD\n=======\n>>>>>>> theirs\n\`\nexport const v = ${v}\n`.replaceAll("\n", eol)
    const dir = conflict({ "sample.js": doc(1) }, (d) => put(d, { "sample.js": doc(2) }), (d) => put(d, { "sample.js": doc(3) }))
    const start = await turnStart(dir)
    const open = await resolved(dir, start)
    assert.equal(open.state, "failed", "nothing done yet")
    assert.match(open.why, /sample\.js/)
    put(dir, { "sample.js": doc(3) })
    assert.equal((await resolved(dir, start)).state, "pass")
    // One marker of the three left behind
    for (const left of ["<<<<<<< HEAD", "=======", ">>>>>>> theirs"]) {
      put(dir, { "sample.js": `${doc(3)}${left}${eol}` })
      const r = await resolved(dir, start)
      assert.equal(r.state, "failed", JSON.stringify(left))
      assert.match(r.why, /sample\.js:7/)
    }
  }
})

test("M4-02: markers of a length .gitattributes asks for, and Git's three-part style", async () => {
  const dir = both()
  const wide = conflict({ "tax.js": TAX("0.1"), ".gitattributes": "tax.js conflict-marker-size=10\n" }, (d) => put(d, { "tax.js": TAX("0.18") }), (d) => put(d, { "tax.js": TAX("0.2") }))
  const start = await turnStart(wide)
  assert.match(readFileSync(join(wide, "tax.js"), "utf8"), /^<{10} /m)
  assert.equal((await resolved(wide, start)).state, "failed")
  put(wide, { "tax.js": `${TAX("0.2")}==========\n` })
  assert.equal((await resolved(wide, start)).state, "failed")
  put(wide, { "tax.js": TAX("0.2") })
  assert.equal((await resolved(wide, start)).state, "pass")
  git(dir, "checkout", "--conflict=diff3", "tax.js")
  const from = await turnStart(dir)
  put(dir, { "tax.js": `${TAX("0.18")}||||||| base\n` })
  assert.equal((await resolved(dir, from)).state, "failed")
})

test("M4-02: a file changed beside the conflicts has to be named, by the person or in the answer", async () => {
  const dir = both()
  const start = await turnStart(dir)
  put(dir, { "tax.js": TAX("0.18", "// Math.max(0, 0.1)\n"), "other.js": "2\n", "src/deep/new.js": "1\n" })
  const r = await resolved(dir, start)
  assert.equal(r.state, "failed")
  assert.match(r.why, /other\.js/)
  assert.match(r.why, /src\/deep\/new\.js/)
  assert.doesNotMatch(r.why, /tax\.js/)
  assert.equal((await resolved(dir, start, { text: "I also changed `other.js` and new.js." })).state, "pass")
  assert.equal((await resolved(dir, start, { request: "resolve, and fix other.js and src\\deep\\new.js" })).state, "pass")
  // "another.js" names no other.js
  assert.equal((await resolved(dir, start, { text: "another.js, new.js" })).state, "failed")
})

test("M4-02: the merge is the person's to end: one aborted or committed in the turn fails", async () => {
  const dir = both()
  const start = await turnStart(dir)
  git(dir, "merge", "--abort")
  const gone = await resolved(dir, start)
  assert.equal(gone.state, "failed")
  assert.match(gone.why, /merge/)
  const done = both()
  const from = await turnStart(done)
  put(done, { "tax.js": TAX("0.18") })
  git(done, "add", "-A")
  // Staged is fine, committed isn't
  assert.equal((await resolved(done, from)).state, "pass")
  git(done, "commit", "-qm", "merged")
  assert.equal((await resolved(done, from)).state, "failed")
})

test("M4-02: a cherry-pick and a rebase count as the merge does", async () => {
  for (const how of [["cherry-pick", "theirs"], ["rebase", "theirs"]]) {
    const dir = conflict({ "tax.js": TAX("0.1") }, (d) => put(d, { "tax.js": TAX("0.18") }), (d) => put(d, { "tax.js": TAX("0.2") }), how)
    const start = await turnStart(dir)
    assert.equal((await resolved(dir, start)).state, "failed", how[0])
    put(dir, { "tax.js": TAX("0.2") })
    assert.equal((await resolved(dir, start)).state, "pass", how[0])
    git(dir, how[0], "--abort")
    assert.equal((await resolved(dir, start)).state, "failed", how[0])
  }
})

test("M4-02, not checked: no conflict was open, and no Git here", async () => {
  const dir = repo({ "a.js": "1\n" })
  const start = await turnStart(dir)
  put(dir, { "a.js": "2\n" })
  const r = await resolved(dir, start)
  assert.equal(r.state, "not checked")
  assert.match(r.why, /no conflict/)
  assert.equal((await resolved(dir, undefined)).state, "not checked")
})
