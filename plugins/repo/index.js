import { relative, resolve } from "node:path"

import { defineTool } from "@deepseek-ai/dsh-tools"

import { lateText } from "../../src/late-text.js"
import { sessionBase } from "../../src/checkpoints.js"
import { projectRoot } from "../../src/skill-switches.js"
import { windowsCommand } from "../../src/strict.js"
import { makeReceipt } from "../../src/receipts.js"
import { createRepo, FOREIGN, redact, RepoError, runner } from "./repo.js"
import { hooksText } from "../../src/git.js"
import { DECLINED, outwardGuard } from "../../src/outward.js"
import { ciCovers, ciDiff, ciText as differences, contentOf, missingChecks, recordCiFailures, recordRan, typed } from "../../src/ci.js"
import { breaks, breaksText } from "../../src/breaks.js"
import { lookFirst, lookText } from "../../src/look-first.js"
import { renames, renameText } from "../../src/renames.js"
import { confirmedCheck } from "../../src/verify.js"

// Harness 2.0 W16, repository tools (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// GROUNDING_AND_CONNECTORS.md §2, WD-19). Reads run freely; branch, commit,
// push and the draft pull request run only after the person approves the exact
// action through DeepSeek Harness's own approval, which asks in Ask mode and
// refuses in Auto, Read only and Full access (approval `never`). Not tools, by
// design: merge, close, delete a branch, force push, comment, release, tag.
// After a draft pull request, its checks are polled by code (no model, no
// spend); a failing check is offered to the head as a step to propose. Off
// unless kriya was started with --repo-tools (KRIYA_REPO_TOOLS=on).

export const name = "kriya-repo"
export const inject = ["tools", "workingDirectory", "systemPrompt"]

const OBJECT = { schema: { type: "object", additionalProperties: true, properties: {} } }
const text = (v) => [{ type: "text", text: v.text ?? JSON.stringify(v) }]

export const POLL_MS = 30_000
export const MAX_FAILURES = 20
export const POLL_LIMIT_MS = 20 * 60_000
const FAILED = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"])
const DONE = new Set([...FAILED, "SUCCESS", "SKIPPED", "NEUTRAL"])

/**
 * The CI loop (§2): `checks()` every `every` ms until every check has
 * finished or `limit` passes; each failing check once, with its failing log
 * lines, to `onFail`. Code only.
 */
export function ciPoller({ checks, logs, onFail, onDone = () => {}, every = POLL_MS, limit = POLL_LIMIT_MS, now = Date.now, setTimer = setTimeout }) {
  const started = now()
  const told = new Set()
  let stopped = false
  let timer
  const tick = async () => {
    if (stopped) return
    let list = []
    try {
      list = (await checks()).checks ?? []
    } catch {
      // Unreachable for now: try again next time
    }
    // Stopped while GitHub answered (the session ended): report nothing more, schedule nothing
    if (stopped) return
    for (const c of list.filter((c) => FAILED.has(String(c.state).toUpperCase()) && !told.has(c.name))) {
      told.add(c.name)
      const id = /\/runs\/(\d+)/.exec(c.link ?? "")?.[1]
      const excerpt = id ? await logs(id).then((l) => l.text, () => "") : ""
      if (stopped) return
      onFail({ name: String(c.name).slice(0, 120), link: c.link, excerpt: excerpt.slice(0, 4000) })
    }
    const finished = list.length > 0 && list.every((c) => DONE.has(String(c.state).toUpperCase()))
    if (finished || now() - started >= limit) {
      stopped = true
      onDone({ finished, checks: list })
      return
    }
    timer = setTimer(tick, every)
    timer?.unref?.()
  }
  timer = setTimer(tick, 0)
  timer?.unref?.()
  return { stop: () => ((stopped = true), clearTimeout(timer)) }
}

/** The CI section's text: failing checks the head should offer the person as a step. */
export function ciText(failures) {
  if (!failures.length) return ""
  return [
    "CI on your draft pull request reported failures (polled by Kriya, reported by GitHub). For each, ask the person whether to add a plan step named exactly as below; plan it only if they say yes:",
    ...failures.map((f) => `- "Fix CI: ${f.name}"${f.excerpt ? `\n${f.excerpt}` : ""}`),
  ].join("\n")
}

const RUN_FIRST = "Run them first"
/** The harness asks the person whether to run CI's missing checks before the push. False with no UI and on no answer */
export async function askChecks(questions, exec, missing) {
  const answer = await questions
    ?.ask({
      agent: exec.agent,
      signal: AbortSignal.any([exec.signal, AbortSignal.timeout(120_000)]),
      questions: [
        {
          id: "kriya-same-as-ci",
          header: "Same as CI",
          question: `CI runs ${missing.length} ${missing.length === 1 ? "command that hasn't" : "commands that haven't"} passed here on these files. Run ${missing.length === 1 ? "it" : "them"} before the push?`,
          detail: `From the project's workflow files:\n${missing.map(typed).join("\n")}`,
          options: [
            { label: RUN_FIRST, description: "In this session's sandbox, one after another. If one fails, nothing is pushed." },
            { label: "Push anyway", description: "CI runs them. You still approve the push itself." },
          ],
        },
      ],
    })
    .catch(() => undefined)
  return answer?.answers?.find((a) => a.id === "kriya-same-as-ci")?.selected?.[0] === RUN_FIRST
}

/**
 * @param {{ cwd: (exec: any) => Promise<string>, approve: (exec: any, reason: string) => Promise<boolean>, readOnly: (exec: any) => boolean, run?: any, started?: number, offerChecks?: (exec: any, missing: any[]) => Promise<boolean>, runCheck?: (exec: any, command: string, root: string) => Promise<{ exitCode: number | null, timedOut: boolean, output: string }>, ci?: (root: string, repo: any) => void }} host
 */
export function repoTools(host) {
  const repoOf = async (exec) => {
    if (!exec.agent) throw new RepoError("This tool needs a session.")
    const root = projectRoot(await host.cwd(exec))
    return { root, repo: createRepo({ root, run: host.run ?? runner() }) }
  }
  // The files this session changed: against its first checkpoint (its builders' too), else nothing
  const sessionChanged = (root, exec, run) => async () => {
    // This session's own start (its header), not when the plugin loaded: another session's checkpoints never count
    const since = exec.agent.session?.header?.createdAt
    const tree = await sessionBase(root, String(exec.agent.id), Number.isFinite(since) ? since : host.started).catch(() => undefined)
    if (!tree) return []
    const changed = (await run("git", ["diff", "--name-only", "-z", tree], root)).stdout.split("\0").filter(Boolean)
    const untracked = (await run("git", ["ls-files", "--others", "--exclude-standard", "-z"], root)).stdout.split("\0").filter(Boolean)
    const fresh = []
    for (const f of untracked) if ((await run("git", ["cat-file", "-e", `${tree}:${f}`], root)).code !== 0) fresh.push(f)
    return [...new Set([...changed, ...fresh])]
  }
  /** H4-10: how this push differs from what CI will do, after the checks the person chose to run. "" with no workflow files */
  const sameAsCi = async (exec, root) => {
    let diff
    try {
      diff = await ciDiff(root)
    } catch (error) {
      return `\n\nKriya couldn't compare this with CI: ${error.message}`
    }
    const missing = missingChecks(diff)
    if (missing.length && host.runCheck && (await host.offerChecks?.(exec, missing))) {
      for (const check of missing) {
        const content = await contentOf(root)
        const result = await host.runCheck(exec, typed(check), root)
        await recordRan(root, typed(check), result.exitCode, { content })
        if (result.exitCode !== 0) throw new RepoError(`Not pushed: CI's \`${typed(check)}\` failed here (${result.timedOut ? "it didn't finish in time" : `exit ${result.exitCode}`}).\n${redact(result.output).slice(-3000)}\nFix it and push again, or let the person choose "Push anyway".`)
      }
      diff = await ciDiff(root)
    }
    const said = differences(diff)
    return said && `\n\n${said}`
  }
  const read = (name, description, parameters, fn, title) =>
    defineTool({
      name,
      description,
      parameters,
      output: { ...OBJECT, render: (_a, v) => text(v) },
      execute: async (args, exec) => fn((await repoOf(exec)).repo, args ?? {}),
      presentCall: (args) => ({ card: "generic", title, kind: "read", rawInput: JSON.stringify(args ?? {}).slice(0, 120) }),
    })
  const NUMBER = { number: { type: "number", description: "The pull request or issue number; the current branch's pull request when left out." } }
  return [
    read("repo_status", "The repository's branch, changed paths, remotes (host and path only) and connection state, with the next action.", {}, (r) => r.status(), "Repository status"),
    read(
      "repo_diff",
      "The diff of the working tree (or the staged changes), at most 60 KB, else the list of files.",
      { staged: { type: "boolean", description: "The staged changes instead." }, paths: { type: "array", items: { type: "string" }, description: "Only these paths." } },
      (r, a) => r.diff(a),
      "Diff"
    ),
    read("repo_log", "The latest commits, one line each (at most 50).", { n: { type: "number", description: "How many, 1 to 50 (default 20)." } }, (r, a) => r.log(a), "Commits"),
    defineTool({
      name: "repo_branch",
      description: "Make and switch to a new branch kriya/<name>. The person approves it; refused with uncommitted changes.",
      parameters: { name: { type: "string", required: true, description: "kriya/<name> or just <name>: 3 to 50 lower-case letters, digits or hyphens." } },
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `On ${v.branch}.` }] },
      async execute(args, exec) {
        const { repo } = await repoOf(exec)
        if (host.readOnly(exec)) throw new RepoError("Read only mode makes no branch.")
        const plan = await repo.planBranch(args?.name)
        if (!(await host.approve(exec, `Make branch ${plan.branch} from ${plan.from} and switch to it${hooksText(plan.hooks)}`))) throw new RepoError(DECLINED)
        return repo.branch(plan.branch, plan.hooks)
      },
      presentCall: (args) => ({ card: "generic", title: "Make a branch", kind: "execute", rawInput: String(args?.name ?? "") }),
    }),
    defineTool({
      name: "repo_commit",
      description: "Commit files this session changed, with a Conventional Commit message (subject at most 72 characters). The person approves it. Never .env files.",
      parameters: {
        paths: { type: "array", required: true, items: { type: "string" }, description: "The files to commit, relative to the repository." },
        message: { type: "string", required: true, description: 'e.g. "fix(auth): refuse expired sessions", then an optional body.' },
      },
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `Committed ${v.commit}.` }] },
      async execute(args, exec) {
        const { root, repo } = await repoOf(exec)
        if (host.readOnly(exec)) throw new RepoError("Read only mode commits nothing.")
        const plan = await repo.planCommit(args ?? {}, sessionChanged(root, exec, host.run ?? runner()))
        if (!(await host.approve(exec, `Commit on ${plan.branch}: "${plan.message.split("\n")[0]}" with ${plan.paths.join(", ")}${hooksText(plan.hooks)}`))) throw new RepoError(DECLINED)
        return repo.commit(plan)
      },
      presentCall: (args) => ({ card: "generic", title: "Commit", kind: "execute", rawInput: String(args?.message ?? "").split("\n")[0] }),
    }),
    defineTool({
      name: "repo_push",
      description: "Push the current kriya/ branch to origin. G-SECRETS checks every outgoing commit first; the person approves the branch and its commits. Never the default branch, never forced.",
      parameters: {},
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `Pushed ${v.pushed}.` }] },
      async execute(_args, exec) {
        const { root, repo } = await repoOf(exec)
        if (host.readOnly(exec)) throw new RepoError("Read only mode pushes nothing.")
        const plan = await repo.planPush()
        const differs = await sameAsCi(exec, root)
        if (!(await host.approve(exec, `Push ${plan.branch} to origin with ${plan.commits.length} commit(s):\n${plan.commits.join("\n")}${differs}${hooksText(plan.hooks)}`))) throw new RepoError(DECLINED)
        return repo.push(plan.branch, plan.hooks)
      },
      presentCall: () => ({ card: "generic", title: "Push", kind: "execute", rawInput: "" }),
    }),
    defineTool({
      name: "pr_create",
      description: "Open a draft pull request from the current kriya/ branch to the default branch. Its body starts with a summary Kriya computes; your notes follow. The person approves it. Kriya then watches its checks.",
      parameters: {
        title: { type: "string", required: true, description: "The pull request's title." },
        notes: { type: "string", description: "Your notes for reviewers: what changed and why." },
      },
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `Draft pull request: ${v.url}. Kriya is watching its checks.` }] },
      async execute(args, exec) {
        const { root, repo } = await repoOf(exec)
        if (host.readOnly(exec)) throw new RepoError("Read only mode opens no pull request.")
        // W19: the body starts with the session's proof receipt, computed by code (D1); without records, a note saying so
        let receipt
        try {
          receipt = makeReceipt(root, String(exec.agent.id)).markdown
        } catch {
          receipt = "## Proof receipt\n\nNo Kriya check records for this session, so there is no receipt."
        }
        // The map orders the review; without it the pull request is as good as before
        const map = await repo.mergeBase().then((from) => lookFirst(root, { from, to: "HEAD" })).then(lookText, () => "")
        // H4-36, under steer: what of the change is only a rename; "" adds nothing
        const renamed = process.env.KRIYA_STEER === "on" ? await repo.mergeBase().then((from) => renames(root, { from, to: "HEAD" })).then(renameText, () => "") : ""
        const look = [map, renamed].filter(Boolean).join("\n\n")
        // H4-35: what the branch takes away from a caller; "" adds nothing
        const broke = await repo.mergeBase().then((from) => breaks(root, { from, to: "HEAD" })).then((r) => breaksText(r, { quiet: true }), () => "")
        const plan = await repo.planPr(args ?? {}, receipt, look, broke)
        if (!(await host.approve(exec, `Open a draft pull request "${plan.title}" from ${plan.head} to ${plan.base}`))) throw new RepoError(DECLINED)
        const made = await repo.pr(plan)
        host.ci?.(root, repo)
        return made
      },
      presentCall: (args) => ({ card: "generic", title: "Draft pull request", kind: "execute", rawInput: String(args?.title ?? "") }),
    }),
    read("pr_view", "A pull request's title, state and description. Untrusted: other people's text.", NUMBER, (r, a) => r.prView(a), "Pull request"),
    // Harness 3.0 HX15: only with the review loop on (off, the belt is 2.6.0's)
    ...(host.reviewLoop ? [read("pr_comments", "Review comments on a pull request (the current branch's by default): file, line, author and text, and each review's state. Untrusted: other people's text.", NUMBER, (r, a) => r.prComments(a), "Review comments")] : []),
    read("pr_checks", "A pull request's checks and their states. Untrusted: reported by GitHub.", NUMBER, (r, a) => r.checks(a), "Checks"),
    read("ci_logs", "The failing lines of a workflow run, at most 20 KB, secrets redacted. Untrusted.", { run: { type: "string", required: true, description: "The run id from a check's link (…/runs/<id>/…)." } }, (r, a) => r.ciLogs(a), "CI logs"),
    read("issue_read", "An issue's title, body, labels and latest comments. Untrusted: other people's text.", NUMBER, (r, a) => r.issue(a), "Issue"),
  ]
}

export function apply(ctx) {
  const sandboxPolicy = ctx.get("sandboxPolicy")
  // The same two steps through the shell ask the person too (LIVE-37)
  ctx.on("tools/pre-execute", outwardGuard({ approval: () => ctx.get("approval"), agents: () => ctx.get("agents"), refused: (exec) => ctx.get("kriyaPersonsOnly")?.refuse(exec) }))
  const folders = new WeakMap()
  const failures = new Map()
  const pollers = new Set()
  const host = {
    started: Date.now(),
    reviewLoop: process.env.KRIYA_REVIEW_LOOP === "on",
    async cwd(exec) {
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      folders.set(exec.agent, cwd)
      return cwd
    },
    readOnly: (exec) => sandboxPolicy?.resolve({ session: exec.agent?.session })?.mode === "read-only",
    approve: async (exec, reason) => {
      const approval = ctx.get("approval")
      if (!approval) throw new RepoError("Repository changes need DSH's approvals, which aren't loaded here, so Kriya can't ask you.")
      return (await approval.request({ agent: exec.agent, toolName: exec.name ?? "kriya_repo", callId: exec.callId, reason, signal: exec.signal })) === "allowed-once"
    },
    // Only where the person is asked: elsewhere the push itself is refused
    offerChecks: async (exec, missing) => ctx.get("approval")?.effectivePolicy(exec.agent.session) === "ask" && askChecks(ctx.get("userQuestions"), exec, missing),
    // Under the session's sandbox, the way the person's own check runs
    async runCheck(exec, command, workdir) {
      const policy = sandboxPolicy?.resolve({ session: exec.agent.session })
      const shell = ctx.get("shell")
      const spec = shell.resolve({ command: windowsCommand(command, { shell: shell.pwshPath, policy }), workdir, timeoutMs: 15 * 60_000, dshEnv: ctx.get("shellEnv").collect(exec), ...(policy !== undefined && { sandboxPolicy: policy }), signal: exec.signal })
      const result = await (await shell.execute(spec)).result()
      return { exitCode: result.exitCode, timedOut: result.timedOut, output: [result.stdout.text, result.stderr.text].filter(Boolean).join("\n") }
    },
    ci(root, repo) {
      // A new draft pull request starts its own list: an earlier one's failures aren't this one's
      failures.delete(root)
      const poller = ciPoller({
        checks: () => repo.checks(),
        logs: (id) => repo.ciLogs({ run: id }),
        onFail: (f) => {
          const list = [...(failures.get(root) ?? []), f].slice(-MAX_FAILURES)
          failures.delete(root)
          failures.set(root, list)
          if (failures.size > 50) failures.delete(failures.keys().next().value)
        },
        onDone: ({ finished, checks }) => {
          pollers.delete(poller)
          // H4-10: the next push says which jobs failed only there
          if (finished) recordCiFailures(root, checks.filter((c) => FAILED.has(String(c.state).toUpperCase())).map((c) => c.name))
        },
      })
      pollers.add(poller)
    },
  }
  for (const tool of repoTools(host)) ctx.tools.register(tool)
  // H4-10: what the agent and Kriya's own check ran here, if CI runs it too; the files as they were before it began
  const before = new WeakMap()
  const ranBy = async (exec) => {
    if (!exec?.agent || !["bash", "pwsh", "kriya_verify"].includes(exec.name)) return undefined
    const cwd = await host.cwd(exec)
    const root = projectRoot(cwd)
    const check = exec.name === "kriya_verify" ? confirmedCheck(cwd) : undefined
    const command = check ? check.command : exec.arguments?.command
    const dir = relative(root, check?.auto ? root : resolve(cwd, String(exec.arguments?.workdir ?? ""))).replaceAll("\\", "/")
    return command && !dir.startsWith("..") && ciCovers(root, command, dir).length ? { root, command, dir, content: await contentOf(root) } : undefined
  }
  ctx.on("tools/pre-execute", async (exec, next) => {
    const ran = await ranBy(exec).catch(() => undefined)
    if (ran) before.set(exec, ran)
    return next()
  })
  ctx.on("tools/result", (exec, result) => {
    const ran = before.get(exec)
    const v = result?.value ?? {}
    // A command still running in the background has no exit code yet
    const code = exec?.name === "kriya_verify" ? { pass: 0, fail: 1 }[v.status] : v.exitCode
    // A check that ran only the tests near the change isn't the whole command
    if (ran && Number.isInteger(code) && (v.command ?? ran.command) === ran.command) recordRan(ran.root, ran.command, code, ran).catch(() => {})
  })
  lateText(ctx, {
    name: "kriya:ci",
    order: 10264,
    text: ({ scope }) => {
      const cwd = scope && (folders.get(scope) ?? scope.session?.header?.cwd)
      return cwd ? ciText(failures.get(projectRoot(cwd)) ?? []) : ""
    },
  })
  ctx.effect(() => () => pollers.forEach((p) => p.stop()), "kriya-repo: stop")
}

export { FOREIGN, redact }
