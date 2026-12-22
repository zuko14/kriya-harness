import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { webTools } from "../plugins/web-browse/index.js"
import { writeTool } from "../plugins/github-write/index.js"
import { selectCartridge } from "../src/cartridges.js"
import { classify, gateOpen, INTENT_SKILLS, MAX_INLINE_BODY, MODE_SKILLS, pickSkills, SKILL_PHRASES } from "../src/intent.js"
import { LEAN_TOOLS, smartDeny } from "../src/lean.js"
import { presetRows } from "../src/presets.js"

// 3.1.x hardening Wave 5: token efficiency (smart lean), preset default scoping, skill and cartridge routing.
// Fakes and shipped files only: no model, no network, no ~/.kriya.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const json = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"))
const SKILLS = json("kriya-skills/index.json").items
const CARTRIDGES = json("cartridges/index.json").items
const catalog = SKILLS.map((s) => ({ name: s.id, description: s.description }))
const carts = CARTRIDGES.map((c) => ({ id: c.id, description: c.description, cartridge: c.cartridge }))

/** Runs fn with KRIYA_MODES3 set (or removed) and restores it */
function withModes3(value, fn) {
  const before = process.env.KRIYA_MODES3
  if (value === undefined) delete process.env.KRIYA_MODES3
  else process.env.KRIYA_MODES3 = value
  try {
    return fn()
  } finally {
    if (before === undefined) delete process.env.KRIYA_MODES3
    else process.env.KRIYA_MODES3 = before
  }
}

test("W5-01: a plain coding message hides web_browse_* and gh_pr_write; their own words bring them back", () => {
  const tools = [...webTools({}), writeTool({})]
  const names = tools.map((t) => t.name)
  assert.equal(names.length, 7)
  const coding = "fix the failing parser test in src/parse.js"
  assert.deepEqual(smartDeny([...names, "read", "edit", "render_widget"], coding).sort(), [...names].sort())
  assert.deepEqual(smartDeny(names, "open https://example.com/docs and read the pricing page"), ["gh_pr_write"])
  for (const said of ["review PR 12 and post a comment", "open a draft pull request from my branch", "post it to GitHub", "push and merge"]) {
    assert.deepEqual(smartDeny(names, said).filter((n) => n === "gh_pr_write"), [], said)
  }
  // render_widget stays: one small schema the chat itself uses
  assert.deepEqual(smartDeny(["render_widget"], coding), [])
  // Hidden for a message, never removed: LEAN_TOOLS keeps every 3.1 tool (HXR-73)
  for (const n of [...names, "render_widget"]) assert.ok(LEAN_TOOLS.includes(n), n)
  // What a plain coding turn no longer sends (as defined; the model sees about this many characters)
  const chars = tools.reduce((n, t) => n + JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length, 0)
  assert.ok(chars > 3000, `saved ${chars} characters`)
})

test("W5-02: the preset registry defaults to kriya-standard only in Kriya's own profile", () => {
  const rows = presetRows()
  assert.match(rows, /default: !!js "process\.env\.KRIYA_PRESETS === 'on' && ctx\.get\('profileContext'\)\?\.name === 'kriya' \? 'kriya-standard' : 'standard'"/)
  // Same guard as the preset row itself, so a profile never defaults to a preset it has disabled
  assert.match(rows, /preset-kriya-standard\n {6}disabled: !!js process\.env\.KRIYA_PRESETS !== 'on' \|\| ctx\.get\('profileContext'\)\?\.name !== 'kriya'/)
})

const CASES = [
  ["gateOpen browser-test, 'build a CLI suite'", () => gateOpen("kriya-browser-test", "build a cli suite"), true, false],
  ["gateOpen browser-test, 'format CSV platform'", () => gateOpen("kriya-browser-test", "format csv platform"), true, false],
  ["pickSkills 'the sidebar looks off'", () => pickSkills("the sidebar looks off", catalog).includes("kriya-visual"), false, true],
  ["selectCartridge 'Add design tokens to theme'", () => selectCartridge({ title: "Add design tokens to theme", doneWhen: "", files: [] }, carts)?.id, "kriya-role-security", "kriya-role-designer"],
  ["selectCartridge 'Refactor author lookup' is not security", () => selectCartridge({ title: "Refactor author lookup", doneWhen: "", files: [] }, carts)?.id === "kriya-role-security", true, false],
  ["classify 'Fix author name formatting'", () => classify("Fix author name formatting").map((i) => i.id).join(","), "fix,web", "fix"],
]

test("W5-03: with modes3 the six verified routing failures are fixed", () => {
  withModes3("on", () => {
    for (const [name, run, , fixed] of CASES) assert.deepEqual(run(), fixed, name)
  })
})

test("W5-04: with modes3 off the six answers are 2.6.0's (HXT-REG-02)", () => {
  withModes3(undefined, () => {
    for (const [name, run, old] of CASES) assert.deepEqual(run(), old, name)
  })
})

test("W5-05: tuned words keep their real forms and drop the false ones", () => {
  const ids = (text) => classify(text, true).map((i) => i.id)
  assert.deepEqual(ids("authentication is broken"), ["fix", "security"])
  assert.deepEqual(ids("rotate the api tokens"), ["security"])
  assert.deepEqual(ids("Fix XSS vulnerability in the form"), ["security", "fix"])
  assert.deepEqual(ids("I committed it to the branch, now rebasing"), ["git"])
  assert.deepEqual(ids("simplified the module"), ["refactor"])
  assert.deepEqual(ids("take a screenshot of the page"), ["web"])
  assert.deepEqual(ids("the build failed with an exception"), ["fix", "build"])
  assert.deepEqual(ids("a different approach"), [], "diff is not different")
  assert.deepEqual(ids("a specific case"), [], "spec is not specific")
  // Gates: whole keywords and plurals still open
  assert.equal(gateOpen("kriya-browser-test", "the buttons on the settings page", true), true)
  assert.equal(gateOpen("kriya-edit-color", "a solution", true), false, "lut is not solution")
})

test("W5-06: every skill the router names exists; non-editing bodies stay inlineable; hashes match", () => {
  const ids = new Set(SKILLS.map((s) => s.id))
  for (const n of [...Object.values(MODE_SKILLS).flat(), ...Object.values(INTENT_SKILLS), ...Object.keys(SKILL_PHRASES)]) assert.ok(ids.has(n), n)
  const plain = SKILLS.filter((s) => !s.editing)
  assert.equal(plain.length, 13)
  for (const s of plain) assert.ok(s.body.length <= MAX_INLINE_BODY, `${s.id}: ${s.body.length}`)
  for (const s of [...SKILLS, ...CARTRIDGES]) assert.equal(createHash("sha256").update(s.body).digest("hex"), s.sha256, s.id)
})

test("W5-07: no skill or cartridge names a tool or skill that doesn't exist", () => {
  const source = [
    ...readdirSync(join(ROOT, "src")).filter((f) => f.endsWith(".js")).map((f) => join("src", f)),
    ...readdirSync(join(ROOT, "plugins")).filter((d) => d !== "edit").flatMap((d) => readdirSync(join(ROOT, "plugins", d)).filter((f) => f.endsWith(".js")).map((f) => join("plugins", d, f))),
  ]
    .map((f) => readFileSync(join(ROOT, f), "utf8"))
    .join("\n")
  const ids = new Set(SKILLS.map((s) => s.id))
  const TOOL = /\b(?:kriya_[a-z_]+|code_(?:outline|impact)|browser_[a-z_]+|web_(?:browse_[a-z_]+|search|fetch)|repo_[a-z_]+|rea_(?:tools|call)|todo_write|read_image|gh_pr_write|render_widget)\b/g
  for (const item of [...SKILLS, ...CARTRIDGES]) {
    for (const tool of new Set(item.body.match(TOOL) ?? [])) assert.ok(source.includes(`"${tool}"`), `${item.id}: ${tool}`)
    for (const skill of new Set(item.body.match(/\bkriya-(?!role-)[a-z0-9-]+\b/g) ?? [])) assert.ok(ids.has(skill), `${item.id}: ${skill}`)
  }
})

// Raised from 47,751 by Session 1B (2026-12-22), which the owner asked to deepen all sixteen playbooks. A builder gets
// one cartridge per step, so a step's prompt grew by about 1,400 characters; the total is pinned again at the new size
test("W5-08: the sixteen cartridges stay within their 2026-12-22 size", () => {
  assert.equal(CARTRIDGES.length, 16)
  const total = CARTRIDGES.reduce((n, c) => n + c.body.length, 0)
  assert.ok(total <= 69881, `cartridge bodies: ${total} characters`)
  for (const c of CARTRIDGES) assert.ok(c.body.length <= c.cartridge.maxPromptChars, c.id)
})
