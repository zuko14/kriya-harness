import { decision } from "./decision-replay.js"
import { digest } from "./local-transaction.js"
import { coordinator, reconcileEffect } from "./campaign-fence.js"
import { kriyaHome } from "./paths.js"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { automationsBlocked } from "./automations.js"
import { awakeHere, AwakeError, awakeSettings, limitsText, power, saveAwake } from "./awake.js"
import { acceptPhase, acceptTests, CampaignError, cancelCampaign, changedTests, createCampaign, finishPhase, listCampaigns, pauseCampaign, phaseDiff, phaseText, PlanError, readCampaign, readiness, readPlan, removeCampaign, retryPhase, runnerThere, saveBranch, setLimits, shown, skipPhase, startCampaign, startCampaigns, stopPhase, usage } from "./campaigns.js"
import { sideBySide } from "./expectations.js"
import { endAll, fromDsh, identity, processes } from "./kept-jobs.js"
import { projectRoot } from "./skill-switches.js"
import { SwarmError } from "./swarm.js"
import { VerifyError } from "./verify.js"

// `kriya campaign` (Harness 4.x Wave N8, H4-41; Kriya-Tavi docs/kriya-harness/upgrade_4.0/CAMPAIGNS_SPEC.md §8): what
// the Campaigns page does, in a terminal. `run` runs them here in the foreground while the app is closed.

export const USAGE = `kriya campaign [list]                       every campaign and what needs you
  plan <file|->                              reads a plan and shows what waits for what; keeps nothing
  add <file|-> | --goal "<what should be there>"  keeps it as a draft [--title <name>]
  start | pause | resume | cancel | branch | remove <id>
  show <id> [<phase> [--diff|--said|--check|--told]]
  reconcile <id> <phase|plan|delivery-effect> <effect-id>    after confirming the external outcome
  retry <id> <phase> [--note "<words>"] [--clean] [--minutes <n>]
  skip | done | stop <id> <phase>
  accept <id> <phase> <hash>                 the change you looked at with show --diff
  tests <id> <phase> [<hash>]                review one changed test
  limits <id> [--tokens <n>] [--dollars <n>]
  awake [on|plugged|off] [--floor <percent>]
  run                                        runs what is started, here, until nothing goes on by itself
Everywhere: --project <folder> (else this one)`

/** The value after a flag, and the words that are neither */
function words(args) {
  const values = {}
  const rest = []
  const FLAGS = new Set(["--diff", "--said", "--check", "--told", "--clean"])
  const TAKES = new Set(["--goal", "--title", "--project", "--note", "--minutes", "--tokens", "--dollars", "--floor"])
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (FLAGS.has(a)) values[a.slice(2)] = true
    else if (TAKES.has(a)) {
      if (args[i + 1] === undefined) throw new CampaignError(`${a} needs a value.`)
      values[a.slice(2)] = args[++i]
    } else if (a.startsWith("--")) throw new CampaignError(`kriya campaign doesn't know ${a}.`)
    else rest.push(a)
  }
  return { values, rest }
}

const MARK = { waiting: "○", running: "●", needs: "!", done: "✓", skipped: "–" }
const money = (micro) => `$${(micro / 1e6).toFixed(2)}`
const cost = (u) => (u ? [`${u.tokens.toLocaleString("en-US")} tokens`, u.reportedOf && money(u.reported), u.estimatedOf && `about ${money(u.estimated)} estimated`, u.unpricedOf && `${u.unpricedOf} without a price`].filter(Boolean).join(", ") : "not counted")

/** What waits for what, and why, from first to last */
export function planText(phases, plan) {
  const by = Object.fromEntries(phases.map((p) => [p.id, p]))
  const out = []
  plan.stages.forEach((stage, i) => {
    out.push(`${i ? "then" : "first"}${stage.length > 1 ? `, up to ${stage.length} at the same time` : ""}:`)
    for (const id of stage) {
      out.push(`  ${MARK[by[id].state ?? "waiting"]} ${by[id].label}. ${by[id].title}${by[id].reason ? ` (needs you: ${by[id].reason})` : ""}`)
      for (const w of plan.waits.filter((x) => x.to === id)) out.push(`      waits for ${by[w.from].label}: ${w.why}`)
    }
  })
  return [...out, plan.looked].join("\n")
}

const readText = (file) => {
  try {
    return readFileSync(file === "-" ? 0 : resolve(file), "utf8")
  } catch (error) {
    throw new CampaignError(`${file} can't be read (${error.code}).`)
  }
}

/** DSH's sandbox around one command, for checks run by a terminal: the same words as the app's shell, or nothing runs */
export async function confinedShell() {
  if (process.platform === "win32") throw new CampaignError("On Windows campaigns run in the app: a terminal has no sandbox for their checks.")
  const { Context } = await fromDsh("@deepseek-ai/cordis")
  const { default: Sandbox } = await fromDsh("@deepseek-ai/dsh-sandbox-local")
  const root = new Context()
  await root.plugin(Sandbox, {})
  const probe = await root.sandbox.confine(["true"], { mode: "workspace-write", workspaceRoot: process.cwd() })
  if (probe.enforcement !== "full") throw new CampaignError("This computer's sandbox can't fully hold a command, so checks can't run from a terminal. Campaigns run in the app.")
  return async (command, { tree, writable, env, signal, timeoutMs }) => {
    const temp = mkdtempSync(join(tmpdir(), "kriya-check-"))
    const confined = await root.sandbox.confine(["bash", "-c", command], { mode: "workspace-write", workspaceRoot: writable })
    const { KRIYA_HOME: _, ...rest } = { ...process.env, ...env }
    const child = spawn(confined.argv[0], confined.argv.slice(1), { cwd: tree, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...rest, TMPDIR: temp, KRIYA_AGENT_SHELL: "1" } })
    let output = ""
    let timedOut = false
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (output = (output + d).slice(-200_000)))
    const table = () => [...processes().values()].filter((p) => p.pgid === child.pid).map((p) => ({ pid: p.pid, start: identity(p.pid) }))
    const end = () => endAll(table, { group: child.pid })
    const timer = setTimeout(() => ((timedOut = true), end()), timeoutMs)
    signal?.addEventListener("abort", end, { once: true })
    if (signal?.aborted) end()
    const exitCode = await new Promise((done) => (child.on("error", () => done(127)), child.on("exit", (code) => done(code ?? 1))))
    clearTimeout(timer)
    signal?.removeEventListener("abort", end)
    // What a check left running would hold its output open
    await end()
    rmSync(temp, { recursive: true, force: true })
    return { exitCode, timedOut, aborted: Boolean(signal?.aborted), output }
  }
}

/** Runs what is started until nothing goes on by itself, or Ctrl-C; says each step once */
async function foreground(say, env) {
  const blocked = automationsBlocked(env)
  if (blocked) throw new CampaignError(`Campaigns can't run here: ${blocked === "off" ? "start with --automations" : blocked}.`)
  if (runnerThere()) throw new CampaignError("Kriya is already running campaigns on this computer, in the app or another terminal.")
  const shell = await confinedShell()
  let left = false
  const leave = () => (left = true)
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, leave)
  const camp = startCampaigns({ env, shell: () => shell })
  // It only starts what the person started: a timer that isn't tied to this process would let it end
  const told = new Map(listCampaigns().campaigns.map((c) => [c.id, c.log.length]))
  const tell = () => {
    const { campaigns } = listCampaigns()
    for (const c of campaigns) {
      for (const l of c.log.slice(told.get(c.id) ?? 0)) {
        const p = c.phases.find((x) => x.id === l.phase)
        say(`${new Date(l.at).toLocaleTimeString()}  ${c.title}${p ? `, ${p.label}. ${p.title}` : ""}: ${l.what}`)
      }
      told.set(c.id, c.log.length)
    }
    return campaigns
  }
  say("Running. Ctrl-C ends the sessions and keeps their work.")
  await new Promise((r) => setTimeout(r, 1500))
  const goesOn = (c) => c.status === "planning" || (c.status === "running" && (c.phases.every((p) => ["done", "skipped"].includes(p.state)) || c.phases.some((p) => p.state === "running" || (p.state === "waiting" && c.plan.needs[p.id].every((id) => ["done", "skipped"].includes(c.phases.find((x) => x.id === id).state))))))
  while (!left && (camp.running().length || tell().some(goesOn))) await new Promise((r) => setTimeout(r, 1000))
  await camp.stop()
  awakeHere().stop()
  const campaigns = tell()
  const wait = campaigns.reduce((n, c) => n + (c.status === "running" ? c.phases.filter((p) => p.state === "needs").length : 0), 0)
  say(left ? "Stopped. What was running waits for you in the campaign." : wait ? `${wait} ${wait === 1 ? "phase waits" : "phases wait"} for you: kriya campaign.` : "Nothing is left to run.")
  return wait ? 1 : 0
}

/**
 * @param {string[]} args after `kriya campaign`
 * @param {{ say: (text: string) => void, env?: object }} io
 * @returns {Promise<number>} the exit code
 */
export async function campaignCommand(args, { say, env = process.env }) {
  try {
    const { values: v, rest } = words(args)
    const [sub = "list", id, pid, ...more] = rest
    const project = projectRoot(v.project ? resolve(v.project) : process.cwd())
    const phase = () => {
      const p = readCampaign(id ?? "").phases.find((x) => x.label === pid || x.id === pid)
      if (!p) throw new CampaignError(`Campaign ${id} has no phase ${pid ?? "(name one)"}.`)
      return p
    }
    if (sub === "list") {
      const { campaigns, damaged } = listCampaigns()
      const use = await usage(undefined, { ...env, KRIYA_RUN_RECORD: "on" })
      if (!campaigns.length && !damaged.length) say("No campaigns yet. Look at a plan with kriya campaign plan <file>, keep it with kriya campaign add <file>.")
      for (const c of campaigns) {
        const s = shown(c, use)
        say(`${c.id}  ${c.status.padEnd(9)}  ${c.phases.filter((p) => p.state === "done").length}/${c.phases.length}  ${c.title}  (${c.project})${s.use?.requests ? `  ${cost(s.use)}` : ""}`)
        for (const p of c.phases) if (["running", "needs"].includes(p.state)) say(`        ${MARK[p.state]} ${p.label}. ${p.title}: ${p.state === "needs" ? `needs you, ${p.reason}` : p.step}`)
        for (const outstanding of coordinator(kriyaHome()).outstanding(c.id))
          if (outstanding.phase === "plan" || c.status === "cancelled" || /^(pack|promote)-/.test(outstanding.phase))
          say(`        Check external effects before kriya campaign reconcile ${c.id} ${outstanding.phase} ${outstanding.effectId}`)
        for (const d of decisionsFor(c)) {
          const pending = coordinator(kriyaHome()).pending(c.id,d.id)
          if (pending) say(`        Reconcile ${d.id} first. Only after checking external effects use kriya campaign retry ${c.id} ${d.id} ${pending.effectId}`)
          else if (d.accept) say(`        kriya campaign accept ${c.id} ${d.id} ${d.hash}   expires ${new Date(d.expires).toISOString()}`)
        }
        if (c.hold) say(`        ! ${c.hold.text}`)
        if (c.branch) say(`        on ${c.branch.name}`)
      }
      for (const d of damaged) say(`! ${d.reason}`)
      return damaged.length ? 1 : 0
    }
    if (sub === "reconcile") {
      const c = readCampaign(id)
      if (more.length !== 1 || (c.status === "planning" && !/^(pack|promote)-/.test(pid)) || c.phases.some(p => p.id === pid && p.state === "running"))
        throw new CampaignError("Review one interrupted effect first.")
      reconcileEffect(kriyaHome(),id,pid,more[0])
      say("Reconciliation recorded. No session started.")
      return 0
    }
    if (sub === "plan") {
      if (!id) throw new CampaignError("Name the file with the plan, or - to read it from input.")
      const read = readPlan({ project, text: readText(id) })
      say(`${read.title || "The plan"}: ${read.phases.length} phases\n${planText(read.phases, read.plan)}`)
      for (const n of [...read.notes, ...read.leftOut.map((t) => `Left out: ${t}`)]) say(`! ${n}`)
      return 0
    }
    if (sub === "add") {
      if (!id && !v.goal) throw new CampaignError("Name the file with the plan, or give --goal.")
      const c = createCampaign({ project, title: v.title, ...(v.goal ? { goalOnly: v.goal } : { text: readText(id) }) })
      say(v.goal ? `Kept as ${c.id}. Its plan is written when campaigns run: open Kriya, or kriya campaign run.` : `Kept as the draft ${c.id}, ${c.phases.length} phases. Look with kriya campaign show ${c.id}, start with kriya campaign start ${c.id}.`)
      return 0
    }
    if (sub === "show") {
      if (pid) {
        const p = phase()
        if (v.diff) {
          const d = await phaseDiff(id, p.id)
          const action = decisionsFor(readCampaign(id)).find(a => a.id === p.id && a.accept === d.hash)
          return say(`${d.text || "No change is kept."}${action?.accept ? `\nTo accept exactly this: kriya campaign accept ${id} ${p.label} ${action.hash} (expires ${new Date(action.expires).toISOString()})` : ""}`), 0
        }
        const what = v.said ? "said" : v.check ? "check" : v.told ? "handoff" : null
        if (what) return say(phaseText(id, p.id, what) || "Nothing is kept."), 0
        const plan = readCampaign(id).plan
        say(`${p.label}. ${p.title}: ${p.state}${p.reason ? `, ${p.reason}` : ""}\n${p.detail ? `${p.detail}\n` : ""}${plan.waits.filter((w) => w.to === p.id).map((w) => `waits: ${w.why}\n`).join("")}${p.result?.commit ? `joined as ${p.result.commit.slice(0, 12)}: ${p.result.files.join(", ")}\n` : ""}\n${p.prompt}`)
        return 0
      }
      const c = readCampaign(id ?? "")
      say(`${c.title} (${c.id}), ${c.status}, ${c.project}\n${c.plan ? planText(c.phases, c.plan) : (c.planError ?? c.goal)}`)
      if (c.status === "draft") for (const r of await readiness(c, { env })) say(`${r.stop ? "✗" : "!"} ${r.text}`)
      if (c.branch) say(`On the branch ${c.branch.name}.`)
      return 0
    }
    if (sub === "awake") {
      if (id || v.floor) saveAwake({ ...(id && { mode: id }), ...(v.floor && { floor: Number(v.floor) }) })
      const s = awakeSettings()
      const b = await power()
      say(`Keep awake while work runs: ${{ on: `yes; on battery, down to ${s.floor}%`, plugged: "only when plugged in", off: "no" }[s.mode]}.${b.percent === null ? "" : ` Battery ${b.percent}%, ${b.plugged ? "plugged in" : "not plugged in"}.`}\n${limitsText().join(" ")}`)
      return 0
    }
    if (sub === "run") return await foreground(say, env)
    if (["start", "pause", "resume", "cancel", "branch", "remove", "limits"].includes(sub)) {
      if (!id) throw new CampaignError(`Name the campaign: kriya campaign ${sub} <id>.`)
      if (sub === "start") {
        await startCampaign(id, { env })
        say(`Started.${runnerThere() ? "" : " It runs while Kriya is open, or here with kriya campaign run."}`)
      } else if (sub === "branch") say(`On the new branch ${(await saveBranch(id)).name}. Nothing was pushed.`)
      else if (sub === "remove") {
        const { aside } = await removeCampaign(id)
        say(aside ? `Its damaged record was moved to ${aside}.` : `Removed ${id}. Its branch and what it cost are kept.`)
      } else if (sub === "limits") (setLimits(id, { tokens: v.tokens, micro: v.dollars === undefined ? undefined : Math.round(Number(v.dollars) * 1e6) }), say("Limits set."))
      else ((sub === "cancel" ? cancelCampaign(id) : pauseCampaign(id, sub === "pause")), say({ pause: "Paused. What runs ends first.", resume: "Goes on.", cancel: "Cancelled." }[sub]))
      return 0
    }
    if (["retry", "skip", "done", "stop", "accept", "tests"].includes(sub)) {
      const p = phase()
      if (sub === "tests") {
        if (more.length > 1) throw new CampaignError("Review one changed test at a time.")
        if (more.length) return await acceptTests(id, p.id, more), say("Accepted."), 0
        const tests = await changedTests(id, p.id)
        if (!tests.length) say("No changed test waits for you.")
        for (const t of tests) {
          say(`${t.path}: ${t.kind === "apart" ? `${t.why}; it can't be accepted` : t.approved ? "accepted" : t.kind}`)
          if (t.places) say(sideBySide(t.places))
          if (t.hash && !t.approved) say(`To accept exactly this: kriya campaign tests ${id} ${p.label} ${t.hash}`)
        }
        return 0
      }
      if (sub === "retry") retryPhase(id, p.id, { reconciledEffect: more[0], note: v.note, clean: v.clean === true, ...(v.minutes && { minutes: Number(v.minutes) }) })
      if (sub === "skip") skipPhase(id, p.id)
      if (sub === "done") finishPhase(id, p.id)
      if (sub === "stop") stopPhase(id, p.id)
      if (sub === "accept") {
        const d = decisionsFor(readCampaign(id)).find(a => a.id === p.id)
        if (!d?.accept || more.length !== 1 || d.click(more[0],true) !== "dispatch") throw new CampaignError("Review one current action with kriya campaign list.")
        acceptPhase(id, p.id, d.accept)
      }
      say({ retry: "It starts again when its turn comes.", skip: "Skipped.", done: "Done.", stop: "Stopping.", accept: "Accepted: it is checked again and joined." }[sub])
      return 0
    }
    throw new CampaignError(`kriya campaign doesn't know ${sub}.\n${USAGE}`)
  } catch (error) {
    if (![CampaignError, PlanError, AwakeError, VerifyError, SwarmError].some((e) => error instanceof e)) throw error
    process.stderr.write(`kriya campaign: ${error.message}\n`)
    return 1
  }
}

export function decisionsFor(c, now = Date.now()) {
  const expires = (Math.floor(now / 600000) + 1) * 600000
  return c.phases
    .filter((p) => p.state === "needs")
    .map((p) => {
      const hash = digest([c.id, c.tip, p.id, p.reason, p.since, p.patch?.hash, p.runs?.length, expires])
      const step = decision("campaign")
      step("open")
      return {
        id: p.id,
        hash,
        expires,
        accept: ["outside", "unchecked", "review"].includes(p.reason) && p.patch?.hash,
        click: (action, grant) => (action !== hash || Date.now() >= expires ? "ignored" : step(grant ? "grant" : "deny")),
      }
    })
}
