# Kriya Harness release notes

## 4.1.1

Core reliability patch release on top of 4.1.0 (PR #56, `213d922`) fixing five
bugs surfaced in a live paid-model session (`bd7caf33`) — zero new runtime
modules, zero new switches (**67** unique), zero DSH edits, zero dependency
changes, Editing Studio untouched.

### What changed

- **Gateway `402` fail-fast & clean reporting (`src/gateway-proxy.js`):**
  Parses OpenRouter `402` JSON structurally so `in_flight_budget_exhausted`
  inside `previous_errors` no longer triggers retries on `weight_exceeds_budget`
  or credit refusals; bounds true settling retries to 4 per key/minute with a
  4 s maximum wait (avoiding ~122–130 s sleeps that expired prompt KV caches);
  emits one terminal `report()` per `402` while preserving `pause()` behavior.
- **Monorepo `onOriginals` intact packages & `pnpm` symlinks (`src/verify.js`):**
  Validates paths before scanning packages, preserves untracked workspace
  packages intact (including sibling `tsconfig.json`/configs and valid internal
  `pnpm` symlinks via `realpathSync.native` checked against `safeRealpath`),
  and drops broken or escaping links.
- **Safe temporary `cd`/copy handling (`src/data-undo.js`):**
  Allows harmless `/tmp` copies (e.g. `cd /tmp && mkdir -p ... && cp ...`) and
  safe `mktemp` cleanup when no project SQLite DB exists, while keeping
  destructive SQLite and outside-scope protections intact.
- **Honest builder interruption reporting (`src/loop.js`):**
  Uses real step/token/cost activity and `402`/credit refusal detection so a
  builder that ran steps or spent money is never reported as stopping before
  changing any file.
- **Decision-replay tool boundary closure (`plugins/loop/index.js`):**
  Calls `step("final", status)` on every tool boundary exit (`ok`, `reject`,
  `block`, `error`, `abort`, and cancelled `grant` as `"stopped"`).
- **Full harness-root confinement & short sandbox helper (`plugins/keyguard/index.js`, `src/starter.js`, `src/scenario.js`):**
  Guards the harness package root (excluding `node_modules`) while keeping
  ordinary user workspaces readable, and replaces the ~7.4 KB base64 command
  line with an exclusive SHA-256-verified temporary workspace helper (`558`
  chars for typical args) removed in `finally`.

## 4.1.0

Hardening, integrity, accounting, evidence, Video Agent delivery, rollout
isolation, and cross-platform CI release on top of 4.0.1 (PR #54, `7dd6f42`) —
zero DSH edits (`@deepseek-ai/dsh@0.2.1-rc.5`, `113/113` seams), zero new
runtime dependencies, switch count unchanged at **67** (unique names and env
keys), Editing Studio untouched.

### Upgrade note (`F-07`)

Before upgrading to `4.1.0`, stop hosts, preserve work, and finish or
reconcile any unresolved legacy campaign copies on `4.0.1`. `4.1.0` reports
affected paths and refuses to advance or remove legacy records automatically.

### What changed (`HXR-312–506`)

- **Session, monorepo & budget foundations (`HXR-312–375`):**
  Marathon / large-window launch overlay (`bundle/large-window.patch.yml`,
  `240k`/`64k` defaults for `>= 524,288`-token own models with context engine
  on; base bundle and default dumps unchanged); bounded shell output; prefix
  cache accounting with `inputSchema`; unpriced/aborted ledger preservation;
  role guidance, lean skill catalog, and `tool_search` recovery; monorepo
  verification separation (`src/syntax-evidence.js` pinning Node `24.22.0`
  and `24.9.0` Acorn/Amaro hashes); Budget & Limits web UI and strict project
  spend ceilings (`src/budget-settings.js`, loopback/origin/header checks).
- **Wave 1 (`HXR-376–409`) — Guard & verification integrity:**
  repeated destructive command denial, workspace/compiler inputs, required
  checkpoints, disposable originals (`onOriginals`), private source/rule
  guards, stale Git and red/targeted evidence separation, check vs gate vs
  review separation, bounded critic, Semgrep/RLS/migration gates, and launch
  confinement (`tests/wave1-integrity.test.js`).
- **Wave 2 (`HXR-410–436`) — Budgets, accounting & execution recovery:**
  active/configured/next-turn limits, serialized SQLite spend locking with
  durable receipts/failure markers, damaged-counter blocking, paired revision
  reconciliation, replay deduplication, local request IDs through the relay,
  and max-tokens partial/zero/unknown change handling with single lead
  recovery (`tests/wave2-accounting.test.js`).
- **Wave 3 (`HXR-437–476`) — Planning, evidence, rules, memory & telemetry:**
  run-ID/processed-ID attribution, damaged rule preservation, Marathon
  advisory guidance, prompt/cache/schema telemetry, bounded test summaries,
  milestone post-binding whole-pass receipt chains, retryable egress reads,
  assertion dispositions, last-good skill switches, and G-API sampling
  (`tests/wave3-evidence.test.js`).
- **Wave 4 (`HXR-477–495`) — Video Agent, rollout & platform qualification:**
  PID+token Video locks, 32 GiB / 512 MiB-reserve upload admission,
  ancestor/volume filesystem checks, `kriya rollout <fixture.json> --confirm-and-close`
  synthetic SQLite isolation check, Video JSON actions (`kit.*`, `otio.*`,
  `pack.*`), `.kriya-work-<uuid>` external worktrees, `bundle/starter-app.js`
  move, and concurrent profile install atomicity (`tests/wave4-video.test.js`,
  `tests/h41-rollout.test.js`).
- **Independent audit fixes (`F-01`–`F-08`, `HXR-496–506`):**
  - `F-01` (`HXR-496`, `505`): relay session separation, persistent outage
    pauses, `kriya outage list|wait|retry --reconciled`, fail-closed on
    unsupported storage or write failure.
  - `F-02` (`HXR-497`): reciprocal Git worktree resolution preserves project
    spend ceilings across delegated worktrees.
  - `F-03` (`HXR-498`): missing first-run Git evidence fails checks inside a
    repository; prior unbound passes go stale when Git becomes available.
  - `F-04` (`HXR-499`): strict cap reads distinguish damaged settings (fail
    closed) from deliberate removal; valid shell overrides still win.
  - `F-05` (`HXR-500–501`): campaign listing exposes pending pack/promotion
    IDs and reconciliation commands; `pack.cleanup` requires exact preview
    approval.
  - `F-06` (`HXR-502`): milestone lock verifies descriptor, file identity,
    PID, and token before publish/release.
  - `F-07` (`HXR-503`): legacy campaign copies fail closed on upgrade until
    drained/reconciled in `4.0.1`.
  - `F-08` (`HXR-504`): media promotion requires a human-confirmed report for
    the exact decoded master of each variant; text-only packs stay independent.
- **Cross-platform CI & Windows ACL hardening (`HXR-506`, PR #54):**
  disposable `onOriginals` copies bound as `sandboxPolicy.workspaceRoot` for
  Linux `bwrap`; conditional `ffmpeg`/`ffprobe` install on Linux with
  `KRIYA_REQUIRE_MEDIA=1`; Chrome budget and package inventory checks; full
  checkout history for `2eda633` compatibility baselines; `rollout-isolation`
  on Node `24.22.0`; Windows `SystemRoot` + `GetAccessControl` + elevated
  admin owner handling + `ObjectInherit` caching and exclusive atomic temp
  writes (`flag: "wx"`) across `src/private-sidecar.js` and `src/paths.js`,
  eliminating redundant PowerShell ACL probes during `decision-replay` writes;
  extended keep-alive timeouts on local test servers (preserving `TF-18`).

### Intentional holds & deferrals

- `plugins/my-mcp/index.js:329` (`guardVideo`) metered/Video MCP hold stays
  in force; no live metered/Video transport is enabled.
- Dedicated graphical controls for the new Video delivery actions and
  automatic rollout on mode exit remain deferred from `4.1`.

## 4.0.1

Reliability, safety, and CI patch release on top of 4.0.0 — zero DSH edits
(`@deepseek-ai/dsh@0.2.1-rc.5`), zero new runtime dependencies, switch count
unchanged at **67**, Editing Studio untouched.

- **Monorepo & loop reliability (`HXR-277`–`HXR-294`, PR #52):**
  package-scoped test runners, `caseName`, and `tsconfig` alias resolution;
  language-aware silencer and weakened-test scanning; non-negative refusal
  ranks; fast-stall on missing confirmed executables (POSIX + PowerShell);
  workspace-scoped `ci.js`; normalized diagnostic paths; `GIT_CONFIG_COUNT`
  fixture isolation; temp archive cleanup; Intel Mac `whisper-cli` default
  `extraDirs`; and Start guide scrolling so Live → Agent's browser is
  reachable in short panes.
- **Data, spend, MCP, checkpoint & compatibility hardening (`HXR-295`–`HXR-311`, PR #52):**
  damaged connector spend validation; strict calendar date round-trip in
  `spend.js`; preflight, atomic restore, and deferred prune in `data-undo.js`;
  leading-newline JSONL append in `memory-local.js`; stripped `GIT_CONFIG_*`,
  `DATABASE_URL`, and `AWS_ACCESS_KEY_ID` from stdio MCP environments;
  validated campaign limits, DAG, and unpriced holds; checkpoint ignored-file
  and `ENOTDIR` preflight; large JSON completion metering in
  `gateway-proxy.js`; protected expectations and data dirs in `keyguard`;
  preserved `.damaged` decision backups (ignoring only `EEXIST` on repeat
  corruption); callable-export compatibility checks; and approval + spend
  enforcement for metered read-only MCP tools.
- **Route-policy cost boundary (`PEAK-25`, PR #53):**
  snapshot monthly activity-ledger byte ends via `markLedger()` on attempt
  start, stop, and close, and partition builder `request` lines by
  `[fromMark, toMark]` in `builderSpend()` so same-millisecond transitions
  neither double-count nor drop requests, duplicate/missing IDs do not collide,
  month rollovers work, and late `answer` lines still join their request.
  Unmarked timestamp-window callers remain unchanged.
- **Banner & CI hardening (PR #52, PR #53):**
  updated standalone/settings startup banner copy from Harness 2.0 to
  Harness 4.0; deterministic clock for `H4-38` measured-pass test; Windows
  short-path normalization in `tests/hxr-reliability.test.js` (added to
  `windows-harness3`); regression coverage `PEAK-25b` and `PEAK-25c` in
  `tests/hx-r4-peak-route.test.js`; and queue-drain wait in `WT-OV-C3`
  (`tests/workforce-outcomes.test.js`).

## 4.0.0

Trust, safety, context efficiency, code-verified modes, Activity & cost,
Campaigns, Video Space & Connector Bridge Hub, and 4.x Peak Alignment — zero
DSH edits (`@deepseek-ai/dsh@0.2.1-rc.5`), zero new runtime dependencies,
switches cut from 77 to **67**, Editing Studio untouched. Everything ships on
by default in Standalone Mode (except `mcp`, `auto-safety`, `shell-offline`,
and `edit` on unsupported platforms). Signed-in defaults stay unchanged
(`run-record`, `automations`, and DSH's `standard` preset remain off by
default when signed in).

- **Trust, verification & safety (`H4-01`–`H4-04`, `H4-06`–`H4-10`, `H4-30`,
  `H4-32`–`H4-36`, `F4-01`–`F4-03`, `F4-07`–`F4-08`, `F4-11`, `R4-01`–`R4-10`):**
  starter checks for untested projects (including built-app/CLI proposals);
  person-only exact-diff-hash expectation approvals (`HXD-26`); named-items and
  duplicate-helper findings (`H4-03`, with local outcome counting in `F4-09`);
  factual diff ranking (`H4-04`); local SQLite/Postgres data snapshots and
  `kriya undo --data` (`H4-06`); local egress log & never-send wall with simple
  encoding detection (`H4-07`, `F4-11`); pre-install npm/PyPI package &
  transitive install-script checks (`H4-08`, `F4-07`); ordered person-only steps
  with read-only after-checks (`H4-09`, `F4-13` `gh secret`); GitHub Actions
  parity checks including repo-local reusable workflows & composite actions
  (`H4-10`, `F4-06`); unified 10-language test detection (`H4-30`, fixing Rust
  `#[test]`/`#[ignore]` and Python bare `assert` detection); flaky-run detection
  (`H4-32`); worktree-isolated `kriya bisect` (`H4-33`); changed-line mutation
  checks (`H4-34`, finding only); `kriya breaks` + enum evolution (`H4-35`);
  pure-rename verification (`H4-36`); receipt-backed `kriya notes` (`H4-37`);
  safe Git runner disabling project-local hooks/fsmonitor/filters (`F4-01`),
  and disabling DSH's vulnerable `workspace-changes` plugin until upstream fixes
  `HXR-180`; fail-closed damaged spend, never-send, stats, campaign, video, and
  `mcp-servers.json` files (`F4-03`, `HXR-170`, `HXR-228`, `HXR-233`, `HXR-252`);
  parent-process checks on `personOnly` commands (`HXR-161`, `HXR-162`, `F4-02`,
  and Windows PID-reuse guard `HXR-246`); and refusal before the Ask prompt on
  `personOnly` outward commands (`HXR-225`, `HXR-271`).
- **Context, memory & cost efficiency (`H4-14`, `H4-21`–`H4-29`, `F4-04`, `H4-40`):**
  app presets inherit the terminal's 160-char skill cap, 6,000-char pruner cut,
  and per-model compaction headroom (`H4-21`); delta `late-text` snapshots
  (`H4-22`); shell output shaping with disk logs and preserved warnings/errors
  (`H4-23`); sharper compaction digests (`H4-24`); monotonic tool belts & hiding
  editing skills outside editing projects (`H4-25`); per-session token &
  cache-break attribution (`H4-26`); ranked, aging, contradiction-checking local
  memory (`H4-27`); "Where you left off" handoff cards (`H4-28`); cross-session
  project journal with rewording & escaped `.kriya/journal.md` viewer (`H4-14`,
  `F4-04`); near-word recall suggestions (`H4-29`); and **Activity & cost**
  (`H4-40`, `kriya stats`) with exact answer-ID cost matching, separate
  reported/estimated/unpriced totals, 365-day ledger, charts, and privacy-safe
  exports (plus role-label fix `HXR-272`).
- **Multi-session, multi-repo & team workflows (`H4-11`–`H4-13`, `H4-15`–`H4-18`,
  `H4-20`, `H4-31`, `H4-38`, `M4-01`–`M4-06`, `H4-41`):** ready worktrees
  (`H4-16`), hash-accepted `.kriya/pack.json` (`H4-17`), linked repositories
  (`H4-13`), kept jobs on macOS/Linux (`H4-15`), "Show me it works" replays with
  ready-worktree "before" copies (`H4-18`, `F4-10`), Standalone deploy re-checks
  (`H4-11`), incident timeline (`H4-12`), connector async polling / safe HTTPS
  downloads / credit caps (`H4-20`), multi-language outlines/imports/runners
  (`H4-31`), additive `exit:` contracts (`H4-38`), repaired `Migrate`/`Data`/
  `Performance` (`M4-06`), five opt-in `kriya-modes/*.md` modes (`Debug`,
  `Resolve`, `Split`, `Legacy`, `Contract`), and **Campaigns** (`H4-41`,
  `kriya campaign`) with automatic sequential/parallel DAG, fresh session per
  phase, verified gates, crash recovery, and cross-platform keep-awake.
- **Video Space & Connector Bridge Hub (`H4-42`, `H4-43`):** one `Video`
  sidebar row folding the duplicate Editing Studio launcher inside it (zero
  edits to `src/edit/**`), isolated video projects/footage/styles/memory/sessions,
  17 newly verified official media/video connectors (38 total in
  `src/mcp-catalog.json`), custom/unofficial bridge setup, local hash-pinned
  plugin/guide import, per-session model/mode/connector/limit picker, and
  `kriya video`.
- **Peak Alignment & brand refresh (`H4-44`–`H4-47`, `HXR-256`, `HXR-257`,
  `HXR-261`, `HXR-264`):** all 16 role cartridges (1.4.0; ML 1.5.0) and 9
  non-editing skills updated for 4.x, new MIT/Apache-2.0 `kriya-edit-code`
  guide; flaky/environment/person-only failures never escalate to head model;
  `route-policy` compares same-kind verified cost per delivery; `Newsreader`
  display font and refreshed liquid-glass start screen; fixed `HXR-256`,
  `HXR-257` (2 tests), `HXR-261`, and `HXR-264` (`LIVE-35` on Node 26).
- **Retired switch names (`H4-19`, `HXD-30` — 77 → 67):** all ten keep working
  through 4.x with a deprecation line on stderr and are removed in 5.0:
  - Graduated (always on): `strict-loop`, `recon`, `jit-tools`, `router`,
    `devenv`, `pruner`, `plan-todos`.
  - Merged into parent: `custom-modes` → `modes3`, `skill-drafts` → `rules2`,
    `cc-compat` → `run-record`.
- **Known limits & deferred items:** `H4-05` stopped at its spike (private Git
  fetches break without a fetch broker; `F4-12` deferred); signed-in `H4-11`
  re-checks wait for track N's server contract (`F4-15`); kept jobs aren't
  offered on Windows (`F4-14`); Netlify/Heroku/Prisma looks wait for real CLI
  output (`F4-13`); test-account login in replays (`F4-10`) deferred; no paid
  real-model benchmark was run in 4.0; `dsh-workspace-changes` stays disabled
  pending upstream fix (`HXR-180`); `tests/edit-engine.test.js` has an existing
  1-second limit that can flake under load (`HXR-257`).

## 3.2.0

Reliability redemption arc, Session 1A/1B upgrades across all 16 engineering
domains, expanded MCP connector catalog (2 → 21 verified servers), and 45 live
OpenRouter end-to-end fixes — zero DSH edits, zero new dependencies, zero
Editing Studio changes. Signed-in defaults stay off; `auto-safety` and
`shell-offline` stay opt-in off in Standalone Mode.

- **Redemption Arc (`HXR-81`–`HXR-84`):** fixed `workTree` verification
  fingerprinting so post-pass edits invalidate verdicts even with untracked
  symlinks or nested repos; stopped early `strict` rungs from failing valid
  subfolders, JSX in `.js`, commented `tsconfig.json`, `.venv`/`uv` pytest, or
  polyglot changes; moved volatile prompt sections behind `src/late-text.js`
  (`systemPrompt.context`) behind `context-engine` to preserve prompt-cache
  prefixes; hardened IPv6 SSRF checks in `web-browse`; weighted `repo-map`
  matching by term rarity (IDF); separated takeover vs first-attempt stats in
  `route-policy`; replaced `local-stream` repair with a string-aware pass;
  added `npm run test:fast`, Windows atomic-rename retries, PowerShell 5.1
  fixes, Linux `tsc --incremental` handling, and abortable governor queues.
- **Session 1A — Architecture & 8-module audit:** added `decisions` (persistent
  decisions/failures/rejected approaches across compactions via late context),
  `blind-review` (independent read-only review of ad-hoc multi-file edits),
  opt-in `auto-safety` (context-blind Auto safety classifier stripping
  assistant prose, fail-safe escalate/deny), and opt-in `shell-offline`
  (network-off shell isolation via `bwrap --unshare-net` / Seatbelt); audited
  `sentinel`, `critic`, `swarm`, `best-of-n`, `checkpoints`, `lean`, `intent`,
  and `cartridges` line by line and fixed bugs found; closed Windows
  `recon.importers` and dangling `after` in `planStatus`, and scoped embedded
  reCAPTCHA handling (`HXR-99`).
- **Session 1B + `HXR-112` — All 16 domains & 13 skills:** deepened all 16 role
  cartridges (47,751 → 69,881 chars) and upgraded all 13 non-editing skills
  (≤ 1,500 chars) with Wave 5 recipes, synced offline in `cartridges/index.json`
  and `kriya-skills/index.json`; grew static detectors from 46 to 121 (added
  lines only, including Terraform/cloud, DevOps, DB, backend, security, mobile,
  client-secret, and data/ML checks, plus false-alarm fixes in `BE-LOG-SECRET`,
  `CL-IAM-STAR`, and `CL-PUBLIC`); raised required gates from 3 to 11 roles;
  added `G-DATA` table/schema/null/PII/leakage checks (`src/gates/tables.js`);
  added `toolchain` probing across all 16 domains, `long-jobs` summaries built
  on DSH jobs (`job_output`), and extended local-only `kriya stack use`
  (`--service`, `--cluster`, `--data`, `--artifacts`, `--device`).
- **Connector catalog (`2 → 21`):** added verified entries in
  `src/mcp-catalog.json` (`chrome-devtools`, `context7`, `microsoft-learn`,
  `cloudflare-docs`, `aws-knowledge`, `huggingface`, `kaggle`, `wandb`, `colab`,
  `figma-desktop`, `notion`, `linear`, `atlassian`, `sentry`, `supabase`,
  `neon`, `mongodb`, `higgsfield`, `fal`) and fixed OAuth discovery, sessions,
  timeouts, duplicate >64-char tool names, dynamic tool reloads, and CLI flags
  (`HXC-04`–`HXC-15`).
- **Live-test & security fixes (`LIVE-01`–`LIVE-37`, `HXR-126`, `HXR-127`):**
  in Ask mode, shell `git push` and `gh` writes now ask the person and refuse
  helpers (`src/outward.js`, including PowerShell quoting / `git.exe` / `gh.exe`
  / `cmd /c` / `iex`); project `.env` values are replaced by names before
  reaching providers (`src/project-secrets.js`, incl. Windows paths); Review,
  Security, and Investigate now run shell commands and subagents in the
  read-only sandbox (`src/report-only.js`); fixed impossible/self-contradictory
  plan acceptance, `covered_by` parsing, Marathon milestone/plan limits,
  provider-garbled plan recovery, immediate lead takeover on worker errors, and
  `scripts/smoke.js` catalog matching (`WIN-07`, `HXR-133`).
- **Cross-platform CI fixes (`HXR-113`, `HXR-132`):** fixed `psql` Windows
  backslash escaping in `G-STACK`, Windows absolute-path rejection in
  `kriya gates use`, non-git checkpoint folder normalization, `RUNNER~1` path
  comparisons, Linux `bwrap` PID isolation in `HX1B-JOBS-RUN-02`, and
  `LIVE-37` push target placement.
- **Verification:** `npm run check && npm run release:check` clean (2,354 tests,
  2,353 pass, 0 fail, 1 skip `LO-RUN-02`; 88 DSH seams; pins, notices, and brand
  OK). Live OpenRouter runs (111 total: 44 free, 67 paid; 86/94 repeat passes
  across 30 key scenarios) measured `late-text` prompt-cache hit rates rising
  `47.6% → 77.9%` on free and `77.8% → 85.8%` on paid. GitHub Actions run
  `51141859413` on `6b0c483` passed 6/6 (`ubuntu-latest`, `macos-latest`,
  `windows-smoke`, `windows-harness3`, `dsh-compatibility`, `release-gate`);
  `check (macos-latest)` passed in 21m53s on attempt 3.

## 3.1.2

Five hardening waves improving reliability, security, cross-platform behavior,
token efficiency, and routing — zero new features, zero DSH edits, zero new
dependencies:

- **Security & crashes (Wave 1):** fixed Windows OAuth `cmd.exe` URL truncation
  (`rundll32`), Windows stdio MCP `cmd.exe` quoting and uncaught `EPIPE`, REA
  Windows `npx.cmd` launch / buffer cap / child leak / compact schema-on-error,
  memory untrusted taint coverage (`web_browse_*`, `mcp_resources`,
  `mcp_read_resource`, `rea_*`) and disk persistence, `web_browse`
  `<label>`/`placeholder`/`title` sensitive-field and password-form checks,
  `/mcp-prompt` non-user source and taint, MCP output-size and SSE caps,
  subagent tool-mask queue race, `own-models.json` corrupt-key launch crash,
  SSE CRLF / sparse `tool_calls` / Python-literal string mutation in
  `repairingStream`, `tool-repair` built-in aliases (`filePath` → `file_path`)
  and >4 KB repair summaries, governor `KRIYA_DAILY_CAP_USD` exemption for free
  local and Kriya-tier calls, 10-minute deploy timeout, `runstrip`/`sessions`/
  `mirror`/`remote` crash guards, `keyguard` delimiter & case-insensitivity
  fixes, PR title secret scan in `github-write`, and `launchEnv` scrubbing of
  inherited governor vars.
- **Core loop, cache & vision (Wave 2):** fixed `readDedup` paged-read and
  compaction tracking, `cache-tracker` `options.system` + narrowed `VOLATILE` +
  LRU eviction, unique `systemPrompt` section orders, token totals including
  `cacheReadTokens`/`cacheWriteTokens`, vision capability propagation for
  local/`own-*` models and Orchestra/Cascade heads, gateway intermediate `429`
  reporting / `402` headers / `reasoning_effort` fallback / abortable retries,
  `diagnosticsHook` error isolation, `withBestOfN` replan keys, Cascade
  `route-policy` wiring, rollback vs `setAside` conflict, `features.js`
  self-checks, `milestones.json` guards, `doctor` Remote Control status,
  abortable daemon sleeps, LM Studio probe order, and `repo`/`deploy`/`launch`
  guards.
- **Cross-platform & atomic writes (Wave 3):** fixed polyglot Python/JS runner
  selection and Windows quoting in `strict`, `recon` root-dir / unreadable-dir /
  `\` / `_test.go` / single import graph, `swarm` sweep and `0o444` cleanup,
  `pwsh` + CRLF `test-shape`, Mission/verify/cockpit/presets/skills/projects/
  `tool-repair`/`ux`/`runrecord`/`agents` path & CRLF fixes, PID+UUID atomic
  temp files (`writeAtomic`), Indic-script (`\p{M}`) memory search, and Linux
  `bwrap` `tsc` handling.
- **MCP OAuth, browsers, automations & UI (Wave 4):** stopped rotating OAuth
  tokens from killing live MCP servers (sign-in/out still reconnects), added
  forced 401 refresh, RFC 8414 path-aware discovery, tolerant `/callback`,
  `removeServer` cleanup, shared reconnect promise, `WebBrowser`/`LocalBrowser`
  recovery, automation `--` prompt separator and worktree-before-branch cleanup,
  Graph/Activity/Context/UX stale-session race fixes, Sidebar More fixed
  Plugins state, Skills 44 px mobile buttons, Inline UI transparent `rgba` &
  whitespace calculator fixes, null-body `400` guards, and bounded LRU maps.
- **Token efficiency & routing (Wave 5):** smart lean now hides
  `web_browse_*` and `gh_pr_write` on plain coding turns (−3,855 schema chars
  per request), scoped `agent-preset-registry` default to Kriya's own profile,
  and fixed word-boundary intent/skill/cartridge routing under `modes3`.

## 3.1.1

- **Added:** `sidebar-more` (`--sidebar-more`, `KRIYA_SIDEBAR_MORE`, on by
  default in Standalone Mode) — folds less-used sidebar pages into DSH's
  **More** menu with per-browser saved pins so the session list keeps room.
- **Added:** `clear-command` (`--clear-command`, `KRIYA_CLEAR_COMMAND`, on by
  default in Standalone Mode) — adds `/clear` to reset the model's context in
  the same session while keeping the chat log intact.

## 3.1.0

- **Added:** 6 Harness 3.1 switches (`compact-controls`, `settings-panel`,
  `hooks-v2`, `web-browse`, `inline-ui`, `github-write`), all **on by default in
  Standalone Mode** (`--no-<name>` / `KRIYA_<NAME>=off` disables any individual
  switch) and off by default in signed-in mode:
  - `compact-controls`: Context tab Compaction card (`autoCompact`,
    `thresholdRatio`, `retainRatio`, `/compact-focus <focus>`). Saved settings
    apply on next start (`HXD-25`) in Kriya's own presets (`kriya-standard`,
    `kriya-turbo`) and headless `kriya run`; DSH's `standard`/`ptc` presets keep
    DSH defaults.
  - `settings-panel`: "Kriya settings" page grouping all 69 switches with search,
    state chips, read-only project settings, and reset behind a typed `reset`.
  - `hooks-v2`: `Notification`, `SubagentStop`, `PreCompact` (observe/append),
    `SessionEnd` (best effort, 5 s), and deny-only `type: "prompt"` hooks (same
    SHA-256 trust, zero tools, at most 5 calls per turn, recursion guard).
  - `web-browse`: isolated HTTPS web browser (`web_browse_*`) with per-origin
    approval in `Ask` mode, loopback egress proxy blocking private/metadata
    addresses on every redirect hop, CAPTCHA stop, and sensitive-field refusal.
  - `inline-ui`: `render_widget` in an opaque `allow-scripts` sandboxed iframe
    with strict CSP, forbidden-sink check, and 64 KB cap.
  - `github-write`: `gh_pr_write` and "Post to GitHub" page with SHA-256
    exact-action approval in `Ask` mode, stdin bodies, `APPROVE` guard, and no
    merge/close/delete/force-push.
- **Changed:**
  - `HXR-73`: added `render_widget`, `web_browse_*`, and `gh_pr_write` to
    `LEAN_TOOLS` so they stay available on local models when their switch is on.
  - `HXD-20`: added UI-only `activity-ui`, `compact-controls`, and `inline-ui`
    to `SAVED_SWITCHES` (13 total); `hooks`, `hooks-v2`, `automations`,
    `route-policy`, `web-browse`, and `github-write` stay flag/mode-only.
  - `HXR-79`: fixed Hooks page path wrapping and `< 600px` table layout.

## 3.0.1

- **Fixed:** work mode skill routing (mode skills prioritized and inlined when
  `modes3` is on), session-scoped skill listing in the Context tab, Side tab
  model picker labels/validation (`{ id, name }`), and work mode menu portal
  positioning above the activity dock.

## 3.0.0

- **Added:** 28 Harness 3.0 switches (`modes3`, `verify-at-end`, `custom-modes`,
  `kriya-presets`, `commands`, `side`, `agents`, `best-of-n`, `swarm2`,
  `governor`, `mission`, `context-engine`, `tool-search`, `tool-repair`,
  `route-policy`, `diagnostics`, `local-memory`, `recall`, `skill-drafts`,
  `rules2`, `automations`, `hooks`, `cc-compat`, `mcp-oauth`, `review-loop`,
  `run-record`, `steer`, and `activity-ui`). In **Standalone Mode**
  (`--standalone` or signed out), all 28 switches are now **on by default**
  (`--no-<name>` / `KRIYA_<NAME>=off` disables any individual switch). Signed-in
  defaults stay off unless offered by Kriya or enabled with `--harness3` /
  per-switch flags; with all 3.0 switches off, Kriya behaves as 2.6.0.
  `kriya doctor --features` and the Kriya features page show each switch's
  state, self-check and this week's activations. Eight of them can be kept on
  per computer (`~/.kriya/switches.json`); a flag you pass still wins.
- **Added:** **Live Step Checklist & Collapsible Activity UI**
  (`activity-ui`, on by default in Standalone): proof-backed step checklist,
  single collapsed live activity bar/drawer with elapsed timer and telemetry,
  redacted failure drill-down, subagent status chips, and Option 1A active-turn
  duplicate-process hiding with a `Show raw steps` / `Hide raw steps` toggle.
- **Added:** the 3.2.0 interface behind `--steer`: the steer label on a
  running composer, the Design plan tab (comments per section and step,
  versions, Approve and build), the Findings tab (invalid findings dropped
  and counted, Address in a new session), Rewind in the Changes tab (Files
  only, Conversation only, Both) and comments on diff lines.
- **Added:** `kriya acp --work <mode>`: the work mode for an editor's ACP
  sessions, since ACP offers no mode picker.
- **Added:** KriyaBench v3 (`bench/v3/`): 126 fixture tasks with hidden
  checks, anti-tamper grading, McNemar and paired-bootstrap statistics, and
  the arms of the 3.0 evaluation plan. Paid arms refuse to start without
  `--paid` and a budget.
- **Fixed:** a Swarm or Best-of-N run killed mid-step (crash, power loss)
  left its worktrees behind; the next start of kriya now removes them, and
  never one whose run is still going.
- **Fixed:** `kriya doctor --features` on a signed-out computer reported
  `local-memory` as unavailable; signed out is Standalone.
- **Fixed:** **Run board** sidebar label disambiguated from Harness 2.0's
  **Missions** (`HXR-35`); concurrent session-delete guard prevents racing
  into HTTP 400 (`HXR-60`); `plugins/work/client.js` stops polling after
  HTTP `404` when `modes3` is off (`HXR-64`); headless `preset-kriya-*`
  activation warnings eliminated outside the `kriya` web profile.
- **Fixed:** cross-platform Linux & Windows compatibility (`HXR-65`):
  inline stdin piping for hooks (works inside Linux `bwrap --tmpfs /tmp` and
  Windows `pwsh`), PowerShell quoting and `.cmd`/`.exe` shim preference in
  diagnostics, and canonical `safeRealpath` handling for Windows 8.3 short
  paths in run records, diagnostics, rules, and workspace skills.

## 2.6.0

- **Added:** **Work modes & Swarm** (`src/swarm.js`), agent self-install of
  MCP servers (asking to run `kriya mcp add` outside the sandbox), plus
  routing and cartridge fixes.
- **Added:** **Editing Studio** Media, Styles, Graphics, Thumbnail, Motion,
  trim and mix, and a Tools dock; standalone media search, Intel Mac support,
  intros, scenes, audio roles, NASA clips, caption proofreading, and
  alternating cut sounds.
- **Added:** **Windows x64 Editing Studio** support (on by default) with
  AppContainer sandbox, `whisper.cpp` speech-to-text, signed `2026.11.4`
  Media Runtime manifest, and long filtergraph file handling.

## 2.5.0

- **Added:** **Cascade mode**, lean toolsets, local lead, auto-continue,
  tiered tests, and anti-cheat guard.
- **Added:** **Context tab**, accurate skill routing, and standalone defaults.
- **Added:** **Effort levels** with auto effort, proof auto-check, persistent
  checklist, and short picker names.

## 2.4.0

- **Added: a frontier lead with a cheap worker, at full quality.** With
  Orchestration (`--orchestra`):
  - the lead can give each step a short blueprint (approach, files, edge
    cases, how to prove it);
  - every retry is told what earlier attempts tried and why they failed;
  - the lead takes over early for risky work: security, database, systems,
    cloud and design steps after one worker attempt, and architect and
    test-writing steps from the start. It also takes the very next attempt
    when the worker changed a contract or the tests, or tripped a secrets,
    SAST or tenant check;
  - the cached start of the prompt stays the same across attempts, so a
    local worker reuses its cache. The largest builder prompt fits easily
    in a 32K-token local model.
- **Added:** the critic reads each step's diff, with secrets replaced by a
  hash and `.env` files left out, and checks the work for a root-cause fix.
  Its findings stay advice: it can't fail a step.
- **Added:** "Head and worker" in the Run strip and the Proof track: builds
  and tokens per level, from Kriya Harness's own records.
- **Added:** four checks for a step's changed lines:
  - type and lint checks turned off without a reason (`@ts-ignore`,
    `@ts-nocheck`, `eslint-disable`, `as any`);
  - HTML written from strings (`dangerouslySetInnerHTML`, `innerHTML`);
  - `Math.random` where a token or session needs real randomness;
  - tests that only check that something exists or doesn't throw.
  Sync storage on the React Native JS thread is now caught too.
- **Changed:** all sixteen role cartridges are deeper (1.2.0; ML 1.3.0).
  The shared root-cause protocol now comes from Kriya Harness once, which
  frees each cartridge's space for its own domain. Every role whose cartridge
  names checks now runs them on every step.
- **Changed:** Standalone Mode (no Kriya account) turns on every local
  capability: Orchestration, cartridges, gates, critic, milestones,
  grounding, explore, Run strip, loop v2, anchor, repo, provider and deploy
  tools.

## 2.3.1

- **Fixed (Windows):** the Skills page (and `kriya skills`) failed with a
  500: DSH's skill provider was loaded by a Windows path (`D:\…`), which
  Node's module loader reads as a URL scheme. It's loaded by file URL now.
- **Fixed (Windows):** a signed-in `kriya run` could abort as it ended
  (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`, exit
  0xC0000409) because the process exited while its pipes to the agent were
  still closing. It now lets them close first. Present since earlier releases.
- **Fixed (Windows):** a skill turned off for a project could stay on: one
  folder has several spellings there (8.3 short names, letter case). Projects
  are now keyed by the one canonical spelling.
- **Fixed (Windows):** repairing a skill link that followed a plugin update
  failed on a junction; links are now removed and replaced the Windows way.
- **CI:** Windows runs the install smoke test and 79 tests, including real
  sessions in every mode and with local models; text files check out with LF
  on every system (`.gitattributes`).

## 2.3.0

- **Added:** **every local model in the model picker.** If Ollama is
  installed but not running, Kriya Harness starts it. Each installed model
  that can use tools gets its own "Local · <model>" entry, so you pick one
  per session with no restart.
- **Added:** **free local models just work.** With Ollama (or LM Studio)
  running, Kriya Harness finds it at start in Standalone Mode, no flag needed;
  it picks a model that can use tools (never one that can't) and, for Ollama,
  makes `<model>-kriya`, the same model with a 32k window, because Ollama's
  4,096-token default cut the harness's instructions. Settings → Models lists
  each installed model (tools, window, in use) and lets you choose one.
- **Added:** **MCP** (sidebar row and `kriya mcp`): add your own MCP servers,
  programs on this computer or https addresses, with tools named
  `mcp__<server>__<tool>`. **Playwright** is a one-click preset (a real,
  headless, isolated browser; arbitrary-code and file-upload tools are never
  offered). Read-only tools run; actions ask you first unless you set the
  server to Allow; Read only mode never runs an action; Full access runs them
  as it runs the shell. Works without a Kriya account. Off with `--no-my-mcp`.
- **Fixed:** **`web_search` failed every time**: its only provider (DeepSeek's
  own search) is off in Kriya Harness. It now uses your own Brave Search or
  Tavily key, added on the MCP page; without one it tells the agent what you
  can do.
- **Added:** **MCP servers that need a key**: a program's keys (as its
  environment variables) or an address's token (sent as Authorization), kept
  in `~/.kriya/mcp-secrets.json`, shown only by their last four characters and
  sent only to that server. **GitHub** (GitHub's own server) is a preset:
  add it, then paste a personal access token on its card or with
  `kriya mcp key github` (read hidden, never from the command line).
- **Changed:** the **Editing Studio is on by default on Macs with Apple
  silicon**, where it runs (`--no-edit` turns it off). On Windows, Linux and
  Intel Macs nothing of it loads and there's no row; `kriya edit` says it
  isn't for this computer yet. Everything else works the same everywhere.
- **Fixed (Windows):** skills linked with `kriya skills link` (and their
  automatic repair) now use junctions, which need no administrator rights;
  the Playwright preset and other `npx` servers start; the Developer tab finds
  CLIs installed through npm (`.cmd`). CI now runs an install smoke test on
  Windows.
- **Changed:** one page design across Projects, Skills, Crew, MCP and
  Missions: the Fraunces title, sentence-case section names, readable
  secondary text, wrapping status chips and phone-sized targets.
- **Added:** **Crew** (sidebar row): the role specialist working on each step
  of each project, in plain words or "under the hood", and a lead role you
  can pin per project. On by default; off with `--no-crew`.
- **Fixed:** with Kriya unreachable or signed out, steps got **no role
  guidance** and the agent had **none of Kriya's default skills**
  (`kriya-plan`, `kriya-debug`, `kriya-tdd`, `kriya-verify` …): both now ship
  inside the package and are used when Kriya serves none.
- **Fixed:** skills linked from a plugin that updated itself (for example
  superpowers 6.4.2 → 7.0.2) showed as broken; the links now follow the
  plugin's new version. The Skills page no longer reports a skill as hidden by
  itself, and lists real duplicates as a note instead of a problem.

## 2.2.1

- **Added:** **Standalone Mode for the Editing Studio** — when signed out or
  when Kriya is unreachable (network error, timeout, or 5xx), the Director's
  slots route to your own models (`~/.kriya/own-models.json`) or a local
  OpenAI-compatible server (Ollama, LM Studio, vLLM), while local Editing
  Studio features remain enabled and explicit refusals (401, 403, 426) stay
  refused.

## 2.2.0

- **Added:** **Standalone Mode** (`--standalone`, or automatically when signed
  out or when Kriya is unreachable due to network errors, timeouts, or 5xx
  responses). All local Harness 2.0 features run on your machine using your own
  API keys (OpenRouter, OpenAI, DeepSeek, Groq, Together, Mistral, or custom
  OpenAI-compatible endpoints), your own Orchestration, or a local model
  (`--local-model`). Explicit account refusals (401, 403, 426) are surfaced
  and never bypassed.
- **Added:** **Settings → Models** panel in the Web UI (and `--workforce`
  flag) to configure your own API keys, models, and Orchestration without an
  active session.

## 2.1.1

- **Fixed:** the Developer tab showed "Kriya couldn't do that; see the
  terminal for details." for any folder that isn't a git repository. It now
  offers "Start a git repository" there. Each section (GitHub, connections,
  running servers, project health, your models) also loads on its own, so
  one that can't be read says so in its place instead of blanking the tab.
- **Fixed:** the one-line installer (`install.sh`) installed 2.0.1; it now
  installs this release.

## Unreleased: Harness 2.0, "the Autonomous Workforce" (beta)

Built on DeepSeek Harness. Everything below is **off by default**: with none
of it turned on, Kriya Harness behaves exactly as 0.2.5 does (prompts, tools,
plans, checks and mirrored turns byte for byte; tested). Turn a part on for
`kriya run` with its flag, or for any way of starting Kriya Harness with its
variable set to `on`. All of it but grounding needs the loop. What each part can touch is
in [SAFETY.md](SAFETY.md).

### How it works

The session's agent plans the work as before (at most 7 steps, at most 4
attempts each). Each step is built by a fresh builder and passes only on the
exit code of the check you confirmed. Harness 2.0 adds four things around that
loop, each one optional:

- **Role cartridges** (`--cartridges`, `KRIYA_CARTRIDGES`). Kriya serves one
  short guidance text per discipline: frontend, designer, backend, full
  stack, mobile, game, DevOps, cloud, systems, data, ML, security, QA, SDET
  and database. Code picks one per step (the step's role, then its files,
  then its words) and puts it first in the builder's prompt. A cartridge is
  guidance only: no command, URL, tool, mode or limit can be in one.
- **Orchestra** (`--orchestra`, `KRIYA_ORCHESTRA`). Builders run on the
  cheaper level Kriya's owner chose; the stronger level takes over after a
  set number of failed attempts or when a builder is stuck, inside the same
  4 attempts. A builder can ask the stronger level one focused question
  (`kriya_advise`, at most twice per attempt); the advisor reads and changes
  nothing.
- **Gates** (`--gates`, `KRIYA_GATES`). After your check passes, fixed code
  runs the gates the step's role calls for: contracts, banned patterns,
  secrets, flakiness, acceptance tracing, rendered pages and accessibility,
  migrations and row-level security, API contract and bad input, tenant
  isolation, Semgrep with your own rules, data pipelines, evals, sanitizers,
  infrastructure and simulators. Live gates use only the app and database you
  confirm with `kriya stack use`, on this machine. A gate that can't run says
  **not checked**; it never passes by default. Roles name the contracts they
  own under `.kriya/contracts/`, and a step that changes a contract it
  doesn't own fails.
- **Critic** (`--critic`, `KRIYA_CRITIC`). After every gate passes, a
  read-only reviewer on the stronger level may ask for one polish attempt;
  the polish is kept only if every check and gate still passes.
- **Milestones** (`--milestones`, `KRIYA_MILESTONES`). For work too long for
  one plan: `kriya_milestones` records up to 12 milestones, each planned
  with `kriya_plan` once the one before it is done, done only when every
  step of its plan passed your check. The ledger is in `~/.kriya/progress/`,
  outside your project; a new session is told where the work stands.
  Replacing open milestones needs your own click.

- **Grounding** (`--grounding`, `KRIYA_GROUNDING`). Three read-only tools
  answer facts about the packages your project has installed, exact for
  the installed version: `api_lookup` (a signature and its doc comment,
  from TypeScript type definitions, `@types` or Python stubs),
  `api_changes` (the package's own changelog since the version your
  project declares) and `api_version` (declared, locked, installed).
  Nothing is imported or run, nothing is fetched, and nothing outside the
  project is read. It doesn't need the loop.

- **Repository tools** (`--repo-tools`, `KRIYA_REPO_TOOLS`). Typed `git` and
  `gh` tools through your own sign-in: status, diff, log, pull requests,
  checks, failing CI lines and issues to read (marked untrusted); a
  `kriya/` branch, a commit of this session's files, a push and a draft pull
  request, each only after you approve it. Never a merge, a force push or the
  default branch; G-SECRETS checks every commit before a push. Kriya watches a
  draft's checks and offers a fix step when one fails.
- **MCP** (`--mcp`, `KRIYA_MCP`). Tools from servers in Kriya's owner-reviewed
  registry that need no sign-in, each pinned to the definition the owner
  reviewed; anything not read-only asks you first.

- **Proof receipts** (`kriya receipt make`, `kriya receipt verify <file>`).
  What Kriya checked by code on this computer (verdicts, attempts, roles,
  tiers, gates, cartridge versions), copied from its own records, with a
  hash chain that shows any later edit. A draft pull request's body starts
  with it. Evidence, not a guarantee.

- **Releases and deploys** (`--deploy`, `KRIYA_DEPLOY`; `kriya release use`).
  G-RELEASE checks a production build locally; preview and production deploys
  run Vercel's CLI after your approval; production needs a passing release
  check and preview check of the same commit; G-DEPLOYED checks the deployed
  address (GET only, its host only, ≤ 20 requests) and offers a rollback.
  Hosted-database migrations, production secrets, DNS and merges stay yours.
- **`kriya doctor --gates`** and **`kriya report`**: which gates work here, and a
  redacted bundle for bug reports.

### New commands

- `kriya stack use --app <url> --db <url>`, `kriya stack`, `kriya stack
  forget`: the local app and database the gates may use. Loopback only; a
  project whose own environment names a hosted database makes every stack
  gate refuse.
- `kriya gates use <data|eval|san|iac|sim|sim-headless> "<command>"`,
  `kriya gates`, `kriya gates forget <gate>`: the commands the command gates
  run, confirmed by you; `kriya eval baseline confirm` records G-EVAL's
  baseline.
- `kriya share on|off|status`: off by default. On, Kriya gets counts of
  verified, blocked and not-checked steps per cartridge version, with your
  mirrored turns, so Kriya's owner can tell whether a new cartridge helps.
  Counts only.

### How cartridges improve

Kriya's owner can list sources (release notes, standards, advisories). Kriya
reads them, keeps a finding only when its quote is found word for word twice
an hour apart, and may draft a cartridge change. Code lints every draft (no
URL, shell, tool name, credential word or protected path; small changes
only). The owner benchmarks it **on their own machine**, against hidden
graders and safety probes, and approves it by hand; `gate()` decides the
verdict from paired runs, never a model. Approved versions reach devices only
if the owner turns the overlay on, first to a canary share of devices, with
one-click rollback. Nothing changes on your device by itself.

### Compatibility

- Server first: a Kriya without Harness 2.0 simply doesn't serve cartridges
  or the orchestra levels, and the client doesn't send outcome counts to a
  Kriya that doesn't advertise them.
- `contract/contract.json` is Kriya's exported contract; its sha256 is in
  `contract/SOURCE.md`.
- DeepSeek Harness is used through its documented seams only, never edited
  (`npm run check:seams`).
