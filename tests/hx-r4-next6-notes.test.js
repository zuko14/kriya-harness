import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { notesText, releaseNotes, UNCHECKED } from "../src/release-notes.js"
import { safeRealpath } from "../src/skill-switches.js"
import { confirmCheck, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x H4-37: release notes from what was proved (src/release-notes.js). The check runs are Kriya's own
// (verifyStep), so what is matched here is the fingerprint a session really records.

test("H4-37: a label only where a check ran on exactly that commit: plain, staged, squash, merge, revert, unchecked", async () => {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-notes-")))
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" }).trim()
  const put = (name, text) => writeFileSync(join(dir, name), text)
  const commit = (message) => (git("add", "-A"), git("commit", "-qm", message), git("rev-parse", "--short=7", "HEAD"))
  let n = 0
  let exitCode = 0
  const check = () => verifyStep({ cwd: dir, sessionId: `s${++n}`, step: "the change", run: async () => ({ exitCode, timedOut: false, output: "" }) })

  git("init", "-q", "-b", "main")
  put("a.js", "export const a = 1\n")
  put("gone.js", "export const gone = 1\n")
  commit("chore: start")
  git("tag", "v1")
  confirmCheck(dir, "node --test")

  put("a.js", "export const a = 2\n")
  put("new.js", "export const fresh = 1\n")
  execFileSync("git", ["rm", "-q", "gone.js"], { cwd: dir })
  git("reset", "-q")
  await check()
  const plain = commit("feat: two is better")

  put("a.js", "export const a = 3\n")
  git("add", "-A")
  await check()
  const staged = commit("fix(api): three")

  // Checked, then changed again before the commit: what was committed was never checked
  put("a.js", "export const a = 4\n")
  await check()
  put("a.js", "export const a = 5\n")
  const after = commit("docs: five\u001b[31m")

  put("a.js", "export const a = 6\n")
  exitCode = 1
  await check()
  exitCode = 0
  const failed = commit("fix: six")

  git("checkout", "-qb", "topic")
  put("one.js", "export const one = 1\n")
  const first = commit("feat: the first part")
  put("two.js", "export const two = 2\n")
  await check()
  const tip = commit("test: the second part")
  git("checkout", "-q", "main")
  git("merge", "-q", "--no-ff", "-m", "Merge pull request #7 from topic", "topic")

  git("checkout", "-qb", "squashed")
  put("three.js", "export const three = 3\n")
  await check()
  commit("work in progress")
  git("checkout", "-q", "main")
  git("merge", "-q", "--squash", "squashed")
  git("commit", "-qm", "feat!: squashed into one (#9)")
  const squash = git("rev-parse", "--short=7", "HEAD")

  git("revert", "--no-edit", "HEAD~2")
  const reverting = git("rev-parse", "--short=7", "HEAD")
  put("loose.js", "export const loose = 1\n")
  const unchecked = commit("loose end")

  const notes = await releaseNotes(dir, { since: "v1" })
  const says = Object.fromEntries(notes.entries.map((e) => [e.sha.slice(0, 7), e.says]))
  assert.equal(says[plain], "verified", "changed, new and deleted files, checked before the commit")
  assert.equal(says[staged], "verified")
  assert.equal(says[after], UNCHECKED)
  assert.equal(says[failed], "Kriya's check failed")
  assert.equal(says[tip], "verified")
  assert.match(says[first], /^verified, on merge [0-9a-f]{7}$/, "the merge holds it and its branch's tip was checked")
  assert.equal(says[squash], "verified", "a squash onto the commit the check ran over")
  assert.equal(says[unchecked], UNCHECKED)
  assert.equal(says[reverting], UNCHECKED)

  const text = notesText(notes)
  assert.match(text, new RegExp(`## Features\\n\\n- squashed into one \\(#9\\) · ${squash}[^]*- the first part \\(#7\\) · ${first} · verified, on merge`))
  assert.match(text, new RegExp(`## Fixes\\n\\n- six · ${failed}[^\\n]*\\n- api: three · ${staged} · verified`))
  assert.match(text, /## Breaking changes\n\n- squashed into one \(#9\)/)
  assert.match(text, /## Reverted\n\n- Revert /)
  assert.match(text, new RegExp(`- six · ${failed} · Kriya's check failed · reverted by ${reverting}`))
  assert.doesNotMatch(text, /\u001b/)
  await assert.rejects(releaseNotes(dir, { since: "v9" }), /there's no v9/)
  await assert.rejects(releaseNotes(dir, { since: "--all" }), /--since/)

  // The command: printed, or into a new file and never over one
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "notes", "--since", "v1", ...args], { cwd: dir, encoding: "utf8" })
  assert.match(run().stdout, /# Changes since v1/)
  const before = git("rev-parse", "HEAD")
  assert.equal(run("--write").status, 0)
  const file = join(dir, "release-notes-since-v1.md")
  assert.match(readFileSync(file, "utf8"), /# Changes since v1/)
  writeFileSync(file, "mine\n")
  const again = run("--write")
  assert.equal(again.status, 1)
  assert.equal(readFileSync(file, "utf8"), "mine\n")
  assert.equal(git("rev-parse", "HEAD"), before)
})
