import { createHash } from "node:crypto"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { RULES_DIR } from "../../src/rules.js"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { beginWriter, confinedExecution, endWriter, executionProof, readAllowed } from "../../src/execution-proof.js"
import { createLedger, shareLedger } from "../../src/egress.js"
import { isNever, NEVER_NOTE, neverGuard, neverSource, readNever, wallAround } from "../../src/never-send.js"
import { KEPT, keepsJob } from "../../src/long-jobs.js"
import { kriyaHome } from "../../src/paths.js"
import { HIDDEN, hideDeep, namedFiles, NOTE, projectSecrets } from "../../src/project-secrets.js"
import { passedSecrets } from "../../src/ready.js"
import { HIDDEN_SESSION, hidesSession } from "../../src/session-shell.js"
import { askedModel, taskStream } from "../../src/activity-ledger.js"
import { sessionStops } from "../../src/continue.js"
import { dailyCap, spendGuard } from "../../src/spend.js"
import { projectKey } from "../../src/runrecord.js"
import { budgetRoot, safeRealpath } from "../../src/skill-switches.js"

// Own models (Kriya-Tavi docs/kriya-harness/OWN_MODELS.md): the person's API
// keys never reach a model. DSH's sandbox limits writes, not reads, so a tool
// could print ~/.kriya/own-models.json. Two layers:
// - every tool result passes through here last: any word whose sha256 is one
//   of the saved keys' is replaced before the model sees it. This process holds
//   only hashes (KRIYA_KEY_HASHES from the launcher, and the ones secretHashes reads below);
// - a tool call that names the key file is refused.

// 2026-12-16 (owner's forensic pass): the same two layers for every secret Kriya keeps in its
// home, not only own-model keys: MCP server keys, the web search key and the Kriya device token.
// Their values are read from those files here (re-read when a file changes) and kept as hashes;
// the file guard is registered always, not only when an own-model key exists.
export const name = "kriya-keyguard"
export const inject = ["tools"]

export const REDACTED = "[redacted: your API key]"
export const KEY_FILE = "own-models.json"
const WORD = /[\x21-\x7e]{8,400}/g
const STRIP = /^["'`([{<]+|["'`)\]}>,;:.]+$/g
const MAX_SCAN = 4 * 1024 * 1024

const sha = (text) => createHash("sha256").update(text).digest("hex")

/** The text with every saved key replaced, found by hash only */
export function redactKeys(text, hashes) {
  if (!hashes.size || typeof text !== "string" || !text) return text
  const scanned = text.length > MAX_SCAN ? text.slice(0, MAX_SCAN) : text
  const known = (s) => s.length >= 8 && hashes.has(sha(s))
  const out = scanned.replace(WORD, (word) => {
    if (hashes.has(sha(word))) return REDACTED
    // A key in quotes or brackets ("sk-…", or one holding `=`/`:` itself, as base64 padding does)
    const whole = word.replace(STRIP, "")
    if (known(whole)) return word.replace(whole, REDACTED)
    // After a `=`/`:` (KEY=abc==, "key":"id:secret"): every tail from each delimiter, longest first
    for (let i = 0; i < word.length; i++) {
      if (word[i] !== "=" && word[i] !== ":") continue
      const tail = word.slice(i + 1)
      const bare = tail.replace(STRIP, "")
      if (known(bare)) return `${word.slice(0, i + 1)}${tail.replace(bare, REDACTED)}`
    }
    // Between delimiters (KEY=sk-…:x); each delimiter kept as it was
    const parts = word.split(/([=:])/)
    let changed = false
    const fixed = parts.map((p, i) => {
      const bare = i % 2 ? "" : p.replace(STRIP, "")
      if (!known(bare)) return p
      changed = true
      return p.replace(bare, REDACTED)
    })
    return changed ? fixed.join("") : word
  })
  return text.length > MAX_SCAN ? `${out}${text.slice(MAX_SCAN)}` : out
}

/** tools/post-execute (outermost): the model-facing content through `cleaner(exec)`; `note(exec)` is added when it hid something, and with `each` a value's strings are cleaned one by one, before they are JSON */
const cleaned = (cleaner, { note = () => undefined, each = false } = {}) => async (exec, result, next) => {
  const decision = await next()
  if (decision?.kind !== "accept") return decision
  const clean = cleaner(exec)
  const said = () => [note(exec)].filter(Boolean).map((text) => ({ type: "text", text }))
  if (Object.hasOwn(decision, "value")) {
    const text = JSON.stringify(decision.value)
    const safe = each ? JSON.stringify(hideDeep(decision.value, clean)) : clean(text)
    return safe === text ? decision : { kind: "accept", content: [{ type: "text", text: safe }, ...said()], ...(decision.additionalContexts && { additionalContexts: decision.additionalContexts }) }
  }
  const source = decision.content ?? result.content ?? []
  let changed = false
  const content = source.map((block) => {
    if (block?.type !== "text") return block
    const text = clean(block.text)
    if (text !== block.text) changed = true
    return text === block.text ? block : { ...block, text }
  })
  return changed ? { ...decision, content: [...content, ...said()] } : decision
}

/** Kriya's own keys, replaced by hash */
export function redactHook(source) {
  const current = typeof source === "function" ? source : () => source
  return cleaned(() => {
    const hashes = current()
    return (text) => redactKeys(text, hashes)
  })
}

/**
 * The project's own secrets (src/project-secrets.js; owner, 2026-12-22): hidden in what a tool returns, so they
 * never enter the conversation, and again in each request, for what comes in another way (a file the person
 * mentions, a hook's text, a reviewer's prompt). Every model call of this process goes through `llm/stream`.
 */
export function projectGuard(project = projectSecrets(), { note: says = NOTE } = {}) {
  const cwdOf = (agent) => agent?.session?.header?.cwd
  const told = new WeakSet()
  let clean = new WeakMap()
  let version = 0
  return {
    // Returns nothing: a value here would end the event before the other listeners
    created: ({ agent }) => void project.add(cwdOf(agent)),
    results: cleaned(
      (exec) => {
        project.add(cwdOf(exec.agent))
        project.refresh(namedFiles(exec.arguments, cwdOf(exec.agent)))
        // The never-send list also reads a result by the paths it names (H4-07)
        return project.results ? (text) => project.results(text, cwdOf(exec.agent)) : project.hide
      },
      { each: true, note: ({ agent }) => (!agent || told.has(agent) ? undefined : (told.add(agent), says)) }
    ),
    // A request is read-only here, so a cleaned one is sent in its place, as a call of its own: it comes through here
    // again with nothing left to hide. First in line, so every other listener sees each request once, and clean
    request(options, next) {
      project.refresh()
      if (version !== project.version) [clean, version] = [new WeakMap(), project.version]
      const safeOf = (m) => {
        if (!m || typeof m !== "object") return hideDeep(m, project.hide)
        if (!clean.has(m)) clean.set(m, hideDeep(m, project.hide))
        return clean.get(m)
      }
      const changed = {}
      for (const key of project.size ? ["messages", "system"] : []) {
        const value = options?.[key]
        const safe = Array.isArray(value) ? value.map(safeOf) : safeOf(value)
        if (Array.isArray(value) ? safe.some((m, i) => m !== value[i]) : safe !== value) changed[key] = safe
      }
      return Object.keys(changed).length ? this.stream({ ...options, ...changed }) : next()
    },
    // Written back, the name would replace the person's real value
    guard: (exec) => (JSON.stringify(exec?.arguments ?? "").includes(HIDDEN) ? `That text has a value Kriya hid from you (${HIDDEN}…]). ${NOTE}` : undefined),
  }
}

// Kriya's secret files: their names are Kriya's own, so naming one anywhere is refused
export const SECRET_FILES = Object.freeze([KEY_FILE, "mcp-secrets.json", "web-search.json"])
// The sign-in file's name is common in projects: refused only with Kriya's home in the call
export const DEVICE_FILE = "device.json"

// macOS and Windows file systems ignore case (OWN-MODELS.JSON is the same file); their 8.3 and linked paths too
const foldsCase = (platform) => platform === "darwin" || platform === "win32"
const homesOf = (home, fold) => [...new Set([home, safeRealpath(home)])].map((h) => fold(JSON.stringify(h).slice(1, -1)))

/** A tool call that names one of Kriya's secret files: refused */
export function fileGuard(exec, home = kriyaHome(), platform = process.platform) {
  const fold = foldsCase(platform) ? (s) => s.toLowerCase() : (s) => s
  const args = fold(JSON.stringify(exec?.arguments ?? ""))
  const named = SECRET_FILES.some((f) => args.includes(fold(f))) || (args.includes(fold(DEVICE_FILE)) && (args.includes(".kriya") || homesOf(home, fold).some((h) => args.includes(h))))
  return named ? "Kriya keeps your API keys and sign-in out of the agent's reach: no tool reads or changes that file." : undefined
}

// Harness 3.0 (HX13, HX14; CHANGE_IMPACT §3 keyguard row, add-only): Kriya's own stores, which no tool
// reads or writes: local memory (confirmed only by the person), hook trust (an agent edit must never trust
// its own hooks) and side answers (never in the main history)
// Harness 3.1 (add-only): the isolated web browser's profile (cookies of the sites the person approved)
// Harness 4.0 (add-only, H4-07): what left this computer, and the person's never-send list
// Harness 4.0 (add-only, H4-13, H4-15): which repositories the person linked, and the jobs they keep running
// Harness 4.0 (add-only, H4-14, H4-20): the project journal, which only the person writes, and the count of paid calls
// Harness 4.x (add-only, H4-40): the activity ledger, which names every project on this computer
// Harness 4.x (add-only, H4-42): Video's styles, notes and sessions, which only the person confirms
export const PROTECTED_DIRS = Object.freeze([RULES_DIR, "memory", "trust", "side", "web-browse", "egress", "journal", "connectors", "linked", "jobs", "scenarios", "activity", "campaigns", "video", "expectations", "data", "progress", "ran", "verify.json", "decision-replay", "video-rights", "premises", "decisions", "video-index", "connector-intents", "task-outages", "video-kits", "video-packs", "budgets.json", "own-spend.json"])
const STORE = new RegExp(`\\.kriya(?:\\\\|/)+(?:${PROTECTED_DIRS.join("|")})(?![\\w.-])`)
const STORE_ANY_CASE = new RegExp(STORE.source, "i")

const harness = safeRealpath(join(import.meta.dirname, "../.."))
const privateRoots = home => [...new Set([home, join(homedir(), ".kriya"), harness].map(safeRealpath))]

/** A tool call that names one of Kriya's stores under ~/.kriya: refused */
export function storeGuard(exec, home = kriyaHome(), platform = process.platform) {
  const fold = foldsCase(platform) ? (s) => s.toLowerCase() : (s) => s
  const raw = JSON.stringify(exec?.arguments ?? "")
  const args = fold(raw)
  if (/^(?:bash|pwsh)$/.test(exec.name) && /\bverify\s+expectations\s+approve\b/.test(exec.arguments?.command ?? ""))
    return "From inside a Kriya session, approving expectations is yours alone. Use your own terminal."
  if (/\b(?:budgets|own-spend)\.json\b|kriya\.(?:settings|models|cockpit)\b|x-kriya-budget/i.test(raw))
    return "Only the person can access budget settings and paid-model controls."
  const named = (foldsCase(platform) ? STORE_ANY_CASE : STORE).test(raw) || homesOf(home, fold).some((at) => PROTECTED_DIRS.some((d) => args.includes(`${at}/${d}`) || args.includes(`${at}\\\\${d}`)))
  const cwd = exec?.agent?.session?.header?.cwd ?? tmpdir()
  // An approved CLI invocation executes the entry point. Still check every argument after it.
  const cli = `"${process.execPath}" "${join(harness, "bin", "kriya.js")}" mcp add `
  if (exec.name === "bash" && exec.arguments?.sandbox_permissions === "danger-full-access" && exec.arguments.command?.startsWith(cli))
    exec = { ...exec, arguments: { ...exec.arguments, command: exec.arguments.command.slice(cli.length) } }
  const owned = privateRoots(home)
  if (!named && (neverGuard(exec, cwd, [...owned, join(cwd, ".kriya", RULES_DIR)]) || /(?:^|["\s])(?:\.\.[\\/]+)+kriya-harness(?=[\\/"\s]|$)|(?:~|\$HOME)[\\/]+\.kriya(?:[\\/]|")/i.test(raw)))
    return "Harness internals and owner stores are private."
  return named ? "Kriya keeps its memory, hook trust, side answers, web browser profile, project journal, linked repositories, kept jobs, replayed scenarios, campaigns, Video library and records of what was sent and spent out of the agent's reach: no tool reads or changes them." : undefined
}

// Where each secret file keeps its values
const SOURCES = [
  [KEY_FILE, (v) => Object.values(v?.keys ?? {}).map((k) => k?.key)],
  ["mcp-secrets.json", (v) => Object.values(v ?? {}).flatMap((server) => (server && typeof server === "object" ? Object.values(server) : []))],
  ["web-search.json", (v) => [v?.key]],
  [DEVICE_FILE, (v) => [v?.token]],
]

/**
 * The hashes of every secret in Kriya's home (plus `base`), re-read only when a file changed.
 * @returns {() => Set<string>}
 */
export function secretHashes(home = kriyaHome(), base = []) {
  let seen = null
  let hashes = new Set(base)
  return () => {
    const stamp = SOURCES.map(([f]) => {
      try {
        const st = statSync(join(home, f))
        return `${st.mtimeMs}:${st.size}`
      } catch {
        return "-"
      }
    }).join("|")
    if (stamp === seen) return hashes
    seen = stamp
    const next = new Set(base)
    for (const [f, values] of SOURCES) {
      try {
        for (const value of values(JSON.parse(readFileSync(join(home, f), "utf8")))) if (typeof value === "string" && value.length >= 8) next.add(sha(value))
      } catch {
        // No file, or a broken one: nothing to hide from it
      }
    }
    hashes = next
    return hashes
  }
}

export function apply(ctx) {
  const base = String(process.env.KRIYA_KEY_HASHES ?? "").split(",").filter((h) => /^[0-9a-f]{64}$/.test(h))
  // First in line, so it wraps every other listener and sees the final result
  ctx.on("tools/post-execute", redactHook(secretHashes(kriyaHome(), base)), true)
  const project = projectGuard(projectSecrets({ passed: passedSecrets() }))
  ctx.on("agent/created", project.created)
  ctx.on("tools/post-execute", project.results, true)
  ctx.on("llm/stream", project.request, true)
  // H4-15: here, not in plugins/long-jobs, so it holds with that switch off too
  // HXR-161: nor is the shell's marker taken away, which would make the person's commands the agent's
  const shellGuard = ({ name, arguments: given }) => (!["bash", "pwsh"].includes(name) ? undefined : keepsJob(given?.command) ? KEPT : hidesSession(given?.command) ? HIDDEN_SESSION : undefined)
  ctx.tools.guard((exec) => fileGuard(exec) ?? shellGuard(exec) ?? storeGuard(exec) ?? project.guard(exec))

  // Harness 4.0 H4-07. The never-send list: refused by name, closed to the shell, taken out of results and requests.
  // With an empty list none of the three changes anything
  const never = neverSource()
  const held = projectGuard(never, { note: NEVER_NOTE })
  ctx.on("agent/created", held.created)
  ctx.on("tools/post-execute", held.results, true)
  ctx.on("llm/stream", held.request, true)
  // Harness 4.x (add-only, H4-23): the same three filters for a listener inside them that cuts or saves a result's text
  // (they wrap every other listener, so it would see the text uncleaned). In their order; what they return is cleaned again
  const keys = redactHook(secretHashes(kriyaHome(), base))
  ctx.provide?.("kriyaFilters", {
    /** @returns {Promise<{ type: string, text?: string }[]>} the result's content with nothing hidden left in it */
    clean: async (exec, result) => (await held.results(exec, result, () => project.results(exec, result, () => keys(exec, result, async () => ({ kind: "accept" }))))).content ?? result.content,
  })
  let wallInstalled = () => false
  ctx.tools.guard((exec) => {
    const root = exec?.agent?.session?.header?.cwd ?? process.cwd()
    const list = readNever()
    const denied = neverGuard(exec, root, list)
    if (denied) return denied
    const shell = /^(bash|pwsh|terminal|terminal_send|run_code|workflow)$/.test(exec.name)
    if (list.length && /^(read|read_file)$/.test(exec.name)) {
      const path = exec.arguments?.path ?? exec.arguments?.file_path
      if (typeof path !== "string" || exec.arguments?.workdir) return "Read a single relative project file."
      try {
        readAllowed({ root }, path)
      } catch (error) {
        return "Cannot safely read this file (" + (error.code ?? error.message) + ")."
      }
    } else if (list.length && !(wallInstalled() && /^(bash|pwsh)$/.test(exec.name)) && !/^(kriya_plan|todo|ask_user|subagent)$/.test(exec.name)) {
      const proof = executionProof({ root, operationClass: shell ? "shell" : "external" })
      if (proof.state !== "pass") return proof.reason
    }
    if (shell || /^(write|edit|apply_patch|mcp_)/.test(exec.name)) beginWriter(exec, root)
    return undefined
  })
  ctx.on("tools/post-execute", (exec, result, next) => {
    endWriter(exec)
    return next()
  })
  ctx.inject?.(["sandbox"], ({ sandbox }) => {
    const { confine } = sandbox
    if (typeof confine !== "function") return
    const guarded = async (...args) => {
      const launch = await confine.apply(sandbox, args)
      const checked = confinedExecution(launch, { root: launch?.cwd ?? args[0]?.cwd ?? process.cwd(), operationClass: "shell" })
      // Keep the installed DSH code runner executable. Hide every package entry beside dependencies.
      const roots = privateRoots(kriyaHome()).filter(path => path !== harness)
      const entries = readdirSync(harness).filter(name => name !== "node_modules")
      return wallAround(checked, [...roots, ...entries.map(name => join(harness, name))])
    }
    sandbox.confine = guarded
    wallInstalled = () => sandbox.confine === guarded
  })
  // The record of what goes out: after both cleanings (they are first in line), so it sees what is really sent
  const ledger = createLedger({ headerOf: (id) => ctx.get?.("sessions")?.get(id)?.header, skip: (path) => isNever(path, readNever()) })
  shareLedger(ledger)
  ctx.on("llm/stream", (options, next) => {
    // Per-project ceilings apply before a session sends a paid call, even with
    // --no-budget. The relay independently checks the global ceiling.
    if (options?.sessionId && askedModel(options.model).where === "own") {
      const session = ctx.get?.("sessions")?.get(options.sessionId)
      const cwd = session?.header?.cwd
      if (cwd) {
        const cap = dailyCap({ project: projectKey(budgetRoot(cwd)) })
        if (cap.microUsd !== null) {
          const refusal = spendGuard({ file: join(kriyaHome(), "own-spend.json"), cap: () => cap }).refusal()
          if (refusal) {
            sessionStops.set(session, "daily spend cap")
            throw new Error(refusal)
          }
        }
      }
    }
    ledger.request(options)
    return taskStream(options?.sessionId, next)
  })
}
