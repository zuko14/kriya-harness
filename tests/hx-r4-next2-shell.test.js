import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply as keyguard } from "../plugins/keyguard/index.js"
import { waveDEngines } from "../plugins/loop/index.js"
import { saveKey } from "../src/own-models.js"
import { printedFile, shapeShell } from "../src/shell-output.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x Wave N2, H4-23 (Kriya-Tavi docs/kriya-harness/upgrade_4.0/FEATURES_NEXT.md): what a shell command that
// succeeded prints follows the rules `read` has. The fixtures are real output of node --test, Vitest and ESLint.

const POSIX = process.platform !== "win32"
const fixture = (name) => readFileSync(join(ROOT, "tests", "fixtures", "shell-output", name), "utf8").replace(/\r\n/g, "\n")
const lines = (n, of = (i) => `line ${i}: const value${i} = compute(${i})`) => Array.from({ length: n }, (_, i) => of(i + 1)).join("\n") + "\n"
function project(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-n2-")))
  mkdirSync(join(dir, ".git"))
  mkdirSync(join(dir, "src"))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}

test("H4-23a: which commands print one project file, and which lines of it; everything in doubt is no file print", () => {
  const big = lines(900)
  const cwd = project({ "src/big.ts": big, "src/other.ts": "other\n", "my file.ts": "one\ntwo\n", "crlf.ts": "a\r\nb\r\nc\r\n", "same.txt": "x\nx\nx\nx\n" })
  const cut = (from, to) => big.split("\n").slice(from - 1, to).join("\n") + "\n"
  const at = (command, stdout, tool = "bash") => {
    const f = printedFile({ tool, command, cwd, root: cwd, stdout })
    return f && [f.path.slice(cwd.length + 1).replaceAll("\\", "/"), f.offset, f.offset + f.lines.length - 1, f.totalLines]
  }
  for (const [command, stdout, want] of [
    ["cat src/big.ts", big, [1, 900]],
    ["  cat 'src/big.ts'  ", big, [1, 900]],
    [`cat "${join(cwd, "src/big.ts").replaceAll("\\", "/")}"`, big, [1, 900]],
    ["sed -n '10,20p' src/big.ts", cut(10, 20), [10, 20]],
    ["sed -n 7p src/big.ts", cut(7, 7), [7, 7]],
    ["sed -n '880,$p' src/big.ts", cut(880, 900), [880, 900]],
    ["sed -n '880,2000p' src/big.ts", cut(880, 900), [880, 900]],
    ["head src/big.ts", cut(1, 10), [1, 10]],
    ["head -n 50 src/big.ts", cut(1, 50), [1, 50]],
    ["head -50 src/big.ts", cut(1, 50), [1, 50]],
    ["tail -n 30 src/big.ts", cut(871, 900), [871, 900]],
    ["tail -n +890 src/big.ts", cut(890, 900), [890, 900]],
  ]) assert.deepEqual(at(command, stdout), ["src/big.ts", ...want, 900], command)
  assert.deepEqual(at("cat 'my file.ts'", "one\ntwo\n"), ["my file.ts", 1, 2, 2])
  for (const command of ["Get-Content src/big.ts", "gc src\\big.ts", "cat src/big.ts", "type src/big.ts", "Get-Content -Path 'src/big.ts'"]) {
    if (command.includes("\\") && POSIX) continue
    assert.deepEqual(at(command, big.replaceAll("\n", "\r\n"), "pwsh"), ["src/big.ts", 1, 900, 900], command)
  }
  assert.deepEqual(at("Get-Content src/big.ts -TotalCount 5", cut(1, 5), "pwsh"), ["src/big.ts", 1, 5, 900])
  assert.deepEqual(at("Get-Content -Tail 5 src/big.ts", cut(896, 900), "pwsh"), ["src/big.ts", 896, 900, 900])
  assert.deepEqual(at("cat crlf.ts", "a\r\nb\r\nc\r\n"), ["crlf.ts", 1, 3, 3])
  // The bytes the file has are given on purpose: the command alone must be enough to say no
  for (const command of ["cat src/big.ts src/big.ts", "cat src/big.ts | grep line", "cat src/big.ts > /dev/stdout", "cat src/big.ts && true", "cat src/big.ts; true", "cat src/big.ts || true", "cat src/big.ts\ntrue", "cat -n src/big.ts", "cat < src/big.ts", "cat src/*.ts", "cat $F", "cat $(echo src/big.ts)", "cat `echo src/big.ts`", "F=1 cat src/big.ts", "cat src/big.ts &", "sudo cat src/big.ts", "tail -f src/big.ts", "tail -c 100 src/big.ts", "head -c 100 src/big.ts", "sed -n '1,5p;8p' src/big.ts", "sed '1,5p' src/big.ts", "sed -i -n '1,900p' src/big.ts", "cat", "cat -", "bat src/big.ts", "Get-Content src/big.ts", "cat src/big.ts # all"]) assert.equal(at(command, big), undefined, command)
  for (const command of ["cmd /c type src/big.ts", "Get-Content src/big.ts | Select-Object -First 900", "Get-Content src/big.ts -Raw -Wait", "head src/big.ts", "Get-Content src/big.ts,src/other.ts"]) assert.equal(at(command, big, "pwsh"), undefined, command)
})

test("H4-23b: what was printed must be the file's own lines: another folder, a changed file, a binary, a very long line or a file outside is no file print", () => {
  const outside = project({ "secret.txt": "a\nb\n" })
  const cwd = project({ "a.ts": "one\ntwo\n", "bin.dat": Buffer.from([1, 0, 2, 10, 3]), "bad.txt": Buffer.from([0x61, 0xff, 0x0a]), "min.js": `${"x".repeat(5000)}\n` })
  const is = (command, stdout) => printedFile({ tool: "bash", command, cwd, root: cwd, stdout })
  assert.ok(is("cat a.ts", "one\ntwo\n"))
  assert.equal(is("cat a.ts", "one\nTWO\n"), undefined, "not what the file says")
  assert.equal(is("cat a.ts", "two\n"), undefined, "DSH kept only the end")
  assert.equal(is("cat bin.dat", "\u0001\u0000\u0002\n\u0003"), undefined, "binary")
  assert.equal(is("cat bad.txt", "a\ufffd\n"), undefined, "not text")
  assert.equal(is("cat min.js", `${"x".repeat(5000)}\n`), undefined, "one very long line")
  assert.equal(is("cat src", ""), undefined, "a folder")
  assert.equal(is("cat gone.ts", ""), undefined)
  assert.equal(is(`cat ${join(outside, "secret.txt").replaceAll("\\", "/")}`, "a\nb\n"), undefined, "outside the project")
  if (POSIX) {
    symlinkSync(join(outside, "secret.txt"), join(cwd, "link.txt"))
    assert.equal(is("cat link.txt", "a\nb\n"), undefined, "a link out of the project")
    execFileSync("mkfifo", [join(cwd, "pipe")])
    assert.equal(is("cat pipe", "a\n"), undefined, "a pipe is never opened: that would wait for ever")
  }
})

const shape = (over) => shapeShell({ tool: "bash", cwd: "/nowhere", root: "/nowhere", session: "s1", home: freshHome(), seen: () => undefined, ...over })

test("H4-23c: a long file is one page in read's own form, a short one stays as printed; both are remembered with the lines the model saw", () => {
  const big = lines(900)
  const small = lines(20)
  const cwd = project({ "big.ts": big, "small.ts": small })
  const seen = []
  const go = (command, stdout, more = {}) => shape({ command, cwd, root: cwd, stdout, text: stdout, seen: (r) => void seen.push(r), ...more })
  const paged = go("cat big.ts", big)
  assert.match(paged.text, /^<path>.*big\.ts<\/path>\n<type>file<\/type>\n<content>\n1: line 1:/)
  assert.match(paged.text, /\n400: line 400:.*\n\n\(Showing lines 1-400 of 900\. Use offset=401 to continue/)
  assert.doesNotMatch(paged.text, /line 401/)
  assert.equal(readFileSync(paged.path, "utf8"), big)
  assert.ok(paged.text.includes(paged.path))
  assert.equal(go("cat small.ts", small), undefined, "twenty lines are what they were")
  assert.match(go("sed -n '300,800p' big.ts", big.split("\n").slice(299, 800).join("\n") + "\n").text, /\n300: line 300:[\s\S]*Showing lines 300-699 of 900\. Use offset=700/)
  assert.deepEqual(seen.map((r) => [r.path.slice(cwd.length + 1), r.offset, r.end, r.text.split("\n").length]), [["big.ts", 1, 400, 400], ["small.ts", 1, 20, 20], ["big.ts", 300, 699, 400]])
  // Seen before: one line instead of the text, unless the line is longer
  assert.equal(go("cat small.ts", small, { seen: () => "Unchanged since step 3." }).text, "Unchanged since step 3.")
  assert.equal(go("cat small.ts", small, { seen: () => "u".repeat(5000) }), undefined)
  // A hidden value: the page is made from the cleaned text, never from the file
  const hidden = go("cat big.ts", big, { text: big.replace("compute(5)", "[hidden]") })
  assert.match(hidden.text, /\n5: line 5: const value5 = \[hidden\]/)
  assert.doesNotMatch(hidden.text + readFileSync(hidden.path, "utf8"), /compute\(5\)/)
  // Cleaning that joined lines: line numbers would be wrong, so it is no page
  assert.doesNotMatch(go("cat big.ts", big, { text: `[not sent]\n${big.split("\n").slice(500).join("\n")}` }).text, /<path>/)
})

test("H4-23d: a passing test run of a known runner is its counts, its warnings and its last lines", () => {
  const node = fixture("node-pass.txt")
  const s = shape({ command: "npm test", stdout: node, text: node })
  assert.match(s.text, /^node --test: 240 passed, 0 failed \(exit 0\)\. Full output: /)
  assert.match(s.text, /DeprecationWarning: url\.parse\(\) behavior is not standardized/, "the warning in the middle survives")
  assert.match(s.text, /ℹ duration_ms [\d.]+\n?$/)
  assert.match(s.text, /\d+ lines left out/)
  assert.equal(readFileSync(s.path, "utf8"), node)
  const vitest = fixture("vitest-pass.txt")
  assert.match(shape({ command: "npx vitest run --reporter=verbose", stdout: vitest, text: vitest }).text, /^vitest: 144 passed, 0 failed[\s\S]*Test Files {2}12 passed \(12\)/)
  const cargo = `${lines(80, (i) => `test tests::case_${i} ... ok`)}\ntest result: ok. 80 passed; 0 failed; 1 ignored\n\n   Doc-tests m\ntest result: ok. 5 passed; 0 failed; 0 ignored\n`
  assert.match(shape({ command: "cargo test", stdout: cargo, text: cargo }).text, /^cargo test: 85 passed, 0 failed/, "every crate counts, not the first one")
  const go = `${lines(80, (i) => `=== RUN   TestCase${i}\n--- PASS: TestCase${i} (0.00s)`)}PASS\nok  \texample.com/a\t0.1s\nok  \texample.com/b\t0.1s\n`
  assert.match(shape({ command: "go test -v ./...", stdout: go, text: go }).text, /^go test: 2 packages ok, 0 failed/)
  // Never called a pass: a run that says something failed, two runs in one, no count, a small one, or another program
  const loud = (command, text) => shape({ command, stdout: text, text })
  assert.doesNotMatch(loud("npm test", node.replace("ℹ fail 0", "ℹ fail 2"))?.text ?? "", /^node --test/)
  assert.doesNotMatch(loud("npm test", node + node)?.text ?? "", /^node --test/)
  assert.doesNotMatch(loud("npm test", node.replace(/ℹ pass \d+/, ""))?.text ?? "", /^node --test/)
  assert.equal(loud("npm test", "✔ one (1ms)\nℹ pass 1\nℹ fail 0\n"), undefined)
  for (const command of ["cat results.txt", "npm test; echo done", "npm test | tee log", "npm test && npm run build", "npm test 2>&1", "git show"]) assert.doesNotMatch(loud(command, node)?.text ?? "", /^node --test/, command)
})

test("H4-23e: a linter's repeated message is one line with every place; nothing else is lost", () => {
  const eslint = fixture("eslint-warnings.txt")
  const s = shape({ command: "npx eslint src", stdout: eslint, text: eslint })
  assert.ok(s.text.length < eslint.length / 2, `${eslint.length} → ${s.text.length}`)
  assert.match(s.text, /Unexpected any\. Specify a different type {2}@typescript-eslint\/no-explicit-any \(36×\): \/p\/src\/f0\.ts 1:23, 1:31, 3:10; \/p\/src\/f1\.ts 1:23/)
  assert.match(s.text, /✖ 72 problems \(0 errors, 72 warnings\)/)
  // Every place in the original is in the shaped text
  let file
  let places = 0
  for (const l of eslint.split("\n")) {
    if (/^\/p\//.test(l)) file = l
    const at = /^\s+(\d+:\d+)\s/.exec(l)?.[1]
    if (at) (places++, assert.match(s.text, new RegExp(`${file.replaceAll(".", "\\.")} [\\d:, ]*\\b${at}\\b`), `${file} ${at}`))
  }
  assert.equal(places, 72)
  assert.equal(readFileSync(s.path, "utf8"), eslint)
  const row = (i) => `src/f${i}.py:${i}:1: F401 'os' imported but unused`
  const ruff = `${lines(60, row)}C:\\p\\src\\w.py:9:1: E501 line too long\nFound 61 errors.\n`
  const r = shape({ command: "npm run lint", stdout: ruff, text: ruff })
  assert.match(r.text, /^F401 'os' imported but unused \(60×\): src\/f1\.py 1:1; src\/f2\.py 2:1;/)
  assert.match(r.text, /C:\\p\\src\\w\.py:9:1: E501 line too long\nFound 61 errors\./)
  const tsc = lines(60, (i) => `src/f${i}.ts(${i},5): error TS7006: Parameter 'x' implicitly has an 'any' type.`)
  assert.match(shape({ command: "npx tsc --noEmit", stdout: tsc, text: tsc }).text, /\(60×\): src\/f1\.ts 1:5; src\/f2\.ts 2:5/)
  // JSON from a linter has no such lines: it is cut in the open or left whole, never rewritten
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ filePath: `/p/${i}.ts`, messages: [] })))
  assert.equal(shape({ command: "npx eslint -f json src", stdout: json, text: json }), undefined)
  assert.equal(shape({ command: "npx eslint src | head", stdout: eslint, text: eslint }), undefined, "a pipe: under 8,000 characters it stays whole")
})

test("H4-23f: anything else over 8,000 characters: 3,000 from the start, 1,500 from the end, and what warns in between", () => {
  const build = lines(600, (i) => (i === 300 ? "ERROR in ./src/app.ts: Module not found" : i === 310 ? "npm warn deprecated glob@7.2.3" : `[${i}/600] compiling module number ${i}`))
  const s = shape({ command: "npm run build", stdout: build, text: build })
  assert.ok(s.text.startsWith(build.slice(0, 2900)))
  assert.ok(s.text.endsWith(build.slice(-1400)))
  assert.match(s.text, /ERROR in \.\/src\/app\.ts: Module not found\n.*npm warn deprecated glob@7\.2\.3/)
  assert.ok(s.text.length < 5200, String(s.text.length))
  const [, left] = /(\d+) lines left out/.exec(s.text)
  assert.equal(build.split("\n").length, s.text.split("\n").length - 1 + Number(left), "the count is the lines that really aren't there")
  assert.equal(readFileSync(s.path, "utf8"), build)
  assert.equal(shape({ command: "npm run build", stdout: build.slice(0, 8000), text: build.slice(0, 8000) }), undefined, "8,000 stays whole")
  // Forty at most, and an error goes before a warning
  const noisy = lines(900, (i) => (i === 700 ? "error: the one that matters" : `warning: deprecated call number ${i}`))
  const n = shape({ command: "make", stdout: noisy, text: noisy })
  assert.match(n.text, /error: the one that matters/)
  assert.match(n.text, /the first 40 of \d+/)
  // DSH's own marks always stay
  const both = `${lines(300)}[stderr]\n${lines(300)}`
  assert.match(shape({ command: "make", stdout: lines(300), text: both }).text, /\n\[stderr\]\n/)
  const one = "z".repeat(60_000)
  assert.ok(shape({ command: "node print.js", stdout: one, text: one }).text.length < 5000, "one line without an end")
})

test("H4-23g: two files, a pipe and a binary fall through to the last rule; a truncated output is never read as a file", () => {
  const a = lines(500)
  const cwd = project({ "a.ts": a, "b.ts": a, "x.bin": Buffer.concat([Buffer.from(a), Buffer.from([0, 1])]) })
  for (const [command, out] of [["cat a.ts b.ts", a + a], ["cat a.ts | grep line", a], ["cat x.bin", `${a}\u0000\u0001`]]) {
    const s = shape({ command, cwd, root: cwd, stdout: out, text: out, seen: () => assert.fail(`remembered: ${command}`) })
    assert.match(s.text, /lines left out/, command)
    assert.doesNotMatch(s.text, /<path>/, command)
  }
  const t = shape({ command: "cat a.ts", cwd, root: cwd, stdout: a, truncated: true, text: `${a}\n[output truncated; full output: /x/y.log]`, seen: () => assert.fail("remembered") })
  assert.match(t.text, /\[output truncated; full output: \/x\/y\.log\]/)
  assert.match(t.text, /only the end/i, "says that the start isn't the start")
})

/** The loop's hook inside the real keyguard, in DSH's order: keyguard's filters wrap everything */
function wired({ cwd, home, guarded = true }) {
  const hooks = []
  const services = {}
  const ctx = {
    get: (k) => (k === "profileContext" ? { name: "kriya-run" } : services[k]),
    provide: (k, v) => (services[k] = v),
    on: (event, fn, first) => event === "tools/post-execute" && hooks[first ? "unshift" : "push"](fn),
    systemPrompt: { section() {}, context() {} },
    tools: { schemas: () => [], guard() {} },
  }
  const agent = { id: "a1", options: {}, session: { id: "s-n2", header: { cwd } } }
  waveDEngines(ctx, { host: { cwd: async () => cwd }, folders: new WeakMap(), builders: new Set(), readOnly: () => false, env: { KRIYA_CONTEXT_ENGINE: "on" }, home })
  if (guarded) keyguard(ctx)
  return async (command, stdout, { exitCode = 0, name = "bash", parent, value, stderr = "" } = {}) => {
    const body = `${stdout}${stderr && `[stderr]\n${stderr}`}${exitCode ? `\n[exit code: ${exitCode}]` : ""}`
    const result = { value: value ?? { kind: "foreground", exitCode, signal: null, timedOut: false, stdout: { text: stdout, truncated: false }, stderr: { text: stderr, truncated: false } }, content: [{ type: "text", text: body }] }
    const exec = { name, agent, parent, arguments: typeof command === "string" ? { command } : command }
    let i = 0
    const next = async () => (hooks[i] ? hooks[i++](exec, result, next) : { kind: "accept" })
    const decision = await next()
    return (decision.content ?? result.content).map((b) => b.text).join("\n")
  }
}
const saved = (home) => {
  const dir = join(home, "out", "s-n2")
  return existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")) : []
}

test("H4-23h: a hidden key never reaches the saved file, from a command that passed or failed, even where the cut would split it", async () => {
  const home = freshHome()
  const KEY = "sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c"
  saveKey("deepseek", KEY)
  const cwd = project({ ".env": "PAYMENTS_SECRET=wh-9f8e7d6c5b4a39281706f5e4d3c2b1a0\n" })
  const run = wired({ cwd, home })
  // Right on the 3,000th character
  const out = `${"a ".repeat(1490)}${KEY} ${"b ".repeat(4000)}\nPAYMENTS_SECRET=wh-9f8e7d6c5b4a39281706f5e4d3c2b1a0\n${lines(300)}`
  const text = await run("npm run build", out)
  const failed = await run("node --test", `▶ math\n✖ adds (1ms)\n  AssertionError: ${KEY} !== 2\n  wh-9f8e7d6c5b4a39281706f5e4d3c2b1a0\nℹ pass 0\nℹ fail 1\n`, { exitCode: 1 })
  const files = saved(home)
  assert.equal(files.length, 2)
  for (const t of [text, failed, ...files]) for (const secret of [KEY, KEY.slice(0, 20), "wh-9f8e7d6c5b4a3928"]) assert.ok(!t.includes(secret), t.slice(0, 200))
  assert.match(files.join(""), /\[redacted: your API key\]/)
})

test("H4-23i: without keyguard's filters nothing is cut and nothing is written", async () => {
  const home = freshHome()
  const cwd = project()
  const run = wired({ cwd, home, guarded: false })
  const out = lines(600)
  assert.equal(await run("npm run build", out), out)
  assert.deepEqual(saved(home), [])
})

test("H4-23j: printed by the shell, then read: 'unchanged'; after an edit, or another program's change, the new text", async () => {
  const home = freshHome()
  const cwd = project({ "a.ts": lines(30) })
  const run = wired({ cwd, home })
  const file = join(cwd, "a.ts")
  const read = () => run({ file_path: "a.ts" }, "", { name: "read", value: { path: file, offset: 1, lines: readFileSync(file, "utf8").trimEnd().split("\n").map((text, i) => ({ number: i + 1, text })) } })
  assert.equal(await run("cat a.ts", lines(30)), lines(30))
  assert.match(await read(), /^Unchanged since step 1 .*lines 1–30/)
  assert.match(await run("cat a.ts", lines(30)), /^Unchanged since step 1 /, "printed again")
  const changed = lines(30).replace("compute(3)", "compute(33)")
  writeFileSync(file, changed)
  assert.equal(await run("cat a.ts", changed), changed, "another program changed it")
  await run({ file_path: "a.ts" }, "", { name: "edit", value: {} })
  assert.doesNotMatch(await read(), /Unchanged/)
})

test("H4-23k: a failed command, one inside run_code, one that was stopped or moved to the background stay as they are", async () => {
  const home = freshHome()
  const cwd = project()
  const run = wired({ cwd, home })
  const out = lines(600)
  assert.equal(await run("npm run build", out, { exitCode: 2 }), `${out}\n[exit code: 2]`)
  assert.equal(await run("npm run build", out, { parent: { name: "run_code" } }), out)
  for (const value of [{ kind: "promoted", jobId: "j1", output: out }, { kind: "foreground", exitCode: 0, signal: null, timedOut: true, stdout: { text: out, truncated: false } }, { kind: "foreground", exitCode: null, signal: "SIGKILL", stdout: { text: out, truncated: false } }]) assert.equal(await run("npm run build", out, { value }), out)
  assert.deepEqual(saved(home), [])
  assert.match(await run("npm run build", out, { name: "pwsh" }), /lines left out/)
  assert.deepEqual(saved(home), [out])
})
