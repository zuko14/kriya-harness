# Kriya Harness (beta)

A coding agent on your own machine: it reads and changes files and runs
commands in a folder you choose, on your own models (an API key, or a local
model) or your Kriya account's. **Built on DeepSeek Harness** (MIT), as a
pinned dependency extended through its documented profile and plugin seams;
DeepSeek Harness itself isn't modified. Read [SAFETY.md](SAFETY.md) first.

Status: beta. Version 3.2.0 is on npm as [`@kriya-ai/harness`](https://www.npmjs.com/package/@kriya-ai/harness);
[RELEASE_NOTES.md](RELEASE_NOTES.md) says what changed. DeepSeek Harness is a
developer preview, and neither it nor Kriya Harness has had a security audit.
CI runs every test on macOS and Linux. On Windows it runs an install check, the
3.x tests and a part of the rest.

## Use

Needs Node 24.9 or later.

```bash
npm install -g @kriya-ai/harness
kriya doctor   # checks this computer
kriya          # opens the agent in your browser, for the folder you're in
```

There are two ways to use it, and you can switch at any time.

### Standalone Mode (no Kriya account needed)

This is what `kriya` starts when you're signed out, with `--standalone`, or
when Kriya can't be reached (network error, a timeout, or a 5xx such as a
suspended host's 503). It needs a model of yours; until there is one, the
app says so. Everything runs on this computer: cartridges, orchestra, gates,
critic, milestones, grounding, explore, the Run strip, the Developer tab, and
the 3.x features listed below. Models
come from **Settings → Models** or the **Developer** tab: your own API keys
(OpenRouter, OpenAI, DeepSeek, Groq, Together, Mistral, or any
OpenAI-compatible endpoint), alone or as your own Orchestration (a head that
plans and reviews, a worker that builds), or a local model
(`kriya --local-model`, Ollama or LM Studio). Keys stay in
`~/.kriya/own-models.json` (mode 600) and go only to their provider.

**Your own paid models have no daily limit until you set one.** Set it where
you add the key, or start with `KRIYA_DAILY_CAP_USD=2` (which wins). It is
counted from the cost the provider reports with each answer: OpenRouter
reports one; a provider that doesn't can't be stopped by it, so set a limit
on its own site too.

A Kriya that answers and refuses (401 signed out, 403 paused, 426 update
needed) is never bypassed: kriya says why and runs connected, as before.
`kriya login`, `handoff`, `pull`, `usage`, `daemon` and `serve` need an
account.

### Signed in to Kriya

```bash
kriya login --url https://<your Kriya address>
```

Approve the device on the page it opens. The agent then uses your Kriya
plan's models, monthly allowance, skills and notes, and you can answer its
approvals on your phone. Your plan must include Kriya Harness; `kriya doctor`
says if it doesn't. The 3.x features are off unless Kriya offers them or you
turn them on. `kriya logout` signs the device out.

### Commands

The main ones; `kriya --help` lists every command and option.

| Command | What it does |
| --- | --- |
| `kriya login [--url …] [--no-browser]` | Signs this device in: shows a code, opens Kriya's connect page, waits for you to approve it there |
| `kriya [--mode <mode>] [--no-open] [--port <n>]` | The app in your browser, on `127.0.0.1` (DeepSeek Harness's Web UI with Kriya's pages) |
| `kriya run [--mode <mode>] "<job>" [--json]` | One job; prints the answer; exit 0 done, 1 failed |
| `kriya acp` | The same agent for editors that speak ACP v1 (Agent Client Protocol): your editor starts it and talks over stdin/stdout |
| `kriya handoff ["<note>"]` | Hands this repository's uncommitted work (HEAD must be on GitHub) to your Kriya agent in a cloud workspace; prints the thread's link |
| `kriya pull [<workspace id>]` | Brings a workspace's latest changes back on a new branch `kriya/pull-<id>` at its base commit (default: your last handoff) |
| `kriya serve [folder]` | Lets your Kriya agents' cloud tasks work on this machine, in new subfolders of `<folder>` (default: this folder), while it runs; see SAFETY.md |
| `kriya skills [link <folder> [--only a,b] \| unlink <name> \| off <name> [--everywhere] \| on <name>]` | Lists the `SKILL.md` skills the agent sees in this folder, which are off and the catalog's size; links a folder of skills into `~/.kriya/skills`; turns a skill off for this project (or everywhere) or back on |
| `kriya mcp`, `kriya mcp catalog` | Your MCP servers, and 21 that were checked against their publisher's own documentation |
| `kriya doctor [--account \| --features \| --tools \| --gates]` | Checks this computer and, signed in, your account. Signed out isn't a failure unless you add `--account` |
| `kriya logout` | Signs out here and revokes the device in Kriya |
| `kriya --version` | Versions of Kriya Harness and DeepSeek Harness |

Modes (`--mode`, default `ask`): `ask` works in this folder and asks before
anything beyond it; `auto` works in this folder without asking and refuses
the rest; `read` changes nothing; `plan` (`kriya run`) answers with a plan
and changes nothing; `full` has no sandbox and asks nothing. Details and
limits in [SAFETY.md](SAFETY.md). In the Web UI, switch with the Permissions
control or `/permission`, and plan first with `/plan`.

The Kriya loop's verify step (H14a; **on by default since 0.2.0**, `--no-loop`
or `KRIYA_LOOP=off` turns it off) gives the agent `kriya_verify`, which runs the check you confirmed
for the project and reports pass, fail, or blocked after 4 failed runs, from
its exit code alone. The agent is told never to say the work passes without
it. `kriya verify` lists the checks the project defines (package.json
scripts, Makefile, cargo, go, pytest…), `kriya verify use <number>` (or a
command in quotes) confirms one, and `kriya verify clear` forgets it. The
tool takes no command, so the model can't change what passing means; the
check runs like any bash command, in the session's folder under its mode's
sandbox. Without a confirmed check nothing runs and the work is "not
checked". Every run is recorded per session in
`~/.kriya/progress/<project>/<session>.md` (never in the project). Without
`--loop` the agent is exactly as before.

A pass covers the files it ran on (harness upgrade U8): each run records a
fingerprint of the working tree (HEAD, the changed and untracked files and
their contents, read without writing anything to `.git`). If files change
after the last pass, the verdict reads "not checked" again, and before the
turn ends the agent is sent back once to run the check again. A pass whose
work changed test or check files (tests, `package.json`, `pytest.ini` and
the like) names them, so you can see a test that was changed to pass.

Plans and steps (H14c, with the loop): for a task with several parts the
agent records a plan with `kriya_plan` (a goal and at most 7 ordered steps,
each with what is true when it's done), then runs each with `kriya_step`. A
step is built by a fresh agent that sees only the goal, the plan and its own
step; the harness then runs the check; on a failure a new builder gets the
check's real output, up to 4 runs, then the step is blocked and the agent
stops. Steps run in order, builders can't plan or run steps themselves, and
a session makes at most 3 plans (a new plan can't wipe out "blocked"
forever). The plan and every run are in the session's progress file. For a
single run, `KRIYA_VERIFY_CHECK="<command>"` in your shell sets the check
without `kriya verify use` (benchmarks use it with the visible tests).

Step checkpoints (H14b, with the loop): before each tool call that can
change files (write, edit, bash and the like), the working tree, tracked and
untracked files but never ignored ones, is saved as a commit on Kriya's own
ref, `refs/kriya/checkpoints/<session>/<n>`. `kriya undo` puts the files
back one step, `kriya undo --list` shows the checkpoints and `kriya undo
<number>` goes to one. Your branches, tags, stash, HEAD and index are never
touched (Kriya stages into its own index file under `~/.kriya`), so it works
mid-rebase too; what an undo replaces is saved first, so an undo can be
undone. Not in Read only, where nothing changes; outside a git repository
there are no checkpoints. The newest 100 per session are kept, and
`refs/kriya/*` isn't pushed by a normal `git push`.

Why these defaults (0.2.0): on KriyaBench's capability tasks with DeepSeek
V4.1 Flash, three runs each, the loop with the turn budget passed 18 of 21
task runs against 14 of 21 without them (every disagreement in its favour;
not yet significant at 95% with this few tasks), at about 1.4× the spend per
passed task. Confirm your project's check (`kriya verify`, then `kriya
verify use <number>`): the gain comes from running it. Full numbers in the
Kriya repository, `docs/kriya-harness/harness_upgradation/BENCHMARK_PLAN.md`.

Turn budget (harness upgrade U2; **on by default since 0.2.0**, `--no-budget`
or `KRIYA_BUDGET=off` turns it off) bounds each turn by code: at most 150 steps (`KRIYA_MAX_STEPS`),
60 minutes (`KRIYA_TURN_MINUTES`) and 10 identical tool calls in a row
(`KRIYA_MAX_REPEATS`). Five steps before the step limit (or at 90% of the
time) the agent is told once to wrap up; at a limit the next step is
refused, so the turn ends "blocked" and `kriya run` exits 1, never
"completed". Each step's builder (`kriya_step`) has its own budget.
With `--no-budget` turns are unbounded, as before 0.2.0.

Kriya's host runs a web application firewall that reads request bodies, and
an agent's conversation (commands, HTML, test code) can look like an attack
to it. `kriya` therefore starts a local relay (loopback only, random port)
between DeepSeek Harness and Kriya: when Kriya says it decodes them, JSON
request bodies go gzip-compressed and base64-encoded, and a firewall block
is reported as "Kriya's host firewall blocked this request (request ID …)"
instead of "API key is invalid". The relay adds no credential and only
forwards the harness API to the Kriya you signed in to. `KRIYA_RELAY=off`
talks to Kriya directly, as before.

Step builders (with the loop, whatever `--no-budget` says) are bounded more
tightly: at most 40 steps (`KRIYA_BUILDER_STEPS`) and 15 minutes
(`KRIYA_BUILDER_MINUTES`) per builder. Eight steps before the limit (or at
80% of the time) the builder is told once to wrap up; at the limit its next
step is refused, a tool call that never returns is cut off a minute later,
and the project's check still runs on what it left (the step result says
the builder was stopped). The Progress tab shows the step being built, the
builder's steps, minutes and latest tool while it works. With no confirmed
check, `kriya_plan` says so at once and builders are told not to spend
steps on open-ended manual QA.

Kept request (beta, harness upgrade U7): `kriya --anchor` or `kriya run
--anchor` keeps every message you send in the session, word for word, in a
late part of the system prompt, which compaction never condenses: a
requirement survives even when the conversation's summary leaves it out.
Only your own messages, never tool output. Without `--anchor` the agent is
exactly as before.

Control Center (`kriya daemon`; needs Kriya's Control Center switched on):
run tasks, health checks, rule decisions, handoff, pull and serve on this
computer from Kriya's `/harness` page or your phone. The daemon long-polls
Kriya and runs each action with the same routines as the terminal. It runs
only in the folder it starts in and each `--folder` you give (never your
home folder, never a path typed in Kriya); Full access and serving work from
Kriya only with `--allow-full-access` / `--allow-serve` (an edit from Kriya only
with `--allow-edit`, or **Allow editing from Kriya** in Remote Control); a task in Ask mode
still sends its approvals to Kriya. `kriya daemon install` keeps it running
in the background (launchd on macOS, a systemd user unit on Linux; logs in
`~/.kriya/daemon.log`); `kriya daemon uninstall` stops it. Every `kriya`,
`kriya run` and `kriya acp` tells Kriya its mode, switches, folder name and
state (never the task), shown under Activity; `KRIYA_BROADCAST=off` turns
that off.

Web UI tabs (right sidebar): **Overview** (this computer, the folder, the
GitHub repository and branch, context and usage, changes, background tasks,
connectors), **Graph** (the plan as a graph, from what really ran), **Progress** (goal → plan → build → verify → done from the
loop's own check runs) and **Preview** (an app on this computer, localhost
only, in a frame).

**Changes** shows every file the agent added, changed or deleted, with its
diff. In a git repository that's against the last commit. In a folder that
isn't one, it's this session's changes since the agent's first change,
including those its step builders made: Kriya keeps its own record in
`~/.kriya/shadow/` (dependency, build and cache folders left out; nothing,
not even a `.git`, is written into your folder; your home folder and drive
roots are never tracked). Checkpoints and `kriya undo` work there too.

With no check confirmed, **Progress** lists the checks the harness found
(also in project subfolders, e.g. `cd benchmarks/app && npm run check`); one
click confirms one, exactly as `kriya verify use` does. A step built with no
check reads "built, not checked": the plan moves on, and nothing counts as
passed.

Intent router (beta, always on): for each request, code (no model call) writes a short
brief into the prompt: the request's intent, the skills of your catalog most
likely to help (BM25 over their names and descriptions) and the tools to
start with, naming only tools the agent has. It hides and adds nothing.

Long tasks on a small window (with `--loop-v2`): the plan's state (goal,
each step's status, the next step, the last check) is kept in a part of the
prompt that compaction never condenses, so the agent keeps its place
however often older turns are summarised.

Agent's browser (beta; **on wherever Google Chrome is installed**, since
2026-11-04; `--no-browser-tools` or `KRIYA_BROWSER=off` turns it off): the
agent tests and reviews apps on
this computer with your installed Google Chrome (headless, its own profile
in `~/.kriya/browser/`): `browser_open`, `browser_read`,
`browser_screenshot`, `browser_click`, `browser_type`, `browser_press`,
`browser_console`, `browser_network`. Only localhost addresses open (never
the Web UI's own port); a link elsewhere is refused before it is sent and
the page stays. In Read only it can open and read, not click or type. The
Preview tab's "Agent's browser" shows the same page live and lets you click,
scroll and type into it.

Loop v2 (beta, off; `kriya --loop-v2`, `kriya run --loop-v2`,
`KRIYA_LOOP_V2=on`): plan steps name the earlier steps they need, so a
blocked step skips only what depends on it; a failed check is classified
(syntax, type, assertion, environment, timeout) and cut to its failing
lines; a pass that changed tests must also pass with the committed tests;
an attempt that fails further from passing is set aside (kept in `kriya
undo --list`); a failure seen twice is proposed as a rule, which the agent
sees only after `kriya rules confirm <number>`. No extra model calls; not
yet measured on a real model. Without `--loop-v2` the loop is exactly v1.

**On by default since 2026-11-05 (owner's decision; not measured on a real model):** the loop guard, strict loop, defensive engine, reconnaissance, just-in-time tools and intent router described here, whatever a paragraph's "off" says. `--no-loop-guard` and `--no-defensive` turn those two off; the others are a permanent part of the loop since 4.0 (`--no-loop` turns all of it off).

Loop guard (beta, off; `kriya --loop-guard`, `kriya run --loop-guard`,
`KRIYA_LOOP_GUARD=on`): an agent that stops with plan steps still to do is
sent back (once per step, from the records, never from what it says); a step
stops after the same failure twice with no file changed, or when the check
can't run on this machine, instead of spending all four builders; a builder
that died on an error before changing a file isn't counted as an attempt
(at most twice per step); and a step resumed after a crash starts from its
last recorded failure. No extra model calls of its own; not yet measured on a
real model.

Strict coding loop (beta, always on; includes
the loop guard): `kriya_plan` takes a task contract (`kind`, `invariants`,
`acceptance`), and a `surgical_bugfix` has at most 2 steps. Each check runs
cheapest first: parsing changed files, then `tsc` when the project has it, then
the tests that import what changed, then your confirmed check. These can only
fail a step: passing still means your check exited 0. A weakened or deleted
test, an added `any`, `@ts-ignore` or empty catch, or a changed invariant is
refused; adding tests is fine. A bug fix must fail on the old code. Two attempts
in a row that break the build undo the step's files, and a blocked step leaves
them as they were (the attempts stay in `kriya undo --list`). Needs a git
repository.

Defensive engine (beta, off; `--defensive`, `KRIYA_DEFENSIVE=on`; brings the
strict loop): a plan of two or more steps needs a `premortem` (failure hypotheses,
each naming the test that proves it can't happen; the blast radius; bad inputs).
Before tests run, added lines are checked for tenant bypasses, SQL built from
strings, money in floats, identity taken from the request and secrets. Tests of
code the change can reach run after its own. Before a pass, the diff is reviewed
for broken callers, changed defaults and promises nobody awaits, and anything new
needs a test with a bad input. All fixed rules, no model; expect false alarms on
about 6% of commits, and minutes of extra tests on heavily shared files.

Reconnaissance (beta, always on): `code_outline` lists a
file's symbols, `code_impact` lists what imports it (both by fixed patterns, not
a parser), and one read takes at most 400 lines. Just-in-time tools (beta,
always on): a step's builder gets browser and reverse
engineering tools only when the step's words call for them, and a hint of the
skills that fit. None of these is measured on a real model.

`kriya verify status [--session <id>] [--json]` reports where the newest
session in this folder stands, with each check run as evidence: `verified`
(every plan step passed), `partial` (passes, but plan steps still open),
`not checked`, `failed` or `blocked`. It exits 0 only when verified.

Model limits (harness upgrade U3): when Kriya reports a tier's context
window and output cap (`GET /models`), the tier declares them to DeepSeek
Harness, capped at a 262,144-token working window, so compaction starts
before a smaller model's window is full; a tier without them keeps DeepSeek
Harness's defaults. When the provider says a conversation is too long,
Kriya answers `context_length_exceeded`, which DeepSeek Harness compacts and
retries. `kriya usage [--json]` prints this month's spend and limit
(KriyaBench's `--meter` reads it). `kriya usage --session [<id>]` and the
**Context** tab say where one session's tokens went, signed in or not: the total is
the provider's, the split by part and by tool is "about" (by characters), and what
can't be split is "not explained". It needs the run record and the context engine.

**Activity & cost** (in the sidebar, beside Run board and Automations) and
`kriya stats` add up every session: tokens and money by project, session, task,
model, role and mode, how tasks ended by their own checks, and when you work, from
today to all time. Money your provider reported, Kriya's estimates and requests
without a price are never one amount, and records that can't be read are said, not
shown as $0. It is part of the run record (`run-record`), works the same signed in
or not, and is counted from the day you have it: older run records add tokens only.
The picture and the table (`kriya stats --csv`) leave out project names and money
until you tick them.
With `route-policy` on, `kriya stats` also says what a verified step cost on each
level; Kriya then won't move a kind of step to a level whose deliveries cost more.

**Campaigns** (in the sidebar, below Run board) and `kriya campaign` run a whole plan,
in several projects at once. Paste the phases, name a document in the project, or give
a goal and let a session write the plan. Kriya reads what each phase may change and
what the project shares (imports, packages, database, ports, CI), draws which phases
must wait and which can run side by side, and says why; you can only make it stricter.
Nothing runs before you start it. Then each phase runs in a fresh session in its own
copy, its check runs on exactly what would be joined, and the next one gets a short
handoff made from checked facts, not from the conversation. What fails, reaches a
limit, changes other files or changes tests waits for you, and so does what depends on
it; the rest goes on. The result is a new branch, `kriya/campaign-<id>`: yours isn't
touched, nothing is merged or pushed. While work runs the computer is kept awake
(never with a closed lid, nor below the battery level you set). It is part of
`automations`; `kriya campaign help` lists the commands.

Signed in, models are Kriya's tiers: `balanced`, `budget`, `escalation`. A session
starts on `balanced`, or on the best tier your plan allows. Your plan decides
which are allowed and its monthly limit, and the model picker offers only
those (read from Kriya when `kriya` starts; restart it after a plan change).
A session saved on a tier your plan no longer has shows "Select model":
pick one of your plan's tiers and carry on.

Skills: any folder of `<name>/SKILL.md` skills works, including the ones
written for Claude Code (superpowers, ponytail, ECC), without conversion:

```bash
kriya skills link ~/.claude/plugins/cache/ponytail/ponytail/<version>/skills
kriya skills
```

The agent sees a catalog (each skill's name and description) and loads a
skill when it needs it; type `/<name>` to use one directly. In the browser
(`kriya`), the **Skills** page in the sidebar lists every skill the agent
sees, where it comes from and what the list costs per request. It edits the
skills you own (each save is checked by DeepSeek Harness's own parser and
undone if the agent couldn't read it), turns a linked skill into your own
copy (its source stays untouched), creates new ones and unlinks.
`node scripts/skill-eval.js` measures automatic selection on the real
client (it spends your allowance). The catalog goes
with every request, so turn off what a project doesn't need: each row on
the Skills page has a switch (on, off in this project, off everywhere;
`kriya skills off <name>` in a terminal), and the page shows what the
list costs and what the skills that are off save. A skill that's off is
out of the agent's list, its `skill` tool and `/name` in every profile
(browser, `kriya run`, editors), from the agent's next step; its files are
never touched. Switches live in `~/.kriya/skill-switches.json`, per
project (its git root). Skills are guidance only: a skill never adds a tool or skips an
approval. Claude Code's hooks and slash commands come over only when you
import them (`kriya hooks import`, `kriya commands import`). Skills in a
project's `.dsh/skills` or `.agents/skills`, and in `~/.agents/skills`, are
read too; your Kriya agent's own skills come on top.

### Harness 3.x (beta): on by default in Standalone, off by default signed in

Kriya Harness 3.0 adds 28 switches on top of 2.6.0. In **Standalone Mode**
(`--standalone` or signed out), all 28 are **on by default** (override any
with `--no-<name>` or `KRIYA_<NAME>=off`). When signed in, every 3.0 switch
stays **off** until offered by Kriya or enabled explicitly (`kriya --side`,
`kriya run --best-of-n "…"`, or `--harness3` for all of them); with all of
them off Kriya behaves as 2.6.0 did. The features added since work the same way,
except that `auto-safety` and `shell-offline` are off in Standalone too.
`kriya doctor --features` prints each switch as `kriya` starts it on this
computer, and whether its self-check passes. In the browser, the
**Kriya features** page shows the same list (with `--steer`), how often each
switch ran this week, and lets you keep a few of them on for this computer
(`side`, `agents`, `commands`, `diagnostics`, `context-engine`, `tool-search`,
`local-memory`, `recall`, saved in `~/.kriya/switches.json`; a flag you pass
still wins).

| Area | Switches |
| --- | --- |
| Modes and commands | `modes3` (Review, Security, Learn, Design, …), `verify-at-end`, `kriya-presets`, `commands` |
| Agents and parallel work | `side`, `agents`, `best-of-n`, `swarm2`, `governor`, `mission` |
| Context and tools | `context-engine`, `tool-search`, `tool-repair`, `route-policy`, `diagnostics` |
| Memory and learning | `local-memory`, `recall`, `rules2` |
| Connectivity | `automations`, `hooks`, `mcp-oauth`, `review-loop` |
| Records and the interface | `run-record`, `steer`, `activity-ui` |
| Added in 3.1 | `compact-controls`, `settings-panel`, `hooks-v2`, `web-browse`, `inline-ui`, `github-write`, `sidebar-more`, `clear-command` |
| Added in 3.2 | `decisions`, `blind-review`, `toolchain`, `long-jobs`; opt-in: `auto-safety`, `shell-offline` |

Since 4.0 there are 67 switches, not 77. `strict-loop`, `recon`, `jit-tools`,
`router`, `devenv`, `pruner` and `plan-todos` are always on, as they were by
default; `custom-modes` is part of `modes3`, `skill-drafts` of `rules2` and
`cc-compat` of `run-record`. Their old flags and `KRIYA_…` variables keep
working, off included, until 5.0, and Kriya says so once when you use one.

With `--steer`: a running session's composer says
"Enter queues · ⌘↵/Ctrl+Enter steers"; a Design session's plan opens in a
**Plan** tab where you comment on any section or step, see each version and
**Approve and build** it; Review and Security findings open in a **Findings**
tab (findings whose file or line doesn't exist are dropped and counted), each
group sent to a new session with **Address**; the **Changes** tab gets a
**Rewind** timeline (Files only, Conversation only, or Both; what a restore
replaces is kept on `refs/kriya/undone`) and comments on diff lines. In an
editor, ACP has no mode picker: `kriya acp --work <mode>` sets the work mode
for every session of that editor.

KriyaBench v3 (`node bench/v3/cli.js`) is the benchmark these switches are
judged by: 126 fixture tasks with hidden checks (Core 80, Small 30, Long 10,
Parallel 6). `dry-run` proves the runner with scripted agents for free; paid
arms need the owner's go-ahead and budget.

### No tests yet, what you named, and local data (4.0): on in Standalone, off by default signed in

- **A starter check** (`kriya verify starter`): for a project with no tests, Kriya
  looks at what it does today, twice, and proposes what to hold: pages that open
  with no console error, what a script prints, what a small local server answers.
  It runs by itself only scripts whose whole code just computes and prints;
  `kriya verify starter add "<command>"` adds anything else, `drop <number>` takes
  one out, and `kriya verify starter use`, which only you can run, makes them this
  project's check. Everything stays on this computer, and an app isn't started
  while the project's env files point at a hosted database. A pass reads "starter
  check: N behaviours", never "verified". In a session (`--auto-check`) the
  behaviours are taken before the first change and you're asked once.
- **A changed expectation** (`kriya verify expectations`): when the work passes only
  because a test changed, the check fails, and you see each changed test, old beside
  new, there or in the **Progress** tab. `kriya verify expectations approve <hash>`
  accepts exactly that change to that file; one more changed character needs a new
  approval, and only you can give it. The work then reads "verified with N
  expectations you approved", never "verified". A test that was deleted, skipped or
  weakened, and the check's own settings, are listed apart and can't be approved.
- **What you named must exist** (`--blind-review`): names, signatures and paths
  written as code in your request or the approved plan, and what you said not to
  touch, are checked by code when the agent finishes, as is a new function that
  repeats a helper the project has. A finding sends the agent back once; it never
  fails the work. `kriya verify named` or the **Progress** tab shows the list, and
  you can strike a line. `kriya verify named --stats` counts, on this computer, what
  became of the findings: repaired, struck or left. Left doesn't mean the finding
  was wrong.
- **Undo for local data** (`--loop-v2`): before a command that would reset, drop or
  delete a local database (the one you confirmed with `kriya stack use --db`, or a
  SQLite file git ignores), Kriya saves it, or says "no snapshot" and why before the
  command runs. `kriya undo --data` puts it back and saves what it replaces first.
  Copies hold your real data: they stay in `~/.kriya/data`, readable by you only, at
  most 200 MB each, the last 10 per project for 7 days. Hosted databases are never
  touched. Covered: SQLite and Postgres.

### Project journal and ready worktrees (4.0)

- **Project journal** (`kriya journal`, and the **Progress** tab): when a turn ends, what
  the session decided, rejected and why is offered to you. Nothing is kept until you
  choose **Keep**. A later session that works on the same files is told; when the code
  an entry is about is gone, the entry is marked stale. `kriya journal write` puts it in
  `.kriya/journal.md`; Kriya never commits that file. Keep an entry in your own words
  with **Reword**, or `kriya journal keep <id> --what "…" --why "…"`. `kriya journal open`
  shows the committed page, a teammate's say, as text: no agent is told any of it
  unless you keep an entry.
- **Where you left off** (`kriya left`): when the last session stopped with steps open
  or a check failing, a new one asks you once whether to go on from there. Only your
  yes gives it a short card: goal, steps, the failing test, decisions, files.
  `kriya left --write` puts it in `.kriya/left.md` for a teammate, without any
  command's output.
- **Memory that fits the work** (`kriya memory`, the **Memory** page): a session's first
  message decides which confirmed notes come first; the rest keep half of the room.
  A note about files, names and packages that are all gone isn't sent, notes that
  contradict each other are shown side by side, and you decide. `kriya memory always <n>`
  sends one first to every session.
- **Ready worktrees** (`.kriya/worktree.json`, `kriya worktree`): Swarm, Best-of-N,
  automations and worktree agents work in copies of your project. With a recipe, each
  copy gets its own ports, database name and setup, so several can run at once:

  ```json
  {
    "prepare": "createdb {db} && npm run migrate",
    "cleanup": "dropdb --if-exists {db}",
    "env": ["PG_PASSWORD"],
    "set": { "PORT": "{port}", "DATABASE_URL": "postgres://app:{PG_PASSWORD}@localhost/{db}" },
    "checks": ["npm test"]
  }
  ```

  Add `"install": "npm ci"` when a copy needs its own `node_modules`; otherwise it uses
  yours through a link it can't write to. It runs only after you confirm it with
  `kriya worktree confirm <id>`, and any change to the file takes that back. `env` lists
  names only: the values come from your shell or the project's `.env`, and never reach a
  model. With `checks`, setup is left out when the project's check runs none of them.
  The commands can write only in the copy and the temp folder, but they can use the
  network. A cleanup that fails, or that a crash cut off, is tried again at the next
  start; `kriya worktree` shows it.

### Shared setup, linked repositories and kept jobs (4.0)

All three are commands you type; a session can't use them for you, and nothing is on until you do.

- **Project pack** (`kriya pack`): `kriya pack write` puts what you confirmed for a project
  in `.kriya/pack.json`: the check, the gates' commands, the local app and services, your
  rules, and the hash of the hooks file you trusted. You commit it. A teammate who clones
  it gets nothing until they read it and accept its exact bytes
  (`kriya pack accept <sha256>`); one changed byte asks again and shows the change. It
  can't hold a password, a key, an approval, a mode or a permission: any key Kriya doesn't
  know is refused. A database address keeps `{password}` in its place, and each person
  adds their own. No account or network is needed.
- **Linked repositories** (`kriya link`, `kriya change`): a session works in its own
  repository only. When one change needs two, such as an API and its client, link them by
  the file both keep a copy of:

  ```bash
  kriya link add ../client --shares openapi.json=src/api.json
  kriya change start "feat: rename userName to name"
  kriya change run <id> api "Rename userName to name"
  kriya change check <id>
  kriya change pr <id> --yes
  kriya change land <id> api
  ```

  Each part has its own worktree and must pass its own repository's confirmed check, and
  the shared files must fit: a field the client uses and the API no longer has fails the
  change, also when both checks are green. JSON is compared by name (OpenAPI, JSON Schema,
  a contract file); any other file must be the same on both sides. Parts land in a set
  order; `land` refuses one that is early and says what would break, and `show` says which
  parts are in and whether that state is safe. Kriya opens draft pull requests and never
  merges. "Safe" speaks of the shared files only, not of how the two behave together.
- **Kept jobs** (`kriya jobs`, macOS and Linux): `kriya jobs start --max 6h "npm run train"`
  goes on after Kriya and the terminal close. It always has an end, at most 72 hours. It
  can write only in the project and the temp folder, can use the network, and gets none of
  your shell's secrets. It stops at `--max`, or when the folder grew by more than `--disk`
  (10 GB unless you say), with everything it started. List, read or stop it from any
  terminal, or with `/jobs` in a session (with `--long-jobs`). After a restart it reads
  "ended", never "running"; it isn't started again. Not offered on Windows yet.

### Connectors that spend, and the files they make (4.0)

For your own MCP servers, such as fal or Higgsfield. All optional, and separate from the Editing Studio.

- **A limit for one session.** `kriya mcp limit fal 5` allows at most five paid calls in a session; `--spend 2.50` adds an amount, `off` removes it. The MCP page has the same fields. Each paid call still asks you first, and the question says "paid call 2 of at most 5" and the service's own price when it offers one. Past the limit, the call is refused without asking. The amount counts only what the service reports in its answers, so the number of calls is the limit that always holds. Setting a limit on a server Kriya doesn't know marks it as one that spends, so it always asks. Only you can change a limit, never a session's own shell.
- **Waiting for a job** (with `--long-jobs`). When a service answers "queued", Kriya looks at the job itself, for at most 10 minutes, with that server's own tools that only look. The model isn't called while it waits, and the job isn't started twice.
- **Files** (with `--inline-ui`). Pictures, video and sound a paid call makes are saved in the project's `kriya-media/` folder, which git ignores, and shown under the answer. Kriya names them and never replaces a file. Only https addresses on the public internet are fetched, checked again at every redirect, with no key or cookie sent. SVG and HTML are never saved. At most 8 files and 500 MB per call, 200 MB each; a file too large to show is listed with its size.

### Video (4.0)

**Video** in the sidebar has two tools that share nothing: no projects, no memory, no connectors, no sessions.

- **Video Agent.** Open the folder your footage is in, write what the video should be, and an ordinary Kriya session makes it with the tools on this computer (FFmpeg, Whisper, Chrome, Motion Canvas, Manim). The page shows your clips as one strip with what `ffprobe` says of each, what is installed and the command for what isn't (Kriya installs nothing), your sessions with their tokens and cost, and what they made.
  - **Styles and notes** are how you like your videos: words and numbers, never someone else's pictures. Only what you confirmed goes with a session. What an agent writes waits for you, and is marked when that session had read the web or a connector.
  - **Connectors** added here are for Video only and ask before they act; your coding sessions can't see them, and Video can't see yours unless you let it use one. Each says in one word how it is (Ready, Needs sign-in, Local app not detected, Disabled, Over limit, Unreachable, Error), and "Test it" asks for its tools without using one.
    - *Verified official* (with `--mcp-oauth`; Standalone has it on): Blender, Descript, OpusClip, Agent Opus, invideo, Eddie AI, Tella, HyperFrames, JSON2Video, Creatomate, Shotstack, Scriptivox, VideoDB, Cloudglue, Cloudinary, Envato, fal and Higgsfield. Checked at the maker's page, not signed in to by us.
    - *Official, by hand*: DaVinci Resolve Studio 21.1, ChatCut Desktop and ElevenLabs, with the steps.
    - *Unofficial*: bridges other people wrote for Resolve, Premiere Pro, After Effects, CapCut and Final Cut Pro. Kriya hasn't run them. Read one before you add it: it runs as you.
    - *Your own*: any MCP server, by address or command, with a limit on paid calls if you like.
    - A checklist for five kinds of video says what goes together and what you have. It adds nothing by itself.
  - **A new session** starts on the model, the way of working and the connectors you pick, with its own limit on paid calls. A project remembers them. Your coding sessions keep their own defaults.
  - **Guides** come from a folder on this computer: a Claude Code plugin or a folder of skills. You see what is in it first; nothing in it is run, and Kriya never downloads one.
  - **Your footage is only read.** What was there when a session began can't be written, moved or deleted by it: the file tools refuse, and so does the system sandbox around its commands on macOS and on Linux with bubblewrap. On Windows, on Linux without it and in Full access only the names in a command are checked, so keep a copy.
  - A long video can go to **Campaigns** as a draft of phases.
- **Editing Studio** is the separate timeline editor, opened from here. Its own row in the sidebar is gone while Video is there. It runs on Macs with Apple silicon and Windows x64; elsewhere the page says so, and Video Agent works in full.

`kriya video` does the same from a terminal (`kriya video help`). It is refused in a session's own shell. Video is part of the run record (`run-record`).

### Your steps, same as CI, where to look first, what was sent (4.0)

- **Your steps** (`kriya steps`, with `--deploy`): when Kriya refuses something only
  you may do (a hosted migration, a secret, a DNS record, a merge), it becomes a
  step that stays until it's done, in any session: why, the exact command, what to
  check before, and a look after it that only reads. `kriya steps check` or **Look
  again** in the **Progress** tab looks; the work reads "waiting for you: X of Y"
  until then. Where nothing can be looked at, a step you close reads "you said it's
  done", never "verified". Kriya never runs one of these commands. `gh secret set` and
  `delete` are among them: the look lists secret names only, and a value written into
  the command isn't kept in the step.
- **Same as CI** (`kriya ci`, and before a push with `--repo-tools`): the project's
  GitHub workflows are read and compared with this computer: runtime versions,
  operating systems, commands CI runs that you haven't run on these files, and the
  names (never the values) of its variables. It offers to run what's missing, and
  lists what it can't read as "not compared". The project's own reusable workflows
  and composite actions (`./…`) are followed, four deep; nothing is downloaded. It
  warns that CI also runs another
  system; it can't tell you what would fail there.
- **Where to look first** (`kriya look`, the **Changes** tab with `--steer`, and pull
  request texts): your changed files in order, by facts only: lines no test ran (from
  your own coverage output; without one it says "coverage unknown"), how many files
  depend on them, and sign-in, money, migrations and deletions. No part is ever
  called safe. A rename that changed nothing else in a JavaScript, TypeScript or Python
  file is named, with the files that have more than the rename. A changed comment or
  layout counts as more. In pull request texts this line needs `--steer`.
- **Release notes** (`kriya notes --since v1.2.0`, `--write` for a file): the commits
  since a tag, by type, each with what Kriya's checks said about exactly those files,
  or "not checked by Kriya", and the breaking changes. It commits and publishes nothing.
- **What left this computer** (`kriya sent`, and the **Progress** tab): which project
  files went to which model or connector, by name, hash and time, never their
  content. The record stays in `~/.kriya/egress` and is deleted with the session. It
  covers model requests and connector calls, not what a command with network access,
  a push, web search, the web browser or an outside builder sends by itself.
- **Never send** (`kriya sent never add <path>`, only you can run it): tools refuse
  that file or folder, and its text, also from git history and also as base64 or hex,
  is taken out of every result and request, helpers' too. On macOS, and on Linux with
  bubblewrap, programs the agent starts can't open it either. Elsewhere, and with full
  access, a program that compresses, encrypts or otherwise rewrites the text before
  printing it could still get it through. It catches accidents; the sandbox is the
  wall. File names may still appear.

### Show me it works, still working, what changed, new packages (4.0)

- **Show me it works** (`kriya verify scenario`, and in a session with `--auto-check`):
  say what should happen in plain steps, and code replays them in a browser, on the
  version before the change and on the one now, with a picture of each.

  ```bash
  kriya verify scenario "Book a table" 'type "Asha" into "Name"' 'press "Book"' 'see "Booked for Asha"'
  ```

  In a session the agent proposes the steps and you agree to them first. Whether it works
  is what the browser saw, never what the agent says. Add `--app "node server.js"` for an
  app that takes its port from `PORT`. `kriya verify scenario keep`, which only you can
  run, makes it part of the starter check. It opens only this project's pages and types no
  passwords. In a session, with a confirmed `.kriya/worktree.json`, both versions of an app run
  in copies the recipe set up, each with its own packages and data; otherwise the earlier
  version uses the packages and local database you have now, and the answer says so.
- **Still working?** (`kriya release recheck`, the **Progress** tab, with `--deploy`): the
  checks a production deploy passed are asked again an hour, a day and a week later, while
  Kriya is open on this computer. A check that ran late says how late; one nobody ran says
  "missed" or "not re-checked", never "fine". It looks at the address that was deployed,
  with GET requests only.
- **What changed?** (`kriya changed --since 3d --log app.log`; the agent has it with
  `--deploy`): commits, merges, migrations, package versions, environment variable names,
  deploys and a log's first error, in the order they happened. It gives the order, not the
  cause, shows no values, and names every source it couldn't read.
- **New packages** (with `--toolchain`): before the agent's shell adds a package that isn't
  in your lockfile, Kriya asks the registry about it and stops to ask you when it doesn't
  exist, is a letter from a well-known name, is younger than 30 days, runs code when it's
  installed, or has no usual open licence. In Auto, and for a helper, it is refused with
  the facts instead. What a package itself depends on isn't looked at.

### Domain depth (Session 1B): on in Standalone, off by default signed in

- **Tools on this computer** (`--toolchain`): one quick look at which tools
  of your project's domains are installed, told to the agent before its first
  request, so it doesn't spend turns finding out. It reads names and versions
  only, runs nothing slow, installs nothing, and warns when a data store in
  the project's env files points off this computer. `kriya doctor` shows this
  project's tools; `kriya doctor --tools` all sixteen domains and how to get
  what's missing.
- **Long commands** (`--long-jobs`): a background command (training, a native
  or container build, a full end-to-end run) is read back as elapsed time,
  exit code, progress, metrics, errors and the last lines, with the path of
  the full log. A command that would leave a process nobody can stop (nohup,
  setsid, a trailing `&`) is refused, with the way to do it.
- **What runs on this computer** (`kriya stack use`): beside the app and the
  database, local services, a local cluster, a data and an artifact folder and
  a simulator. Only this computer is accepted, never a hosted address.
- **Gates**: `kriya gates use data` also checks keys, nulls, row counts,
  personal data and rows shared by train and test; `eval` takes limits, an
  artifact and a repeat run; any gate takes `--timeout-min`.
  `kriya doctor --gates` proves one detector per domain here.

## How it's put together

- `bin/kriya.js` signs in, prepares the Kriya profiles in `~/.kriya`
  (`DSH_HOME`) and starts DeepSeek Harness's own launcher with
  `--profile kriya`, `--profile kriya-run` or `--profile kriya-acp`.
- `bundle/cordis.patch.yml` is the "kriya" bundle each profile (`kriya`,
  `kriya-run`, `kriya-acp`) stacks on `dsh-base`: the Kriya gateway as the
  only model route, Kriya's `balanced` tier as the default (for ACP
  sessions too), and DeepSeek's account, models, web search and telemetry
  rows disabled.
- `plugins/brand/` is the Kriya look for the Web UI ([DESIGN.md](plugins/brand/DESIGN.md)):
  Kriya's palette through DeepSeek Harness's theme token layer, Geist,
  Newsreader and JetBrains Mono embedded, the brand slots (sidebar mark and
  name), the start screen where the K is stitched in, and Kriya's tab title
  and icon. The bundle turns DeepSeek's official brand row off. Edit
  `plugins/brand/src/client.js`, then `npm run build:brand`.
- `plugins/projects/` is the **Projects** page in the sidebar: the folders
  on this computer that look like projects (a `.git`, `package.json`,
  `pyproject.toml`, `Cargo.toml`, `go.mod` and similar) in `~/Developer`,
  `~/Projects`, `~/code` and the other usual places, one level of group
  folders deep, plus the folder you started `kriya` in. **Open** makes the
  folder a workspace and starts a session there. macOS asks before an app
  reads Desktop, Documents or Downloads, so those are searched only when
  you name them: `KRIYA_PROJECT_ROOTS=~/Documents:~/work kriya`. Read-only;
  it lists names, paths and times.
- One product, one language: the bundle turns off DeepSeek Harness's
  Creator mode (which writes DSH plugins), its Plugins page and Settings →
  Built-in plugins, and the brand plugin pins Kriya's English (`en-IN`, a
  language pack over DSH's English with Kriya's own words where DSH names
  itself); DSH's 中文 is not offered.
- `plugins/changes/` is the **Changes** tab in the right sidebar (next to
  DeepSeek Harness's own Workspace files, Terminal and Browser): every file
  changed in the session's folder against HEAD (staged, unstaged and
  untracked, renames and binaries too) with lines added and removed, and
  each file's diff, refreshed every few seconds while it's on screen.
  Read-only; the browser names a session, never a folder, and a diff is
  only made for a file git lists as changed.
- `contract/contract.json` is the Kriya Harness API contract, copied from
  the Kriya repository ([contract/SOURCE.md](contract/SOURCE.md)).
- `plugins/approvals/` sends DeepSeek Harness's approval questions to Kriya
  too: answer in the local prompt or in Kriya on your phone, and the first
  answer wins. With no answer from either (Kriya unreachable, the request
  expired), the action is refused. In `kriya run` the phone is the only
  place to answer.
- `plugins/mirror/` sends a summary of each turn (its answer and the tools
  it used) to a thread in Kriya, so your phone shows progress, but only
  when you turn the mirror on for this computer in Kriya (Account →
  Devices). "Full" also sends each tool's arguments and output. Turns wait
  in `~/.kriya/mirror-queue.json` while Kriya is unreachable.
- `plugins/kriya-tools/` brings your Kriya agent's skills into the harness
  (your own local skills win a name) and two tools: `kriya_memory_search`
  for its notes and `kriya_memory_save`, whose notes stay unconfirmed
  until you confirm them in Kriya.
- `plugins/kriya-handoff/` is `kriya handoff` and `kriya pull`. The patch
  is the working tree against HEAD (untracked and binary files included,
  ignored ones left out, your index untouched), sent with its sha256; the
  cloud workspace starts from GitHub at HEAD and applies it. A pull checks
  the sha256, needs a clean tree and changes nothing if the patch doesn't
  apply.
- `src/world.js` is `kriya serve` (H10, HD-12): one outbound WebSocket to
  kriya-relay, whose frames go to track C's own runner
  (`src/runner.bundle.js`, generated from the Kriya repository's
  `runner/index.ts`; the rebuild command is its first line), one per
  workspace, each in its own fresh subfolder.
- `kriya acp` is DeepSeek Harness's ACP app (`dsh-acp-app`) with the same
  Kriya bundle: sessions start on Kriya's `balanced` tier (the editor's
  model picker lists Kriya's three tiers only), with the same tools,
  skills, memory, phone approvals (the editor's permission prompt and your
  phone; first answer wins), mirror and permission defaults as `kriya`.
  Stdout carries only protocol frames; kriya's own messages go to stderr.

## Develop

```bash
npm install
node bin/kriya.js      # the working copy, in place of the installed kriya
npm run test:fast      # the quick part of the tests while you work
npm run check          # exact pins, notices and theme build current, all tests
npm run build:brand    # rebuild plugins/brand/client.js (fonts inlined)
npm run release:check  # the release gate: pins, licenses (allow-list or a decided exception), notices
npm run sbom           # the release's SBOM (CycloneDX JSON) on stdout, from the lockfile
npm run dump-config    # re-record expected/*.dump.yml after a reviewed DSH bump
npm run notices        # regenerate THIRD_PARTY_NOTICES.md from the lockfile
```

Tests use `tests/fake-kriya.js` on `127.0.0.1` and boot the real, pinned
DeepSeek Harness; nothing reaches a real Kriya or model provider.

Upgrading DeepSeek Harness: change only the version, run `npm run check`,
review the `expected/` diff from `npm run dump-config`, record the result.
A package outside the license allow-list needs an owner decision recorded in
`notices-exceptions.json` for its exact version and license; the release
gate fails on a new version, a changed license or a stale exception.
