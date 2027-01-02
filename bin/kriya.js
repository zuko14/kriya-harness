#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { handoff, HandoffError, pull } from "../plugins/kriya-handoff/index.js"
import { KriyaError, me, revokeDevice } from "../src/api.js"
import { doctor, nodeOk } from "../src/doctor.js"
import { runDsh } from "../src/launch.js"
import { localModelArgs } from "../src/local-model.js"
import { daemonPidFile, runDaemon, serviceDefinition } from "../src/daemon.js"
import { serve, servedFolder, ServeError } from "../src/world.js"
import { HEAVY_CATALOG, linkSkills, SKILL_ROOTS, skillsDir, SkillsError, unlinkSkill, visibleSkills } from "../src/local-skills.js"
import { CheckpointError, listCheckpoints, snapshot, trackedRoot, undo } from "../src/checkpoints.js"
import { DataError, dataFor, listData, restoreData } from "../src/data-undo.js"
import { addStarter, describe, dropStarter, personRun, proposeStarter, readDraft, runStarter, startStarter, useStarter } from "../src/starter.js"
import { latestNamed, namedStats, namedStatsText, readNamed, strikeNamed } from "../src/named.js"
import { clearCheck, confirmCheck, confirmedCheck, discoverChecks, latestSession as sessionHere, MAX_ATTEMPTS, sessionReport, starterLabel, VerifyError, verdictText } from "../src/verify.js"
import { leftOut, projectRoot, setSkillSwitch, SwitchError } from "../src/skill-switches.js"
import { confirmRule, dismissRule, forgetRule, listRules, RulesError } from "../src/rules.js"
import { forgetStack, hostedDatabase, readStack, shownStack, StackError, stackState, useStack } from "../src/stack.js"
import { COMMAND_GATES, confirmBaseline, forgetGateCommand, GateCommandError, gateCommands, useGateCommand, gateOptions } from "../src/gate-commands.js"
import { login } from "../src/login.js"
import { setShare, shareStatus } from "../src/outcomes.js"
import { latestSession, makeReceipt, makeReport, ReceiptError, verifyReceipt } from "../src/receipts.js"
import { checkSteps, dropStep, personSteps, readRelease, ReleaseError, sayDone, stateText, useRelease, waitingText } from "../src/release.js"
import { parseWork, readOnlyWork, WORK_MODES, WorkError } from "../src/work.js"
import { APP_MODES, applyWorkforce, editDefault, editSupported, FULL_ACCESS_WARNING, HARNESS3_SWITCHES, mergedOn, MODES, ModeError, parseMode, planJob, retiredText, STANDALONE_SWITCHES, SWITCHES, switchEnv, WORKFORCE_SWITCHES } from "../src/modes.js"
import { CLIENT_VERSION, DSH_VERSION, kriyaHome } from "../src/paths.js"
import { insideSession } from "../src/session-shell.js"
import { deleteDevice, ensureHome, kriyaUrl, readDevice } from "../src/store.js"

// `kriya`: the Kriya Harness command (DSH_DISTRIBUTION §2). It signs in,
// picks a Kriya profile and hands over to DSH's own launcher.

const HELP = `Kriya Harness (beta)

Usage:
  kriya login [--url <your Kriya address>] [--no-browser]
  kriya [--mode <mode>] [--no-loop] [--loop-v2] [--loop-guard] [--defensive] [--no-browser-tools] [--no-budget] [--anchor] [--no-open] [--port <n>]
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
  kriya run [--mode <mode>] [--work <work mode>] [--no-loop] [--loop-v2] [--loop-guard] [--defensive] [--no-browser-tools] [--no-budget] [--anchor] "<job>"
                        run one job and print the answer (--json for events)
  kriya run --standalone "<job>"   the same, without a Kriya account
  kriya acp [--standalone]   the agent for editors: an ACP server on stdin/stdout
  kriya usage [--json]  this month's Kriya Harness spend and limit
  kriya usage --session [<id>] [--json]
                        where one session's tokens went: by category, by tool, lost cache and
                        repeated attempts (without an id: this project's newest)
  kriya stats [--range today|7d|30d|90d|365d|all] [--by project|session|task|model|role|mode|day]
              [--project <name>] [--model <name>] [--json]
                        what all your sessions used and cost, and how their tasks ended:
                        money as the provider reported it, Kriya's estimates and requests
                        without a price kept apart; the Activity & cost page, as text
  kriya stats --csv [--names] [--money]
                        the same as a table by day, project and model; project names and
                        amounts only when you ask for them
  kriya release use --build "<cmd>" --app http://localhost:<port> [--out dist] [--routes /,/pricing]
                    [--budget-kb <n>] [--domain <host>] [--headers <names>] [--marker "<text>"]
                        confirm how this project's production build is made and checked
  kriya release         show it
  kriya release recheck
                        is the last production deploy still working? The checks it passed
                        are asked again an hour, a day and a week later while Kriya is
                        open; one that was late or never ran is said
  kriya changed [--since <12h|3d|2w|date>] [--log <file>]
                        when something broke: commits, merges, migrations, package
                        versions, environment variable names, deploys and a log's first
                        error, in order; what couldn't be read is named
  kriya steps           what is left for you to do yourself (a production
                        migration, a secret, DNS, a merge), in order
  kriya steps check     look at each again; this only reads
  kriya steps done <n>  you did it; kriya steps drop <n>: not needed
  kriya journal         why this project is the way it is: what sessions decided, and
                        what you kept for later ones; keep <id>, drop <id>,
                        forget <id>, write (to .kriya/journal.md, never committed);
                        keep <id> --what "…" --why "…" keeps it in your words, and
                        open shows the committed page, a teammate's say, as text
  kriya left            where the last session here stopped: goal, steps, what fails,
                        decisions, files; --write puts it in .kriya/left.md for a
                        teammate, without any command's output
  kriya worktree        how each parallel copy of this project is set up
                        (.kriya/worktree.json); confirm <id>, forget <port>
  kriya pack            the project's shared setup (.kriya/pack.json): the check, gates,
                        stack, rules and hooks a teammate confirmed. It does nothing
                        until you accept these exact bytes: accept <sha256>
  kriya pack write      write yours for the team; you commit it
  kriya link            the repositories you linked to this one, by a file both keep a copy
                        of (an API's contract and its client's)
      add <folder> --shares <path here>=<path there> [--provides here|there]
      remove <folder>   a session never works in a repository you didn't link
  kriya change          one change over linked repositories: each part in its own worktree,
                        proved by its own repository's check, and the shared files compared
      start "<title>" [--with <folder>]… [--order <name>,<name>] [--dry-run]
      run <id> <name> "<task>"   that part's agent, held to that repository's copy
      check <id>        run every part's check, then compare the shared files
      pr <id> [--yes]   a draft pull request per part, each naming the others
      land <id> <name>  whether that part may land now; you merge it, Kriya never does
      show <id> | drop <id>
  kriya jobs            the commands you keep running after Kriya closes (macOS, Linux)
      start --max <30m|6h> [--disk <GB>] "<command>"   only you can; held to this
                        project's folder, and ended at --max (at most 72h), with
                        everything it started, or when the folder grew by --disk (10)
      logs <id> | stop <id> | forget <id>   from any terminal; /jobs in a session
  kriya look            the changed files to look at first, and why: lines no test
                        ran, files many depend on, sign-in, money, migrations, deletions;
                        and which files are only a rename
  kriya sent [<session>]   which project files went to which model or connector:
                        names, hashes and times (the latest session by default)
  kriya sent never [add|remove <path>]   files and folders whose content never goes
  kriya ci              how this computer differs from the project's CI: versions,
                        systems, commands never run here (reads .github/workflows)
  kriya bisect "<command>" --good <commit> [--bad <commit>] [--build "<command>"]
                        which commit broke it: tried in throwaway copies on the
                        main line; your folder and branch stay as they are
  kriya notes --since <tag> [--write]
                        release notes from the commits since a tag, by type, each with
                        what Kriya checked of exactly it; --write keeps them in a new file
  kriya breaks [--since <commit>]
                        what the changes since then take away, narrow or newly
                        require: exports, OpenAPI, JSON Schema and GraphQL
  kriya doctor --gates  which gates work on this computer, and their self-tests
  kriya doctor --tools  the tools of all sixteen domains on this computer, and how to get the missing ones
  kriya doctor --features   each Harness 3.x switch as kriya starts it here: on, off or unavailable, and why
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
  kriya mcp limit <name> <calls> | off [--spend <amount>]
                        at most so many paid calls, or so much, in one session
  kriya mcp off|on|remove <name>
  kriya verify          this project's check and the ones it defines
  kriya verify use <number> | "<command>"
                        confirm the check the agent runs (the Kriya loop): its exit
                        code alone says whether the work passes
  kriya verify clear    forget this project's check
  kriya verify status [--session <id>] [--json]
                        where the newest session here stands, with each check
                        run as evidence; exits 0 only when verified
  kriya verify mutants [--since <commit>]
                        small wrong changes to the changed lines, each tried on
                        their tests in a throwaway copy: what the tests miss
  kriya verify starter  for a project with no tests: Kriya looks at what it does today
                        (pages, scripts, a small local server) and proposes what to hold
      add "<command>" | --page <file.html> | --app "<start command>" [<path>…]
                        add something it does today ({port}: a free port)
      start             run what was offered of a built app or a command-line tool: your
                        dev or start script on a free port, --help and --version
      drop <number>     take one out
      use               confirm them as this project's check; only you can. Its passes
                        read "starter check: N behaviours", never "verified"
      run               run it now; exits 0 only when all of them are as they were
  kriya verify scenario "<name>" [--app "<start command>"] [--before <commit>] "<step>"…
                        show me it works: the steps, replayed by code in a browser on the
                        version before the change and on the one now. Steps: open /path,
                        type "Asha" into "Name", pick "Garden" in "Table", tick "News",
                        press "Book", see "Booked", don't see "Error"
                        without anything: replay the last one; exits 0 only when it works now
      keep              make it part of this project's check; only you can
  kriya verify named [--session <id>]
  kriya verify named --stats
                        what became of those findings here: repaired, struck or left
                        the names, signatures, paths and don't-touch items Kriya read in
                        your request, and how each compares with the files (--blind-review)
  kriya verify named strike <number>
                        take one off: it was only an example
  kriya verify expectations [--session <id>]
                        the tests the agent changed, old beside new, when the check
                        passes only with them; deleted and skipped ones apart
      approve <hash>    accept exactly that change; only you can. One more changed
                        byte and it no longer counts. The pass reads "verified with
                        N expectations you approved", never "verified"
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
  kriya undo --data [<number>]
                        put back local data (SQLite files git ignores, the Postgres of
                        kriya stack use --db) saved before a command that could destroy
                        it (--loop-v2); the present data is saved first, files stay
  kriya rules           rules the loop proposed from repeated failures, and yours
  kriya rules confirm <number> ["<your wording>"]
                        let the agent see a proposed rule (only you can)
  kriya rules dismiss <number> | forget <number>
  kriya doctor          check this machine and, signed in, your account and the gateway
                        (signed out is Standalone Mode, not a failure; --account: it is)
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

--anchor (beta): your own messages are kept word for word where compaction
  never condenses them, so a requirement survives a summary that drops it.

--harness3 (beta, off): every Harness 3.0 switch on (today: --run-record, what
  happened in each session, never what a file said, in ~/.kriya/runs; and
  --modes3, --verify-at-end, --kriya-presets, --commands);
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

Your own modes (part of --modes3): .kriya/modes/<id>.md
  and ~/.kriya/modes, each built from a Kriya mode
  and only narrower (more hidden tools, stricter checks). kriya modes lists
  them and anything refused; kriya modes add docs starts from a template.
--commands (beta, off): your slash commands from .kriya/commands/<name>.md
  ($ARGUMENTS, $1…$9, optional mode:). kriya commands lists them;
  kriya commands import --from .claude/commands shows, then --yes copies.
  kriya agents [import --from .claude/agents [--yes]]  named agents (--agents).
  kriya rollout <fixture.json> --confirm-and-close    rehearse synthetic SQLite clients and print a JSON receipt.
  kriya outage [list | wait <id> <revision> | retry <id> <revision> --reconciled]   review a provider pause.
  kriya governor [set rpm=54 remote=4 maxSessions=3]   the request pace (--governor).
  kriya mission                                        recent sessions (--mission).
  kriya diagnostics [use|off]                          this project's checkers after edits (--diagnostics).
  kriya automations [add|remove|queue|show|apply|discard|tick]  scheduled runs, Read only or Ask (--automations).
  kriya campaign [plan|add|start|show|retry|run|…]      plans whose phases run by themselves, each in a fresh session,
    checked and joined on a new branch (part of --automations). kriya campaign help lists all of it.
  kriya video [add|show|run|style|note|connect|…]       Video Agent's projects, styles, connectors and sessions, apart
    from your coding ones (part of --run-record). kriya video help lists all of it.
  kriya memory [confirm|forget|export|import|draft]    this computer's memory, you confirm (--local-memory).
  kriya hooks [trust|untrust|import --from <file>]     your commands at lifecycle events, trusted by hash (--hooks).
  kriya plugins [add <folder>|remove <name>]           Claude Code plugin folders: skills, commands, agents.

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

// The shell's marker, or a session among the parent processes (src/session-shell.js). A home no session ever ran from
// (a test's) has nothing of the person's in it
const agentTyped = () => process.env.KRIYA_AGENT_SHELL === "1" || (existsSync(join(kriyaHome(), "profiles")) && insideSession())

// Harness 3.0 (Wave E): what only the person does (trusting hooks, confirming memory, applying an automation,
// adding a plugin) is refused from inside a Kriya session's shell, as `kriya mcp` refuses trust and keys there.
// The folder sandbox already keeps the agent's writes out of ~/.kriya in Ask and Auto; this is the second layer
function personOnly(what) {
  if (!agentTyped()) return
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

const useLoop = (args, standalone = args.includes("--standalone") || !readDevice()) => {
  workforceArg(args)
  harness3Arg(args)
  workArg(args, standalone)
  sayRetired(switchEnv(args))
  editDefault()
  return localModelArgs(args)
}
/** H4-19: an old switch name still works; its last release is said on stderr, never in an answer */
const sayRetired = (flags) => flags.forEach((flag) => process.stderr.write(`${retiredText(flag)}\n`))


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
const MANAGE = new Set(["mcp", "hooks", "memory", "automations", "commands", "agents", "modes", "governor", "mission", "diagnostics", "campaign", "video"])
function manageEnv(argv, env = process.env) {
  const at = argv.findIndex((a) => !a.startsWith("--"))
  if (!MANAGE.has(argv[at])) return argv
  const flags = argv.slice(0, at)
  asStarted(flags, env)
  // An option that is no switch stays in front, and is refused as before
  return [...flags, ...argv.slice(at)]
}
/** Sets every switch in `env` as the app would start it here, taking the switches out of `flags` */
function asStarted(flags, env) {
  // A variable in the person's shell counts as their choice, an empty one too
  const unset = new Set(SWITCHES.filter(([, name]) => env[name] === undefined).map(([flag]) => flag))
  sayRetired(switchEnv(flags, env))
  if (!readDevice()) {
    env.KRIYA_STANDALONE ??= "on"
    applyWorkforce(env, true, STANDALONE_SWITCHES.filter((flag) => unset.has(flag)))
  }
  return env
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
      const { mkdirSync, copyFileSync, readdirSync } = await import("node:fs")
      const { fileURLToPath } = await import("node:url")
      const templates = join(fileURLToPath(new URL("..", import.meta.url)), "kriya-modes")
      const offered = readdirSync(templates).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).sort()
      if (args[0] === "add") {
        const id = args[1]
        if (!offered.includes(id)) {
          process.stderr.write(`kriya modes add: one of ${offered.join(", ")}.\n`)
          return 2
        }
        const dir = join(projectRoot(process.cwd()), ".kriya", "modes")
        if (existsSync(join(dir, `${id}.md`))) {
          process.stderr.write(`kriya modes add: .kriya/modes/${id}.md exists; edit it there.\n`)
          return 1
        }
        mkdirSync(dir, { recursive: true })
        copyFileSync(join(templates, `${id}.md`), join(dir, `${id}.md`))
        console.log(`Added .kriya/modes/${id}.md. It's read when a session starts, with --modes3.`)
        return 0
      }
      const builtIn = (name) => WORK_MODES[name] ?? NEW_MODES[name]
      const { modes, refused, shadowed } = loadCustomModes(process.cwd(), builtIn, { reserved: RESERVED_COMMANDS })
      console.log(`Work modes: ${Object.keys(WORK_MODES).join(", ")}. Kriya modes (--modes3): ${Object.keys(NEW_MODES).join(", ")}.`)
      console.log(`Yours (${process.env.KRIYA_MODES3 === "on" && mergedOn("KRIYA_CUSTOM_MODES") ? "on" : "off; turn on with --modes3"}):`)
      for (const [id, m] of Object.entries(modes)) console.log(`  ${id.padEnd(14)} ${m.what} (based on ${m.base}; ${m.scope})`)
      if (!Object.keys(modes).length) console.log(`  none: kriya modes add <${offered.join(", ")}>, or write .kriya/modes/<id>.md`)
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
    case "rollout": {
      try {
        personOnly("kriya rollout")
        if (args.length !== 2 || args[1] !== "--confirm-and-close") throw Error("Use kriya rollout <fixture.json> --confirm-and-close")
        const { lstatSync } = await import("node:fs")
        const st = lstatSync(args[0])
        if (!st.isFile() || st.size > 256 * 1024) throw Error("Choose a regular synthetic fixture up to 256 KiB.")
        const { rolloutExit } = await import("../src/exit-checks.js")
        const result = await rolloutExit(JSON.parse(readFileSync(args[0], "utf8")))
        say(JSON.stringify(result))
        return result.state === "pass" ? 0 : 1
      } catch (error) {
        say(JSON.stringify({ name: "rollout", state: "not checked", why: error.message }))
        return 1
      }
    }
    case "outage": {
      try {
        personOnly("kriya outage")
        const { outageCommand } = await import("../src/governor.js")
        console.log(JSON.stringify(outageCommand(args)))
        return 0
      } catch (error) {
        console.error(JSON.stringify({ error: error.message, code: error.code }))
        return 1
      }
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
      if (sub) personOnly(`kriya diagnostics ${sub}`)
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
        if (["confirm", "forget", "import", "always"].includes(sub)) personOnly(`kriya memory ${sub}`)
        if (sub === "always") {
          const off = flag(args, "--off")
          const note = m.alwaysMemory(cwd, target, !off)
          return say(`${off ? "Ranked with the rest again" : "Always sent first"}: ${note.content}`), 0
        }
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
        if (sub !== undefined && sub !== "list") throw new m.MemoryError("kriya memory [list | confirm <n>|all [--untrusted] | always <n> [--off] | forget <n> | export | import <file> | draft <name> [--session <id>]]")
        const notes = m.listMemory(cwd)
        say(`Memory for ${projectRoot(cwd)} (${process.env.KRIYA_LOCAL_MEMORY === "on" ? "on" : "off; turn on with --local-memory"}, Standalone only):`)
        if (!notes.length) say("  No notes yet.")
        const sent = new Set(m.promptNotes(cwd).map((n) => n.id))
        const { stale, conflicts } = m.memoryState(cwd)
        const gone = new Map(stale.map((n) => [n.id, n.gone]))
        for (const n of notes) say(`  ${String(n.n).padStart(3)}. ${n.confirmed ? "confirmed  " : "unconfirmed"} ${n.scope === "personal" ? "(personal) " : ""}${n.untrusted ? "(after outside content) " : ""}${n.always ? "(always) " : ""}${n.content}${gone.has(n.id) ? ` (not sent: what it is about is gone: ${gone.get(n.id).join(", ")})` : n.confirmed && !sent.has(n.id) ? " (no room, unless a session's first message is about it)" : ""}`)
        const confirmed = notes.filter((n) => n.confirmed).length
        if (confirmed) say(`${sent.size} of ${confirmed} confirmed note${confirmed === 1 ? "" : "s"} are sent to a new session; its first message decides which come first.`)
        const said = (side) => `    ${side.rule ? "rule" : notes.find((n) => n.id === side.id)?.n}. ${side.text}`
        for (const { subject, a, b } of conflicts) say(`These two disagree about ${subject}:\n${said(a)}\n${said(b)}`)
        if (conflicts.length) say("Both stay until you forget or edit one (kriya memory forget <n>, kriya rules).")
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
    case "campaign": {
      // Harness 4.x Wave N8 (H4-41): what the Campaigns page does, in a terminal. Starting, accepting and the rest are
      // the person's; an agent's shell may not even read the plans (they are out of its reach, as other projects' are)
      try {
        personOnly("kriya campaign")
      } catch (error) {
        process.stderr.write(`kriya campaign: ${error.message}\n`)
        return 1
      }
      const { campaignCommand, USAGE } = await import("../src/campaign-cli.js")
      return args[0] === "help" ? (say(USAGE), 0) : campaignCommand(args, { say })
    }
    case "video": {
      // Harness 4.x (H4-42): what Video Agent's page does, in a terminal. Its styles, notes and connectors are the
      // person's to change, and its files are out of an agent's reach, so an agent's shell gets none of it
      try {
        personOnly("kriya video")
      } catch (error) {
        process.stderr.write(`kriya video: ${error.message}\n`)
        return 1
      }
      const { videoCommand, USAGE } = await import("../src/video-cli.js")
      if (args[0] === "help") return say(USAGE), 0
      const run = (folder, value, brief, mode) => {
        process.chdir(folder)
        // Without the run record there is no Video in the session, and it would be a coding one
        Object.assign(process.env, { KRIYA_VIDEO: value, KRIYA_RUN_RECORD: "on" })
        return main(["run", ...(mode ? ["--mode", mode] : []), "--", brief])
      }
      return videoCommand(args, { say, run })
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
        // On a copy: what is shown is what the app would start, and this process starts nothing
        return doctorFeatures({ env: asStarted([...args], { ...process.env }) }) ? 0 : 1
      }
      return (await doctor({ account: args.includes("--account") })) ? 0 : 1
    case "release": {
      const [action, ...rest] = args
      if (action === "use") personOnly("kriya release use")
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
      if (action === "recheck") {
        const { recheckDue, stillWorking, stillWorkingText } = await import("../src/recheck.js")
        const root = projectRoot(process.cwd())
        await recheckDue(root)
        say(stillWorkingText(root))
        return stillWorking(root)?.slots.findLast((s) => s.state !== "waiting" && s.state !== "missed")?.state.match(/^(?:fail|no answer|not re-checked)$/) ? 1 : 0
      }
      if (action !== undefined) {
        say(`Unknown release command ${action}.\n\n${HELP}`)
        return 1
      }
      const release = readRelease(process.cwd())
      say(release ? JSON.stringify(release, null, 2) : 'No release confirmed: kriya release use --build "<command>" --app http://localhost:<port> sets one.')
      return 0
    }
    case "changed": {
      const { changedText, TimelineError, whatChanged } = await import("../src/timeline.js")
      try {
        const [since, log] = [option(args, "--since"), option(args, "--log")]
        if (args.length) throw new TimelineError("kriya changed takes --since <12h|3d|2w|date> and --log <file>.")
        say(changedText(await whatChanged(projectRoot(process.cwd()), { since, log: log && resolve(log) })))
        return 0
      } catch (error) {
        if (!(error instanceof TimelineError)) throw error
        say(error.message)
        return 1
      }
    }
    case "sent": {
      const { latestSent, readSent, sentText } = await import("../src/egress.js")
      if (args[0] !== "never") {
        const id = args.find((a) => !a.startsWith("--")) ?? latestSent()
        if (!id) say("No session has a record yet. Kriya keeps one from the first request that holds a project file.")
        else say(args.includes("--json") ? JSON.stringify(readSent(id), null, 2) : sentText(readSent(id)))
        return 0
      }
      const { addNever, readNever, removeNever, tooMuch } = await import("../src/never-send.js")
      const [, action, path] = args
      try {
        if (action === "add") {
          personOnly("choosing what is never sent")
          say(`${addNever(path)}: its content is never sent to a model or a connector. Tools refuse it, and in the agent's shell programs can't open it (on macOS and Linux with bubblewrap; elsewhere, and with full access, its text is taken out of what they print).`)
        } else if (action === "remove") {
          personOnly("choosing what is never sent")
          say(`Removed: ${removeNever(path)}`)
        } else if (action !== undefined) {
          say(`kriya sent never takes add <path> or remove <path>.\n\n${HELP}`)
          return 1
        } else say(readNever().join("\n") || "The never-send list is empty. kriya sent never add <path> puts a file or folder on it.")
        const more = tooMuch()
        if (more) say(`\n${more}`)
        return 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof RangeError)) throw error
        say(error.message)
        return 1
      }
    }
    case "look": {
      const { lookFirst, lookText } = await import("../src/look-first.js")
      const { snapshot, trackedRoot } = await import("../src/checkpoints.js")
      const tracked = await trackedRoot(process.cwd())
      if (!tracked || tracked.shadow) {
        say("kriya look needs a git repository. In a session, the Changes tab shows it for any folder.")
        return 1
      }
      const to = await snapshot(tracked.root)
      say(lookText(await lookFirst(tracked.root, { from: "HEAD", to }), { max: Infinity, code: false }) || "Nothing changed since the last commit.")
      // H4-36; nothing to say before the first commit
      const { renames, renameText } = await import("../src/renames.js")
      const renamed = await renames(tracked.root, { from: "HEAD", to }).then((r) => renameText(r, { code: false }), () => "")
      if (renamed) say(`\n${renamed}`)
      return 0
    }
    case "ci": {
      // H4-10: reads only; nothing of CI's is run from here
      const { ciDiff, ciText } = await import("../src/ci.js")
      const diff = await ciDiff(projectRoot(process.cwd()))
      say(args.includes("--json") ? JSON.stringify(diff, null, 2) : ciText(diff, { max: Infinity }) || "This project has no workflow files in .github/workflows.")
      return 0
    }
    case "breaks": {
      // H4-35: reads only
      const since = option(args, "--since")
      if (args.length) {
        say(`kriya breaks takes --since <commit>.\n\n${HELP}`)
        return 1
      }
      const { breaks, breaksText } = await import("../src/breaks.js")
      say(breaksText(await breaks(projectRoot(process.cwd()), { ...(since && { from: since }) })))
      return 0
    }
    case "notes": {
      // H4-37: reads git and Kriya's own records; commits, tags and publishes nothing
      const since = option(args, "--since")
      const write = flag(args, "--write")
      if (args.length || !since) {
        say(`kriya notes takes --since <tag> and, to keep them in a file, --write.\n\n${HELP}`)
        return 1
      }
      const { notesText, releaseNotes } = await import("../src/release-notes.js")
      try {
        const notes = await releaseNotes(process.cwd(), { since })
        const text = notesText(notes)
        if (!write) say(text)
        else {
          const file = `release-notes-since-${since.replace(/[^\w.-]+/g, "-").slice(0, 60)}.md`
          // Never over a file that is there
          writeFileSync(file, `${text}\n`, { flag: "wx" })
          say(`Written to ${file}. Nothing was committed or published.`)
        }
        return 0
      } catch (error) {
        if (error.code === "EEXIST") say(`${error.path} is there already; move it or delete it first. Nothing was written.`)
        else if (error instanceof VerifyError) say(error.message)
        else throw error
        return 1
      }
    }
    case "bisect": {
      // H4-33: the command is the person's own, typed here; it runs in throwaway copies
      const [good, bad, build] = [option(args, "--good"), option(args, "--bad"), option(args, "--build")]
      const command = args.join(" ").trim()
      if (!command || !good) {
        say(`kriya bisect takes a command and --good <commit>.\n\n${HELP}`)
        return 1
      }
      const [{ bisect, bisectText }, { personRun }] = await Promise.all([import("../src/bisect.js"), import("../src/starter.js")])
      const found = await bisect({ cwd: process.cwd(), command, good, ...(bad && { bad }), ...(build && { build }), run: personRun })
      say(bisectText(found))
      return found.outcome === "can't tell" ? 2 : 0
    }
    case "steps": {
      // H4-09: what only the person may do. Kriya looks, and never runs one of them
      const root = projectRoot(process.cwd())
      const { runner } = await import("../src/cockpit.js")
      const tools = { run: runner({ timeoutMs: 60_000 }) }
      const [action, n] = args
      try {
        if (action === "done") {
          personOnly("saying a step is done")
          const step = await sayDone(root, n, tools)
          say(`${step.command}: ${stateText(step)}.`)
        } else if (action === "drop") {
          personOnly("dropping a step")
          say(`Dropped: ${dropStep(root, n).command}`)
        } else if (action !== undefined && action !== "check") {
          say(`kriya steps takes check, done <number> or drop <number>.\n\n${HELP}`)
          return 1
        }
        const steps = action === "check" ? await checkSteps(root, tools) : personSteps(root)
        if (!steps.length) say("Nothing is waiting for you in this project.")
        else {
          const line = waitingText(steps)
          say(`${line[0].toUpperCase()}${line.slice(1)}`)
          steps.forEach((s, i) => {
            say(`\n${i + 1}. ${s.command}\n   ${stateText(s)}: it ${s.why}${s.note ? `\n   Last look: ${s.note}` : ""}`)
            if (s.state === "open") say(`   Before: ${s.before}\n   After: ${s.after}`)
          })
        }
        return steps.some((s) => s.state === "open") ? 1 : 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof ReleaseError)) throw error
        say(error.message)
        return 1
      }
    }
    case "worktree": {
      // H4-16: the recipe each parallel copy is set up with; only the person confirms it
      const ready = await import("../src/ready.js")
      const { visible } = await import("../src/expectations.js")
      const root = projectRoot(process.cwd())
      const [action, id] = args
      const show = (text) => text.split("\n").map((l) => `  ${visible(l)}`).join("\n")
      try {
        if (["confirm", "forget"].includes(action)) personOnly(`kriya worktree ${action}`)
        if (action === "confirm" && id) {
          ready.confirmRecipe(root, id)
          say("Confirmed. Swarm, Best-of-N, automations and worktree agents set their copies up with it from now on, until a byte of it changes.")
          return 0
        }
        if (action === "forget") {
          say(`Let go of ports ${id} and up. Its database name was ${ready.forgetLease(id).own.db}.`)
          return 0
        }
        if (action !== undefined && action !== "confirm") {
          say(`kriya worktree takes confirm <id> or forget <port>.\n\n${HELP}`)
          return 1
        }
        const found = ready.readRecipe(root)
        if (!found) say(`This project has no ${ready.RECIPE_FILE}: parallel copies share its ports, database and node_modules. The README shows one.`)
        else {
          say(`${ready.RECIPE_FILE}:\n${show(found.text.trimEnd())}`)
          say(found.error ? `\nIt can't be used: ${found.error}` : found.confirmed ? "\nConfirmed: each copy is set up with it." : `\nNot confirmed, so it doesn't run. Its commands run in the copy only, but they can reach the network. If this is what you want: kriya worktree confirm ${found.id}`)
        }
        for (const l of ready.listLeases()) say(`\nPorts ${l.own.port} to ${l.own.port + ready.PORTS - 1}, database ${l.own.db} (${visible(l.root)}): ${l.note ? `not cleaned up. ${show(l.note).trim()}\n  Kriya tries again at its next start; if you did it yourself: kriya worktree forget ${l.own.port}` : "in use"}`)
        return found?.error || (action === "confirm" && !found?.confirmed) ? 1 : 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof ready.ReadyError)) throw error
        say(error.message)
        return 1
      }
    }
    case "pack": {
      // H4-17: a cloned pack is only text until the person accepts its exact bytes
      const pk = await import("../src/pack.js")
      const { visible } = await import("../src/expectations.js")
      const cwd = process.cwd()
      const [action, id] = args
      const list = (lines) => lines.map((l) => `  ${l}`).join("\n")
      try {
        if (["write", "accept"].includes(action)) personOnly(`kriya pack ${action}`)
        if (action === "write") {
          const { file, left } = pk.writePack(cwd)
          say(`Wrote ${file}. Read it, then commit it yourself; a teammate accepts it with kriya pack.`)
          if (left.length) say(`Left out:\n${list(left)}`)
          return 0
        }
        if (action === "accept" && id) {
          const { done, yours } = pk.acceptPack(cwd, id)
          say(`Accepted. Confirmed here now:\n${list(done.map(visible))}\nIf the file changes, Kriya shows you the change and asks again; what you accepted stays until then.`)
          if (yours.length) say(`These need your own password, so run them with it:\n${list(yours.map(visible))}`)
          return 0
        }
        if (action !== undefined && action !== "accept") {
          say(`kriya pack takes write or accept <sha256>.\n\n${HELP}`)
          return 1
        }
        const found = pk.readPack(cwd)
        if (!found) return say(`This project has no ${pk.PACK_FILE}. kriya pack write makes one of what you confirmed here.`), action ? 1 : 0
        const file = `${pk.PACK_FILE}:\n${list(found.text.trimEnd().split("\n").map(visible))}`
        if (found.error) return say(`${file}\n\nIt can't be accepted: ${found.error}`), 1
        if (found.accepted) return say(`${file}\n\nAccepted.`), 0
        say(`It isn't accepted, so nothing in it applies. Accepting confirms, on this computer:\n${list(pk.packEffects(cwd, found.pack))}`)
        if (found.before) say(`\nChanged since you accepted it:\n${list(pk.packDiff(found.before, found.text).split("\n"))}`)
        say(`\n${file}\n\nIf this is what you want: kriya pack accept ${found.id}`)
        return action ? 1 : 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof pk.PackError)) throw error
        say(error.message)
        return 1
      }
    }
    case "link": {
      // H4-13: only the person links; without a link no change reaches another repository
      const lk = await import("../src/linked.js")
      const [action, folder] = args
      const show = ({ provider, user }) => say(`  ${provider.root} provides ${provider.path}\n    ${user.root} uses it as ${user.path}`)
      try {
        if (["add", "remove"].includes(action)) personOnly(`kriya link ${action}`)
        if (action === "add" && folder) {
          const link = await lk.linkRepos(process.cwd(), folder, { shares: option(args, "--shares"), provides: option(args, "--provides") ?? "here" })
          say("Linked:")
          show(link)
          say("Each repository keeps its own check, hooks and trust. kriya change start begins a change over both.")
        } else if (action === "remove" && folder) {
          await lk.unlinkRepos(process.cwd(), folder)
          say("Not linked any more. An open change over both can only be shown or dropped.")
        } else if (action !== undefined) return say(`kriya link takes add <folder> --shares <path here>=<path there> or remove <folder>.\n\n${HELP}`), 1
        else {
          const root = projectRoot(process.cwd())
          const links = lk.listLinks().filter((l) => [l.provider.root, l.user.root].includes(root))
          if (!links.length) say("This repository isn't linked to another: every session works in its own repository only.")
          links.forEach(show)
        }
        return 0
      } catch (error) {
        if (!error.personOnly && !lk.isRefusal(error)) throw error
        say(error.message)
        return 1
      }
    }
    case "change": {
      // H4-13: one change over linked repositories. Every step is the person's
      const lk = await import("../src/linked.js")
      const lines = (list) => list.map((l) => `  ${l}`).join("\n")
      const show = (state) => {
        say(`${state.title} (${state.id}). Lands in this order:`)
        state.parts.forEach((p, i) => {
          say(`  ${i + 1}. ${p.name}: ${p.changed.length} file${p.changed.length === 1 ? "" : "s"} changed; its check ${{ passes: "passes", fails: "FAILS", "not run": "hasn't run", stale: "ran on other files" }[p.check]}${p.landed ? "; landed" : ""}${p.pr ? `; ${p.pr}` : ""}\n     ${p.dir}`)
          if (p.check === "fails" && p.checked.output) say(lines(p.checked.output.trimEnd().split("\n").slice(-15).map((l) => `     ${l}`)))
        })
        const wrong = lk.misfitLines(state.fit)
        say(wrong.length ? `The shared files DON'T FIT, so this isn't done, whatever the checks say:\n${lines(wrong)}` : "The shared files fit.")
        for (const l of lk.landingLines(state)) say(l)
        for (const n of state.notes) say(n)
      }
      const rest = [...args]
      const yes = flag(rest, "--yes")
      const dryRun = flag(rest, "--dry-run")
      const standalone = flag(rest, "--standalone")
      const order = option(rest, "--order")?.split(",").map((n) => n.trim())
      const withFolders = []
      for (let f; (f = option(rest, "--with")); ) withFolders.push(f)
      const [action, id, name, ...task] = rest
      try {
        if (["start", "run", "check", "pr", "land", "drop"].includes(action)) personOnly(`kriya change ${action}`)
        if (action === "start") {
          const plan = await lk.startChange(process.cwd(), id, { withFolders, order, dryRun })
          say(`${dryRun ? "Would start (nothing was written)" : `Started ${plan.id}`}. Parts, in the order they land:`)
          plan.parts.forEach((p, i) => say(`  ${i + 1}. ${p.name}, from ${p.base.slice(0, 9)} on ${p.branch}\n     its own check: ${plan.checks[p.name]}\n     its own copy:  ${p.dir}`))
          for (const l of plan.links) say(`  shared: ${l.provider.root} provides ${l.provider.path}; ${l.user.root} uses it as ${l.user.path}`)
          if (plan.uncommitted.length) say(`Not in it: the uncommitted changes in ${plan.uncommitted.join(" and ")}. Each copy starts at the last commit.`)
          const wrong = lk.misfitLines(plan.fit)
          say(wrong.length ? `The shared files don't fit at the start already:\n${lines(wrong)}` : "The shared files fit at the start.")
          return 0
        }
        if (action === "run" && id) {
          const done = await lk.runPart(id, name, task.join(" "), { env: standalone ? { ...process.env, KRIYA_STANDALONE: "on" } : process.env })
          say(`${done.output.trimEnd()}\n\n${name}: ${done.changed.length} file${done.changed.length === 1 ? "" : "s"} changed. kriya change check ${id} proves the whole.`)
          return done.code
        }
        if (action === "check" && id) {
          const state = await lk.checkChange(id)
          show(state)
          return state.ready ? 0 : 1
        }
        if (action === "pr" && id) {
          const { parts, hookLines } = await lk.openPrs(id, { yes })
          if (hookLines.length) say(`${yes ? "Git also started" : "Git would also start"} these hooks, outside the sandbox:\n${lines(hookLines)}`)
          if (yes) say(`Draft pull requests, in the order they land:\n${lines(parts.map((p, i) => `${i + 1}. ${p.pr}`))}\nYou merge them. kriya change land ${id} <name> says whether a part may land now.`)
          else say(`This would commit, push and open a draft pull request for each:\n${lines(parts.map((p, i) => `${i + 1}. ${p.name}: ${p.branch}, ${p.changed.length} files (${p.changed.slice(0, 5).join(", ")}${p.changed.length > 5 ? ", …" : ""})`))}\nNothing was sent. If that's right, add --yes.`)
          return 0
        }
        if (action === "land" && id && name) {
          const { part, last, wrong, state } = await lk.mayLand(id, name)
          say(`${name} may land now${part.pr ? `: ${part.pr}` : " (it has no pull request yet: kriya change pr)"}. You merge it; Kriya doesn't.`)
          if (wrong.length) say(`${last ? "Afterwards" : "Until the next part lands"}, the default branches DON'T FIT each other:\n${lines(wrong)}`)
          else if (!last) say("By the shared files, the state in between is safe.")
          for (const n of state.notes) say(n)
          return 0
        }
        if (action === "drop" && id) {
          const { left } = await lk.dropChange(id, { yes })
          say(`Dropped.${left.length ? ` These branches have commits, so they stay:\n${lines(left)}` : ""}`)
          return 0
        }
        if (action === "show" && id) return show(await lk.changeState(id, { fetch: true })), 0
        if (action !== undefined) return say(`kriya change takes start, run, check, pr, land, show or drop.\n\n${HELP}`), 1
        const all = lk.listChanges()
        if (!all.length) say('No change is open. kriya change start "<title>" begins one over this repository and those linked to it.')
        for (const c of all) say(`${c.id}  ${c.title} (${c.parts.map((p) => `${p.name}${p.landedAt ? ", landed" : ""}`).join("; ")})`)
        return 0
      } catch (error) {
        if (!error.personOnly && !lk.isRefusal(error)) throw error
        say(error.message)
        return 1
      }
    }
    case "jobs": {
      // H4-15: a job that outlives the window. Only the person starts, stops or forgets one
      const kj = await import("../src/kept-jobs.js")
      const rest = [...args]
      const max = option(rest, "--max")
      const disk = option(rest, "--disk")
      const [action, ...words] = rest
      try {
        if (["start", "stop", "forget"].includes(action)) personOnly(`kriya jobs ${action}`)
        if (action === "start") {
          const job = await kj.startJob({ cwd: process.cwd(), command: words.join(" "), max, disk })
          say(`${kj.jobLine(job)}\nIt goes on when you close this window. It can write in ${job.root} and the temp folder only, can use the network, and gets none of your shell's secrets.`)
          if (job.running) say(`It ends by ${new Date(job.endsAt).toLocaleString()} at the latest. kriya jobs logs ${job.id}, kriya jobs stop ${job.id}`)
          return 0
        }
        if (action === "logs" && words[0]) {
          say(kj.jobLog(words[0]))
          if (process.env.KRIYA_AGENT_SHELL !== "1") say(`All of it: ${kj.showJob(words[0]).log}`)
          return 0
        }
        if (action === "stop" && words[0]) return say(kj.jobLine(await kj.stopJob(words[0]))), 0
        if (action === "forget" && words[0]) return kj.forgetJob(words[0]), say("Its record and log are gone."), 0
        if (action !== undefined) return say(`kriya jobs takes start, logs <id>, stop <id> or forget <id>.\n\n${HELP}`), 1
        const jobs = kj.listJobs()
        say(jobs.length ? jobs.map((j) => kj.jobLine(j)).join("\n") : 'No job is kept running. kriya jobs start --max 6h "<command>" starts one here.')
        return 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof kj.KeptJobError)) throw error
        say(error.message)
        return 1
      }
    }
    case "journal": {
      // H4-14: only the person keeps, drops, forgets or writes an entry
      const journal = await import("../src/journal.js")
      const cwd = process.cwd()
      const [action, id] = args
      try {
        if (["keep", "drop", "forget", "write", "open"].includes(action)) personOnly(`kriya journal ${action}`)
        if (action === "keep") {
          const words = { what: option(args, "--what"), why: option(args, "--why") }
          const kept = await journal.keepEntry(cwd, args[1], words)
          say(`Kept${kept.reworded ? ", reworded by you" : ""}: ${kept.what}${kept.replaced ? " (the entry it replaces is gone)" : ""}`)
        } else if (action === "open") {
          const { text, entries } = await journal.openPage(cwd)
          if (text === undefined) return say(`There is no ${journal.JOURNAL_FILE} in the last commit.`), 0
          say(`${journal.JOURNAL_FILE} as the last commit has it. Someone else may have written it; no agent is told any of it unless you keep an entry.\n`)
          say(text)
          if (entries.length) say("Entries about files here (kriya journal keep <id>):")
          for (const e of entries) say(`  ${e.id}  ${e.what}`)
        } else if (action === "drop") say(`Dropped, and not offered again: ${journal.declineEntry(cwd, id).what}`)
        else if (action === "forget") say(`Forgotten: ${journal.forgetEntry(cwd, id).what}`)
        else if (action === "write") say(`Wrote ${journal.writePage(cwd)}. Kriya doesn't commit it; kriya journal open shows the committed one.`)
        else if (action !== undefined) {
          say(`kriya journal takes keep <id> [--what "…"] [--why "…"], drop <id>, forget <id>, write or open.\n\n${HELP}`)
          return 1
        } else {
          const kept = journal.readJournal(cwd)
          const offered = journal.allOffers(cwd)
          const root = projectRoot(cwd)
          if (!kept.length && !offered.length) say("The project journal is empty. What a session decides is offered here when its turn ends (with decision notes on, as in Standalone).")
          if (kept.length) say(`Kept for this project (${kept.length}):`)
          for (const e of kept) say(`  ${e.id}  ${journal.entryText(e, journal.stateOf(root, e)).replace("reworded by the person", "reworded by you")}`)
          if (offered.length) say(`${kept.length ? "\n" : ""}Offered, not kept (kriya journal keep <id>, or drop <id>):`)
          for (const e of offered) say(`  ${e.id}  ${journal.entryText(e)}${e.untrusted ? "\n                That session read text from outside: read this one with care." : ""}`)
        }
        return 0
      } catch (error) {
        if (!error.personOnly && !(error instanceof journal.JournalError)) throw error
        say(error.message)
        return 1
      }
    }
    case "left": {
      // H4-28: the last session's card is for the person; an agent gets it only by their yes in a new session
      const left = await import("../src/left.js")
      const { JournalError } = await import("../src/journal.js")
      try {
        personOnly("kriya left")
        const write = flag(args, "--write")
        if (args.length) return say(`kriya left takes only --write.\n\n${HELP}`), 1
        const found = await left.leftOff(process.cwd())
        if (!found) return say("Nothing was left open here: the last session that ran a check passed it, or none did."), 0
        if (write) return say(`Wrote ${await left.writeLeft(process.cwd())}. It has no command's output; Kriya doesn't commit it.`), 0
        say(`${left.leftQuestion(found).replace(" Continue from there?", "")}\n\n${left.leftCard(found)}`)
        return 0
      } catch (error) {
        if (!(error instanceof JournalError)) throw error
        return say(error.message), 1
      }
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
      // H4-26: one session's own record on this computer, signed in or not
      if (args.includes("--session")) {
        const { newestSession, readSession, usageText } = await import("../src/session-usage.js")
        const { readServers } = await import("../src/my-mcp.js")
        const named = args[args.indexOf("--session") + 1]
        const asked = named && !named.startsWith("--") ? named : undefined
        const session = asked ?? newestSession(process.cwd())
        const usage = session && readSession(process.cwd(), session, { servers: readServers().map((s) => s.id) })
        if (!usage) {
          say(asked ? `No record of session ${asked} in this project.` : "No session of this project has a record yet: the run record (switch run-record) writes one while a session works.")
          return 1
        }
        say(args.includes("--json") ? JSON.stringify(usage) : usageText(usage))
        return 0
      }
      const device = signedIn()
      const { harness } = await me(device.url, device.token)
      if (args.includes("--json")) say(JSON.stringify({ usedMicroInr: harness.usedMicroInr, capMicroInr: harness.capMicroInr, unpriced: harness.unpriced }))
      else say(`This month: ₹${(harness.usedMicroInr / 1e6).toFixed(2)} of ₹${(harness.capMicroInr / 1e6).toFixed(2)}${harness.unpriced ? ` (${harness.unpriced} not priced yet)` : ""}.`)
      return 0
    }
    case "stats": {
      personOnly("your activity and what it cost")
      const { BY, caveats, csv, RANGES, readLedger, report, statsText } = await import("../src/activity-stats.js")
      const { costsText, readStats } = await import("../src/route-policy.js")
      const after = (flag) => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? "") : undefined)
      const known = ["--range", "--by", "--project", "--model", "--json", "--csv", "--names", "--money"]
      const odd = args.find((a, i) => (a.startsWith("--") ? !known.includes(a) : !["--range", "--by", "--project", "--model"].includes(args[i - 1])))
      const range = after("--range") ?? "30d"
      const by = after("--by") ?? "project"
      if (odd !== undefined || !Object.hasOwn(RANGES, range) || ![...BY, "day"].includes(by)) {
        say(`${odd !== undefined ? `kriya stats doesn't know ${odd}. ` : ""}Usage: kriya stats [--range ${Object.keys(RANGES).join("|")}] [--by ${[...BY, "day"].join("|")}] [--project <name>] [--model <name>] [--json | --csv [--names] [--money]]`)
        return 1
      }
      const ledger = await readLedger()
      const ask = { range }
      const campaigns = (await import("../src/campaigns.js")).campaignTitles()
      const { choices } = report(ledger, { range: "all" })
      for (const [flag, list, what] of [["project", choices.projects, "project"], ["model", choices.models, "model"]]) {
        const name = after(`--${flag}`)
        if (name === undefined) continue
        const hits = list.filter((c) => c.name.toLowerCase() === name.toLowerCase())
        if (hits.length !== 1) {
          say(hits.length ? `More than one ${what} is called ${name}: ${hits.map((c) => c.provider).join(", ")}. Use the page, or --by ${flag}.` : `No activity is recorded for a ${what} called ${name || "(nothing)"}.${list.length ? ` There is: ${list.map((c) => c.name).join(", ")}.` : ""}`)
          return 1
        }
        ask[flag] = hits[0].key
      }
      const out = report(ledger, { ...ask, campaigns })
      if (args.includes("--csv")) process.stdout.write(csv(ledger, ask, { names: args.includes("--names"), money: args.includes("--money") }))
      else say(args.includes("--json") ? JSON.stringify({ ...out, caveats: caveats(out) }) : [statsText(out, { by }), costsText(readStats())].filter(Boolean).join("\n\n"))
      if (args.includes("--csv")) for (const note of caveats(out)) process.stderr.write(`! ${note}\n`)
      return out.state === "damaged" ? 1 : 0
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
      if (action === "on") personOnly("kriya share on")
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
      const agentShell = args[0] !== undefined && args[0] !== "catalog" && agentTyped()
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
        // H4-20: how many paid calls, or how much, one session may make; only ever a limit, each call still asks
        if (action === "limit") {
          if (agentShell) throw new ServersError(`From inside a Kriya session, a spending limit isn't changed here: ${yours}.`)
          const { amountText, parseLimit, SpendError } = await import("../src/connector-spend.js")
          const spend = option(args, "--spend")
          const calls = args[2]?.startsWith("--") ? undefined : args[2]
          let limit = null
          try {
            if (calls !== "off") limit = parseLimit(calls, spend)
          } catch (error) {
            throw error instanceof SpendError ? new ServersError(`${error.message} kriya mcp limit <name> <calls> | off [--spend <amount>]`) : error
          }
          updateServer(target, { limit })
          say(limit ? `${target}: at most ${[limit.calls !== undefined && `${limit.calls} paid call${limit.calls === 1 ? "" : "s"}`, limit.micros !== undefined && `${amountText(limit.micros)} spent`].filter(Boolean).join(" and ")} in one session, from the next call on. Each call still asks you first.${limit.micros !== undefined ? " The amount counts only what the service reports in its answers; the number of calls always holds." : ""}` : `${target}: no limit.`)
          return 0
        }
        if (action === "off" || action === "on") {
          updateServer(target, { enabled: action === "on" })
          say(`${target} is ${action}.`)
          return 0
        }
        if (action === "remove") {
          // Added again, it would have no limit
          if (agentShell && readServers().find((x) => x.id === target)?.limit) throw new ServersError(`From inside a Kriya session, a server with a spending limit isn't removed: ${yours}.`)
          removeServer(target)
          say(`Removed ${target}.`)
          return 0
        }
        // A guessing agent (`show`, `--help`) gets the commands in one reply, not a second guess (2026-12-17)
        const usage = "kriya mcp (list, with each server's tools) | add playwright | add <name> -- <program> [args…] | add <name> --url https://… [--oauth] | login|logout <name> | catalog [<name>] | accept <name> | limit <name> <calls>|off [--spend <amount>] | on|off|remove <name> | trust <name> ask|allow | key <name>"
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
      if (["on", "off", "link", "unlink"].includes(action)) personOnly(`kriya skills ${action}`)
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
      // H4-25: what the context engine leaves out on its own, where the Editing Studio is on
      const env = { ...process.env }
      switchEnv([], env)
      editDefault(env)
      const out = env.KRIYA_EDIT === "on" ? leftOut(process.cwd()) : []
      if (out.length) say(`With the context engine on, ${out.length} kriya-edit skill${out.length === 1 ? " is" : "s are"} left out of this project: it has no video or audio. kriya skills on <name> brings one back.`)
      return 0
    }
    case "verify": {
      const [action, ...rest] = args
      if (["use", "clear"].includes(action)) personOnly(`kriya verify ${action}`)
      if (action === "mutants") {
        // H4-34: a finding, from a throwaway copy
        const since = option(rest, "--since")
        const [{ mutants, mutantsText }, { personRun }] = await Promise.all([import("../src/mutants.js"), import("../src/starter.js")])
        const found = await mutants({ cwd: process.cwd(), ...(since && { from: since }), run: personRun })
        say(mutantsText(found))
        return 0
      }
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
          say(`Verdict: ${verdictText(report)}${report.stale ? " (files changed since the last pass)" : ""}${report.session ? ` (session ${report.session})` : ""}`)
          for (const s of report.steps) say(`  ${s.status.padEnd(7)} ${s.step} (${s.attempts} run${s.attempts === 1 ? "" : "s"})${s.settled ? ", then the check passed" : ""}`)
          if (report.exits) {
            say(`At the end of the turn (${report.exits.mode})${report.exits.stale ? ", before the files changed again" : ""}:`)
            for (const r of report.exits.results) {
              say(`  ${r.state.padEnd(11)} ${r.name}: ${r.why}`)
              for (const line of r.confirm ?? []) say(`              to confirm: ${line}`)
            }
          }
          for (const r of report.runs) say(`  ${r.at} ${r.step}: ${r.status}, exit ${r.exitCode ?? "none"}${r.kind ? `, ${r.kind}` : ""}${r.stalled ? `, stopped: ${r.stalled}` : ""} \`${r.command}\`${r.flaky ? `. ${r.flaky}` : ""}`)
        }
        const steps = json ? [] : personSteps(projectRoot(process.cwd()))
        if (steps.some((s) => s.state === "open")) say(`Also ${waitingText(steps)} (kriya steps)`)
        return report.status === "verified" ? 0 : 1
      }
      if (action === "starter") {
        const cwd = process.cwd()
        const [what, ...more] = rest
        const list = () => {
          const { behaviours, skipped, offers } = readDraft(cwd)
          if (behaviours.length) say("What this project does today, that its check could hold:")
          else say(offers ? "Nothing was run yet that Kriya can hold." : "Kriya found nothing here it can hold on its own.")
          behaviours.forEach((b, i) => say(`  ${i + 1}. ${describe(b)}`))
          if (skipped.length) say("\nLeft out:")
          for (const s of skipped) say(`  ${s.what}: ${s.why}`)
          if (offers) {
            say("\nNot run, because it is your project's own code:")
            if (offers.app) say(`  start \`${offers.app.start}\` and ask it for ${offers.app.paths.join(", ")}`)
            for (const command of offers.commands) say(`  run \`${command}\``)
            say("kriya verify starter start does that, twice each and on this computer only, and adds what holds. Read the script first if it sends or writes anything.")
          }
          say(behaviours.length ? "\nNot a check yet: kriya verify starter use confirms them. add and drop <number> change the list." : '\nkriya verify starter add "<command>" adds one yourself.')
        }
        if (what === undefined) {
          const found = discoverChecks(cwd)
          // lint, a type check or a build say nothing about what an app or a tool does: those are still looked at
          const quiet = found.every((c) => /script "(?:lint|typecheck|build)"$/.test(c.source))
          if (found.length && !(quiet && (await proposeStarter({ cwd, run: personRun })).offers)) {
            say(`This project defines ${found.length === 1 ? "a check" : "checks"} of its own (${found.slice(0, 3).map((c) => c.command).join(", ")}), which prove more than a starter check: kriya verify lists them.`)
            return 0
          }
          if (!found.length) await proposeStarter({ cwd, run: personRun })
          else say(`This project's ${found.map((c) => c.command).join(", ")} don't say what it does. Confirming a starter check makes it the check instead of them.\n`)
          list()
          return 0
        }
        if (what === "start") {
          personOnly("starting the app for a starter check")
          await startStarter({ cwd, run: personRun })
          list()
          return 0
        }
        if (what === "add") {
          const page = option(more, "--page")
          const app = option(more, "--app")
          await addStarter(cwd, page ? { page } : app ? { app, ...(more.length && { paths: more }) } : { command: more.join(" ") }, { run: personRun })
          list()
          return 0
        }
        if (what === "drop") {
          say(`Took out: ${describe(dropStarter(cwd, Number(more[0])))}\n`)
          list()
          return 0
        }
        if (what === "use") {
          personOnly("confirming a starter check")
          const { behaviours } = readDraft(cwd)
          const { root } = useStarter(cwd)
          say(`Confirmed for ${root}, ${starterLabel(behaviours.length)}:`)
          behaviours.forEach((b, i) => say(`  ${i + 1}. ${describe(b)}`))
          return 0
        }
        if (what === "run") {
          const check = confirmedCheck(cwd)
          if (!check?.starter) throw new VerifyError("No starter check is confirmed here: kriya verify starter proposes one.")
          const { exitCode, output } = await runStarter(check.starter, { root: check.root, run: personRun })
          say(output)
          return exitCode === 0 ? 0 : 1
        }
        say(`Unknown verify starter command ${what}.\n\n${HELP}`)
        return 1
      }
      if (action === "scenario") {
        const cwd = process.cwd()
        const { beforeAndAfter, comparison, keepScenario, readScenario, ScenarioError, scenarioOf } = await import("../src/scenario.js")
        if (rest[0] === "keep") {
          personOnly("keeping a scenario as a check")
          const kept = await keepScenario(cwd, rest.slice(1).join(" ").trim() || undefined, { run: personRun })
          say(`Kept. This project's check is now a ${starterLabel(confirmedCheck(cwd).starter.behaviours.length)}, with ${describe(kept)}`)
          return 0
        }
        const app = option(rest, "--app")
        const before = option(rest, "--before")
        const [name, ...steps] = rest
        const scenario = name === undefined ? readScenario(cwd) : scenarioOf({ name, steps, app })
        if (!scenario) throw new ScenarioError('No scenario was replayed here yet: kriya verify scenario "Book a table" open / press "Book" see "Booked" replays one. Put each step in quotes of its own.')
        const result = await beforeAndAfter(cwd, scenario, { run: personRun, before })
        say(comparison(result))
        for (const side of ["before", "after"]) if (result[side].picture) say(`  ${side === "before" ? "Before" : "After"}, to look at: ${result[side].picture}`)
        if (result.after.ok) say("\nkriya verify scenario keep makes it part of this project's check.")
        return result.after.ok ? 0 : 1
      }
      if (action === "named") {
        const root = projectRoot(process.cwd())
        if (flag(rest, "--stats")) {
          say(namedStatsText(namedStats(root)))
          return 0
        }
        const session = option(rest, "--session") ?? latestNamed(root)
        if (rest[0] === "strike") {
          personOnly("striking a named item")
          say(`Struck: ${strikeNamed(root, session ?? "none", Number(rest[1])).text}. Kriya won't look for it again in this session.`)
          return 0
        }
        const { items, copies = [] } = session ? readNamed(root, session) : { items: [] }
        if (!items.length && !copies.length) say("Kriya read no exact names in this project's requests.")
        else say(`Session ${session}:`)
        items.forEach((i, n) => say(`  ${String(n + 1).padStart(2)}. ${i.state.padEnd(8)} ${i.kind === "untouched" ? "leave as it is: " : ""}${i.text}${i.from ? " (from the plan)" : ""}${i.why ? `\n      ${i.why}` : ""}`))
        for (const why of copies) say(`      ${why}`)
        if (items.length) say("\nkriya verify named strike <number> takes one off.")
        return 0
      }
      if (action === "expectations") {
        const { approveExpectations, changedExpectations, sideBySide } = await import("../src/expectations.js")
        const session = sessionHere(process.cwd(), option(rest, "--session"))
        if (rest[0] === "approve") {
          personOnly("approving a changed expectation")
          const done = session ? await approveExpectations(process.cwd(), session, rest.slice(1)) : []
          if (!done.length) throw new VerifyError("No session here has a changed test waiting for you.")
          for (const { path, n } of done) say(`Approved: ${path}, ${n} expectation${n === 1 ? "" : "s"}, exactly as shown. Any further change to it needs your approval again.`)
          say("Now tell the agent to check again.")
          return 0
        }
        if (rest.length) throw new VerifyError("kriya verify expectations shows them; kriya verify expectations approve <hash> accepts one.")
        const waiting = session ? await changedExpectations(process.cwd(), session) : []
        if (!waiting.length) {
          say("No changed test is waiting for you here.")
          return 0
        }
        const apart = waiting.filter((e) => e.kind === "apart")
        const open = waiting.filter((e) => e.kind !== "apart")
        if (open.length) say("The check passes only with these changed. Is this what you asked for?")
        for (const e of open) {
          say(`\n${e.path}  ${e.approved ? "approved by you" : e.kind === "new" ? "a new file; it needs your approval only if a changed test uses it" : `${e.n} expectation${e.n === 1 ? "" : "s"}`}`)
          say(sideBySide(e.places, process.stdout.columns))
          if (!e.approved) say(`  accept exactly this: kriya verify expectations approve ${e.hash.slice(0, 16)}`)
        }
        if (apart.length) say(`${open.length ? "\n" : ""}Not to be approved here. Have the agent put these back, or commit them yourself if you want them:`)
        for (const e of apart) {
          say(`\n${e.path}  ${e.why}`)
          if (e.places) say(sideBySide(e.places, process.stdout.columns))
        }
        return 0
      }
      if (action !== undefined) {
        say(`Unknown verify command ${action}.\n\n${HELP}`)
        return 1
      }
      const check = confirmedCheck(process.cwd())
      say(check ? `Check for ${check.root}: ${check.command} (confirmed ${check.confirmedAt})` : "No check confirmed for this project: with the Kriya loop, work here ends \"not checked\".")
      if (check?.starter) {
        say(`It is a ${starterLabel(check.starter.behaviours.length)}:`)
        check.starter.behaviours.forEach((b, i) => say(`  ${i + 1}. ${describe(b)}`))
      }
      const suggestions = discoverChecks(process.cwd())
      if (suggestions.length) {
        say("\nThis project defines:")
        suggestions.forEach((s, i) => say(`  ${i + 1}. ${s.command.padEnd(28)} ${s.source}`))
        say("\nkriya verify use <number> to confirm one, or kriya verify use \"<command>\".")
      } else say('This project defines no check Kriya recognises; kriya verify use "<command>" sets one, and kriya verify starter proposes one from what the project does today.')
      return 0
    }
    case "stack": {
      const [action, ...rest] = args
      if (["use", "forget"].includes(action)) personOnly(`kriya stack ${action}`)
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
      if (["use", "forget"].includes(action)) personOnly(`kriya gates ${action}`)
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
      personOnly("kriya eval baseline confirm")
      const c = confirmBaseline(process.cwd())
      say(`Baseline confirmed: ${c.metric} = ${c.value} (${c.direction} is better). G-EVAL fails anything worse.`)
      return 0
    }
    case "rules": {
      // Rules v2 (HX13): --personal keeps a confirmed rule for every project; review lists rules unused 60 days
      const personal = flag(args, "--personal")
      const [action, n, ...words] = args
      if (["confirm", "dismiss", "forget"].includes(action)) personOnly(`kriya rules ${action}`)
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
      const number = (v) => v === undefined || /^\d+$/.test(v)
      if (arg === "--data" ? rest.length > 1 || !number(rest[0]) : rest.length || (arg !== "--list" && !number(arg))) {
        say(`kriya undo takes --list, a number, or --data and a number.\n\n${HELP}`)
        return 1
      }
      const time = (at) => at.replace("T", " ").slice(0, 19)
      const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
      const names = (entry) => entry.items.map((i) => `${i.name} (${size(i.bytes)})`).join(", ")
      const saved = listData(process.cwd())
      const offer = (entry) => say(`Kriya saved local data before \`${entry.command}\` (${time(entry.at)}): ${names(entry)}.\nUndo leaves data as it is; kriya undo --data ${saved.findIndex((e) => e.id === entry.id) + 1} puts it back, and saves the present data first.`)
      if (arg === "--data") {
        personOnly("putting local data back")
        const { entry, back, kept } = await restoreData(process.cwd(), Number(rest[0] ?? 1))
        say(`Put back ${back.join(", ")}, as it was before \`${entry.command}\` (${time(entry.at)}).`)
        if (kept) say("What it replaced is saved too: kriya undo --data 1 goes back to it.")
        return 0
      }
      if (arg === "--list") {
        const root = (await trackedRoot(process.cwd()))?.root
        if (!root) throw new CheckpointError("Kriya doesn't track this folder (your home folder or a drive root), so there are no checkpoints.")
        const list = await listCheckpoints(root)
        if (!list.length) say("No checkpoints yet: the Kriya loop saves one before each change the agent makes.")
        else {
          list.forEach((c, i) => say(`  ${String(i + 1).padStart(3)}. ${time(c.at)}  ${c.kind === "undone" ? "(saved by an undo) " : ""}${c.label}`))
          say("\nkriya undo <number> goes back to one; kriya undo goes back one step.")
        }
        if (saved.length) {
          say("\nLocal data, saved before a command that could destroy it (kept 7 days, on this computer only):")
          saved.forEach((e, i) => say(`  data ${i + 1}. ${time(e.at)}  ${names(e)}, ${e.kind === "undo" ? "saved by" : "before:"} ${e.command}`))
          say("\nkriya undo --data <number> puts one back.")
        }
        return 0
      }
      const root = (await trackedRoot(process.cwd()))?.root
      // The last thing that happened was to the data: going back a step in the files isn't what's wanted
      if (arg === undefined && root && saved[0]?.kind === "before" && saved[0].tree === (await snapshot(root))) {
        say("No file changed since the last command that could destroy local data, so the files stay as they are (kriya undo --list has the steps before it).")
        offer(saved[0])
        return 0
      }
      const { restored, changed } = await undo(process.cwd(), { target: arg === undefined ? undefined : Number(arg) })
      if (!changed) say(`The files already match "${restored.label}".`)
      else {
        say(`Back to "${restored.label}" (${changed} file${changed === 1 ? "" : "s"} changed).`)
        say("What it replaced is kept: kriya undo --list shows it as saved by an undo.")
      }
      const data = dataFor(process.cwd(), restored)
      if (data && !saved.some((e) => e.kind === "undo" && e.at > data.at)) offer(data)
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

// Which project a run is for in Video is said by `kriya video run` alone, which an agent's shell is refused (H4-42)
delete process.env.KRIYA_VIDEO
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
      error instanceof DataError ||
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
