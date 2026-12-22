import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { test } from "node:test"

import { fullAccessGuard } from "../plugins/shell-offline/index.js"
import { closeNetwork, FULL_ACCESS, NO_FULL_ACCESS, NO_RUNNER, offlineProblem, ShellOfflineError } from "../src/shell-offline.js"
import { spikeRun } from "./fixtures/hx/spike.js"

// Session 1A, item 4: the network-off shell (src/shell-offline.js). Everything here stays on this
// machine: the only address any command tries is a server of this test on 127.0.0.1.

const none = () => undefined
const file = { isDirectory: () => false }
const folder = { isDirectory: () => true }

/** A local server that counts its visits */
const listening = async () => {
  let hits = 0
  const server = createServer((_req, res) => {
    hits++
    res.end("reached")
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${server.address().port}/`, hits: () => hits, close: () => server.close() }
}

test("1A-OFF-01: bwrap gets its own empty network after DSH's mounts, and the helper sockets are covered", () => {
  const argv = ["bwrap", "--ro-bind", "/", "/", "--bind", "/work", "/work", "--", "bash", "-c", "echo -- hi"]
  const closed = closeNetwork({ argv, enforcement: "full" }, { stat: none, home: "/home/p" })
  assert.deepEqual(closed.argv, ["bwrap", "--ro-bind", "/", "/", "--bind", "/work", "/work", "--unshare-net", "--", "bash", "-c", "echo -- hi"])
  assert.equal(closed.enforcement, "full")
  const covered = closeNetwork({ argv }, { stat: (path) => ({ "/run/docker.sock": file, "/run/user": folder })[path], home: "/home/p" }).argv
  assert.deepEqual(covered.slice(7, covered.indexOf("--")), ["--unshare-net", "--ro-bind", "/dev/null", "/run/docker.sock", "--tmpfs", "/run/user"])
})

test("1A-OFF-02: a runner that can't close the network refuses the command, it never passes it through", () => {
  for (const argv of [["/opt/landlock-launcher", "--ro", "/", "--", "bash"], ["C:\\runner.exe", "--", "pwsh"], ["my-runner", "--", "bash"], ["bash", "-c", "bwrap"], []])
    assert.throws(() => closeNetwork({ argv }), (error) => error instanceof ShellOfflineError && error.message === NO_RUNNER, JSON.stringify(argv))
  // sandbox-exec with a profile file instead of a profile text isn't DSH's line, so it isn't trusted either
  assert.throws(() => closeNetwork({ argv: ["sandbox-exec", "-f", "x.sb", "--", "bash"] }), ShellOfflineError)
})

test("1A-OFF-03: full access is refused before anyone is asked, and only for tools that run commands", () => {
  const guard = (mode) => fullAccessGuard(() => mode)
  const next = () => "next"
  assert.deepEqual(guard("workspace-write")({ name: "bash", arguments: { command: "ls", sandbox_permissions: FULL_ACCESS } }, next), { kind: "deny", reason: NO_FULL_ACCESS })
  assert.equal(guard(FULL_ACCESS)({ name: "run_code", arguments: {} }, next).kind, "deny")
  assert.equal(guard("workspace-write")({ name: "bash", arguments: { command: "ls" } }, next), "next")
  assert.equal(guard(FULL_ACCESS)({ name: "read", arguments: {} }, next), "next")
})

test("1A-OFF-04: the self-check says why it can't work here", () => {
  assert.match(offlineProblem("win32"), /refuses to run/)
  assert.match(offlineProblem("linux", () => ({ status: 1 })), /bubblewrap/)
  assert.equal(offlineProblem("linux", () => ({ status: 0 })), undefined)
})

test("1A-OFF-05: macOS enforces the closed profile: the same command reaches a local server without it and not with it", { skip: process.platform !== "darwin" && "Seatbelt is macOS only" }, async () => {
  const server = await listening()
  const confined = { argv: ["sandbox-exec", "-p", "(version 1) (allow default)", "--", process.execPath, "-e", `fetch(${JSON.stringify(server.url)}).then((r) => r.text()).then(console.log, (e) => { console.error(e.cause?.code); process.exit(3) })`] }
  const run = ({ argv }) => new Promise((done) => execFile(argv[0], argv.slice(1), (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr })))
  try {
    assert.equal((await run(confined)).stdout.trim(), "reached")
    const closed = await run(closeNetwork(confined))
    assert.equal(closed.code, 3)
    assert.match(closed.stderr, /EPERM/)
    assert.equal(server.hits(), 1)
  } finally {
    server.close()
  }
})

const shellCall = (command, extra = {}) => (body) => {
  if (!body.tools?.length) return { content: "Title" }
  if (!body.messages.some((m) => m.role === "tool")) return { toolCall: { name: "bash", args: { command, description: "Try it", ...extra } } }
  return { content: "Done." }
}
const toolText = (run) => JSON.stringify(run.chats.flatMap((c) => c.body.messages).filter((m) => m.role === "tool"))

test("1A-OFF-06: on the real DSH the shell can't reach a local server with the switch on, and can with it off", { timeout: 600_000, skip: process.platform === "win32" && "bash" }, async () => {
  const server = await listening()
  const chat = shellCall(`curl -sS --max-time 5 ${server.url} || echo no-network; echo still-ran`)
  try {
    const off = await spikeRun({ chat })
    assert.equal(off.run.code, 0, off.run.stderr.slice(-800))
    assert.match(toolText(off), /reached/)
    assert.equal(server.hits(), 1)
    assert.doesNotMatch(JSON.stringify(off.chats), /has no network, by the person's choice/)

    const on = await spikeRun({ chat, env: { KRIYA_SHELL_OFFLINE: "on" } })
    assert.equal(on.run.code, 0, on.run.stderr.slice(-800))
    assert.equal(server.hits(), 1, "the server was reached with the network off")
    // macOS always enforces it; Linux without bubblewrap refuses the command instead
    assert.match(toolText(on), process.platform === "darwin" ? /no-network[\s\S]*still-ran/ : /still-ran|can't close the network/)
    assert.match(JSON.stringify(on.chats[0].body.messages.concat(on.chats.at(-1).body.messages)), /has no network, by the person's choice/)
  } finally {
    server.close()
  }
})

test("1A-OFF-07: a full-access session's shell is refused while the switch is on", { timeout: 600_000, skip: process.platform === "win32" && "bash" }, async () => {
  const server = await listening()
  try {
    const run = await spikeRun({ chat: shellCall(`curl -sS --max-time 5 ${server.url}`), mode: "full", env: { KRIYA_SHELL_OFFLINE: "on" } })
    assert.equal(server.hits(), 0)
    assert.match(toolText(run), /full access would have the network/)
  } finally {
    server.close()
  }
})
