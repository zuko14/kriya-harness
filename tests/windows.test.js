import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"

import { runner } from "../src/cockpit.js"
import { editDefault, editSupported, SET_BY_PERSON } from "../src/modes.js"
import { checkServer, PRESETS, stdioSession } from "../src/my-mcp.js"
import { freshHome, readText, ROOT } from "./helpers.js"

// WIN-* (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md §7): the Windows branches,
// run on every system by simulating win32, so they're checked even where CI
// has no Windows machine. Windows itself runs scripts/smoke.js in CI.

test("WIN-01: the Editing Studio is on by default on Windows x64 (owner, 2026-12-09) and stays off on Windows on Arm, Linux and Intel Macs", () => {
  for (const platform of ["win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64"]) {
    // The person's off always wins (--no-edit sets KRIYA_EDIT=off and marks it theirs)
    const env = { KRIYA_EDIT: "off", [SET_BY_PERSON]: "edit" }
    assert.equal(editDefault(env, platform), false, platform)
    assert.equal(env.KRIYA_EDIT, "off", platform)
    // Unset: on by default only on Windows x64
    const unset = {}
    assert.equal(editDefault(unset, platform), platform === "win32-x64", platform)
    assert.equal(unset.KRIYA_EDIT, platform === "win32-x64" ? "on" : undefined, platform)
    // Intel Macs run it with --edit (owner, 2026-12-10), still off by default above
    assert.equal(editSupported(platform), platform === "win32-x64" || platform === "darwin-x64", platform)
  }
  // The row exists only with the switch on, and only in the Web UI
  const dump = readText(join(ROOT, "expected", "kriya.dump.yml"))
  assert.match(dump, /- id: kriya-edit\n {2}name: '@kriya-ai\/harness-edit'\n {2}disabled: !!js[^\n]*\n?[^\n]*KRIYA_EDIT !== 'on'/)
})

test("WIN-02: an npm-installed CLI (.cmd) is retried through a shell on Windows only, with Kriya's own plain arguments only", async () => {
  const calls = []
  const execImpl = (file, args, options, done) => {
    calls.push({ file, shell: options.shell === true })
    const child = new EventEmitter()
    child.stdin = { end() {} }
    setImmediate(() => (file.endsWith(".cmd") ? done(null, "supabase 2.40.0", "") : done(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }), "", "")))
    return child
  }
  const win = runner({ platform: "win32", execImpl })
  assert.deepEqual(await win("supabase", ["--version"]), { code: 0, stdout: "supabase 2.40.0", stderr: "", missing: false })
  assert.deepEqual(calls, [{ file: "supabase", shell: false }, { file: "supabase.cmd", shell: true }])
  // An argument a shell could read differently is never retried through one
  calls.length = 0
  assert.equal((await win("supabase", ["projects list & del x"])).missing, true)
  assert.deepEqual(calls.map((c) => c.file), ["supabase"])
  // Elsewhere: no retry
  calls.length = 0
  assert.equal((await runner({ platform: "darwin", execImpl })("supabase", ["--version"])).missing, true)
  assert.equal(calls.length, 1)
})

test("WIN-03: the Playwright preset starts npx.cmd through a shell on Windows, and npx elsewhere", async () => {
  const home = freshHome()
  const server = checkServer({ ...PRESETS.playwright, preset: "playwright" })
  for (const [platform, command, shell] of [["win32", "npx.cmd", true], ["darwin", "npx", false], ["linux", "npx", false]]) {
    let seen
    const spawnImpl = (cmd, args, options) => {
      seen = { cmd, shell: options.shell === true, args, cwd: options.cwd }
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.exitCode = null
      child.kill = () => {}
      child.stdin.on("data", (line) => {
        const m = JSON.parse(String(line))
        if (m.id !== undefined) child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })}\n`)
      })
      return child
    }
    const session = stdioSession(server, { home, spawnImpl, platform })
    await session.open()
    session.close()
    assert.deepEqual([seen.cmd, seen.shell], [command, shell], platform)
    assert.ok(seen.args.includes(join(home, "playwright").replaceAll("\\", "/")) || seen.args.includes(`${home}/playwright`), "outputs go to the Kriya home, never the project")
    assert.equal(seen.cwd, home)
  }
})

test("WIN-04: the CI runs the install smoke test on Windows", () => {
  const ci = readText(join(ROOT, ".github", "workflows", "ci.yml"))
  assert.match(ci, /windows-smoke:\n {4}runs-on: windows-latest/)
  assert.match(ci, /- run: node scripts\/smoke\.js/)
})

test("WIN-07: the install smoke test passes here too, so the gate notices an outdated one before CI does", { skip: process.platform === "win32" && "CI runs it as its own step", timeout: 180_000 }, () => {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "smoke.js")], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /smoke: all passed/)
})

test("WIN-05: no dynamic import() takes a file path (Windows reads \"D:\\\" as a URL scheme); a path goes through pathToFileURL", async () => {
  const { readdirSync, statSync } = await import("node:fs")
  const files = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (name === "node_modules" || name.endsWith(".bundle.js")) continue
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith(".js")) files.push(p)
    }
  }
  for (const d of ["src", "plugins", "bin", "scripts"]) walk(join(ROOT, d))
  const bad = []
  for (const f of files) {
    const text = readFileSync(f, "utf8")
    for (const m of text.matchAll(/(?<![.\w])import\(\s*([^)"'`][^)]*)\)/g)) if (!/pathToFileURL|^\w+Url\b|URL\(/.test(m[1])) bad.push(`${f.slice(ROOT.length + 1)}: import(${m[1].slice(0, 60)})`)
  }
  assert.deepEqual(bad, [])
})

test("WIN-06: a signed-in kriya run exits with its own code, relay on or off (Windows aborted with 0xC0000409 here)", { timeout: 300_000 }, async () => {
  const { spawn } = await import("node:child_process")
  const { mkdirSync, mkdtempSync, realpathSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { startFakeKriya } = await import("./fake-kriya.js")
  const home = freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-win06-")))
  mkdirSync(join(dir, ".git"))
  const fake = await startFakeKriya({ chat: (body) => ({ content: body.tools?.length ? "Done." : "Title" }) })
  const base = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_"))), KRIYA_HOME: home }
  const kriya = (args, extra = {}) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd: dir, env: { ...base, ...extra } })
      let out = ""
      child.stdout.on("data", (d) => (out += d))
      child.stderr.on("data", (d) => (out += d))
      child.on("exit", (code) => done({ code, out }))
    })
  try {
    assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"])).code, 0)
    for (const extra of [{}, { KRIYA_RELAY: "off" }]) {
      const run = await kriya(["run", "Say hello"], extra)
      assert.equal(run.code, 0, `${JSON.stringify(extra)}\n${run.out.slice(-1500)}`)
      assert.doesNotMatch(run.out, /UV_HANDLE_CLOSING|async\.c/)
    }
  } finally {
    await fake.close()
  }
})
