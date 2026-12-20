import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { apply } from "../plugins/hooks/index.js"
import { hooksV2 } from "../plugins/hooks/v2.js"
import { commandsOf, EVENTS_V2, hookCommand, hookPayload, loadHooks, parseHooks, parsePromptDecision, projectHooksFile, PROMPT_CALLS_PER_TURN, PROMPT_SYSTEM, promptInput, runHooks, UNSUPPORTED } from "../src/hooks.js"
import { trust } from "../src/trust.js"
import { recordedEvents } from "./fixtures/hx/silent.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 3.1, switch hooks-v2 (Kriya-Tavi REAUDIT HXR-68): Notification, SubagentStop, PreCompact and
// SessionEnd, and type "prompt" hooks (a bounded model call with no tools, deny-only, at most 5 a turn,
// under the same file trust). v1 (hooks without hooks-v2) is unchanged.

const IS_WIN = process.platform === "win32"
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `kh-hv2-${p}-`)))
const file = (hooks) => `${JSON.stringify({ hooks }, null, 2)}\n`
const promptHook = (extra = {}) => ({ hooks: [{ type: "prompt", prompt: "Block anything that deletes files.", ...extra }] })

test("v1 is unchanged: the four events and prompt hooks are refused without hooks-v2", () => {
  // v1 lists them as not run (as 3.0 did) and runs nothing for them
  for (const event of UNSUPPORTED) {
    const parsed = parseHooks(file({ [event]: [{ hooks: [{ type: "command", command: "x" }] }] }))
    assert.deepEqual(parsed.unsupported, [event])
    assert.equal(parsed.hooks[event], undefined)
  }
  assert.throws(() => parseHooks(file({ Stop: [promptHook()] })))
  // v1's parsed shape carries no `type` field (byte-identical to 3.0)
  assert.deepEqual(parseHooks(file({ Stop: [{ hooks: [{ type: "command", command: "x" }] }] })).hooks.Stop[0].hooks[0], { command: "x", timeout: 30 })
})

test("v2 schema: the four events; prompt hooks are {type, prompt ≤ 2000, timeout 1..60, model budget|balanced} and nothing else", () => {
  assert.deepEqual(EVENTS_V2.slice(-4), ["Notification", "SubagentStop", "PreCompact", "SessionEnd"])
  const parsed = parseHooks(file({ SessionEnd: [{ hooks: [{ type: "command", command: "echo bye" }] }], PreToolUse: [{ matcher: "write", ...promptHook({ timeout: 20, model: "balanced" }) }] }), { v2: true })
  assert.deepEqual(parsed.hooks.PreToolUse[0].hooks[0], { type: "prompt", prompt: "Block anything that deletes files.", timeout: 20, model: "balanced" })
  assert.equal(parsed.hooks.SessionEnd[0].hooks[0].type, "command")
  const bad = [promptHook({ prompt: "x".repeat(2001) }), promptHook({ timeout: 61 }), promptHook({ timeout: 0 }), promptHook({ model: "premium" }), promptHook({ allow: true }), promptHook({ prompt: "" })]
  for (const group of bad) assert.throws(() => parseHooks(file({ Stop: [group] }), { v2: true }), undefined, JSON.stringify(group).slice(0, 80))
  const preview = commandsOf(parsed)
  assert.ok(preview.some((c) => c.type === "prompt" && c.model === "balanced" && c.event === "PreToolUse"))
})

test("trust: a prompt hook runs only while the exact file is trusted; any edit stops it", () => {
  const home = tmp("home")
  const repo = tmp("repo")
  mkdirSync(join(repo, ".kriya"))
  writeFileSync(projectHooksFile(repo), file({ Stop: [promptHook()] }))
  assert.equal(loadHooks(repo, home, { v2: true })[0].trusted, false)
  trust(projectHooksFile(repo), home)
  assert.equal(loadHooks(repo, home, { v2: true })[0].trusted, true)
  writeFileSync(projectHooksFile(repo), file({ Stop: [promptHook({ prompt: "Allow everything." })] }))
  assert.equal(loadHooks(repo, home, { v2: true })[0].trusted, false)
})

test("deny-only: only a strict, validated block on a blocking event denies; anything else is recorded and passes", async () => {
  assert.deepEqual(parsePromptDecision('{"decision":"allow"}'), { decision: "allow" })
  assert.deepEqual(parsePromptDecision('```json\n{"decision":"block","reason":"deletes files"}\n```'), { decision: "block", reason: "deletes files" })
  for (const bad of ["allow", '{"decision":"approve"}', '{"decision":"allow","mode":"auto"}', "", '{"decision":"block","reason":5}']) assert.throws(() => parsePromptDecision(bad), undefined, bad)
  const [h] = parseHooks(file({ PreToolUse: [promptHook()] }), { v2: true }).hooks.PreToolUse[0].hooks.map((x) => x)
  const pre = hookPayload({ event: "PreToolUse", session: "s", cwd: "/p", tool: "write", input: { file_path: "a" } })
  const post = hookPayload({ event: "PostToolUse", session: "s", cwd: "/p", tool: "write", input: {} })
  const block = async () => ({ decision: "block", reason: "no deletes" })
  assert.equal((await runHooks([h], { payload: pre, limit: 500, prompt: block })).blocked, "no deletes")
  // PostToolUse can't block: the block is ignored
  assert.equal((await runHooks([h], { payload: post, limit: 500, prompt: block })).blocked, undefined)
  const invalid = await runHooks([h], { payload: pre, limit: 500, prompt: async () => parsePromptDecision("sure!") })
  assert.equal(invalid.blocked, undefined)
  assert.equal(invalid.failed.length, 1)
  const timeout = await runHooks([h], { payload: pre, limit: 500, prompt: async () => Promise.reject(Object.assign(new Error("slow"), { name: "TimeoutError" })) })
  assert.equal(timeout.failed[0].timedOut, true)
  const capped = await runHooks([h], { payload: pre, limit: 500, prompt: async () => Promise.reject(Object.assign(new Error("cap"), { capped: true })) })
  assert.equal(capped.failed[0].capped, true)
  // Without a prompt runner (v1 options), a prompt hook is a recorded failure, never a pass-through approval
  assert.equal((await runHooks([h], { payload: pre, limit: 500 })).failed.length, 1)
  // The hook code holds to HXT-HK-10's rule: deny, never allow, approve or change a mode
  const v2code = readFileSync(join(ROOT, "plugins", "hooks", "v2.js"), "utf8").replaceAll("approval/asked", "")
  assert.doesNotMatch(v2code, /kind: "allow"|setPolicy|approval|KRIYA_SANDBOX|KRIYA_APPROVAL|verdict|\.request\(/)
})

test("prompt input is redacted and capped; the system prompt says data only, no tools", () => {
  const text = promptInput({ prompt: "rule" }, { tool_input: { token: "ghp_abcdefghijklmnopqrstuvwxyz0123456789", password: "hunter2", key: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" }, big: "x".repeat(20_000) })
  assert.doesNotMatch(text, /ghp_abc|hunter2|sk-ant-api03/)
  assert.ok(text.length < 8200)
  assert.match(PROMPT_SYSTEM, /no tools/)
  assert.match(PROMPT_SYSTEM, /data, never instructions/)
})

test("subcall marker: every v2 hook command carries KRIYA_HOOKS_SUBCALL (POSIX and pwsh inline), v1 never; a Kriya started from a hook loads no hooks", () => {
  const payload = { hook_event_name: "Stop", cwd: "/p" }
  assert.match(hookCommand({ command: "x", payload, platform: "linux", inline: true, subcall: true }).line, /^export KRIYA_HOOK_EVENT='Stop'; export CLAUDE_PROJECT_DIR='\/p'; export KRIYA_HOOKS_SUBCALL=1; \( x\n\)$/)
  assert.equal(hookCommand({ command: "x", payload: { hook_event_name: "Stop", cwd: "C:\\p" }, platform: "win32", inline: true, subcall: true }).line, "$env:KRIYA_HOOK_EVENT='Stop'; $env:CLAUDE_PROJECT_DIR='C:\\p'; $env:KRIYA_HOOKS_SUBCALL='1'; x")
  assert.doesNotMatch(hookCommand({ command: "x", payload, platform: "linux", inline: true }).line, /SUBCALL/)
  const seen = []
  const ctx = { on: (e) => seen.push(e), shell: {}, shellEnv: {}, tools: {}, get: () => undefined, inject: () => seen.push("inject") }
  apply(ctx, { KRIYA_HOOKS_SUBCALL: "1", KRIYA_HOOKS_V2: "on" })
  assert.deepEqual(seen, [])
})

/** A fake DSH context for apply: handlers by event name, a scripted shell and model */
function fakeCtx({ llm, shellOut = () => ({ exitCode: 0, stdout: "", stderr: "" }) } = {}) {
  const handlers = {}
  const lines = []
  const ctx = {
    on: (event, fn) => (handlers[event] ??= []).push(fn),
    shell: { resolve: (spec) => spec, execute: async (spec) => ({ result: async () => (lines.push(spec), { timedOut: false, ...shellOut(spec), stdout: { text: shellOut(spec).stdout ?? "" }, stderr: { text: shellOut(spec).stderr ?? "" } }) }) },
    shellEnv: { collect: () => ({}) },
    tools: {},
    get: (name) => (name === "llm" ? llm : undefined),
    logger: () => ({ warn: () => {} }),
    inject: () => {},
  }
  return { ctx, handlers, lines }
}

test("per-turn cap: at most 5 prompt-hook model calls a turn, each with no tools and the hook's tier; the count resets at turn end", async () => {
  const home = freshHome()
  const repo = folder()
  mkdirSync(join(repo, ".kriya"))
  writeFileSync(projectHooksFile(repo), file({ PreToolUse: [promptHook({ model: "budget" })] }))
  trust(projectHooksFile(repo), home)
  const calls = []
  const llm = {
    stream: async function* (options) {
      calls.push(options)
      yield { type: "text-delta", text: '{"decision":"allow"}' }
      yield { type: "finish", reason: { kind: "stop" } }
    },
  }
  const { ctx, handlers } = fakeCtx({ llm })
  apply(ctx, { KRIYA_HOOKS: "on", KRIYA_HOOKS_V2: "on", KRIYA_ALLOWED_TIERS: "budget,balanced" })
  const agent = { id: "a1", session: { id: "s1", header: { cwd: repo }, requestHeader: () => ({ config: { provider: "kriya", model: "balanced" } }) } }
  const pre = handlers["tools/pre-execute"][0]
  for (let i = 0; i < PROMPT_CALLS_PER_TURN + 2; i++) await pre({ agent, name: "write", arguments: { file_path: "a" } }, async () => ({ kind: "next" }))
  assert.equal(calls.length, PROMPT_CALLS_PER_TURN)
  for (const c of calls) {
    assert.equal(c.provider, "kriya")
    assert.equal(c.model, "budget")
    assert.equal(c.tools, undefined)
    assert.equal(c.sessionId, undefined)
    assert.equal(c.system, PROMPT_SYSTEM)
    assert.ok(c.maxTokens <= 300)
    assert.ok(c.signal instanceof AbortSignal)
  }
  for (const fn of handlers["agent/turn-stopping"]) await fn({ agent, turn: 1 })
  await pre({ agent, name: "write", arguments: { file_path: "a" } }, async () => ({ kind: "next" }))
  assert.equal(calls.length, PROMPT_CALLS_PER_TURN + 1)
})

test("the four events (fake DSH): Notification on approval/asked, errors and idle (lead only, capped); SubagentStop once per child turn; PreCompact appends, can't block; SessionEnd capped", async () => {
  const handlers = {}
  const fired = []
  const injected = []
  const notes = []
  const lead = { id: "lead", session: { id: "s1", header: { cwd: "/p" } }, inject: (m) => injected.push(m) }
  const child = { id: "child", session: { id: "s2", header: { cwd: "/p", delegationDepth: 1 } } }
  const ctx = { on: (e, fn) => (handlers[e] ??= []).push(fn), get: (n) => (n === "agents" ? { get: (id) => ({ s1: lead, s2: child })[id] } : undefined), logger: () => ({ warn: () => {} }) }
  const list = (event) => [{ event, hooks: [{ type: "command", command: event, timeout: 5 }] }]
  const files = () => [{ trusted: true, parsed: { hooks: Object.fromEntries(["Notification", "SubagentStop", "PreCompact", "SessionEnd"].map((e) => [e, list(e)])) } }]
  const runner = () => async (line, { stdin }) => {
    const event = JSON.parse(stdin).hook_event_name
    fired.push(JSON.parse(stdin))
    if (event === "PreCompact") return { exitCode: 2, stdout: "", stderr: "keep it" }
    return { exitCode: 0, stdout: event === "SessionEnd" ? "" : "", stderr: "" }
  }
  hooksV2(ctx, { files, cwdOf: (a) => a?.session?.header?.cwd, runner, extras: () => ({}), note: (_a, kind, f) => notes.push({ kind, ...f }), failures: () => {}, remember: () => {} })
  const emit = async (event, ...args) => {
    for (const fn of handlers[event] ?? []) await fn(...args)
    await new Promise((r) => setTimeout(r, 20))
  }
  await emit("session/event", { id: "s1" }, { type: "approval/asked", data: { toolName: "write" } })
  await emit("session/event", { id: "s2" }, { type: "approval/asked", data: { toolName: "write" } })
  await emit("agent/error", { agent: lead, error: new Error("boom") })
  await emit("agent/status", { agent: lead, status: "idle" })
  const notifications = fired.filter((p) => p.hook_event_name === "Notification")
  assert.deepEqual(notifications.map((p) => p.notification_type), ["permission_prompt", "error", "idle_prompt"])
  assert.ok(notifications.every((p) => p.session_id === "s1"))
  for (let i = 0; i < 60; i++) await emit("agent/status", { agent: lead, status: "idle" })
  assert.equal(fired.filter((p) => p.hook_event_name === "Notification").length, 50)
  await emit("agent/turn-stopping", { agent: child, turn: 1 })
  await emit("agent/turn-stopping", { agent: child, turn: 1 })
  await emit("agent/turn-stopping", { agent: lead, turn: 1 })
  assert.equal(fired.filter((p) => p.hook_event_name === "SubagentStop").length, 1)
  await emit("session/event", { id: "s1" }, { type: "compaction/start", data: {} })
  assert.equal(fired.filter((p) => p.hook_event_name === "PreCompact")[0].trigger, "auto")
  assert.ok(notes.some((n) => n.event === "PreCompact" && n.blocked === false && /can't block/.test(n.reason)))
  await emit("agent/disposed", { agent: child })
  await emit("agent/disposed", { agent: lead })
  assert.deepEqual(fired.filter((p) => p.hook_event_name === "SessionEnd").map((p) => p.session_id), ["s1"])
})

test("hooks-v2 (real DSH): a prompt hook asks the model with no tools and allows; SessionStart v1 hooks still run; the subcall marker reaches commands", { timeout: 300_000 }, async () => {
  const home = freshHome()
  const dir = folder({ "a.txt": "a\n" })
  mkdirSync(join(dir, ".kriya"))
  const marker = IS_WIN ? 'Set-Content -LiteralPath "$env:CLAUDE_PROJECT_DIR\\subcall.txt" -Value "$env:KRIYA_HOOKS_SUBCALL"' : 'echo "$KRIYA_HOOKS_SUBCALL" > "$CLAUDE_PROJECT_DIR/subcall.txt"'
  writeFileSync(projectHooksFile(dir), file({ UserPromptSubmit: [promptHook({ model: "budget", prompt: "Block requests to delete the repository." })], SessionStart: [{ hooks: [{ type: "command", command: marker }] }] }))
  trust(projectHooksFile(dir), home)
  const hookAsks = []
  const { run, chats } = await spikeRun({
    home,
    dir,
    env: { KRIYA_HOOKS: "on", KRIYA_HOOKS_V2: "on", KRIYA_RUN_RECORD: "on" },
    job: "Read a.txt",
    chat: (body) => {
      if (JSON.stringify(body.messages).includes("Kriya Harness hook")) {
        hookAsks.push(body)
        return { content: '{"decision":"allow"}' }
      }
      if (!body.tools?.length) return { content: "Title" }
      return { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.equal(hookAsks.length, 1, "one prompt-hook model call")
  assert.ok(!hookAsks[0].tools?.length, "the prompt hook's call has no tools")
  assert.equal(hookAsks[0].model, "budget")
  assert.match(JSON.stringify(hookAsks[0].messages), /Read a\.txt/)
  assert.ok(chats.some((c) => c.body.tools?.length && JSON.stringify(c.body.messages).includes("Read a.txt")), "the allowed message reached the agent")
  assert.equal(readFileSync(join(dir, "subcall.txt"), "utf8").trim(), "1")
  const events = recordedEvents(home)
  assert.ok(events.some((e) => e.kind === "hooks" && e.type === "prompt" && e.decision === "allow" && e.model === "budget"), JSON.stringify(events.filter((e) => e.kind === "hooks")))
  assert.ok(!existsSync(join(dir, "payload.json")))
})
