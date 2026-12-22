# Kriya Harness (beta)

A Kriya agent on your own machine: it reads and changes files and runs
commands in a folder you choose, and uses your Kriya account's model
allowance. **Built on DeepSeek Harness** (MIT), as a pinned dependency
extended through its documented profile and plugin seams; DeepSeek Harness
itself isn't modified. Read [SAFETY.md](SAFETY.md) first.

Status: alpha (track H, phase H4). Not published to npm yet.

## Use

Needs Node 24.9 or later.

```bash
npm install
node bin/kriya.js login --url https://<your Kriya address>
```

### Standalone Mode (no Kriya account needed)

`npm i -g @kriya-ai/harness && kriya` works with no setup. Signed out,
with `--standalone`, or when Kriya can't be reached (network error, a
timeout, or a 5xx such as a suspended host's 503), Kriya Harness runs every
Harness 2.0 feature on this computer: cartridges, orchestra, gates, critic,
milestones, grounding, explore, the Run strip and the Developer tab. Models
come from **Settings → Models** or the **Developer** tab: your own API keys
(OpenRouter, OpenAI, DeepSeek, Groq, Together, Mistral, or any
OpenAI-compatible endpoint), alone or as your own Orchestration (a head that
plans and reviews, a worker that builds), or a local model
(`kriya --local-model`, Ollama or LM Studio). Keys stay in
`~/.kriya/own-models.json` (mode 600) and go only to their provider.

A Kriya that answers and refuses (401 signed out, 403 paused, 426 update
needed) is never bypassed: kriya says why and runs connected, as before.
`kriya login`, `handoff`, `pull`, `usage`, `daemon` and `serve` need an
account.

| Command | What it does |
| --- | --- |
| `kriya login [--url …] [--no-browser]` | Signs this device in: shows a code, opens Kriya's connect page, waits for you to approve it there |
| `kriya [--mode <mode>] [--no-open] [--port <n>]` | DeepSeek Harness's Web UI on `127.0.0.1`, with Kriya's models |
| `kriya run [--mode <mode>] "<job>" [--json]` | One job; prints the answer; exit 0 done, 1 failed |
| `kriya acp` | The same agent for editors that speak ACP v1 (Agent Client Protocol): your editor starts it and talks over stdin/stdout |
| `kriya handoff ["<note>"]` | Hands this repository's uncommitted work (HEAD must be on GitHub) to your Kriya agent in a cloud workspace; prints the thread's link |
| `kriya pull [<workspace id>]` | Brings a workspace's latest changes back on a new branch `kriya/pull-<id>` at its base commit (default: your last handoff) |
| `kriya serve [folder]` | Lets your Kriya agents' cloud tasks work on this machine, in new subfolders of `<folder>` (default: this folder), while it runs; see SAFETY.md |
| `kriya skills [link <folder> [--only a,b] \| unlink <name> \| off <name> [--everywhere] \| on <name>]` | Lists the `SKILL.md` skills the agent sees in this folder, which are off and the catalog's size; links a folder of skills into `~/.kriya/skills`; turns a skill off for this project (or everywhere) or back on |
| `kriya doctor` | Checks Node, the profiles, the sign-in and the gateway |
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

Intent router (beta, off; `kriya --router`, `kriya run --router`,
`KRIYA_ROUTER=on`): for each request, code (no model call) writes a short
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

**On by default since 2026-11-05 (owner's decision; not measured on a real model):** the loop guard, strict loop, defensive engine, reconnaissance, just-in-time tools and intent router described below, whatever each paragraph's "off" says. Turn one off with its `--no-…` flag or `KRIYA_…=off`; `--defensive` brings the strict loop, so turn off both to drop it.

Loop guard (beta, off; `kriya --loop-guard`, `kriya run --loop-guard`,
`KRIYA_LOOP_GUARD=on`): an agent that stops with plan steps still to do is
sent back (once per step, from the records, never from what it says); a step
stops after the same failure twice with no file changed, or when the check
can't run on this machine, instead of spending all four builders; a builder
that died on an error before changing a file isn't counted as an attempt
(at most twice per step); and a step resumed after a crash starts from its
last recorded failure. No extra model calls of its own; not yet measured on a
real model.

Strict coding loop (beta, off; `--strict-loop`, `KRIYA_STRICT_LOOP=on`; includes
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

Reconnaissance (beta, off; `--recon`, `KRIYA_RECON=on`): `code_outline` lists a
file's symbols, `code_impact` lists what imports it (both by fixed patterns, not
a parser), and one read takes at most 400 lines. Just-in-time tools (beta, off;
`--jit-tools`, `KRIYA_JIT_TOOLS=on`): a step's builder gets browser and reverse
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
(KriyaBench's `--meter` reads it).

Models are Kriya's tiers: `balanced`, `budget`, `escalation`. A session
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
project (its git root). Skills are guidance only; Claude Code hooks and slash commands don't
carry over, and a skill never adds a tool or skips an approval. Skills in a
project's `.dsh/skills` or `.agents/skills`, and in `~/.agents/skills`, are
read too; your Kriya agent's own skills come on top.

### Harness 3.0 (beta): on by default in Standalone, off by default signed in

Kriya Harness 3.0 adds 28 switches on top of 2.6.0. In **Standalone Mode**
(`--standalone` or signed out), all 28 are **on by default** (override any
with `--no-<name>` or `KRIYA_<NAME>=off`). When signed in, every 3.0 switch
stays **off** until offered by Kriya or enabled explicitly (`kriya --side`,
`kriya run --best-of-n "…"`, or `--harness3` for all of them); with all of
them off Kriya behaves as 2.6.0 did. `kriya doctor --features` prints each
switch, whether it's on and whether its self-check passes. In the browser, the
**Kriya features** page shows the same list (with `--steer`), how often each
switch ran this week, and lets you keep a few of them on for this computer
(`side`, `agents`, `commands`, `diagnostics`, `context-engine`, `tool-search`,
`local-memory`, `recall`, saved in `~/.kriya/switches.json`; a flag you pass
still wins).

| Area | Switches |
| --- | --- |
| Modes and commands | `modes3` (Review, Security, Learn, Design, …), `verify-at-end`, `custom-modes`, `kriya-presets`, `commands` |
| Agents and parallel work | `side`, `agents`, `best-of-n`, `swarm2`, `governor`, `mission` |
| Context and tools | `context-engine`, `tool-search`, `tool-repair`, `route-policy`, `diagnostics` |
| Memory and learning | `local-memory`, `recall`, `skill-drafts`, `rules2` |
| Connectivity | `automations`, `hooks`, `cc-compat`, `mcp-oauth`, `review-loop` |
| Records and the interface | `run-record`, `steer`, `activity-ui` |

With `--steer` (3.2.0 interface): a running session's composer says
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
  Fraunces and JetBrains Mono embedded, the brand slots (sidebar mark and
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
