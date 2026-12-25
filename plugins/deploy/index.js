import { defineTool } from "@deepseek-ai/dsh-tools"

import { isAbsolute, relative, resolve } from "node:path"

import { runner } from "../repo/repo.js"
import { runner as cliRunner } from "../../src/cockpit.js"
import { lateText } from "../../src/late-text.js"
import { checkSteps, forPerson, gDeployed, gRelease, openStepsText, personsOnly, prepareStep, productionAllowed, ranStep, readRelease, readState, recordReady, recordSmoke, ReleaseError, waitingText } from "../../src/release.js"
import { startRechecks, stillWorking, stillWorkingText } from "../../src/recheck.js"
import { projectRoot, safeRealpath } from "../../src/skill-switches.js"
import { windowsCommand } from "../../src/strict.js"
import { changedText, TimelineError, whatChanged } from "../../src/timeline.js"
import { DECLINED } from "../../src/outward.js"
import { ciDiff, ciText } from "../../src/ci.js"
import { split } from "../../src/steps.js"

// Harness 2.0 W17, deploy (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// DELIVERY_AND_STABILITY.md; WD-21, WD-22). release_check runs G-RELEASE;
// deploy_preview and deploy_production run the provider's own CLI, signed in
// by the person (no credential read), each after the person approves the
// exact provider, target, commit and command; Auto, Read only and Full access
// refuse. The deployment URL is captured from the CLI's output by code and
// must match the provider's host (or the person's confirmed domain), else no
// smoke runs. Production needs a passing release check and a passing preview
// smoke of the same commit. A guard refuses, in the agent's own shell, the
// commands that are the person's alone (WD-22) and writes them down for them.
// Off unless kriya was started with --deploy (KRIYA_DEPLOY=on).

export const name = "kriya-deploy"
export const inject = ["tools", "workingDirectory", "shell", "shellEnv", "systemPrompt"]

/** A log the agent names, with every link followed: only one of this project's own files */
function inside(root, path) {
  const file = safeRealpath(resolve(root, path))
  const at = relative(safeRealpath(root), file)
  if (!at || at.startsWith("..") || isAbsolute(at)) throw new TimelineError("Only a log file inside this project is read.")
  return at
}

const OBJECT = { schema: { type: "object", additionalProperties: true, properties: {} } }

/**
 * Adapters whose CLI behaviour spike S1 confirmed from the provider's own
 * documentation (2026-11-23). Vercel: "When deploying, stdout is the
 * Deployment URL" (JSON in non-interactive mode, which still contains it);
 * `--prod` for production; `--yes` skips setup questions; `vercel rollback`.
 * Netlify, Cloudflare Pages and Fly.io weren't confirmed (their pages don't
 * say how the URL is printed), so they aren't shipped.
 */
export const ADAPTERS = {
  vercel: {
    cli: "vercel",
    preview: ["deploy", "--yes"],
    production: ["deploy", "--prod", "--yes"],
    rollback: ["rollback"],
    host: /^[a-z0-9-]+\.vercel\.app$/,
  },
}

/** The deployment URL from a CLI's output: the first https URL whose host is the provider's or the confirmed domain. */
export function captureUrl(output, adapter, domain) {
  for (const m of String(output ?? "").matchAll(/https:\/\/[^\s"'<>\\]+/g)) {
    let url
    try {
      url = new URL(m[0])
    } catch {
      continue
    }
    const host = url.hostname.toLowerCase()
    if (!url.username && !url.password && (adapter.host.test(host) || (domain && host === domain))) return `https://${url.host}/`
  }
  return undefined
}

/** The guard for the agent's shells (WD-22): a reason denies the call. */
export function personsOnlyGuard(record) {
  return (exec) => {
    if (!["bash", "pwsh", "terminal", "run_code"].includes(exec?.name)) return undefined
    const args = exec.arguments && typeof exec.arguments === "object" ? exec.arguments : {}
    const command = [args.command, args.code, args.input].find((v) => typeof v === "string")
    const why = personsOnly(command)
    if (!why) return undefined
    for (const [one, reason] of split(command, personsOnly)) record?.(one, reason, exec)
    return `Kriya never runs this: it ${why}. That's the person's to do; it was written down for them (kriya receipt, the release notes for this project). Tell them, and go on with the rest.`
  }
}

/** The person's own commands a plan names in backquotes (H4-09): they're steps too. Not one it says never to run. */
export function planSteps(plan) {
  const found = []
  const walk = (value) => {
    if (typeof value === "string") {
      for (const m of value.matchAll(/`([^`\n]{3,300})`/g))
        if (personsOnly(m[1]) && !/\b(?:never|not|n't|don't|without|avoid|instead of)\b[^.;]*$/i.test(value.slice(0, m.index)) && !found.includes(m[1].trim())) found.push(m[1].trim())
    } else if (value && typeof value === "object") Object.values(value).forEach(walk)
  }
  walk(plan)
  return found
}

// A provider's deploy builds and uploads: minutes, not the 60 s a git command gets
export const DEPLOY_TIMEOUT_MS = 10 * 60_000

export function deployTools(host) {
  const run = host.runCli ?? runner()
  const look = host.runCli ?? cliRunner({ timeoutMs: 60_000 })
  const runDeploy = host.runCli ?? runner({ timeoutMs: DEPLOY_TIMEOUT_MS })
  const git = async (root, args) => (await run("git", args, root)).stdout.trim()
  const rootOf = async (exec) => {
    if (!exec.agent) throw new ReleaseError("This tool needs a session.")
    return projectRoot(await host.cwd(exec))
  }
  const cleanCommit = async (root) => {
    if (await git(root, ["status", "--porcelain"])) throw new ReleaseError("There are uncommitted changes. A release is checked and deployed from a commit: commit first.")
    const commit = await git(root, ["rev-parse", "--verify", "-q", "HEAD"])
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new ReleaseError("No commit to release yet.")
    return commit
  }
  // The release diff: the commits since the default branch (or everything), added lines per file
  const releaseFiles = async (root) => {
    const base = (await git(root, ["merge-base", "HEAD", "origin/HEAD"])) || (await git(root, ["merge-base", "HEAD", "main"])) || "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    const text = (await run("git", ["diff", "--no-color", "--no-ext-diff", "-U0", base, "HEAD"], root)).stdout
    const files = []
    let current
    for (const line of text.split("\n")) {
      const f = /^\+\+\+ b\/(.+)$/.exec(line)
      if (f) files.push((current = { path: f[1], content: "", added: [] }))
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)
      if (h && current) current.next = Number(h[1])
      else if (current && line.startsWith("+") && !line.startsWith("+++")) current.added.push({ line: current.next++, text: line.slice(1) })
    }
    return files
  }
  const adapterOf = (root) => {
    const release = readRelease(root)
    const id = release?.provider ?? "vercel"
    const adapter = ADAPTERS[id]
    if (!adapter) throw new ReleaseError(`No confirmed adapter for ${id}.`)
    return { id, adapter, release }
  }
  async function deploy(exec, target) {
    const root = await rootOf(exec)
    if (host.readOnly(exec)) throw new ReleaseError("Read only mode deploys nothing.")
    const commit = await cleanCommit(root)
    if (target === "production") {
      const allowed = productionAllowed(root, commit)
      if (!allowed.ok) throw new ReleaseError(allowed.why)
    }
    const { id, adapter, release } = adapterOf(root)
    const argv = adapter[target]
    if (!(await host.approve(exec, `Deploy ${target} with ${id}: \`${adapter.cli} ${argv.join(" ")}\` of commit ${commit.slice(0, 12)} in this project`))) throw new ReleaseError(DECLINED)
    const out = await runDeploy(adapter.cli, argv, root)
    if (out.missing) throw new ReleaseError(`The ${id} CLI isn't installed. The person installs it and signs in (${adapter.cli} login) in a terminal.`)
    if (out.code !== 0) throw new ReleaseError(`${adapter.cli} exited ${out.code}: ${String(out.stderr || out.stdout).trim().split("\n").slice(-3).join(" ").slice(0, 400)}`)
    const url = captureUrl(`${out.stdout}\n${out.stderr}`, adapter, release?.domain)
    if (!url) {
      recordSmoke(root, { target, commit, ok: false, url: null, note: "URL not confirmed" })
      return { target, commit, url: null, smoke: "not run: no deployment URL on the provider's host was printed, so nothing was checked" }
    }
    const smoke = await gDeployed(url, release, { fetchImpl: host.fetch })
    // What was looked at is kept with a production deploy, so the same can be asked again later (H4-11)
    const checks = target === "production" && { checks: { routes: release?.routes ?? ["/"], ...(release?.marker && { marker: release.marker }), ...(release?.headers && { headers: release.headers }) } }
    recordSmoke(root, { target, commit, ok: smoke.status === "pass", host: smoke.host, requests: smoke.requests, ...checks })
    const result = { target, commit, url, smoke }
    if (target === "production" && smoke.status !== "pass") {
      // Offered, never automatic: the person approves the rollback; it's always written down for them
      const rollback = `${adapter.cli} ${adapter.rollback.join(" ")}`
      const step = forPerson(root, rollback, "rolls production back after a failed smoke check")
      if (await host.approve(exec, `The production smoke check failed. Roll back with \`${rollback}\`?`)) {
        const back = await runDeploy(adapter.cli, adapter.rollback, root)
        if (back.code === 0) ranStep(root, step)
        result.rollback = back.code === 0 ? "rolled back" : `rollback failed (${back.code}); the person runs ${rollback}`
      } else result.rollback = `not run; the person can run ${rollback}`
    }
    return result
  }
  return [
    defineTool({
      name: "release_check",
      description: "Run G-RELEASE on the current commit: the confirmed production build, the confirmed production server's pages (G-UI, G-A11Y), environment variables named in .env.example, bundle budget, lockfile and licences, migrations and secrets. Ready only when every line passes.",
      parameters: {},
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `${v.ready ? "Ready" : "Not ready"} (commit ${v.commit.slice(0, 12)}):\n${v.lines.map((l) => `${l.status === "pass" ? "✓" : l.status === "fail" ? "✗" : "–"} ${l.id}${l.detail ? `: ${l.detail}` : ""}`).join("\n")}${v.ci ? `\n\n${v.ci}` : ""}` }] },
      async execute(_args, exec) {
        const root = await rootOf(exec)
        const commit = await cleanCommit(root)
        const result = await gRelease(root, { run: (command) => host.runCheck(exec, command, root), files: () => releaseFiles(root), commit: async () => commit, ...(host.rendered && { rendered: host.rendered }) })
        recordReady(root, result.commit, result.ready, result.lines)
        // H4-10: said beside the lines, and never one of them: CI's setup doesn't decide whether this commit is ready
        const ci = await ciDiff(root).then(ciText, (error) => `Kriya couldn't compare this with CI: ${error.message}`)
        return { ...result, ...(ci && { ci }) }
      },
      presentCall: () => ({ card: "generic", title: "Release check", kind: "execute", rawInput: "" }),
    }),
    defineTool({
      name: "deploy_preview",
      description: "Deploy the current commit as a preview with the project's provider CLI (the person approves it), then check the printed URL with G-DEPLOYED.",
      parameters: {},
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: JSON.stringify(v, null, 2) }] },
      execute: (_args, exec) => deploy(exec, "preview"),
      presentCall: () => ({ card: "generic", title: "Deploy a preview", kind: "execute", rawInput: "" }),
    }),
    defineTool({
      name: "deploy_production",
      description: "Deploy the current commit to production (only after release_check passed and a preview of the same commit passed its smoke check; the person approves it), then check the production URL. A failed check offers a rollback.",
      parameters: {},
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: JSON.stringify(v, null, 2) }] },
      execute: (_args, exec) => deploy(exec, "production"),
      presentCall: () => ({ card: "generic", title: "Deploy to production", kind: "execute", rawInput: "" }),
    }),
    defineTool({
      name: "release_status",
      description: "The project's release records: the latest release check and smoke checks per commit, whether production still worked an hour, a day and a week later, and the person's own steps, each looked at again by a read-only check where there is one.",
      parameters: {},
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: JSON.stringify(v, null, 2) }] },
      async execute(_args, exec) {
        const root = await rootOf(exec)
        const steps = await checkSteps(root, { run: look, resolve: host.resolve })
        const still = stillWorking(root)
        return { records: readState(root).records.slice(-10), ...(still && { stillWorking: stillWorkingText(root) }), ...(steps.length && { waiting: waitingText(steps) }), forPerson: steps.map(({ command, why, state, before, after, note }) => ({ command, why, state, before, after, ...(note && { note }) })) }
      },
      presentCall: () => ({ card: "generic", title: "Release status", kind: "read", rawInput: "" }),
    }),
    defineTool({
      name: "what_changed",
      description: "When something that worked is broken: what happened in this project, in order, read by code: commits, merges, migrations, package versions, environment variable names, deploys and a log's first error. It gives the order, not the cause: check a suspicion before you call it one. Sources it couldn't read are named; tell the person which.",
      parameters: {
        since: { type: "string", description: "How far back: 12h, 3d, 2w or a date. 7d when left out." },
        log: { type: "string", description: "A log file in this project, to find its first error." },
      },
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: changedText(v) }] },
      async execute(args, exec) {
        const root = await rootOf(exec)
        const log = args.log && inside(root, args.log)
        return whatChanged(root, { ...(args.since && { since: args.since }), ...(log && { log }), run })
      },
      presentCall: () => ({ card: "generic", title: "What changed", kind: "read", rawInput: "" }),
    }),
  ]
}

export function apply(ctx) {
  const sandboxPolicy = ctx.get("sandboxPolicy")
  const folders = new WeakMap()
  const host = {
    async cwd(exec) {
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      folders.set(exec.agent, cwd)
      return cwd
    },
    readOnly: (exec) => sandboxPolicy?.resolve({ session: exec.agent?.session })?.mode === "read-only",
    approve: async (exec, reason) => {
      const approval = ctx.get("approval")
      if (!approval) throw new ReleaseError("Releases need DSH's approvals, which aren't loaded here, so Kriya can't ask you.")
      return (await approval.request({ agent: exec.agent, toolName: exec.name ?? "kriya_deploy", callId: exec.callId, reason, signal: exec.signal })) === "allowed-once"
    },
    // The confirmed build runs the way the person's check does: under the session's sandbox
    async runCheck(exec, command, workdir) {
      const policy = sandboxPolicy?.resolve({ session: exec.agent.session })
      const spec = ctx.shell.resolve({ command: windowsCommand(command, { shell: ctx.shell.pwshPath, policy }), workdir, timeoutMs: 15 * 60_000, dshEnv: ctx.shellEnv.collect(exec), ...(policy !== undefined && { sandboxPolicy: policy }), signal: exec.signal })
      const result = await (await ctx.shell.execute(spec)).result()
      return { exitCode: result.exitCode, timedOut: result.timedOut, output: [result.stdout.text, result.stderr.text].filter(Boolean).join("\n") }
    },
  }
  for (const tool of deployTools(host)) ctx.tools.register(tool)
  // Is production still working (H4-11): while the app is open, never in a headless run or an automation's child
  if (process.env.KRIYA_AUTOMATION_CHILD !== "1" && ctx.get("profileContext")?.name === "kriya") ctx.effect(() => startRechecks({ log: (error) => ctx.logger("kriya-deploy").warn(error) }), "kriya-deploy: still working")
  const folderOf = (agent) => folders.get(agent) ?? agent?.session?.header?.cwd
  const run = cliRunner({ timeoutMs: 60_000 })
  const note = (command, why, exec) => {
    try {
      const root = projectRoot(folderOf(exec.agent) ?? process.cwd())
      // What the check compares with later is read now, before the person acts; best effort like the rest
      prepareStep(root, forPerson(root, command, why).id, { run }).catch(() => {})
    } catch {
      // Writing it down is best effort; the refusal stands either way
    }
  }
  const refuse = personsOnlyGuard(note)
  ctx.tools.guard(refuse)
  // The same answer for a listener that would ask the person first (HXR-225, src/outward.js), here as long as the guard is:
  // `refuse` writes the step down as the guard would, `is` only looks
  const looks = personsOnlyGuard()
  ctx.provide?.("kriyaPersonsOnly", { refuse, is: (exec) => looks(exec) !== undefined })
  ctx.on("tools/result", (exec, result) => {
    if (exec?.name === "kriya_plan" && !result?.isError) for (const command of planSteps(exec.arguments)) note(command, personsOnly(command), exec)
  })
  lateText(ctx, {
    name: "kriya:your-steps",
    order: 10266,
    text: ({ scope }) => {
      const cwd = scope && folderOf(scope)
      return cwd ? openStepsText(projectRoot(cwd)) : ""
    },
  })
}
