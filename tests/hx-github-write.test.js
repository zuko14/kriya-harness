import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

import { apply, DECLINED, ROUTE, TOOL, writeRoute, writeTool } from "../plugins/github-write/index.js"
import { ACTIONS, actionHash, approvalText, auditOf, executeAction, ghArgs, GithubWriteError, preview, REFUSED, runGh, urlOf, validateAction } from "../src/github-write.js"
import { switchedRun } from "./fixtures/hx/silent.js"
import { ROOT } from "./helpers.js"

// Harness 3.1, switch github-write (Kriya-Tavi REAUDIT HXR-71): four actions only, each validated, hashed
// over exactly what it posts and run only after the person approved that exact hash; gh with an argv
// array and the body on stdin (a stub gh here: no real GitHub call); merge, close, branch delete and force
// push refused; Auto and Read only refuse; the review loop stays read-only.

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `kh-gw-${p}-`)))

/** A stub gh run with node: records its argv and stdin, prints an address */
function stubGh() {
  const dir = tmp("gh")
  const log = join(dir, "calls.jsonl")
  const stub = join(dir, "gh.mjs")
  writeFileSync(stub, `import { appendFileSync } from "node:fs"\nlet input = ""\nprocess.stdin.on("data", (d) => (input += d))\nprocess.stdin.on("end", () => {\n  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input, prompt: process.env.GH_PROMPT_DISABLED }) + "\\n")\n  if (process.argv.includes("--fail")) { process.stderr.write("HTTP 422: nope"); process.exit(1) }\n  process.stdout.write(process.argv[2] === "api" ? JSON.stringify({ html_url: "https://github.com/o/r/pull/7#discussion_r9" }) : "https://github.com/o/r/pull/7#issuecomment-1\\n")\n})\n`)
  const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  const run = (args, stdin, options = {}) => runGh(args, stdin, { ...options, command: [process.execPath, stub] })
  return { run, calls, log }
}

const comment = { action: "post_pr_comment", repo: "o/r", pr: 7, body: "Looks good; one nit on line 4." }

test("only four actions; merge, close, branch delete, force push, workflows, settings and secrets refused by name", () => {
  assert.deepEqual(ACTIONS, ["create_draft_pr", "post_pr_comment", "reply_review_comment", "submit_pr_review"])
  for (const action of ["merge", "merge_pr", "close", "close_pr", "delete_branch", "force_push", "push", "workflow_dispatch", "edit_settings", "set_secret"]) assert.throws(() => validateAction({ ...comment, action }), (e) => e instanceof GithubWriteError && e.message === REFUSED[action], action)
  assert.throws(() => validateAction({ ...comment, action: "rebase" }), /only these/)
  // No code path for them: gh's merge, close, delete, workflow or secret commands never appear
  const code = readFileSync(join(ROOT, "src", "github-write.js"), "utf8").replace(/^\s*(\/\/|\*).*$/gm, "")
  assert.doesNotMatch(code, /\["(pr|issue)",\s*"(merge|close|ready)"|"--delete-branch"|"--force|"workflow",\s*"run"|"secret",\s*"set"|--admin|"repo",\s*"edit"/)
})

test("validation: owner/name, a positive PR number, a body ≤ 16,000, branch names; draft PRs never from main or master; secrets refused", () => {
  for (const repo of ["o", "o/r/x", "-o/r", "o/r;rm -rf /", "o/ r"]) assert.throws(() => validateAction({ ...comment, repo }), /owner\/name/, repo)
  for (const pr of [0, -1, 1.5, "7a", null]) assert.throws(() => validateAction({ ...comment, pr }), /positive whole number/, String(pr))
  assert.throws(() => validateAction({ ...comment, body: "" }), /empty/)
  assert.throws(() => validateAction({ ...comment, body: "x".repeat(16_001) }), /at most 16000/)
  assert.equal(validateAction({ ...comment, body: "x".repeat(16_000) }).body.length, 16_000)
  assert.throws(() => validateAction({ ...comment, body: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB" }), /looks like it holds/)
  const draft = { action: "create_draft_pr", repo: "o/r", head: "feature/x", base: "main", title: "Add x", body: "Adds x." }
  assert.deepEqual(validateAction(draft).target, { head: "feature/x", base: "main", title: "Add x" })
  for (const head of ["main", "master"]) assert.throws(() => validateAction({ ...draft, head, base: "staging" }), /branch of its own/)
  for (const head of ["-x", "a..b", "a b", "x.lock", "a@{1}"]) assert.throws(() => validateAction({ ...draft, head }), /branch names/, head)
  assert.throws(() => validateAction({ ...draft, base: "feature/x" }), /different branches/)
})

test("APPROVE needs the person's exact words 'approve #<pr>'; COMMENT and REQUEST_CHANGES don't", () => {
  const review = { action: "submit_pr_review", repo: "o/r", pr: 7, body: "Ship it.", event: "APPROVE" }
  assert.throws(() => validateAction(review), /approve #7/)
  assert.throws(() => validateAction({ ...review, confirm: "approve #8" }), /approve #7/)
  assert.throws(() => validateAction({ ...review, confirm: "yes" }), /approve #7/)
  assert.equal(validateAction({ ...review, confirm: "approve #7" }).target.event, "APPROVE")
  assert.equal(validateAction({ ...review, event: "REQUEST_CHANGES" }).target.event, "REQUEST_CHANGES")
  assert.throws(() => validateAction({ ...review, event: "DISMISS" }), GithubWriteError)
})

test("argv arrays, bodies on stdin: the exact gh calls (shell false, prompts off) through a stub gh", async () => {
  const gh = stubGh()
  const a = validateAction(comment)
  const done = await executeAction(a, actionHash(a), { run: gh.run })
  assert.equal(done.url, "https://github.com/o/r/pull/7#issuecomment-1")
  const reply = validateAction({ action: "reply_review_comment", repo: "o/r", pr: 7, commentId: 9, body: "Fixed in abc123." })
  assert.equal((await executeAction(reply, actionHash(reply), { run: gh.run })).url, "https://github.com/o/r/pull/7#discussion_r9")
  const draft = validateAction({ action: "create_draft_pr", repo: "o/r", head: "feature/x", base: "main", title: "Add x; $(rm -rf /)", body: "Body `whoami`" })
  await executeAction(draft, actionHash(draft), { run: gh.run })
  const review = validateAction({ action: "submit_pr_review", repo: "o/r", pr: 7, event: "REQUEST_CHANGES", body: "Please add a test." })
  await executeAction(review, actionHash(review), { run: gh.run })
  const calls = gh.calls()
  assert.deepEqual(calls[0], { argv: ["pr", "comment", "7", "--repo", "o/r", "--body-file", "-"], stdin: comment.body, prompt: "1" })
  assert.deepEqual(calls[1].argv, ["api", "--method", "POST", "repos/o/r/pulls/7/comments/9/replies", "--input", "-"])
  assert.deepEqual(JSON.parse(calls[1].stdin), { body: "Fixed in abc123." })
  // Shell metacharacters stay plain argv text: nothing was interpreted
  assert.deepEqual(calls[2].argv, ["pr", "create", "--repo", "o/r", "--draft", "--head", "feature/x", "--base", "main", "--title", "Add x; $(rm -rf /)", "--body-file", "-"])
  assert.equal(calls[2].stdin, "Body `whoami`")
  assert.deepEqual(calls[3].argv, ["pr", "review", "7", "--repo", "o/r", "--request-changes", "--body-file", "-"])
  // No body ever in argv
  for (const c of calls) assert.ok(!c.argv.some((x) => x.includes("Looks good") || x.includes("Please add")))
  assert.equal(ghArgs(a).args.includes(comment.body), false)
  const code = readFileSync(join(ROOT, "src", "github-write.js"), "utf8")
  assert.match(code, /shell: false/)
  assert.doesNotMatch(code, /execSync|execFile|shell: true|child_process.*\bexec\b/)
})

test("the approval hash: what was approved is exactly what runs; a changed body, target or repo is refused", async () => {
  const gh = stubGh()
  const a = validateAction(comment)
  const hash = actionHash(a)
  assert.equal(hash, actionHash(validateAction({ ...comment })))
  for (const changed of [{ body: "Looks good." }, { pr: 8 }, { repo: "o/other" }]) {
    const b = validateAction({ ...comment, ...changed })
    assert.notEqual(actionHash(b), hash)
    await assert.rejects(executeAction(b, hash, { run: gh.run }), /isn't what would be sent/)
  }
  await assert.rejects(executeAction(a, undefined, { run: gh.run }), /isn't what would be sent/)
  const p = preview(a)
  assert.equal(p.hash, hash)
  assert.equal(p.body, comment.body)
  assert.match(approvalText(a), new RegExp(`Approval ${hash.slice(0, 12)}`))
  assert.ok(approvalText(a).endsWith(comment.body))
  // gh's refusal is reported, never as success
  await assert.rejects(executeAction(a, hash, { run: (args, stdin, o) => gh.run([...args, "--fail"], stdin, o) }), /GitHub refused it: HTTP 422/)
  await assert.rejects(executeAction(a, hash, { run: (args, stdin, o) => runGh(args, stdin, { ...o, command: [join(tmp("none"), "no-gh")] }) }), /isn't installed/)
  assert.equal(urlOf("nothing here"), null)
})

test("the tool: asks with the exact text; Auto and Read only refuse (no gh run); every outcome audited without the body", async () => {
  const gh = stubGh()
  const notes = []
  const asked = []
  const host = (approve, readOnly = false) => ({ run: gh.run, readOnly: () => readOnly, approve: async (_e, why) => (asked.push(why), approve), note: (_e, f) => notes.push(f) })
  const exec = { agent: { session: { id: "s1", header: { cwd: tmp("cwd") } } } }
  const ok = await writeTool(host(true)).execute(comment, exec)
  assert.equal(ok.status, "executed")
  assert.ok(asked[0].includes(comment.body))
  // Auto / Full access: DSH's approval policy is never, so request answers no
  await assert.rejects(writeTool(host(false)).execute(comment, exec), (e) => e.message === DECLINED)
  await assert.rejects(writeTool(host(true, true)).execute(comment, exec), /Read only/)
  // Refused by the tool's own enum before validateAction's named refusal: either way nothing runs
  await assert.rejects(writeTool(host(true)).execute({ ...comment, action: "merge" }, exec), /never merges|must be one of/)
  assert.equal(gh.calls().length, 1)
  assert.deepEqual(notes.map((n) => n.status), ["approved", "executed", "declined"])
  for (const n of notes) {
    assert.equal(n.engine, "github-write")
    assert.ok(!JSON.stringify(n).includes(comment.body))
    assert.equal(n.chars, comment.body.length)
  }
  assert.deepEqual(auditOf(validateAction(comment), "approved").hash.length, 12)
})

test("the page's route: GET what's allowed; POST preview, then execute only with the previewed hash; Read only refuses", async () => {
  const gh = stubGh()
  const notes = []
  const route = writeRoute({ env: {}, run: gh.run, note: (f) => notes.push(f) })
  const post = (body) => route(new Request(`http://kriya.test${ROUTE}`, { method: "POST", body: JSON.stringify(body) }))
  const got = await (await route(new Request(`http://kriya.test${ROUTE}`))).json()
  assert.deepEqual(got, { enabled: true, readOnly: false, actions: ["post_pr_comment", "reply_review_comment", "submit_pr_review"] })
  const shown = (await (await post({ action: "preview", write: comment })).json()).preview
  assert.equal(shown.body, comment.body)
  assert.equal(existsSync(gh.log), false)
  const tampered = await post({ action: "execute", write: { ...comment, body: "Something else" }, hash: shown.hash })
  assert.equal(tampered.status, 400)
  assert.match((await tampered.json()).error, /preview it again/)
  const done = await post({ action: "execute", write: comment, hash: shown.hash })
  assert.equal(done.status, 200)
  assert.equal(gh.calls().length, 1)
  assert.deepEqual(notes.map((n) => n.status), ["refused", "approved", "executed"])
  const ro = writeRoute({ env: { KRIYA_SANDBOX: "read-only" }, run: gh.run })
  const roRes = await ro(new Request(`http://kriya.test${ROUTE}`, { method: "POST", body: JSON.stringify({ action: "execute", write: comment, hash: shown.hash }) }))
  assert.equal(roRes.status, 400)
  assert.equal(gh.calls().length, 1)
  assert.equal((await post({ action: "execute", write: { ...comment, action: "merge" }, hash: shown.hash })).status, 400)
})

test("the review loop stays read-only (HXT-GH-04); the write page is its own plugin's, and its client sends only to its own route", () => {
  const review = readFileSync(join(ROOT, "plugins", "review", "client.js"), "utf8")
  assert.doesNotMatch(review, /method:\s*["']POST["']|github-write/)
  const client = readFileSync(join(ROOT, "plugins", "github-write", "client.js"), "utf8")
  assert.match(client, /const API = "api\/kriya\.github-write"/)
  assert.match(client, /Post exactly this/)
  // The client's page and slots, run with a stub React
  let factory
  runInContext(client, createContext({ window: { __ModuleLoader__: { load: (m) => (factory = m.factory) } } }))
  const mod = factory(() => ({ createElement: () => null, useState: (v) => [v, () => {}], useEffect: () => {} }))
  const slots = []
  mod.apply({ effect: () => {}, slots: { inject: (_n, fn) => fn(), register: (s) => slots.push(JSON.parse(JSON.stringify(s))) } })
  assert.deepEqual(slots.map((s) => s.name), ["main", "sidebar.panellist"])
  assert.equal(slots[1].label, "Post to GitHub")
})

test("apply registers the tool and the route; a missing seam fails loudly", () => {
  const tools = []
  const routes = []
  apply({ tools: { register: (t) => tools.push(t.name) }, get: () => undefined, on: () => {}, inject: (_d, fn) => fn({ effect: (f) => f(), connection: { fetch: { register: (r) => routes.push(r.path) } } }) }, {})
  assert.deepEqual(tools, [TOOL])
  assert.deepEqual(routes, [ROUTE])
  assert.throws(() => apply({}, {}), /ctx\.tools is missing/)
})

test("HXT-SIL github-write (real DSH): on with repo tools, gh_pr_write is on the belt and in Auto it is refused before any gh run; off, absent", { timeout: 300_000 }, async () => {
  const toolsOf = (chats) => new Set(chats.flatMap((c) => (c.body.tools ?? []).map((x) => x.function?.name ?? x.name)))
  let n = 0
  // Wave 5: smart lean shows gh_pr_write only when the work names GitHub or a PR, so the job says so
  const job = "Post a comment on PR 7 on GitHub"
  const on = await switchedRun("github-write", {
    job,
    env: { KRIYA_REPO_TOOLS: "on" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      n++
      return n === 1 ? { toolCall: { name: "gh_pr_write", args: comment } } : { content: "Done." }
    },
  })
  assert.equal(on.run.code, 0, on.run.stderr.slice(-800))
  assert.ok(toolsOf(on.chats).has("gh_pr_write"))
  const last = on.chats.filter((c) => c.body.tools?.length).at(-1).body
  assert.match(JSON.stringify(last.messages.filter((m) => m.role === "tool")), /didn't approve it|Auto, Read only or Full access/)
  assert.ok(on.events.some((e) => e.kind === "github-write" && e.status === "declined" && !JSON.stringify(e).includes(comment.body)), JSON.stringify(on.events.filter((e) => e.kind === "github-write")))
  assert.ok(on.engines.some((e) => e.engine === "github-write"))
  const off = await switchedRun("run-record", { job, chat: (b) => (b.tools?.length ? { content: "Done." } : { content: "T" }), env: { KRIYA_REPO_TOOLS: "on" } })
  assert.ok(!toolsOf(off.chats).has("gh_pr_write"))
})
