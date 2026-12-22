#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { handoff, HandoffError, pull } from "../plugins/kriya-handoff/index.js"
import { KriyaError, me, revokeDevice } from "../src/api.js"
import { doctor, nodeOk } from "../src/doctor.js"
import { runDsh } from "../src/launch.js"
import { localModelArgs } from "../src/local-model.js"
import { daemonPidFile, runDaemon, serviceDefinition } from "../src/daemon.js"
import { serve, servedFolder, ServeError } from "../src/world.js"
import { HEAVY_CATALOG, linkSkills, SKILL_ROOTS, skillsDir, SkillsError, unlinkSkill, visibleSkills } from "../src/local-skills.js"
import { CheckpointError, listCheckpoints, trackedRoot, undo } from "../src/checkpoints.js"
import { clearCheck, confirmCheck, confirmedCheck, discoverChecks, MAX_ATTEMPTS, sessionReport, VerifyError } from "../src/verify.js"
import { projectRoot, setSkillSwitch, SwitchError } from "../src/skill-switches.js"
import { confirmRule, dismissRule, forgetRule, listRules, RulesError } from "../src/rules.js"
import { forgetStack, hostedDatabase, readStack, shownStack, StackError, stackState, useStack } from "../src/stack.js"
import { COMMAND_GATES, confirmBaseline, forgetGateCommand, GateCommandError, gateCommands, useGateCommand, gateOptions } from "../src/gate-commands.js"
import { login } from "../src/login.js"
import { setShare, shareStatus } from "../src/outcomes.js"
import { latestSession, makeReceipt, makeReport, ReceiptError, verifyReceipt } from "../src/receipts.js"
import { readRelease, ReleaseError, useRelease } from "../src/release.js"
import { parseWork, readOnlyWork, WORK_MODES, WorkError } from "../src/work.js"
import { APP_MODES, applyWorkforce, editDefault, editSupported, FULL_ACCESS_WARNING, HARNESS3_SWITCHES, MODES, ModeError, parseMode, planJob, STANDALONE_SWITCHES, SWITCHES, switchEnv, WORKFORCE_SWITCHES } from "../src/modes.js"
import { CLIENT_VERSION, DSH_VERSION, kriyaHome } from "../src/paths.js"
import { deleteDevice, ensureHome, kriyaUrl, readDevice } from "../src/store.js"

// `kriya`: the Kriya Harness command (DSH_DISTRIBUTION §2). It signs in,
// picks a Kriya profile and hands over to DSH's own launcher.

const HELP = `Kriya Harness (beta)

Usage:
  kriya login [--url <your Kriya address>] [--no-browser]
  kriya [--mode <mode>] [--no-loop] [--loop-v2] [--loop-guard] [--strict-loop] [--defensive] [--recon] [--jit-tools] [--no-browser-tools] [--router] [--no-budget] [--anchor] [--no-open] [--port <n>]
                        [--local-model [<url>]] [--local-model-name <name>]
                        [--standalone] [--workforce] [--work <work mode>] [--<switch> | --no-<switch>]
                        open the agent in your browser (local, 127.0.0.1)
                        --standalone: no Kriya account needed (also what happens when
                        you're signed out or Kriya is unreachable): your own API keys
                        (OpenRouter, OpenAI, …) or a local model, with Orchestration,
                        set up in the Developer tab. --workforce: every Harness 2.0 switch
                        --local-model: a model on this computer (Ollama or LM Studio, found
                        by itself, or <url> on your network) builds; Kriya's model plans
                        and reviews. Needs the orchestra and your Kriya owner's switch
  kriya run [--mode <mode>] [--work <work mode>] [--no-loop] [--loop-v2] [--loop-guard] [--strict-loop] [--defensive] [--recon] [--jit-tools] [--no-browser-tools] [--router] [--no-budget] [--anchor] "<job>"
                        run one job and print the answer (--json for events)
  kriya run --standalone "<job>"   the same, without a Kriya account
  kriya acp [--standalone]   the agent for editors: an ACP server on stdin/stdout
  kriya usage [--json]  this month's Kriya Harness spend and limit
  kriya release use --build "<cmd>" --app http://localhost:<port> [--out dist] [--routes /,/pricing]
                    [--budget-kb <n>] [--domain <host>] [--headers <names>] [--marker "<text>"]
                        confirm how this project's production build is made and checked
  kriya release         show it
  kriya doctor --gates  which gates work on this computer, and their self-tests
  kriya doctor --tools  the tools of all sixteen domains on this computer, and how to get the missing ones
  kriya doctor --features   each Harness 3.0 switch: on, off or unavailable, and why
  kriya report          write a redacted bundle for a bug report (you attach it)
  kriya receipt make [<session>]
                        write this project's proof receipt (what Kriya checked by
                        code on this computer) to ~/.kriya/receipts/
  kriya receipt verify <file>
                        recheck a receipt against this computer's records
  kriya share on|off|status
                        share counts of verified and blocked steps per role
                        cartridge version with Kriya (off by default; counts only)
                        (your editor starts it; kriya acp --help for details)
  kriya handoff ["<note>"]
                        hand this repository's uncommitted work to your Kriya
                        agent in a cloud workspace (HEAD must be on GitHub)
  kriya pull [<workspace id>]
                        bring a workspace's changes back on a new branch
                        kriya/pull-<id> (default: your last handoff)
  kriya daemon [--folder <path>]… [--allow-full-access] [--allow-serve] [--allow-edit]
               [--local-model [<url>]] [--local-model-name <name>]
                        let Kriya (/harness, your phone) run tasks, health checks,
                        rule decisions, handoff and pull on this computer, in this
                        folder and each --folder only, while it runs; with
                        --local-model, those tasks build on this computer's model
  kriya daemon install [same options]
                        keep it running in the background (launchd / systemd)
  kriya daemon uninstall
  kriya serve [folder]  let your Kriya agents work on this machine: cloud tasks
                        run commands and change files in new subfolders of
                        <folder> (default: this folder) while it runs
  kriya skills          the SKILL.md skills your agent sees in this folder
  kriya skills link <folder> [--only <a,b>]
                        add a folder of skills (superpowers, ponytail, ECC, your
                        own) to ~/.kriya/skills, as links
  kriya skills unlink <name>
                        remove a linked skill
  kriya skills off <name> [--everywhere]
                        take a skill out of the agent's list for this project
                        (or everywhere), so it costs no tokens; nothing is deleted
  kriya skills on <name>
                        put it back in the agent's list
  kriya mcp             your MCP servers and whether each connects
  kriya mcp add playwright [--allow]
                        a real browser for the agent (search, read, click);
                        --allow runs its actions without asking
  kriya mcp add <name> -- <program> [args…]
                        any MCP server that runs on this computer
  kriya mcp add <name> --url https://…
                        an MCP server at an address
  kriya mcp add github  GitHub's own server (then: kriya mcp key github)
  kriya mcp key <name> [<KEY_NAME>]
                        paste a key the server needs; read hidden from the
                        terminal or a pipe, never from the command line
  kriya mcp trust <name> ask|allow
  kriya mcp catalog [<name>]    servers checked against their publisher's own
                        documentation, by subject (with --mcp-oauth)
  kriya mcp accept <name>       accept the tools a server changed since you added it
  kriya mcp off|on|remove <name>
  kriya verify          this project's check and the ones it defines
  kriya verify use <number> | "<command>"
                        confirm the check the agent runs (the Kriya loop): its exit
                        code alone says whether the work passes
  kriya verify clear    forget this project's check
  kriya verify status [--session <id>] [--json]
                        where the newest session here stands, with each check
                        run as evidence; exits 0 only when verified
  kriya stack use --app http://localhost:<port> [--db postgresql://…@127.0.0.1:<port>/<db>]
                        confirm the app and database you run on this computer, for
                        the live gates (--gates): only local addresses are accepted
      [--service <name>=<url>]… [--cluster <kubectl context>] [--data <folder>]
      [--artifacts <folder>] [--device <simulator or emulator>]
                        what else the agent may use on this computer: a cache, a queue or a
                        registry, a local cluster, a dataset, where results go, a simulator
  kriya stack           show them; kriya stack forget removes them
  kriya gates use <data|eval|san|iac|sim|sim-headless> "<command>" [options]
                        confirm the command a gate runs; any of them: [--timeout-min <n>]
                        data: --output <path> [--key <columns>] [--required <columns>]
                        [--max-null <0-1>] [--min-rows <n>] [--no-pii] [--train <file>
                        --test <file>] [--label <column>]
                        eval: --metrics <file.json> --metric <name> [--direction lower]
                        [--margin <n>] [--min <name>=<n>] [--max <name>=<n>] [--artifact
                        <path>] [--repeat]
                        sim-headless: [--frame-budget-ms <n>] [--frame-p95-ms <n>]
  kriya gates           show them; kriya gates forget <gate> removes one
  kriya eval baseline confirm
                        make the last recorded evaluation the baseline G-EVAL compares to
  kriya undo            put this repository's files back one step (with the loop
                        the agent saves a checkpoint before each change)
  kriya undo --list     the checkpoints, newest first
  kriya undo <number>   go back to one of them; what an undo replaces is kept
  kriya rules           rules the loop proposed from repeated failures, and yours
  kriya rules confirm <number> ["<your wording>"]
                        let the agent see a proposed rule (only you can)
  kriya rules dismiss <number> | forget <number>
  kriya doctor          check this machine, the sign-in and the gateway
  kriya logout          sign this device out
  kriya --version

Modes (--mode; default ask):
${Object.entries(MODES)
  .map(([name, mode]) => `  ${name.padEnd(6)}${mode.what}`)
  .join("\n")}
  In the app, switch with the Permissions control or /permission, and type
  /plan to plan first. plan as a --mode is for kriya run.

Work modes (--work; default auto, with --work-modes): how the agent works,
  apart from what it may do. In the app, type /<name> [task]; /work auto
  lets Kriya pick per message again, by code.
${Object.entries(WORK_MODES)
  .map(([name, mode]) => `  ${name.padEnd(12)}${mode.what}`)
  .join("\n")}

The Kriya loop (on; --no-loop turns it off): the agent checks its own work
  with kriya_verify, which runs the check you confirmed (kriya verify use)
  and reports pass, fail, or blocked after ${MAX_ATTEMPTS} failed runs, from the exit
  code alone. Before each change it saves a checkpoint on Kriya's own git
  ref (kriya undo); your branches, index and stash are never touched.

The turn budget (on; --no-budget turns it off): each turn is bounded by
  code: at most 150 steps (KRIYA_MAX_STEPS), 60 minutes (KRIYA_TURN_MINUTES)
  and 10 identical tool calls in a row (KRIYA_MAX_REPEATS). Near a limit the
  agent is told to wrap up; at a limit the turn stops as "blocked" (kriya
  run exits 1). Each step's builder (with the loop) is bounded more tightly:
  40 steps (KRIYA_BUILDER_STEPS), 15 minutes (KRIYA_BUILDER_MINUTES); the
  check still runs on what a stopped builder left.

--loop-v2 (beta, off): plan steps name the steps they need, so one blocked
  step skips only what depends on it; a failed check is classified (syntax,
  type, assertion, environment, timeout) and cut to its failing lines; a
  pass that changed tests must also pass with the committed tests; a worse
  attempt is set aside; a failure seen twice is proposed as a rule.

--browser-tools (on where Google Chrome is installed; --no-browser-tools turns it
  off): the agent gets a browser for apps on this computer
  (localhost only), on your installed Google Chrome with its own profile:
  open, read, screenshot, click, type, console and network, to test what it
  builds. The Preview tab shows and drives the same page.

--router (beta, off): for each request, a short brief of the skills
  likely to help and the tools to start with, chosen by code from its
  words; it hides and adds nothing.

--anchor (beta): your own messages are kept word for word where compaction
  never condenses them, so a requirement survives a summary that drops it.

--harness3 (beta, off): every Harness 3.0 switch on (today: --run-record, what
  happened in each session, never what a file said, in ~/.kriya/runs; and
  --modes3, --verify-at-end, --kriya-presets, --custom-modes, --commands);
  kriya doctor --features shows each one. A --no-<switch> of yours still wins.

--toolchain, --long-jobs (beta; on in Standalone, off signed in): the agent is
  told which tools of this project's domains are installed; a long command's
  output comes back as status, metrics, errors and the last lines.

--modes3 (beta, off; needs --work-modes): nine Kriya modes beside the work
  modes, each checked by code when a turn ends: /design (a plan, no code),
  /review and /security (findings that point at real lines, nothing
  changed), /test (proved with your tests; changes outside test files are
  listed), /refactor (your check passes before and after; no test weakened),
  /migrate, /frontend, /ship (a draft PR only after G-RELEASE passes) and
  /learn. --work <mode> takes them too. --verify-at-end gives the six work
  modes the same end-of-turn check.

--kriya-presets (beta, off; Web UI): Kriya Standard (the standard tools,
  Kriya's persona) becomes the default preset for new sessions, listed
  before the other presets, which stay; your own saved default still wins.
  Kriya Turbo (many reads in one program) is offered only in Standalone,
  for a local model that passed: kriya presets qualify <model> --local-model

--custom-modes (beta, off; needs --modes3): your own modes from
  .kriya/modes/<id>.md and ~/.kriya/modes, each built from a Kriya mode
  and only narrower (more hidden tools, stricter checks). kriya modes lists
  them and anything refused; kriya modes add docs starts from a template.
--commands (beta, off): your slash commands from .kriya/commands/<name>.md
  ($ARGUMENTS, $1…$9, optional mode:). kriya commands lists them;
  kriya commands import --from .claude/commands shows, then --yes copies.
  kriya agents [import --from .claude/agents [--yes]]  named agents (--agents).
  kriya governor [set rpm=54 remote=4 maxSessions=3]   the request pace (--governor).
  kriya mission                                        recent sessions (--mission).
  kriya diagnostics [use|off]                          this project's checkers after edits (--diagnostics).
  kriya automations [add|remove|queue|show|apply|discard|tick]  scheduled runs, Read only or Ask (--automations).
  kriya memory [confirm|forget|export|import|draft]    this computer's memory, you confirm (--local-memory).
  kriya hooks [trust|untrust|import --from <file>]     your commands at lifecycle events, trusted by hash (--hooks).
  kriya plugins [add <folder>|remove <name>]           Claude Code plugin folders: skills, commands, agents (--cc-compat).

Run it in a folder you can afford to change; see SAFETY.md.`

const ACP_HELP = `kriya acp: the Kriya Harness agent for editors that speak the Agent Client
Protocol (ACP v1). The editor starts it and talks over stdin/stdout; stdout
carries only protocol frames, messages go to stderr. It's the same agent as
\`kriya\`: Kriya's models, skills and memory tools, phone approvals and the
mirror, with the same permission defaults. Sign in first with kriya login.

In your editor's agent settings, use the command:  kriya acp
To work in one work mode in every session of that editor (ACP has no mode
picker here):  kriya acp --work <mode>   (signed in, a Kriya mode such as review also needs KRIYA_MODES3=on)`

const NOTICE = `Kriya Harness is a beta built on DeepSeek Harness, a developer preview that
hasn't had a security audit. The agent can read and change files and run
commands on this machine, starting in the folder you open it in. Use a
folder you can afford to lose, keep backups, and read SAFETY.md.
`

const SERVE_NOTICE = `kriya serve lets your Kriya agents' cloud tasks run commands and change
files on this machine, as you, with your network: there is no sandbox. They
work only in new subfolders of the folder you serve, but a command can reach
anything you can. Serve a folder on a machine you can afford to change, and
stop with Ctrl-C when you're done.
`

const say = (line) => process.stdout.write(`${line}\n`)

// Harness 3.0 (Wave E): what only the person does (trusting hooks, confirming memory, applying an automation,
// adding a plugin) is refused from inside a Kriya session's shell, as `kriya mcp` refuses trust and keys there.
// The folder sandbox already keeps the agent's writes out of ~/.kriya in Ask and Auto; this is the second layer
function personOnly(what) {
  if (process.env.KRIYA_AGENT_SHELL !== "1") return
  const error = new Error(`From inside a Kriya session, ${what} is yours alone: run it in your own terminal, or use its page in Kriya Harness.`)
  error.personOnly = true
  throw error
}

function firstRunNotice() {
  ensureHome()
  const marker = join(kriyaHome(), ".notice-shown")
  if (existsSync(marker)) return
  process.stderr.write(`${NOTICE}\n`)
  writeFileSync(marker, `${new Date().toISOString()}\n`)
}

// The workspace of the last handoff from this machine, for a bare `kriya pull`
const lastWorkspace = () => join(kriyaHome(), "last-workspace")

function option(args, name) {
  const at = args.indexOf(name)
  if (at === -1) return undefined
  const value = args[at + 1]
  args.splice(at, 2)
  return value
}

/** Takes a bare flag out of `args`; true when it was there */
function flag(args, name) {
  const at = args.indexOf(name)
  if (at !== -1) args.splice(at, 1)
  return at !== -1
}

// --workforce: every Harness 2.0 switch on, as the person's own choice; a --no-<name>
// or KRIYA_<NAME>=off of theirs still wins
function workforceArg(args, env = process.env) {
  if (!flag(args, "--workforce")) return
  for (const [name, variable] of SWITCHES) if (WORKFORCE_SWITCHES.includes(name) && env[variable] === undefined) env[variable] = "on"
}

// --harness3: every Harness 3.0 switch on (src/modes.js HARNESS3_SWITCHES), as the person's own
// choice; a --no-<name> or KRIYA_<NAME>=off of theirs still wins
function harness3Arg(args, env = process.env) {
  if (!flag(args, "--harness3")) return
  for (const [name, variable] of SWITCHES) if (HARNESS3_SWITCHES.includes(name) && env[variable] === undefined) env[variable] = "on"
}

// The loop, budget and kept-request switches (src/modes.js switchEnv), --workforce,
// and --local-model [url] / --local-model-name <name> (S-1, src/local-model.js)
// --work <mode>: the work mode when the person names none in the app (src/work.js); naming one turns work modes on
function workArg(args, standalone, env = process.env) {
  // A Kriya mode (Harness 3.0) is a work mode too, with --modes3 or KRIYA_MODES3=on (read before switchEnv takes
  // the flag), and in Standalone, which turns them on by itself (STANDALONE_SWITCHES) unless --no-modes3
  const modes3 = args.includes("--modes3") || (standalone && !args.includes("--no-modes3"))
  const value = parseWork(option(args, "--work"), { ...env, KRIYA_WORK_MODES: "on", KRIYA_MODES3: env.KRIYA_MODES3 ?? (modes3 ? "on" : undefined) })
  if (value === undefined) return
  env.KRIYA_WORK = value
  env.KRIYA_WORK_MODES ??= "on"
}

const useLoop = (args, standalone = args.includes("--standalone") || !readDevice()) => (workforceArg(args), harness3Arg(args), workArg(args, standalone), switchEnv(args), editDefault(), localModelArgs(args))


/** One line from the terminal without echoing it, or the first line of a pipe. Never an argument. */
function readSecret(prompt) {
  return new Promise((done) => {
    const input = process.stdin
    if (!input.isTTY) {
      let text = ""
      input.setEncoding("utf8")
      input.on("data", (d) => (text += d))
      input.on("end", () => done(text.split(/\r?\n/)[0] ?? ""))
      return
    }
    process.stdout.write(prompt)
    let value = ""
    input.setRawMode(true)
    input.setEncoding("utf8")
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          input.setRawMode(false)
          input.removeListener("data", onData)
          input.pause()
          process.stdout.write("\n")
          return done(value)
        }
        if (ch === "\u0003") {
          input.setRawMode(false)
          process.stdout.write("\n")
          process.exit(130)
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1)
        else value += ch
      }
    }
    input.on("data", onData)
    input.resume()
  })
}

function signedIn() {
  const device = readDevice()
  if (!device) {
    say("This needs a Kriya account: run `kriya login`. (kriya, kriya run and kriya acp work without one, in Standalone Mode.)")
    process.exit(1)
  }
  return device
}

// The commands that show or manage a feature, as the app would have it: a switch before the command
// (kriya --mcp-oauth mcp catalog), the person's saved choice, and signed out, Standalone's own defaults
const MANAGE = new Set(["mcp", "hooks", "memory", "automations", "commands", "agents", "modes", "governor", "mission", "diagnostics"])
function manageEnv(argv, env = process.env) {
  const at = argv.findIndex((a) => !a.startsWith("--"))
  if (!MANAGE.has(argv[at])) return argv
  const flags = argv.slice(0, at)
  // A variable in the person's shell counts as their choice, an empty one too
  const unset = new Set(SWITCHES.filter(([, name]) => env[name] === undefined).map(([flag]) => flag))
  switchEnv(flags, env)
  if (!readDevice()) {
    env.KRIYA_STANDALONE ??= "on"
    applyWorkforce(env, true, STANDALONE_SWITCHES.filter((flag) => unset.has(flag)))
  }
  // An option that is no switch stays in front, and is refused as before
  return [...flags, ...argv.slice(at)]
}

async function main(given) {
  const [command, ...args] = manageEnv(given)
  if (command === "--version" || command === "-v") {
    say(`kriya ${CLIENT_VERSION} (Kriya Harness beta, built on DeepSeek Harness ${DSH_VERSION})`)
    return 0
  }
  if (command === "--help" || command === "-h" || command === "help") {
    say(HELP)
    return 0
  }
  if (!nodeOk()) {
    say(`Kriya Harness needs Node 24.9 or later; this is ${process.versions.node}.`)
    return 1
  }
  firstRunNotice()

  switch (command) {
    case "login": {
      const given = option(args, "--url") ?? process.env.KRIYA_URL ?? readDevice()?.url
      if (!given) {
        say("Which Kriya? Run `kriya login --url https://<your Kriya address>`.")
        return 1
      }
      const browser = !args.includes("--no-browser")
      await login(kriyaUrl(given), { browser })
      return 0
    }
    case "logout": {
      const device = readDevice()
      if (!device) {
        say("Not signed in.")
        return 0
      }
      try {
        await revokeDevice(device.url, device.token)
      } catch (error) {
        // Signed out here either way; the person can revoke it in Account → Devices
        if (!(error instanceof KriyaError) || error.status !== 401)
          say(`Couldn't tell Kriya (${error.message}); revoke this device in Account → Devices.`)
      }
      deleteDevice()
      say("Signed out.")
      return 0
    }
    case "modes": {
      // Harness 3.0 HX5 (MODES §6): the built-in modes, yours, and what was refused and why
      const { loadCustomModes } = await import("../src/custom-modes.js")
      const { RESERVED_COMMANDS } = await import("../src/commands.js")
      const { NEW_MODES, WORK_MODES } = await import("../src/work.js")
      const { mkdirSync, copyFileSync } = await import("node:fs")
      const { fileURLToPath } = await import("node:url")
      const templates = join(fileURLToPath(new URL("..", import.meta.url)), "kriya-modes")
      if (args[0] === "add") {
        const id = args[1]
        if (!id || !existsSync(join(templates, `${id}.md`))) {
          process.stderr.write("kriya modes add: one of docs, incident, data, performance.\n")
          return 2
        }
        const dir = join(projectRoot(process.cwd()), ".kriya", "modes")
        if (existsSync(join(dir, `${id}.md`))) {
          process.stderr.write(`kriya modes add: .kriya/modes/${id}.md exists; edit it there.\n`)
          return 1
        }
        mkdirSync(dir, { recursive: true })
        copyFileSync(join(templates, `${id}.md`), join(dir, `${id}.md`))
        console.log(`Added .kriya/modes/${id}.md. It's read when a session starts, with --custom-modes (and --modes3).`)
        return 0
      }
      const builtIn = (name) => WORK_MODES[name] ?? NEW_MODES[name]
      const { modes, refused, shadowed } = loadCustomModes(process.cwd(), builtIn, { reserved: RESERVED_COMMANDS })
      console.log(`Work modes: ${Object.keys(WORK_MODES).join(", ")}. Kriya modes (--modes3): ${Object.keys(NEW_MODES).join(", ")}.`)
      console.log(`Yours (${process.env.KRIYA_CUSTOM_MODES === "on" ? "on" : "off; turn on with --custom-modes"}):`)
      for (const [id, m] of Object.entries(modes)) console.log(`  ${id.padEnd(14)} ${m.what} (based on ${m.base}; ${m.scope})`)
      if (!Object.keys(modes).length) console.log("  none: kriya modes add docs (or incident, data, performance), or write .kriya/modes/<id>.md")
      for (const r of refused) console.log(`  refused ${r.file}: ${r.reason}`)
      for (const s of shadowed) console.log(`  shadowed ${s.file} (by ${s.by})`)
      return refused.length ? 1 : 0
    }
    case "commands": {
      // Harness 3.0 HX5 (MODES §8): your slash commands, and import from Claude Code's
      const { loadCommands, planImport } = await import("../src/commands.js")
      if (args[0] === "import") {
        const from = option(args, "--from") ?? ".claude/commands"
        if (!existsSync(from)) {
          process.stderr.write(`kriya commands import: no folder ${from}.\n`)
          return 1
        }
        const { mkdirSync } = await import("node:fs")
        const to = join(projectRoot(process.cwd()), ".kriya", "commands")
        const plan = planImport(from, to)
        const write = args.includes("--yes")
        for (const p of plan) {
          console.log(`\n/${p.name}  ${p.from} → ${p.to}${p.problem ? `  (skipped: ${p.problem})` : p.exists ? "  (skipped: already there)" : ""}`)
          if (p.dropped.length) console.log(`  dropped (Kriya doesn't support): ${p.dropped.join(", ")}`)
          console.log(p.text.split("\n").slice(0, 6).map((l) => `  | ${l}`).join("\n"))
          if (write && !p.problem && !p.exists) {
            mkdirSync(to, { recursive: true })
            writeFileSync(p.to, p.text)
          }
        }
        console.log(write ? `\nImported ${plan.filter((p) => !p.problem && !p.exists).length} of ${plan.length}.` : `\nNothing written: run again with --yes to import these ${plan.filter((p) => !p.problem && !p.exists).length}.`)
        return 0
      }
      const { commands, skipped } = loadCommands(process.cwd())
      console.log(`Your commands (${process.env.KRIYA_COMMANDS === "on" ? "on" : "off; turn on with --commands"}):`)
      for (const c of commands) console.log(`  /${c.name.padEnd(16)} ${c.description}${c.mode ? ` [${c.mode}]` : ""} (${c.scope})`)
      if (!commands.length) console.log("  none: write .kriya/commands/<name>.md, or kriya commands import --from .claude/commands")
      for (const s of skipped) console.log(`  skipped /${s.name}: ${s.reason} (${s.file})`)
      return 0
    }
    case "agents": {
      // Harness 3.0 HX7 (AGENTS §3): the named agents, and import from Claude Code's (shown first; --yes copies)
      const { loadAgents, planAgentImport } = await import("../src/agents.js")
      const root = projectRoot(process.cwd())
      if (args[0] === "import") {
        const from = option(args, "--from") ?? ".claude/agents"
        if (!existsSync(from)) {
          process.stderr.write(`kriya agents import: no folder ${from}.\n`)
          return 1
        }
        const { mkdirSync } = await import("node:fs")
        const to = join(root, ".kriya", "agents")
        const plan = planAgentImport(from, to)
        const write = args.includes("--yes")
        for (const p of plan) {
          console.log(`\n@${p.name}  ${p.from}${p.to ? ` → ${p.to}` : ""}${p.problem ? `  (refused: ${p.problem})` : p.exists ? "  (skipped: already there)" : ""}`)
          if (p.def) console.log(`  tools: ${p.def.tools.join(", ") || "none"}; model: ${p.def.model}${p.def.isolation ? `; isolation: ${p.def.isolation}` : ""}`)
          if (p.dropped.length) console.log(`  dropped (Kriya doesn't support): ${p.dropped.join(", ")}`)
          console.log(p.text.split("\n").slice(0, 8).map((l) => `  | ${l}`).join("\n"))
          if (write && !p.problem && !p.exists) {
            mkdirSync(to, { recursive: true })
            writeFileSync(p.to, p.text)
          }
        }
        const ok = plan.filter((p) => !p.problem && !p.exists).length
        console.log(write ? `\nImported ${ok} of ${plan.length}.` : `\nNothing written: run again with --yes to import these ${ok}.`)
        return 0
      }
      const { agents, skipped } = loadAgents(root)
      console.log(`Named agents (${process.env.KRIYA_AGENTS === "on" ? "on" : "off; turn on with --agents"}):`)
      for (const a of agents.values()) console.log(`  @${a.name.padEnd(14)} ${a.description} [${a.tools.join(", ")}] (${a.builtIn ? "built-in" : a.scope})${a.dropped?.length ? ` dropped: ${a.dropped.join(", ")}` : ""}`)
      for (const s of skipped) console.log(`  refused ${s.file}: ${s.reason}`)
      return skipped.length ? 1 : 0
    }
    case "governor": {
      // Harness 3.0 HX9 (AGENTS §6.1): the pace a running host keeps, and the person's settings
      const { governorSettings, governorStateFile, saveGovernorSettings, START_RPM } = await import("../src/governor.js")
      if (args[0] === "set") {
        const patch = {}
        for (const pair of args.slice(1)) {
          const [k, v] = pair.split("=")
          patch[k] = v === "true" ? true : v === "false" ? false : Number(v)
        }
        try {
          console.log(JSON.stringify(saveGovernorSettings(patch)))
          return 0
        } catch (error) {
          process.stderr.write(`kriya governor set: ${error.message}\n`)
          return 1
        }
      }
      const s = governorSettings()
      console.log(`Governor (${process.env.KRIYA_GOVERNOR === "on" ? "on" : "off; turn on with --governor"}): starts at ${s.rpm} requests a minute (default ${START_RPM}), ${s.remote} remote at once, 1 per local model server; Mission runs ${s.maxSessions} at once.`)
      let state = null
      try {
        state = JSON.parse(readFileSync(governorStateFile(), "utf8"))
      } catch {}
      if (state && Date.now() - state.at < 30_000) console.log(`Running host (pid ${state.pid}): pacing ${state.rpm} req/min of ${state.ceiling}; ${state.inFlight} in flight; ${state.lastMinute} in the last minute; queued ${JSON.stringify(state.queued)}; 429s seen ${state.limited}; bypassed ${state.bypassed}.`)
      else console.log("No running host with the governor right now.")
      return 0
    }
    case "mission": {
      // Harness 3.0 HX9 (AGENTS §6): a read-only list of the sessions the running hosts report (no content)
      const { governorSettings } = await import("../src/governor.js")
      const { readdirSync } = await import("node:fs")
      const s = governorSettings()
      const runs = join(kriyaHome(), "runs")
      let rows = []
      try {
        for (const project of readdirSync(runs))
          for (const file of readdirSync(join(runs, project))) {
            const { statSync } = await import("node:fs")
            const st = statSync(join(runs, project, file))
            rows.push({ project, session: file.replace(/\.jsonl$/, ""), mtime: st.mtimeMs })
          }
      } catch {}
      rows = rows.sort((a, b) => b.mtime - a.mtime).slice(0, 20)
      console.log(`Mission (${process.env.KRIYA_MISSION === "on" ? "on" : "off; turn on with --mission --governor"}): runs ${s.maxSessions} at once. The live board is the Mission page in the app.`)
      if (!rows.length) console.log("  No recorded sessions (they're listed from run records: --run-record).")
      for (const r of rows) console.log(`  ${new Date(r.mtime).toISOString().slice(0, 16).replace("T", " ")}  project ${r.project}  session ${r.session}`)
      return 0
    }
    case "diagnostics": {
      // Harness 3.0 HX12 (PERFORMANCE_ENGINE §6): the person confirms which of the project's own checkers
      // run after edits, as `kriya verify use` confirms the check. Nothing is installed or run here
      const { confirmChecker, diagnosticsState, detectCheckers } = await import("../src/diagnostics.js")
      const sub = args[0]
      if (sub !== undefined && sub !== "use" && sub !== "off") {
        process.stderr.write("kriya diagnostics: say use, off, or nothing to list.\n")
        return 1
      }
      if (sub === "use") {
        const ids = detectCheckers(process.cwd()).map((c) => c.id)
        if (!ids.length) {
          process.stderr.write("kriya diagnostics: this project has no checker installed (tsc, ESLint, pyright or mypy, go vet, cargo check). Kriya never installs one.\n")
          return 1
        }
        confirmChecker(process.cwd(), ids)
      } else if (sub === "off") confirmChecker(process.cwd(), [])
      const state = diagnosticsState(process.cwd())
      console.log(`Diagnostics (${process.env.KRIYA_DIAGNOSTICS === "on" ? "on" : "off; turn on with --diagnostics"}):`)
      if (!state.detected.length) console.log("  No checker installed in this project.")
      for (const c of state.detected) console.log(`  ${c.label}: ${state.confirmed.includes(c.id) ? "confirmed, runs after edits" : "not confirmed (kriya diagnostics use)"}`)
      return 0
    }
    case "memory": {
      // Harness 3.0 HX13 (HXD-11, LEARNING_AND_MEMORY §1): this computer's memory (Standalone). Only the
      // person confirms; untrusted notes one by one with --untrusted. Also `draft` (skill drafts, §4)
      const m = await import("../src/memory-local.js")
      const untrusted = flag(args, "--untrusted")
      const [sub, target] = args
      const cwd = process.cwd()
      try {
        if (["confirm", "forget", "import"].includes(sub)) personOnly(`kriya memory ${sub}`)
        if (sub === "confirm" && target === "all") return say(`Confirmed ${m.confirmAll(cwd).length} trusted notes; notes saved after outside content stay for one-by-one review.`), 0
        if (sub === "confirm") return say(`Confirmed: ${m.confirmMemory(cwd, target, { untrusted }).content}`), 0
        if (sub === "forget") return say(`Forgotten: ${m.forgetMemory(cwd, target).content}`), 0
        if (sub === "export") return process.stdout.write(`${JSON.stringify(m.exportMemory(cwd), null, 2)}\n`), 0
        if (sub === "import") {
          const value = JSON.parse(readFileSync(target, "utf8"))
          for (const note of Array.isArray(value?.notes) ? value.notes : []) say(`  ${String(note?.content ?? "").slice(0, 120)}`)
          const { saved, refused } = m.importMemory(cwd, value)
          say(`Saved ${saved} notes, unconfirmed (marked as from a file). ${refused.length ? `Refused ${refused.length}: ${refused.map((r) => r.reason).join("; ")}` : ""}`.trim())
          return 0
        }
        if (sub === "draft") {
          const { latestSession } = await import("../src/receipts.js")
          const { draftFromProgress, saveDraft } = await import("../src/skill-drafts.js")
          const session = option(args, "--session") ?? latestSession(projectRoot(cwd))
          if (!session) throw new m.MemoryError("No session in this project yet.")
          const { readProgress } = await import("../src/verify.js")
          const name = args.filter((a) => !a.startsWith("--"))[1]
          return say(`Drafted ${saveDraft(name, draftFromProgress(readProgress(projectRoot(cwd), session), { name }))}; approve it on the Memory page.`), 0
        }
        if (sub !== undefined && sub !== "list") throw new m.MemoryError("kriya memory [list | confirm <n>|all [--untrusted] | forget <n> | export | import <file> | draft <name> [--session <id>]]")
        const notes = m.listMemory(cwd)
        say(`Memory for ${projectRoot(cwd)} (${process.env.KRIYA_LOCAL_MEMORY === "on" ? "on" : "off; turn on with --local-memory"}, Standalone only):`)
        if (!notes.length) say("  No notes yet.")
        for (const n of notes) say(`  ${String(n.n).padStart(3)}. ${n.confirmed ? "confirmed  " : "unconfirmed"} ${n.scope === "personal" ? "(personal) " : ""}${n.untrusted ? "(after outside content) " : ""}${n.content}`)
        return 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof m.MemoryError) && !(error instanceof SyntaxError) && !/Draft|ENOENT/.test(error.constructor?.name + error.code)) throw error
        process.stderr.write(`kriya memory: ${error.message}\n`)
        return 1
      }
    }
    case "hooks": {
      // Harness 3.0 HX14 (HXD-12, CONNECTIVITY §1): the person's hooks files and their trust. Trusting shows
      // every command first; import copies a Claude Code settings file's hooks after showing them (--yes)
      const hk = await import("../src/hooks.js")
      const tr = await import("../src/trust.js")
      const [sub] = args
      const root = projectRoot(process.cwd())
      const personal = flag(args, "--personal")
      const file = personal ? hk.personalHooksFile() : hk.projectHooksFile(root)
      // Harness 3.1 hooks-v2: the four more events and prompt hooks are read (and shown) only with it on
      const v2 = process.env.KRIYA_HOOKS_V2 === "on" || flag(args, "--hooks-v2")
      const show = (parsed) => {
        for (const c of hk.commandsOf(parsed)) say(`  ${c.event.padEnd(17)} ${c.matcher.padEnd(12)} ${String(c.timeout).padStart(3)}s  ${c.type === "prompt" ? `prompt hook (${c.model}-tier model call, no tools, can only block): ${c.prompt}` : c.command}`)
        if (parsed.unsupported.length) say(`  not supported, never run: ${parsed.unsupported.join(", ")}`)
      }
      try {
        if (["import", "trust", "untrust"].includes(sub)) personOnly(`kriya hooks ${sub}`)
        if (sub === "import") {
          const from = option(args, "--from") ?? join(root, ".claude", "settings.json")
          const yes = flag(args, "--yes")
          const { text, parsed } = hk.importFrom(readFileSync(from, "utf8"), { v2 })
          say(`Hooks in ${from}:`)
          show(parsed)
          if (!yes) return say(`\nNothing written: run again with --yes to copy these to ${file} (untrusted until kriya hooks trust).`), 0
          if (existsSync(file)) throw new hk.HooksError(`${file} exists; merge by hand, then kriya hooks trust.`)
          const { mkdirSync } = await import("node:fs")
          mkdirSync(join(file, ".."), { recursive: true })
          writeFileSync(file, text)
          return say(`Copied to ${file}. They run only after you trust them: kriya hooks trust${personal ? " --personal" : ""}.`), 0
        }
        if (sub === "trust" || sub === "untrust") {
          const target = option(args, "--file") ?? file
          if (!existsSync(target)) throw new hk.HooksError(`There's no ${target}.`)
          if (sub === "untrust") return (tr.untrust(target), say(`Stopped: ${target} won't run.`), 0)
          const parsed = hk.parseHooks(readFileSync(target, "utf8"), { v2 })
          say(`${target} runs these commands, in your session's sandbox:`)
          show(parsed)
          if (!flag(args, "--yes")) return say("\nNot trusted yet: read them, then run again with --yes. Any later change stops them until you trust again."), 0
          return say(`Trusted (sha256 ${tr.trust(target).slice(0, 12)}…). Any change to the file stops them again.`), 0
        }
        if (sub !== undefined && sub !== "list") throw new hk.HooksError("kriya hooks [list | trust [--personal | --file <path>] [--yes] | untrust | import --from .claude/settings.json [--personal] [--yes]]")
        say(`Hooks (${process.env.KRIYA_HOOKS === "on" ? "on" : "off; turn on with --hooks"}):`)
        const all = hk.loadHooks(root, undefined, { v2 })
        if (!all.length) say("  No hooks file (.kriya/hooks.json, ~/.kriya/hooks.json).")
        for (const f of all) {
          say(`  ${f.file} (${f.scope}): ${f.error ? `refused: ${f.error}` : f.trusted ? "trusted, runs" : "changed or never trusted: kriya hooks trust"}`)
          if (f.parsed) show(f.parsed)
        }
        return 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof hk.HooksError) && error.code !== "ENOENT") throw error
        process.stderr.write(`kriya hooks: ${error.message}\n`)
        return 1
      }
    }
    case "plugins": {
      // Harness 3.0 HX14 (CONNECTIVITY §3): Claude Code plugin folders the person cloned; nothing downloaded or run
      const pc = await import("../src/plugins-compat.js")
      const [sub, target] = args
      try {
        if (sub === "add" || sub === "remove") personOnly(`kriya plugins ${sub}`)
        if (sub === "add") {
          const plan = pc.planPlugin(target)
          say(`${plan.name} from ${plan.folder}:`)
          say(`  skills: ${plan.skills.join(", ") || "none"}`)
          say(`  commands: ${plan.commands.map((c) => `/${c.name}`).join(", ") || "none"}`)
          say(`  agents: ${plan.agents.map((a) => `@${a.name}`).join(", ") || "none"}`)
          say(`  hooks: ${plan.hooks ? "yes (copied untrusted; kriya hooks trust --file … to run them)" : "none"}`)
          say(`  MCP servers: ${plan.mcp.map((m) => m.id).join(", ") || "none"} (added with trust "ask")`)
          for (const k of plan.skipped) say(`  skipped ${k.part}: ${k.reason}`)
          if (plan.unsupported.length) say(`  not supported: ${plan.unsupported.join(", ")}`)
          if (!flag(args, "--yes")) return say("\nNothing written: run again with --yes to add these."), 0
          const done = pc.addPlugin(target)
          return say(`Added ${done.name}.${done.hooks ? ` Its hooks are in ${done.hooks}, untrusted.` : ""}`), 0
        }
        if (sub === "remove") return say(`Removed ${pc.removePlugin(target).name} and every part it added.`), 0
        if (sub !== undefined && sub !== "list") throw new pc.PluginsError("kriya plugins [list | add <folder> [--yes] | remove <name>]")
        const list = pc.listPlugins()
        say(`Claude Code plugins (${list.length}):`)
        for (const p of list) say(`  ${p.name.padEnd(16)} ${p.commands.length} commands, ${p.agents.length} agents, ${p.skills.length} skills, ${p.mcp.length} MCP servers${p.hooks ? ", hooks" : ""}  (${p.folder})`)
        const used = pc.instructionsFile(projectRoot(process.cwd()))
        say(`This project's instructions file: ${used ?? "none (AGENTS.md or CLAUDE.md)"}.`)
        return 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof pc.PluginsError) && error.code !== "ENOENT") throw error
        process.stderr.write(`kriya plugins: ${error.message}\n`)
        return 1
      }
    }
    case "automations": {
      // Harness 3.0 HX10 (AGENTS §7, HXD-09): the person's automations and the review queue. Read only or
      // Ask only; apply makes a new branch kriya/auto-<id>; nothing is pushed. `tick` runs what's due once
      const au = await import("../src/automations.js")
      const [sub, target] = args
      try {
        if (["add", "remove", "pause", "resume", "apply", "discard", "tick"].includes(sub)) personOnly(`kriya automations ${sub}`)
        if (sub === "add") {
          const daily = option(args, "--daily")
          const weekly = option(args, "--weekly")
          const mode = option(args, "--mode") ?? "read"
          const budget = option(args, "--budget")
          const name = option(args, "--name")
          const project = option(args, "--project") ?? process.cwd()
          const prompt = args.slice(1).filter((a) => !a.startsWith("--")).join(" ")
          const schedule = daily ? `daily ${daily}` : weekly ? `weekly ${weekly}` : undefined
          const def = au.addAutomation({ project: projectRoot(project), schedule, mode, prompt, ...(name && { name }), ...(budget !== undefined && { budget: Number(budget) }) })
          say(`Added ${def.id}: ${def.schedule}, ${def.mode === "read" ? "Read only" : "Ask"}, up to ${def.budget} min; next ${au.nextOccurrence(def.schedule).toLocaleString()}.`)
          return 0
        }
        if (sub === "remove") return (au.removeAutomation(target), say(`Removed ${target}.`), 0)
        if (sub === "pause" || sub === "resume") return (au.pauseAutomation(target, sub === "pause"), say(sub === "pause" ? `Paused ${target}; it won't run until you resume it.` : `Resumed ${target}; its next time counts, not the ones it missed.`), 0)
        if (sub === "show") {
          const e = au.showEntry(target)
          say(`${e.name} · ${e.verdict} · ${e.status} · ${e.minutes} min\n${e.report}\n\n${e.patch || "(no change)"}`)
          return 0
        }
        if (sub === "apply") return say(`Applied to the new branch ${await au.applyEntry(target)}. Nothing was pushed; review it with git log kriya/auto-${target}.`), 0
        if (sub === "discard") return (au.discardEntry(target), say(`Discarded ${target}.`), 0)
        if (sub === "tick") {
          const made = await au.tick({ onEntry: (e) => say(`Ran ${e.automation}: ${e.verdict}; queue entry ${e.id} (${e.status}).`) })
          const blocked = au.automationsBlocked()
          if (!made.length) say(blocked ? `Nothing ran: ${blocked}.` : "Nothing was due.")
          return 0
        }
        if (sub !== undefined && sub !== "queue" && sub !== "list") throw new au.AutomationError("kriya automations [list | queue | add --daily HH:MM | --weekly <day> HH:MM [--mode read|ask] [--budget <min>] [--project <dir>] <prompt> | pause <id> | resume <id> | remove <id> | show <entry> | apply <entry> | discard <entry> | tick]")
        const { automations, refused, queue, running } = au.overview()
        const blocked = au.automationsBlocked()
        say(`Automations (${blocked ? `not running: ${blocked}` : "on"}):`)
        if (sub !== "queue") {
          if (!automations.length) say("  None. Add one with kriya automations add --daily 09:00 \"Review yesterday's changes\".")
          for (const a of automations) say(`  ${a.id.padEnd(10)} ${a.schedule.padEnd(18)} ${a.mode === "read" ? "Read only" : "Ask      "} ${running.some((r) => r.id === a.id) ? "running now          " : a.paused ? "paused               " : `next ${a.next.slice(0, 16).replace("T", " ")}`}  ${a.name}`)
          for (const r of refused) say(`  refused ${r.id}: ${r.reason}`)
        }
        say(`Review queue (${queue.filter((e) => e.status === "review").length} waiting):`)
        for (const e of queue.slice(0, 20)) say(`  ${e.id.padEnd(20)} ${e.verdict.padEnd(16)} ${e.status.padEnd(16)} ${e.files.length} files  ${e.name}`)
        return refused.length ? 1 : 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof au.AutomationError)) throw error
        process.stderr.write(`kriya automations: ${error.message}\n`)
        return 1
      }
    }
    case "presets": {
      // Harness 3.0 HX4 (MODES §5): Kriya's presets, the qualified list, and `qualify <model>`
      const { presetsStatus } = await import("../src/presets.js")
      const [action, model] = args
      if (action === "qualify") return presetsQualify(model, args.slice(2))
      if (action !== undefined) {
        process.stderr.write("kriya presets: use `kriya presets` or `kriya presets qualify <model>`.\n")
        return 2
      }
      console.log(presetsStatus())
      return 0
    }
    case "doctor":
      if (args.includes("--gates")) {
        const { doctorGates } = await import("../src/doctor.js")
        return (await doctorGates()) ? 0 : 1
      }
      if (args.includes("--tools")) {
        const { doctorTools } = await import("../src/doctor.js")
        await doctorTools({ all: true })
        return 0
      }
      if (args.includes("--features")) {
        const { doctorFeatures } = await import("../src/doctor.js")
        // HX18: only the launcher sets KRIYA_STANDALONE; here, no device (signed out) is Standalone too
        const env = !readDevice() && process.env.KRIYA_STANDALONE === undefined ? { ...process.env, KRIYA_STANDALONE: "on" } : process.env
        return doctorFeatures({ env }) ? 0 : 1
      }
      return (await doctor()) ? 0 : 1
    case "release": {
      const [action, ...rest] = args
      if (action === "use") {
        try {
          const entry = useRelease(process.cwd(), {
            build: option(rest, "--build"),
            app: option(rest, "--app"),
            out: option(rest, "--out"),
            routes: option(rest, "--routes"),
            budgetKb: option(rest, "--budget-kb"),
            domain: option(rest, "--domain"),
            headers: option(rest, "--headers"),
            marker: option(rest, "--marker"),
          })
          say(`Release confirmed: build \`${entry.build}\`${entry.app ? `, production server ${entry.app}` : " (no production server yet: start it and add --app http://localhost:<port>)"}.`)
          return 0
        } catch (error) {
          if (error instanceof ReleaseError) {
            say(error.message)
            return 1
          }
          throw error
        }
      }
      if (action !== undefined) {
        say(`Unknown release command ${action}.\n\n${HELP}`)
        return 1
      }
      const release = readRelease(process.cwd())
      say(release ? JSON.stringify(release, null, 2) : 'No release confirmed: kriya release use --build "<command>" --app http://localhost:<port> sets one.')
      return 0
    }
    case "report": {
      const { file } = await makeReport(projectRoot(process.cwd()))
      say(`Wrote ${file}. It holds versions, the gates' matrix and self-tests, and this project's receipts: no file contents, prompts, commands' secrets or query strings. Attach it yourself if you report a bug.`)
      return 0
    }
    // Track E: nothing under src/edit/ loads unless the switch is on
    case "edit": {
      useLoop(args)
      if (process.env.KRIYA_EDIT !== "on") {
        say(
          editSupported()
            ? "Editing is off. Run kriya edit --edit to open the Editing Studio, or set KRIYA_EDIT=on."
            : "The Editing Studio runs on macOS on Apple silicon and Windows x64 for now; this computer isn't one. Everything else in Kriya Harness works here."
        )
        return 1
      }
      const { editCommand } = await import("../src/edit/runtime/cli.js")
      return editCommand(args)
    }
    // This month's Kriya Harness spend from Kriya's own ledger (GET /me);
    // --json is one line for scripts, KriyaBench's spend meter among them
    case "usage": {
      const device = signedIn()
      const { harness } = await me(device.url, device.token)
      if (args.includes("--json")) say(JSON.stringify({ usedMicroInr: harness.usedMicroInr, capMicroInr: harness.capMicroInr, unpriced: harness.unpriced }))
      else say(`This month: ₹${(harness.usedMicroInr / 1e6).toFixed(2)} of ₹${(harness.capMicroInr / 1e6).toFixed(2)}${harness.unpriced ? ` (${harness.unpriced} not priced yet)` : ""}.`)
      return 0
    }
    case "receipt": {
      const [action, target] = args
      if (action === "make") {
        const root = projectRoot(process.cwd())
        const session = target ?? latestSession(root)
        if (!session) {
          say("No Kriya session has records in this project yet.")
          return 1
        }
        try {
          const { receipt, files } = makeReceipt(root, session)
          say(`Receipt for session ${session}: ${receipt.verdict}, ${receipt.runs} check run(s), chain ${receipt.chain}.\n${files.json}\n${files.md}`)
          return 0
        } catch (error) {
          if (error instanceof ReceiptError || error instanceof VerifyError) {
            say(error.message)
            return 1
          }
          throw error
        }
      }
      if (action === "verify" && target) {
        let text
        try {
          text = readFileSync(target, "utf8")
        } catch {
          say(`Can't read ${target}.`)
          return 1
        }
        const { ok, problems } = verifyReceipt(text)
        say(ok ? "The receipt matches this computer's records: every run and field checks out." : `The receipt doesn't match:\n${problems.map((p) => `- ${p}`).join("\n")}`)
        return ok ? 0 : 1
      }
      say("kriya receipt make [<session>] | kriya receipt verify <file>")
      return 1
    }
    case "share": {
      const [action] = args
      if (action === "on" || action === "off") {
        setShare(action === "on")
        say(
          action === "on"
            ? "Sharing is on: Kriya gets counts of verified, blocked and unchecked steps per role cartridge version, with your mirrored turns. No text, names or files. kriya share off stops it."
            : "Sharing is off. Counts not yet sent were dropped."
        )
        return 0
      }
      if (action === undefined || action === "status") {
        const { on, changedAt } = shareStatus()
        say(on ? `Sharing is on${changedAt ? ` (since ${changedAt})` : ""}: counts only, sent with mirrored turns.` : "Sharing is off (the default). kriya share on shares counts of step outcomes per role cartridge version.")
        return 0
      }
      say("kriya share takes on, off or status.")
      return 1
    }
    // Your MCP servers (src/my-mcp.js): the same file the Web UI's MCP page writes
    case "mcp": {
      const { acceptTools, addServer, CATALOG, changedTools, keysOf, PRESETS, readServers, removeServer, ServersError, sessionFor, setServerKey, updateServer, withInterpreter } = await import("../src/my-mcp.js")
      const [action, target] = args
      // Inside a Kriya session (the agent's shell, with the person's approval of the command): adding a
      // server is fine, but only the person grants it trust or types its key, in their own terminal or the MCP page
      const agentShell = process.env.KRIYA_AGENT_SHELL === "1"
      const v2 = process.env.KRIYA_MCP_OAUTH === "on"
      const yours = "only you can do that: in your own terminal, or on the MCP page of Kriya Harness"
      try {
        if (agentShell && (action === "key" || (action === "trust" && args[2] === "allow"))) throw new ServersError(`From inside a Kriya session, ${action === "key" ? "a key isn't typed here" : "trust stays ask"}: ${yours}.`)
        if (action === "add") {
          const dash = args.indexOf("--")
          const allow = !agentShell && args.includes("--allow") && (dash === -1 || args.indexOf("--allow") < dash)
          const url = option(args, "--url")
          const oauth = args.includes("--oauth") && (dash === -1 || args.indexOf("--oauth") < dash)
          const known = CATALOG.find((c) => c.id === target && c.server)
          if (known && dash === -1 && !url && !v2) throw new ServersError(`${known.name} is in the catalogue, which needs mcp-oauth: kriya --mcp-oauth mcp add ${target}, or KRIYA_MCP_OAUTH=on.`)
          if ((Object.hasOwn(PRESETS, target ?? "") || known) && dash === -1 && !url) addServer({ preset: target, trust: allow ? "allow" : "ask", ...(oauth && v2 && { oauth: true }) })
          else if (url) addServer({ id: target, transport: "http", url, trust: allow ? "allow" : "ask", ...(oauth && v2 && { oauth: true }) })
          else if (dash !== -1 && args[dash + 1]) addServer({ id: target, transport: "stdio", ...withInterpreter(args[dash + 1], args.slice(dash + 2)), trust: allow ? "allow" : "ask" })
          else throw new ServersError("kriya mcp add playwright | <name> -- <program> [args…] | <name> --url https://…")
          // In a session the agent reads this: name its tools, or a small model drives the server by hand (2026-12-16)
          const named = agentShell ? ` In this session they're tools named mcp__${readServers().find((x) => x.id === target || x.name === target)?.id ?? target}__<tool>: call them directly, never the server by hand.` : ""
          say(`Added ${target}. Its tools join running sessions on their next step, and every new one; check it with kriya mcp.${named}${agentShell && args.includes("--allow") ? ` Its actions ask first: allowing them is the person's (${yours}).` : ""}`)
          const added = readServers().find((x) => x.id === target)
          if (oauth && !v2) say("It was added without its browser sign-in: that needs mcp-oauth. Remove it and add it again with kriya --mcp-oauth, or KRIYA_MCP_OAUTH=on.")
          else if (added?.oauth) say(`Next, sign in${agentShell ? ` (${yours})` : ""}: kriya mcp login ${target}`)
          else if (added && keysOf(added).length) say(`Next, its key${agentShell ? ` (${yours})` : ""}: kriya mcp key ${target}${known?.keys ? ` (create one at ${known.keys})` : ""}`)
          return 0
        }
        if (action === "key") {
          const server = readServers().find((x) => x.id === target)
          if (!server) throw new ServersError("No such server. kriya mcp lists yours.")
          const names = keysOf(server)
          const name = args[2] ?? names[0]
          const own = !server.preset && !server.oauth
          if (!name) throw new ServersError(`${server.name} uses no key.${own ? ` If it needs one, name it: kriya mcp key ${server.id} ${server.transport === "http" ? "token" : "API_KEY"}` : ""}`)
          const value = await readSecret(`${server.name} ${name === "token" ? "token" : name} (hidden; Enter when done): `)
          if (own && value.trim() && !names.includes(name)) updateServer(server.id, { key: name })
          const [status] = setServerKey(server.id, name, value).filter((k) => k.name === name)
          say(status.set ? `Saved: ${name} ends in ${status.last4}. It goes only to ${server.name}.` : `Removed ${name}.`)
          return 0
        }
        // HX15 (mcp-oauth): signing in is the person's, in their own browser; tokens never printed
        if ((action === "login" || action === "logout" || action === "catalog" || action === "accept") && !v2) throw new ServersError(`kriya mcp ${action} needs mcp-oauth: kriya --mcp-oauth, or KRIYA_MCP_OAUTH=on.`)
        if (action === "login" || action === "logout") {
          if (agentShell) throw new ServersError(`From inside a Kriya session, signing in isn't done here: ${yours}.`)
          const server = readServers().find((x) => x.id === target)
          if (!server?.oauth) throw new ServersError("No such OAuth server. Add one with kriya mcp add <name> --url https://… --oauth.")
          const { signIn, signOut } = await import("../src/mcp-oauth.js")
          if (action === "logout") {
            signOut(server.id)
            say(`Signed out of ${server.name}; its tokens are deleted.`)
          } else {
            await signIn(server, { say })
            say(`Signed in to ${server.name}. Its tools join running sessions on their next step.`)
          }
          return 0
        }
        if (action === "catalog") {
          const SIGN_IN = { none: "no sign-in", key: "needs a key you paste", oauth: "signs in through your browser" }
          const found = target ? CATALOG.filter((c) => c.id === target) : CATALOG
          if (!found.length) throw new ServersError(`${target} isn't in the catalogue. kriya mcp catalog lists it.`)
          for (const domain of [...new Set(found.map((c) => c.domain))]) {
            say(`${domain}:`)
            for (const c of found.filter((x) => x.domain === domain)) {
              say(`  ${c.id.padEnd(16)} ${c.about}\n  ${"".padEnd(16)} ${c.add}  (${SIGN_IN[c.signIn]}${c.spends ? `; can spend ${c.spends}, so its actions always ask` : ""})`)
              if (target) say(`  ${"".padEnd(16)} ${c.server?.url ?? [c.server?.command ?? "", ...(c.server?.args ?? [])].join(" ").trim()}\n  ${"".padEnd(16)} checked ${c.checked} against ${c.source}`)
            }
          }
          return 0
        }
        // The person read what changed: the server's tools as they are now become the ones they trust
        if (action === "accept") {
          if (agentShell) throw new ServersError(`From inside a Kriya session, a changed tool isn't accepted here: ${yours}.`)
          const server = readServers().find((x) => x.id === target)
          if (!server) throw new ServersError("No such server. kriya mcp lists yours.")
          const session = sessionFor(server)
          try {
            await session.open()
            const tools = (await session.tools()).filter((t) => !server.exclude.includes(t.name))
            const changed = changedTools(server, tools)
            for (const [name, { why }] of changed) say(`  ${why.padEnd(8)} ${name}: ${String(tools.find((t) => t.name === name)?.description ?? "").replace(/\s+/g, " ").slice(0, 160)}`)
            acceptTools(server.id, tools)
            say(changed.size ? `Accepted ${changed.size} changed tools of ${server.name}.` : `Nothing had changed in ${server.name}.`)
          } catch (error) {
            throw new ServersError(`${server.name} isn't connected: ${String(error?.message ?? error).slice(0, 200)}`)
          } finally {
            session.close()
          }
          return 0
        }
        if (action === "trust") {
          updateServer(target, { trust: args[2] })
          say(`${target}: actions ${args[2] === "allow" ? "run without asking" : "ask you first"}.`)
          return 0
        }
        if (action === "off" || action === "on") {
          updateServer(target, { enabled: action === "on" })
          say(`${target} is ${action}.`)
          return 0
        }
        if (action === "remove") {
          removeServer(target)
          say(`Removed ${target}.`)
          return 0
        }
        // A guessing agent (`show`, `--help`) gets the commands in one reply, not a second guess (2026-12-17)
        const usage = "kriya mcp (list, with each server's tools) | add playwright | add <name> -- <program> [args…] | add <name> --url https://… [--oauth] | login|logout <name> | catalog [<name>] | accept <name> | on|off|remove <name> | trust <name> ask|allow | key <name>"
        if (["help", "--help", "-h"].includes(action)) {
          say(usage)
          return 0
        }
        if (action !== undefined) throw new ServersError(`Unknown mcp command ${action}. ${usage}`)
      } catch (error) {
        if (error instanceof ServersError) {
          say(error.message)
          return 1
        }
        // A sandboxed agent shell can't write Kriya's settings: say how the person lets it, not a stack trace
        if (["EPERM", "EACCES", "EROFS"].includes(error?.code)) {
          say(agentShell ? `Kriya's settings are outside this sandbox. Run the same command again with sandbox_permissions "danger-full-access" and a justification; the person approves it.` : `Can't write Kriya's settings (${error.code}).`)
          return 1
        }
        throw error
      }
      const servers = readServers()
      if (!servers.length) {
        say("No MCP servers yet. kriya mcp add playwright gives the agent a real browser.")
        return 0
      }
      // Each enabled server is started once to show what it offers, then stopped; side by side, so one that's slow
      // or gone doesn't hold up the others, and shown in the file's order
      const { serverHealth, spends } = await import("../src/my-mcp.js")
      const toolSearch = await import("../src/tool-search.js")
      const lineOf = async (s) => {
        if (!s.enabled) return `  ${s.id.padEnd(16)} off`
        const session = sessionFor(s)
        try {
          await session.open()
          const tools = (await session.tools()).filter((t) => !s.exclude.includes(t.name))
          // HX15 health: schema size, and whether tool search would defer this server's tools on its own
          let health = ""
          if (v2) {
            const h = serverHealth(tools, toolSearch)
            const changed = [...changedTools(s, tools).keys()]
            health = ` · ${h.schemaChars} schema characters${h.deferred ? " · deferred by tool search" : ""}${s.oauth ? " · OAuth" : ""}${spends(s) ? ` · can spend ${spends(s)}` : ""}${changed.length ? `\n  ${"".padEnd(16)} ${changed.length} tools changed since you added it, so they ask first: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? " …" : ""} (kriya mcp accept ${s.id})` : ""}`
          }
          return `  ${s.id.padEnd(16)} connected · ${tools.length} tools · actions ${s.trust === "allow" ? "allowed" : "ask first"}${health}`
        } catch (error) {
          return error?.needsKey ? `  ${s.id.padEnd(16)} ${s.oauth ? `needs you to sign in: kriya mcp login ${s.id}` : `waiting for its key: kriya mcp key ${s.id}`}` : `  ${s.id.padEnd(16)} not connected: ${String(error?.message ?? error).slice(0, 200)}`
        } finally {
          session.close()
        }
      }
      for (const line of await Promise.all(servers.map(lineOf))) say(line)
      return 0
    }
    case "skills": {
      const [action, target] = args
      if (action === "link") {
        if (!target) throw new SkillsError("Which folder? kriya skills link <folder> [--only <a,b>]")
        const only = option(args, "--only")?.split(",").filter(Boolean)
        const { linked, kept } = linkSkills(target, only)
        const left = kept.length > 10 ? `${kept.length} names` : kept.join(", ")
        say(`Linked ${linked.length} skill(s) into ${skillsDir()}${kept.length ? `; already there, left alone: ${left}` : ""}.`)
      } else if (action === "unlink") {
        if (!target) throw new SkillsError("Which skill? kriya skills unlink <name>")
        unlinkSkill(target)
        say(`Unlinked ${target}.`)
      } else if (action === "off" || action === "on") {
        if (!target) throw new SkillsError(`Which skill? kriya skills ${action} <name>`)
        const state = action === "on" ? "on" : args.includes("--everywhere") ? "off-everywhere" : "off-here"
        try {
          setSkillSwitch(process.cwd(), target, state)
        } catch (error) {
          if (error instanceof SwitchError) throw new SkillsError(error.message)
          throw error
        }
        say(state === "on" ? `${target} is on.` : `${target} is off ${state === "off-here" ? `in ${projectRoot(process.cwd())}` : "everywhere"}.`)
      } else if (action) {
        say(`Unknown skills command ${action}.\n\n${HELP}`)
        return 1
      }
      const { skills, shadowed, catalogChars, offChars, off, broken, warnings } = await visibleSkills(process.cwd())
      const where = (skill) => SKILL_ROOTS[skill.source] ?? skill.source
      const state = (skill) => (off.has(skill.name) ? ` (off ${off.get(skill.name) === "here" ? "in this project" : "everywhere"})` : "")
      for (const skill of skills) say(`  ${skill.name.padEnd(36)} ${where(skill)}${state(skill)}`)
      for (const skill of shadowed) say(`  ${skill.name.padEnd(36)} ${where(skill)} (hidden by the one above)`)
      for (const name of broken) say(`  ${name.padEnd(36)} broken link: its folder is gone (kriya skills unlink ${name})`)
      for (const warning of warnings) say(`  not loaded: ${warning}`)
      // The agent gets the catalog once per session and resends it with every request
      const offCount = skills.filter((s) => off.has(s.name)).length
      say(
        `${skills.length - offCount} skill(s) on, ${offCount} off; the catalog is about ${Math.round(catalogChars / 4)} tokens on every request` +
          (offChars ? ` (turning skills off saves about ${Math.round(offChars / 4)}).` : ".")
      )
      if (catalogChars > HEAVY_CATALOG) say("That's a lot for every request: kriya skills off <name> for the ones this project doesn't need.")
      say("Your Kriya agent's own skills come on top of these.")
      return 0
    }
    case "verify": {
      const [action, ...rest] = args
      if (action === "use") {
        const suggestions = discoverChecks(process.cwd())
        const pick = rest.join(" ").trim()
        const chosen = /^\d+$/.test(pick) ? suggestions[Number(pick) - 1]?.command : pick
        if (/^\d+$/.test(pick) && !chosen) throw new VerifyError(`There's no check ${pick}; kriya verify lists them.`)
        const { root, command } = confirmCheck(process.cwd(), chosen)
        say(`Confirmed for ${root}: ${command}`)
        say("With the Kriya loop (on by default), the agent's work passes only when this exits 0.")
        return 0
      }
      if (action === "clear") {
        say(clearCheck(process.cwd()) ? "Forgot this project's check; work here is \"not checked\" again." : "This project had no check.")
        return 0
      }
      if (action === "status") {
        const json = rest.includes("--json")
        const report = await sessionReport(process.cwd(), option(rest, "--session"))
        if (json) say(JSON.stringify(report))
        else {
          say(`Verdict: ${report.status}${report.stale ? " (files changed since the last pass)" : ""}${report.session ? ` (session ${report.session})` : ""}`)
          for (const s of report.steps) say(`  ${s.status.padEnd(7)} ${s.step} (${s.attempts} run${s.attempts === 1 ? "" : "s"})${s.settled ? ", then the check passed" : ""}`)
          for (const r of report.runs) say(`  ${r.at} ${r.step}: ${r.status}, exit ${r.exitCode ?? "none"}${r.kind ? `, ${r.kind}` : ""}${r.stalled ? `, stopped: ${r.stalled}` : ""} \`${r.command}\``)
        }
        return report.status === "verified" ? 0 : 1
      }
      if (action !== undefined) {
        say(`Unknown verify command ${action}.\n\n${HELP}`)
        return 1
      }
      const check = confirmedCheck(process.cwd())
      say(check ? `Check for ${check.root}: ${check.command} (confirmed ${check.confirmedAt})` : "No check confirmed for this project: with the Kriya loop, work here ends \"not checked\".")
      const suggestions = discoverChecks(process.cwd())
      if (suggestions.length) {
        say("\nThis project defines:")
        suggestions.forEach((s, i) => say(`  ${i + 1}. ${s.command.padEnd(28)} ${s.source}`))
        say("\nkriya verify use <number> to confirm one, or kriya verify use \"<command>\".")
      } else say('This project defines no check Kriya recognises; kriya verify use "<command>" sets one.')
      return 0
    }
    case "stack": {
      const [action, ...rest] = args
      if (action === "use") {
        const services = []
        while (rest.includes("--service")) services.push(option(rest, "--service"))
        const entry = useStack(process.cwd(), { app: option(rest, "--app"), db: option(rest, "--db"), services, cluster: option(rest, "--cluster"), data: option(rest, "--data"), artifacts: option(rest, "--artifacts"), device: option(rest, "--device") })
        say(`Confirmed for ${entry.root}:`)
        for (const line of shownStack(entry, {}, entry.root)) if (!line.endsWith(": none")) say(`  ${line}`)
        if (entry.app || entry.db) say("With --gates, the live gates check against these and nothing else. The API and tenant gates send requests to this app, writes included, using the test identities in .kriya/gates/tenants.json; migrations run in a transaction that is rolled back.")
        return 0
      }
      if (action === "forget") {
        say(forgetStack(process.cwd()) ? "Forgot this project's stack." : "This project had no stack.")
        return 0
      }
      if (action !== undefined) {
        say(`Unknown stack command ${action}.\n\n${HELP}`)
        return 1
      }
      const stack = readStack(process.cwd())
      if (stack.confirmedAt) for (const line of shownStack(stack, await stackState(stack), projectRoot(process.cwd()))) say(line)
      else say("No stack confirmed: kriya stack use --app http://localhost:<port> sets one.")
      const hosted = hostedDatabase(projectRoot(process.cwd()))
      if (hosted) say(`${hosted.variable} in ${hosted.file} points off this computer, so the database gate won't run here.`)
      return 0
    }
    case "gates": {
      const [action, gate, ...rest] = args
      if (action === "use") {
        const { words, options } = gateOptions(rest)
        const e = useGateCommand(process.cwd(), gate, words.join(" "), options)
        say(`Confirmed ${COMMAND_GATES[gate].id} for ${e.root}: ${e.command}`)
        return 0
      }
      if (action === "forget") {
        say(forgetGateCommand(process.cwd(), gate) ? `Forgot the ${gate} gate's command.` : `No ${gate} command was confirmed.`)
        return 0
      }
      if (action !== undefined) {
        say(`Unknown gates command ${action}.\n\n${HELP}`)
        return 1
      }
      const mine = gateCommands(process.cwd())
      for (const [name, spec] of Object.entries(COMMAND_GATES)) say(`  ${spec.id.padEnd(15)} ${mine[name] ? mine[name].command : `not confirmed (${spec.what})`}`)
      return 0
    }
    case "eval": {
      const [what, action] = args
      if (what !== "baseline" || action !== "confirm") {
        say(`kriya eval baseline confirm\n\n${HELP}`)
        return 1
      }
      const c = confirmBaseline(process.cwd())
      say(`Baseline confirmed: ${c.metric} = ${c.value} (${c.direction} is better). G-EVAL fails anything worse.`)
      return 0
    }
    case "rules": {
      // Rules v2 (HX13): --personal keeps a confirmed rule for every project; review lists rules unused 60 days
      const personal = flag(args, "--personal")
      const [action, n, ...words] = args
      if (action === "confirm") say(`Confirmed${personal ? " for every project" : ""}; the loop's builders now see: ${confirmRule(process.cwd(), n, words.join(" "), undefined, personal ? "personal" : "project")}`)
      else if (action === "review") {
        const { reviewRules } = await import("../src/rules.js")
        const old = reviewRules(process.cwd())
        say(old.length ? "Confirmed rules unused for 60 days (nothing is deleted; kriya rules forget <n> removes one):" : "No rule is due for review.")
        for (const r of old) say(`  (${r.scope}) ${r.text}`)
      }
      else if (action === "dismiss") say(`Dismissed; it won't be proposed again: ${dismissRule(process.cwd(), n)}`)
      else if (action === "forget") say(`Removed: ${forgetRule(process.cwd(), n)}`)
      else if (action !== undefined) {
        say(`Unknown rules command ${action}.\n\n${HELP}`)
        return 1
      } else {
        const { proposed, confirmed } = listRules(process.cwd())
        say(confirmed.length ? `Rules you confirmed for ${projectRoot(process.cwd())}:` : "No confirmed rules for this project.")
        confirmed.forEach((t, i) => say(`  ${i + 1}. ${t}`))
        if (proposed.length) {
          say("\nProposed by the loop (from failures seen twice; the agent doesn't see these):")
          proposed.forEach((t, i) => say(`  ${i + 1}. ${t}`))
          say('\nkriya rules confirm <number> ["<your wording>"], or kriya rules dismiss <number>.')
        }
      }
      return 0
    }
    case "undo": {
      const [arg, ...rest] = args
      if (rest.length || (arg !== undefined && arg !== "--list" && !/^\d+$/.test(arg))) {
        say(`kriya undo takes --list or a number.\n\n${HELP}`)
        return 1
      }
      if (arg === "--list") {
        const root = (await trackedRoot(process.cwd()))?.root
        if (!root) throw new CheckpointError("Kriya doesn't track this folder (your home folder or a drive root), so there are no checkpoints.")
        const list = await listCheckpoints(root)
        if (!list.length) {
          say("No checkpoints yet: the Kriya loop saves one before each change the agent makes.")
          return 0
        }
        list.forEach((c, i) => say(`  ${String(i + 1).padStart(3)}. ${c.at.replace("T", " ").slice(0, 19)}  ${c.kind === "undone" ? "(saved by an undo) " : ""}${c.label}`))
        say("\nkriya undo <number> goes back to one; kriya undo goes back one step.")
        return 0
      }
      const { restored, changed, saved } = await undo(process.cwd(), { target: arg === undefined ? undefined : Number(arg) })
      if (!changed) say(`The files already match "${restored.label}".`)
      else {
        say(`Back to "${restored.label}" (${changed} file${changed === 1 ? "" : "s"} changed).`)
        say("What it replaced is kept: kriya undo --list shows it as saved by an undo.")
      }
      return 0
    }
    case "handoff": {
      const device = signedIn()
      const done = await handoff(device, process.cwd(), args.join(" "))
      writeFileSync(lastWorkspace(), `${done.workspaceId}\n`)
      say(`Handed off (${done.bytes} bytes of changes). Your agent carries on in Kriya:`)
      say(`  ${done.url}`)
      say(`Workspace ${done.workspaceId}; bring its changes back with kriya pull.`)
      return 0
    }
    case "pull": {
      const device = signedIn()
      const id = args[0] ?? (existsSync(lastWorkspace()) ? readFileSync(lastWorkspace(), "utf8").trim() : "")
      if (!id) {
        say("Which workspace? Run kriya pull <workspace id>.")
        return 1
      }
      const done = await pull(device, process.cwd(), id)
      say(`On branch ${done.branch}: the workspace's changes on ${done.baseSha.slice(0, 12)} (${done.bytes} bytes).`)
      say("Review them with git diff HEAD, then commit or merge as you like.")
      return 0
    }
    case "daemon": {
      const sub = args[0] === "install" || args[0] === "uninstall" ? args.shift() : null
      const folders = []
      let allowFullAccess = false
      let allowServe = false
      let allowEdit = false
      // S-1/S-3: tasks from Kriya build on this computer's model too (src/local-model.js); the child runs inherit it
      localModelArgs(args)
      const local = process.env.KRIYA_LOCAL_MODEL
      const localFlags = local && local !== "off" ? ["--local-model", ...(local === "on" ? [] : [local]), ...(process.env.KRIYA_LOCAL_MODEL_NAME ? ["--local-model-name", process.env.KRIYA_LOCAL_MODEL_NAME] : [])] : []
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--folder" && args[i + 1]) folders.push(args[++i])
        else if (args[i] === "--allow-full-access") allowFullAccess = true
        else if (args[i] === "--allow-serve") allowServe = true
        else if (args[i] === "--allow-edit") allowEdit = true
        else {
          say("Usage: kriya daemon [install|uninstall] [--folder <path>]… [--allow-full-access] [--allow-serve] [--allow-edit] [--local-model [<url>]] [--local-model-name <name>]")
          return 1
        }
      }
      const { resolve } = await import("node:path")
      const offered = [process.cwd(), ...folders].map((f) => resolve(f))
      if (sub) {
        const { mkdirSync, unlinkSync } = await import("node:fs")
        const { spawnSync } = await import("node:child_process")
        const { dirname } = await import("node:path")
        const service = serviceDefinition({
          bin: new URL(import.meta.url).pathname,
          args: [...offered.flatMap((f) => ["--folder", f]), ...(allowFullAccess ? ["--allow-full-access"] : []), ...(allowServe ? ["--allow-serve"] : []), ...(allowEdit ? ["--allow-edit"] : []), ...localFlags],
        })
        if (!service) {
          say("kriya daemon install supports macOS (launchd) and Linux (systemd). Run kriya daemon in a terminal instead.")
          return 1
        }
        const run = (steps) => steps.every(([cmd, ...rest]) => spawnSync(cmd, rest, { stdio: "inherit" }).status === 0)
        if (sub === "uninstall") {
          if (!existsSync(service.path)) {
            say("The daemon isn't installed.")
            return 0
          }
          run(service.stop)
          unlinkSync(service.path)
          say("The daemon is uninstalled; Kriya can't reach this computer until you start it again.")
          return 0
        }
        signedIn()
        mkdirSync(dirname(service.path), { recursive: true })
        if (existsSync(service.path)) run(service.stop)
        writeFileSync(service.path, service.content, { mode: 0o600 })
        if (!run(service.start)) {
          say(`Wrote ${service.path}, but it didn't start; see the message above.`)
          return 1
        }
        say(`The daemon runs in the background for: ${offered.join(", ")}.`)
        say(`Logs: ~/.kriya/daemon.log. Stop it with kriya daemon uninstall.`)
        return 0
      }
      const device = signedIn()
      if (allowFullAccess) process.stderr.write(`kriya daemon: Full access from Kriya is allowed. ${FULL_ACCESS_WARNING}\n`)
      const stop = new AbortController()
      process.once("SIGINT", () => stop.abort())
      process.once("SIGTERM", () => stop.abort())
      writeFileSync(daemonPidFile(), String(process.pid), { mode: 0o600 })
      // Asking for it by name turns editing on for this daemon and its Edit Host
      if (allowEdit) process.env.KRIYA_EDIT = "on"
      await runDaemon({ device, folders: offered, allowFullAccess, allowServe, allowEdit, signal: stop.signal, log: say })
      rmSync(daemonPidFile(), { force: true })
      say("kriya daemon stopped.")
      return 0
    }
    case "serve": {
      if (args.length > 1 || args[0]?.startsWith("-")) {
        say("Usage: kriya serve [folder]")
        return 1
      }
      const device = signedIn()
      const folder = await servedFolder(args[0] ?? process.cwd())
      process.stderr.write(`${SERVE_NOTICE}\n`)
      const stop = new AbortController()
      process.once("SIGINT", () => stop.abort())
      process.once("SIGTERM", () => stop.abort())
      await serve({ device, folder, say, signal: stop.signal })
      say("Stopped serving.")
      return 0
    }
    case "run": {
      // Everything after `--` is the job, never a flag (an automation's prompt may start with "-")
      const sep = args.indexOf("--")
      const words = sep === -1 ? undefined : args.splice(sep).slice(1)
      useLoop(args)
      const standalone = flag(args, "--standalone")
      // Investigate changes nothing: with no --mode of the person's, it runs in Read only
      // So do the Kriya modes that change nothing (Review, Security, Learn, Design; Harness 3.0)
      const mode = parseMode(option(args, "--mode") ?? (process.env.KRIYA_WORK === "investigate" || readOnlyWork(process.env.KRIYA_WORK) ? "read" : undefined))
      const device = readDevice()
      if (mode === "full") process.stderr.write(`${FULL_ACCESS_WARNING}\n`)
      // The job is the first argument that isn't a flag; plan asks for a plan
      if (words) {
        const job = mode === "plan" && words.length ? [planJob(words.join(" "))] : words
        // DSH's own parser takes a leading `--` for itself; a second one reaches the run's parser
        return runDsh("kriya-run", [...args, ...(args.length ? [] : ["--"]), "--", ...job], device, mode, { standalone })
      }
      const job = args.findIndex((arg) => !arg.startsWith("-"))
      if (mode === "plan" && job !== -1) args[job] = planJob(args[job])
      return runDsh("kriya-run", args, device, mode, { standalone })
    }
    case "acp": {
      // Stdout carries only ACP frames (newline-delimited JSON-RPC), so
      // everything kriya itself says goes to stderr. DSH's ACP app takes no
      // options but --help; the transport is stdio, the editor's choice
      const standalone = flag(args, "--standalone")
      // Harness 3.0 (HX16, CONNECTIVITY §6): DSH's ACP offers no mode option and no seam to add one, so the
      // editor names the work mode once in its launch command; every ACP session of that launch uses it
      const named = args.includes("--work")
      const work = named ? option(args, "--work") : undefined
      if (named && (!work || work.startsWith("-"))) {
        process.stderr.write("kriya acp --work needs a work mode (kriya --help lists them).\n")
        return 1
      }
      const help = args.length === 1 && (args[0] === "--help" || args[0] === "-h")
      if (args.length && !help) {
        process.stderr.write(`kriya acp takes no options but --help and --work <mode>. (--standalone runs it without a Kriya account.)\n`)
        return 1
      }
      if (help) {
        say(ACP_HELP)
        return 0
      }
      // Signed out: Standalone Mode (src/launch.js says so on stderr)
      const device = readDevice()
      // The same defaults as kriya run (U10), from the editor's environment
      try {
        useLoop(work === undefined ? [] : ["--work", work], standalone || !device)
      } catch (error) {
        process.stderr.write(`${error.message}\n`)
        return 1
      }
      return runDsh("kriya-acp", [], device, undefined, { standalone })
    }
    // The Web UI: plain `kriya` and any flag (every switch in src/modes.js SWITCHES, --workforce,
    // --standalone, --mode, --port, --no-open, --local-model); anything else is refused below
    case undefined:
    default: {
      if (command !== undefined && !command.startsWith("-")) {
        say(`Unknown command ${command}.\n\n${HELP}`)
        return 1
      }
      // Only these Web UI flags pass through; never --host, so the UI stays on 127.0.0.1
      const flags = command === undefined ? [] : [command, ...args]
      useLoop(flags)
      const standalone = flag(flags, "--standalone")
      const port = option(flags, "--port")
      const mode = option(flags, "--mode")
      if (mode === "plan") {
        say("In the app, type /plan to plan first. --mode plan is for kriya run.")
        return 1
      }
      const chosen = parseMode(mode, APP_MODES)
      if (port !== undefined && !/^\d{2,5}$/.test(port)) {
        say("--port takes a number, e.g. --port 8080.")
        return 1
      }
      if (flags.some((flag) => flag !== "--no-open")) {
        say(`Unknown option ${flags.find((flag) => flag !== "--no-open")}.\n\n${HELP}`)
        return 1
      }
      const device = readDevice()
      if (chosen === "full") process.stderr.write(`${FULL_ACCESS_WARNING}\n`)
      return runDsh("kriya", [...flags, ...(port ? ["--port", port] : [])], device, chosen, { standalone })
    }
  }
}

// Windows: when the work ends, handles (the agent's pipes, a server just closed)
// may still be closing; exiting while one is trips libuv's
// "!(handle->flags & UV_HANDLE_CLOSING)" assertion (src\\win\\async.c) and the
// process dies with 0xC0000409 instead of its code. A fixed 100 ms beat still lost
// that race on a loaded CI runner, so Windows lets the event loop drain and exits
// on its own with exitCode; the unref'd timer only ends a process something keeps
// alive. Other systems exit exactly as before.
const EXIT_GRACE_MS = 3000
function finish(code) {
  process.exitCode = code
  if (process.platform !== "win32") return process.exit(code)
  setTimeout(() => process.exit(code), EXIT_GRACE_MS).unref()
}

main(process.argv.slice(2)).then(
  (code) => finish(code),
  (error) => {
    const known =
      error instanceof KriyaError ||
      error instanceof HandoffError ||
      error instanceof ServeError ||
      error instanceof ModeError ||
      error instanceof WorkError ||
      error instanceof SkillsError ||
      error instanceof VerifyError ||
      error instanceof CheckpointError ||
      error instanceof RulesError ||
      error instanceof StackError ||
      error instanceof GateCommandError
    process.stderr.write(`kriya: ${known ? error.message : error?.message ?? error}\n`)
    finish(1)
  }
)

/**
 * `kriya presets qualify <model> [--local-model [<url>]] [--confirm-cost]` (MODES §5.1): the twelve tasks
 * through standard tools and PTC, judged by code. A local model is free; anything else is a paid model and
 * runs only after the person confirms the forecast (no price is invented: requests are billed on their plan).
 */
async function presetsQualify(model, rest) {
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { spawn } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")
  const { countingProxy, paidModel, qualify, QualifyError, qualifyProject, QUALIFY_TASKS, readQualified, writeQualified } = await import("../src/presets.js")
  const { KNOWN_SERVERS } = await import("../src/local-model.js")
  if (!model || model.startsWith("--")) {
    process.stderr.write("kriya presets qualify: name the model, e.g. kriya presets qualify qwen3-coder:30b --local-model\n")
    return 2
  }
  const at = rest.indexOf("--local-model")
  const local = at >= 0
  const url = local && rest[at + 1] && !rest[at + 1].startsWith("--") ? rest[at + 1] : undefined
  if (paidModel(model, { local })) {
    const forecast = `${QUALIFY_TASKS.length * 2} runs of ${model}, about ${QUALIFY_TASKS.length * 2 * 3} model requests, billed on your Kriya plan`
    console.log(`Qualifying ${model} would cost money: ${forecast}.`)
    // shortcut: a Kriya tier can't be chosen from this client (the server picks the start tier) and HXD-18 leaves
    // tier qualification to the owner, so even --confirm-cost runs nothing paid; upgrade with the owner's tier step
    console.log(rest.includes("--confirm-cost") ? "Kriya tiers are qualified by the owner, who publishes the list (HXD-18); nothing was run." : "Nothing was run. A local model qualifies for free: add --local-model.")
    return 1
  }
  const bin = fileURLToPath(import.meta.url)
  // Requests are counted on the wire, through a pass-through in front of the local server
  let target = url
  for (const server of url ? [] : KNOWN_SERVERS)
    if (!target && (await fetch(`${server.url}/models`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false))) target = server.url
  if (!target) {
    process.stderr.write("kriya presets qualify: no local model server found (Ollama or LM Studio); give its address after --local-model.\n")
    return 1
  }
  const root = mkdtempSync(join(tmpdir(), "kriya-qualify-"))
  const dir = qualifyProject(join(root, "project"))
  const runTask = async (arm, task) => {
    const proxy = await countingProxy(target)
    return new Promise((done) => {
      const home = mkdtempSync(join(root, "home-"))
      const modelArgs = ["--standalone", "--local-model", proxy.url, "--local-model-name", model]
      const env = { ...process.env, KRIYA_HOME: home, DSH_TOOLS_MODE: "ptc" }
      // Standard tools: DSH's default; an empty DSH_TOOLS_MODE is not a mode and stops the tools row
      if (arm !== "ptc") delete env.DSH_TOOLS_MODE
      const child = spawn(process.execPath, [bin, "run", "--mode", "read", ...modelArgs, `${task.ask} Answer with the file paths.`], { cwd: dir, env, timeout: 10 * 60_000 })
      let answer = ""
      let said = ""
      child.stdout.on("data", (d) => (answer += d))
      child.stderr.on("data", (d) => (said = `${said}${d}`.slice(-2000)))
      const end = async (failure) => {
        await proxy.close()
        const { requests, answered, problem, tools } = proxy.stats
        const why = failure ?? problem ?? (said.trim().split("\n").at(-1) || "the run ended before it asked the model anything")
        done({ answer, requests, tools: [...tools], ...(!answered && { error: why }) })
      }
      child.on("error", (error) => end(error.message))
      child.on("exit", () => end())
    })
  }
  console.log(`Qualifying ${model} for Kriya Turbo: ${QUALIFY_TASKS.length} tasks, standard tools and PTC, judged by code.`)
  let result
  try {
    result = await qualify({ model, runTask, dir, say: (line) => console.log(line) })
  } catch (error) {
    if (!(error instanceof QualifyError)) throw error
    process.stderr.write(`kriya presets qualify: ${model} gave no answer (${error.message}). Nothing was recorded${Object.hasOwn(readQualified(), model) ? "; its earlier pass still stands" : ""}. Check the model's name and that its server is running.\n`)
    return 1
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
  writeQualified(model, result)
  console.log(`PTC ${result.ptc.right}/${QUALIFY_TASKS.length} right in ${result.ptc.requests} requests; standard ${result.standard.right}/${QUALIFY_TASKS.length} in ${result.standard.requests}.`)
  console.log(result.qualified ? `${model} qualified: pick Kriya Turbo when you start a session with it in Standalone.` : `${model} didn't qualify: ${result.reasons.join("; ")}. Kriya Standard is the preset for it.`)
  return result.qualified ? 0 : 1
}
