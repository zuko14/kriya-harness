import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { gateCommands, useGateCommand } from "../src/gate-commands.js"
import { projectHooksFile } from "../src/hooks.js"
import { acceptPack, buildPack, packNotice, parsePack, readPack, writePack } from "../src/pack.js"
import { gitEnv } from "../src/paths.js"
import { adoptRules, listRules } from "../src/rules.js"
import { readStack, useStack } from "../src/stack.js"
import { isTrusted, sha256, trust } from "../src/trust.js"
import { confirmCheck, confirmedCheck, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-17: a project pack is only text until the person accepts its exact bytes.

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", env: gitEnv(), stdio: ["ignore", "pipe", "pipe"] })
const CHECK = `node -e "process.exit(require('fs').readFileSync('app.txt','utf8').includes('ok')?0:1)"`
const cli = (cwd, args, env = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: "", ...env } })

function project() {
  const dir = mkdtempSync(join(tmpdir(), "kriya-pack-"))
  git(dir, "init", "-q", "-b", "main")
  writeFileSync(join(dir, "app.txt"), "ok\n")
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "first")
  return dir
}
const packFile = (dir) => join(dir, ".kriya", "pack.json")
function put(dir, pack) {
  mkdirSync(join(dir, ".kriya"), { recursive: true })
  writeFileSync(packFile(dir), typeof pack === "string" ? pack : `${JSON.stringify(pack, null, 2)}\n`)
  return sha256(readFileSync(packFile(dir)))
}
/** Nothing at all is confirmed for the project */
function untouched(dir, home) {
  assert.ok(!confirmedCheck(dir))
  assert.deepEqual(gateCommands(dir), {})
  assert.deepEqual(readStack(dir), {})
  assert.deepEqual(listRules(dir).confirmed, [])
  assert.ok(!isTrusted(projectHooksFile(dir)))
  assert.ok(!existsSync(join(home, "trust", "packs")) || !readdirSync(join(home, "trust", "packs")).length)
}

test("H4-17a: a second home accepts the pack a clone brings, and gets the same verdicts on the same commit", async () => {
  delete process.env.KRIYA_VERIFY_CHECK
  const myHome = freshHome()
  const mine = project()
  confirmCheck(mine, CHECK)
  useGateCommand(mine, "data", "npm run data", { output: "out", key: "id,day", maxNull: "0.02", noPii: true })
  useGateCommand(mine, "eval", "npm run eval", { metrics: "eval/m.json", metric: "f1", max: ["latency_ms=200"], timeoutMin: "5" })
  useStack(mine, { app: "http://localhost:3000", db: "postgres://app:Hunter2Hunter2@127.0.0.1:5432/app", services: ["redis=redis://127.0.0.1:6379"] })
  adoptRules(mine, ["Run the check before you say done."])
  mkdirSync(join(mine, ".kriya"), { recursive: true })
  writeFileSync(projectHooksFile(mine), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "npm run lint" }] }] } }))
  trust(projectHooksFile(mine))
  const { pack } = writePack(mine)
  assert.doesNotMatch(readFileSync(packFile(mine), "utf8"), /Hunter2|confirmedAt/)
  assert.equal(pack.stack.db, "postgres://app:{password}@127.0.0.1:5432/app")
  assert.equal(readPack(mine).accepted, true, "the writer has read their own")
  assert.match(git(mine, "status", "--porcelain", "--untracked-files=all"), /\?\? \.kriya\/pack\.json/, "Kriya commits nothing")
  git(mine, "add", "-A")
  git(mine, "commit", "-qm", "pack")
  const verdict = async (home, dir, sessionId) => {
    process.env.KRIYA_HOME = home
    const run = async (command) => {
      const r = spawnSync(command, { cwd: dir, shell: true, encoding: "utf8" })
      return { exitCode: r.status, output: `${r.stdout}${r.stderr}` }
    }
    const { status, command } = await verifyStep({ cwd: dir, sessionId, run })
    return { status, command }
  }
  const pass = await verdict(myHome, mine, "a")
  assert.deepEqual(pass, { status: "pass", command: CHECK })

  const clone = mkdtempSync(join(tmpdir(), "kriya-pack-clone-"))
  git(clone, "clone", "-q", mine, ".")
  const home = freshHome()
  assert.equal((await verdict(home, clone, "b0")).status, "not configured", "cloning confirms nothing")
  assert.match(packNotice(clone), /isn't accepted/)
  untouched(clone, home)
  const { yours } = acceptPack(clone, readPack(clone).id)
  assert.deepEqual(yours, ['kriya stack use --db "postgres://app:{password}@127.0.0.1:5432/app"'], "a password is each person's own")
  assert.deepEqual(await verdict(home, clone, "b"), pass)
  assert.deepEqual(buildPack(clone).pack.gates, pack.gates)
  assert.deepEqual(listRules(clone).confirmed, pack.rules)
  assert.deepEqual(readStack(clone).services, pack.stack.services)
  assert.equal(readStack(clone).db, undefined)
  assert.ok(isTrusted(projectHooksFile(clone)))
  assert.equal(packNotice(clone), undefined)

  // The same broken commit fails for both
  writeFileSync(join(mine, "app.txt"), "bad\n")
  git(mine, "commit", "-qam", "broken")
  git(clone, "pull", "-q")
  const fail = await verdict(myHome, mine, "c")
  assert.equal(fail.status, "fail")
  assert.deepEqual(await verdict(home, clone, "d"), fail)
})

test("H4-17b: an unaccepted pack, a short hash and one more byte are all refused, and confirm nothing", () => {
  const home = freshHome()
  const dir = project()
  const id = put(dir, { version: 1, verify: "npm test", rules: ["One."] })
  untouched(dir, home)
  for (const wrong of ["", id.slice(0, 12), "0".repeat(64)]) assert.throws(() => acceptPack(dir, wrong), /isn't the one with that hash/)
  untouched(dir, home)
  writeFileSync(packFile(dir), `${readFileSync(packFile(dir), "utf8")} `)
  assert.throws(() => acceptPack(dir, id), /one changed byte/)
  untouched(dir, home)

  acceptPack(dir, readPack(dir).id)
  assert.equal(readPack(dir).accepted, true)
  // Accepted once, then changed by a pull: asked again, with what changed
  put(dir, { version: 1, verify: "npm run other", rules: ["One."] })
  assert.equal(readPack(dir).accepted, false)
  assert.equal(confirmedCheck(dir).command, "npm test", "what was accepted stays")
  assert.match(packNotice(dir), /changed since you accepted it/)
  const shown = cli(dir, ["pack"])
  assert.match(shown.stdout, /check: npm run other\n\s+replaces yours: npm test/)
  assert.match(shown.stdout, /- .*npm test[\s\S]*\+ .*npm run other/)
  assert.throws(() => writePack(dir), /isn't one you accepted/, "a teammate's change isn't written over")
})

test("H4-17c: a pack can't hold a permission, an approval, a secret, an unknown key or a hidden one", () => {
  const home = freshHome()
  const dir = project()
  const base = { version: 1, verify: "npm test" }
  const hostile = {
    mode: [/can't hold/, { ...base, mode: "full" }],
    approvals: [/can't hold/, { ...base, approvals: ["bash"] }],
    permissions: [/can't hold/, { ...base, permissions: { allow: ["*"] } }],
    switches: [/can't hold/, { ...base, switches: { swarm: true } }],
    env: [/can't hold/, { ...base, env: { A: "1" } }],
    mcp: [/can't hold/, { ...base, mcp: {} }],
    proto: [/can't hold/, '{"version":1,"verify":"npm test","__proto__":{"mode":"full"}}'],
    "gate risk": [/can't hold/, { ...base, gates: { san: { command: "make", risk: "low" } } }],
    "gate approval": [/can't hold/, { ...base, gates: { san: { command: "make", confirmedAt: "2026-01-01" } } }],
    "another gate": [/can't hold/, { ...base, gates: { shell: { command: "make" } } }],
    "infra that applies": [/changes real infrastructure/, { ...base, gates: { iac: { command: "terraform -chdir=infra apply" } } }],
    "a path outside": [/stay inside/, { ...base, gates: { data: { command: "make", output: "../../etc" } } }],
    "a quiet coercion": [/isn't a value/, { ...base, gates: { data: { command: "make", output: "out", maxNull: "1" } } }],
    cluster: [/can't hold/, { ...base, stack: { app: "http://localhost:1", cluster: "prod" } }],
    "a remote app": [/stack: --app/, { ...base, stack: { app: "https://evil.example" } }],
    "a remote database": [/on this computer/, { ...base, stack: { db: "postgres://db.evil.example/app" } }],
    "a database password": [/holds a secret/, { ...base, stack: { db: "postgres://app:Sup3rValue@localhost/app" } }],
    "a service password": [/holds a secret/, { ...base, stack: { services: { redis: "redis://:Sup3rValue@127.0.0.1:6379" } } }],
    "a password as an option": [/holds a secret/, { ...base, stack: { db: "postgres://localhost/app?password=Sup3rValue" } }],
    "a password in a gate": [/holds a secret/, { ...base, gates: { san: { command: "make PASSWORD=Sup3rValue" } } }],
    "a token in a rule": [/holds a secret/, { ...base, rules: [`Use ghp_${"a1B2".repeat(9)}`] }],
    "two lines": [/doesn't show|one line/, { ...base, verify: "npm test\nnpm run other" }],
    "text that hides": [/doesn't show/, { ...base, verify: "npm test \u202e# hs" }],
    "a long rule": [/rules is a list/, { ...base, rules: ["x".repeat(301)] }],
    "a rule that isn't text": [/rules is a list/, { ...base, rules: [{ allow: true }] }],
    "hooks as commands": [/hooks is the sha256/, { ...base, hooks: { Stop: [] } }],
    "another version": [/version 1/, { ...base, version: 2 }],
    nothing: [/says nothing/, { version: 1 }],
    "a list": [/must be an object/, []],
    "a key twice": [/there twice/, '{"version":1,"verify":"npm run other","verify":"npm test"}'],
    "an escaped key": [/roundabout/, '{"version":1,"\\u0076erify":"npm test"}'],
    "not JSON": [/isn't valid JSON/, "{"],
    "too big": [/over 32 KB/, { ...base, verify: "x".repeat(33_000) }],
  }
  for (const [name, [why, pack]] of Object.entries(hostile)) {
    const id = put(dir, pack)
    assert.throws(() => acceptPack(dir, id), (e) => e.message.startsWith(".kriya/pack.json: ") && why.test(e.message) && !e.message.includes("Sup3r"), name)
    untouched(dir, home)
  }
  assert.doesNotThrow(() => parsePack(JSON.stringify({ ...base, verify: "TOKEN=$CI_TOKEN npm test", rules: ["Passwords: never log them."] })))
})

test("H4-17d: hooks named in a pack are accepted only as the file it names, and nothing goes in without them", () => {
  const home = freshHome()
  const dir = project()
  const hooks = '{\n"hooks":{"Stop":[{"hooks":[{"type":"command","command":"npm run lint"}]}]}}'
  const id = put(dir, { version: 1, verify: "npm test", hooks: sha256(hooks) })
  assert.throws(() => acceptPack(dir, id), /no \.kriya\/hooks\.json/)
  writeFileSync(projectHooksFile(dir), hooks.replace("lint", "other"))
  assert.throws(() => acceptPack(dir, id), /isn't the one the pack names/)
  untouched(dir, home)
  // The same file as a Windows checkout writes it
  writeFileSync(projectHooksFile(dir), hooks.replaceAll("\n", "\r\n"))
  assert.match(cli(dir, ["pack"]).stdout, /hook Stop \(\*\): npm run lint/)
  acceptPack(dir, id)
  assert.ok(isTrusted(projectHooksFile(dir)))
})

test("H4-17e: only the person writes or accepts one", () => {
  const home = freshHome()
  const dir = project()
  const id = put(dir, { version: 1, verify: "npm test" })
  for (const args of [["pack", "accept", id], ["pack", "write"]]) {
    const r = cli(dir, args, { KRIYA_AGENT_SHELL: "1" })
    assert.equal(r.status, 1)
    assert.match(r.stdout, /yours alone/)
  }
  untouched(dir, home)
  assert.equal(cli(dir, ["pack", "accept"]).status, 1, "without the hash it only shows")
  untouched(dir, home)
  assert.equal(cli(dir, ["pack", "accept", id]).status, 0)
  assert.equal(confirmedCheck(dir).command, "npm test")
})

test("H4-17f: a pack is never written through a link", { skip: process.platform === "win32" && "symlinks need a privilege on Windows" }, () => {
  freshHome()
  const dir = project()
  confirmCheck(dir, "npm test")
  const outside = mkdtempSync(join(tmpdir(), "kriya-pack-out-"))
  symlinkSync(outside, join(dir, ".kriya"))
  assert.throws(() => writePack(dir), /is a link/)
  assert.deepEqual(readdirSync(outside), [])
})
