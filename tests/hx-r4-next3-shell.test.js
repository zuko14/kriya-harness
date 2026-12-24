import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { diagnosticsState } from "../src/diagnostics.js"
import { listRules, noteFailure } from "../src/rules.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.x F4-02: the last commands that change what the person decided, refused inside a session by the marker
// alone and by the parent process alone (as HXR-162a), allowed for the person; listing stays open to both

test("F4-02a: diagnostics use and off, rules dismiss and forget, skills on, off, link and unlink are the person's", { timeout: 300_000 }, () => {
  const home = freshHome()
  mkdirSync(join(home, "profiles", "kriya"), { recursive: true })
  const dir = mkdtempSync(join(tmpdir(), "kriya-last8-"))
  mkdirSync(join(dir, ".git"))
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true })
  writeFileSync(join(dir, "node_modules", ".bin", "tsc"), "")
  writeFileSync(join(dir, "tsconfig.json"), "{}")
  const mine = mkdtempSync(join(tmpdir(), "kriya-skill-"))
  mkdirSync(join(mine, "hx-own"))
  writeFileSync(join(mine, "hx-own", "SKILL.md"), "---\nname: hx-own\ndescription: Mine.\n---\nHi\n")
  for (const [command, kind] of [["npm test", "syntax"], ["npm test", "syntax"], ["npm run lint", "lint"], ["npm run lint", "lint"]]) noteFailure(dir, command, { kind, excerpt: `SyntaxError: ${kind}` })
  const bin = join(ROOT, "bin", "kriya.js")
  const env = (marker) => ({ ...process.env, KRIYA_AGENT_SHELL: marker })
  const typed = (args, marker = "") => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: "utf8", env: env(marker) })
  const at = join(mkdtempSync(join(tmpdir(), "kriya-parent-")), "node_modules", "@deepseek-ai", "dsh", "lib")
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, "bin.js"), 'const { spawnSync } = require("node:child_process"); const [bin, list] = process.argv.slice(2); console.log(JSON.stringify(JSON.parse(list).map((args) => { const r = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" }); return { status: r.status, stdout: r.stdout, stderr: r.stderr } })))\n')
  const under = (list) => JSON.parse(spawnSync(process.execPath, [join(at, "bin.js"), bin, JSON.stringify(list)], { cwd: dir, encoding: "utf8", env: env("") }).stdout)
  const state = () => JSON.stringify([diagnosticsState(dir), listRules(dir), typed(["skills"]).stdout])
  const refused = (list) => {
    const before = state()
    for (const [who, answers] of [["marker", list.map((args) => typed(args, "1"))], ["parent", under(list)]])
      answers.forEach((r, i) => {
        assert.equal(r.status, 1, `${who}: ${list[i].join(" ")}: ${r.stdout}`)
        assert.match(r.stderr, /yours alone/, `${who}: ${list[i].join(" ")}`)
      })
    assert.equal(state(), before, "nothing changed")
  }
  const allowed = (list) => {
    for (const args of list) {
      const before = state()
      const r = typed(args)
      assert.equal(r.status, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`)
      assert.notEqual(state(), before, `${args.join(" ")} did something`)
    }
  }
  const first = [["diagnostics", "use"], ["rules", "dismiss", "1"], ["skills", "link", mine]]
  refused(first)
  allowed([...first, ["rules", "confirm", "1", "Run the linter first."]])
  const then = [["diagnostics", "off"], ["rules", "forget", "1"], ["skills", "off", "hx-own"]]
  refused(then)
  allowed(then)
  const last = [["skills", "on", "hx-own"], ["skills", "unlink", "hx-own"]]
  refused(last)
  allowed(last)
  for (const args of [["diagnostics"], ["rules"], ["skills"], ["rules", "review"]]) assert.equal(typed(args, "1").status, 0, `${args.join(" ")} only lists`)
})
