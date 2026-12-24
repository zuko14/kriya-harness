import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { checkpoint } from "../src/checkpoints.js"
import { namedCheck, namedFile, namedNotice, namedStats, namedStatsText, noteNamed, strikeNamed } from "../src/named.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x F4-09: what became of each named-item finding, counted on this computer. Counting only.

const ASKED = "Add `parseRange(text)`, `formatRange(range)` and `joinRanges(a, b)` in src/range.js"

function project() {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-stats-")))
  const put = (name, text) => (mkdirSync(dirname(join(dir, name)), { recursive: true }), writeFileSync(join(dir, name), text))
  put("package.json", '{"name":"t"}\n')
  for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "start"]]) execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir })
  return { dir, put, at: async () => (await checkpoint(dir, "s1", "x")).tree }
}

test("F4-09: repaired, struck and left are counted apart, a struck item that was no finding isn't, and nothing is gated", async () => {
  freshHome()
  const { dir, put, at } = project()
  assert.match(namedStatsText(namedStats(dir)), /No named-item finding/)
  noteNamed(dir, "s1", [ASKED])
  const from = await at()
  put("src/range.js", "export const nothing = 1\n")
  const found = await namedCheck({ cwd: dir, sessionId: "s1", from, to: await at() })
  assert.equal(found.length, 3)
  assert.deepEqual(namedStats(dir), { repaired: 0, struck: 0, left: 3, sessions: 1, unread: 0 })
  // What the agent reads is what it read before: the counting adds nothing to it
  assert.doesNotMatch(namedNotice(found), /repaired|struck|left/)

  // One repaired by the agent, one struck by the person, one left
  put("src/range.js", "export function parseRange(text) {\n  return text\n}\n")
  await namedCheck({ cwd: dir, sessionId: "s1", from, to: await at() })
  strikeNamed(dir, "s1", "formatRange(range)")
  // A later message keeps the list and the counts
  noteNamed(dir, "s1", [ASKED, "carry on"])
  await namedCheck({ cwd: dir, sessionId: "s1", from, to: await at() })
  assert.deepEqual(namedStats(dir), { repaired: 1, struck: 1, left: 1, sessions: 1, unread: 0 })

  // A second session: an item struck before it was ever a finding counts as nothing
  noteNamed(dir, "s2", ["Add `clampRange(range)`"])
  strikeNamed(dir, "s2", "clampRange(range)")
  assert.deepEqual(namedStats(dir), { repaired: 1, struck: 1, left: 1, sessions: 1, unread: 0 })

  // A damaged file is said, never counted as none
  writeFileSync(namedFile(dir, "s3"), "{")
  assert.equal(namedStats(dir).unread, 1)
  const said = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "verify", "named", "--stats"], { cwd: dir, encoding: "utf8" })
  assert.equal(said.status, 0, said.stderr)
  assert.match(said.stdout, /findings in this project: 3, in 1 session\.[^]*repaired +1[^]*struck +1[^]*left +1 [^]*doesn't say the finding was wrong[^]*1 session file couldn't be read/)
})
