import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { SHORTCUTS } from "../studio/src/shortcuts.js"
import { matchTools, TOOL_GROUPS, withRecent } from "../studio/src/tools.js"
import { ROOT } from "./helpers.js"

// The Tools dock (owner's brief 2026-12-11, step 6): the search, the recent list, and that every tool the Studio
// lists can be opened and sits in a group the dock draws. No model, no Host.

const tools = [
  { id: "media", group: "bring", name: "Media", what: "Bring files in and place them in the film", words: "import upload" },
  { id: "trim", group: "bring", name: "Trim and mix", what: "Keep a stretch of a clip; a song's level and fades", words: "cut sound music" },
  { id: "graphics", group: "screen", name: "Graphics", what: "Numbers, facts and charts on screen", words: "chart stats finance" },
  { id: "export", group: "finish", name: "Export", what: "Render the film to a file", words: "render mp4" },
]
const ids = (query) => matchTools(tools, query).map((t) => t.id)

test("the dock's search: every word starts a word of the tool; a name match ranks first; nothing asked is everything", () => {
  assert.deepEqual(ids(""), ["media", "trim", "graphics", "export"])
  assert.deepEqual(ids("chart"), ["graphics"])
  assert.deepEqual(ids("Fin"), ["graphics"], "words, not only names: finance")
  assert.deepEqual(ids("film"), ["media", "export"], "the dock's order when no name matches")
  assert.deepEqual(ids("trim"), ["trim"])
  assert.deepEqual(ids("sound level"), ["trim"], "every word must match")
  assert.deepEqual(ids("export render"), ["export"])
  assert.deepEqual(ids("zebra"), [])
  assert.deepEqual(ids("mix clip"), ["trim"])
  assert.deepEqual(matchTools([{ name: "Film order", what: "x" }, { name: "Export", what: "the film" }], "film").map((t) => t.name), ["Film order", "Export"])
  assert.deepEqual(matchTools([{ name: "Export", what: "the film" }, { name: "Film order", what: "x" }], "film").map((t) => t.name), ["Film order", "Export"], "a name match ranks first")
})

test("used lately: newest first, no repeats, four at most", () => {
  assert.deepEqual(withRecent([], "media"), ["media"])
  assert.deepEqual(withRecent(["a", "b", "media"], "media"), ["media", "a", "b"])
  assert.deepEqual(withRecent(["a", "b", "c", "d"], "e"), ["e", "a", "b", "c"])
})

test("every tool the Studio lists has a group the dock draws, an icon it has, and something it opens; ⌘K is in the shortcuts", () => {
  const main = readFileSync(join(ROOT, "studio/src/main.js"), "utf8")
  const sheet = readFileSync(join(ROOT, "studio/src/sheet.js"), "utf8")
  const listed = [...main.matchAll(/\{ id: "([a-z]+)", group: "([a-z]+)", name: "[^"]+", what: "[^"]+", where: "[^"]+", icon: "([a-z]+)"[^\n]*open: /g)]
  assert.ok(listed.length >= 20, `found ${listed.length} tools`)
  const groups = new Set(TOOL_GROUPS.map(([key]) => key))
  for (const [, id, group, icon] of listed) {
    assert.ok(groups.has(group), `${id}: group ${group}`)
    assert.match(sheet, new RegExp(`\\n  ${icon}: \\[`), `${id}: icon ${icon}`)
  }
  assert.equal(new Set(listed.map((m) => m[1])).size, listed.length, "no tool twice")
  assert.ok(SHORTCUTS.some((row) => row.keys.join(" ") === "⌘/Ctrl K"))
})
