import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { snapshot } from "../src/checkpoints.js"
import { renamedIn, renames, renameText } from "../src/renames.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"

// Harness 4.x H4-36: is this only a rename? (src/renames.js).

const BEFORE = `import { getUser } from "./users.js"

// Shows one person
export async function page(id) {
  const user = await getUser(id)
  return render("profile", { user, retries: 3 })
}
`
const renamed = BEFORE.replaceAll("getUser", "findUser")

test("H4-36a: a pure rename; a changed number, string, comment, keyword or space is more", () => {
  assert.deepEqual(renamedIn("a.js", BEFORE, renamed), [["getUser", "findUser"]])
  assert.deepEqual(renamedIn("a.js", BEFORE, BEFORE), [])
  for (const [name, after] of [
    ["a changed number", renamed.replace("retries: 3", "retries: 4")],
    ["a changed string", renamed.replace('"profile"', '"account"')],
    ["a renamed string literal", renamed.replace('"./users.js"', '"./accounts.js"')],
    ["a changed comment", renamed.replace("one person", "a person")],
    ["another space", renamed.replace("const user =", "const  user =")],
    ["a keyword for a keyword", renamed.replace("const ", "let ")],
    ["a line more", `${renamed}log()\n`],
  ])
    assert.equal(renamedIn("a.js", BEFORE, after), undefined, name)
  // A name inside a string is the string's, not the code's
  assert.equal(renamedIn("a.js", 'log("getUser")\n', 'log("findUser")\n'), undefined)
  assert.equal(renamedIn("a.js", "log(`${a} getUser`)\n", "log(`${a} findUser`)\n"), undefined)
  assert.equal(renamedIn("a.py", "def f():\n    return f'{get_user}'\n", "def f():\n    return f'{find_user}'\n"), undefined)
  assert.deepEqual(renamedIn("a.py", "def get_user(i):\n    return i\n", "def find_user(i):\n    return i\n"), [["get_user", "find_user"]])
  // Unread languages and data files are never "only a rename"
  assert.equal(renamedIn("a.go", "func a() {}\n", "func b() {}\n"), undefined)
  assert.equal(renamedIn("a.json", '{"a":1}', '{"b":1}'), undefined)
})

test("H4-36b: a new name that was there, a swap or a half-done rename is more", () => {
  assert.equal(renamedIn("a.js", "a(x)\nb(x)\n", "b(x)\nb(x)\n"), undefined, "two became one")
  assert.equal(renamedIn("a.js", "a(1)\nb(2)\n", "b(1)\na(2)\n"), undefined, "swapped")
  assert.equal(renamedIn("a.js", "a(1)\na(2)\n", "c(1)\na(2)\n"), undefined, "half done")
  assert.equal(renamedIn("a.js", "a(1)\na(2)\n", "c(1)\nd(2)\n"), undefined, "one became two")
})

test("H4-36c: text a browser shows isn't a name", () => {
  const jsx = (word, call) => `export function Card({ user }) {\n  return (\n    <p title={user.id}>\n      Click user, then ${word}!\n    </p>\n  )\n}\n${call}()\n`
  assert.equal(renamedIn("a.jsx", "const a = <p>user</p>\n", "const a = <p>account</p>\n"), undefined)
  assert.equal(renamedIn("a.tsx", jsx("save", "go"), jsx("keep", "go")), undefined)
  assert.equal(renamedIn("a.jsx", "const a = <p>{n} users <b>here</b></p>\n", "const a = <p>{n} people <b>here</b></p>\n"), undefined)
  assert.deepEqual(renamedIn("a.jsx", "const a = <Row user={user} onClick={save}>{user.name}</Row>\n", "const a = <Row user={user} onClick={keep}>{user.name}</Row>\n"), [["save", "keep"]])
})

const git = (dir, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" })

test("H4-36d: over a tree: moved files are followed, one mapping holds, and the rest is named", async () => {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-rename-")))
  const put = (name, text) => writeFileSync(join(dir, name), text)
  put("a.js", BEFORE)
  put("old-name.js", "export const x = 1\nexport function getUser(id) {\n  return id + x\n}\n")
  put("b.js", "export const b = (id) => getUser(id)\n")
  put("c.js", "export const c = (id) => getUser(id) + 1\n")
  put("d.js", "export const d = load(1)\n")
  put("still.js", "export const still = 1\nexport const also = 2\n")
  git(dir, "init", "-q")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  put("a.js", renamed)
  renameSync(join(dir, "old-name.js"), join(dir, "new-name.js"))
  put("new-name.js", "export const x = 1\nexport function findUser(id) {\n  return id + x\n}\n")
  put("b.js", "export const b = (id) => findUser(id)\n")
  put("c.js", "export const c = (id) => findUser(id) + 2\n")
  // Another mapping of the same kind doesn't join the change's own
  put("d.js", "export const d = read(1)\n")
  renameSync(join(dir, "still.js"), join(dir, "kept.js"))

  const found = await renames(dir, { from: "HEAD", to: await snapshot(dir) })
  assert.deepEqual(found.only, ["a.js", "b.js", "d.js", "new-name.js"])
  assert.deepEqual(found.more, ["c.js"])
  assert.equal(found.moved, 1)
  assert.deepEqual(found.pairs, [["getUser", "findUser"], ["load", "read"]])
  assert.equal(renameText(found, { code: false }), "4 files: only getUser → findUser, load → read. 1 file has more: c.js. 1 file only moved.")

  // A second mapping for one name: the files that agree with most keep it, the other has more
  put("d.js", "export const d = load(1)\n")
  put("b.js", "export const b = (id) => seekUser(id)\n")
  const split = await renames(dir, { from: "HEAD", to: await snapshot(dir) })
  assert.deepEqual(split.more, ["b.js", "c.js"])
  assert.match(renameText(split), /^2 files: only `getUser` → `findUser`\./)
  // Nothing renamed, nothing said
  assert.equal(renameText({ only: [], more: ["c.js"], pairs: [], moved: 0, unread: 0 }), "")
})
