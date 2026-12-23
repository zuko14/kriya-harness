import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { projectGuard, storeGuard } from "../plugins/keyguard/index.js"
import { createLedger, destinationOf, dropSent, readSent, sentText } from "../src/egress.js"
import { addNever, NEVER_NOTE, neverGuard, neverSource, NOT_SENT, readNever, removeNever, wallAround } from "../src/never-send.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-07, "What left this computer": which project files went to which model or connector (names and
// hashes), and a list of paths whose content never goes. Every value here is made up.

const git = (dir, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" })
const put = (dir, files) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
}
const project = (files) => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-sent-")))
  put(dir, files)
  return dir
}
const sha = (text) => createHash("sha256").update(text).digest("hex")
const user = (text) => ({ role: "user", content: [{ type: "text", text }] })
const call = (id, name, args) => ({ role: "assistant", content: [{ type: "tool-call", id, name, arguments: JSON.stringify(args) }] })
const answer = (id, text, isError = false) => ({ role: "tool", toolCallId: id, isError, content: [{ type: "text", text }] })

const A = "export function alphaThing(input) {\n  return input + 1\n}\n"
const B = "export const betaTable = { first: 1, second: 2 }\n"
const TINY = "7\n"

function setup(files = { "src/a.js": A, "src/b.js": B, "tiny.txt": TINY, "unused.js": "export const neverMentioned = true\n" }) {
  const home = freshHome()
  const dir = project(files)
  const headers = { s1: { cwd: dir }, child: { cwd: dir, parentSession: "s1", origin: "subagent" } }
  const env = { KRIYA_OWN_MODELS: JSON.stringify([{ id: "own-1", name: "OpenRouter · big-model" }]), KRIYA_ORCHESTRA_HEAD: "own-1", KRIYA_ORCHESTRA_PICK: "orchestra" }
  const ledger = createLedger({ home, env, headerOf: (id) => headers[id], now: () => new Date("2026-12-23T10:00:00Z") })
  const sent = () => readSent("s1", home).sent.map((e) => `${e.to} < ${e.path}`)
  return { home, dir, ledger, sent }
}

test("H4-07a: a file's text in a request is recorded by name and hash, never its content; a file that wasn't sent isn't named", () => {
  const { home, ledger, sent } = setup()
  ledger.request({ sessionId: "s1", model: "own-1", messages: [user("Fix it"), call("c1", "read", { file_path: "src/a.js" }), answer("c1", "1: export function alphaThing(input) {\n2:   return input + 1\n3: }")] })
  assert.deepEqual(sent(), ["OpenRouter · big-model < src/a.js"])
  const [entry] = readSent("s1", home).sent
  assert.deepEqual(entry, { to: "OpenRouter · big-model", path: "src/a.js", sha256: sha(A), how: "text", at: "2026-12-23T10:00:00.000Z" })
  const raw = readFileSync(join(home, "egress", "s1.json"), "utf8")
  assert.doesNotMatch(raw, /alphaThing|return input|Fix it/)
  assert.doesNotMatch(sentText(readSent("s1", home)), /alphaThing|unused/)
})

test("H4-07b: text is recognised without a name too: one line of a search, a system prompt, a tool's JSON, a helper's request", () => {
  const search = setup()
  search.ledger.request({ sessionId: "s1", model: "balanced", messages: [answer("x", "Found 1 match\n\nLine 1: export const betaTable = { first: 1, second: 2 }")] })
  assert.deepEqual(search.sent(), ["Kriya < src/b.js"])

  const system = setup()
  system.ledger.request({ sessionId: "s1", model: "balanced", system: `Rules\n${A}`, messages: [] })
  assert.deepEqual(system.sent(), ["Kriya < src/a.js"])

  const json = setup({ "q.txt": 'say "hello there" to the\tperson who is waiting outside\n' })
  json.ledger.request({ sessionId: "s1", model: "balanced", messages: [answer("x", JSON.stringify({ out: 'say "hello there" to the\tperson who is waiting outside' }))] })
  assert.deepEqual(json.sent(), ["Kriya < q.txt"])

  const helper = setup()
  helper.ledger.request({ sessionId: "child", model: "own-1", messages: [user(B)] })
  assert.deepEqual(helper.sent(), ["OpenRouter · big-model < src/b.js"], "a helper's request is in the record of the session it works for")
})

test("H4-07c: a file too short to recognise is recorded because a call named it; a refused call sent nothing", () => {
  const { home, ledger, sent } = setup()
  const shell = process.platform === "win32" ? "pwsh" : "bash"
  ledger.request({ sessionId: "s1", model: "own-1", messages: [call("c1", shell, { command: "cat tiny.txt" }), answer("c1", "7"), call("c2", "read", { file_path: "src/a.js" }), answer("c2", "Not allowed.", true)] })
  assert.deepEqual(sent(), ["OpenRouter · big-model < tiny.txt"])
  assert.equal(readSent("s1", home).sent[0].how, "named")
  assert.match(sentText(readSent("s1", home)), /tiny\.txt .*named by a tool call/)
})

test("H4-07d: each place is recorded once, a second model gets the whole conversation, a changed file is another hash, and this computer isn't a place", () => {
  const { home, dir, ledger, sent } = setup()
  const messages = [answer("x", A)]
  for (let i = 0; i < 3; i++) ledger.request({ sessionId: "s1", model: "own-1", messages })
  ledger.request({ sessionId: "s1", model: "local", messages: [answer("y", B)] })
  assert.deepEqual(sent(), ["OpenRouter · big-model < src/a.js"])
  ledger.request({ sessionId: "s1", model: "budget", messages })
  assert.deepEqual(sent(), ["OpenRouter · big-model < src/a.js", "Kriya < src/a.js"])
  const next = A.replace("input + 1", "input + 2 // and a longer line than before, to be sure")
  put(dir, { "src/a.js": next })
  ledger.request({ sessionId: "s1", model: "own-1", messages: [...messages, answer("z", next)] })
  assert.deepEqual(readSent("s1", home).sent.map((e) => e.sha256), [sha(A), sha(A), sha(next)])
  const env = { KRIYA_OWN_MODELS: "[]", KRIYA_ORCHESTRA_HEAD: "escalation" }
  assert.deepEqual(["balanced", "local", "local-2", "orchestra", "cascade", "local-lead", "something-new"].map((m) => destinationOf(m, env)), ["Kriya", undefined, undefined, "Kriya", "Kriya", "Kriya", "something-new"])
})

test("H4-07e: a connector call is recorded by the connector's name, and the record goes with the session", () => {
  const { home, dir, ledger, sent } = setup()
  const exec = { agent: { id: "s1", session: { id: "s1", header: { cwd: dir } } } }
  ledger.connector(exec, "Linear", { title: "Bug", body: `It is here:\n${B}` })
  ledger.connector(exec, "Linear", { title: "nothing of a file" })
  ledger.connector(exec, "Drive", { path: "src/a.js" })
  assert.deepEqual(sent(), ["connector Linear < src/b.js", "connector Drive < src/a.js"])
  dropSent("s1", home)
  assert.ok(!existsSync(join(home, "egress", "s1.json")))
  assert.deepEqual(readSent("s1", home).sent, [])
  dropSent("../../etc", home)
})

test("H4-07f: a record that can't be written never stops a request, and says that it has a gap", () => {
  const { home, ledger } = setup()
  mkdirSync(join(home, "egress"), { recursive: true })
  mkdirSync(join(home, "egress", "s1.json"))
  assert.doesNotThrow(() => ledger.request({ sessionId: "s1", model: "own-1", messages: [answer("x", A)] }))
  assert.match(sentText(ledger.current("s1")), /couldn't be saved/)
  assert.match(sentText(readSent("nothing-yet", home)), /No project file is on record/)
})

test("H4-07g: what is said is honest about what isn't covered", () => {
  const { home, ledger } = setup()
  ledger.request({ sessionId: "s1", model: "own-1", messages: [answer("x", A)] })
  const said = sentText(readSent("s1", home))
  assert.match(said, /OpenRouter · big-model: 1 file/)
  assert.match(said, /model requests and connector calls/)
  assert.match(said, /doesn't cover what a command .*sends/)
  assert.doesNotMatch(said, /everything|complete record/i)
})

/* ───────────── never send ───────────── */

const PLAN = "The merger closes on the ninth of May.\nPIN 4417\n9032\nOffer: 41 crore, final, ask Meera first\n"
const FRAGMENTS = ["The merger closes", "ninth of May", "4417", "9032", "41 crore", "ask Meera"]
const leaked = (text) => FRAGMENTS.filter((f) => text.includes(f))

function walled(extra = {}) {
  const home = freshHome()
  const dir = project({ "secret/plan.md": PLAN, "src/a.js": A, "shared.txt": "Copyright the authors, all rights reserved\n", ...extra })
  addNever("secret", dir, home)
  const source = neverSource({ home })
  source.add(dir)
  source.refresh()
  return { home, dir, source }
}

test("H4-07h: the list: added, shown and removed by path; a file or a folder, by any of its names", () => {
  const { home, dir } = walled()
  assert.deepEqual(readNever(home), [join(dir, "secret")])
  addNever(join(dir, "secret"), dir, home)
  assert.equal(readNever(home).length, 1)
  addNever("later.txt", dir, home)
  assert.deepEqual(readNever(home), [join(dir, "later.txt"), join(dir, "secret")])
  removeNever("later.txt", dir, home)
  assert.throws(() => removeNever("later.txt", dir, home), /isn't on the list/)
  assert.throws(() => addNever("", dir, home), /Which file or folder/)
})

test("H4-07i: a call that names such a path is refused, however it is written; one that only mentions a word isn't", () => {
  const { home, dir } = walled()
  const said = (name, args) => neverGuard({ name, arguments: args }, dir, readNever(home))
  const sh = process.platform === "win32" ? "pwsh" : "bash"
  for (const [name, args] of [
    ["read", { file_path: "secret/plan.md" }],
    ["read", { file_path: join(dir, "secret", "plan.md") }],
    ["read", { file_path: "src/../secret/plan.md" }],
    ["grep", { pattern: "x", path: "secret" }],
    ["glob", { pattern: "secret/**/*.md" }],
    ["read_image", { path: "./secret/shot.png" }],
    [sh, { command: "cat secret/plan.md" }],
    [sh, { command: "git show HEAD:secret/plan.md | head -1" }],
    [sh, { command: "ls", workdir: "secret" }],
    ["run_code", { code: "require('fs').readFileSync('./secret/plan.md')" }],
    ["mcp__drive__upload", { input: { source: "secret/plan.md" } }],
    ["browser_open", { url: `file://${dir.replaceAll("\\", "/")}/secret/plan.md` }],
  ])
    assert.equal(said(name, args), NEVER_NOTE, `${name} ${JSON.stringify(args)}`)
  for (const [name, args] of [
    ["read", { file_path: "src/a.js" }],
    ["read", { file_path: "secretary.md" }],
    ["write", { file_path: "docs/a.md", content: "Look in secret/plan.md" }],
    [sh, { command: 'git commit -m "keep it secret"' }],
    ["subagent", { prompt: "Don't open secret/plan.md" }],
  ])
    assert.equal(said(name, args), undefined, `${name} ${JSON.stringify(args)}`)
  if (process.platform !== "win32") {
    symlinkSync(join(dir, "secret"), join(dir, "door"))
    assert.equal(said("read", { file_path: "door/plan.md" }), NEVER_NOTE)
  }
  if (process.platform === "darwin") assert.equal(said("read", { file_path: "SECRET/plan.md" }), NEVER_NOTE)
})

test("H4-07j: its text is taken out of whatever returned it: numbered, quoted, in a diff, in JSON, a short line beside another", () => {
  const { source, dir } = walled()
  for (const text of [
    PLAN,
    PLAN.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n"),
    `Found 4 matches\n\n${PLAN.split("\n").filter(Boolean).map((l, i) => `Line ${i + 1}: ${l}`).join("\n")}`,
    PLAN.split("\n").map((l) => `+${l}`).join("\n"),
    JSON.stringify({ stdout: PLAN }),
    `before ${PLAN.split("\n")[0]} after`,
    PLAN.replaceAll("\n", "\r\n"),
  ]) {
    const out = source.hide(text)
    assert.deepEqual(leaked(out), [], out)
    assert.ok(out.includes(NOT_SENT))
  }
  assert.equal(source.hide(A), A)
  assert.equal(source.hide("before and after"), "before and after")
  // A search that names the file: even a line too short to recognise
  for (const text of ["secret/plan.md:3:9032", "secret/plan.md:9032", `${join(dir, "secret", "plan.md")}:3:9032`, "secret/plan.md\nLine 3: 9032", "diff --git a/secret/plan.md b/secret/plan.md\n--- a/secret/plan.md\n+++ b/secret/plan.md\n@@ -1 +1 @@\n-9032\n+9033\n"]) assert.deepEqual(leaked(source.results(text, dir)), [], text)
  assert.equal(source.results("src/a.js:3:9032", dir), "src/a.js:3:9032", "the same digits in another file are that file's")
})

test("H4-07k: a line other files have too stays readable there, and an earlier version in git is held back like today's", () => {
  const { source } = walled({ "secret/lic.md": "Copyright the authors, all rights reserved\nOnly for the board, never for others\n" })
  assert.equal(source.hide("Copyright the authors, all rights reserved"), "Copyright the authors, all rights reserved")
  assert.ok(!source.hide("Only for the board, never for others").includes("board"))

  const home = freshHome()
  const dir = project({ "secret/plan.md": "An older plan that nobody may see\n" })
  git(dir, "init", "-q")
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "chore: start")
  put(dir, { "secret/plan.md": PLAN })
  addNever("secret", dir, home)
  const old = neverSource({ home })
  old.add(dir)
  old.refresh()
  assert.ok(!old.hide(git(dir, "log", "-p")).includes("nobody may see"))
})

test("H4-07l: with an empty list a request is the same object and nothing is refused", () => {
  const home = freshHome()
  const dir = project({ "secret/plan.md": PLAN })
  const source = neverSource({ home })
  const guard = projectGuard(source, { note: NEVER_NOTE })
  guard.created({ agent: { session: { header: { cwd: dir } } } })
  let sentAs
  const options = { messages: [user(PLAN)] }
  assert.equal(guard.request.call({ stream: () => assert.fail("nothing to change") }, options, () => ((sentAs = options), "ok")), "ok")
  assert.equal(sentAs, options)
  assert.equal(neverGuard({ name: "read", arguments: { file_path: "secret/plan.md" } }, dir, readNever(home)), undefined)
  const confined = { argv: ["sandbox-exec", "-p", "(version 1)", "--", "true"] }
  assert.equal(wallAround(confined, []), confined)
})

test("H4-07m: the shell's wall: programs can't open it, rename it, link it or move the folder above it (this system's own sandbox)", { skip: process.platform !== "darwin" && "macOS; Linux's bubblewrap line is checked below" }, () => {
  const { home, dir } = walled()
  const profile = `(version 1) (allow default) (deny file-write*) (allow file-write* (subpath ${JSON.stringify(dir)}))`
  const { argv } = wallAround({ argv: ["/usr/bin/sandbox-exec", "-p", profile, "--", "bash", "-c", "CMD"] }, readNever(home))
  const run = (command) => {
    const [file, ...args] = argv.map((a) => (a === "CMD" ? command : a))
    try {
      return execFileSync(file, args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    } catch (error) {
      return `${error.stdout}${error.stderr}`
    }
  }
  for (const command of ["cat secret/plan.md", "cat SECRET/plan.md", "ls secret", "cp -r secret x; cat x/plan.md", "mv secret x; cat x/plan.md", "ln secret/plan.md x; cat x", "ln -s secret x; cat x/plan.md", "base64 secret/plan.md", "grep -rn . ."]) {
    const out = run(command)
    assert.deepEqual(leaked(out), [], command)
  }
  assert.equal(run("cat src/a.js"), A, "the rest of the project works as before")
  assert.equal(run("echo hi > new.txt; cat new.txt"), "hi\n")
})

test("H4-07n: the same wall for Linux's bubblewrap; a system without one is left as it is", () => {
  const { home, dir } = walled({ "one.txt": "only one file here\n" })
  addNever("one.txt", dir, home)
  addNever("not-there", dir, home)
  const { argv } = wallAround({ argv: ["bwrap", "--ro-bind", "/", "/", "--", "bash", "-c", "ls -- x"] }, readNever(home))
  assert.deepEqual(argv, ["bwrap", "--ro-bind", "/", "/", "--ro-bind", "/dev/null", join(dir, "one.txt"), "--tmpfs", join(dir, "secret"), "--remount-ro", join(dir, "secret"), "--", "bash", "-c", "ls -- x"])
  const other = { argv: ["C:/kriya/landlock-launcher", "--", "true"] }
  assert.equal(wallAround(other, readNever(home)), other)
})

test("H4-07o: the agent can't read the record or change the list", () => {
  assert.ok(storeGuard({ arguments: { command: "echo '{}' > ~/.kriya/egress/never.json" } }))
  const { home, dir } = walled()
  const kriya = (env, ...args) => {
    try {
      return execFileSync(process.execPath, [join(ROOT, "bin/kriya.js"), "sent", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, KRIYA_HOME: home, ...env } })
    } catch (error) {
      return `${error.stdout}${error.stderr}`
    }
  }
  assert.match(kriya({}, "never"), /secret/)
  assert.match(kriya({}, "never", "add", "src"), /src.*never sent/s)
  assert.equal(readNever(home).length, 2)
  assert.match(kriya({}, "never", "remove", "src"), /Removed/)
  assert.match(kriya({ KRIYA_AGENT_SHELL: "1" }, "never", "remove", "secret"), /yours alone/)
  assert.equal(readNever(home).length, 1)
  assert.match(kriya({}), /No session/)
})

test("H4-07t: a list that is there but can't be read is never an empty one: nothing goes out, and nothing writes over it", () => {
  const { home, dir, source } = walled()
  const file = join(home, "egress", "never.json")
  const guard = projectGuard(source, { note: NEVER_NOTE })
  for (const broken of ["{half", "null", '{"version":1}', '{"version":1,"paths":["relative/secret"]}']) {
    writeFileSync(file, broken)
    assert.throws(() => readNever(home), /never-send list is damaged.*nothing is sent/)
    assert.throws(() => guard.request.call({ stream: () => assert.fail("sent") }, { messages: [user(PLAN)] }, () => assert.fail("sent")), /damaged/)
    assert.throws(() => addNever("src", dir, home), /damaged/)
    assert.equal(readFileSync(file, "utf8"), broken)
  }
})

test("H4-07p: a moved file keeps its text on the list for as long as the session knows it", () => {
  const { source, dir } = walled()
  renameSync(join(dir, "secret", "plan.md"), join(dir, "moved.md"))
  source.refresh()
  assert.deepEqual(leaked(source.hide(readFileSync(join(dir, "moved.md"), "utf8"))), [])
})

test("H4-07u: a listed file that couldn't be read for a moment is read again, though nothing in it changed", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a file this user can't read" }, () => {
  const { home, dir } = walled()
  const file = join(dir, "secret", "plan.md")
  const source = neverSource({ home })
  chmodSync(file, 0o000)
  source.refresh()
  chmodSync(file, 0o600)
  source.refresh()
  assert.deepEqual(leaked(source.hide(readFileSync(file, "utf8"))), [])
})

test("H4-07v: a damaged record says that it is, and never reads as nothing sent", () => {
  const { home, ledger, sent } = setup()
  mkdirSync(join(home, "egress"), { recursive: true })
  writeFileSync(join(home, "egress", "s1.json"), "{half")
  assert.match(sentText(readSent("s1", home)), /earlier part of this record is damaged/)
  ledger.request({ sessionId: "s1", model: "own-1", messages: [user(A)] })
  assert.deepEqual(sent(), ["OpenRouter · big-model < src/a.js"])
  assert.match(sentText(readSent("s1", home)), /earlier part of this record is damaged/, "also once it is written again")
})

test("H4-07w: listed files too big to be recognised by their text are said to be", () => {
  const { home, dir } = setup({ "small.md": A, "big.md": `${"a line of some length here\n".repeat(170_000)}` })
  const cli = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "sent", "never", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: home, KRIYA_AGENT_SHELL: "" } }).stdout
  assert.doesNotMatch(cli("add", "small.md"), /over 4 MB/)
  assert.match(cli("add", "big.md"), /over 4 MB/)
  assert.match(cli(), /over 4 MB/)
})
