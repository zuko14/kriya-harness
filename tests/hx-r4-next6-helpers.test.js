import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { test } from "node:test"

import { shadowDir } from "../src/checkpoints.js"
import { projectId } from "../src/daemon.js"
import { readNamed } from "../src/named.js"
import { receiptFiles } from "../src/receipts.js"
import { projectKey as releaseKey } from "../src/release.js"
import { listRules } from "../src/rules.js"
import { projectKey } from "../src/runrecord.js"
import { readScenario } from "../src/scenario.js"
import { projectRoot, safeRealpath } from "../src/skill-switches.js"
import { progressFiles } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x H4-39: one helper for the project's key and for saving a file. A key that changed would orphan the rules,
// memory, journal and records a person already has, so 3.2.0's formula is written out here and held.

const asIn320 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16)

test("H4-39a: the project's key is byte for byte 3.2.0's, wherever it is asked for", () => {
  // Pinned values: a change of the formula, even in both places at once, fails here
  assert.equal(projectKey("/Users/asha/code/shop"), "0bf5285cf793b83e")
  for (const root of ["/Users/asha/code/shop", "C:\\Users\\asha\\shop", "/home/asha/प्रोजेक्ट", "/tmp/a b"]) {
    assert.equal(projectKey(root), asIn320(root), root)
    assert.equal(releaseKey(root), asIn320(root))
    assert.equal(projectId(root), asIn320(root))
    assert.ok(shadowDir(root).endsWith(`${asIn320(root)}.git`))
    assert.ok(progressFiles(root, "s1").json.includes(asIn320(root)))
  }
  assert.ok(receiptFiles(asIn320("x"), "s1").json.includes(asIn320("x")))
})

test("H4-39b: what 3.2.0 saved for a project is still found", () => {
  const home = freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-old-")))
  const key = asIn320(projectRoot(dir))
  const put = (folder, name, value) => {
    mkdirSync(join(home, folder), { recursive: true })
    writeFileSync(join(home, folder, name), JSON.stringify(value))
  }
  put("rules", `${key}.json`, { version: 1, proposed: [], confirmed: [{ text: "Use pnpm here." }] })
  put(join("named", asIn320(process.platform === "win32" ? projectRoot(dir).replaceAll("\\", "/").toLowerCase() : projectRoot(dir))), "s1.json", { version: 1, items: [{ kind: "name", text: "advance", state: "found" }], copies: [] })
  put(join("scenarios", key), "scenario.json", { name: "Book", steps: ['see "Booked"'] })
  assert.match(JSON.stringify(listRules(dir)), /Use pnpm here\./)
  assert.equal(readNamed(projectRoot(dir), "s1").items[0].text, "advance")
  assert.equal(readScenario(dir).name, "Book")
})

const sources = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "edit" ? [] : sources(join(dir, e.name))) : e.name.endsWith(".js") && e.name !== "runner.bundle.js" ? [join(dir, e.name)] : []))

test("H4-39c: no module hashes a folder for its key, or saves by hand, beside the helpers", () => {
  const found = []
  for (const file of [...sources(join(ROOT, "src")), ...sources(join(ROOT, "plugins"))]) {
    const name = relative(ROOT, file).replaceAll("\\", "/")
    const text = readFileSync(file, "utf8")
    if (name !== "src/runrecord.js" && /update\((?:root|folder)\)\.digest\("hex"\)\.slice\(0, 16\)|sha(?:256)?\(root\)\.slice\(0, 16\)/.test(text)) found.push(`${name}: its own project key`)
    // plugins/mirror and plugins/remote are protected and keep theirs
    if (!/^plugins\/(mirror|remote)\//.test(name) && /renameSync\((?:temp|tmp|temporary)\b|renameSync\(`[^`]*\.saving`/.test(text) && name !== "src/paths.js" && name !== "src/local-skills.js") found.push(`${name}: its own save`)
  }
  assert.deepEqual(found, [])
})
