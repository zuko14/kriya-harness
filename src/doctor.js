import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join, sep } from "node:path"

import { chromeInstalled } from "./browser.js"
import { call, models, me } from "./api.js"
import { dumpConfig } from "./launch.js"
import { CLIENT_VERSION } from "./paths.js"
import { publicView } from "./own-models.js"
import { PROFILES } from "./profiles.js"
import { readDevice } from "./store.js"

// `kriya doctor`: what's needed to run, checked in order, each with a plain
// fix. Exit code 0 only when every check passes.

export const MIN_NODE = [24, 9]

// Whether iCloud syncs ~/Desktop and ~/Documents on this Mac
function icloudDesktop() {
  try {
    return process.platform === "darwin" && execFileSync("defaults", ["read", "com.apple.finder", "FXICloudDriveDesktop"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === "1"
  } catch {
    return false
  }
}

const within = (dir, parent) => dir === parent || dir.startsWith(`${parent}${sep}`)

/** Why `dir` is a poor home for a project, or undefined. Kriya works there; syncing node_modules and builds is what suffers */
export function syncedFolder(dir, home = homedir(), desktopSynced = icloudDesktop()) {
  const icloud = "this folder is synced by iCloud, which slows installs and builds and can hold files back; a folder like ~/Developer is better for projects"
  if (within(dir, join(home, "Library", "Mobile Documents"))) return icloud
  if (within(dir, join(home, "Library", "CloudStorage"))) return "this folder is synced to the cloud, which slows installs and builds; a folder like ~/Developer is better for projects"
  return desktopSynced && (within(dir, join(home, "Documents")) || within(dir, join(home, "Desktop"))) ? icloud : undefined
}

/** Tiers that all run one model can't step up; undefined when they differ or a name is missing */
export function tierNote(data) {
  const names = new Set(data.map((m) => m.name))
  return data.length > 1 && names.size === 1 && data[0].name ? `every tier runs one model (${data[0].name}), so a harder task can't step up: set routing.* in the Owner console` : undefined
}

export function nodeOk(version = process.versions.node) {
  const [major, minor] = version.split(".").map(Number)
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])
}

// Rows the kriya bundle must keep disabled in every profile (HD-17, HD-02)
export const MUST_BE_DISABLED = [
  "deepseek-account",
  "llm-deepseek",
  "llm-deepseek-account",
  "web-search-deepseek",
  "web-deepseek-api",
  "session-log-deepseek",
  "otel",
  "session-telemetry-otel",
  // Web UI profile only
  "ui-settings-session-log",
  "account-controller",
  "ui-settings-account",
  "desktop-product-telemetry",
  "product-analytics",
]

/** The composed rows of a --dump-config: id → whether the row is disabled (literally true). */
export function rowStates(yaml) {
  const rows = new Map()
  let current = null
  for (const line of yaml.split("\n")) {
    const id = /^(?:\s*)- id: ([\w-]+)\s*$/.exec(line)
    if (id) {
      current = id[1]
      if (!rows.has(current)) rows.set(current, false)
      continue
    }
    if (current && /^\s+disabled: true\s*$/.test(line)) rows.set(current, true)
  }
  return rows
}

/** @param {{ say?: (line: string) => void, account?: boolean }} [io] account: signed out is a failure (`kriya doctor --account`) */
export async function doctor(io = {}) {
  const say = io.say ?? ((line) => process.stdout.write(`${line}\n`))
  let ok = true
  const check = (pass, label, fix) => {
    say(`${pass ? "ok  " : "FAIL"}  ${label}${pass || !fix ? "" : ` — ${fix}`}`)
    if (!pass) ok = false
  }

  check(
    nodeOk(),
    `Node ${process.versions.node} (needs ${MIN_NODE.join(".")} or later)`,
    "install Node 24.9 or later from nodejs.org"
  )
  say(`ok    Kriya Harness ${CLIENT_VERSION}`)

  for (const profile of Object.keys(PROFILES)) {
    try {
      const rows = rowStates(dumpConfig(profile))
      const open = MUST_BE_DISABLED.filter((id) => rows.has(id) && !rows.get(id))
      check(open.length === 0, `profile ${profile} composes`, `rows not disabled: ${open.join(", ")}`)
    } catch (error) {
      check(false, `profile ${profile} composes`, error.message)
    }
  }

  // Not a failure: everything else works without it
  say(`ok    agent's browser: ${chromeInstalled() ? "ready" : "off (install Chrome, Edge, Brave or Chromium to turn it on)"}`)

  const synced = syncedFolder(process.cwd())
  if (synced) say(`note  ${synced}`)

  await doctorTools({ say, look: io.toolchain })
  await doctorMcp({ say })

  const device = readDevice()
  if (device || io.account) check(!!device, device ? `signed in to ${device.url}` : "signed in", "run kriya login")
  else {
    // Kriya works without an account (R4-04), so none of this is a failure
    say("ok    signed out: Standalone Mode, on your own models (kriya login adds Kriya's)")
    const own = publicView().models
    say(own.length ? `ok    your own models: ${own.map((m) => m.name).join(", ")}` : "note  no model of your own is set up yet — add an API key and a model in the Developer tab, or start Ollama or LM Studio (kriya finds either by itself), or run kriya login")
  }
  if (device) {
    try {
      const who = await me(device.url, device.token)
      check(true, `Kriya account reachable (${who.displayName ?? "you"} · ${who.agent?.name ?? "agent"})`)
      check(
        who.harness?.enabled === true,
        "Kriya Harness on for this account",
        "Kriya Harness isn't on for your plan yet"
      )
      const list = await models(device.url, device.token)
      const tiers = list.data.map((model) => model.id)
      check(tiers.length > 0, `gateway models: ${tiers.join(", ") || "none"}`, "your plan allows no models")
      const single = tierNote(list.data)
      if (single) say(`note  ${single}`)
      // An empty report writes nothing: 400 means the route is on, 404 that it's switched off
      const live = await call(device.url, "POST", "/live", { token: device.token, body: {} }).then(
        () => 200,
        (error) => error?.status ?? 0,
      )
      say(remoteControlLine(live))
    } catch (error) {
      check(false, "Kriya account reachable", error.message)
    }
  }
  return ok
}

/**
 * This project's tools (src/toolchain.js), as `ok` or `note`: none of them is
 * needed for Kriya itself, so none can fail the doctor. `all`: every domain
 * (`kriya doctor --tools`). Nothing is installed.
 */
export async function doctorTools({ say = (line) => process.stdout.write(`${line}\n`), all = false, root = process.cwd(), look } = {}) {
  const { DOMAINS, isExtra, pythonUnknown, toolchain, TOOLS } = await import("./toolchain.js")
  let seen
  try {
    seen = await (look ?? toolchain)(root, { all })
  } catch (error) {
    say(`note  this project's tools couldn't be read (${error.message})`)
    return
  }
  const line = (id) => {
    const t = seen.tools[id]
    if (t.state === "ready") return `ok    ${t.as ?? id}${t.version ? ` ${t.version}` : ""}${id === "docker" && seen.docker === false ? " (installed, not running: start it when you need it)" : ""}`
    if (t.state === "broken") return `note  ${t.as ?? id} is there but doesn't answer — run it once yourself to see why`
    return `note  ${id} isn't installed${isExtra(id) ? " (optional)" : ""} — ${TOOLS[id].get}`
  }
  if (all) {
    for (const [domain, { tools }] of Object.entries(DOMAINS)) {
      say(`${domain}:`)
      for (const id of tools) if (seen.tools[id]) say(`  ${line(id)}`)
    }
  } else if (seen.domains.length) {
    say(`ok    this project: ${seen.domains.join(", ")}`)
    for (const id of Object.keys(seen.tools)) say(line(id))
  } else return
  const { python, node } = seen.packages
  if (python) say(`ok    Python environment ${python.folder}${python.version ? ` (${python.version})` : ""}: ${python.packages.join(", ") || "no known data or web packages"}`)
  const unknown = pythonUnknown(seen)
  if (unknown) say(`note  ${unknown}`)
  if (node?.installed.length) say(`ok    packages: ${node.installed.join(", ")}`)
  if (node?.missing.length) say(`note  declared but not installed: ${node.missing.join(", ")} — run the project's install`)
  if (seen.gpu) say(`ok    accelerator: ${seen.gpu}`)
  for (const { variable, file } of seen.hosted ?? []) say(`note  ${variable} in ${file} points off this computer: the agent is told never to run migrations, seeds or tests against it`)
}

/**
 * The person's MCP servers, as `ok` or `note`: what's missing before each can start (a key, a sign-in, its program).
 * Nothing is started and nothing leaves this computer; `kriya mcp` connects to each one.
 */
export async function doctorMcp({ say = (line) => process.stdout.write(`${line}\n`), home, env = process.env } = {}) {
  const { keysOf, readServers, secretsFor } = await import("./my-mcp.js")
  const { oauthStatus } = await import("./mcp-oauth.js")
  for (const s of readServers(home).filter((x) => x.enabled)) {
    const missing = keysOf(s).filter((n) => !(n in secretsFor(s, home)))
    const auth = s.oauth ? oauthStatus(s.id, home) : null
    const why =
      missing.length ? `waiting for its key: kriya mcp key ${s.id}`
      : s.oauth && env.KRIYA_MCP_OAUTH === "off" ? "signs in through your browser, which needs mcp-oauth"
      : auth && !auth.signedIn ? `needs you to sign in: kriya mcp login ${s.id}`
      : auth?.expired && !auth.refreshable ? `its sign-in expired: kriya mcp login ${s.id}`
      : s.transport === "stdio" && !onPath(s.command, env) && !existsSync(s.command) ? `its program ${s.command} isn't installed or isn't on PATH`
      : null
    say(why ? `note  MCP server ${s.id}: ${why}` : `ok    MCP server ${s.id}: set up (kriya mcp connects to it)`)
  }
}

/** Remote Control's line from POST /live's status: 400 (empty report refused) or 2xx is on, 404 off; anything else unknown */
export function remoteControlLine(status) {
  if (status === 404) return "ok    Remote Control on Kriya: off (harness.remoteControl in the Owner console)"
  if (status === 400 || (status >= 200 && status < 300)) return "ok    Remote Control on Kriya: on"
  return `note  Remote Control on Kriya: couldn't tell (${status ? `HTTP ${status}` : "unreachable"})`
}

/* ─────────────── Harness 2.0 W17: gates on this machine (kriya doctor --gates) ─────────────── */

/** Whether a program is on PATH, found by looking, never by running it. */
export function onPath(name, env = process.env, exists = existsSync) {
  const dirs = String(env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean)
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd"] : [""]
  return dirs.some((d) => exts.some((e) => exists(join(d, `${name}${e}`))))
}

/**
 * The capability matrix (DELIVERY_AND_STABILITY §5): which gates can run
 * here and, for the others, what they would need. Nothing is started.
 */
export async function gateMatrix({ has = (n) => onPath(n), chrome, xcode } = {}) {
  const browser = chrome ?? chromeInstalled()
  const simulator = xcode ?? (await import("./toolchain.js")).xcode()
  const row = (gate, ok, needs) => ({ gate, works: Boolean(ok), ...(!ok && { needs }) })
  return [
    row("G-CONTRACT", true),
    row("G-DETECT", true),
    row("G-SECRETS", true),
    row("G-TRACE", true),
    row("G-FLAKE", true),
    row("G-UI", browser, "Google Chrome or another Chromium browser"),
    row("G-A11Y", browser, "Google Chrome or another Chromium browser"),
    row("G-STACK", has("psql"), "psql (PostgreSQL client) and kriya stack use --db"),
    row("G-API", true),
    row("G-TENANT", true),
    row("G-SAST", has("semgrep"), "semgrep and the project's own rules file"),
    row("G-DATA", true),
    row("G-EVAL", true),
    row("G-SAN", ["clang", "gcc", "cargo", "go"].some(has), "a compiler with sanitizers (clang, gcc, Rust or Go)"),
    row("G-IAC", ["tofu", "terraform", "kubectl", "helm"].some(has), "OpenTofu or Terraform, or kubectl or helm for Kubernetes files"),
    row("G-SIM", (has("xcrun") && simulator) || has("adb"), "the full Xcode app, or Android platform tools (adb)"),
    row("G-SIM-HEADLESS", true),
    row("G-DEPLOYED", has("vercel"), "a confirmed provider CLI (vercel), signed in by you"),
    row("G-3D", browser, "Google Chrome or another Chromium browser that creates WebGL"),
  ]
}

/**
 * Self-tests of the gates that need nothing installed: each checks a clean
 * and a mutant fixture, so a gate that stopped catching what it should is
 * seen here before it misses something in a real step.
 */
export async function gateSelfTests() {
  const { DETECTORS, findSecrets } = await import("./gates/detectors.js")
  const file = (path, text) => ({ path, content: text, added: text.split("\n").map((t, i) => ({ line: i + 1, text: t })) })
  const tests = [
    ["G-SECRETS", findSecrets(file("src/a.js", "const key = process.env.KEY\n")).length === 0, findSecrets(file("src/a.js", `const key = "${"AKIA" + "QWERTYUIOPASDFGH"}"\n`)).length > 0],
    ["G-DETECT DB-DROP", DETECTORS["DB-DROP"].find(file("db/1.sql", "create table t (id int);")).length === 0, DETECTORS["DB-DROP"].find(file("db/2.sql", "drop table t;")).length > 0],
    ["G-DETECT OPS-MIGRATE-LOCK", DETECTORS["OPS-MIGRATE-LOCK"].find(file("db/1.sql", "create index concurrently i on t (a);")).length === 0, DETECTORS["OPS-MIGRATE-LOCK"].find(file("db/2.sql", "create index i on t (a);")).length > 0],
  ]
  // Session 1B: one detector per domain, on a clean and a broken example
  const domains = [
    ["frontend", "FE-IMG-ALT", "src/a.tsx", '<img src={logo} alt="Acme" width={40} height={40} />', "<img src={logo} />"],
    ["designer", "FE-FOCUS", "src/a.css", "button:focus-visible { outline: 2px solid; }", "button:focus { outline: none; }"],
    ["backend", "BE-EMPTY-CATCH", "src/a.js", "try { save() } catch (error) { report(error) }", "try { save() } catch {}"],
    ["fullstack", "FS-ACTION-NOAUTH", "app/actions.ts", '"use server"\nexport async function rename(id) {\n  const user = await requireUser()\n  await db.update(notes).where(owner(user, id))\n}', '"use server"\nexport async function rename(id) {\n  await db.update(notes).where(eq(notes.id, id))\n}'],
    ["mobile", "MB-PERMISSION", "ios/App/Info.plist", "<key>NSCameraUsageDescription</key>\n<string>To scan a receipt</string>", "<key>NSCameraUsageDescription</key>\n<string></string>"],
    ["game", "GM-LOOKUP-TICK", "Assets/Enemy.cs", "void Update() {\n  target.Move();\n}", 'void Update() {\n  GameObject.Find("Player").Move();\n}'],
    ["graphics", "GX-DPR", "src/scene.js", "renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))", "renderer.setPixelRatio(window.devicePixelRatio)"],
    ["devops", "OPS-LATEST", "Dockerfile", "FROM node:24.9.0-slim", "FROM node:latest"],
    ["cloud", "OPS-K8S-GUARD", "k8s/web.yaml", K8S("          resources: { limits: { memory: 256Mi } }\n          readinessProbe: { httpGet: { path: /ready, port: 80 } }\n"), K8S("")],
    ["systems", "SY-C-BOUNDS", "src/a.c", 'snprintf(out, sizeof out, "%s", name);', "strcpy(out, name);"],
    ["data", "DT-COLLECT", "pipelines/sales.py", "from pyspark.sql import SparkSession\ntotals = df.groupBy('day').count()", "from pyspark.sql import SparkSession\nrows = df.collect()"],
    ["ml", "ML-FIT-TEST", "train.py", "scaler.fit(X_train)", "scaler.fit(X_test)"],
    ["database", "DB-TX-CONCURRENT", "db/migrations/2.sql", "create index concurrently i on t (a);", "begin;\ncreate index concurrently i on t (a);\ncommit;"],
    ["security", "SEC-EVAL", "src/a.js", "const total = Number(input)", "const total = eval(input)"],
    ["qa", "QA-ONLY", "a.test.js", 'it("adds", () => { expect(add(1, 2)).toBe(3) })', 'it.only("adds", () => { expect(add(1, 2)).toBe(3) })'],
    ["sdet", "SD-SLEEP", "e2e/a.spec.ts", 'await expect(page.getByText("Saved")).toBeVisible()', "await page.waitForTimeout(2000)"],
  ]
  return [
    ...tests.map(([name, clean, mutant]) => ({ name, ok: clean && mutant, clean, mutant })),
    ...domains.map(([domain, id, path, good, bad]) => {
      const clean = DETECTORS[id].find(file(path, good)).length === 0
      const mutant = DETECTORS[id].files(path) && DETECTORS[id].find(file(path, bad)).length > 0
      return { name: `${domain}: G-DETECT ${id}`, domain, ok: clean && mutant, clean, mutant }
    }),
  ]
}

const K8S = (guards) => `apiVersion: apps/v1
kind: Deployment
metadata: { name: web }
spec:
  template:
    spec:
      containers:
        - name: web
          image: registry.local/web:1.4.2
${guards}`

export { doctorFeatures } from "./features.js"

/** `kriya doctor --gates`: the matrix and the self-tests; false if a self-test fails. */
export async function doctorGates(io = {}) {
  const say = io.say ?? ((line) => process.stdout.write(`${line}\n`))
  let ok = true
  for (const t of await gateSelfTests()) {
    say(`${t.ok ? "ok  " : "FAIL"}  self-test ${t.name}${t.ok ? "" : ` — ${t.clean ? "" : "flags clean code"}${!t.clean && !t.mutant ? ", " : ""}${t.mutant ? "" : "misses the planted problem"}`}`)
    if (!t.ok) ok = false
  }
  for (const r of await gateMatrix(io)) say(`${r.works ? "works" : "not checked here"}  ${r.gate}${r.works ? "" : ` (needs ${r.needs})`}`)
  return ok
}
