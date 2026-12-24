import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

import { gateCommands, readBaseline, writeCandidate } from "../src/gate-commands.js"
import { shareStatus } from "../src/outcomes.js"
import { readRelease } from "../src/release.js"
import { listRules, noteFailure } from "../src/rules.js"
import { hidesSession, insideSession } from "../src/session-shell.js"
import { readStack } from "../src/stack.js"
import { projectRoot } from "../src/skill-switches.js"
import { confirmedCheck } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// HXR-161: whose hand typed a `kriya` command, by the parent processes too, not only by a variable a command can blank.

const DSH = "/x/node_modules/@deepseek-ai/dsh/lib/bin.js --profile kriya"
// The program is the first word, as the system names it
const table = (rows) => (pid) => rows[pid] && { exe: rows[pid].args.split(" ")[0], ...rows[pid] }

test("HXR-161a: a session or a kept job among the parents counts, on each system; nothing else does", () => {
  const inside = (rows, platform = "darwin") => insideSession({ pid: 9, platform, look: table(rows) })
  assert.equal(inside({ 9: { parent: 8, args: "node kriya.js" }, 8: { parent: 7, args: "sh" }, 7: { parent: 1, args: `node ${DSH}` }, 1: { parent: 0, args: "launchd" } }), true)
  assert.equal(inside({ 9: { parent: 8, args: "node" }, 8: { parent: 1, args: "node C:\\x\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" } }, "win32"), true)
  assert.equal(inside({ 9: { parent: 8, args: "node" }, 8: { parent: 1, args: "node /k/src/kept-job-runner.js /h/jobs/j1" } }), true)
  assert.equal(inside({ 9: { parent: 8, args: "node kriya.js pack" }, 8: { parent: 1, args: "-zsh" }, 1: { parent: 0, args: "launchd" } }), false)
  assert.equal(inside({ 9: { parent: 8, args: "node kriya.js pack" }, 8: { parent: 1, args: `zsh -c grep x ${DSH}` } }), false, "a shell that only mentions it")
  // A session elsewhere on this computer isn't a parent
  assert.equal(inside({ 9: { parent: 1, args: "node" }, 1: { parent: 0, args: "init" }, 5: { parent: 1, args: DSH } }), false)
  // Windows reuses numbers: a ring ends
  assert.equal(inside({ 9: { parent: 8, args: "a" }, 8: { parent: 9, args: "b" } }, "win32"), false)
  // Nothing to look at: a sandbox on macOS and Linux; on Windows the marker decides alone
  const blind = () => {
    throw new Error("not permitted")
  }
  assert.deepEqual(["darwin", "linux", "win32"].map((platform) => insideSession({ platform, look: blind })), [true, true, false])
})

test("HXR-161c: the real process table: under a process that is DSH's by its path yes, in a plain shell no", { timeout: 120_000 }, () => {
  const at = join(mkdtempSync(join(tmpdir(), "kriya-parent-")), "node_modules", "@deepseek-ai", "dsh", "lib")
  mkdirSync(at, { recursive: true })
  const ask = join(at, "ask.mjs")
  writeFileSync(ask, `import { insideSession } from ${JSON.stringify(pathToFileURL(join(ROOT, "src", "session-shell.js")).href)}\nconsole.log(insideSession())\n`)
  // As a session starts a shell, and the shell a command, with an empty environment
  const parent = `const { spawnSync } = require("node:child_process"); process.stdout.write(spawnSync(process.execPath, [${JSON.stringify(ask)}], { encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } }).stdout)`
  writeFileSync(join(at, "bin.js"), parent)
  copyFileSync(join(at, "bin.js"), join(at, "other.js"))
  const from = (file) => spawnSync(process.execPath, [join(at, file)], { encoding: "utf8" }).stdout.trim()
  const started = performance.now()
  const said = [from("bin.js"), from("other.js")]
  // Where it goes wrong on a system nobody has at hand, what the lookup itself says there
  const bare = `import { windowsParents } from ${JSON.stringify(pathToFileURL(join(ROOT, "src", "session-shell.js")).href)}\nimport { execFileSync } from "node:child_process"\nconsole.log(windowsParents(process.pid, (f, a, o) => execFileSync(f, a, { ...o, stdio: ["ignore", "pipe", "inherit"] })))`
  const why = () => {
    const r = process.platform === "win32" && spawnSync(process.execPath, ["--input-type=module", "-e", bare], { encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } })
    return `${said} after ${Math.round(performance.now() - started)} ms${r ? `\n${r.stdout}\n${r.stderr}` : ""}`
  }
  assert.deepEqual(said, ["true", "false"], JSON.stringify(said) === '["true","false"]' ? undefined : why())
})

test("HXR-161f: on Windows only the parents are asked for, by number; one row, none or nonsense is read for what it is", () => {
  const asked = []
  const says = (out) => (file, args, options) => (asked.push({ file, script: args.at(-1), options }), out)
  const inside = (out, pid = 9) => insideSession({ pid, platform: "win32", run: says(out) })
  const b = (s) => Buffer.from(s).toString("base64")
  const me = `9 8 ${b("node.exe")} ${b("node kriya.js pack")}\r\n`
  assert.equal(inside(`${me}8 4 ${b("node.exe")} ${b("node C:\\Zoë\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js --profile kriya")}\r\n`), true)
  assert.equal(inside(`${me}8 4 ${b("pwsh.exe")} \r\n`), false, "no command line to read")
  assert.equal(inside(me), false)
  for (const none of ["", "\r\n", "not a row"]) assert.equal(inside(none), false, none)
  assert.ok(asked.every((a) => a.file === "powershell.exe" && /^\$p = 9;/.test(a.script) && /WHERE ProcessId=' \+ \$p/.test(a.script) && a.options.timeout === 30_000))
  // A cmdlet is what a bare environment made it search every module for
  assert.ok(asked.every((a) => !/\b[A-Z][a-z]+-[A-Z]\w+/.test(a.script)))
  const before = asked.length
  for (const pid of [0, -1, 1.5, NaN, "9; calc"]) assert.equal(inside("", pid), false)
  assert.equal(asked.length, before, "only a process number ever reaches the script")
})

test("HXR-246: a parent's number that another process took later isn't a parent, so a session elsewhere never locks the person out", () => {
  const b = (s) => Buffer.from(s).toString("base64")
  const row = (pid, parent, args, born) => `${pid} ${parent} ${b("node.exe")} ${b(args)} ${born}\r\n`
  const inside = (...rows) => insideSession({ pid: 9, platform: "win32", run: () => rows.join("") })
  const session = "node C:\\x\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js"
  const me = row(9, 8, "node kriya.js skills link x", "20261224120847.500000+000")
  // Number 7 started the shell and ended; a session got its number since
  assert.equal(inside(me, row(8, 7, "pwsh", "20261224115800.000000+000"), row(7, 1, session, "20261224120846.000001+000")), false)
  // A real parent is older, or as old to the clock's tick
  assert.equal(inside(me, row(8, 7, "pwsh", "20261224115800.000000+000"), row(7, 1, session, "20261224115759.999999+000")), true)
  assert.equal(inside(me, row(8, 1, session, "20261224120847.500000+000")), true)
  // The clock's offset is part of the time: 01:30 at +120 is before 00:45 at +060
  assert.equal(inside(row(9, 8, "node", "20261025004500.000000+060"), row(8, 1, session, "20261025013000.000000+120")), true)
  assert.equal(inside(row(9, 8, "node", "20261025013000.000000+120"), row(8, 1, session, "20261025004500.000000+060")), false)
  // A time Windows doesn't give leaves the parent counted
  assert.equal(inside(me, row(8, 1, session, "")), true)
})

test("HXR-161d: a shell command that takes the marker away is refused; one that only reads about it isn't", () => {
  for (const c of ["KRIYA_AGENT_SHELL= kriya hooks trust --yes", "KRIYA_AGENT_SHELL=0 kriya pack write", 'export KRIYA_AGENT_SHELL=""', "unset FOO KRIYA_AGENT_SHELL; kriya pack write", "env -u KRIYA_AGENT_SHELL kriya link remove x", "env --unset=KRIYA_AGENT_SHELL kriya", '$env:KRIYA_AGENT_SHELL = ""; kriya pack write', "Remove-Item Env:KRIYA_AGENT_SHELL"]) assert.ok(hidesSession(c), c)
  for (const c of ["grep -rn KRIYA_AGENT_SHELL src", "KRIYA_AGENT_SHELL=1 kriya mcp", "echo $KRIYA_AGENT_SHELL", '[ "$KRIYA_AGENT_SHELL" = 1 ] && echo inside', "grep 'process.env.KRIYA_AGENT_SHELL === \"1\"' bin/kriya.js", "npm test"]) assert.ok(!hidesSession(c), c)
})

test("HXR-161e: in the person's own terminal nothing changed, also with a home sessions ran from", () => {
  const home = freshHome()
  mkdirSync(join(home, "profiles", "kriya"), { recursive: true })
  const dir = mkdtempSync(join(tmpdir(), "kriya-own-"))
  mkdirSync(join(dir, ".git"))
  const cli = (args, marker = "") => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: marker } })
  assert.match(cli(["pack", "write"]).stdout, /haven't confirmed anything/)
  assert.equal(cli(["mcp", "add", "demo", "--allow", "--", "node", "server.js"]).status, 0)
  assert.match(cli(["pack", "write"], "1").stdout, /yours alone/)
})

/** Everything these commands could have confirmed for the project */
const confirmed = (dir) => ({ check: confirmedCheck(dir)?.command, gates: Object.keys(gateCommands(dir)), app: readStack(dir).app, build: readRelease(dir)?.build, rules: listRules(dir).confirmed, baseline: readBaseline(projectRoot(dir))?.value, share: shareStatus().on })

test("HXR-162a: what a person confirms is refused by the marker alone and by the parent process alone, and works for the person", { timeout: 300_000 }, () => {
  const home = freshHome()
  // A home sessions ran from: only there are the parent processes looked at
  mkdirSync(join(home, "profiles", "kriya"), { recursive: true })
  const dir = mkdtempSync(join(tmpdir(), "kriya-confirm-"))
  mkdirSync(join(dir, ".git"))
  for (let i = 0; i < 2; i++) noteFailure(dir, "npm test", { kind: "syntax", excerpt: "SyntaxError: x" })
  writeCandidate(projectRoot(dir), { metric: "f1", value: 0.9, direction: "higher" })
  const uses = [
    ["verify", "use", "node check.js"],
    ["gates", "use", "data", "node data.js", "--output", "out.csv"],
    ["stack", "use", "--app", "http://localhost:3000"],
    ["release", "use", "--build", "node build.js"],
    ["rules", "confirm", "1", "Run the linter first."],
    ["eval", "baseline", "confirm"],
    ["share", "on"],
  ]
  const drops = [["verify", "clear"], ["gates", "forget", "data"], ["stack", "forget"]]
  const bin = join(ROOT, "bin", "kriya.js")
  const env = (marker) => ({ ...process.env, KRIYA_AGENT_SHELL: marker })
  const typed = (args, marker = "") => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: "utf8", env: env(marker) })
  // Under a process that is DSH's by its path, with the marker blanked: all of them from one parent
  const at = join(mkdtempSync(join(tmpdir(), "kriya-parent-")), "node_modules", "@deepseek-ai", "dsh", "lib")
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, "bin.js"), 'const { spawnSync } = require("node:child_process"); const [bin, list] = process.argv.slice(2); console.log(JSON.stringify(JSON.parse(list).map((args) => { const r = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" }); return { status: r.status, stdout: r.stdout, stderr: r.stderr } })))\n')
  const under = (list) => JSON.parse(spawnSync(process.execPath, [join(at, "bin.js"), bin, JSON.stringify(list)], { cwd: dir, encoding: "utf8", env: env("") }).stdout)
  const allRefused = (list) => {
    const before = confirmed(dir)
    for (const [who, answers] of [["marker", list.map((args) => typed(args, "1"))], ["parent", under(list)]])
      answers.forEach((r, i) => {
        assert.equal(r.status, 1, `${who}: ${list[i].join(" ")}: ${r.stdout}`)
        assert.match(r.stderr, /yours alone/, `${who}: ${list[i].join(" ")}`)
      })
    assert.deepEqual(confirmed(dir), before, "nothing was written")
  }

  allRefused(uses)
  assert.deepEqual(confirmed(dir), { check: undefined, gates: [], app: undefined, build: undefined, rules: [], baseline: undefined, share: false })
  // Looking, and turning sharing off, stay open to a session
  for (const args of [["verify"], ["gates"], ["stack"], ["release"], ["rules"], ["share", "status"], ["share", "off"]]) assert.equal(typed(args, "1").status, 0, args.join(" "))

  for (const args of uses) {
    const r = typed(args)
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`)
  }
  assert.deepEqual(confirmed(dir), { check: "node check.js", gates: ["data"], app: "http://localhost:3000/", build: "node build.js", rules: ["Run the linter first."], baseline: 0.9, share: true })
  allRefused(drops)
  for (const args of drops) assert.equal(typed(args).status, 0, args.join(" "))
  assert.deepEqual([confirmed(dir).check, confirmed(dir).gates, confirmed(dir).app], [undefined, [], undefined])
})
