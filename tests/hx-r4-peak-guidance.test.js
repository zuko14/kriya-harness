import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { ROOT_CAUSE } from "../src/cartridges.js"
import { personsOnly } from "../src/release.js"
import { noteEditing, editingSkills, offFor } from "../src/skill-switches.js"
import { craft } from "../src/video-session.js"
import { folder } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Peak Alignment, H4-44 and H4-45: what the role cartridges and Kriya's own skills tell an agent, held to
// what 4.x really has. Sizes, hashes and tool names are W5-06 to W5-08's.

const read = (...path) => JSON.parse(readFileSync(join(ROOT, ...path), "utf8")).items
const CARTRIDGES = read("cartridges", "index.json")
const SKILLS = read("kriya-skills", "index.json")
// H4-21: DSH shows 160 characters of a skill's description, the last three of them "..."
const SHOWN = 157

// The words a person or a model would reach for the skill by; each has to be in the part of the description that is shown
const TRIGGERS = {
  "kriya-brainstorm": ["before building", "isn't fully specified", "goal"],
  "kriya-browser-test": ["web app", "browser", "browser_console"],
  "kriya-debug": ["fails", "test", "build", "crash", "wrong output"],
  "kriya-git": ["committing", "branching", "uncommitted", "Conventional Commit"],
  "kriya-lean": ["every coding task", "least new code", "reuse"],
  "kriya-migrate": ["database schema", "stored data", "integration", "deployment"],
  "kriya-plan": ["several parts", "kriya_plan", "steps"],
  "kriya-research": ["comparing", "investigating", "report", "sources"],
  "kriya-review": ["pull request", "review", "diff", "security"],
  "kriya-security": ["authentication", "secrets", "shell commands", "database queries"],
  "kriya-tdd": ["adding behaviour", "fixing a bug", "failing test"],
  "kriya-verify": ["done", "fixed", "passing", "kriya_verify"],
  "kriya-visual": ["page", "screen", "chart", "3D scene", "look"],
  "kriya-edit-3d": ["video", "3D", "logo"],
  "kriya-edit-ad": ["ad", "promo"],
  "kriya-edit-captions": ["captions", "subtitles"],
  "kriya-edit-code": ["video", "code", "explainers", "Manim", "Motion Canvas", "HTML"],
  "kriya-edit-color": ["grading", "video", "colour"],
  "kriya-edit-core": ["video edited", "Editing Studio"],
  "kriya-edit-data": ["video", "charts", "numbers"],
  "kriya-edit-handoff": ["Premiere", "Final Cut", "DaVinci Resolve"],
  "kriya-edit-longform": ["long video", "chapters"],
  "kriya-edit-montage": ["montage", "travel video", "music video"],
  "kriya-edit-motion": ["titles", "lower thirds", "animated text", "video"],
  "kriya-edit-podcast": ["podcast", "interview", "cameras"],
  "kriya-edit-reference": ["video they like", "similar"],
  "kriya-edit-review": ["reviewing a cut", "notes"],
  "kriya-edit-shorts": ["short", "long recording", "vertical"],
  "kriya-edit-sound": ["sound", "voice", "music"],
  "kriya-edit-story": ["video", "hook"],
  "kriya-edit-talking-head": ["talking-to-camera", "reel"],
  "kriya-edit-tutorial": ["screen recording", "tutorial"],
}

test("PEAK-01: every skill's trigger words sit in the part of its description a catalog shows (H4-21)", () => {
  assert.deepEqual(Object.keys(TRIGGERS).sort(), SKILLS.map((s) => s.id).sort(), "a new skill names its words here")
  for (const s of SKILLS) {
    const shown = s.description.slice(0, SHOWN)
    assert.match(shown, /^Use /, s.id)
    for (const word of TRIGGERS[s.id]) assert.ok(shown.includes(word), `${s.id}: "${word}" is not in "${shown}"`)
  }
})

test("PEAK-02: no guidance tells an agent to run what is the person's alone, or names a library Kriya may not ship", () => {
  const PERSONS_CLI = /`kriya (?:undo --data|verify (?:use|clear|expectations)|gates use|stack use|skills (?:on|off)|memory confirm|hooks trust|release use|link add|pack accept|change start|campaign|jobs start)[^`]*`/g
  for (const item of [...CARTRIDGES, ...SKILLS]) {
    assert.doesNotMatch(item.body, /\b(?:remotion|gsap|greensock)\b/i, item.id)
    // kriya_bisect answers only the session the person is in: a step's builder can't use it
    if (item.id.startsWith("kriya-role-")) assert.doesNotMatch(item.body, /kriya_bisect/, item.id)
    for (const [i, line] of item.body.split("\n").entries()) {
      const persons = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((c) => personsOnly(c)).concat(line.match(PERSONS_CLI) ?? [])
      if (persons.length) assert.match(line, /\bperson\b|\bpeople\b/, `${item.id}, line ${i + 1}: ${persons.join(", ")} without saying whose it is`)
    }
  }
})

test("PEAK-03: the roles that meet a 4.x fact name it, and the shared protocol has the rest once", () => {
  const body = (role) => CARTRIDGES.find((c) => c.id === `kriya-role-${role}`).body
  for (const [role, said] of [["backend", /`kriya breaks`/], ["fullstack", /`kriya breaks`/], ["data", /`kriya breaks`/], ["devops", /`kriya ci`/], ["qa", /`mutants`/], ["sdet", /Both answers on the same files/], ["systems", /passes and fails on the same files/], ["game", /on the same files/], ["database", /saves local data/], ["data", /saves local data/], ["security", /`gh secret set` is refused here/], ["mobile", /`\*Test\.kt`/], ["designer", /exactly as written/], ["frontend", /reuse the helper/]]) assert.match(body(role), said, role)
  const shared = ROOT_CAUSE.join("\n")
  for (const said of [/flaky, so say so and leave working code alone/, /the person approves that change/, /don't try it another way/, /never a whole large file or log/, /keep names you were given exactly/]) assert.match(shared, said)
  // It goes with every builder that has a cartridge: a few lines, not a second playbook
  assert.ok(shared.length <= 1700, String(shared.length))
  const skill = (id) => SKILLS.find((s) => s.id === id).body
  for (const [id, said] of [["kriya-debug", /"rerun alone"/], ["kriya-debug", /`kriya_bisect`, if you have it/], ["kriya-verify", /the person approves that change/], ["kriya-tdd", /the person approves that change/], ["kriya-plan", /every name the person gave/], ["kriya-review", /`kriya look`/], ["kriya-review", /`kriya breaks`/], ["kriya-git", /`kriya ci`/], ["kriya-git", /don't reword it/], ["kriya-lean", /no `cat` of a large file/]]) assert.match(skill(id), said, id)
})

test("PEAK-04: video as code reaches a Video session as a guide, stays out of other projects, and asking for it by name opens the skills", () => {
  freshHome()
  const guide = craft().get("code")
  for (const said of [/Motion Canvas/, /Manim/, /Web Animations API/, /whisper-cli/, /contact sheet/, /`read_image`/, /outside the Editing Studio/, /ask before installing/]) assert.match(guide.body, said)
  assert.equal(SKILLS.find((s) => s.id === "kriya-edit-code").license, "MIT")
  assert.match(readFileSync(join(ROOT, "kriya-skills", "NOTICES.md"), "utf8"), /`kriya-edit-code`[\s\S]*Motion Canvas \(MIT\), Manim Community \(MIT\), OpenAI Whisper \(MIT\), whisper\.cpp\s+\(MIT\)/)
  const on = { KRIYA_CONTEXT_ENGINE: "on", KRIYA_EDIT: "on" }
  const dir = folder()
  assert.ok(editingSkills().includes("kriya-edit-code") && offFor(dir, on).has("kriya-edit-code"))
  noteEditing(dir, "Refactor the canvas helper and its motion")
  assert.ok(offFor(dir, on).has("kriya-edit-code"), "a word that only looks like it doesn't")
  noteEditing(dir, "Explain Fourier series with Manim")
  assert.equal(offFor(dir, on).size, 0)
})

test("PEAK-05: nothing in the Editing Studio reads the video-as-code guide", () => {
  const files = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && e.name.endsWith(".js")).map((e) => join(e.parentPath, e.name))
  for (const file of [...files("src/edit"), ...files("plugins/edit")]) assert.doesNotMatch(readFileSync(file, "utf8"), /kriya-edit-code/, file)
})

test("PEAK-06: the generated cartridge file is the one that was synced: any edit by hand, a description's too, no longer matches SOURCE.md", () => {
  // Git may write CRLF on Windows; the hash is of the file as it is kept
  const text = readFileSync(join(ROOT, "cartridges", "index.json"), "utf8").replaceAll("\r\n", "\n")
  const [, kept] = /sha256 of index\.json \| `([0-9a-f]{64})`/.exec(readFileSync(join(ROOT, "cartridges", "SOURCE.md"), "utf8"))
  assert.equal(createHash("sha256").update(text).digest("hex"), kept, "run node scripts/sync-cartridges.js <Kriya repository>, then write its hash in SOURCE.md")
})
