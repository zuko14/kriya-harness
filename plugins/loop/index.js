import { activeBuilders, runningBuilders, runningTurns, tighten } from "../../src/budget-settings.js"
import { digest } from "../../src/local-transaction.js"
import { boundary } from "../../src/decision-replay.js"
import { overlapFor } from "../../src/result-overlap.js"
import { createUserMessage } from "@deepseek-ai/dsh-llm"
import { defineTool } from "@deepseek-ai/dsh-tools"

import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"

import { personWords, topAgent, wordsEnv } from "../../src/auto-safety.js"
import { blindReviewer, WHOLE_ANSWER } from "../../src/blind-review.js"
import { cartridgeSource, ROLES, selectCartridge } from "../../src/cartridges.js"
import { FOLDER, mediaMeta, saveMedia } from "../../src/connector-media.js"
import { pinFor } from "../../src/crew.js"
import { checkpoint, restoreTree, snapshot, trackedRoot, treeChanges, treeFileDiff } from "../../src/checkpoints.js"
import { dataGuard, pruneData } from "../../src/data-undo.js"
import { autoEffort, noteRequest } from "../../src/effort.js"
import { MAX_PARTS, MIN_PARTS, runSwarm, swarmReport, SwarmError, trackSwarm } from "../../src/swarm.js"
import { ALL_MODE_TOOLS, chosenWork, leanKeepsForModes, leanModeDeny, modeNeeds, modeOf, modes3On, pickWork, planningCapacity, requestOf, workAllows, workDeny, workForMessage, workGuidance, workModesOn, workOf, workPolicy } from "../../src/work.js"
import { reportOnly } from "../../src/report-only.js"
import { exitNotice, exitSession } from "../../src/exit-checks.js"
import { flakyText, offerAlone, RERUN_ALONE, rerunAlone } from "../../src/flaky.js"
import { checkFindings, inScope, missingSections, NO_FINDINGS, parseFindings, parseReferences, PLAN_SECTIONS } from "../../src/mode-catalog.js"
import { exportedFunctions, isTest } from "../../src/sentinel.js"
import { readState as releaseState } from "../../src/release.js"
import { architectStep,
  cascadeTierFor,
  criticTier,
  DESIGN_ROLES,
  escalateAfterFromEnv, limitedModels, orchestraFromEnv, sessionOrchestrated, tierFor, workerRateLimit } from "../../src/orchestra.js"
import { linkChild, noteCall, noteInlined } from "../../src/usage.js"
import { record, recordedPath, redact } from "../../src/runrecord.js"
import { cacheTracker, collectSections } from "../../src/cache-tracker.js"
import { changeNotes, decide, learnBuilders, learnRuns, NoteError, notesFile, notesText, readNotes, sessionMarks, symbolsAt, touch } from "../../src/decisions.js"
import { chosen, journalText, readJournal, turnEnded } from "../../src/journal.js"
import { askLeft, leave, leftCard, leftOff } from "../../src/left.js"
import { markSessionUntrusted, noteToolResult } from "../../src/memory-local.js"
import { checkEnv, copyShell, useShell } from "../../src/ready.js"
import { ALWAYS_CHARS, compactionDigest, constraintsOf } from "../../src/digest.js"
import { changeSizes } from "../../src/changes.js"
import { diagnosticsHook } from "../../src/diagnostics.js"
import { readDedup } from "../../src/read-cache.js"
import { mapWanted, repoMaps } from "../../src/repo-map.js"
import { builderLineage, builderSpend, markLedger, readLedger } from "../../src/activity-stats.js"
import { cohort, chooseLevel, costLine, readStats, recordCost, recordOutcome as recordRouteOutcome, staticLevel, statsKey, writeStats } from "../../src/route-policy.js"
import { shapeShell } from "../../src/shell-output.js"
import { firstFailure, shapeTestOutput } from "../../src/test-shape.js"
import { unrunCommand } from "../../src/commands.js"
import { repairHook, visionHook } from "../../src/tool-repair.js"
import { catalogSnapshot, compactSkillCatalog } from "../../src/local-skills.js"
import { hiddenByLead, searchTool, waiting } from "../../src/tool-search.js"
import { bestOfNReport, candidateCount, HAND_OFF_AT, runBestOfN } from "../../src/best-of-n.js"
import {
  CASCADE_GUIDANCE,
  REPORT_CHARS,
  REPORT_GUIDANCE,
  SCOUT_CALLS,
  SCOUT_MINUTES,
  SCOUT_STEPS,
  scoutDossier,
  scoutPrompt,
} from "../../src/scout.js"
import { inlineSkills, MAX_INLINE_BODY } from "../../src/intent.js"
import { namedCheck, namedNotice, noteNamed, readNamed } from "../../src/named.js"
import { contractSlices, CONTRACT_NAMES } from "../../src/contracts.js"
import { recordOutcome } from "../../src/outcomes.js"
import { bindPlan, checkPlanAllowed, currentMilestone, MAX_MILESTONES, milestonesText, readMilestones, saveMilestones, syncMilestones } from "../../src/milestones.js"
import { REQUIRED, runGates } from "../../src/gates/index.js"
import { scopedResources } from "../../src/gates/tenant.js"
import { boundedReview, incompleteDiff, critiquePrompt, DIFF_CHARS, diffExcerpt, readDefects, reviewEntry, takesInOrder } from "../../src/critic.js"
import { rankSkills } from "../../src/intent.js"
import {
  budgetStops,
  continueCap,
  continueDecision,
  continuePrompt,
} from "../../src/continue.js"
import {
  cascadeLeadDeny,
  heavyFamilies,
  toolIntent,
  isLocalModel,
  LEAN_GUIDANCE,
  LEAN_READ_LINES,
  leanAgent,
  leadBelt,
  leanDeny,
  smartLean,
  searchableBuiltins,
} from "../../src/lean.js"
import { dailyCap, spendGuard } from "../../src/spend.js"
import { git } from "../../src/git.js"
import { kriyaHome } from "../../src/paths.js"
import {
  advicePrompt,
  contextPack,
  diagnosePrompt,
  headBudget,
  headCall,
  LOCAL_LEAD_GUIDANCE,
  parseHeadPlan,
  planPrompt,
} from "../../src/local-lead.js"
import { fingerprint, takeQuestion, waitForReload } from "../../src/explore.js"
import { readStack } from "../../src/stack.js"
import { builderLimits, loopStateText, MAX_STEPS, nextStep, planStatus, readPlan, runStep, savePlan, seededPlan, stepLabel, writeSnapshot } from "../../src/loop.js"
import { blastRadius, blindSpot, impact, impactText, importers, importGraph, insideFolder, MAX_READ_LINES, outline, projectPath, ReconError, readPage } from "../../src/recon.js"
import { confirmedRules } from "../../src/rules.js"
import { noteEditing, projectRoot } from "../../src/skill-switches.js"
import { parseable, python, TASK_KINDS, windowsCommand } from "../../src/strict.js"
import { compactions, lateText } from "../../src/late-text.js"
import { findingsNow, describe as describeBehaviour, proposeStarter, readDraft, useStarter, writeDraft } from "../../src/starter.js"
import { checkFiles, confirmedCheck, currentVerdict, discoverChecks, holdInvariants, normalStep, originalsRoot, readProgress, trimOutput, VerifyError, verifyStep, workTree, writeProgress } from "../../src/verify.js"

// The Kriya loop, node half (H14a; KRIYA_LOOP.md in the Kriya repository):
// `kriya_verify` runs the project's confirmed check and reports pass, fail
// or blocked from its exit code. It takes no command: the person confirmed
// the check with `kriya verify use`, so the model can neither change what
// "passing" means nor run anything it couldn't run with bash. The command
// runs the way DSH's own bash tool runs one: in the session's folder,
// under the session's standing sandbox policy, through ctx.shell.
// Before every tool call that can change files, the working tree is saved
// as a checkpoint on Kriya's own git ref (src/checkpoints.js, H14b), so
// `kriya undo` goes back one step; not in Read only, where nothing changes.
// Off unless kriya was started with --loop (the bundle row's switch).
// Loop v2 (KRIYA_LOOP_V2=on, `--loop-v2`; KRIYA_LOOP_V2.md): plan steps
// name the steps they need, failures carry a class, a pass that changed
// tests must hold on the originals, a worse attempt is set aside, and the
// person's confirmed rules reach the builders. Off, everything is as v1.
// The loop guard (KRIYA_LOOP_GUARD=on, `--loop-guard`): an agent stopping with
// plan steps still to do is sent back; a step stops spending builders when
// more can't help; a builder that died on an error isn't an attempt; and a
// resumed step keeps its last failure. Off, none of it happens.
// The strict loop (includes the guard): the task contract,
// the fast rungs before the person's check, weakened tests and silenced
// compilers refused, bug fixes proved red then green, a step as one
// transaction. Recon: code_outline, code_impact and bounded
// reads. JIT tools: a builder gets browser and reverse-
// engineering tools only when its step needs them, and a hint of the skills
// that fit. All off by default.

export const name = "kriya-loop"
/** Whether a folder is inside a git work tree (a .git folder or file here or above); no folder counts as yes */
export function inGitRepo(dir) {
  if (!dir) return true
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true
    if (dirname(d) === d) return false
  }
}

export const inject = ["tools", "shell", "workingDirectory", "shellEnv", "systemPrompt"]

// Long enough for a real test suite; DSH's executor kills it after this
const TIMEOUT_MS = 10 * 60_000

// DSH's tools that can change files: fs write and edit, the shells, and
// code runs (PTC, workflows)
/** Runs one command in the session's own sandbox for the plan's checks and gates; `cap`: the longest limit DSH takes itself */
export const commandRunner = (ctx, sandboxPolicy, cap = TIMEOUT_MS) =>
  async function run(command, exec, workdir, { timeoutMs = cap } = {}) {
    // In a set-up worktree (src/ready.js), the variables its recipe names: DSH's shell drops the ones named like a secret
    const vars = checkEnv()
    // DSH caps a command's own limit, so a longer one (a gate's --timeout-min) is ours: aborting stops the same process tree
    const own = timeoutMs > cap ? AbortSignal.timeout(timeoutMs) : undefined
    const basePolicy = sandboxPolicy?.resolve({ session: exec.agent.session })
    // Bind the active disposable originals copy as workspaceRoot so Linux bwrap
    // exposes it instead of masking /tmp with a fresh tmpfs (and keeps the real root read-only).
    const copyRoot = basePolicy?.mode === "workspace-write" ? originalsRoot(workdir) : undefined
    const policy = copyRoot ? { ...basePolicy, workspaceRoot: copyRoot } : basePolicy
    const spec = ctx.shell.resolve({
      command: windowsCommand(command, { shell: ctx.shell.pwshPath, policy }),
      workdir,
      timeoutMs: Math.min(timeoutMs, cap),
      ...(own && { onExpiry: "none" }),
      ...(vars && { env: vars }),
      dshEnv: ctx.shellEnv.collect(exec),
      ...(policy !== undefined && { sandboxPolicy: policy }),
      signal: own ? AbortSignal.any([exec.signal, own]) : exec.signal,
    })
    const result = await (await ctx.shell.execute(spec)).result()
    const expired = Boolean(own?.aborted) && !exec.signal.aborted
    return {
      exitCode: result.exitCode,
      timedOut: result.timedOut || expired,
      aborted: result.aborted && !expired,
      output: [result.stdout.text, result.stderr.text].filter(Boolean).join("\n"),
    }
  }

export const FILE_TOOLS = new Set(["write", "edit", "bash", "pwsh", "run_code", "workflow"])

/** What a checkpoint is called: the tool and what it was about to do */
export function checkpointLabel(exec) {
  const args = exec.arguments && typeof exec.arguments === "object" ? exec.arguments : {}
  const about = [args.description, args.path, args.file_path, args.command].find((v) => typeof v === "string" && v.trim())
  return `before ${exec.name}${about ? `: ${about}` : ""}`
}

/**
 * The pre-execute hook: a checkpoint before a file-changing call, one at a
 * time per folder (they share Kriya's index), then the call. A checkpoint
 * that fails is logged and the call goes ahead: it's a safety net, not a gate.
 * @param {{ cwd: (exec: any) => Promise<string>, readOnly: (exec: any) => boolean, save?: typeof checkpoint, saved?: (exec: any, taken: any) => void, warn: (text: string) => void }} host
 */
export function checkpointHook(host) {
  const save = host.save ?? checkpoint
  const queues = new Map()
  return async (exec, next) => {
    if (FILE_TOOLS.has(exec.name) && exec.agent && !host.readOnly(exec)) {
      try {
        const cwd = await host.cwd(exec)
        const previous = queues.get(cwd) ?? Promise.resolve()
        const mine = previous.then(() => save(cwd, String(exec.agent.id), checkpointLabel(exec)))
        queues.set(cwd, mine.catch(() => {}))
        const taken = await mine
        host.saved?.(exec, taken)
      } catch (error) {
        host.warn(`no checkpoint before ${exec.name}: ${error?.message ?? error}`)
      }
    }
    return next()
  }
}

export const GUIDANCE =
  "This project has a verify step. After you change files for a step of the task, call kriya_verify " +
  "with a short step label. Only its result says whether the work passes: never say tests pass, " +
  "or that the task is done, without a passing kriya_verify. On a failure, fix the cause using the " +
  "output and call it again; after the last attempt the step is blocked: stop, and tell the person " +
  "what failed and why.\n\n" +
  `For a task with several parts, plan first: call kriya_plan with the goal and at most ${MAX_STEPS} ordered steps ` +
  "(each a title, done_when and the files it touches), then call kriya_step for step 1, 2, … in order. " +
  "kriya_step has a fresh agent build the step and the harness check it, retrying with the error; " +
  "don't redo a step's work yourself. If a step is blocked, stop and report it. End with each step's result."

export const GUIDANCE_V2 =
  " Give each step `after`: the numbers of the earlier steps it needs (none for a step that needs nothing); " +
  "a step whose needed step is blocked is skipped, so the others still run."

const MUTANTS = "mutants"

function testSummary(tests) {
  if (!tests) return ""
  const counts = ["passed", "failed", "skipped"].filter(k => tests[k] != null).map(k => tests[k] + " " + k)
  if (tests.packages) counts.push(tests.packages + " packages ok")
  return " " + tests.runner + ": " + (counts.join(", ") || "counts unavailable") + "." + (tests.warning ? " Warning: " + tests.warning + "." : "")
}

function present(value) {
  switch (value.status) {
    case "not configured":
      return [
        "No check is confirmed for this project, so nothing was run and the work is not checked.",
        value.suggestions.length
          ? `The person can confirm one with \`kriya verify use <number>\`:\n${value.suggestions.map((s, i) => `${i + 1}. ${s.command} (${s.source})`).join("\n")}`
          : "The project defines no check the harness recognises; the person can set one with `kriya verify use \"<command>\"`.",
        value.starter && `Kriya kept ${value.starter} thing${value.starter === 1 ? "" : "s"} this project did before your first change, which could be its check. Only the person can confirm them: \`kriya verify starter use\` in their terminal (\`kriya verify starter\` would look again, at the files as they are now).`,
        value.findings?.length && `Kriya's detectors found in the changed files (this is no pass and no fail):\n${value.findings.map((f) => `- ${f}`).join("\n")}`,
        "Tell the person this; don't claim the work passes.",
      ]
        .filter(Boolean)
        .join("\n")
    case "rerun alone":
      return value.text
    case "blocked":
      return `Step "${value.step}" is blocked: \`${value.command}\` failed ${value.attempts === undefined ? "" : `on all ${value.attempts} runs `}and isn't run again. Stop and tell the person what failed.${value.output ? `\n\n${value.output}` : ""}`
    case "pass":
      if (value.red) return "Spec tests failed as expected. Run the whole check successfully before claiming verification."
      return `Step "${value.step}" passes: \`${value.command}\` exited 0.${testSummary(value.tests)} Session verdict: ${value.verdict}.${value.approved ? ` It holds only with the changes the person approved in ${value.approved.join(", ")}; say so.` : ""}${
        value.touched?.length
          ? ` This work changes test or check files (${value.touched.join(", ")}): tell the person, since a changed test can pass for the wrong reason.`
          : ""
      }${value.flaky ? ` ${value.flaky}: tell the person, and undo any change you made only to get past it.` : ""}${value.offer ? `\n\n${value.offer}` : ""}${value.missed ? `\n\n${value.missed}` : ""}`
    default:
      return [
        `Step "${value.step}" fails: \`${value.command}\` ${value.timedOut ? "timed out" : `exited ${value.exitCode ?? "without a code"}`}. ${value.attemptsLeft} attempt${value.attemptsLeft === 1 ? "" : "s"} left.`,
        value.failure === "tests changed"
          ? `It passes only with changed tests or check files (${value.weakened.join(", ")}); with the originals it fails, as below. Did the person ask for those tests to change? If not, put them back and fix the code, not the tests. If so, you're done with this check: don't run it again and don't bend the code to suit the old tests. Tell them which expectations changed and why, that the check passes with the new tests and fails with the old, and that it counts as verified once they commit the changed tests, or approve exactly this change under Progress or with \`kriya verify expectations\` in their own terminal (a commit of yours doesn't settle it, and you can't approve it). Only when they say they did, call kriya_verify once more.`
          : value.failure && `Failure class: ${value.failure}.`,
        value.output,
        value.rules?.length && `Rules for this project, confirmed by the person:\n${value.rules.join("\n")}`,
        value.offer,
      ]
        .filter(Boolean)
        .join("\n\n")
  }
}

/**
 * @param {{ cwd: (exec: any) => Promise<string>, run: (command: string, exec: any) => Promise<{ exitCode: number | null, timedOut: boolean, aborted?: boolean, output: string }> }} host
 */
export function verifyTool(host) {
  return defineTool({
    name: "kriya_verify",
    description:
      "Run this project's confirmed check (its tests, lint or build, as the person chose) for one step of the task, and get pass, fail or blocked from its exit code. Takes no command. Call it after changing files; a step is blocked after 4 failed runs.",
    parameters: {
      step: { type: "string", description: "A short label for the step being checked, e.g. \"2 parser handles empty input\" (default: all)." },
    },
    output: {
      schema: {
        type: "object",
        // The fields after status and step depend on it (pass, fail, blocked, not configured)
        additionalProperties: true,
        properties: {
          status: { type: "string", required: true },
          step: { type: "string", required: true },
        },
      },
      render: (_args, value) => [{ type: "text", text: present(value) }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new VerifyError("kriya_verify needs a session.")
      const cwd = await host.cwd(exec)
      const alone = host.v2 && { cwd, sessionId: String(exec.agent.id), ...(host.since && { since: await host.since(exec) }) }
      if (alone && normalStep(args.step) === RERUN_ALONE) return rerunAlone({ ...alone, run: (command, limits) => host.run(command, exec, limits?.workdir ?? cwd, limits) })
      const once = async () => verifyStep({ cwd, sessionId: String(exec.agent.id), step: args.step, run: (command, limits) => host.run(command, exec, limits?.workdir ?? cwd, limits), ...(host.since && { since: await host.since(exec) }), ...(host.v2 && { v2: host.v2(exec) }), ...(host.guard && { guard: true }), ...(host.strict && { strict: host.strict(exec) }), ...(host.gates && { gates: host.gates(exec, cwd) }), ...(host.expect?.(exec, cwd, args.step) && { expect: host.expect(exec, cwd, args.step) }) })
      let result = await once()
      if (result.status === "not configured" && !result.suggestions.length && (await host.starter?.offer(exec, cwd))) result = await once()
      if (result.status === "not configured") {
        const kept = host.starter?.kept(exec, cwd)
        const findings = host.findings ? await host.findings(cwd).catch(() => []) : []
        return { ...result, ...(kept && { starter: kept }), ...(findings.length && { findings }) }
      }
      if (host.milestones) await syncMilestones(cwd, String(exec.agent.id))
      const rules = host.v2 && result.status === "fail" ? confirmedRules(cwd) : []
      // H4-34, under gates: the step label asks for it, so the tool's own words are as they were (HXT-REG-02)
      const asked = host.mutants && normalStep(args.step) === MUTANTS
      const offer =
        alone && result.status === "fail" ? await offerAlone(alone).catch(() => undefined) : !asked && result.status === "pass" ? await host.mutantsOffer?.(exec, cwd).catch(() => undefined) : undefined
      const missed = asked && result.status === "pass" ? await host.mutants(exec, cwd).catch((error) => `Changed-line check: not checked, ${String(error.message).slice(0, 200)}`) : undefined
      return { ...result, ...(rules.length && { rules }), ...(offer && { offer }), ...(missed && { missed }) }
    },
    presentCall: (args) => ({ card: "generic", title: "Verify", kind: "execute", rawInput: typeof args.step === "string" ? args.step : "all" }),
  })
}

const PLAN_STEP = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", required: true, description: "What the step does, in a few words." },
    done_when: { type: "string", required: true, description: "What is true when the step is finished, checkable by the project's check." },
    files: { type: "array", items: { type: "string" }, description: "Files the step expects to touch." },
  },
}
export const PLAN_STEP_V2 = {
  ...PLAN_STEP,
  properties: {
    ...PLAN_STEP.properties,
    after: { type: "array", items: { type: "number" }, description: "Numbers of the earlier steps this one needs; [] for none. Default: the step before it." },
  },
}

// Harness 2.0 cartridges: each step may name the discipline it needs, from Kriya's list
// (Kriya-Tavi docs/kriya-harness/upgrade_2.0/CARTRIDGES.md §5). Without roles, the schema as before
export const withRole = (schema, roles) =>
  roles?.length
    ? { ...schema, properties: { ...schema.properties, role: { type: "string", enum: roles, description: "Optional: the discipline this step needs (e.g. database, frontend, security); its guidance goes to the step's builder. Leave it out to let the harness choose from the files." } } }
    : schema

// Harness 2.0 gates: each step may name the contract slices it builds to (ORCHESTRA §5), and
// may be a spec-test step, which passes only red for the right reason (§7)
// Harness 2.0 W14 (WD-18): a creative step may ask for 2 or 3 takes (KRIYA_EXPLORE=on only)
export const withExplore = (schema, on) =>
  on
    ? { ...schema, properties: { ...schema.properties, explore: { type: "number", description: "Optional, creative steps only (role frontend, designer or graphics): 2 or 3 takes, each in a different direction, checked like any step; the person keeps one." } } }
    : schema

export const withContracts = (schema, names) =>
  names?.length
    ? {
        ...schema,
        properties: {
          ...schema.properties,
          contracts: { type: "array", items: { type: "string" }, description: `Optional: contracts in .kriya/contracts this step builds to (${names.join(", ")}), each optionally with a JSON Pointer, e.g. "api#/paths/~1orders". Their text goes to the step's builder.` },
          spec_tests: { type: "boolean", description: "Optional: true when this step only writes tests from the contracts and criteria, before the code exists. It passes when those tests fail for the right reason, and comes before the steps that build the code." },
        },
      }
    : schema

// Harness 2.0 blueprint (orchestra or cartridges on): the head's compact design for a step, so a small
// builder builds instead of rediscovering the architecture (src/loop.js cleanBlueprint bounds it)
export const BLUEPRINT = {
  type: "object",
  additionalProperties: false,
  description: "Recommended for every step a builder model will do: your design, so it passes on its first attempt. Short and exact.",
  properties: {
    approach: { type: "string", description: "The approach in 1 to 3 sentences: the root cause or design, and where the change goes." },
    symbols: { type: "array", items: { type: "string" }, description: "Up to 8 exact functions, types, components or files to change, e.g. \"src/orders.ts: createOrder\"." },
    edge_cases: { type: "array", items: { type: "string" }, description: "Up to 6 edge and error inputs it must handle." },
    verify: { type: "string", description: "How the builder proves it: the test to add or run, or the behaviour to check." },
  },
}
export const withBlueprint = (schema, on) => (on ? { ...schema, properties: { ...schema.properties, blueprint: BLUEPRINT } } : schema)

// The task contract: what kriya_plan adds under the strict loop. It can only add to what must hold
const CONTRACT = {
  kind: { type: "string", enum: TASK_KINDS, description: "What sort of task this is; it bounds the plan (a surgical_bugfix has at most 2 steps, and its fix must be proved red then green)." },
  invariants: { type: "array", items: { type: "string" }, description: "Paths that must not change, e.g. db/schema.ts or migrations/*." },
  acceptance: { type: "array", items: { type: "string" }, description: "Up to 3 commands that must also exit 0, beyond the project's check." },
}

// The pre-mortem: what kriya_plan adds under the defensive engine
const PREMORTEM = {
  premortem: {
    type: "object",
    additionalProperties: false,
    description: "Needed for a plan of 2 or more steps: think through how this breaks before building it.",
    properties: {
      failures: { type: "array", items: { type: "object", additionalProperties: false, properties: { what: { type: "string", description: "One way this could crash or misbehave at run time." }, covered_by: { type: "string", description: "The test file, existing or to be written, that proves it can't happen." } } }, description: "At least 2." },
      blast_radius: { type: "array", items: { type: "string" }, description: "Other features, tables or routes that share this surface." },
      negatives: { type: "array", items: { type: "string" }, description: "Bad inputs to handle: nulls, empty states, boundaries, timeouts." },
    },
  },
}

/** What the harness itself traced from the plan's files, so the agent can compare it with what it declared */
function traced(cwd, plan) {
  const root = projectRoot(cwd)
  const files = [...new Set(plan.steps.flatMap((s) => s.files))].filter((f) => existsSync(join(root, f)))
  if (!files.length) return undefined
  const graph = importGraph(root)
  const r = blastRadius(graph, files.map((rel) => ({ rel, before: graph.text(rel), after: graph.text(rel) })))
  const near = [...r.direct, ...r.transitive]
  const blind = [...new Set(files.map(blindSpot).filter(Boolean))]
  const unseen = blind.length ? ` Kriya can't follow imports in ${blind.join(" or ")}, so this says nothing about what uses those files: search for their names.` : ""
  if (!near.length && !r.tests.length) return unseen.trim() || undefined
  return `Traced from the plan's files: ${near.length} file${near.length === 1 ? "" : "s"} can be reached (${near.slice(0, 8).join(", ")}${near.length > 8 ? ", …" : ""}); ${r.tests.length} test file${r.tests.length === 1 ? "" : "s"} will run before any pass. If your blast_radius misses these, plan for them now.${unseen}`
}

export const NO_CHECK_PLAN =
  "No check is confirmed for this project yet. When a step leaves a build or test script, Kriya asks the person to pick it, so have the first step add one. " +
  "Until then steps are built but not checked; the person can also confirm one with `kriya verify use \"<command>\"`."

// Long enough to answer, short enough that a person who walked away doesn't stall a long task
export const CHECK_QUESTION_MS = 120_000
const NOT_NOW = "Not now"

/**
 * The harness itself asks the person which found check to use: the question goes straight to their UI,
 * so the model can't answer it. Only an offered command they selected counts; a typed one stays
 * `kriya verify use`. Undefined with no UI (`kriya run`), on no answer, and when the turn stops.
 * @returns {Promise<string | undefined>}
 */
export async function askCheck(questions, exec, found) {
  const offered = found.slice(0, 3)
  const answer = await questions
    ?.ask({
      agent: exec.agent,
      signal: AbortSignal.any([exec.signal, AbortSignal.timeout(CHECK_QUESTION_MS)]),
      questions: [
        {
          id: "kriya-check",
          header: "Check",
          question: "Which command should decide whether each step works?",
          detail: "Kriya runs it after every step and sends failures back to be fixed. These came from the project's files, which the agent may have written, so pick one only if it really tests the work. For any other command, run kriya verify use in a terminal: a typed answer here isn't used.",
          options: [...offered.map((c) => ({ label: c.command, description: `From ${c.source}` })), { label: NOT_NOW, description: "Steps stay not checked. You can pick one later in the Progress tab." }],
        },
      ],
    })
    .catch(() => undefined)
  const picked = answer?.answers?.find((a) => a.id === "kriya-check")?.selected?.[0]
  return offered.find((c) => c.command === picked)?.command
}

/**
 * The harness asks the person which of the things this project does today its check should hold: several may be
 * ticked, and leaving one out is how it's edited here. Undefined with no UI and on no answer; [] when they said no.
 */
export async function askStarter(questions, exec, behaviours) {
  const options = behaviours.map((b, i) => ({ label: `${i + 1}. ${b.command ?? b.path}`, description: describeBehaviour(b) }))
  const answer = await questions
    ?.ask({
      agent: exec.agent,
      signal: AbortSignal.any([exec.signal, AbortSignal.timeout(CHECK_QUESTION_MS)]),
      questions: [
        {
          id: "kriya-starter",
          header: "Starter check",
          question: "This project has no tests. What must still be true after the work?",
          detail: "Kriya saw each of these twice before the first change, on this computer. What you tick becomes this project's check: it runs after every step, and a pass is shown as a starter check, not as verified. Leave out what this task is meant to change. `kriya verify starter` in a terminal changes the list.",
          multiSelect: true,
          options: [...options, { label: NOT_NOW, description: "The work stays not checked, and Kriya won't ask again for this project." }],
        },
      ],
    })
    .catch(() => undefined)
  const selected = answer?.answers?.find((a) => a.id === "kriya-starter")?.selected
  if (!selected?.length) return undefined
  return behaviours.filter((_, i) => selected.includes(options[i].label))
}

/**
 * A starter check for a session in a project that has none (H4-01, src/starter.js): seen before the first change,
 * offered to the person once. Nothing here is a check until they say so.
 */
export function starterOffer(host) {
  const sessions = new Map()
  const of = (exec) => sessions.get(String(exec.agent.id)) ?? sessions.set(String(exec.agent.id), {}).get(String(exec.agent.id))
  return {
    /** The files before a call that may change them; the first is the project as the session found it */
    saw: (exec, tree) => void (of(exec).first ??= tree),
    async before(exec, cwd) {
      const mine = of(exec)
      if (mine.looked) return
      mine.looked = true
      if (confirmedCheck(cwd) || discoverChecks(cwd).length || readDraft(cwd).declinedAt) return
      // A command of this session already changed something: what's seen now isn't what the project did
      if (mine.first && mine.first !== (await snapshot((await trackedRoot(cwd)).root))) return
      mine.kept = (await (host.propose ?? proposeStarter)({ cwd, run: (command, limits) => host.run(command, exec, limits.workdir, limits) })).behaviours
    },
    /** True when the person confirmed some of it now */
    async offer(exec, cwd) {
      const mine = of(exec)
      if (mine.asked || !mine.kept?.length || confirmedCheck(cwd)) return false
      mine.asked = true
      const picked = await askStarter(host.questions?.(), exec, mine.kept)
      if (!picked) return false
      if (!picked.length) writeDraft(projectRoot(cwd), { ...readDraft(cwd), declinedAt: new Date().toISOString() })
      else useStarter(cwd, picked)
      return picked.length > 0
    },
    kept: (exec, cwd) => (readDraft(cwd).declinedAt ? 0 : (of(exec).kept?.length ?? 0)),
  }
}

/** The person agrees to a scenario's exact steps, and to the command that starts their app, before anything runs */
async function agreeScenario(questions, exec, { name, steps, app }) {
  const yes = "Replay these steps"
  const answer = await questions
    .ask({
      agent: exec.agent,
      signal: AbortSignal.any([exec.signal, AbortSignal.timeout(CHECK_QUESTION_MS)]),
      questions: [
        {
          id: "kriya-scenario",
          header: "Show me it works",
          question: `Is this what "${name}" should do?`,
          detail: `Kriya replays it in a browser on this computer, on the version before the change and on the one now, and shows you both. The steps decide, not the agent.\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}${app ? `\nIt starts your app with: ${app}` : ""}`,
          options: [{ label: yes, description: "Only your own pages are opened, and their calls to other computers are blocked." }, { label: NOT_NOW, description: "Tell the agent what's different, in the chat." }],
        },
      ],
    })
    .catch(() => undefined)
  return answer?.answers?.find((a) => a.id === "kriya-scenario")?.selected?.[0] === yes
}

/** Show me it works (H4-18, src/scenario.js): a part of auto-check, for the session the person is in */
export function showTool(host) {
  const agreed = new Set()
  return defineTool({
    name: "show_it_works",
    description:
      'Show the person that something on a page works: a few steps in plain words are replayed by code in a browser, on the version before the change and on the one now, and both are shown. The person agrees to the steps first. Use it once a change to a page or a local app is built, or when they ask to be shown. The result is what the browser did; report it as it is.\nSteps, one each: open /path; type "text" into "label"; pick "choice" in "label"; tick "label"; press "button or link"; see "text"; don\'t see "text". End with something to see.',
    parameters: {
      name: { type: "string", required: true, description: "What it shows, in a few words." },
      steps: { type: "array", required: true, items: { type: "string" }, description: "The steps, in order." },
      app: { type: "string", description: "How the app is started, when the page isn't a plain HTML file: a local command that serves on the port in PORT, or with {port} in it." },
      before: { type: "string", description: "A commit to compare with. Left out: the last commit, or the one before it when nothing has changed since." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { outcome: { type: "string", required: true }, text: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: value.text }],
      ...(process.env.KRIYA_INLINE_UI === "on" && { presentationMeta: (_args, value) => ({ ...mediaMeta({ content: [{ text: value.text }] }), note: value.said }) }),
    },
    async execute(args, exec) {
      if (!exec.agent || !host.lead(exec.agent)) throw new VerifyError("show_it_works is for the session the person is in.")
      if (host.readOnly(exec)) throw new VerifyError("This session is read-only, so nothing is started in it.")
      const { beforeAndAfter, comparison, scenarioOf } = await import("../../src/scenario.js")
      const cwd = await host.cwd(exec)
      const scenario = scenarioOf(args)
      const key = JSON.stringify([String(exec.agent.id), cwd, scenario])
      if (!agreed.has(key)) {
        const questions = host.questions()
        if (!questions) throw new VerifyError('Nobody is here to agree to the steps. They can replay them in a terminal: kriya verify scenario "<name>" "<step>"…')
        if (!(await agreeScenario(questions, exec, scenario))) throw new VerifyError("The person didn't agree to these steps, so nothing was replayed. Ask them what should be different.")
        agreed.add(key)
      }
      const result = await beforeAndAfter(cwd, scenario, { run: (command, limits) => host.run(command, exec, limits.workdir, limits), ...(args.before && { before: args.before }) })
      const files = []
      if (process.env.KRIYA_INLINE_UI === "on")
        for (const side of ["before", "after"]) {
          const data = result[side].picture && readFileSync(result[side].picture).toString("base64")
          if (data) files.push(...(await saveMedia({ result: { content: [{ type: "image", data }] }, root: projectRoot(cwd), tool: side })).saved)
        }
      const said = comparison(result)
      return { outcome: result.outcome, said, text: [said, ...files.map((f) => `- ${FOLDER}/${f.name} (${f.type})`), "The person can keep it as part of this project's check: kriya verify scenario keep"].join("\n") }
    },
    presentCall: (args) => ({ card: "generic", title: "Show it works", kind: "execute", rawInput: typeof args.name === "string" ? args.name : "" }),
  })
}

/** Which commit broke it (H4-33, src/bisect.js): a part of loop-v2, shown for words like "worked before" (src/lean.js) */
export function bisectTool(host) {
  return defineTool({
    name: "kriya_bisect",
    description:
      "Find which commit broke a command that used to pass: a search over the main line between a good commit and a bad one, each tried in a throwaway copy; the person's folder is not touched. First run the failing command in your shell: only a command your shell already ran, or the project's confirmed check, is started. It may answer that it can't tell; say so as it is.",
    parameters: {
      command: { type: "string", required: true, description: "The command that fails now, exactly as your shell ran it." },
      good: { type: "string", required: true, description: "A commit where it passed, such as HEAD~20 or a tag." },
      bad: { type: "string", description: "A commit where it fails. Left out: HEAD." },
      build: { type: "string", description: "What builds the project first, as your shell ran it; a commit where this fails is skipped." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { outcome: { type: "string", required: true }, text: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: value.text }],
    },
    async execute(args, exec) {
      if (!exec.agent || !host.lead(exec.agent)) throw new VerifyError("kriya_bisect is for the session the person is in.")
      if (host.readOnly(exec)) throw new VerifyError("This session is read-only, so nothing is started in it.")
      const cwd = await host.cwd(exec)
      const check = confirmedCheck(cwd)?.command
      // A model's command goes through the shell's own question first: nothing new is started by way of this tool
      for (const command of [args.command, args.build].filter(Boolean)) if (command.trim() !== check && !host.ran(exec.agent).has(command.trim())) throw new VerifyError(`Run \`${command}\` in your shell first: kriya_bisect starts only a command your shell already ran, or the project's confirmed check.`)
      const shell = copyShell()
      if (!shell) throw new VerifyError("Kriya's shell isn't there, so nothing was run. In a terminal: kriya bisect \"<command>\" --good <commit>.")
      const { bisect, bisectText } = await import("../../src/bisect.js")
      const found = await bisect({ cwd, command: args.command, good: args.good, ...(args.bad && { bad: args.bad }), ...(args.build && { build: args.build }), signal: exec.signal, run: (command, { workdir, tree, env, timeoutMs }) => shell(command, { tree: workdir, writable: tree, env, timeoutMs, signal: exec.signal }) })
      return { outcome: found.outcome, text: bisectText(found) }
    },
    presentCall: (args) => ({ card: "generic", title: "Which commit broke it", kind: "execute", rawInput: typeof args.command === "string" ? args.command : "" }),
  })
}

// DSH refuses a tool's output holding an undefined value, after the tool already ran:
// a recorded plan came back as an error and spent a plan slot. An absent field is simply left out
const plain = (value) => JSON.parse(JSON.stringify(value))

const renderStatus = (rows) =>
  rows.map((r) => `${r.n}. ${r.title}${r.after?.length ? ` (after ${r.after.join(", ")})` : ""}: ${r.status}${r.attempts ? ` (${r.attempts} run${r.attempts === 1 ? "" : "s"})` : ""}`).join("\n")

/** @param {{ isBuilder: (exec: any) => boolean, cwd: (exec: any) => Promise<string>, v2?: unknown }} host */
export const SWARM_NUDGE = "Swarm mode: split this now with kriya_swarm: 2 to 4 parts, each with its task, the exact files it may change and when it is done. Writing opens after it runs. If the work can't be split into 2 independent parts, say so in one line."

// A blueprint's fields written on the step itself (a 9B model did, 2026-12-16): folded into the step's
// blueprint, so the plan isn't refused for where a field sits and the model doesn't pay for a second call
const BLUEPRINT_FIELDS = Object.keys(BLUEPRINT.properties)
export function foldBlueprints(args) {
  if (!Array.isArray(args?.steps)) return args
  const steps = args.steps.map((step) => {
    if (!step || typeof step !== "object" || Array.isArray(step)) return step
    const loose = BLUEPRINT_FIELDS.filter((k) => k in step)
    if (!loose.length || (step.blueprint !== undefined && (typeof step.blueprint !== "object" || Array.isArray(step.blueprint)))) return step
    const rest = Object.fromEntries(Object.entries(step).filter(([k]) => !loose.includes(k)))
    // A field the blueprint already has wins
    return { ...rest, blueprint: { ...Object.fromEntries(loose.map((k) => [k, step[k]])), ...(step.blueprint ?? {}) } }
  })
  return { ...args, steps }
}

export function planTool(host) {
  const tool = definePlanTool(host)
  if (!host.blueprint) return tool
  const run = tool.execute
  return { ...tool, execute: (args, exec) => run(foldBlueprints(args), exec) }
}

function definePlanTool(host) {
  return defineTool({
    name: "kriya_plan",
    description: `Record the plan for a task with several parts: a goal and 1 to ${MAX_STEPS} ordered steps. Then run each with kriya_step, in order.`,
    parameters: {
      goal: { type: "string", required: true, description: "What the task is for, in one sentence." },
      steps: { type: "array", required: true, items: withBlueprint(withExplore(withContracts(withRole(host.v2 ? PLAN_STEP_V2 : PLAN_STEP, host.roles), host.contracts), Boolean(host.explore)), Boolean(host.blueprint)), description: `1 to ${MAX_STEPS} ordered steps.` },
      ...(host.strict && CONTRACT),
      ...(host.defensive && PREMORTEM),
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { steps: { type: "array", required: true, items: { type: "object", additionalProperties: true, properties: {} } } } },
      render: (_args, value) => [
        {
          type: "text",
          text: `Plan recorded (${value.steps.length} step${value.steps.length === 1 ? "" : "s"}):\n${renderStatus(value.steps)}\nRun step 1 with kriya_step.${
            value.unchecked ? `\n${NO_CHECK_PLAN}` : ""
          }${value.radius ? `\n${value.radius}` : ""}`,
        },
      ],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new VerifyError("kriya_plan needs a session.")
      if (host.isBuilder(exec)) throw new VerifyError("A step's builder doesn't plan; build your step and stop.")
      const cwd = await host.cwd(exec)
      const id = String(exec.agent.id)
      const seed = seededPlan()
      // The person drew this plan in Kriya Flows: it isn't the model's to change
      if (seed && readPlan(cwd, id)) throw new VerifyError("The person set this plan in Kriya. Run its steps with kriya_step; it can't be replanned here.")
      // Harness 2.0 W5: a project with tenant-scoped resources plans a security step that proves isolation
      if (!seed && host.roles && host.contracts && scopedResources(projectRoot(cwd)).size && !(args?.steps ?? []).some((s) => s?.role === "security"))
        throw new VerifyError("This project's auth matrix has tenant-scoped resources, so the plan needs a step with role \"security\" that proves tenants are isolated (G-TENANT, with .kriya/gates/tenants.json).")
      // Harness 2.0 milestones: a plan is for the first milestone not yet done
      if (host.milestones) checkPlanAllowed(projectRoot(cwd))
      const options = { v2: Boolean(host.v2), strict: Boolean(host.strict), defensive: Boolean(host.defensive), ...(host.roles && { roles: host.roles }), ...(host.contracts && { contracts: host.contracts, specTests: true }), ...(host.explore && { explore: true }), ...(host.blueprint && { blueprint: true }) }
      // Local lead: the head turns the draft into a precise plan; a refined plan the rules refuse leaves the draft
      const refined =
        !seed && host.refinePlan
          ? await host.refinePlan(exec, cwd, args).catch(() => undefined)
          : undefined
      let saved = false
      if (refined) {
        try {
          savePlan(cwd, id, refined, undefined, options)
          saved = true
        } catch {
          // The draft below
        }
      }
      if (!saved) savePlan(cwd, id, seed ?? args, undefined, options)
      if (host.strict) await holdInvariants(cwd, id)
      writeSnapshot(cwd, id)
      if (host.milestones) await bindPlan(projectRoot(cwd), id)
      // Harness 2.0 W16: with repository tools on, the plan's base commit is "the code before this session"
      if (host.repoTools) await recordBase(projectRoot(cwd), id)
      // Before any step: the builders then work with a check
      await host.starter?.offer(exec, cwd)
      return plain({ steps: planStatus(cwd, id), ...(!(host.checked ?? confirmedCheck)(cwd) && { unchecked: true }), ...(host.defensive && { radius: traced(cwd, readPlan(cwd, id)) }) })
    },
    presentCall: (args) => ({ card: "generic", title: "Plan", kind: "think", rawInput: typeof args.goal === "string" ? args.goal : "" }),
  })
}

export function presentStep(value) {
  const head = `Step ${value.step} (${value.title}): ${value.status}${value.attempts ? ` after ${value.attempts} run${value.attempts === 1 ? "" : "s"}` : ""}.`
  const lines = [head + testSummary(value.tests)]
  if (value.explore?.kept) lines.push(`Explore: kept take ${value.explore.kept} (${value.explore.direction}), chosen by ${{ person: "the person", critic: "the critic", order: "take order (no pick, no critic)", only: "being the only passing take" }[value.explore.by] ?? value.explore.by}. Takes: ${value.explore.takes.map((t) => `${t.take} ${t.direction} ${t.status}`).join("; ")}. The others are in kriya undo --list.`)
  else if (value.explore) lines.push(`Explore: no take passed (${value.explore.takes.map((t) => `${t.take} ${t.direction} ${t.status}`).join("; ")}).`)
  if (value.status === "not checked" && !value.explore)
    lines.push("No check is confirmed for this project, so the step was built but not checked. Tell the person; they can confirm one with `kriya verify use <number>`.")
  if (value.status === "blocked") lines.push(`\`${value.command}\` ${value.stalled ? `was stopped early: ${value.stalled}, so more builders wouldn't help` : "kept failing"}. Stop and tell the person what failed:`, value.output)
  if (value.status === "interrupted") lines.push("Call kriya_step for this step again; if it comes back interrupted again, stop and tell the person.")
  if (value.status === "pass" && value.verdict) lines.push(`Session verdict so far: ${value.verdict}.`)
  if (value.flaky) lines.push(`${value.flaky}: tell the person.`)
  if (value.review?.defects?.length)
    lines.push(`A reviewer's advice (the step passed on its last attempt, so nothing was changed; tell the person): ${value.review.major} major, ${value.review.minor} minor.`, ...value.review.defects.map((d) => `- ${d.severity} ${d.where}: ${d.fix}`))
  for (const [i, b] of (value.builders ?? []).entries())
    if (b.limit) lines.push(`Builder ${i + 1} was stopped at its limit (${b.limit}); the check ran on the files it left.`)
  if (value.builders?.some((b) => b.replaced)) lines.push("The worker model's provider gave an error before anything was built (a rate limit or an outage), so the lead's model built this step. Tell the person.")
  else if (value.rested) lines.push("The worker model is still rate-limited by its provider, so the lead's model took this step. Tell the person.")
  const aside = value.builders?.filter((b) => b.setAside).length
  if (aside) lines.push(`${aside} attempt${aside === 1 ? " was" : "s were"} set aside for failing further from passing than an earlier one (kept in kriya undo --list).`)
  if (value.note) lines.push(value.note)
  if (value.rolledBack) lines.push("The step's files went back to how they were before it; the attempts are kept in kriya undo --list.")
  const rolled = value.builders?.filter((b) => b.rolledBack).length
  if (rolled) lines.push("Attempts that broke the build were undone along the way.")
  const last = value.builders?.at(-1)?.summary
  if (last) lines.push(`The builder's own summary (not evidence): ${last}`)
  return lines.filter(Boolean).join("\n")
}

/**
 * Best-of-N (Harness 3.0 HX8, best-of-n on; src/best-of-n.js): the step's builder at attempt 3 (two
 * builders failed) becomes N candidates in worktrees, chosen by code; the attempts they used are
 * consumed, so runStep's later attempts inside MAX_ATTEMPTS build nothing and its own check still
 * judges what was applied. Never in Read only, outside git or on untracked files (the normal builder
 * runs, and the run record says why). Off: kriya_step's host is the loop's, unwrapped.
 */
export function withBestOfN(loopHost, { cwd: cwdOf, readOnly = () => false, words = () => undefined, run, home, env = process.env, parallel = false, critic = null } = {}) {
  const consumed = new Map()
  return {
    ...loopHost,
    async spawn(exec, prompt, label, live) {
      if (!live) return loopHost.spawn(exec, prompt, label, live)
      const cwd = await cwdOf(exec)
      const id = String(exec.agent.id)
      const plan = readPlan(cwd, id)
      // The plan's identity too: after a replan, step n is a new step that Best-of-N never consumed
      const key = `${exec.agent?.id}:${plan?.at ?? ""}:${live.n}`
      const used = consumed.get(key)
      if (used && live.attempt <= used.through) return { output: [{ type: "text", text: used.note }], stopReason: "best-of-n" }
      if (live.attempt !== HAND_OFF_AT || readOnly(exec)) return loopHost.spawn(exec, prompt, label, live)
      const root = projectRoot(cwd)
      const step = plan?.steps?.[live.n - 1]
      const stepName = plan ? stepLabel(plan, live.n) : label
      const failures = readProgress(root, id).runs.filter((r) => r.step === stepName && r.status !== "pass").map((r) => `${r.kind ?? "check failed"}: ${String(r.excerpt ?? "").split("\n").find(Boolean) ?? ""}`)
      const note = (kind, fields) => env.KRIYA_RUN_RECORD === "on" && exec.agent.session?.id && record(cwd, exec.agent.session.id, kind, { engine: "best-of-n", ...fields })
      const n = candidateCount(live.attempt)
      const result = await runBestOfN({ root, session: id, step: live.n, prompt, n, declared: Array.isArray(step?.files) ? step.files : [], failures, signal: exec.signal, env: wordsEnv(words(exec), env), parallel, ...(run && { run }), ...(home && { home }), ...(critic && { critic: (tied) => critic(exec, cwd, step, live.n, tied) }) })
      if (result.skipped) {
        note("skip", { reason: result.skipped })
        return loopHost.spawn(exec, prompt, label, live)
      }
      if (result.criticSkip) note("skip", { stage: "critic", reason: result.criticSkip })
      const report = bestOfNReport(result)
      consumed.set(key, { through: live.attempt + n - 1, note: "This attempt was one of the Best-of-N candidates." })
      if (consumed.size > 200) consumed.delete(consumed.keys().next().value)
      note("engine", { step: live.n, candidates: result.candidates.length, winner: result.winner ?? null, applied: Boolean(result.applied), passed: result.candidates.filter((c) => c.passed).length, gates: result.candidates.map((c) => c.gates ?? 0), criticUsed: Boolean(result.criticUsed), ...(result.criticSkip && { criticSkip: result.criticSkip }) })
      return { output: [{ type: "text", text: report }], stopReason: result.applied ? "completed" : "best-of-n" }
    },
  }
}

/**
 * @param {{ isBuilder: (exec: any) => boolean, cwd: (exec: any) => Promise<string>, spawn: (exec: any, prompt: string, label: string) => Promise<any>, verify: (exec: any, cwd: string, label: string) => Promise<any>, steps?: (exec: any, cwd: string) => object }} host
 *   steps: loop v2's snapshot, restore and rules for runStep
 */
export function stepTool(host) {
  return defineTool({
    name: "kriya_step",
    description:
      "Run one step of the recorded plan: a fresh agent builds it, the harness runs the project's confirmed check, and a failure goes back to a new builder with its output, up to 4 runs; then the step is blocked. Steps run in order.",
    parameters: {
      step: { type: "number", required: true, description: "The step's number in the plan, from 1." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { status: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: presentStep(value) }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new VerifyError("kriya_step needs a session.")
      if (host.isBuilder(exec)) throw new VerifyError("A step's builder doesn't run steps; build your step and stop.")
      const cwd = await host.cwd(exec)
      const id = String(exec.agent.id)
      const n = Math.trunc(Number(args.step))
      writeSnapshot(cwd, id, { current: n })
      // An outage never grants permission to change endpoint.
      const awake = (o) =>
        !host.limited || !o || o.localLead ? o : { ...o, tier: (input) => {
              const tier = o.tier(input)
              if (host.limited.has(tier)) throw new VerifyError("Provider paused. Review interrupted effects and choose whether to retry.")
              return tier
            } }
      const result = await runStep({
        cwd,
        sessionId: id,
        n,
        hasCheck: Boolean((host.checked ?? confirmedCheck)(cwd)),
        ...(host.limits && { limits: host.limits }),
        spawn: async (prompt, label, live) => {
          const built = await host.spawn(exec, prompt, label, live)
          if (built?.stopReason === "error" && host.limited) throw new VerifyError("Provider paused. Review spend and reconcile interrupted actions before choosing retry.")
          return built
        },
        verify: (label) => host.verify(exec, cwd, label),
        ...(host.steps && { v2: host.steps(exec, cwd) }),
        ...(host.guardSteps && { guard: host.guardSteps(exec, cwd) }),
        ...(host.questions && { pickCheck: (found) => askCheck(host.questions(), exec, found) }),
        ...(host.cartridge && { cartridge: host.cartridge }),
        ...(host.orchestra && (host.orchestrated?.(exec) ?? true) && { orchestra: ((o) => (o && host.routeTier ? { ...o, tier: host.routeTier(o.tier, exec) } : o))(awake(host.orchestraFor?.(exec, cwd) ?? host.orchestra)),
          }),
        ...(host.contracts && { slices: (step) => contractSlices(projectRoot(cwd), step.contracts) }),
        ...(host.polish && { polish: host.polish(exec, cwd) }),
        // Work modes: takes only where the mode allows them (Boost, Marathon); the step is built once otherwise
        ...(host.explore && workAllows(exec.agent, "explore") && { explore: host.explore(exec, cwd) }),
      }).catch((error) => {
        // An abort rejects with DSH's plain reason ({ kind: "user" }), which reads as "[object Object]"
        throw error instanceof Error ? error : new VerifyError("The step was stopped before it finished.")
      })
      writeSnapshot(cwd, id)
      if (host.milestones) await syncMilestones(cwd, id)
      if (result.status === "blocked" && !nextStep(planStatus(cwd, id))) host.reportOnly?.(exec.agent)
      // Harness 2.0 W11: the step's outcome for the cartridge version that built it, only with `kriya share on`
      if (host.cartridge && result.note !== "This step already passed.") {
        const plan = readPlan(cwd, id)
        const label = plan && stepLabel(plan, n)
        const built = readProgress(projectRoot(cwd), id).builders?.findLast((b) => b.step === label)
        if (built?.cartridge) recordOutcome(built.cartridge, result.status)
      }
      // A failure's output says so itself (src/verify.js); a pass has none (H4-32)
      const last = result.status === "pass" && result.note !== "This step already passed." ? readProgress(projectRoot(cwd), id).runs.at(-1) : undefined
      return plain({ ...result, ...(last?.tests && { tests: last.tests }), ...(last?.flaky && last.status === "pass" && { flaky: flakyText(last) }) })
    },
    presentCall: (args) => ({ card: "generic", title: "Build and check a step", kind: "execute", rawInput: `step ${args.step}` }),
  })
}

// The steps left when a builder is told to wrap up
export const BUILDER_WARN_STEPS = 8

export const builderWarning = (left) =>
  `Kriya: about ${left} step${left === 1 ? "" : "s"} or a few minutes left for this step's builder. Finish the core change now, ` +
  "stop anything you started in the background, and end with what you changed. You are stopped at the limit and the check runs on what you left."

// Node clamps overflowing timers to one millisecond. Very long finite
// budgets still have the ordinary elapsed-time check at every step.
export function builderTimeout(minutes) {
  if (minutes === null) return null
  const ms = (minutes + 1) * 60_000
  return ms > 2147483647 ? null : ms
}

/**
 * Bounds each step's builder by code (src/loop.js builderLimits): counts its
 * steps and time, warns once near the limit, refuses its next step at the
 * limit, and keeps its live record (steps, last tool) for the Progress tab.
 * Only agents registered with `start` are bounded; the parent and every
 * other agent pass through. Free of DSH so it can be tested alone.
 * @param {{ maxSteps: number | null, maxMinutes: number | null } | undefined} initial
 * @param {{ now?: () => number, message?: (text: string) => any }} [host]
 */
export function builderGuard(initial, host = {}) {
  const now = host.now ?? Date.now
  const message =
    host.message ??
    ((text) => createUserMessage({ content: [{ type: "text", text }], source: { kind: "kriya-loop", form: "notice", summary: "step builder limit" } }))
  /** @type {Map<string, { live: any, started: number, steps: number, warned: boolean }>} */
  const bounded = new Map()
  return {
    start(id, live, limits = initial, cwd, session, stop) {
      const s = { live, cwd, limits: { ...limits }, started: now(), steps: 0, warned: false, session }
      const lead = runningTurns.get(session)
      if (lead) tighten(s.limits, {maxSteps:lead.builderSteps,maxMinutes:lead.builderMinutes})
      bounded.set(String(id),s)
      if (session) runningBuilders.set(String(id),s)
      if (!stop) return
      let scheduled
      // A long tool may never yield a pre-step. Recheck the saved clock
      // here too, retaining the original start and one-minute grace.
      const refresh = () => {
        if (cwd) tighten(s.limits,builderLimits(process.env,cwd))
        const minutes = s.limits.maxMinutes
        if (minutes === scheduled) return
        scheduled = minutes
        clearTimeout(s.hard)
        const delay = builderTimeout(minutes)
        if (delay === null) return
        s.hard = setTimeout(() => {
          clearInterval(s.poll)
          live.stopped ??= minutes+" minutes"
          stop()
        }, Math.max(0, delay - (now() - s.started)))
        s.hard.unref?.()
      }
      refresh()
      s.poll = setInterval(refresh, 1000)
      s.poll.unref?.()
    },
    end(id) {
      const s = bounded.get(String(id))
      clearInterval(s?.poll)
      clearTimeout(s?.hard)
      runningBuilders.delete(String(id))
      bounded.delete(String(id))
    },
    /** agent/pre-step (waterfall) */
    async preStep({ agent }, next) {
      const s = bounded.get(String(agent?.id))
      if (!s) return next()
      const limits = s.cwd ? tighten(s.limits, builderLimits(process.env, s.cwd)) : s.limits
      s.live.entered ??= 0
      s.steps += 1
      s.live.steps = s.steps
      const tokens = host.tokens?.(agent)
      if (tokens > (s.live.tokens ?? 0)) s.live.tokens = tokens
      const elapsed = now() - s.started
      const reason = limits.maxSteps !== null && s.steps > limits.maxSteps ? `${limits.maxSteps} steps` : limits.maxMinutes !== null && elapsed > limits.maxMinutes * 60_000 ? `${limits.maxMinutes} minutes` : null
      if (reason) {
        s.live.stopped ??= reason
        return { kind: "reject" }
      }
      const decision = await next()
      if (decision.kind === "enter") s.live.entered++
      const left = limits.maxSteps === null ? null : limits.maxSteps - s.steps + 1
      const late = left !== null && left <= BUILDER_WARN_STEPS || limits.maxMinutes !== null && elapsed > limits.maxMinutes * 48_000
      if (s.warned || !late || decision.kind !== "enter") return decision
      s.warned = true
      return { ...decision, messages: [...decision.messages, message(left === null ? "Builder time is nearly up. Finish the core change." : builderWarning(Math.max(1, left)))] }
    },
    /** tools/pre-execute (waterfall): the builder's latest tool, for the Progress tab; and whether it asked for the person's own command */
    async preExecute(exec, next) {
      const s = exec.agent && bounded.get(String(exec.agent.id))
      if (s) s.live.last = exec.name
      if (s && host.personsOnly?.(exec)) s.live.personOnly = true
      return next()
    },
  }
}

// U8: said once in a turn when the files changed after the last passing check
export const RECHECK =
  "Files changed after the last passing kriya_verify, so that pass no longer covers the work. " +
  "Call kriya_verify again before you finish; don't say the work passes until it does."

/** agent/pre-step: a note after each message of the person's that is a command which didn't run (src/commands.js) */
export async function unrunCommands(_args, next) {
  const decision = await next()
  if (decision?.kind !== "enter" || !decision.messages?.length) return decision
  const messages = decision.messages.flatMap((m) => {
    const said = m?.source?.kind === "user" && Array.isArray(m.content) ? unrunCommand(m.content.filter((p) => p?.type === "text").map((p) => p.text).join("\n")) : undefined
    return said ? [m, createUserMessage({ content: [{ type: "text", text: said }], source: { kind: "kriya-loop", form: "notice", summary: "command not run" } })] : [m]
  })
  return messages.length === decision.messages.length ? decision : { ...decision, messages }
}

export const CUT_OFF = "Your last message was cut off at its length limit, so nothing of it was used. Go on with the task where it stands, in a smaller step: one tool call, with only what it needs."
const cutTold = new WeakMap()
// A recovery followup starts another engine turn. Only a new user message
// grants another recovery, including when a session contains several turns.
export function cutRecovery(agent) {
  const session=agent.session
  if (!session?.eventAt || !cutOff(session)) return
  let user=-1, tools=0
  for (let seq=session.seq-1;seq>=0;seq--) {
    const event=session.eventAt(seq)
    if (event?.type==="tool/result") tools++
    if (event?.type==="user/message" && event.data?.source?.kind==="user") {
      user=seq
      break
    }
  }
  const prior=cutTold.get(agent)
  if (prior?.end===session.seq && prior.session===session) return
  const again=prior?.session!==session || prior.user!==user
  cutTold.set(agent,{session,user,end:session.seq})
  return {again,tools}
}
/** Whether the session's last turn ended because the model's answer hit its length limit (LIVE-32) */
export function cutOff(session) {
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const { type, data } = session.eventAt(seq) ?? {}
    if (type === "turn/end") return data?.reason?.kind === "max-tokens"
  }
  return false
}

/** The answers of the session's last turn that a note of Kriya's followed: `kriya run` prints only the turn's last message */
function replacedAnswers(session) {
  let said
  let replaced = []
  for (let seq = 0; seq < session.seq; seq++) {
    const { type, data } = session.eventAt(seq) ?? {}
    if (type === "turn/start") {
      said = undefined
      replaced = []
    } else if (type === "assistant/message") {
      const { content } = data.message
      said = content.some((b) => b.type === "tool-call") ? undefined : blocksText(content).trim()
    } else if (type === "user/message" && data.source?.kind === "kriya-loop" && said) replaced.push(said)
  }
  return replaced
}

/** A note to an agent that has already answered: what it says next takes that answer's place */
const endNote = (text, summary) => createUserMessage({ content: [{ type: "text", text: `${text}\n\n${WHOLE_ANSWER}` }], source: { kind: "kriya-loop", form: "notice", summary } })

/**
 * The agent/turn-stopping hook (U8): a "verified" session whose files changed
 * since is stale; the agent is asked once per turn to check again. Data
 * decides (the files' fingerprint), never what the model says.
 * @param {{ cwd: (exec: any) => Promise<string>, verdict?: typeof currentVerdict, message?: (text: string) => any }} host
 */
export function recheckHook(host) {
  const verdictOf = host.verdict ?? currentVerdict
  const message = host.message ?? ((text) => endNote(text, "check again"))
  const asked = new WeakMap()
  return async ({ agent, turn, signal }) => {
    if (asked.get(agent) === turn) return
    const cwd = await host.cwd({ agent, signal })
    const now = await verdictOf(cwd, String(agent.id))
    if (!now.stale) return
    asked.set(agent, turn)
    agent.steer(message(RECHECK))
  }
}

// Harness 3.0 turn-end verification (HX3, MODES §4; modes3 and verify-at-end): what code says once when a
// turn ends without meeting its mode's policy. One message per turn at most, never a silent pass
export const modeNotices = Object.freeze({
  failed: (output) => `Kriya ran the project's check at the end of this turn and it failed:\n${output}\nFix it, or say exactly why it can't pass; don't report the work as done.`,
  noFindings: "This mode ends with findings, one per line as `- [severity] path:line: what is wrong; evidence: …; fix: …`, or exactly `No findings.` if nothing is wrong. Add them.",
  invalid: (bad) => `None of your findings points at a real line: ${bad.map((f) => `${f.file}:${f.line}`).join(", ")}. Check each one and give the file and line where the problem is, with the evidence.`,
  plan: (missing) => `The plan is missing these sections: ${missing.join(", ")}. Give the whole plan with a heading for each of ${PLAN_SECTIONS.join(", ")}.`,
  references: "Back the explanation with path:line references to real lines of this project (Kriya checks them).",
  scope: (paths) => `These files outside test paths changed this turn: ${paths.join(", ")}. Tell the person which ones and why, so they can keep or undo each.`,
  baseline: (output) => `The project's check was already failing before your first edit (the baseline), so this refactor can't prove it kept behaviour:\n${output}\nSay so plainly in your report.`,
  tests: (paths) => `This refactor changed or deleted test files: ${paths.join(", ")}. No test may be deleted or weakened in a refactor: restore them, or say exactly why each change keeps the test as strong.`,
  exports: (names) => `This refactor removed exported names: ${names.join(", ")}. Put them back (or re-export them) unless the task said to remove them, and say which.`,
  cite: "This migration changed files without checking the breaking changes: call api_changes for the packages you upgraded and cite each breaking change you handled.",
})

/** Concise, redacted summary of a failed check's output (no ANSI, code frames, stack lines or secrets) */
export function summarizeCheckFailure(output, limit = 180) {
  const clean = String(output ?? "").replace(/\x1b\[[0-9;]*m/g, "")
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^>?\s*\d+\s*\|/.test(l) && !/^\^+$/.test(l) && !/^at\s+/.test(l) && !/^(?:const|let|var|function|import|export|class)\s+/.test(l))
  if (!lines.length) return ""
  const preferred = lines.filter((l) => /^(?:[✖✗✕×]|FAIL\b|AssertionError|TypeError|ReferenceError|SyntaxError|Error:|error\s+TS\d+|not ok\b|Expected|Received|ENOENT|EACCES|Cannot\b)|\b(?:failed|failing|assertion|timed out|exception)\b/i.test(l))
  const summary = redact((preferred.length ? preferred : [lines.at(-1)]).slice(0, 2).join(" | ").replace(/\s+/g, " "))
  return summary.length > limit ? `${summary.slice(0, limit)}…` : summary
}

/** Paths that differ now but didn't at the turn's start (files already changed before it aren't counted) */
const turnChanges = (start, now) => (now?.changed ?? []).filter((p) => !(start?.changed ?? []).includes(p))

/**
 * The agent/turn-stopping hook for a mode's verification policy and output contract (MODES §4).
 * Code decides from data: the files' fingerprint, the check's exit code, the files a finding names.
 * @param {{ policy: (agent: any) => { mode: string, verify: string, contract: string, paths?: string[] } | undefined,
 *   cwd: (exec: any) => Promise<string>, tree?: typeof workTree, start: (agent: any) => any, verdict?: typeof currentVerdict,
 *   check: (exec: any) => Promise<any>, text: (agent: any) => string, used: (agent: any) => Set<string>, has: (agent: any, tool: string) => boolean,
 *   exits?: (exec: any, cwd: string, policy: any, more: { check?: string, idle?: boolean, text: string, offered: boolean }) => Promise<any[]>,
 *   baseline: (agent: any) => any, headText?: (root: string, rel: string) => Promise<string | null>,
 *   record?: (agent: any, cwd: string, kind: string, fields: object) => void, message?: (text: string) => any }} host
 */
export function modeEndHook(host) {
  const tree = host.tree ?? workTree
  const verdictOf = host.verdict ?? currentVerdict
  const note = host.record ?? (() => {})
  const message = host.message ?? ((text) => endNote(text, "mode check"))
  const done = new WeakMap()
  const again = new WeakMap()
  const look = (exec, cwd, policy, more) => host.exits(exec, cwd, policy, { ...more, text: host.text(exec.agent) ?? "", offered: host.has(exec.agent, "api_changes") })
  const standing = (v) => (v.status === "verified" && !v.stale ? "passed earlier" : undefined)
  // The one more turn that a failed exit check bought is over: looked at once more for the person, and no more is asked
  const lookAgain = async (agent, turn, signal, policy) => {
    const first = again.get(agent)
    if (first?.turn !== turn) return
    const cwd = await host.cwd({ agent, signal })
    const v = await verdictOf(cwd, String(agent.id))
    // The files moved after a pass: the check is asked for first (recheckHook), and the look comes after it
    if (v.stale && !first.waited) return void (first.waited = true)
    again.delete(agent)
    const check = standing(v) ?? (first.needsCheck ? (await host.check({ agent, signal }))?.status : undefined)
    const results = await look({ agent, signal }, cwd, policy, { check })
    note(agent, cwd, "exit-checks", { mode: policy.mode, again: true, exits: results.map((r) => `${r.name}: ${r.state}`) })
  }
  return async ({ agent, turn, signal }) => {
    const policy = host.policy(agent)
    if (!policy) return
    if (done.get(agent) === turn) return lookAgain(agent, turn, signal, policy)
    done.set(agent, turn)
    const cwd = await host.cwd({ agent, signal })
    const root = projectRoot(cwd)
    const start = host.start(agent)
    const now = await tree(cwd)
    const fresh = turnChanges(start, now)
    // Changed this turn: by the fingerprint where there is git, else by a file tool having run
    const changed = start && now ? now.fingerprint !== start.fingerprint : [...host.used(agent)].some((n) => FILE_TOOLS.has(n) || n === "multi_edit" || n === "apply_patch")
    const problems = []
    const issues = []
    const fields = { mode: policy.mode, verify: policy.verify, contract: policy.contract, changed }
    // These two are about the project's check, so it runs whatever the mode says of verifying
    const needsCheck = Boolean(host.exits && policy.exit?.some((n) => n === "repro" || n === "pins"))
    if ((policy.verify === "required" || needsCheck) && changed) {
      const v = await verdictOf(cwd, String(agent.id))
      if (v.status === "verified" && !v.stale) fields.check = "passed earlier"
      else {
        const result = await host.check({ agent, signal })
        fields.check = result?.status
        if (result?.status === "fail" || result?.status === "blocked" || result?.status === "error") {
          issues.push(`check:${result.status}`)
          if (typeof result.command === "string" && result.command) fields.checkCommand = result.command
          if (Number.isInteger(result.exitCode)) fields.checkExit = result.exitCode
          if (typeof result.failure === "string" && result.failure) fields.checkFailure = result.failure
          if (result.timedOut) fields.checkTimedOut = true
          const summary = summarizeCheckFailure(result.output || result.failure)
          if (summary) fields.checkSummary = summary
          const detail = result.output ? (result.failure ? `[${result.failure}] ${result.output}` : result.output) : String(result.failure ?? "")
          problems.push(modeNotices.failed(trimOutput(detail, 2000)))
        }
        // No check configured and none found: the verdict is "not checked", recorded and shown as such
        else if (result?.status !== "pass") fields.check = "not checked"
      }
    }
    const text = host.text(agent) ?? ""
    if (policy.verify === "findings") {
      const findings = parseFindings(text)
      const { valid, invalid } = checkFindings(root, findings)
      fields.findings = findings.length
      fields.invalid = invalid.length
      for (const f of invalid) note(agent, cwd, "finding:invalid", { mode: policy.mode, file: f.file, line: f.line })
      if (!findings.length && !NO_FINDINGS.test(text)) {
        issues.push("findings:missing")
        problems.push(modeNotices.noFindings)
      } else if (findings.length && !valid.length) {
        issues.push("findings:all-invalid")
        problems.push(modeNotices.invalid(invalid.slice(0, 10)))
      }
    }
    if (policy.contract === "plan") {
      const missing = missingSections(text)
      if (missing.length) {
        issues.push("plan:missing")
        problems.push(modeNotices.plan(missing))
      }
    }
    if (policy.contract === "references" && text.trim() && !checkFindings(root, parseReferences(text)).valid.length) {
      issues.push("references:missing")
      problems.push(modeNotices.references)
    }
    // Test, and any custom mode with paths: changes outside the scope are the person's to keep or undo
    if ((policy.contract === "test-scope" || policy.paths?.length) && changed) {
      const outside = fresh.filter((p) => !(policy.paths?.length ? inScope(p, policy.paths) : isTest(p) || checkFiles([p]).length))
      if (outside.length) {
        issues.push("scope:outside")
        fields.scopeOutside = outside.slice(0, 10).map((p) => recordedPath(cwd, p))
        problems.push(modeNotices.scope(outside.slice(0, 20)))
      }
    }
    if (policy.contract === "baseline") {
      const base = host.baseline(agent)
      fields.baseline = base?.status
      if (base && base.status !== "pass") {
        issues.push(`baseline:${base.status ?? "fail"}`)
        const baseDetail = base.output ? (base.failure ? `[${base.failure}] ${base.output}` : base.output) : String(base.failure ?? "")
        problems.push(modeNotices.baseline(trimOutput(baseDetail, 1500)))
      }
      const tests = fresh.filter((p) => isTest(p))
      if (tests.length) {
        issues.push("refactor:tests-changed")
        problems.push(modeNotices.tests(tests.slice(0, 20)))
      }
      const removed = []
      for (const rel of fresh.filter((p) => /\.(m?[jt]sx?|cjs|py)$/.test(p) && !isTest(p)).slice(0, 30)) {
        const before = await (host.headText ?? gitHead)(root, rel)
        if (before === null) continue
        let after = ""
        try {
          after = existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : ""
        } catch {
          continue
        }
        const kept = exportedFunctions(after)
        for (const name of exportedFunctions(before).keys()) if (!kept.has(name)) removed.push(`${rel}: ${name}`)
      }
      if (removed.length) {
        issues.push("refactor:exports-removed")
        problems.push(modeNotices.exports(removed.slice(0, 20)))
      }
    }
    if (policy.contract === "migrate" && changed && host.has(agent, "api_changes") && !host.used(agent).has("api_changes")) {
      issues.push("migrate:no-api-changes")
      problems.push(modeNotices.cite)
    }
    if (host.exits && policy.exit?.length) {
      const check = fields.check ?? (needsCheck ? standing(await verdictOf(cwd, String(agent.id))) : undefined)
      const results = await look({ agent, signal }, cwd, policy, { check, idle: !changed })
      fields.exits = results.map((r) => `${r.name}: ${r.state}`)
      const said = exitNotice(results)
      // Nothing changed in this turn: the person sees how it stands, and a question isn't answered with a demand
      // Or what this answer proposed doesn't hold (a split changes no file)
      if (said && (changed || results.some((r) => r.fresh && r.state === "failed"))) {
        issues.push(...results.filter((r) => r.state === "failed").map((r) => `exit:${r.name}`))
        problems.push(said)
        again.set(agent, { turn, needsCheck })
      }
    }
    if (issues.length) fields.issues = issues
    fields.problems = problems.length
    note(agent, cwd, "turn-end", fields)
    if (problems.length) agent.steer(message(problems.join("\n\n")))
  }
}

/** A file as committed at HEAD, or null (new file, not a repository) */
const gitHead = (root, rel) => git(["show", `HEAD:${rel}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 }).then((r) => (r.code === 0 ? r.stdout : null))

/** Every way to open a pull request: the repository tool, the GitHub one, and gh in the shell (LIVE-29) */
const opensPr = ({ name, arguments: args }) =>
  name === "pr_create" || (name === "gh_pr_write" && args?.action === "create_draft_pr") || (/^(bash|pwsh)$/.test(name) && /\bgh(?:\.exe)?["']?\s+pr\s+create\b/.test(String(args?.command)))

/**
 * Ship's release check (MODES §3): a draft pull request only after G-RELEASE passed on this very commit.
 * @param {{ mode: (agent: any) => string | undefined, cwd: (exec: any) => Promise<string>, head?: (root: string) => Promise<string | null>, state?: typeof releaseState }} host
 */
export function shipGuard(host) {
  const head = host.head ?? ((root) => git(["rev-parse", "HEAD"], { cwd: root }).then((r) => (r.code === 0 ? r.stdout.trim() : null)))
  const stateOf = host.state ?? releaseState
  return async (exec, next) => {
    if (opensPr(exec) && exec.agent && host.mode(exec.agent) === "ship") {
      const root = projectRoot(await host.cwd(exec))
      const commit = await head(root)
      const ready = stateOf(root).records.findLast((r) => r.kind === "ready" && r.commit === commit)
      if (!ready?.ready) throw new VerifyError("Ship mode opens a draft pull request only after G-RELEASE has passed on this commit: run release_check first.")
    }
    return next()
  }
}

// The loop guard: said when an agent stops with plan steps it could still run
export const finishNotice = (step) =>
  `The plan isn't finished: step ${step.n} (${step.title}) is ${step.status === "fail" ? "failing" : "not started"}. ` +
  `Run it with kriya_step. If it can't go on, say exactly why; don't report the task as done.`

/**
 * The agent/turn-stopping hook (loop guard): the records decide, never what
 * the model says. Once per turn and step reached, so an agent that keeps
 * stopping is asked again only after a step has moved, at most once per step.
 * @param {{ cwd: (exec: any) => Promise<string>, readOnly?: (exec: any) => boolean, rows?: typeof planStatus, message?: (text: string) => any }} host
 */
export function finishHook(host) {
  const rowsOf = host.rows ?? planStatus
  const message = host.message ?? ((text) => endNote(text, "finish the plan"))
  const asked = new WeakMap()
  return async ({ agent, turn, signal }) => {
    if (host.readOnly?.({ agent })) return
    const cwd = await host.cwd({ agent, signal })
    const rows = rowsOf(cwd, String(agent.id))
    const next = nextStep(rows)
    if (!next) return
    const mark = `${turn}:${next.n}`
    if (asked.get(agent) === mark) return
    asked.set(agent, mark)
    agent.steer(message(finishNotice(next)))
  }
}

export const GUIDANCE_STRICT =
  " Give kriya_plan the task contract: kind, invariants (paths that must not change) and acceptance (commands that must also exit 0). " +
  "Each check runs cheapest first, so a syntax or type error comes back before the tests run. Tests may be added, never weakened; " +
  "don't add any, @ts-ignore or empty catches to get past a check. A bug fix must fail on the old code: add the failing test."

export const GUIDANCE_DEFENSIVE =
  " Think before you build: ask what else this change could break and how it could fail at run time. A plan of 2 or more steps needs a premortem: " +
  "failures (each with the test that proves it can't happen), blast_radius and negatives. Tests of neighbouring code run before any pass; the diff is " +
  "checked for broken callers and missing awaits; anything new needs a test with a bad input."

// The local environment (owner, 2026-12-03). Ask and Auto run commands in DSH's folder sandbox, where
// writes outside the folder and the temp folder fail; nothing there can be approved in Auto
export function devenvGuidance(platform = process.platform) {
  const docker =
    platform === "darwin"
      ? "`open -g -a Docker` (or `open -g -a OrbStack` if that is what's installed)"
      : platform === "win32"
        ? '`Start-Process "$env:ProgramFiles\\Docker\\Docker\\Docker Desktop.exe"`'
        : "`systemctl --user start docker-desktop`"
  return ` Local environment: in Ask and Auto, commands run in a folder sandbox, so writes outside this folder and the temp folder fail with "Operation not permitted". Never set HOME or move a tool's settings to get around it (it breaks the project's own commands); if a tool still can't run, say exactly what failed. Node versions: \`fnm exec --using=<version> -- <command>\`, never \`fnm use\` (it writes outside the folder). Docker: when \`docker info\` says the daemon isn't running, start it yourself with ${docker}, then run \`docker info\` every 5 s for up to 2 minutes; ask the person only if Docker isn't installed or still isn't up. Local Supabase (\`supabase start\`, \`status\`, \`db reset\`, \`migration up\`) is yours to run; --linked and hosted databases are the person's. Every step resends the whole conversation, so make independent searches and reads in one step, and don't re-read a file you already have.`
}

export const GUIDANCE_RECON =
  ` Before reading a file, call code_outline for its symbols and read only the lines you need (at most ${MAX_READ_LINES} per read). Before changing something shared, call code_impact to see what imports it.`

function reconTools(host) {
  const OBJECT = { schema: { type: "object", additionalProperties: true, properties: {} } }
  const guarded = (work) => async (args, exec) => {
    try {
      return await work(await host.cwd(exec), args)
    } catch (error) {
      if (error instanceof ReconError) throw new VerifyError(error.message)
      throw error
    }
  }
  return [
    defineTool({
      name: "code_outline",
      description: "A source file's functions, classes, types and constants with their line numbers, and its length. Use it before reading a file, then read only the lines you need.",
      parameters: { path: { type: "string", required: true, description: "The file, relative to the session's folder." } },
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: `${v.path} (${v.lines} lines)\n${v.symbols.map((s) => `${s.line}: ${s.kind} ${s.name}`).join("\n") || "No symbols recognised."}${v.cut ? `\n… ${v.cut} more` : ""}` }] },
      execute: guarded((cwd, args) => outline(cwd, args.path)),
      presentCall: (args) => ({ card: "generic", title: "Outline", kind: "read", rawInput: String(args.path ?? "") }),
    }),
    defineTool({
      name: "code_impact",
      description: "The project's files that import a file, so you know what a change can break before you make it.",
      parameters: { path: { type: "string", required: true, description: "The file, relative to the session's folder." } },
      output: { ...OBJECT, render: (_a, v) => [{ type: "text", text: impactText(v) }] },
      execute: guarded((cwd, args) => impact(cwd, args.path)),
      presentCall: (args) => ({ card: "generic", title: "Impact", kind: "read", rawInput: String(args.path ?? "") }),
    }),
  ]
}

/** tools/post-execute (recon): a long read reaches the model as one page, never as a refusal */
export function readHook(env = process.env) {
  return async (exec, result, next) => {
    const decision = await next()
    if (exec.name !== "read" || !exec.agent || decision.kind !== "accept" || result.isError || Object.hasOwn(decision, "content")) return decision
    const text = readPage(result.value ?? {},
      leanAgent(exec.agent, env) ? LEAN_READ_LINES : undefined,
    )
    return text ? { ...decision, content: [{ type: "text", text }] } : decision
  }
}

/**
 * Plan todos (owner, 2026-12-05: "categorized into sections, each marked done"): the plan's steps as
 * DSH's task list, from the ledger only, so the person sees a checklist tick off as kriya_verify passes
 * steps; no model call writes it. One in progress: the first open step. Blocked and skipped say so.
 * @param {Array<{ n: number, title: string, status: string }> | undefined} rows planStatus
 */
export function planTodos(rows) {
  if (!rows?.length) return []
  const open = rows.find(
    (r) => !["pass", "blocked", "skipped"].includes(r.status),
  )
  return rows.map((r) => ({
    content: `${r.n}. ${String(r.title).slice(0, 180)}${r.status === "blocked" ? " (blocked: needs you)" : r.status === "skipped" ? " (skipped)" : ""}`,
    status:
      r.status === "pass"
        ? "completed"
        : r === open
          ? "in_progress"
          : "pending",
  }))
}

/** tools/post-execute: after a lead's kriya_plan, kriya_step or kriya_verify, the plan's todos on its own session */
export function todoHook(host) {
  return async (exec, result, next) => {
    const decision = await next()
    if (
      !["kriya_plan", "kriya_step", "kriya_verify"].includes(exec.name) ||
      !exec.agent?.session ||
      host.isBuilder(exec)
    )
      return decision
    try {
      const todos = planTodos(
        planStatus(await host.cwd(exec), String(exec.agent.id)),
      )
      const key = JSON.stringify(todos)
      if (todos.length && host.last.get(exec.agent) !== key) {
        host.last.set(exec.agent, key)
        exec.agent.session.append("todo/write", { todos })
      }
    } catch {
      // The checklist is a view; the work goes on without it
    }
    return decision
  }
}

// This process's own Node: always there, and 24 reads ESM in a `.js` too
const NODE_CHECK = [process.execPath, "--check"]
const PARSERS = {
  ".js": () => NODE_CHECK,
  ".mjs": () => NODE_CHECK,
  ".cjs": () => NODE_CHECK,
  ".py": () => [...python().split(" "), "-c", "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read(), sys.argv[1])"],
}

/** The parse error of one file, or undefined: reads it, never runs it */
export function parseError(file) {
  const parser = PARSERS[extname(file)]?.()
  if (!parser) return Promise.resolve(undefined)
  const [bin, ...args] = parser
  // Only a parser that ran and said SyntaxError: a missing Python (or Windows' Store stub) isn't the file's fault
  return new Promise((done) => execFile(bin, [...args, file], { timeout: 10_000, windowsHide: true }, (error, _out, stderr) => done(error && !error.killed && /SyntaxError|IndentationError|TabError/.test(stderr) ? String(stderr).trim().slice(0, 1200) : undefined)))
}

/** tools/post-execute (strict): level 1 of the ladder, on the edit itself, so a broken file costs no check run */
export function syntaxHook(host) {
  const check = host.parse ?? parseError
  return async (exec, result, next) => {
    const decision = await next()
    const path = exec.arguments?.file_path
    if (decision.kind !== "accept" || result.isError || !["write", "edit"].includes(exec.name) || typeof path !== "string" || !exec.agent || Object.hasOwn(decision, "content") || Object.hasOwn(decision, "value")) return decision
    const file = resolve(await host.cwd(exec), path)
    const error = parseable(dirname(file), basename(file)) && (await check(file))
    if (!error) return decision
    return { ...decision, content: [...(result.content ?? []), { type: "text", text: `This file no longer parses; fix it before going on:\n${error}` }] }
  }
}

/** The tools a builder doesn't need for this step: heavy families (src/lean.js) its words don't call for */
export function toolsToHide(names, step, env = process.env) {
  const text = toolIntent(`${step.title} ${step.doneWhen} ${step.files.join(" ")}`, env)
  return names.filter((name) => heavyFamilies(env).some(([tool, words]) => tool.test(name) && !words.test(text)))
}

// Harness 2.0 W2: kriya_advise (Kriya-Tavi docs/kriya-harness/upgrade_2.0/ORCHESTRA.md §3).
// A builder may ask the head level a question, twice per attempt: the answer
// comes from a fresh child of the head (a builder can't have children: DSH
// refuses depth 2, W0 spike S2) that can only read files. Advice is guidance,
// never evidence: nothing here decides pass, fail or done
export const ADVICE_LIMIT = 2
export const ADVICE_MS = 60_000
export const ADVICE_CHARS = 4000
export const ADVISOR_TOOLS = new Set(["read", "read_image", "grep", "glob"])
// Cascade's scout reads like the advisor, with the outline and impact tools
export const SCOUT_TOOLS = new Set([
  ...ADVISOR_TOOLS,
  "code_outline",
  "code_impact",
])

const blocksText = (blocks) =>
  (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim()

/** What the advisor is told: the task, the builder's step, its question; it reads, it changes nothing */
export function advisePrompt(plan, n, question) {
  const step = plan?.steps?.[n - 1]
  return [
    "You are advising the builder of one step of a larger task. You can read files; you change nothing and run nothing.",
    "",
    ...(plan ? [`Goal of the task: ${plan.goal}`] : []),
    ...(step ? [`The builder's step: ${n}. ${step.title}`, `It is done when: ${step.doneWhen}`] : []),
    "",
    "The builder asks:",
    question,
    "",
    "Answer in at most 15 lines: the likely cause or the approach, and the files and lines to look at. Don't write the whole change.",
  ].join("\n")
}

export function adviseTool(host) {
  return defineTool({
    name: "kriya_advise",
    description:
      `Ask a stronger model one focused question about your step when you are stuck: a failing check you can't explain, an API you're unsure of, a design choice. It reads the project and answers; it changes nothing. At most ${ADVICE_LIMIT} questions per attempt.`,
    parameters: {
      question: { type: "string", required: true, description: "The question, with the error or code it is about (up to 2,000 characters)." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { advice: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: value.advice }],
    },
    execute: (args, exec) => host.advise(exec, typeof args.question === "string" ? args.question : ""),
    presentCall: (args) => ({ card: "generic", title: "Ask for advice", kind: "think",
      rawInput:
        typeof args.question === "string" ? args.question.slice(0, 120) : "",
    }),
  })
}

/** The lead's own words for a decision, kept across compactions (src/decisions.js, switch decisions) */
export function noteTool(host) {
  return defineTool({
    name: "kriya_note",
    description:
      "Record a decision later work depends on: a choice between approaches, a constraint you found, or an approach you tried and dropped. It's kept word for word when the conversation is condensed. Only what you couldn't tell from the code: no progress, no plans, no secrets.",
    parameters: {
      what: { type: "string", required: true, description: "The decision, in one sentence." },
      why: { type: "string", required: true, description: "The reason, in one sentence." },
      rejected: { type: "array", items: { type: "string" }, description: "Up to 3 approaches not taken, each with why not." },
      files: { type: "array", items: { type: "string" }, description: "The files it's about." },
      replaces: { type: "string", description: "The id of an earlier decision this one replaces (D3)." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { id: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: `Noted as ${value.id}.` }],
    },
    execute: async (args, exec) => {
      if (!exec.agent || !host.lead(exec)) throw new NoteError("Only the lead keeps notes.")
      return host.note(exec, args)
    },
    presentCall: (args) => ({ card: "generic", title: "Note a decision", kind: "think", rawInput: typeof args.what === "string" ? args.what.slice(0, 120) : "" }),
  })
}

// Cascade (src/scout.js): the head asks the cheapest level a read-only question instead of reading itself
export function scoutTool(host) {
  return defineTool({
    name: "kriya_scout",
    description: `Ask a free scout one precise question about this project (where is X, what calls Y, what does this error come from). It reads files on this computer's model and answers with paths, line numbers and symbols; it changes nothing. Cheaper than reading many files yourself. At most ${SCOUT_CALLS} per session.`,
    parameters: {
      question: {
        type: "string",
        required: true,
        description:
          "One precise question, with any error text it is about (up to 1,500 characters).",
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: true,
        properties: { report: { type: "string", required: true } },
      },
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    execute: (args, exec) =>
      host.scout(exec, typeof args.question === "string" ? args.question : ""),
    presentCall: (args) => ({
      card: "generic",
      title: "Scout",
      kind: "search", rawInput: typeof args.question === "string" ? args.question.slice(0, 120) : "" }),
  })
}

const SWARM_PART = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", required: true, description: "The part, in a few words." },
    task: { type: "string", required: true, description: "What the part's builder does, complete on its own: it sees nothing else of this conversation." },
    paths: { type: "array", required: true, items: { type: "string" }, description: "The files or folders, relative to the project, it may change; no other part may name the same ones or ones inside them." },
    done_when: { type: "string", description: "What is true, and checkable by the project's check, when it is done. Default: the project's check passes." },
  },
}

// Swarm v2 (HX8, swarm2 on): ids, dependencies and untracked inputs; off, the schema above, byte for byte
const SWARM_PART_2 = {
  ...SWARM_PART,
  properties: {
    ...SWARM_PART.properties,
    paths: { ...SWARM_PART.properties.paths, description: "The files or folders, relative to the project, it may change. Parts that run at the same time may not share one; a part may change what a part it runs after changed." },
    id: { type: "string", description: "A short id for the part (default p1, p2, …), for other parts' after." },
    after: { type: "array", items: { type: "string" }, description: "Ids of parts this one needs first; it starts from the project as they left it, new files included. No cycles." },
    inputs: { type: "array", items: { type: "string" }, description: "Untracked files of the project this part needs to read; copied in read-only." },
  },
}

/** kriya_swarm (src/swarm.js): the Swarm work mode's parts, at once, each in its own worktree */
export function swarmTool(host, v2 = process.env.KRIYA_SWARM2 === "on") {
  return defineTool({
    name: "kriya_swarm",
    description: v2
      ? `Run ${MIN_PARTS} to ${MAX_PARTS} parts of the job, each built and checked by its own run in its own copy of the project, then apply the parts that passed and changed only their own paths. Independent parts run at the same time and must touch disjoint paths; a part that needs another's result names it in after and starts once that one is applied. A failed part is retried once. Afterwards, run kriya_verify on the whole project.`
      : `Run ${MIN_PARTS} to ${MAX_PARTS} independent parts of the job at the same time, each built and checked by its own run in its own copy of the project, then apply the parts that passed and changed only their own paths. Parts must touch disjoint paths and not need each other's results. Afterwards, run kriya_verify on the whole project.`,
    parameters: {
      parts: { type: "array", required: true, items: v2 ? SWARM_PART_2 : SWARM_PART, description: `${MIN_PARTS} to ${MAX_PARTS} parts.` },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { report: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    execute: async (args, exec) => ({ report: await host.swarm(exec, args.parts) }),
    presentCall: (args) => ({
      card: "generic",
      title: "Swarm",
      kind: "execute",
      rawInput: Array.isArray(args.parts) ? args.parts.map((p) => p?.title).filter(Boolean).join(" · ").slice(0, 160) : "",
    }),
  })
}

const headCommit = (root) => git(["rev-parse", "--verify", "-q", "HEAD"], { cwd: root }).then((r) => (r.code === 0 ? r.stdout.trim() : undefined))

/** The plan's base commit, recorded once per plan (the commit HEAD was on when it was made). */
export async function recordBase(root, sessionId) {
  const sha = await headCommit(root)
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) return undefined
  const progress = readProgress(root, sessionId)
  if (!progress.plan || progress.plan.base) return progress.plan?.base
  writeProgress(root, sessionId, { ...progress, plan: { ...progress.plan, base: sha } })
  return sha
}

const MILESTONE = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", required: true, description: "The milestone, in a few words." },
    done_when: { type: "string", required: true, description: "What is true, and checkable, when it is done." },
  },
}
const withRoles = (item, roles) =>
  roles ? { ...item, properties: { ...item.properties, roles: { type: "array", items: { type: "string", enum: roles }, description: "The roles its steps will need." } } } : item

/** The Explore card: the person keeps one passing take (DSH's question card, keyboard-selectable). No UI or no answer: undefined. */
export async function askTake(questions, exec, survivors, title) {
  const answer = await questions
    ?.ask({ agent: exec.agent, signal: AbortSignal.any([exec.signal, AbortSignal.timeout(CHECK_QUESTION_MS)]), questions: [takeQuestion(survivors, title)] })
    .catch(() => undefined)
  const label = answer?.answers?.find((a) => a.id === "kriya-explore")?.selected?.[0]
  return survivors.find((t) => `Take ${t.v}` === label)?.v
}

export const REPLACE = "Replace them"

/** The harness asks the person whether to replace open milestones; only their selected "Replace them" counts. No UI: no. */
export async function askReplan(questions, exec) {
  const answer = await questions
    ?.ask({
      agent: exec.agent,
      signal: AbortSignal.any([exec.signal, AbortSignal.timeout(CHECK_QUESTION_MS)]),
      questions: [
        {
          id: "kriya-replan",
          header: "Milestones",
          question: "Replace this project's milestones with a new list?",
          detail: "The agent wants to replace milestones that aren't all done yet. Finished work stays; only the list of what comes next changes.",
          options: [
            { label: REPLACE, description: "Use the agent's new list from now on." },
            { label: NOT_NOW, description: "Keep the current milestones." },
          ],
        },
      ],
    })
    .catch(() => undefined)
  return answer?.answers?.find((a) => a.id === "kriya-replan")?.selected?.[0] === REPLACE
}

/** kriya_milestones (Harness 2.0 W10): the head records the long work's milestones, once per project unless the person agrees to replace them. */
export function milestonesTool(host) {
  return defineTool({
    name: "kriya_milestones",
    description: `For long work that one plan can't hold: record 1 to ${MAX_MILESTONES} milestones in order. Then plan each with kriya_plan, one at a time; the next is planned only after the current one's every step passes.`,
    parameters: {
      milestones: { type: "array", required: true, items: withRoles(MILESTONE, host.roles), description: `1 to ${MAX_MILESTONES} ordered milestones.` },
      replan: { type: "boolean", description: "Replace milestones still in progress; the person is asked first." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { milestones: { type: "array", required: true, items: { type: "object", additionalProperties: true, properties: {} } } } },
      render: (_args, value) => [{ type: "text", text: `Milestones recorded (${value.milestones.length}):\n${value.milestones.map((m, i) => `${i + 1}. ${m.title}`).join("\n")}\nPlan milestone 1 with kriya_plan.` }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new VerifyError("kriya_milestones needs a session.")
      if (host.isBuilder(exec)) throw new VerifyError("A step's builder doesn't set milestones; build your step and stop.")
      const root = projectRoot(await host.cwd(exec))
      const replan = args?.replan === true && (await askReplan(host.questions?.(), exec))
      if (args?.replan === true && !replan) throw new VerifyError("The person kept the current milestones. Work through them with kriya_plan.")
      const ledger = await saveMilestones(root, args?.milestones, { roles: host.roles, replan })
      return plain({ milestones: ledger.milestones.map((m) => ({ title: m.title, status: m.status })) })
    },
    presentCall: () => ({ card: "generic", title: "Milestones", kind: "think", rawInput: "" }),
  })
}

/**
 * The head's orchestration guidance (Harness 2.0, ORCHESTRA §1): recon cheaply, delegate the bulk to
 * builders on the worker level, design each step so a small model passes first time, protect the checks.
 * Only the parts whose tools exist are named.
 */
export function orchestraGuidance({ recon = false, blueprint = false, specTests = false, milestones = false } = {}) {
  return [
    "You are the lead of an orchestrated session: builder models on a cheaper level do the bulk of the work, and a step you delegate costs far less than editing it yourself. Work like a principal tech lead:",
    `- Recon first, cheaply: ${recon ? "code_outline, code_impact and " : ""}targeted reads of only what the task touches. Find the root cause before planning a fix.`,
    `- Delegate: anything beyond a trivial one-line edit (a feature, a multi-file change, a fix that needs a test) goes through ${milestones ? "kriya_milestones for long work, then " : ""}kriya_plan and kriya_step. Builders iterate against the project's check; don't do trial-and-error edits yourself.`,
    ...(blueprint ? ["- Give every step a blueprint: the approach, the exact symbols and files, the edge and error cases, and how to prove it. A precise blueprint is what lets a small builder pass on its first attempt."] : []),
    specTests
      ? "- A non-trivial fix or feature that no behavioural test covers gets a qa step with spec_tests: true before the code steps, or an acceptance command, so no builder can pass by weakening or skipping a check."
      : "- A non-trivial fix or feature that no behavioural test covers gets that test in its step's done_when, so no builder can pass by weakening or skipping a check.",
    "- Edit directly only for a trivial one-line change. After kriya_step returns, read its result and decide the next step; never redo a step's work yourself.",
    "- Report only what kriya_step and kriya_verify proved.",
  ].join("\n")
}

/** One kriya_verify outcome in the run record: the verdict and exit, never the check's output */
export function recordVerdict(exec, result, write = record) {
  const session = exec?.agent?.session
  const cwd = session?.header?.cwd
  if (exec?.name !== "kriya_verify" || typeof session?.id !== "string" || !cwd) return false
  const v = result?.value && typeof result.value === "object" ? result.value : {}
  return write(cwd, session.id, "verify", {
    agent: String(exec.agent.id),
    status: result?.isError ? "error" : v.status,
    step: v.step,
    verdict: v.verdict,
    exit: v.exitCode,
    failure: v.failure,
    timedOut: v.timedOut,
  })
}

/**
 * The project journal's side of the decision notes (Harness 4.0 H4-14, src/journal.js): when a turn ends, the lead's
 * decisions are offered to the person, and what the person kept reaches a lead once its work is on those files.
 */
function journalNotes(ctx, { isLead, cwdOf, learn, kept, home }) {
  const leads = new WeakMap()
  const worked = new WeakMap()
  const shown = new WeakMap()
  ctx.on("agent/created", ({ agent }) => void (isLead(agent) && agent.session && leads.set(agent.session, agent)))
  ctx.on("session/event", (session, event) => {
    const agent = ["turn/start", "turn/end"].includes(event?.type) ? leads.get(session) : undefined
    if (!agent) return
    // H4-28: at work, then left, with what its files held (src/left.js)
    if (event.type === "turn/start") learn(agent, (n) => void delete n.left)
    else learn(agent, (n) => (turnEnded(n), leave(n, projectRoot(cwdOf(agent)))))
  })
  ctx.on("tools/result", (exec) => {
    // What a session read from outside is said beside its offers, with or without local memory
    noteToolResult(exec?.agent?.session?.id, exec?.name, home)
    const path = exec?.arguments?.file_path
    const cwd = exec?.agent && isLead(exec.agent) && cwdOf(exec.agent)
    if (!cwd || !["read", "edit", "write"].includes(exec.name) || typeof path !== "string") return
    if (!worked.has(exec.agent)) worked.set(exec.agent, new Set())
    const files = worked.get(exec.agent)
    if (files.size < 500) files.add(projectPath(projectRoot(cwd), resolve(cwd, path)))
  })
  lateText(
    ctx,
    {
      name: "kriya:journal",
      // After the decision notes (10261) and rea (10262)
      order: 10263,
      text: ({ scope }) => {
        const cwd = scope?.session && isLead(scope) && cwdOf(scope)
        if (!cwd) return ""
        try {
          const entries = readJournal(cwd, home)
          if (!entries.length) return ""
          const root = projectRoot(cwd)
          const planned = readProgress(root, String(scope.id)).plan?.steps?.flatMap((s) => s.files ?? []) ?? []
          const ids = chosen(entries, shown.get(scope) ?? [], { root, paths: [...(worked.get(scope) ?? []), ...planned], said: (kept.get(scope) ?? []).join("\n") })
          shown.set(scope, ids)
          return journalText(root, entries, ids, home)
        } catch {
          // A damaged journal never stops a request; `kriya journal` and the Progress tab say what is wrong
          return ""
        }
      },
    },
    { KRIYA_CONTEXT_ENGINE: "on" },
  )
}

/**
 * Where you left off (Harness 4.x H4-28, src/left.js): before a new session's first request the person is asked, once,
 * whether to go on from the last one. The card is late text, and there is none until they say yes.
 */
function leftNotes(ctx, { isLead, cwdOf }) {
  const first = new WeakSet()
  const cards = new WeakMap()
  const fromPerson = (m) => m?.source?.kind === "user"
  ctx.on("agent/inbox/inserted", ({ agent, message }) => {
    if (!agent?.session || !isLead(agent) || !fromPerson(message)) return
    if (!(agent.session.snapshotEvents?.() ?? []).some((e) => e?.type === "user/message" && fromPerson(e.data))) first.add(agent)
  })
  const name = "kriya:left"
  lateText(ctx, { name, order: 10267, text: ({ scope }) => cards.get(scope) ?? "" }, { KRIYA_CONTEXT_ENGINE: "on" })
  ctx.on("system-prompt/assemble", async (assembly, context, next) => {
    const agent = context?.scope
    if (agent && first.delete(agent)) {
      try {
        const cwd = cwdOf(agent)
        const left = cwd && (await leftOff(cwd, { session: String(agent.id) }))
        if (left && (await askLeft(ctx.get("userQuestions"), { agent, signal: context.signal }, cwd, left, CHECK_QUESTION_MS))) {
          if (left.untrusted) markSessionUntrusted(agent.session.id)
          cards.set(agent, leftCard(left))
          // This assembly read the texts before the person answered
          const own = assembly.contexts?.find((c) => c.name === name)
          if (own) own.text = cards.get(agent)
        }
      } catch {
        // Records that can't be read: the session starts as if there were none
      }
    }
    return next()
  })
}

/**
 * Decision notes (Session 1A, switch decisions; src/decisions.js), part of the context engine: the kriya_note
 * tool, what the records show about checks, undone attempts and changed files, and the late text that brings
 * it back after a compaction.
 */
function decisionNotes(ctx, { host, folders, builders, kept, startOnce, note, home, out }) {
  const marks = sessionMarks(ctx)
  const leads = new Map()
  const isLead = (agent) => !builders.has(String(agent?.id)) && agent?.session?.header?.origin !== "subagent"
  const cwdOf = (agent) => folders.get(agent) ?? agent.session?.header?.cwd
  /** Code's own notes never stop a tool; a file that can't be written is told once in the run record */
  const learn = (agent, change) => {
    const cwd = cwdOf(agent)
    if (!cwd) return
    try {
      changeNotes(notesFile(cwd, agent.session.id, home), (n) => change(n, { seq: agent.session.seq ?? 0 }))
    } catch (error) {
      startOnce(agent, "decisions-unsaved", { reason: String(error?.code ?? error?.message ?? error).slice(0, 120) }, "skip")
    }
  }
  const { builder } = out
  out.builder = (id, lead, live) => {
    leads.set(id, lead)
    if (leads.size > 200) leads.delete(leads.keys().next().value)
    return builder?.(id, lead, live)
  }
  ctx.on("agent/created", ({ agent }) => {
    if (!isLead(agent)) return
    startOnce(agent, "decisions")
    // A resumed session: its constraints are quoted from the log, not from the messages this process saw arrive
    const said = (agent.session?.snapshotEvents?.() ?? []).filter((e) => e.type === "user/message" && e.data?.source?.kind === "user").map((e) => (e.data.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("\n"))
    if (said.length && !kept.has(agent)) kept.set(agent, said)
  })
  ctx.on("tools/result", (exec, result) => {
    if (!["kriya_verify", "kriya_step"].includes(exec?.name) || !exec.agent || !isLead(exec.agent)) return
    const cwd = cwdOf(exec.agent)
    learn(exec.agent, (n, at) => {
      learnRuns(n, readProgress(projectRoot(cwd), String(exec.agent.id)).runs, at)
      if (exec.name === "kriya_step") learnBuilders(n, result?.value, at)
    })
  })
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next()
    const path = exec.arguments?.file_path
    const lead = exec.agent && (leads.get(String(exec.agent.id)) ?? (isLead(exec.agent) ? exec.agent : undefined))
    if (!lead || decision.kind !== "accept" || result?.isError || !["write", "edit"].includes(exec.name) || typeof path !== "string") return decision
    const cwd = await host.cwd(exec)
    const full = resolve(cwd, path)
    let symbols = []
    try {
      symbols = symbolsAt(readFileSync(full, "utf8"), extname(full), exec.name === "edit" ? exec.arguments.new_string : undefined)
    } catch {
      // Gone or not text: the file's name is still worth keeping
    }
    learn(lead, (n, at) => touch(n, projectPath(projectRoot(cwd), full), symbols, at))
    return decision
  })
  journalNotes(ctx, { isLead, cwdOf, learn, kept, home })
  leftNotes(ctx, { isLead, cwdOf })
  ctx.tools.register(
    noteTool({
      lead: (exec) => isLead(exec.agent),
      note: async (exec, args) => {
        const id = changeNotes(notesFile(await host.cwd(exec), exec.agent.session.id, home), (n) => decide(n, args, { seq: exec.agent.session.seq ?? 0 }))
        note(exec.agent, "context", { event: "decision", id })
        return { id }
      },
    }),
  )
  const shown = new WeakMap()
  lateText(
    ctx,
    {
      name: "kriya:decisions",
      // After the digest (10258), before the kept request (10300)
      order: 10261,
      text: ({ scope }) => {
        if (!scope?.session || !isLead(scope)) return ""
        const { condensed, since, key } = marks(scope.session)
        // Until something is condensed, the conversation has it all; then one text until the next compaction
        if (!condensed) return ""
        const cwd = cwdOf(scope)
        const notes = cwd && readNotes(notesFile(cwd, scope.session.id, home))
        if (shown.get(scope)?.key !== key || notes?.entries?.some(e => e.bound || e.withdrawn)) {
          shown.set(scope, { key, text: notes ? notesText(notes, { since }) : "" })
        }
        return shown.get(scope).text
      },
    },
    { KRIYA_CONTEXT_ENGINE: "on" },
  )
}

/**
 * Harness 3.0 wave D (HX11, HX12; Kriya-Tavi docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md):
 * the context engine (digest at compaction, read de-dup, test-output shaping, repo map), tool repair,
 * routing per step and diagnostics after edits. Each part registers listeners only when its switch is
 * on; with all off this returns an empty object and nothing is registered (HXT-REG-02).
 */
export function waveDEngines(ctx, { host, folders, builders, readOnly, levels, resting = () => false, env = process.env, home = undefined }) {
  const out = {}
  const recordOn = env.KRIYA_RUN_RECORD === "on"
  const note = (agent, kind, fields) => {
    const session = agent?.session
    if (recordOn && session?.header?.cwd && typeof session.id === "string") record(session.header.cwd, session.id, kind, fields)
  }
  const started = new Set()
  const startOnce = (agent, engine, fields = {}, kind = "engine") => {
    const key = `${agent?.session?.id}:${engine}`
    if (started.has(key)) return
    started.add(key)
    note(agent, kind, { engine, ...fields })
  }
  // Silent-failure guard: a seam an engine needs is missing → fail loud at load, naming it
  const need = (engine, ...seams) => {
    for (const seam of seams) if (!ctx?.[seam]) throw new Error(`kriya-loop: the DSH seam ctx.${seam} is missing; ${engine} can't load.`)
  }
  const contextOn = env.KRIYA_CONTEXT_ENGINE === "on"
  if (contextOn) need("context-engine", "on", "systemPrompt")
  if (env.KRIYA_TOOL_REPAIR === "on") need("tool-repair", "on", "tools")
  if (env.KRIYA_DIAGNOSTICS === "on") need("diagnostics", "on", "shell", "shellEnv")
  if (recordOn) ctx.on("tools/pre-execute", async (exec, next) => {
    const step = boundary({ cwd: exec.agent?.session?.header?.cwd, session: exec.agent?.session?.id, env, home }, "tool")
    let status = "ok"
    const cancel = () => {
      if (status !== "stopped") step("cancel", "stopped")
      status = "stopped"
    }
    exec.signal?.addEventListener("abort", cancel, { once: true })
    try {
      const result = await next()
      if (exec.signal?.aborted) cancel()
      if (result?.kind === "reject" || result?.kind === "block") {
        status = "stopped"
        step("deny", status)
      } else if (step("grant") !== "dispatch") {
        status = "stopped"
        return { kind: "reject", reason: "Cancelled" }
      }
      return result
    } catch (error) {
      status = exec.signal?.aborted ? "stopped" : "error"
      step("deny", status)
      throw error
    } finally {
      exec.signal?.removeEventListener("abort", cancel)
      step("final", status)
    }
  })
  if (contextOn) {
    const projects = new Map()
    const textOf = content => typeof content === "string" ? content : Array.isArray(content) ? content.filter(x => x?.type === "text").map(x => x.text).join("\n") : undefined
    const kept = new WeakMap()
    const compacted = new Map()
    const touched = new Map()
    const failing = new Map()
    const condensed = compactions(ctx)
    const dedup = readDedup()
    const maps = repoMaps()
    const firstBuilds = new Set()
    const attemptsSeen = new Map()
    const sessionOf = (agent) => String(agent?.session?.id ?? agent?.id)
    // HXR-40: headless profiles don't load kriya-context, so record cache:break here (without duplicating cache:expose from my-mcp)
    const trackCache = recordOn && ctx.get?.("profileContext")?.name !== "kriya"
    const sections = trackCache ? new Map() : null
    const sessionCwds = trackCache ? new Map() : null
    const cache = trackCache
      ? cacheTracker({
          sections,
          onEvent: (id, event) => {
            if (event.event !== "break") return
            const cwd = sessionCwds.get(String(id)) ?? ctx.get?.("sessions")?.get(id)?.header?.cwd
            if (cwd) record(cwd, id, "cache", { ...event, engine: "context-engine" })
          },
        })
      : null
    if (trackCache) {
      ctx.on("system-prompt/assemble", async (assembly, context, next) => {
        const result = await next()
        collectSections(sections, result)
        return result
      })
    }
    ctx.on("agent/created", ({ agent }) => {
      startOnce(agent, "context-engine")
      if (sessionCwds && typeof agent?.session?.id === "string" && agent.session.header?.cwd) {
        sessionCwds.delete(agent.session.id)
        sessionCwds.set(agent.session.id, agent.session.header.cwd)
        if (sessionCwds.size > 200) sessionCwds.delete(sessionCwds.keys().next().value)
      }
    })
    ctx.on("agent/inbox/inserted", ({ agent, message }) => {
      if (message?.source?.kind !== "user") return
      const text = (Array.isArray(message.content) ? message.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n")
      if (text) kept.set(agent, [...(kept.get(agent) ?? []), text])
    })
    // A compaction checkpoint in the request (dsh-compaction's marker): the digest grows, earlier reads stop counting
    ctx.on("llm/stream", (options, next) => {
      const id = options?.sessionId
      if (id && !options.purpose) {
        try {
          const project = projects.get(String(id))
          if (project) {
            const callers = new Map()
            const items = []
            for (const message of options.messages ?? []) {
              for (const block of Array.isArray(message?.content) ? message.content : [])
                if (block?.type === "tool-call") callers.set(block.id, block.name)
              if (message?.role === "tool") items.push({ id: message.toolCallId, tool: callers.get(message.toolCallId), text: textOf(message.content) })
            }
            overlapFor(project, String(id)).request(items, false)
          }
          cache?.request(id, options)
        } catch {
          // Measuring never stops a request
        }
        const marks = (options.messages ?? []).filter((m) => m?.source?.kind === "compact-checkpoint").map((m) => String(m.source.compactionId ?? ""))
        // Count + id: a second compaction without a compactionId is still a new checkpoint
        const last = marks.length ? `${marks.length}:${marks.at(-1)}` : ""
        if (last && compacted.get(String(id)) !== last) {
          compacted.set(String(id), last)
          dedup.compacted(String(id))
        }
      }
      return next()
    })
    // A record keeps a part of a check's output, which can lack the failing test's own words: they are read as the check ends
    const failed = new WeakMap()
    const { run } = host
    if (run)
      host.run = async (command, exec, ...rest) => {
        const ended = await run(command, exec, ...rest)
        if (exec?.agent && ended?.exitCode !== 0) failed.set(exec.agent, { command, test: firstFailure(command, ended?.output) })
        return ended
      }
    const testOf = (agent, command, kept) => {
      const last = failed.get(agent)
      return (last?.command === command && last.test) || firstFailure(command, kept)
    }
    // The last check that failed, by session: null once a later run passed. With no entry (a resumed session, a step
    // that a builder checked) the session's own progress file says it
    ctx.on("tools/result", (exec, result) => {
      if (!exec?.agent) return
      if (exec.name === "kriya_step") failing.delete(sessionOf(exec.agent))
      if (exec.name !== "kriya_verify") return
      const v = result?.value ?? {}
      const text = (result?.content ?? []).map((b) => b?.text ?? "").join("\n")
      if (v.status === "fail") failing.set(sessionOf(exec.agent), { command: v.command, step: v.step, at: new Date().toISOString(), test: testOf(exec.agent, v.command, text) })
      else if (v.status === "pass") failing.set(sessionOf(exec.agent), null)
    })
    const lastFailing = (agent, cwd) => {
      const session = sessionOf(agent)
      if (failing.has(session)) return failing.get(session)
      try {
        const run = cwd && readProgress(projectRoot(cwd), String(agent.id)).runs.at(-1)
        return run && run.status !== "pass" ? { command: run.command, step: run.step, at: run.at, test: testOf(agent, run.command, run.excerpt) } : null
      } catch {
        // No session id that names a file: nothing recorded
        return null
      }
    }
    /** What a shell command printed, shortened (src/test-shape.js, src/shell-output.js); undefined: as it was */
    const shellResult = async (exec, result, session) => {
      const v = result.value
      const passed = v.exitCode === 0
      if (passed && failing.get(session) && failing.get(session).command === exec.arguments?.command) failing.set(session, null)
      // Inside run_code the program gets the value, not this text. A command stopped half way isn't a finished one
      if (passed && (exec.parent || v.timedOut || v.signal || v.stopped !== undefined)) return undefined
      // Keyguard's filters wrap this listener, so the text here still has what they hide: cleaned first, then cut or saved
      const content = await ctx.get?.("kriyaFilters")?.clean(exec, result)
      if (!content || result.content.length !== 1) return undefined
      const [output, ...notes] = content
      const command = exec.arguments?.command
      const shaped = passed
        ? shapeShell({
            tool: exec.name,
            command,
            cwd: resolve(await host.cwd(exec), exec.arguments?.workdir ?? "."),
            root: projectRoot(await host.cwd(exec)),
            session,
            // What it printed, only when that is all there is
            stdout: v.stdout?.text === result.content[0].text ? v.stdout.text : undefined,
            truncated: Boolean(v.stdout?.truncated || v.stderr?.truncated),
            text: output.text,
            max: leanAgent(exec.agent, env) ? LEAN_READ_LINES : undefined,
            seen: (read) => dedup.check({ session, ...read }),
            repeat: (read) => dedup.check({ session, ...read }),
          })
        : shapeTestOutput({ command, output: output.text, exitCode: v.exitCode, session })
      if (shaped?.first) failing.set(session, { command, at: new Date().toISOString(), test: shaped.first })
      if (shaped) note(exec.agent, "context", passed ? { event: "shell-shaped", kind: shaped.kind, from: output.text.length, to: shaped.text.length } : { event: "test-shaped", runner: shaped.runner, failures: shaped.failures })
      // A filter says once why something is missing; that note goes with the text it is about
      return shaped ? [{ type: "text", text: shaped.text }, ...notes] : notes.length ? content : undefined
    }
    const shapeResult = async (exec, result, next) => {
      const decision = await next()
      if (!exec.agent) return decision
      const session = sessionOf(exec.agent)
      dedup.tick(session)
      if (decision.kind !== "accept" || result?.isError) return decision
      const path = exec.arguments?.file_path
      if (["write", "edit"].includes(exec.name) && typeof path === "string") {
        const full = resolve(await host.cwd(exec), path)
        dedup.changed(session, full)
        touched.set(session, [...new Set([...(touched.get(session) ?? []), path])].slice(-50))
        return decision
      }
      // A read another listener already rewrote (readHook's page) is not what the model saw in full: no dedup
      if (exec.name === "read" && result.value?.lines?.length && !Object.hasOwn(decision, "content") && typeof (result.value.path ?? path) === "string") {
        const v = result.value
        const text = v.lines.map((l) => l.text).join("\n")
        const unchanged = dedup.check({ session, path: resolve(await host.cwd(exec), String(v.path ?? path)), offset: v.offset, end: v.lines.at(-1).number, text, fresh: exec.arguments?.fresh === true })
        if (unchanged) return { ...decision, content: [{ type: "text", text: unchanged }] }
        return decision
      }
      if (["bash", "pwsh"].includes(exec.name) && Number.isInteger(result.value?.exitCode) && !Object.hasOwn(decision, "content")) {
        try {
          const content = await shellResult(exec, result, session)
          return content ? { ...decision, content } : decision
        } catch (error) {
          // A full disk or a home that can't be written: the output goes as it was printed
          startOnce(exec.agent, "shell-output", { reason: String(error?.code ?? error?.message ?? error).slice(0, 120) }, "skip")
        }
      }
      return decision
    }
    ctx.on("tools/post-execute", async (exec, result, next) => {
      const decision = await shapeResult(exec, result, next)
      const cwd = exec.agent?.session?.header?.cwd
      if (cwd && decision.kind === "accept" && !result?.isError && ["read", "grep", "glob", "search", "list"].includes(exec.name)) {
        try {
          const session = sessionOf(exec.agent)
          const project = projectRoot(cwd)
          projects.set(session, project)
          if (projects.size > 200) projects.delete(projects.keys().next().value)
          const raw = textOf(result.content)
          overlapFor(project, session).shape({
            id: exec.toolCallId ?? exec.callId ?? exec.call?.id, tool: exec.name,
            text: textOf(decision.content ?? result.content), originalBytes: Buffer.byteLength((raw ?? "").replaceAll("\r\n", "\n")),
            version: result.value?.version ?? result.value?.mtime, source: result.value?.path ?? exec.arguments?.file_path,
            offset: result.value?.offset ?? result.value?.lines?.[0]?.number
          })
        } catch {
          // Measurement must never change the shaped answer.
        }
      }
      return decision
    })
    out.builder = (id, lead, live) => {
      if (!live?.n) return
      const key = `${lead.id}:${live.n}`
      const k = (attemptsSeen.get(key) ?? 0) + 1
      attemptsSeen.set(key, k)
      if (k === 1) firstBuilds.add(id)
    }
    const planned = (cwd, agent) => {
      try {
        return Boolean(planStatus(cwd, String(agent.id))?.length)
      } catch {
        return false
      }
    }
    const openNames = (root, id) => {
      try {
        return readNamed(root, id).items.filter((i) => ["waiting", "missing"].includes(i.state))
      } catch {
        return []
      }
    }
    // The records as they stood when this compaction happened: files touched since are in the conversation
    const standing = new WeakMap()
    lateText(ctx, {
      name: "kriya:digest",
      // After the plan's state (10250), before the kept request (10300): late, so the shared prefix is unchanged
      order: 10258,
      text: ({ scope }) => {
        if (!scope) return ""
        const session = sessionOf(scope)
        // The event comes before the next request, the checkpoint in a request only with it: a resumed session has that one
        const mark = condensed(scope.session) || compacted.get(session)
        if (mark && standing.get(scope)?.mark !== mark) {
          const cwd = folders.get(scope) ?? scope.session?.header?.cwd
          let steps = []
          try {
            steps = (cwd && planStatus(cwd, String(scope.id))) || []
          } catch {
            steps = []
          }
          const root = cwd && projectRoot(cwd)
          standing.set(scope, { mark, steps, files: touched.get(session) ?? [], failing: lastFailing(scope, cwd), named: root ? openNames(root, String(scope.id)) : [], changes: root ? changeSizes(root) : [] })
        }
        const { mark: _mark, ...then } = (mark && standing.get(scope)) || {}
        // What failed then goes as soon as a run passes, or gives way to what failed since
        if (then.failing) {
          const now = lastFailing(scope, folders.get(scope) ?? scope.session?.header?.cwd)
          if (now?.at !== then.failing.at) then.failing = now && { later: true }
        }
        return compactionDigest({ constraints: constraintsOf(kept.get(scope) ?? []), compacted: Boolean(mark), ...then })
      },
      // Short ones in full with every snapshot: "unchanged" must never read as "no longer" (H4-22)
      always: ({ scope }) => {
        const constraints = constraintsOf((scope && kept.get(scope)) ?? [])
        return constraints.join("").length <= ALWAYS_CHARS ? compactionDigest({ constraints }) : ""
      },
    })
    if (env.KRIYA_DECISIONS === "on") decisionNotes(ctx, { host, folders, builders, kept, startOnce, note, home, out })
    // One map per agent until a compaction: a new one for every edited file, or none once planned, would cost the
    // cached conversation each time
    const shownMaps = new WeakMap()
    ctx.systemPrompt.section({
      name: "kriya:repo-map",
      order: 10256,
      interpolate: false,
      text: ({ scope }) => {
        const cwd = scope && (folders.get(scope) ?? scope.session?.header?.cwd)
        if (!cwd) return ""
        const mark = compacted.get(sessionOf(scope)) ?? ""
        const shown = shownMaps.get(scope)
        if (shown?.mark === mark) return shown.text
        const builder = builders.has(String(scope.id))
        if (!mapWanted({ builder, attempt: firstBuilds.has(String(scope.id)) ? 1 : 2, planned: !builder && planned(cwd, scope) })) return ""
        try {
          const { text, rebuilt } = maps.get(projectRoot(cwd), (kept.get(scope) ?? []).join("\n"))
          if (rebuilt) note(scope, "context", { event: "repo-map", chars: text.length })
          shownMaps.set(scope, { mark, text })
          return text
        } catch {
          return ""
        }
      },
    })
  }
  if (env.KRIYA_TOOL_REPAIR === "on") {
    ctx.on("agent/created", ({ agent }) => startOnce(agent, "tool-repair"))
    ctx.on(
      "tools/post-execute",
      repairHook({
        root: async (exec) => projectRoot(await host.cwd(exec)),
        // The calling agent's own view: a hidden tool is never suggested or used for a schema
        schema: (name, exec) => ctx.tools.schemas(exec?.agent).find((t) => t.name === name),
        names: (exec) => ctx.tools.schemas(exec?.agent).map((t) => t.name),
        load: (name, exec) => waiting.load?.(name, exec),
        note: (exec, fields) => note(exec.agent, "repair", fields),
      }),
    )
    // The session's model and whether it declares image input (as plugins/browser decides for screenshots)
    ctx.on(
      "tools/post-execute",
      visionHook({
        model: async (exec) => {
          const llm = ctx.get("llm")
          const routed = exec.agent?.session?.requestHeader?.()?.config
          const provider = routed?.provider ?? exec.agent?.options?.provider
          const model = routed?.model ?? exec.agent?.options?.model
          if (!llm?.resolveModelInfo || !provider || !model) return undefined
          const modalities = (await llm.resolveModelInfo(provider, model, exec.signal))?.inputModalities
          return { id: String(model), image: Array.isArray(modalities) ? modalities.includes("image") : undefined }
        },
      }),
    )
  }
  if (env.KRIYA_DIAGNOSTICS === "on") {
    const sandboxPolicy = ctx.shell.sandboxMode === undefined ? undefined : ctx.get("sandboxPolicy")
    ctx.on("agent/created", ({ agent }) => startOnce(agent, "diagnostics"))
    ctx.on(
      "tools/post-execute",
      diagnosticsHook({
        cwd: host.cwd,
        readOnly,
        sandboxed: (exec) => sandboxPolicy !== undefined && sandboxPolicy.resolve({ session: exec.agent.session })?.mode !== "danger-full-access",
        note: (exec, kind, fields) => note(exec.agent, kind, fields),
        // Exactly as kriya_verify runs a confirmed check: ctx.shell, the session's folder and sandbox policy
        run: async (command, exec, workdir, { timeoutMs, signal }) => {
          const policy = sandboxPolicy?.resolve({ session: exec.agent.session })
          const spec = ctx.shell.resolve({ command, workdir, timeoutMs, dshEnv: ctx.shellEnv.collect(exec), ...(policy !== undefined && { sandboxPolicy: policy }), signal })
          const result = await (await ctx.shell.execute(spec)).result()
          return { exitCode: result.exitCode, timedOut: result.timedOut, aborted: result.aborted, output: [result.stdout.text, result.stderr.text].filter(Boolean).join("\n") }
        },
      }),
    )
  }
  if (env.KRIYA_ROUTE_POLICY === "on") {
    const offered = levels ? ["head", ...(levels.coder ? ["coder"] : []), "worker"] : []
    const tierOf = (level) => (level === "head" ? levels?.head : level === "coder" ? levels?.coder : level === "worker" ? levels?.worker : undefined)
    const chosen = new Map()
    ctx.on("agent/created", ({ agent }) => startOnce(agent, "route-policy", levels ? { levels: offered.length } : { reason: "no orchestra levels offered (needs --orchestra and Kriya's head and worker levels)" }, levels ? "engine" : "skip"))
    if (levels) {
      const decide = (agent, cls, attempt, original) => {
        // A level whose model is rate-limited right now isn't one that is offered (R4-01)
        const { level, reason, cost } = chooseLevel({ cls, attempt, offered: offered.filter((l) => l === "head" || !resting(tierOf(l))), stats: readStats(), adaptive: true })
        // Code's own escalation reasons (critical failure, same failure twice, design steps) always stand
        const tier = original !== undefined && (original !== tierOf(staticLevel(cls, { attempt })) || resting(original)) ? original : (tierOf(level) ?? original)
        note(agent, "route", { cls, attempt, level: tier === original ? "default" : level, reason, ...(cost && { cost: costLine(cost) }) })
        return { tier, reason, cost, adapted: reason === "adapted" && tier !== original }
      }
      const shadow = []
      const outcome = (c, pass) => {
        const cls = statsKey("build", c.attempt)
        const { stats, movedBack } = recordRouteOutcome(readStats(), { cls, level: c.level, pass, adapted: c.adapted })
        writeStats(stats)
        // What the attempt's builder cost (H4-47), from the activity ledger, once the verdict stands. Best effort: a
        // cost that can't be read is no cost, and the outcome above is kept either way
        const toMark = c.toMark ?? markLedger()
        const window = { session: c.session, from: c.at, to: c.over ?? Date.now(), fromMark: c.fromMark, toMark }
        if (c.session && !c.shared && c.fromMark && toMark) out.costs = Promise.resolve(out.costs).then(() => readLedger()).then(({ asks }) => {
          const context = { task:c.task, attempt:String(c.attempt), parent:c.attempt > 1 ? String(c.attempt-1) : null, verdictHash:pass ? digest([c.task,c.attempt,pass]) : null }
          const rows = builderLineage(asks,window,context)
          shadow.push(...(rows.length ? rows : [{ ...context, kind:"unknown" }]))
          out.shadow = cohort(shadow)
          return builderSpend(asks,window)
        }).then((spent) => void writeStats(recordCost(readStats(), { cls, level: c.level, pass, spent }))).catch(() => {})
        return movedBack
      }
      // `scope`: the calling session, so two sessions' steps with the same title never share a decision
      out.tier = (base, scope = "") => (input) => {
        const original = base(input)
        const attempt = input.attempt ?? 1
        const key = `${scope}\0${input.step?.title}`
        // The step came back for another attempt: the level that ran the last one failed it
        const last = chosen.get(key)
        if (last && last.attempt < attempt) outcome(last, false)
        // The step tool's input names no agent: the decision is recorded with its outcome (tools/result below)
        const { tier, reason, cost, adapted } = decide(undefined, "build", attempt, original)
        if (input.step?.title) {
          chosen.delete(key)
          // Two steps of one session at once: whose requests are whose can't be told, so neither gets a cost
          const beside = [...chosen.values()].filter((c) => scope && c.session === scope && !c.over)
          for (const c of beside) c.shared = true
          chosen.set(key, { task: digest(key), level: tier === levels.head ? "head" : tier === levels.coder ? "coder" : "worker", adapted, reason, attempt, session: scope, at: Date.now(), fromMark: markLedger(), ...(cost && { cost }), ...(beside.length && { shared: true }) })
          if (chosen.size > 500) chosen.delete(chosen.keys().next().value)
        }
        return tier
      }
      out.critic = (exec) => decide(exec.agent, "critic", 1, levels.head).tier
      ctx.on("tools/result", (exec, result) => {
        const v = result?.value
        if (exec?.name !== "kriya_step") return
        const session = String(exec.agent?.session?.id ?? exec.agent?.id ?? "")
        if (!v?.title || !["pass", "fail", "blocked"].includes(v.status)) {
          // Stopped or interrupted: what the session spends from here on isn't this attempt's
          const at = Date.now()
          const toMark = markLedger()
          for (const c of chosen.values()) if (c.session === session) (c.over ??= at), (c.toMark ??= toMark)
          return
        }
        const key = `${session}\0${v.title}`
        const c = chosen.get(key)
        if (!c) return
        chosen.delete(key)
        const movedBack = outcome(c, v.status === "pass")
        note(exec.agent, "route", { cls: "build", attempt: c.attempt, level: c.level, reason: c.reason, ...(c.cost && { cost: costLine(c.cost) }), outcome: v.status })
        if (movedBack) note(exec.agent, "route", { cls: "build", event: "moved back" })
      })
    }
  }
  return out
}

/**
 * Engines of their own that start a child with fewer tools: without the listener that applies the mask, a
 * "read-only" reviewer has every tool (Best of N's tie-break had, with jit-tools, orchestra and critic off).
 */
export const masksChildren = (env) => ["KRIYA_BEST_OF_N", "KRIYA_BLIND_REVIEW", "KRIYA_DECISIONS"].some((name) => env[name] === "on")

/**
 * Subagent masks waiting for their child, per parent: a queue taken in order by the parent's children (created in
 * the order their calls started), so concurrent advise/critique/scout/spawn/tie-break calls never overwrite or clear
 * each other's deny lists. Each call drops only its own entry, in `finally`.
 */
export function maskQueue() {
  const masks = new Map()
  return {
    push(parent, deny) {
      const entry = { deny }
      masks.set(parent, [...(masks.get(parent) ?? []), entry])
      return entry
    },
    drop(parent, entry) {
      const left = (masks.get(parent) ?? []).filter((e) => e !== entry)
      if (left.length) masks.set(parent, left)
      else masks.delete(parent)
    },
    /** For a new agent: the oldest untaken deny list of a parent that owns it, or undefined */
    take(owns) {
      for (const [parent, queue] of masks) {
        if (!owns(parent)) continue
        const entry = queue.find((e) => !e.taken)
        if (!entry) continue
        entry.taken = true
        return entry.deny
      }
      return undefined
    },
    size: () => [...masks.values()].reduce((n, q) => n + q.length, 0),
  }
}

export function apply(ctx) {
  const sandboxPolicy = ctx.shell.sandboxMode === undefined ? undefined : ctx.get("sandboxPolicy")
  const readOnly = (exec) => sandboxPolicy?.resolve({ session: exec.agent.session })?.mode === "read-only"
  const v2 = process.env.KRIYA_LOOP_V2 === "on" ? (exec) => ({ readOnly: readOnly(exec) }) : undefined
  // A mode that changes nothing keeps its word in the shell and in helpers too (src/report-only.js)
  const promisedNothing = (agent) => modeOf(workOf(agent), process.env, agent)?.readOnly === true
  if (workModesOn()) reportOnly(ctx, promisedNothing)
  const defensiveOn = process.env.KRIYA_DEFENSIVE === "on"
  // The defensive engine's checks are rungs of the strict loop, so it brings it
  const strictOn = defensiveOn || process.env.KRIYA_STRICT_LOOP === "on"
  const reconOn = process.env.KRIYA_RECON === "on"
  const jitOn = process.env.KRIYA_JIT_TOOLS === "on"
  const devenvOn = process.env.KRIYA_DEVENV === "on"
  // The strict loop stands on the guard: it needs signatures and snapshots
  const guarded = strictOn || process.env.KRIYA_LOOP_GUARD === "on"
  const tieredOn = process.env.KRIYA_TIERED_TESTS === "on"
  const strict = strictOn ? (exec) => ({ readOnly: readOnly(exec), defensive: defensiveOn,
        ...(tieredOn && { tiered: true }),
      }) : undefined
  // Each agent's folder, as its loop tools last resolved it (loop v2's state section)
  const folders = new WeakMap()
  const host = {
    v2,
    guard: guarded,
    strict,
    async cwd(exec) {
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      if (exec.agent) folders.set(exec.agent, cwd)
      return cwd
    },
    run: commandRunner(ctx, sandboxPolicy),
  }
  // Swarm's and Best-of-N's copies are set up through the same shell, confined to the copy (H4-16)
  useShell(ctx)
  // The commit HEAD was on when the person last wrote (a builder: when it was started), for the check on the committed tests
  if (v2 || strictOn) {
    const since = new WeakMap()
    ctx.on("agent/inbox/inserted", ({ agent, message }) => {
      const cwd = agent?.session?.header?.cwd
      if (cwd && (message?.source?.kind === "user" || !since.has(agent))) since.set(agent, headCommit(cwd))
    })
    host.since = (exec) => since.get(exec.agent)
  }
  // A project with no check at all (H4-01), a part of auto-check
  if (process.env.KRIYA_AUTO_CHECK === "on") {
    host.questions = () => ctx.get("userQuestions")
    host.starter = starterOffer(host)
    ctx.on("tools/pre-execute", async (exec, next) => {
      if (["write", "edit", "kriya_plan", "kriya_step", "kriya_swarm"].includes(exec.name) && exec.agent && !readOnly(exec) && isLead(exec.agent) && exec.agent.session?.header?.origin !== "subagent")
        await host.cwd(exec).then((cwd) => host.starter.before(exec, cwd)).catch((error) => ctx.logger("kriya-loop").warn(`no starter check was looked for: ${error?.message ?? error}`))
      return next()
    })
  }
  // H4-34 (gates): asked of kriya_verify after a pass, in a throwaway copy, through the same confined shell
  if (process.env.KRIYA_GATES === "on") {
    const offered = new Set()
    // Said once, and only where a changed line has something these changes apply to
    host.mutantsOffer = async (exec, cwd) => {
      const id = String(exec.agent.id)
      if (offered.has(id) || readOnly(exec) || promisedNothing(exec.agent) || !copyShell()) return undefined
      const { mutable } = await import("../../src/mutants.js")
      if (!(await mutable(cwd))) return undefined
      offered.add(id)
      return `To see whether the tests would notice a wrong change on the lines you changed, call kriya_verify with the step "${MUTANTS}" (optional; up to 5 minutes).`
    }
    host.mutants = async (exec, cwd) => {
      const shell = copyShell()
      if (readOnly(exec) || promisedNothing(exec.agent) || !shell) return "Changed-line check: not checked, nothing is run in this session."
      const { mutants, mutantsText } = await import("../../src/mutants.js")
      return mutantsText(await mutants({ cwd, signal: exec.signal, run: (command, { workdir, tree, env, timeoutMs }) => shell(command, { tree: workdir, writable: tree, env, timeoutMs, signal: exec.signal }) }))
    }
  }
  host.milestones = process.env.KRIYA_MILESTONES === "on"
  ctx.tools.register(verifyTool(host))
  if (v2) {
    // What each lead's shell ran (a denied call isn't here): the only commands kriya_bisect starts, besides the check
    const ran = new WeakMap()
    const of = (agent) => {
      const lead = topAgent(agent, ctx.get("agents")) ?? agent
      if (!ran.has(lead)) ran.set(lead, new Set())
      return ran.get(lead)
    }
    ctx.on("tools/post-execute", async (exec, result, next) => {
      const decision = await next()
      if (exec.agent && !result.isError && /^(?:bash|pwsh)$/.test(exec.name) && typeof exec.arguments?.command === "string") of(exec.agent).add(exec.arguments.command.trim())
      return decision
    })
    ctx.tools.register(bisectTool({ ...host, ran: of, lead: (agent) => isLead(agent) && agent.session?.header?.origin !== "subagent", readOnly: (exec) => readOnly(exec) || promisedNothing(exec.agent) }))
  }
  if (process.env.KRIYA_AUTO_CHECK === "on") ctx.tools.register(showTool({ ...host, lead: (agent) => isLead(agent) && agent.session?.header?.origin !== "subagent", readOnly: (exec) => readOnly(exec) || promisedNothing(exec.agent) }))

  // Fresh builders: DSH's in-process spawn provider, awaited by the caller
  // (no parent notice), one level deep only. Their ids are remembered so a
  // builder can't plan or run steps itself
  const builders = new Set()
  // The critic's and advisor's children: read-only helpers, never given the lead's guidance
  const helpers = new Set()
  const guard = builderGuard(undefined, { personsOnly: (exec) => ctx.get("kriyaPersonsOnly")?.is(exec), tokens: (agent) => { try { return ctx.get("tokenMeter")?.measure(agent.session).totalTokens } catch { return undefined } } })
  // A builder's mask, waiting for that builder (agent/created runs before its first step)
  const masks = maskQueue()
  const pushMask = masks.push
  const dropMask = masks.drop
  // Cascade's scouts (src/scout.js): their own small step and time bound, and calls per session
  const scouts = builderGuard({
    maxSteps: SCOUT_STEPS,
    maxMinutes: SCOUT_MINUTES,
  })
  const scoutsUsed = new Map()
  // Harness 2.0 cartridges (--cartridges): one role's guidance per builder, chosen by code
  const cartridgesOn = process.env.KRIYA_CARTRIDGES === "on" && ROLES.length > 0
  const cartridges = cartridgesOn ? cartridgeSource() : undefined
  // Crew (--crew, on by default): the lead role the person pinned to this project; never set by a model
  const crewOn = process.env.KRIYA_CREW === "on"
  const lead = (cwd) => {
    if (!crewOn || !cwd) return {}
    try {
      return { prefer: pinFor(projectRoot(cwd)) }
    } catch {
      return {}
    }
  }
  // Harness 2.0 gates (--gates): the same runner for kriya_step's builders and a direct
  // kriya_verify, so no path marks a step passed without them; the step's cartridge says which
  const gatesOn = process.env.KRIYA_GATES === "on"
  const stepOf = (cwd, id, label) => {
    const plan = readPlan(cwd, id)
    const i = plan ? plan.steps.findIndex((_, k) => stepLabel(plan, k + 1) === label) : -1
    return i === -1 ? undefined : plan.steps[i]
  }
  // A spec-test step is judged red; the same rule for kriya_step and a direct kriya_verify
  if (gatesOn) host.expect = (exec, cwd, label) => (stepOf(cwd, String(exec.agent.id), normalStep(label))?.specTests ? "red" : undefined)
  if (gatesOn)
    host.gates = (exec, cwd) => async (input) => {
      const step = stepOf(cwd, String(exec.agent.id), input.label)
      const chosen = cartridges && step ? selectCartridge(step, await cartridges.list(), lead(cwd)) : undefined
      const roles = readPlan(cwd, String(exec.agent.id))?.steps ?? []
      const required = step ? REQUIRED[step.role] ?? [] : roles.flatMap(s => REQUIRED[s.role] ?? [])
      return runGates({ ...input, step, cartridge: chosen?.cartridge, required: [...input.required, ...required] })
    }
  // Without a check no gate runs; what the detectors see may still be told, as no pass and no fail
  if (gatesOn)
    host.findings = async (cwd) => {
      const errors = ((await cartridges?.list()) ?? []).flatMap((c) => c.detectors ?? []).filter((d) => d.severity === "error")
      return findingsNow(cwd, errors.filter((d, i) => errors.findIndex((o) => o.id === d.id) === i))
    }
  // Harness 2.0 orchestra (--orchestra, Kriya's offer): builders on the worker level, the head after
  const levels = orchestraFromEnv()
  // Harness 3.0 wave D (HX11, HX12): context engine, tool repair, routing and diagnostics, each behind its switch
  const wordsOf = (exec) => (process.env.KRIYA_AUTO_SAFETY === "on" ? personWords(exec.agent, ctx.get("agents")) : undefined)
  const waveD = waveDEngines(ctx, { host, folders, builders, readOnly, levels, resting: (model) => limited.has(model) })
  // With the picker's Orchestration choice (KRIYA_ORCHESTRA_PICK), the split is for the sessions that chose it;
  // a session on a single model runs its steps on that model. Without the choice, every session, as before
  const pick = process.env.KRIYA_ORCHESTRA_PICK
  const modelOf = (agent) =>
    agent?.session?.requestHeader?.()?.config?.model ?? agent?.options?.model
  // Local lead (src/local-lead.js): the session on the local worker, the head in counted tool-less calls
  const localLeadPick = levels ? process.env.KRIYA_LOCAL_LEAD_PICK : undefined
  const localLed = (agent) =>
    Boolean(localLeadPick) && modelOf(agent) === localLeadPick
  // Cascade (src/orchestra.js): three levels, when the orchestration has a coder and the session chose it
  const cascadePick = levels?.coder
    ? process.env.KRIYA_CASCADE_PICK
    : undefined
  const cascaded = (agent) =>
    Boolean(cascadePick) && modelOf(agent) === cascadePick
  const orchestrated = (exec) =>
    localLed(exec.agent) ||
    cascaded(exec.agent) ||
    sessionOrchestrated(levels, pick, modelOf(exec.agent))
  const heads = headBudget()
  /** One counted head call for a local-led session; undefined when the cap is reached or the call fails */
  const askHead = async (agent, cwd, kind, user) => {
    const id = String(agent.id)
    if (!heads.use(id, kind)) return undefined
    const progress = readProgress(projectRoot(cwd), id)
    writeProgress(projectRoot(cwd), id, {
      ...progress,
      headCalls: {
        used: heads.used(id),
        cap: heads.cap,
        kinds: heads.kinds(id),
      },
    })
    try {
      return await headCall({ model: levels.head, user })
    } catch {
      return undefined
    }
  }
  // KRHE's escalateAfter (W10): a profile pins it through the environment; else the default
  const escalateAfter = escalateAfterFromEnv()
  // Harness 2.0 milestones (--milestones, WD-12)
  const milestonesOn = process.env.KRIYA_MILESTONES === "on"
  // Builders that may ask for advice: their head, live record, folder and step
  const advising = new Map()
  const limited = limitedModels()
  if (levels)
    ctx.on("agent/request-error", workerRateLimit({ builder: (agent) => advising.get(String(agent?.id))?.live, head: levels.head, relayed: (process.env.KRIYA_OWN_MODEL_IDS ?? "").split(",").filter(Boolean), limited }), true)
  // Harness 2.0 critic (--critic, WD-13): a read-only reviewer after a pass; one polish attempt
  const criticOn = process.env.KRIYA_CRITIC === "on"
  /** Each changed text file's own diff between two trees, enough of them to fill a reviewer's prompt */
  const treeDiffs = async (cwd, from, to) => {
    if (!from || !to || from === to) return []
    const root = (await trackedRoot(cwd).catch(() => undefined))?.root
    if (!root) return []
    const files = []
    let size = 0
    const changed = (await treeChanges(root, from, to)).filter(x => !x.binary)
    for (const f of changed.slice(0, 40)) {
      if (size > DIFF_CHARS * 2) break
      const diff = await treeFileDiff(root, from, to, f.path, f.from).catch(() => "")
      size += diff.length
      files.push({ path: f.path, diff: diff || "diff unavailable or truncated" })
    }
    if (changed.length > files.length) files[0].diff = "diff unavailable or truncated\n" + files[0].diff
    return files
  }
  // The step's change from the tree it started from to the passing one, redacted and bounded (src/critic.js)
  const stepDiff = async (cwd, from, to) => diffExcerpt(await treeDiffs(cwd, from, to))
  /** One fresh, read-only reviewer: its defects, or undefined when it gave no usable answer */
  const askReviewer = async (exec, label, prompt, agentOptions) => {
    const subagents = ctx.get("subagents")
    if (!subagents) return undefined
    const mask = pushMask(exec.agent, ctx.tools.schemas().map((s) => s.name).filter((name) => !ADVISOR_TOOLS.has(name)))
    try {
      const result = await boundedReview(async () => {
        const activation = await subagents.startActivation({
          provider: "spawn",
          label,
          request: { prompt: [{ type: "text", text: prompt }], parent: exec.agent, signal: exec.signal, maxDepth: 1, ...(agentOptions && { agentOptions }) },
          signal: exec.signal,
          delivery: "caller",
        })
        helpers.add(String(activation.childId))
        return activation
      })
      if (!result || ["error", "limit", "length", "max-tokens", "aborted", "cancelled"].includes(result.stopReason?.kind ?? result.stopReason)) return undefined
      return readDefects(blocksText(result.output))
    } finally {
      dropMask(exec.agent, mask)
    }
  }
  /** The step's defects; undefined when the reviewer gave no usable answer (kept as such, never as a clean review) */
  const critique = async (exec, cwd, step, n, { from, to, advisory = false } = {}) => {
    const id = String(exec.agent.id)
    const plan = readPlan(cwd, id)
    const label = stepLabel(plan, n)
    const chosen = cartridges ? selectCartridge(step, await cartridges.list(), lead(cwd)) : undefined
    const notes = (readProgress(projectRoot(cwd), id).runs.findLast((r) => r.step === label)?.gates ?? []).map((g) => g.note && `${g.id}: ${g.note}`).filter(Boolean)
    const changed = (await workTree(cwd).catch(() => undefined))?.changed ?? []
    const diff = await stepDiff(cwd, from, to).catch(() => "")
    // Never on a small local model (it can't judge root causes reliably): Local lead's routine steps go
    // unreviewed; its design and last steps, and Cascade's, are reviewed on the level criticTier names
    const last = advisory || n === plan?.steps?.length
    if (
      localLed(exec.agent) &&
      !(DESIGN_ROLES.includes(step?.role) || architectStep(step) || last)
    )
      return []
    const keep = (defects) => {
      const progress = readProgress(projectRoot(cwd), id)
      writeProgress(projectRoot(cwd), id, { ...progress, critiques: [...(progress.critiques ?? []), reviewEntry(label, defects, { ...(advisory && { advisory: true }), ...(diff && { diffChars: diff.length }), ...((!diff || incompleteDiff(diff)) && { incomplete: true }) })] })
      return defects
    }
    return keep(
      await askReviewer(
        exec,
        `Review step ${n}`,
        critiquePrompt({ role: chosen?.cartridge.role, judgement: chosen?.cartridge.judgement, plan, n, changed, notes, diff, advisory }),
        orchestrated(exec) ? { model: cascaded(exec.agent) ? criticTier(levels, step, last) : (waveD.critic?.(exec) ?? levels.head) } : undefined,
      ),
    )
  }
  // Blind review (switch blind-review, src/blind-review.js): a turn's direct edits, judged by a reader that saw none of it
  const blind = process.env.KRIYA_BLIND_REVIEW === "on" ? blindReview() : undefined
  function blindReview() {
    const own = (agent) => agent?.session?.header?.origin !== "subagent" && !builders.has(String(agent?.id)) && !helpers.has(String(agent?.id))
    const reviewer = blindReviewer({
      // Not where the person chose the fastest way (Quick, Lean), nor on a small local model, which can't judge this
      wanted: (agent) => own(agent) && !readOnly({ agent }) && !["quick", "lean"].includes(chosenWork(agent) ?? process.env.KRIYA_WORK) && (orchestrated({ agent }) || !isLocalModel(modelOf(agent))),
      cwd: host.cwd,
      snapshot: async (cwd, agent) => (await checkpoint(cwd, String(agent.id), "before the review of this turn"))?.tree,
      changes: async (cwd, ranges) => (await Promise.all(ranges.map((r) => treeDiffs(cwd, r.from, r.to)))).flat(),
      verdict: currentVerdict,
      words: (agent) => personWords(agent, ctx.get("agents")),
      ask: (agent, prompt, signal) => askReviewer({ agent, signal }, "Independent review", prompt, orchestrated({ agent }) ? { model: waveD.critic?.({ agent }) ?? levels.head } : undefined),
      keep: (agent, cwd, entry) => {
        const root = projectRoot(cwd)
        const progress = readProgress(root, String(agent.id))
        writeProgress(root, String(agent.id), { ...progress, critiques: [...(progress.critiques ?? []), entry] })
        if (process.env.KRIYA_RUN_RECORD === "on" && agent.session?.id) record(cwd, agent.session.id, entry.unavailable ? "skip" : "engine", { engine: "blind-review", files: entry.files, major: entry.major, minor: entry.minor, ...(entry.unavailable && { reason: "the reviewer gave no usable answer" }) })
      },
      steer: (agent, text) => agent.steer(createUserMessage({ content: [{ type: "text", text }], source: { kind: "kriya-loop", form: "notice", summary: "independent review" } })),
    })
    ctx.on("agent/pre-step", (args, next) => {
      if (args?.step === 1 && own(args.agent)) reviewer.begin(args.agent)
      return next()
    })
    ctx.on("tools/pre-execute", async (exec, next) => {
      if (["kriya_step", "kriya_swarm"].includes(exec.name) && exec.agent) await reviewer.planned(exec.agent, exec).catch(() => {})
      return next()
    })
    ctx.on("tools/result", reviewer.saw)
    return reviewer
  }
  // What the request names, compared with the files by code when the turn ends (H4-03, src/named.js): the part of
  // the review that needs no model. One more turn at most, and never where a check already says the work isn't done
  const named = blind ? namedItems() : undefined
  function namedItems() {
    const turns = new WeakMap()
    const note = (agent, cwd) => {
      const root = projectRoot(cwd)
      noteNamed(root, String(agent.id), personWords(agent, ctx.get("agents")) ?? [], readProgress(root, String(agent.id)).plan)
    }
    const warn = (error) => ctx.logger("kriya-loop").warn(`the names in the request weren't compared: ${error?.message ?? error}`)
    ctx.on("agent/pre-step", async (args, next) => {
      if (args?.step === 1 && isLead(args.agent) && args.agent.session?.header?.origin !== "subagent") {
        const last = turns.get(args.agent)
        // A plan still going on: its first files are what the end is compared with
        turns.set(args.agent, last?.checked ? {} : { from: last?.from })
        await host.cwd({ agent: args.agent }).then((cwd) => note(args.agent, cwd)).catch(warn)
      }
      return next()
    })
    // The parts of a swarm are built elsewhere and merged here, so no write of theirs takes a checkpoint first
    ctx.on("tools/pre-execute", async (exec, next) => {
      const turn = exec.name === "kriya_swarm" ? turns.get(exec.agent) : undefined
      if (turn && !turn.from) turn.from = (await checkpoint(await host.cwd(exec), String(exec.agent.id), "before the parallel parts").catch(() => undefined))?.tree
      return next()
    })
    return {
      saved(agent, tree) {
        const turn = turns.get(topAgent(agent, ctx.get("agents")))
        if (turn) turn.from ??= tree
      },
      /** True when the agent was given something to do: a review of these files would be of files about to change */
      async stopping({ agent, signal }) {
        const turn = turns.get(agent)
        if (!turn?.from || readOnly({ agent })) return false
        const cwd = await host.cwd({ agent, signal })
        const now = await currentVerdict(cwd, String(agent.id))
        if (["failed", "blocked", "partial"].includes(now.status)) return false
        if (now.stale && !turn.waited) return (turn.waited = true)
        note(agent, cwd)
        const found = await namedCheck({ cwd, sessionId: String(agent.id), from: turn.from, to: (await checkpoint(cwd, String(agent.id), "before the names were compared"))?.tree })
        turn.checked = true
        if (!found || turn.told || signal?.aborted) return false
        turn.told = true
        if (process.env.KRIYA_RUN_RECORD === "on" && agent.session?.id) record(cwd, agent.session.id, "engine", { engine: "named-items", findings: found.length })
        agent.steer(endNote(namedNotice(found), "names compared"))
        return true
      },
      warn,
    }
  }
  // Let the lead report the terminal block, without starting a second,
  // untracked implementation in the remainder of this turn.
  const reporting = new WeakMap()
  ctx.on("agent/status", ({ agent, status }) => {
    if (status !== "idle" || !reporting.has(agent)) return
    reporting.get(agent).dispose()
    reporting.delete(agent)
  })
  ctx.on("tools/result", ({ agent, name }) => {
    const report = reporting.get(agent)
    if (name !== "read" || !report?.inspect) return
    const dispose = agent.ctx.tools.restrict({ allow: [] })
    report.dispose()
    reporting.set(agent, { dispose })
  })
  const loopHost = {
    reportOnly(agent) {
      hiddenByLead.delete(agent)
      searches.get(agent)?.()
      searches.delete(agent)
      if (reporting.has(agent)) return
      // Tool-less requests can be interpreted as title generation on the
      // signed-in path. Permit one read-only inspection round for the handoff.
      const inspect = process.env.KRIYA_STANDALONE !== "on" && ctx.tools.schemas(agent).some(t => t.name === "read")
      reporting.set(agent, { inspect, dispose: agent.ctx.tools.restrict({ allow: inspect ? ["read"] : [] }) })
    },
    ...(criticOn && {
      // Never in Read only: a polish changes files and a restore puts them back
      polish: (exec, cwd) =>
        // Never in Read only, nor in a work mode without the critic (Quick, Lean, Investigate)
        readOnly(exec) || !workAllows(exec.agent, "critic")
          ? undefined
          : {
              critique: (step, n, trees) => critique(exec, cwd, step, n, trees),
              snapshot: async (label) => (await checkpoint(cwd, String(exec.agent.id), label))?.tree,
              restore: (tree, label) => restoreTree(cwd, tree, label),
            },
    }),
    ...(gatesOn && { contracts: CONTRACT_NAMES }),
    ...(levels && { orchestrated, limited }),
    // Code picks the level: architect and spec-test steps start on the head; else KRHE's escalateAfter, the cartridge's, then the default
    ...(levels && { orchestra: { head: levels.head,
        worker: levels.worker,
        tier: (input) => tierFor({ orchestra: levels, ...input, role: input.step?.role, specTests: Boolean(input.step?.specTests), architect: architectStep(input.step), ...(escalateAfter !== undefined && { escalateAfter }) }),
      },
    }),
    ...((localLeadPick || cascadePick) && {
      // Local lead: the same escalation points, each a diagnosis by the head instead of a head builder.
      // Cascade: the coder builds, the head designs and takes over, the worker scouts (cascadeTierFor)
      orchestraFor: (exec, cwd) =>
        localLed(exec.agent)
          ? {
              ...loopHost.orchestra,
              localLead: true,
              diagnose: async ({ step, n, previous, history, from, to }) =>
                askHead(
                  exec.agent,
                  cwd,
                  "diagnosis",
                  diagnosePrompt({
                    step,
                    n,
                    previous,
                    history,
                    diff: await stepDiff(cwd, from, to).catch(() => ""),
                  }),
                ),
            }
          : cascaded(exec.agent)
            ? {
                head: levels.head,
                worker: levels.worker,
                coder: levels.coder,
                tier: (input) =>
                  cascadeTierFor({
                    orchestra: levels,
                    ...input,
                    architect: architectStep(input.step),
                    ...(escalateAfter !== undefined && { escalateAfter }),
                  }),
              }
            : undefined,
      refinePlan: async (exec, cwd, draft) => {
        if (!localLeadPick || !localLed(exec.agent)) return undefined
        const answer = await askHead(
          exec.agent,
          cwd,
          "plan",
          planPrompt(contextPack(projectRoot(cwd)), draft),
        )
        return answer ? parseHeadPlan(answer, draft) : undefined
      } }),
    ...((levels || cartridgesOn) && { blueprint: true }),
    ...(milestonesOn && { milestones: true }),
    // Harness 2.0 W14 (WD-18): Explore takes; never in Read only (runStep refuses), needs roles
    ...(process.env.KRIYA_EXPLORE === "on" &&
      cartridgesOn && {
        explore: (exec, cwd) => {
          const id = String(exec.agent.id)
          const app = readStack(projectRoot(cwd)).app
          return {
            readOnly: readOnly(exec),
            snapshot: async (label) => (await checkpoint(cwd, id, label))?.tree,
            restore: (tree, label) => restoreTree(cwd, tree, label),
            pick: (survivors, step) => askTake(ctx.get("userQuestions"), exec, survivors, step.title),
            // With the critic on: each passing take's files, reviewed in turn; fewest major defects first
            ...(criticOn && {
              rank: async (survivors, step, n) => {
                const scored = []
                for (const t of survivors) {
                  await restoreTree(cwd, t.tree, `explore: the critic reviews take ${t.v}`)
                  scored.push({ v: t.v, defects: await critique(exec, cwd, step, n) })
                }
                return takesInOrder(scored)
              },
            }),
            ...(app && { served: () => fingerprint(app).catch(() => undefined), reloaded: (before) => waitForReload(app, before) }),
          }
        },
      }),
    ...(process.env.KRIYA_REPO_TOOLS === "on" && { repoTools: true }),
    ...(cartridgesOn && {
      roles: ROLES,
      async cartridge(step, cwd) {
        const chosen = selectCartridge(step, await cartridges.list(), lead(cwd))
        const body = chosen && (await cartridges.body(chosen))
        if (chosen && !body) ctx.logger("kriya-loop").warn("Role guidance unavailable for the selected cartridge version")
        return body ? { id: chosen.id, version: chosen.version, name: chosen.name, body, ...(Number.isInteger(chosen.cartridge?.escalateAfter) && { escalateAfter: chosen.cartridge.escalateAfter }) } : undefined
      },
    }),
    questions: () => ctx.get("userQuestions"),
    v2,
    strict,
    defensive: defensiveOn,
    cwd: host.cwd,
    isBuilder: (exec) => builders.has(String(exec.agent?.id)),
    async advise(exec, question) {
      const state = advising.get(String(exec.agent?.id))
      if (!state || !levels) throw new VerifyError("Only a step's builder asks for advice.")
      const asked = question.trim().slice(0, 2000)
      if (!asked) throw new VerifyError("Ask a question.")
      if ((state.live.advice ?? 0) >= ADVICE_LIMIT) return { advice: `Advice limit reached for this attempt (${ADVICE_LIMIT}). Decide with what you have.`, limited: true }
      const subagents = ctx.get("subagents")
      if (!subagents) return { advice: "No advisor is available in this profile." }
      state.live.advice = (state.live.advice ?? 0) + 1
      const plan = readPlan(state.cwd, String(state.head.id))
      // Local lead: one tool-less, counted call instead of a head agent that explores
      if (localLed(state.head) || cascaded(state.head)) {
        const advice = await askHead(
          state.head,
          state.cwd,
          "advice",
          advicePrompt({
            step: plan?.steps[state.n - 1],
            n: state.n,
            question: asked,
          }),
        )
        if (!advice)
          return {
            advice:
              "No more frontier calls this session (or it didn't answer); decide with what you have.",
          }
        state.live.adviceNotes = [
          ...(state.live.adviceNotes ?? []),
          advice.replace(/\s+/g, " ").slice(0, 300),
        ]
        return { advice: advice.slice(0, ADVICE_CHARS) }
      }
      // The advisor reads only: every other tool of the head is hidden from it before its first step
      const mask = pushMask(state.head, ctx.tools.schemas().map((s) => s.name).filter((name) => !ADVISOR_TOOLS.has(name)))
      let activation
      try {
        activation = await subagents.startActivation({
          provider: "spawn",
          label: "Advice",
          request: { prompt: [{ type: "text", text: advisePrompt(plan, state.n, asked) }], parent: state.head, signal: exec.signal, maxDepth: 1, agentOptions: { model: levels.head } },
          signal: exec.signal,
          delivery: "caller",
        })
      } finally {
        dropMask(state.head, mask)
      }
      helpers.add(String(activation.childId))
      const timer = setTimeout(() => activation.dispose().catch(() => {}), ADVICE_MS)
      timer.unref?.()
      try {
        const result = await activation.result
        const advice = blocksText(result?.output).slice(0, ADVICE_CHARS)
        // A snippet for the next attempt's ledger (src/loop.js ledgerLines): guidance, never evidence
        if (advice) state.live.adviceNotes = [...(state.live.adviceNotes ?? []), advice.replace(/\s+/g, " ").slice(0, 300)]
        return { advice: advice || "The advisor had nothing to add." }
      } catch {
        return { advice: "The advisor didn't answer in time; carry on with what you know." }
      } finally {
        clearTimeout(timer)
      }
    },
    async scout(exec, question) {
      if (!cascaded(exec.agent) || builders.has(String(exec.agent.id)))
        throw new VerifyError("Only a Cascade session's lead asks the scout.")
      const asked = question.trim().slice(0, 1500)
      if (!asked) throw new VerifyError("Ask a question.")
      const id = String(exec.agent.id)
      const used = scoutsUsed.get(id) ?? 0
      if (used >= SCOUT_CALLS)
        return {
          report: `Scout limit reached (${SCOUT_CALLS} a session). Plan with what you have, or read the one file you need.`,
          limited: true,
        }
      scoutsUsed.set(id, used + 1)
      const subagents = ctx.get("subagents")
      if (!subagents)
        return { report: "No scout in this profile; read the file you need." }
      // Read-only: every other tool of the lead is hidden from the scout before its first step
      // From every tool (not the lead's planning set), so nothing the lead lacks reaches the scout
      const mask = pushMask(
        exec.agent,
        ctx.tools
          .schemas()
          .map((s) => s.name)
          .filter((name) => !SCOUT_TOOLS.has(name)),
      )
      let activation
      try {
        activation = await subagents.startActivation({
          provider: "spawn",
          label: "Scout",
          request: {
            prompt: [{ type: "text", text: scoutPrompt(asked) }],
            parent: exec.agent,
            signal: exec.signal,
            maxDepth: 1,
            agentOptions: { model: levels.worker },
          },
          signal: exec.signal,
          delivery: "caller",
        })
      } finally {
        dropMask(exec.agent, mask)
      }
      const child = String(activation.childId)
      helpers.add(child)
      linkChild(child, exec.agent.id)
      const live = { n: 0, attempt: 1, startedAt: Date.now(), steps: 0 }
      scouts.start(child, live)
      const timer = setTimeout(
        () => activation.dispose().catch(() => {}),
        (SCOUT_MINUTES * 60 + 15) * 1000,
      )
      timer.unref?.()
      try {
        const report = blocksText((await activation.result)?.output).slice(
          0,
          REPORT_CHARS,
        )
        const progress = readProgress(projectRoot(await host.cwd(exec)), id)
        writeProgress(projectRoot(await host.cwd(exec)), id, {
          ...progress,
          scouts: (progress.scouts ?? 0) + 1,
        })
        return {
          report: report
            ? `${report}\n(From the scout, on ${levels.worker}: facts to plan from; check anything a step depends on.)`
            : `The scout found nothing in ${SCOUT_STEPS} steps; ask more precisely or read the file.`,
        }
      } catch {
        return {
          report:
            "The scout didn't answer in time; read the one file you need.",
        }
      } finally {
        clearTimeout(timer)
        scouts.end(child)
      }
    },
    async spawn(exec, prompt, label, live) {
      const subagents = ctx.get("subagents")
      if (!subagents) throw new VerifyError("kriya_step needs DSH's subagents, which this profile doesn't load.")
      const hidden = []
      if ((jitOn || smartLean()) && live) {
        const step = readPlan(await host.cwd(exec), String(exec.agent.id))?.steps[live.n - 1]
        // Smart lean: a builder's skills come inline in its briefing (below), so DSH's skill catalog
        // (thousands of characters on every step) isn't sent to it
        // Every tool, not the lead's own view (a Cascade or smart-lean lead sees fewer than a builder may need)
        const names = ctx.tools.schemas().map((s) => s.name)
        // DSH refuses a mask naming a tool it doesn't know, so "skill" only where the profile has it
        const deny = [
          ...(jitOn && step ? toolsToHide(names, step) : []),
          ...(smartLean() && jitOn && names.includes("skill") ? ["skill"] : []),
        ]
        hidden.push(...deny)
      }
      // Work modes: a builder never splits work further (no swarm, no milestones of its own)
      if (workModesOn()) hidden.push(...ctx.tools.schemas().map((s) => s.name).filter((n) => ALL_MODE_TOOLS.includes(n)))
      // Decision notes are the lead's (src/decisions.js)
      if (process.env.KRIYA_DECISIONS === "on") hidden.push(...ctx.tools.schemas().map((s) => s.name).filter((n) => n === "kriya_note"))
      const mask = hidden.length ? pushMask(exec.agent, [...new Set(hidden)]) : null
      let activation
      try {
        activation = await subagents.startActivation({
          provider: "spawn",
          label,
          request: { prompt: [{ type: "text", text: prompt }], parent: exec.agent, signal: exec.signal, maxDepth: 1, ...(live?.tier && { agentOptions: { model: live.tier } }) },
          signal: exec.signal,
          delivery: "caller",
        })
      } finally {
        // Also when startActivation throws: no stale mask stays on the lead
        if (mask) dropMask(exec.agent, mask)
      }
      const id = String(activation.childId)
      builders.add(id)
      waveD.builder?.(id, exec.agent, live)
      linkChild(id, exec.agent.id)
      if (levels && live?.tier) advising.set(id, { head: exec.agent, live, cwd: await host.cwd(exec), n: live.n })
      const cwd = exec.agent.session?.header?.cwd ?? await host.cwd(exec)
      const limits = builderLimits(process.env, cwd)
      const stop = () => activation.dispose().catch(() => {})
      exec.signal.addEventListener("abort", stop, { once: true })
      if (live) activeBuilders.add(id)
      guard.start(id, live ?? {}, limits, cwd, String(exec.agent.session?.id ?? exec.agent.id), stop)
      try {
        return await activation.result
      } catch (error) {
        // Disposed by the hard limit (not by the person): still checked
        if (live?.stopped && !exec.signal.aborted) return { output: [], stopReason: "limit" }
        throw error
      } finally {
        activeBuilders.delete(id)
        guard.end(id)
        advising.delete(id)
        exec.signal.removeEventListener("abort", stop)
      }
    },
    verify: async (exec, cwd, label) => verifyStep({ cwd, sessionId: String(exec.agent.id), step: label, run: (command, limits) => host.run(command, exec, limits?.workdir ?? cwd, limits), ...(host.since && { since: await host.since(exec) }), ...(v2 && { v2: v2(exec) }), ...(guarded && { guard: true }), ...(strict && { strict: strict(exec) }), ...(host.gates && { gates: host.gates(exec, cwd) }), ...(host.expect?.(exec, cwd, label) && { expect: host.expect(exec, cwd, label) }) }),
    // Loop guard: what a builder left, to tell an attempt that changed nothing; never in Read only
    ...((guarded || reconOn || jitOn) && {
      guardSteps: (exec, cwd) => ({
        ...(guarded && !readOnly(exec) && { snapshot: (label) => checkpoint(cwd, String(exec.agent.id), label).then((c) => c?.tree, () => undefined) }),
        ...(strictOn && !readOnly(exec) && { restore: (tree, label) => restoreTree(cwd, tree, label) }),
        briefing: async (step) => {
          const lines = []
          if (reconOn) {
            const using = [...new Set(step.files.flatMap((file) => { try { return importers(cwd, file) } catch { return [] } }))].slice(0, 20)
            if (using.length) lines.push(`Files that import what this step touches, which a change can break: ${using.join(", ")}`)
            const blind = [...new Set(step.files.map(blindSpot).filter(Boolean))]
            if (blind.length) lines.push(`Kriya can't follow imports in ${blind.join(" or ")}, so search for the names you change: files that use them aren't listed here.`)
          }
          if (jitOn) {
            const registry = ctx.get("skills")
            const skills = await registry
              ?.list({ cwd, scope: exec.agent }).catch(() => [])
            const names = rankSkills(`${step.title} ${step.doneWhen}`, (skills ?? []).filter((s) => s.invocation?.modelInvocable !== false)).slice(0, 2).map((r) => r.name)
            if (smartLean()) {
              // The builder has no skill tool (smart lean): its best skill rides along whole, when small
              const bodies = []
              for (const name of names) {
                const skill = await registry
                  ?.get(name, { cwd, scope: exec.agent })
                  .catch(() => undefined)
                if (
                  typeof skill?.content === "string" &&
                  skill.content.trim() &&
                  skill.content.length <= MAX_INLINE_BODY
                )
                  bodies.push({ name, content: skill.content })
                if (bodies.length) break
              }
              if (bodies.length) {
                noteInlined(exec.agent.id, bodies[0].name)
                lines.push(
                  `Skill for this step (follow it where it fits):${inlineSkills(bodies)}`,
                )
              }
            } else if (names.length) lines.push(`Skills likely to help this step: ${names.join(", ")}. Load the ones that fit with the skill tool.`)
          }
          return lines
        },
      }),
    }),
    // Loop v2: each attempt's files saved on the session's checkpoint ref, and restored from it; never in Read only
    ...(v2 && {
      steps: (exec, cwd) =>
        readOnly(exec)
          ? { rules: confirmedRules(cwd) }
          : {
              rules: confirmedRules(cwd),
              snapshot: async (label) => (await checkpoint(cwd, String(exec.agent.id), label))?.tree,
              restore: (tree, label) => restoreTree(cwd, tree, label),
            },
    }),
  }
  if (reconOn) {
    for (const tool of reconTools(host)) ctx.tools.register(tool)
    ctx.on("tools/post-execute", readHook())
  }
  if (strictOn) ctx.on("tools/post-execute", syntaxHook({ cwd: host.cwd }))
  // What the session used (src/usage.js): from executed calls only
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next()
    if (exec.agent && !result?.isError)
      noteCall(exec.agent.id, exec.name, exec.arguments)
    return decision
  })
  // Harness 3.0 run record (run-record, src/runrecord.js): each kriya_verify verdict, observed
  // after the result is final; off, no listener is registered
  if (process.env.KRIYA_RUN_RECORD === "on") ctx.on("tools/result", (exec, result) => void recordVerdict(exec, result))
  // Plan todos (switch plan-todos, on): the plan as a ticking checklist in DSH's task list
  if (process.env.KRIYA_PLAN_TODOS !== "off") {
    const todoHost = { cwd: host.cwd, isBuilder: loopHost.isBuilder, last: new WeakMap() }
    ctx.on("tools/post-execute", todoHook(todoHost))
    // DSH clears the todo dock at each turn's start: a plan still open shows again on the turn's first step
    ctx.on("agent/pre-step", async (args, next) => {
      const decision = await next()
      const { agent, step, signal } = args ?? {}
      if (step !== 1 || !agent?.session || loopHost.isBuilder({ agent })) return decision
      try {
        const todos = planTodos(planStatus(await host.cwd({ agent, signal }), String(agent.id)))
        if (todos.some((t) => t.status !== "completed")) {
          todoHost.last.set(agent, JSON.stringify(todos))
          agent.session.append("todo/write", { todos })
        }
      } catch {
        // The checklist is a view; the work goes on without it
      }
      return decision
    })
  }
  // A command typed where none can run (an editor, kriya run): the agent hears it didn't, or it says it did
  if (["KRIYA_CLEAR_COMMAND", "KRIYA_SIDE", "KRIYA_WORK_MODES"].some((flag) => process.env[flag] === "on")) ctx.on("agent/pre-step", unrunCommands)
  // Effort (switch effort, src/effort.js): with no effort of the person's, one per turn by code
  if (process.env.KRIYA_EFFORT === "on") {
    ctx.on("agent/pre-step", noteRequest)
    ctx.on("agent/request", autoEffort())
  }
  // Lean mode (src/lean.js): an agent on a local model sees only the tools coding work uses
  ctx.on("agent/created", ({ agent }) => {
    if (!leanAgent(agent)) return
    try {
      // With work modes, /swarm and /marathon keep their tool: the per-message mask hides it in other modes
      // restrict validates every name against the global registry. A session-only
      // schema (e.g. subagent) would invalidate the entire restriction.
      const deny = leanKeepsForModes(leanDeny(ctx.tools.schemas().map((s) => s.name)))
      if (deny.length) agent.ctx.tools.restrict({ deny })
    } catch {
      // Every tool stays: a full belt beats a broken one
    }
  })
  ctx.systemPrompt.section({
    name: "kriya:lean",
    order: 10255,
    interpolate: false,
    text: ({ scope }) => (scope && leanAgent(scope) ? LEAN_GUIDANCE : ""),
  })
  // Work modes (src/work.js): the lead's mode for this turn, in a late section so the cached prefix holds
  // Swarm leads that have run kriya_swarm in this turn (their full belt is back)
  const swarmed = new WeakSet()
  if (workModesOn()) {
    lateText(ctx, {
      name: "kriya:work",
      order: 10257,
      text: ({ scope }) => (scope ? workGuidance(scope) : ""),
    })
    // Swarm's parts are child runs; one level deep
    if (process.env.KRIYA_SWARM_CHILD !== "1")
      ctx.tools.register(
        swarmTool({
          async swarm(exec, parts) {
            if (builders.has(String(exec.agent?.id)) || helpers.has(String(exec.agent?.id))) throw new VerifyError("Only the lead runs a swarm.")
            if (workOf(exec.agent) !== "swarm") throw new VerifyError("kriya_swarm runs only in the Swarm work mode (/swarm).")
            if (readOnly(exec)) throw new VerifyError("Read only mode can't run a swarm: its parts change files.")
            const root = projectRoot(await host.cwd(exec))
            // Whatever the swarm says, the lead's full belt comes back so it can fix what's left
            swarmed.add(exec.agent)
            maskLead(exec.agent, latest.get(exec.agent)?.text)
            try {
              const onPart = Array.isArray(parts) && exec.agent?.session?.id ? trackSwarm(String(exec.agent.session.id), parts) : undefined
              // Each part's task is the lead's text: Auto's safety check there needs the person's own words too
              const result = await runSwarm({ root, parts, onPart, env: wordsEnv(wordsOf(exec)), signal: exec.signal, local: isLocalModel(exec.agent?.options?.model ?? process.env.KRIYA_START_TIER) })
              // Harness 3.0 Swarm v2 (swarm2): what it did, in the run record
              if (result.v2 && process.env.KRIYA_RUN_RECORD === "on" && exec.agent?.session?.id)
                record(root, exec.agent.session.id, "engine", { engine: "swarm2", parts: result.parts.length, applied: result.parts.filter((p) => p.status === "applied").length, retried: result.parts.filter((p) => p.retried).length, waves: result.waves?.length ?? 1 })
              return swarmReport(result)
            } catch (error) {
              if (error instanceof SwarmError) throw new VerifyError(error.message)
              throw error
            }
          },
        }),
      )
  }
  if (jitOn || levels || criticOn || masksChildren(process.env))
    ctx.on("agent/created", ({ agent }) => {
      const deny = masks.take((parent) => ctx.get("agents")?.isOwnedBy(agent.id, parent))
      if (!deny) return
      // Known as Kriya's own child from here on: its first message comes before its start returns, and would give it a work mode
      helpers.add(String(agent.id))
      agent.ctx.tools.restrict({ deny })
    })
  ctx.tools.register(planTool(loopHost))
  // Route policy wraps whichever orchestra the step runs on (default, Local lead or Cascade), scoped to the session
  if (waveD.tier) loopHost.routeTier = (tier, exec) => waveD.tier(tier, String(exec.agent?.session?.id ?? exec.agent?.id ?? ""))
  // Best-of-N tie-break critic (HX8, AGENTS §4): called only on an exact tie after verify, gates, scope and diff size
  const splitPatchFiles = (patch) =>
    String(patch ?? "")
      .split(/^(?=diff --git )/m)
      .filter((chunk) => chunk.trim())
      .map((diff) => ({ path: /^diff --git a\/.+? b\/(.+)$/m.exec(diff)?.[1] ?? "patch", diff }))
  const tieBreak = async (exec, _cwd, step, n, tied) => {
    if (!criticOn) return { reason: "critic is off" }
    const subagents = ctx.get("subagents")
    if (!subagents) return { reason: "DSH subagents aren't loaded" }
    if (readOnly(exec) || !workAllows(exec.agent, "critic")) return { reason: "critic not enabled for this mode" }
    const diffs = tied.map((c) => `### Candidate ${c.k}\n\`\`\`diff\n${diffExcerpt(splitPatchFiles(c.patch), 3000)}\n\`\`\``).join("\n\n")
    const prompt = [
      `These passing candidates for step ${n} (${step?.title ?? ""}) are tied on verify, gates, scope and diff size.`,
      "Choose the better change (correctness, clarity, minimal risk). You have no tools; judge only from the redacted diffs below.",
      "",
      diffs,
      "",
      `Answer with JSON only: {"winner": <one of ${tied.map((c) => c.k).join(", ")}>}`,
    ].join("\n")
    const mask = pushMask(exec.agent, ctx.tools.schemas().map((s) => s.name))
    let activation
    try {
      activation = await subagents.startActivation({
        provider: "spawn",
        label: `Best-of-N tie-break step ${n}`,
        request: {
          prompt: [{ type: "text", text: prompt }],
          parent: exec.agent,
          signal: exec.signal,
          maxDepth: 1,
          ...(orchestrated(exec) && { agentOptions: { model: waveD.critic?.(exec) ?? levels.head } }),
        },
        signal: exec.signal,
        delivery: "caller",
      })
    } finally {
      dropMask(exec.agent, mask)
    }
    helpers.add(String(activation.childId))
    try {
      const text = blocksText((await boundedReview(() => activation))?.output)
      const m = /\{[^{}]*"winner"\s*:\s*(\d+)[^{}]*\}/.exec(text)
      if (!m) return { reason: "critic answer had no valid winner JSON" }
      const k = Number(m[1])
      return tied.some((c) => c.k === k) ? { winner: k } : { reason: `critic chose unknown candidate ${k}` }
    } catch {
      return { reason: "critic didn't answer in time" }
    }
  }
  ctx.tools.register(stepTool(process.env.KRIYA_BEST_OF_N === "on" && process.env.KRIYA_SWARM_CHILD !== "1" ? withBestOfN(loopHost, { cwd: host.cwd, readOnly, critic: tieBreak, words: wordsOf }) : loopHost))
  if (levels) ctx.tools.register(adviseTool(loopHost))
  if (cascadePick) {
    ctx.tools.register(scoutTool(loopHost))
    ctx.on("agent/pre-step", scouts.preStep)
  }
  if (milestonesOn) {
    ctx.tools.register(milestonesTool(loopHost))
    // Where the long work stands, for a new or resumed session: before the plan's own state
    lateText(ctx, {
      name: "kriya:milestones",
      order: 10240,
      text: ({ scope }) => {
        const cwd = scope && (folders.get(scope) ?? scope.session?.header?.cwd)
        if (!cwd) return ""
        try {
          return milestonesText(projectRoot(cwd), workOf(scope) === "marathon" ? latest.get(scope)?.text : undefined)
        } catch {
          return ""
        }
      },
    })
  }
  const taken = new WeakMap()
  ctx.on(
    "tools/pre-execute",
    checkpointHook({
      cwd: host.cwd,
      readOnly,
      saved: (exec, saved) => {
        taken.set(exec, saved)
        blind?.saved(exec.agent, saved?.tree)
        named?.saved(exec.agent, saved?.tree)
        if (saved?.tree && exec.agent) host.starter?.saw(exec, saved.tree)
      },
      warn: (text) => ctx.logger("kriya-loop").warn(text),
    })
  )
  // Undo for local data (H4-06, src/data-undo.js), a part of loop v2: what a checkpoint can't hold is saved beside it
  if (v2) {
    const data = new WeakMap()
    const warn = (text) => ctx.logger("kriya-loop").warn(text)
    ctx.on("tools/pre-execute", dataGuard({ cwd: host.cwd, taken: (exec) => taken.get(exec), approval: () => ctx.get("approval"), agents: () => ctx.get("agents"), saved: (exec, entry) => data.set(exec, entry), warn }))
    ctx.on("tools/post-execute", async (exec, result, next) => {
      const decision = await next()
      const entry = data.get(exec)
      if (!entry || decision?.kind !== "accept" || Object.hasOwn(decision, "value")) return decision
      const text = `Kriya saved ${entry.items.map((i) => i.name).join(", ")} before this ran. If that data is wanted back, tell the person that \`kriya undo --data\` in their terminal puts it back; only they can.`
      return { ...decision, content: [...(decision.content ?? result.content ?? []), { type: "text", text }] }
    })
    try {
      pruneData()
    } catch (error) {
      warn(`old data snapshots weren't deleted: ${error?.message ?? error}`)
    }
  }
  ctx.on("agent/pre-step", guard.preStep)
  ctx.on("tools/pre-execute", guard.preExecute)
  // Auto-continue (src/continue.js): a lead the turn budget stopped with plan steps open gets a new turn
  if (process.env.KRIYA_AUTO_CONTINUE === "on") {
    const cap = continueCap()
    const continued = new WeakMap()
    const spend = spendGuard({ file: join(kriyaHome(), "own-spend.json"), cap: dailyCap })
    ctx.on("agent/status", ({ agent, status }) => {
      if (
        status !== "idle" ||
        builders.has(String(agent?.id)) ||
        helpers.has(String(agent?.id))
      )
        return
      const stoppedBy = budgetStops.get(agent)
      if (!stoppedBy) return
      budgetStops.delete(agent)
      // Work modes: only Boost and Marathon go on by themselves (src/work.js)
      if (!workAllows(agent, "auto-continue")) return
      const cwd = folders.get(agent) ?? agent.session?.header?.cwd
      let rows
      try {
        rows = cwd ? planStatus(cwd, String(agent.id)) : undefined
      } catch {
        rows = undefined
      }
      const used = continued.get(agent) ?? 0
      const decision = continueDecision({
        stoppedBy,
        rows,
        used,
        cap,
        spendRefusal: spend.refusal(),
      })
      const log = ctx.logger("kriya-loop")
      if (!decision.go)
        return log.info?.(`auto-continue: not continuing (${decision.why})`)
      continued.set(agent, used + 1)
      try {
        agent.followup(
          createUserMessage({
            content: [
              {
                type: "text",
                text: continuePrompt({ open: decision.open, n: used + 1, cap }),
              },
            ],
            source: {
              kind: "kriya-loop",
              form: "notice",
              summary: "auto-continue",
            },
          }),
        )
      } catch (error) {
        log.warn(
          `auto-continue: could not queue the next turn (${String(error?.message ?? error)})`,
        )
      }
    })
  }
  // Harness 3.0 (HX3, MODES §4): the mode's turn-end policy and contract, only with modes3 or verify-at-end;
  // registered before the U8 recheck, so a pass code ran here leaves nothing stale for it. Off: no listener
  if ((process.env.KRIYA_MODES3 === "on" || process.env.KRIYA_VERIFY_AT_END === "on") && process.env.KRIYA_SWARM_CHILD !== "1") {
    const engine = process.env.KRIYA_MODES3 === "on" ? "modes3" : "verify-at-end"
    const recordOn = process.env.KRIYA_RUN_RECORD === "on"
    const note = (agent, cwd, kind, fields) => {
      const id = agent?.session?.id
      if (recordOn && typeof id === "string" && cwd) record(cwd, id, kind, fields)
    }
    const starts = new WeakMap()
    const texts = new WeakMap()
    const used = new WeakMap()
    const baselines = new WeakMap()
    const exits = exitSession({ root: projectRoot })
    const skipped = new WeakSet()
    const verifier = verifyTool(host)
    ctx.on("agent/pre-step", async (args, next) => {
      const decision = await next()
      const { agent, step, signal } = args ?? {}
      if (step !== 1 || !agent?.session || !isLead(agent)) return decision
      used.set(agent, new Set())
      baselines.delete(agent)
      starts.delete(agent)
      try {
        const cwd = await host.cwd({ agent, signal })
        // Silent-failure guard: on but unable to act says why, once per session
        if (!workModesOn()) {
          if (!skipped.has(agent)) note(agent, cwd, "skip", { engine, reason: "work-modes is off (--work-modes)" })
          skipped.add(agent)
          return decision
        }
        starts.set(agent, await workTree(cwd))
        const policy = workPolicy(agent)
        if (policy) note(agent, cwd, "engine", { engine, mode: policy.mode, verify: policy.verify, contract: policy.contract, ...(policy.exit && { exit: policy.exit }) })
        if (policy?.exit && !readOnly({ agent })) await exits.begin(agent, cwd, policy.mode)
        else exits.forget(agent)
      } catch {
        // No snapshot: the turn-end hook then judges by the tools that ran
      }
      return decision
    })
    // The final answer's text: the latest attempt's text deltas
    ctx.on("agent/assistant-stream", ({ agent, frame }) => {
      if (frame?.type === "start") texts.set(agent, "")
      else if (frame?.type === "chunk" && frame.chunk?.type === "text-delta") texts.set(agent, (texts.get(agent) ?? "") + frame.chunk.text)
    })
    ctx.on("tools/post-execute", async (exec, result, next) => {
      const decision = await next()
      if (exec.agent) used.get(exec.agent)?.add(exec.name)
      // A builder's lookups and commands are its lead's work too
      if (exec.agent && !result.isError) exits.called(topAgent(exec.agent, ctx.get("agents")) ?? exec.agent, exec.name, exec.arguments)
      return decision
    })
    // Refactor's baseline, and that of a mode based on it: the project's check before the turn's first edit, run by code once
    ctx.on("tools/pre-execute", async (exec, next) => {
      const agent = exec.agent
      if (agent && isLead(agent) && workPolicy(agent)?.contract === "baseline" && FILE_TOOLS.has(exec.name) && exec.name !== "bash" && exec.name !== "pwsh" && !baselines.has(agent)) {
        baselines.set(agent, { status: "running" })
        try {
          const result = await verifier.execute({ step: "baseline" }, { agent, signal: exec.signal })
          baselines.set(agent, result)
          note(agent, await host.cwd(exec), "baseline", { status: result?.status })
        } catch (error) {
          baselines.set(agent, { status: "error", output: String(error?.message ?? error) })
        }
      }
      return next()
    })
    if (process.env.KRIYA_MODES3 === "on") ctx.on("tools/pre-execute", shipGuard({ mode: (agent) => (modes3On() ? workOf(agent) : undefined), cwd: host.cwd }))
    ctx.on(
      "agent/turn-stopping",
      modeEndHook({
        policy: (agent) => (isLead(agent) ? workPolicy(agent) : undefined),
        cwd: host.cwd,
        start: (agent) => starts.get(agent),
        check: ({ agent, signal }) => verifier.execute({ step: "turn end" }, { agent, signal }).catch((error) => ({ status: "error", output: String(error?.message ?? error) })),
        text: (agent) => texts.get(agent),
        used: (agent) => used.get(agent) ?? new Set(),
        has: (agent, tool) => {
          try {
            return ctx.tools.schemas(agent).some((t) => t.name === tool)
          } catch {
            return false
          }
        },
        baseline: (agent) => baselines.get(agent),
        exits: ({ agent, signal }, cwd, policy, more) => exits.look(agent, cwd, policy, { ...more, signal, request: requestOf(agent), run: (command, limits) => host.run(command, { agent, signal }, limits?.workdir ?? cwd, limits) }),
        record: note,
      }),
    )
  }
  ctx.on("agent/turn-stopping", recheckHook({ cwd: host.cwd }))
  if (guarded) ctx.on("agent/turn-stopping", finishHook({ cwd: host.cwd, readOnly }))
  // After the re-check: a stale pass is run again first
  if (blind)
    ctx.on("agent/turn-stopping", async (args) => {
      if (await named.stopping(args).catch(named.warn)) return
      await blind.stopping(args).catch((error) => ctx.logger("kriya-loop").warn(`the independent review didn't run: ${error?.message ?? error}`))
    })
  // Harness 2.0 orchestra: the lead's discipline, only for the session that runs split, never its builders
  // or helpers; constant text, so the cached prefix holds
  if (levels) {
    const text = orchestraGuidance({ recon: reconOn, blueprint: Boolean(loopHost.blueprint), specTests: gatesOn, milestones: milestonesOn })
    ctx.systemPrompt.section({
      name: "kriya:orchestra",
      order: 10230,
      interpolate: false,
      text: ({ scope }) => (scope && !builders.has(String(scope.id)) && !helpers.has(String(scope.id)) && orchestrated({ agent: scope }) ? `${localLed(scope) ? LOCAL_LEAD_GUIDANCE : cascaded(scope) ? `${text}\n\n${CASCADE_GUIDANCE}` : text}\n\n${REPORT_GUIDANCE}`
          : ""),
    })
  }
  // Cascade: the scout dossier for the lead's latest request, built by code once per request (src/scout.js)
  const latest = new WeakMap()
  if (workModesOn() && process.env.KRIYA_CONTEXT_ENGINE === "on") {
    ctx.on("agent/pre-step", async ({ agent }, next) => {
      const result = await next()
      const state = latest.get(agent)
      if (result.kind === "enter" && state && workOf(agent) === "marathon") state.steps = (state.steps ?? 0) + 1
      return result
    })
    lateText(ctx, {
      name: "kriya:capacity",
      order: 10254,
      text: ({ scope }) => {
        const state = latest.get(scope)
        if (!state?.steps || workOf(scope) !== "marathon") return ""
        const cwd = folders.get(scope) ?? scope.session?.header?.cwd
        const maxSteps = runningTurns.get(String(scope.session?.id ?? scope.id))?.maxSteps
        if (!cwd || !maxSteps) return ""
        try {
          const notice = planningCapacity({ mode: workOf(scope), request: state.text, steps: state.steps, maxSteps, planned: readPlan(cwd, String(scope.id)) })
          return notice ? "Marathon planning capacity " + JSON.stringify(notice) + ". Plan the next bounded deliverable now and leave room to execute and verify it." : ""
        } catch {
          return ""
        }
      },
    })
  }
  const isLead = (agent) =>
    agent && !builders.has(String(agent.id)) && !helpers.has(String(agent.id))
  if (cascadePick)
    lateText(ctx, {
      name: "kriya:scout",
      order: 10235,
      text: ({ scope }) => {
        const seen = scope && latest.get(scope)
        if (!seen || !isLead(scope) || !cascaded(scope)) return ""
        if (seen.dossier === undefined) {
          const cwd = folders.get(scope) ?? scope.session?.header?.cwd
          try {
            seen.dossier = cwd ? scoutDossier(projectRoot(cwd), seen.text) : ""
          } catch {
            seen.dossier = ""
          }
        }
        return seen.dossier
      },
    })
  // Smart lean (src/lean.js): a lead sees a heavy tool family once one of its messages calls for it, until a compaction
  // (H4-25); Cascade's lead sees only its planning tools. Recomputed per message, lifted before each recompute
  const leadMasks = new WeakMap()
  const searches = new WeakMap()
  if (process.env.KRIYA_CONTEXT_ENGINE === "on" && smartLean()) {
    const snapshot = catalogSnapshot()
    ctx.on("agent/pre-step", async ({ agent }, next) => {
      const decision = await next()
      if (decision.kind !== "enter" || !decision.messages?.some(m => m.source?.kind === "skill-catalog")) return decision
      return { ...decision, messages: snapshot(agent.session, decision.messages).map(m => compactSkillCatalog(m, latest.get(agent)?.text)) }
    })
  }
  const belts = new WeakMap()
  const beltHad = new WeakMap()
  const beltLeads = new WeakMap()
  const stretches = sessionMarks(ctx)
  /** The lead's belt; a resumed session's from what its messages have called for since its last compaction */
  function beltOf(agent) {
    if (belts.has(agent)) return belts.get(agent)
    const belt = leadBelt()
    belts.set(agent, belt)
    if (agent.session) beltLeads.set(agent.session, agent)
    let said = []
    for (const { type, data } of agent.session?.snapshotEvents?.() ?? []) {
      if ((type === "compaction/end" && !data?.error) || (type === "user/message" && data?.source?.kind === "kriya-clear")) said = []
      else if (type === "user/message" && data?.source?.kind === "user") said.push(blocksText(data.content))
    }
    for (const text of said) belt.deny([], text, { key: stretches(agent.session).key })
    return belt
  }
  const openMilestones = (agent) => {
    const cwd = folders.get(agent) ?? agent.session?.header?.cwd
    const ledger = cwd && readMilestones(projectRoot(cwd))
    return Boolean(ledger?.milestones?.length) && currentMilestone(ledger) !== -1
  }
  function maskLead(agent, text) {
    if (reporting.has(agent)) return
    try {
      leadMasks.get(agent)?.dispose?.()
      leadMasks.get(agent)?.()
    } catch {
      // Already lifted
    }
    leadMasks.delete(agent)
    try {
      hiddenByLead.delete(agent)
      searches.get(agent)?.()
      searches.delete(agent)
      const schemas = ctx.tools.schemas(agent)
      const names = schemas.map((t) => t.name)
      const key = agent.session ? stretches(agent.session).key : ""
      const heavy = smartLean() ? beltOf(agent).deny(names, text, { key }) : []
      const mode = workOf(agent) ?? pickWork(text)
      const engine = process.env.KRIYA_CONTEXT_ENGINE === "on"
      const needed = engine ? [...modeNeeds(mode, names, process.env, agent), ...(openMilestones(agent) ? ["kriya_milestones"] : [])] : []
      const lean = !smartLean() ? [] : (cascaded(agent) ? cascadeLeadDeny(names, text, heavy) : heavy).filter((n) => !needed.includes(n))
      // Quick leaves milestones and Swarm out only to be short: when code picked it after longer work, taking them away again costs more
      const had = beltHad.get(agent)
      const kept = engine && had?.key === key && mode === "quick" && !chosenWork(agent) ? had.shown : []
      // Swarm's lead splits first; once kriya_swarm has answered (or where no swarm can run) it may fix what's left
      const swarmable = !swarmed.has(agent) && inGitRepo(folders.get(agent) ?? agent.session?.header?.cwd)
      const policy = [...workDeny(agent, names, process.env, { swarmable }).filter((n) => !kept.includes(n)), ...(workModesOn() && leanAgent(agent) ? leanModeDeny(agent, names) : [])]
      const deny = [...new Set([...lean, ...policy])]
      beltHad.set(agent, { key, shown: ALL_MODE_TOOLS.filter((n) => names.includes(n) && !deny.includes(n)) })
      // Session tools such as workflow and schedule_create are visible here
      // even when absent from the plugin's global schema snapshot.
      if (deny.length) leadMasks.set(agent, agent.ctx.tools.restrict({ deny }))
      if (engine && process.env.KRIYA_TOOL_SEARCH === "on" && !cascaded(agent) && !deny.includes("tool_search")) {
        const tools = searchableBuiltins(schemas, lean, policy)
          .map(t => ({ name: t.name, description: t.description, inputSchema: t.parameters ?? t.inputSchema }))
        if (!tools.length) return
        hiddenByLead.set(agent, { tools, reveal(list) {
          for (const name of list) beltOf(agent).reveal(name)
          maskLead(agent, text)
          return ctx.tools.schemas(agent).map(t => t.name)
        } })
        if (!names.includes("tool_search")) searches.set(agent, agent.ctx.tools.register(searchTool({
          description: "Find hidden tools by name or purpose. Available next step under existing permissions: " + tools.map(t => t.name).join(", "),
          catalog: () => [],
        })))
      }
    } catch (error) {
      ctx.logger("kriya-loop").warn("Could not update tool visibility (" + error.name + ")")
    }
  }
  ctx.on("agent/inbox/inserted", ({ agent, message }) => {
    if (message?.source?.kind !== "user" || !isLead(agent)) return
    const text = (Array.isArray(message.content) ? message.content : [])
      .filter((p) => p?.type === "text")
      .map((p) => p.text)
      .join("\n")
    latest.set(agent, { text })
    // A request about a video brings Kriya's editing skills into a project without footage (H4-25)
    noteEditing(folders.get(agent) ?? agent.session?.header?.cwd, text)
    // Work modes (src/work.js): this message's mode, by the person's command or by code
    const working = workModesOn()
    if (working) workForMessage(agent, text)
    if (!smartLean() && !working) return
    swarmed.delete(agent)
    swarmNudged.delete(agent)
    maskLead(agent, text)
  })
  ctx.on("tools/result", (exec) => void belts.get(exec?.agent)?.used(String(exec.name)))
  // The conversation is sent anew after a compaction, so that is when what nobody uses can go
  ctx.on("session/event", (session, event) => {
    const agent = event?.type === "compaction/end" && !event.data?.error ? beltLeads.get(session) : undefined
    if (agent && smartLean()) maskLead(agent, latest.get(agent)?.text ?? "")
  })
  // The agent is asked to give its whole answer again after a note (WHOLE_ANSWER), and doesn't always: nothing of it is lost here
  const cli = process.argv.includes("kriya-run")
  ctx.on("agent/status", ({ agent, status }) => {
    if (status !== "idle" || !isLead(agent)) return
    const recovery=cutRecovery(agent)
    if (recovery) {
      const {again,tools}=recovery
      const detail=tools ? " Check partial changes from earlier tools before continuing." : ""
      if (cli) process.stderr.write(`kriya: the model's answer was cut off at its length limit${again ? ", so nothing of it was used. Asking it once to go on in smaller steps." : " again, so the work stopped here. Ask for less at a time, or use another model."}${detail}\n`)
      if (again) agent.followup(createUserMessage({content:[{type:"text",text:CUT_OFF+detail}],source:{kind:"kriya-loop",form:"notice",summary:"go on after an answer that was cut off"}}))
      return
    }
    if (cli) for (const text of replacedAnswers(agent.session)) process.stderr.write(`kriya: before Kriya's own check, the agent had answered:\n${text}\n`)
  })
  // Swarm: a lead that ends its turn without splitting is told once, by code, to split or say why it can't
  // (2026-12-16: a 9B lead, given no write tool, answered "I can't write" and stopped)
  const swarmNudged = new WeakSet()
  ctx.on("agent/status", ({ agent, status }) => {
    if (status !== "idle" || !workModesOn() || !isLead(agent) || workOf(agent) !== "swarm") return
    if (swarmed.has(agent) || swarmNudged.has(agent) || process.env.KRIYA_SWARM_CHILD === "1") return
    if (!inGitRepo(folders.get(agent) ?? agent.session?.header?.cwd)) return
    swarmNudged.add(agent)
    try {
      agent.followup(createUserMessage({ content: [{ type: "text", text: SWARM_NUDGE }], source: { kind: "kriya-loop", form: "notice", summary: "split with kriya_swarm" } }))
    } catch (error) {
      ctx.logger("kriya-loop").warn(`swarm: could not queue the nudge (${String(error?.message ?? error)})`)
    }
  })
  ctx.systemPrompt.section({ name: "tool:kriya_verify", order: ctx.systemPrompt.getSectionOrder("TOOL_BASH"), text: `${GUIDANCE}${v2 ? GUIDANCE_V2 : ""}${strictOn ? GUIDANCE_STRICT : ""}${defensiveOn ? GUIDANCE_DEFENSIVE : ""}${reconOn ? GUIDANCE_RECON : ""}${devenvOn ? devenvGuidance() : ""}` })
  // Long tasks: the plan's state per agent, in a late section that
  // compaction never condenses (after DSH's suffix, before the anchor's), so
  // the cached prefix stays the same. The folder is the one the agent's last
  // loop tool ran in; before a plan there is nothing to show, so a session
  // without a plan gets the same prompt as before. Loop v2 only until
  // 2026-11-04; on with the loop since (owner: a real run lost its plan after
  // compaction and goal rounds, and the Progress tab never moved)
  {
    lateText(ctx, {
      name: "kriya:loop-state",
      order: 10250,
      text: ({ scope }) => {
        // The folder a loop tool last resolved, else the session's own (a resumed session before any loop tool)
        const cwd = scope && (folders.get(scope) ?? scope.session?.header?.cwd)
        if (!cwd) return ""
        try {
          return loopStateText(cwd, String(scope.id))
        } catch {
          return ""
        }
      },
    })
  }
}
