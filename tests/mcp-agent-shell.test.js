import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { launchEnv } from "../src/launch.js"
import { ROOT } from "./helpers.js"

// MA-*: the agent may add an MCP server for itself when the person approves the command, the way
// Claude Code installs a plugin; granting trust and typing keys stay the person's

const kriya = (home, args, extra = {}) =>
  spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "mcp", ...args], { env: { ...process.env, KRIYA_HOME: home, ...extra }, encoding: "utf8", input: "" })
const servers = (home) => JSON.parse(readFileSync(join(home, "mcp-servers.json"), "utf8"))
const list = (v) => (Array.isArray(v) ? v : v.servers)

test("MA-01: inside a session, add works but stays ask; trust allow and key are refused", () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-ma-"))
  const inside = { KRIYA_AGENT_SHELL: "1" }
  const added = kriya(home, ["add", "demo", "--allow", "--", "node", "server.js"], inside)
  assert.equal(added.status, 0, added.stderr)
  assert.match(added.stderr + added.stdout, /join running sessions/)
  assert.match(added.stderr + added.stdout, /tools named mcp__demo__<tool>: call them directly/)
  assert.equal(list(servers(home)).find((s) => s.id === "demo").trust, "ask")
  const trust = kriya(home, ["trust", "demo", "allow"], inside)
  assert.equal(trust.status, 1)
  assert.match(trust.stderr + trust.stdout, /only you can do that/)
  const key = kriya(home, ["key", "demo", "API_KEY"], inside)
  assert.equal(key.status, 1)
  assert.match(key.stderr + key.stdout, /a key isn't typed here/)
  // Trust back to ask is allowed from anywhere
  assert.equal(kriya(home, ["trust", "demo", "ask"], inside).status, 0)
})

test("MA-02: in the person's own terminal, --allow and trust allow work as before", () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-ma-"))
  const env = { KRIYA_AGENT_SHELL: "" }
  assert.equal(kriya(home, ["add", "demo", "--allow", "--", "node", "server.js"], env).status, 0)
  assert.equal(list(servers(home)).find((s) => s.id === "demo").trust, "allow")
  assert.equal(kriya(home, ["trust", "demo", "ask"], env).status, 0)
  assert.equal(kriya(home, ["trust", "demo", "allow"], env).status, 0)
})

test("MA-03: the launcher marks a session's environment", () => {
  assert.equal(launchEnv(null, {}).KRIYA_AGENT_SHELL, "1")
})

test("MA-04: a script given as the program runs with its interpreter; a program stays as given", async () => {
  const { withInterpreter } = await import("../src/my-mcp.js")
  assert.deepEqual(withInterpreter("/x/server.js", ["--port", "1"]), { command: "node", args: ["/x/server.js", "--port", "1"] })
  assert.deepEqual(withInterpreter("srv.py"), { command: "python3", args: ["srv.py"] })
  assert.deepEqual(withInterpreter("node", ["server.js"]), { command: "node", args: ["server.js"] })
  assert.deepEqual(withInterpreter("npx", ["-y", "@playwright/mcp"]), { command: "npx", args: ["-y", "@playwright/mcp"] })
})

test("MA-05: kriya mcp help lists the commands, and an unknown command says them too", async () => {
  const home = mkdtempSync(join(tmpdir(), "kriya-ma5-"))
  const run = (...a) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "mcp", ...a], { env: { ...process.env, KRIYA_HOME: home }, encoding: "utf8" })
  const help = run("--help")
  assert.equal(help.status, 0)
  assert.match(help.stdout, /add <name> -- <program>/)
  const unknown = run("show", "x")
  assert.equal(unknown.status, 1)
  assert.match(unknown.stdout, /Unknown mcp command show\. kriya mcp \(list/)
})
