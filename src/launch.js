import { spawn, spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { broadcastRun } from "./daemon.js"
import { BODY_ENCODING, ORCHESTRA_ALIAS, startGatewayProxy } from "./gateway-proxy.js"
import { createGovernor, governorSettings, governorStateFile } from "./governor.js"
import { CASCADE_ALIAS, cascadeName, shortName } from "./orchestra.js"
import { BASE_PATH, KriyaError, models, unreachable } from "./api.js"
import { compactionEnv } from "./compact-controls.js"
import { LARGE_WINDOW_PATCH, turboFor } from "./presets.js"
import { applyWorkforce, DEFAULT_MODE, modeEnv, SET_BY_PERSON, STANDALONE_SWITCHES, WORK_ENGINES } from "./modes.js"
import { chosenLocal, LOCAL_WORKER, localPicks, localRoutes, localWorker } from "./local-model.js"
import { launchOwn, ownFile, readOwn } from "./own-models.js"
import { answerLedger } from "./activity-ledger.js"
import { usageReporter } from "./own-usage.js"
import { dailyCap, spendGuard, usd } from "./spend.js"
import { headCallCap, LOCAL_LEAD_ALIAS } from "./local-lead.js"
import { CLIENT_VERSION, DSH_BIN, kriyaHome } from "./paths.js"
import { AGENT_SUPABASE_HOME } from "./cockpit.js"
import { ensureProfile } from "./profiles.js"
import { relinkMovedSkills } from "./local-skills.js"
import { projectRoot } from "./skill-switches.js"

// Booting stays DSH's: `node <pinned dsh>/lib/bin.js --profile <name> …` with
// the Kriya home as DSH_HOME. The Kriya rows read three launch variables:
// the gateway address, the client version for X-Kriya-Harness, and the
// device token. The token's name contains TOKEN, so DSH scrubs it from every
// shell the agent runs (dsh-subprocess SENSITIVE_ENV_PATTERN; tested).

export const TOKEN_ENV = "KRIYA_DEVICE_TOKEN"

// Kriya's tier aliases in the order a session starts on them. A free plan may
// allow only budget; starting on a tier the plan lacks fails every request
// with tier_not_allowed
export const START_TIERS = ["balanced", "budget", "escalation"]

/**
 * The tiers the plan allows (GET /models), in START_TIERS order, and the
 * one a session starts on. The model picker offers only these, so a tier
 * the plan refuses (tier_not_allowed on every request) can't be chosen.
 * When Kriya can't be asked, all of them: the gateway still refuses what
 * the plan lacks, and a short outage mustn't leave the picker empty.
 */
export async function planTiers(device, list = models, { standalone = false } = {}) {
  const all = { start: START_TIERS[0], allowed: [...START_TIERS], names: {}, limits: {}, images: [], encodings: [] }
  if (!device) return standaloneTiers("signed_out")
  if (standalone) return standaloneTiers("requested")
  try {
    const answer = await list(device.url, device.token)
    const data = answer.data
    // The request-body forms Kriya decodes (src/gateway-proxy.js); none from an older Kriya
    const encodings = Array.isArray(answer.bodyEncodings) ? answer.bodyEncodings.filter((e) => typeof e === "string") : []
    const offered = new Set(data.map((model) => model.id))
    const allowed = START_TIERS.filter((tier) => offered.has(tier))
    // Harness 2.0 W2: the owner's head and worker levels, only if both are offered and differ
    const o = answer.orchestra
    // Cascade (ORCHESTRA.md §8): Kriya's third level, only a different tier the plan allows
    const coder =
      o &&
      allowed.includes(o.coder) &&
      o.coder !== o.head &&
      o.coder !== o.worker
        ? o.coder
        : undefined
    const orchestra = o && allowed.includes(o.head) && allowed.includes(o.worker) && o.head !== o.worker ? { head: o.head, worker: o.worker, ...(coder && { coder }) } : undefined
    // Harness 2.0: the owner turned the workforce on for this device (Kriya's harness.workforce)
    const workforce = answer.workforce === 1
    // S-1: the owner offers local models (Kriya's harness.localModels)
    const localModels = answer.localModels === 1
    // The owner's Developer tab (Kriya's harness.cockpit)
    const cockpit = answer.cockpit === 1
    // Own models: the person may use their own keys and orchestration (Kriya's harness.ownModels)
    const ownModels = answer.ownModels === 1
    // Harness 3.0 (HXD-22): the owner's own 3.0 offers (harness.v3*), known ids only
    const v3 = Array.isArray(answer.v3) ? answer.v3.filter((id) => ["modes", "agents", "mission", "automations", "learning", "hooks"].includes(id)) : []
    const prices = modelPrices(data, allowed)
    return allowed.length ? { start: allowed[0], allowed, names: modelNames(data, allowed), limits: modelLimits(data, allowed), ...(Object.keys(prices).length && { prices }), images: allowed.filter((tier) => data.find((m) => m.id === tier)?.images === true), encodings, ...(orchestra && { orchestra }), ...(workforce && { workforce }), ...(localModels && { localModels }), ...(cockpit && { cockpit }), ...(ownModels && { ownModels }), ...(v3.length && { v3 }) } : { ...all, encodings }
  } catch (error) {
    // A suspended host (Render's 503), a network error or a timeout: this computer carries on alone
    if (unreachable(error)) return standaloneTiers("server_unreachable")
    // Kriya refused: said as such, never bypassed (the gateway refuses every request the same way)
    if (error instanceof KriyaError && REFUSED.has(error.status)) return { ...all, refused: { status: error.status, code: error.code, message: error.message } }
    // Anything else: Kriya answers the first request with the reason if it's refused
    return all
  }
}

// Sign-in, suspension and version refusals: these stay Kriya's to decide
const REFUSED = new Set([401, 403, 426])
export { unreachable }

/**
 * Standalone Mode: no Kriya account, `--standalone`, or Kriya unreachable.
 * Every Harness 2.0 feature runs on this computer, on the person's own keys and
 * local model through the local relay; no Kriya tier is offered (none answers).
 * @param {"signed_out" | "server_unreachable" | "requested"} reason
 */
export function standaloneTiers(reason) {
  return { start: START_TIERS[0], allowed: [], names: {}, limits: {}, images: [], encodings: [], standalone: true, reason, workforce: true, cockpit: true, ownModels: true, localModels: true }
}

// The contract's own rule for a model name (contract/contract.json /models)
const MODEL_NAME = /^[\p{L}\p{N} .()+\/:_-]{1,60}$/u

/**
 * What the picker shows per tier: the model the owner routes it to, as Kriya
 * names it ("DeepSeek V4.1 Flash"), with the tier added where two tiers run
 * on the same model. A tier without a usable name keeps "Kriya <tier>".
 */
export function modelNames(data, allowed) {
  const named = Object.fromEntries(
    data.filter((m) => allowed.includes(m.id) && typeof m.name === "string" && MODEL_NAME.test(m.name)).map((m) => [m.id, m.name])
  )
  const count = (name) => Object.values(named).filter((n) => n === name).length
  return Object.fromEntries(Object.entries(named).map(([tier, name]) => [tier, count(name) > 1 ? `${name} · ${tier}` : name]))
}

// DSH's own compaction headroom (dsh-compaction-basic headroomTokens)
const DSH_HEADROOM = 65536
// The most context a request may use: DSH's own default window. A model that
// holds more (the budget tier's holds 1,048,576) still compacts here, because
// cost grows with every token re-sent and quality falls on long contexts;
// raise it only when KriyaBench shows it pays (KU-ADR-09)
export const WORKING_WINDOW = 262144
const positive = (n) => Number.isSafeInteger(n) && n > 0

/**
 * What each tier's model holds (harness upgrade U3), from GET /models:
 * DSH then compacts before a smaller model's real window is full instead of
 * assuming 262,144 tokens for every tier (never more than WORKING_WINDOW). The output cap is the gateway's
 * (never above a quarter of the window) and the compaction headroom is a
 * quarter of the window at most, so DSH's trigger W − O − headroom stays
 * positive on small windows. A tier Kriya gives no limits for keeps DSH's
 * defaults, exactly as before.
 */
export function modelLimits(data, allowed) {
  return Object.fromEntries(
    data
      .filter((m) => allowed.includes(m.id) && positive(m.contextWindow) && positive(m.maxOutputTokens))
      .map((m) => {
        const window = Math.min(m.contextWindow, WORKING_WINDOW)
        const quarter = Math.floor(window / 4)
        return [m.id, { contextWindow: window, maxTokens: Math.min(m.maxOutputTokens, quarter), headroomTokens: Math.min(DSH_HEADROOM, quarter) }]
      })
  )
}

/** The first of START_TIERS the plan allows; balanced when Kriya can't be asked. */
export async function startTier(device, list = models) {
  return (await planTiers(device, list)).start
}

/** @param {{ url: string, token: string } | null} device */
/** The picker's name for the Orchestration choice: the model that leads, then the one that builds */
export function orchestraName(orchestra, names = {}) {
  const short = (tier) => shortName(names[tier] ?? `Kriya ${tier}`)
  return `Orchestration · ${short(orchestra.head)} + ${short(orchestra.worker)}`.slice(0, 64)
}

const nonNegInt = (n) => Number.isSafeInteger(n) && n >= 0

/**
 * Each tier's real integer price (micro-USD per million tokens) from GET /models (HXR-44).
 * Absent or null stays omitted so the forecast keeps displaying "price unknown".
 */
export function modelPrices(data, allowed) {
  return Object.fromEntries(
    data
      .filter((m) => allowed.includes(m.id) && m.price && nonNegInt(m.price.inputPerMTok) && nonNegInt(m.price.outputPerMTok))
      .map((m) => [m.id, { inputPerMTok: m.price.inputPerMTok, outputPerMTok: m.price.outputPerMTok }])
  )
}

export function launchEnv(device, base = process.env, mode = DEFAULT_MODE, tier = START_TIERS[0], allowed = START_TIERS, names = {}, limits = {}, images = [], orchestra, pick = false, local = null, own = null, standalone = false, prices = {}) {
  // Own models (src/own-models.js): ids, names and windows only; keys stay in the launcher's relay
  const ownModels = pick && own?.models?.length ? own.models : []
  const ownIds = ownModels.map((m) => m.id)
  // The person's own orchestration, when it's the one chosen (and the relay that routes it is on)
  const personal = Boolean(pick && own?.orchestra && orchestra === own.orchestra)
  // S-1: a found local server builds as the owner's orchestra's worker; in the person's own, only where they chose it
  // Standalone, it may also be a model of its own in the picker, with no orchestration
  const localOn = Boolean(local && pick && (orchestra ? !personal || orchestra.worker === LOCAL_WORKER : standalone))
  const levels = personal || !orchestra ? orchestra : localOn ? { ...orchestra, worker: LOCAL_WORKER } : orchestra
  const named = { ...names, ...(localOn && { [LOCAL_WORKER]: `Local · ${local.base ?? local.model}`.slice(0, 80) }), ...Object.fromEntries(ownModels.map((m) => [m.id, m.name])) }
  const usable = (id) => START_TIERS.includes(id) || ownIds.includes(id) || (id === LOCAL_WORKER && localOn)
  const hidden = Boolean(standalone) && (ownIds.length > 0 || localOn)
  // Standalone: `{ reason, keep, keepName }`; `keep` is a Kriya tier the person pinned as DSH's default
  // model, kept in the picker (the relay sends it to their own model) so DSH doesn't refuse to start
  const sa = standalone ? (typeof standalone === "string" ? { reason: standalone } : standalone) : null
  const keep = hidden && START_TIERS.includes(sa?.keep) ? sa.keep : null
  if (keep) named[keep] = `${String(sa.keepName ?? "Your model").slice(0, 50)} · your saved default`
  const env = {
    ...base,
    // The mode always comes from `--mode` (or the default), never the shell
    ...modeEnv(mode),
    DSH_HOME: kriyaHome(),
    // Telemetry exporters are disabled rows in the kriya bundle; this is DSH's own switch too
    DSH_TELEMETRY_DISABLED: "1",
    KRIYA_CLIENT_VERSION: CLIENT_VERSION,
    // The agent's shell (and the app's terminal) inherit this: `kriya mcp` there never grants trust or takes a key
    KRIYA_AGENT_SHELL: "1",
    KRIYA_START_TIER: START_TIERS.includes(tier) ? tier : START_TIERS[0],
    // Read by the kriya provider row: the models the picker offers. Never from the shell
    // Standalone with a model of the person's own: no Kriya tier (none would answer); "none" matches no tier
    KRIYA_ALLOWED_TIERS: hidden ? (keep ?? "none") : (allowed.filter((t) => START_TIERS.includes(t)).length ? allowed.filter((t) => START_TIERS.includes(t)) : START_TIERS).join(","),
    // The picker's name per tier (modelNames), as JSON. Never from the shell
    KRIYA_MODEL_NAMES: JSON.stringify(Object.fromEntries(Object.entries(named).filter(([t, n]) => usable(t) && typeof n === "string" && n.length <= 80))),
    // Each tier's context window, output cap and compaction headroom (modelLimits), as JSON. Never from the shell
    KRIYA_MODEL_LIMITS: JSON.stringify(Object.fromEntries(Object.entries(limits).filter(([t]) => START_TIERS.includes(t)))),
    // The tiers whose model takes images, as GET /models says. Never from the shell
    KRIYA_MODEL_IMAGES: images.filter((t) => START_TIERS.includes(t)).join(","),
  }
  // Served tier prices come only from Kriya's GET /models (HXR-44), never from the shell
  delete env.KRIYA_MODEL_PRICES
  const servedPrices = Object.fromEntries(
    Object.entries(prices && typeof prices === "object" ? prices : {}).filter(
      ([t, p]) => START_TIERS.includes(t) && p && nonNegInt(p.inputPerMTok) && nonNegInt(p.outputPerMTok)
    )
  )
  if (Object.keys(servedPrices).length) env.KRIYA_MODEL_PRICES = JSON.stringify(servedPrices)
  // Harness 2.0 W2: the head and worker levels come only from Kriya's GET /models, never the shell
  delete env.KRIYA_ORCHESTRA_HEAD
  delete env.KRIYA_ORCHESTRA_WORKER
  delete env.KRIYA_ORCHESTRA_PICK
  delete env.KRIYA_ORCHESTRA_CODER
  delete env.KRIYA_CASCADE_PICK
  delete env.KRIYA_CASCADE_NAME
  delete env.KRIYA_LOCAL_LEAD_PICK
  delete env.KRIYA_LOCAL_LEAD_NAME
  delete env.KRIYA_ORCHESTRA_NAME
  delete env.KRIYA_LOCAL_MODEL_ID
  delete env.KRIYA_LOCAL_MODEL_LABEL
  delete env.KRIYA_LOCAL_CONTEXT
  delete env.KRIYA_LOCAL_MODELS
  delete env.KRIYA_OWN_MODELS
  delete env.KRIYA_OWN_MODEL_IDS
  delete env.KRIYA_KEY_HASHES
  delete env.KRIYA_EFFORT_MODELS
  // The governor's relay only from this launcher (re-added below for its own governor, or a governed child), never inherited
  delete env.KRIYA_GOVERNOR_RELAY
  delete env.KRIYA_GOVERNOR_URL
  // Standalone Mode only from the launcher, never the shell (plugins read it: src/api.js deviceFromEnv)
  delete env.KRIYA_STANDALONE
  delete env.KRIYA_STANDALONE_REASON
  if (sa) {
    env.KRIYA_STANDALONE = "on"
    if (sa.reason) env.KRIYA_STANDALONE_REASON = sa.reason
  }
  // Standalone, the session starts on the person's own model, else the local one
  if (hidden) env.KRIYA_START_TIER = ownIds[0] ?? LOCAL_WORKER
  if (standalone && localOn) {
    env.KRIYA_LOCAL_MODEL_ID = local.model
    env.KRIYA_LOCAL_MODEL_LABEL = named[LOCAL_WORKER]
  }
  // Harness 3.1 compact-controls (HXD-25, approved 2026-12-20): apply saved compaction settings at startup
  // when compact-controls is on; never trust shell-supplied KRIYA_COMPACT_* values.
  delete env.KRIYA_COMPACT_AUTO
  delete env.KRIYA_COMPACT_THRESHOLD
  delete env.KRIYA_COMPACT_RETAIN
  if (env.KRIYA_COMPACT_CONTROLS === "on") Object.assign(env, compactionEnv(process.cwd()))
  // Harness 3.0 HX4 (MODES §5.1, HXD-18): Kriya Turbo only for a Standalone local model that passed
  // `kriya presets qualify`; never from the shell
  delete env.KRIYA_TURBO
  if (turboFor(env.KRIYA_LOCAL_MODEL_ID, { env })) env.KRIYA_TURBO = "on"
  // The window the local server really serves (the picker and compaction use it); unknown: the patch's 32k
  if (localOn && local.context) env.KRIYA_LOCAL_CONTEXT = String(local.context)
  // Every other installed model that can call tools, each its own picker entry (src/local-model.js localRoutes)
  if (localOn && local.others?.length) env.KRIYA_LOCAL_MODELS = JSON.stringify(localPicks(local))
  if (ownModels.length) {
    // The picker's extra models and their windows (no key, no address), and the key hashes DSH redacts by
    env.KRIYA_OWN_MODELS = JSON.stringify(ownModels.map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow })))
    env.KRIYA_OWN_MODEL_IDS = ownIds.join(",")
    if (own.hashes?.length) env.KRIYA_KEY_HASHES = own.hashes.join(",")
  }
  const valid = personal ? usable(levels.head) && usable(levels.worker) && levels.head !== levels.worker : orchestra && START_TIERS.includes(orchestra.head) && START_TIERS.includes(orchestra.worker)
  if (orchestra && valid) {
    env.KRIYA_ORCHESTRA_HEAD = levels.head
    env.KRIYA_ORCHESTRA_WORKER = levels.worker
    if (localOn && levels.worker === LOCAL_WORKER) {
      env.KRIYA_LOCAL_MODEL_ID = local.model
      env.KRIYA_LOCAL_MODEL_LABEL = named[LOCAL_WORKER]
    }
    // The picker's own "Orchestration" choice (only through the local relay, which turns it into the head tier):
    // sessions start on it, and picking a single model instead runs everything on that one model
    if (pick) {
      env.KRIYA_ORCHESTRA_PICK = ORCHESTRA_ALIAS
      env.KRIYA_ORCHESTRA_NAME = orchestraName(levels, named)
      env.KRIYA_START_TIER = ORCHESTRA_ALIAS
      // Local lead (src/local-lead.js): the session on the local worker, the head only in a few counted calls.
      // A choice next to Orchestration whenever the worker is this computer's model and the head isn't
      if (
        localOn &&
        levels.worker === LOCAL_WORKER &&
        levels.head !== LOCAL_WORKER
      ) {
        env.KRIYA_LOCAL_LEAD_PICK = LOCAL_LEAD_ALIAS
        env.KRIYA_LOCAL_LEAD_NAME = `Local lead · ${shortName(named[LOCAL_WORKER] ?? "Local")} + ${shortName(named[levels.head] ?? levels.head)}`.slice(0, 64)
        // KRIYA_LOCAL_LEAD=on: sessions start on it (only ever a choice the launcher offers)
        if (base.KRIYA_LOCAL_LEAD === "on")
          env.KRIYA_START_TIER = LOCAL_LEAD_ALIAS
      }
      // Cascade (src/orchestra.js): a third level, the coder, when the orchestration names one the picker
      // offers; then sessions start on it unless the person asked for another (KRIYA_CASCADE=off)
      const coder = levels.coder
      if (
        coder &&
        coder !== levels.head &&
        coder !== levels.worker &&
        coder !== LOCAL_WORKER &&
        (personal ? usable(coder) : START_TIERS.includes(coder))
      ) {
        env.KRIYA_ORCHESTRA_CODER = coder
        env.KRIYA_CASCADE_PICK = CASCADE_ALIAS
        env.KRIYA_CASCADE_NAME = cascadeName(levels, named)
        if (base.KRIYA_CASCADE !== "off" && base.KRIYA_LOCAL_LEAD !== "on")
          env.KRIYA_START_TIER = CASCADE_ALIAS
      }
  }
  }
  // Models that declared vision (Ollama's capability, an own model's `vision: true`) take images; Orchestration
  // and Cascade follow their head (the patch checks KRIYA_ORCHESTRA_HEAD against this list). Never from the shell
  const sees = [
    ...(localOn && local.vision === true ? [LOCAL_WORKER, ...(env.KRIYA_LOCAL_LEAD_PICK ? [env.KRIYA_LOCAL_LEAD_PICK] : [])] : []),
    ...(localOn ? localPicks(local).filter((p) => p.vision).map((p) => p.id) : []),
    ...ownModels.filter((m) => m.vision === true).map((m) => m.id),
  ]
  if (sees.length) env.KRIYA_MODEL_IMAGES = [...env.KRIYA_MODEL_IMAGES.split(",").filter(Boolean), ...sees].join(",")
  // Effort (src/effort.js): the picker ids that offer effort levels, OpenRouter models (it takes one effort
  // field for every model it serves) and the Orchestration and Cascade choices they lead
  if (base.KRIYA_EFFORT === "on") {
    const ids = ownModels.filter((m) => own?.routes?.[m.id]?.provider === "openrouter").map((m) => m.id)
    const led = ids.includes(env.KRIYA_ORCHESTRA_HEAD) ? [env.KRIYA_ORCHESTRA_PICK, env.KRIYA_CASCADE_PICK].filter(Boolean) : []
    if (ids.length) env.KRIYA_EFFORT_MODELS = [...ids, ...led].join(",")
  }
  // The folder sandbox denies writes to ~/.supabase, so the Supabase CLI couldn't start in the agent's shell;
  // a writable home of its own (any mode, since the mode can change mid-session). A home the person set wins
  if (!base.SUPABASE_HOME) env.SUPABASE_HOME = AGENT_SUPABASE_HOME
  // A token from the person's environment never stands in for the sign-in
  delete env[TOKEN_ENV]
  delete env.KRIYA_GATEWAY_URL
  if (device) {
    env[TOKEN_ENV] = device.token
    env.KRIYA_GATEWAY_URL = `${device.url}${BASE_PATH}`
  }
  return env
}

// CLI overlays outrank both user layers. Never replace a personalized preset or
// compaction config. KRIYA_OWN_MODELS comes only from launchEnv's serialized catalog.
function largeWindow(models) {
  try {
    const list = JSON.parse(models)
    return Array.isArray(list) && list.some(m => /^own-\d{1,3}$/.test(m?.id) && m.contextWindow >= 524288)
  } catch {
    return false
  }
}

export function dshArgs(profile, rest, env) {
  const base = [DSH_BIN, "--profile", profile]
  if (env.KRIYA_CONTEXT_ENGINE === "on" && env.KRIYA_OWN_MODELS &&
      !(env.KRIYA_COMPACT_CONTROLS === "on" && (env.KRIYA_COMPACT_THRESHOLD || env.KRIYA_COMPACT_RETAIN)) &&
      largeWindow(env.KRIYA_OWN_MODELS)) {
    const files = [join(env.DSH_HOME, "profiles", profile, "cordis.patch.yml"), join(env.DSH_HOME, "cordis.patch.yml")]
    if (files.some(file => existsSync(file) && /compaction-basic|preset-kriya-(standard|turbo)/.test(readFileSync(file, "utf8")))) {
      process.stderr.write("kriya: Keeping custom compaction or preset settings instead of the large-window default.\n")
    } else base.push("--patch", LARGE_WINDOW_PATCH)
  }
  return [...base, ...rest]
}

// Kriya's refusals reach DSH's OpenAI-compatible route as `{ error: "<code>",
// message }`, which pi-ai reports as `PI_AI_ERROR: <status> "<code>"`, dropping
// the sentence. Until the gateway answers in OpenAI's error shape, `kriya run`
// adds the plain words for the contract's codes (shortcut: headless only; the
// Web UI still shows the code; upgrade by changing the gateway's error shape).
export const REFUSALS = {
  cap_reached: "This month's Kriya Harness limit is reached. It resets on the 1st (India time), or raise it in your plan.",
  plan_not_allowed: "Kriya Harness isn't part of your plan.",
  context_length_exceeded: "The conversation grew past the model's context window and couldn't be compacted enough; start a new session or type /compact.",
  tier_not_allowed: "That model tier isn't on your plan; choose another in the model picker, or restart kriya to see only your plan's tiers.",
  harness_off: "Kriya Harness is switched off for now.",
  rate_limited: "Too many requests; wait a minute and try again.",
  upstream_unavailable: "Kriya's model provider isn't answering; try again shortly.",
  not_priced: "Kriya can't price this request yet; try again later.",
  unauthorized: "This device is signed out. Run kriya login.",
  suspended: "This Kriya account is paused.",
  upgrade: "Update Kriya Harness (npm install -g @kriya-ai/harness).",
  not_found: "Kriya Harness isn't available on this Kriya address; check it with kriya doctor.",
  bad_request: "Kriya couldn't read that request; update Kriya Harness and try again.",
  server_error: "Something went wrong in Kriya; try again shortly.",
  // H6: the mirror's refusals (the plugin handles them; listed for completeness)
  no_agent: "Choose the agent this computer works as in Kriya, Account → Devices.",
  mirror_summary_only: "This computer mirrors summaries only.",
  // H8: handoff and pull (kriya handoff / kriya pull print Kriya's own sentence)
  not_connected: "Connect GitHub in Kriya, Account → Apps, then hand off again.",
  too_large: "The changes are larger than a handoff allows.",
  patch_mismatch: "The upload was damaged on the way; hand off again.",
  no_checkpoint: "This workspace has no changes saved yet.",
  task_refused: "Kriya couldn't start the task for this handoff; try again shortly.",
}

const PI_AI_ERROR = /PI_AI_ERROR: \d{3} "([a-z_]+)"/

/** The plain sentence for a DSH error line naming a Kriya refusal, if any. */
export function explain(line) {
  const code = PI_AI_ERROR.exec(line)?.[1]
  return code && Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : null
}

const HTML_ERROR = /^dsh: \w+: (\d{3}) <(!DOCTYPE|html)/i

/**
 * Passes DSH's stderr through line by line, except a web page as an error
 * body: when Kriya's host answers with its own error page (a deploy, an
 * outage), DSH prints the whole HTML. That page is dropped and `explained`
 * says what happened instead.
 * @param {(text: string) => void} write
 */
export function htmlFilter(write) {
  let partial = ""
  let inPage = false
  const state = {
    /** @type {string | null} */
    explained: null,
    push(text) {
      const lines = (partial + text).split("\n")
      partial = lines.pop() ?? ""
      for (const line of lines) {
        if (inPage) {
          if (/<\/html>/i.test(line)) inPage = false
          continue
        }
        const page = HTML_ERROR.exec(line)
        if (page) {
          inPage = !/<\/html>/i.test(line)
          state.explained = `Kriya didn't answer (HTTP ${page[1]}); it may be restarting. Changes made so far stay in this folder; try again in a minute.`
          continue
        }
        write(`${line}\n`)
      }
    },
    end() {
      if (partial && !inPage) write(partial)
      partial = ""
    },
  }
  return state
}

/**
 * DSH's own terminal lines in Kriya Harness's words (owner, 2026-11-06): the
 * product people run is Kriya Harness; DSH stays credited in --version and
 * the notices. Only a line's leading "dsh web:" / "dsh:" changes.
 */
export function rebrand(text) {
  return text
    .replace(/^dsh web: opening the default browser; pass --no-open to disable/, "Kriya Harness: opening your browser (kriya --no-open to skip)")
    .replace(/^dsh web: /, "Kriya Harness: ")
    .replace(/^dsh: /, "kriya: ")
}

/** Writes a stream's text through `rebrand`, whole lines at a time */
function relines(stream, write) {
  let partial = ""
  stream.setEncoding("utf8")
  stream.on("data", (chunk) => {
    const lines = (partial + chunk).split("\n")
    partial = lines.pop() ?? ""
    for (const line of lines) write(`${rebrand(line)}\n`)
  })
  stream.on("end", () => partial && write(rebrand(partial)))
}

export const STANDALONE_TOKEN = "kriya-standalone"
const STANDALONE_WHY = {
  signed_out: "Not signed in to Kriya.",
  server_unreachable: "Kriya isn't reachable right now (offline, suspended or restarting).",
  requested: "--standalone:",
}
const REFUSAL_HINT = {
  401: "Run kriya login to sign this device in again.",
  403: "Ask your Kriya owner to turn Kriya Harness on, or resume the account.",
  426: "Update Kriya Harness: npm install -g @kriya-ai/harness.",
}
const OFFLINE_CORE = "select one of your own models or the local model in the model picker (set them up in the Developer tab), or run kriya login."
/** What a Kriya tier answers in Standalone Mode, per reason */
export const OFFLINE = {
  signed_out: `Kriya Harness is signed out, so Kriya's models aren't available: ${OFFLINE_CORE}`,
  server_unreachable: `The Kriya server is offline, so Kriya's models aren't available: ${OFFLINE_CORE.replace("or run kriya login.", "or restart kriya once Kriya is back.")}`,
  requested: `Kriya Harness runs with --standalone, so Kriya's models aren't available: ${OFFLINE_CORE.replace("or run kriya login.", "or restart kriya without --standalone.")}`,
}

/**
 * The model the person pinned as DSH's default for this profile (Settings or the
 * picker writes `agent-default-model` into their own patch files), when it's Kriya's
 * provider; null otherwise. Their files are only read, never changed.
 * shortcut: a line match on the block DSH itself writes, not a YAML parser; a hand-written
 * flow-style row is missed (then DSH's own error says which model it lacks)
 */
export function pinnedModel(profile, home = kriyaHome()) {
  let found = null
  for (const file of [join(home, "profiles", profile, "cordis.patch.yml"), join(home, "cordis.patch.yml")]) {
    let text
    try {
      text = readFileSync(file, "utf8")
    } catch {
      continue
    }
    const block = /^- id: agent-default-model\n((?:[ \t]+.*\n?)*)/m.exec(text)?.[1]
    if (!block) continue
    const provider = /^\s+provider:\s*['"]?([\w.-]+)/m.exec(block)?.[1]
    const model = /^\s+model:\s*['"]?([\w.:\/@+-]+)/m.exec(block)?.[1]
    // Later layers win (the home patch over the profile's)
    if (model) found = provider === undefined || provider === "kriya" ? model : null
  }
  return found
}

/** Runs DSH in the foreground, passing the terminal through; resolves with its exit code. */
export async function runDsh(profile, rest, device, mode = DEFAULT_MODE, { standalone: asked = false } = {}) {
  ensureProfile(profile)
  // Skills linked from a plugin that updated since (best effort: never blocks a run)
  try {
    relinkMovedSkills()
  } catch {}
  // Harness 3.0 HX18 (PT-ENG-04): Swarm and Best-of-N worktrees a crash left behind, swept in the
  // background (loaded only when such folders exist, so a start without them pays nothing)
  if (["swarm", "bon", "agents-runs"].some((d) => existsSync(join(kriyaHome(), d)))) import("./swarm.js").then((m) => m.sweepRunDirs()).catch(() => undefined)
  const headless = profile === "kriya-run"
  const tiers = await planTiers(device, models, { standalone: asked })
  const { standalone } = tiers
  const say = (text) => process.stderr.write(`kriya: ${text}\n`)
  if (tiers.refused) say(`Kriya refused this device (${tiers.refused.status}): ${tiers.refused.message} ${REFUSAL_HINT[tiers.refused.status]}`)
  // H4-17: a cloned project pack applies nothing until the person accepts it; said once, at the start
  if (!headless && existsSync(join(projectRoot(process.cwd()), ".kriya", "pack.json"))) {
    const note = (await import("./pack.js")).packNotice(process.cwd())
    if (note) say(note)
  }
  // H4-15: what the person kept running here, or what became of it
  if (!headless && process.env.KRIYA_LONG_JOBS !== "off" && existsSync(join(kriyaHome(), "jobs"))) {
    const note = await import("./kept-jobs.js").then((m) => m.jobsNotice(projectRoot(process.cwd()))).catch(() => undefined)
    if (note) say(note)
  }
  if (standalone) say(`${STANDALONE_WHY[tiers.reason]} Standalone Mode: Harness 4.0 runs on this computer with your own API keys or a local model (Developer tab). Kriya's own models come back with kriya login${tiers.reason === "requested" ? " and without --standalone" : ""}.`)
  // Harness 2.0: the owner's switches (standalone: this computer's), where the person set none of their own (src/modes.js applyWorkforce)
  const turned = applyWorkforce(process.env, tiers.workforce, standalone ? STANDALONE_SWITCHES : undefined)
  // The Developer tab from the owner's settings (standalone: always), unless the person said --no-cockpit
  if (tiers.cockpit && !(process.env[SET_BY_PERSON] ?? "").split(",").includes("cockpit")) process.env.KRIYA_COCKPIT = "on"
  // Work modes (src/work.js) decide per session whether the critic, milestones, effort and auto-continue run
  if (process.env.KRIYA_WORK_MODES === "on" && process.env.KRIYA_LOOP === "on") turned.push(...applyWorkforce(process.env, true, WORK_ENGINES))
  if (turned.length) say(`${standalone ? "Harness 4.0 is on" : "Harness 4.0 is on from your Kriya owner settings"}: ${turned.join(", ")}. Turn one off with --no-<name>, e.g. --no-${turned[0]}.`)
  // Crew (on by default, owner 2026-12-02): each step gets its role's cartridge, shipped with Kriya
  // Harness when Kriya serves none; only where the person didn't turn cartridges off themself
  if (process.env.KRIYA_CREW === "on" && applyWorkforce(process.env, true, ["cartridges"]).length) say("Crew is on: each step gets its role's guidance (Crew page). Turn it off with --no-crew.")
  // Standalone, the relay is the only way to a model, so KRIYA_RELAY=off doesn't apply
  const relayOn = standalone || (Boolean(device) && process.env.KRIYA_RELAY !== "off")
  // Own models (src/own-models.js): the person's keys and orchestration, with the owner's
  // harness.ownModels and the relay that routes them; keys stay in this process
  const own = tiers.ownModels && relayOn ? launchOwn(ownFile(), { allowed: tiers.allowed, local: true }) : null
  if (tiers.ownModels && !relayOn && readOwn().models.length) process.stderr.write("kriya: your own models need the local relay (KRIYA_RELAY=off turns it off); using Kriya's models.\n")
  const personChose = (process.env[SET_BY_PERSON] ?? "").split(",")
  // Their orchestration from the Developer tab counts as their choice, under any --no-orchestra of theirs
  if (own?.orchestra && !personChose.includes("orchestra")) process.env.KRIYA_ORCHESTRA = "on"
  if (own?.orchestra?.worker === LOCAL_WORKER && !process.env.KRIYA_LOCAL_MODEL) process.env.KRIYA_LOCAL_MODEL = "on"
  // Harness 2.0 W2: with the orchestra on, the session itself runs on the head level: the person's own, else Kriya's offer
  const orchestrating = process.env.KRIYA_ORCHESTRA === "on" && process.env.KRIYA_LOOP === "on"
  let orchestra = orchestrating ? (own?.orchestra ?? tiers.orchestra) : undefined
  // The local model the person chose in the Developer tab, unless they named one at launch
  const chosen = chosenLocal()
  if (chosen && !process.env.KRIYA_LOCAL_MODEL_NAME) process.env.KRIYA_LOCAL_MODEL_NAME = chosen.name
  if (chosen && !process.env.KRIYA_LOCAL_MODEL) process.env.KRIYA_LOCAL_MODEL = "on"
  // Standalone with no model of their own: a model server already running on this computer is found
  // without a flag (Ollama, LM Studio; loopback only). KRIYA_LOCAL_MODEL=off keeps it out
  if (standalone && !own?.models.length && !process.env.KRIYA_LOCAL_MODEL) process.env.KRIYA_LOCAL_MODEL = "auto"
  // S-1: `--local-model`, with the owner's offer, the orchestra and the relay (which sends the local model's requests)
  const { local, note } = await localWorker(process.env, { offered: Boolean(tiers.localModels) && relayOn, orchestra, alone: standalone })
  if (note) say(note)
  if (orchestra && orchestra === own?.orchestra && orchestra.worker === LOCAL_WORKER && !local) {
    say(standalone ? "your orchestration builds on the local model, which isn't available now; using your models one at a time." : "your orchestration builds on the local model, which isn't available now; using Kriya's orchestration instead.")
    orchestra = tiers.orchestra
  }
  if (standalone && !own?.models.length && !local) say("no model is set up yet: open the Developer tab and add an API key (OpenRouter, OpenAI, …), or start Ollama (ollama pull qwen2.5-coder:7b) or LM Studio and restart kriya, or run kriya login.")
  if (orchestra && orchestra === own?.orchestra) {
    const name = (id) => own.models.find((m) => m.id === id)?.name ?? (id === LOCAL_WORKER ? `Local · ${local?.base ?? local?.model}` : tiers.names?.[id] ?? `Kriya ${id}`)
    process.stderr.write(
      orchestra.coder
        ? `kriya: your Cascade: ${name(orchestra.head)} designs, ${name(orchestra.coder)} builds, ${name(orchestra.worker)} scouts.\n`
        : `kriya: your orchestration: ${name(orchestra.head)} leads, ${name(orchestra.worker)} builds.\n`)
  }
  // What the Developer tab may offer (plugins/cockpit): from Kriya's advert only, never the shell
  process.env.KRIYA_OWN_MODELS_OFFER = tiers.ownModels && relayOn ? "on" : "off"
  process.env.KRIYA_LOCAL_MODELS_OFFER = tiers.localModels && relayOn ? "on" : "off"
  // Harness 3.0: the owner's 3.0 offers, from Kriya's advert only, never the shell (automations need theirs, HXD-09)
  if (tiers.v3?.length) process.env.KRIYA_V3_OFFER = tiers.v3.join(",")
  else delete process.env.KRIYA_V3_OFFER
  // Counts of own-key and local calls for Kriya (src/own-usage.js); never content or keys
  // Standalone: a Kriya tier pinned as the default model goes to the session's own start (else DSH can't start)
  const keepTo = standalone ? (orchestra?.head ?? own?.models[0]?.id ?? (local ? LOCAL_WORKER : null)) : null
  const pinned = keepTo ? pinnedModel(profile) : null
  const keep = START_TIERS.includes(pinned) ? pinned : null
  const keepName = keep ? (own?.models.find((m) => m.id === keepTo)?.name ?? (keepTo === LOCAL_WORKER ? `Local · ${local.base ?? local.model}` : keepTo)) : null
  if (keep) say(`your saved default model is Kriya ${keep}; in Standalone Mode it runs on ${keepName}.`)
  // Standalone, nothing is sent: there is no Kriya to count for
  const reporter = own && device && !standalone ? usageReporter({ device, log: say }) : null
  // The person's daily limit on their own paid models (KRIYA_DAILY_CAP_USD or saved), Standalone too
  const cap = dailyCap()
  const spend = own
    ? spendGuard({
        file: join(kriyaHome(), "own-spend.json"),
        cap: dailyCap,
      })
    : null
  if (spend && cap.from === "damaged") say(spend.refusal())
  else if (spend && cap.unusable) say("KRIYA_DAILY_CAP_USD isn't an amount Kriya can read, so it's ignored; write it as 2 or 0.50.")
  if (spend && cap.microUsd !== null) {
    const { microUsd, unpriced, damaged } = spend.today()
    say(
      damaged
        ? spend.refusal()
        : `your own paid models stop for today at ${usd(cap.microUsd)} (${usd(microUsd)} used so far${unpriced ? `; ${unpriced} answer${unpriced === 1 ? "" : "s"} came without a cost and can't be counted` : ""}).`,
    )
  } else if (own?.models.length) say("your own paid models have NO daily limit: nothing here stops them from spending. Set one in the Developer tab (Models & API keys), or start with KRIYA_DAILY_CAP_USD=2.")
  const usage = [reporter?.add, spend?.add].filter(Boolean)
  // What each answer cost, for the Activity & cost page (H4-40, src/activity-ledger.js); counts only, on this computer
  const activity = process.env.KRIYA_RUN_RECORD === "on" ? answerLedger(say) : null
  // DSH and the Kriya plugins reach Kriya through the local relay
  // (src/gateway-proxy.js): encoded bodies past the host's firewall, and a
  // block said as such. KRIYA_RELAY=off talks to Kriya directly, as before
  // Harness 3.0 governor (HX9, src/governor.js): one pace for this host, its children and Swarm parts. A `kriya run`
  // started by a host with KRIYA_GOVERNOR_URL uses that host's relay instead of starting its own; off, as before
  const governing = process.env.KRIYA_GOVERNOR === "on"
  const parentRelay = governing && relayOn && /^http:\/\/127\.0\.0\.1:\d+\/p\/[a-z]+$/.test(process.env.KRIYA_GOVERNOR_URL ?? "") ? process.env.KRIYA_GOVERNOR_URL : null
  const settings = governing ? governorSettings() : null
  const governor = governing && !parentRelay ? createGovernor({ rpm: settings.rpm, remote: settings.remote, spend: () => {
          const { microUsd } = spend ? dailyCap() : { microUsd: null }
          const today = microUsd === null ? null : spend.today()
          // A count that can't be read is the relay's to refuse, with the reason
          return !today || today.damaged ? null : { used: today.microUsd, cap: microUsd }
        } }) : null
  const relay = parentRelay
    ? { url: parentRelay, close: async () => {}, encoding: () => false }
    : relayOn
      ? await startGatewayProxy({
          replayContext: { cwd: process.cwd(), task: ["host", profile, process.cwd()] },
          ...(governor && { governor }),
          // Standalone: no Kriya behind it; only the person's own and local models answer
          target: standalone ? null : device.url,
          ...(standalone && { offline: OFFLINE[tiers.reason] }),
          encode: tiers.encodings.includes(BODY_ENCODING),
          // Harness 2.0: the picker's Orchestration choice reaches Kriya as the head tier
          ...((orchestra || keep) && { aliases: { ...(orchestra && { [ORCHESTRA_ALIAS]: orchestra.head }), ...(orchestra?.coder && { [CASCADE_ALIAS]: orchestra.head }),
            ...(orchestra && local && { [LOCAL_LEAD_ALIAS]: LOCAL_WORKER }),
            ...(keep && { [keep]: keepTo }) } }),
          ...(local && { local }),
          // The person's own models and every other local model, each to its own endpoint
          ...((own || local?.others?.length) && { routes: { ...(own?.routes ?? {}), ...localRoutes(local) } }),
          ...(usage.length && { onUsage: (u) => usage.forEach((add) => add(u)) }),
          ...(activity && { onAnswer: activity }),
        ...(spend && { spend }),
          // A Kriya deployed after launch is picked up without a restart
          ...(!standalone && { checkSupport: async () => ((await models(device.url, device.token)).bodyEncodings ?? []).includes(BODY_ENCODING) }),
          log: (text) => process.stderr.write(`kriya: ${text}\n`),
        })
      : null
  // The governor's state for `kriya governor` and Mission Control: counts only, every few seconds while running
  let stateTimer = null
  if (governor && relay) {
    const file = governorStateFile()
    const write = () => {
      try {
        writeFileSync(file, JSON.stringify({ at: Date.now(), pid: process.pid, relay: relay.url, ...governor.state() }), { mode: 0o600 })
      } catch {}
    }
    write()
    stateTimer = setInterval(write, 5000)
    stateTimer.unref?.()
  }
  // What this process runs, for Kriya's Control Center (no task text; nothing on a Kriya without it)
  const on = (name) => process.env[name] === "on"
  const broadcast = broadcastRun(standalone ? null : device, {
    kind: profile === "kriya-run" ? "run" : profile === "kriya-acp" ? "acp" : "app",
    mode,
    switches: { loop: on("KRIYA_LOOP"), loopV2: on("KRIYA_LOOP_V2"), budget: on("KRIYA_BUDGET"), anchor: on("KRIYA_ANCHOR"), browser: on("KRIYA_BROWSER") },
  })
  // Standalone: a stand-in token (DSH's route needs one; the relay never sends it anywhere)
  const childEnv0 = launchEnv(relay ? { ...(standalone ? { token: STANDALONE_TOKEN } : device), url: relay.url } : device, process.env, mode, orchestra ? orchestra.head : tiers.start, tiers.allowed, tiers.names, tiers.limits, tiers.images, orchestra, Boolean(relay), local ?? null, own, standalone && { reason: tiers.reason, keep, keepName }, tiers.prices)
  // The relay children use for the governor (src/swarm.js runChild adds the role path); only with the governor
  // A governed `kriya run` keeps its parent's address (plugins/features records the child)
  const childEnv = governor && relay ? { ...childEnv0, KRIYA_GOVERNOR_RELAY: relay.url } : parentRelay ? { ...childEnv0, KRIYA_GOVERNOR_URL: parentRelay } : childEnv0
  if (childEnv.KRIYA_LOCAL_LEAD_PICK)
    say(
      `${childEnv.KRIYA_LOCAL_LEAD_NAME}: the session and its builders run on this computer; the frontier model only refines plans and diagnoses stuck steps, at most ${headCallCap()} calls a session.${childEnv.KRIYA_START_TIER === LOCAL_LEAD_ALIAS ? " Sessions start on it." : " Pick it in the model list."}`,
    )
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, dshArgs(profile, rest, childEnv), {
      // stdout: the answer (kriya run) and ACP's protocol frames pass untouched;
      // the Web UI's stdout carries only log lines, rebranded like stderr
      stdio: ["inherit", profile === "kriya" ? "pipe" : "inherit", "pipe"],
      env: childEnv,
    })
    let explained = null
    const filter = htmlFilter((text) => process.stderr.write(rebrand(text)))
    if (child.stdout) relines(child.stdout, (text) => process.stdout.write(text))
    if (!headless) relines(child.stderr, (text) => process.stderr.write(text))
    if (headless) {
      let buffered = ""
      // Whole characters per chunk, so a split one never reaches the filter
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk) => {
        filter.push(chunk)
        buffered = (buffered + chunk).slice(-4096)
        explained ??= explain(buffered) ?? filter.explained
      })
    }
    // Ctrl-C reaches the child directly (same process group): forwarding it
    // too would be a second interrupt, which DSH treats as force-exit. A
    // SIGTERM or SIGHUP sent to kriya alone is passed on, or DSH would outlive it
    process.on("SIGINT", () => {})
    for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal))
    child.on("error", (error) => {
      relay?.close()
      // As on close: no state writes or governor left running after a child that never started
      if (stateTimer) clearInterval(stateTimer)
      governor?.close()
      fail(error)
    })
    // close, not exit: stderr may still hold the last lines when DSH exits
    child.on("close", (code, signal) => {
      relay?.close()
      if (stateTimer) clearInterval(stateTimer)
      governor?.close()
      // Kriya hears how it ended before kriya exits (each request is capped at 5 s)
      const ended = broadcast.end(code === 0 ? "completed" : signal ? "stopped" : "failed", code ?? undefined)
      filter.end()
      explained ??= filter.explained
      if (explained) process.stderr.write(`kriya: ${explained}\n`)
      // The last own-model counts go before kriya exits (best effort)
      Promise.allSettled([ended, reporter?.close()]).finally(() => done(code ?? (signal ? 1 : 0)))
    })
  })
}

/** Composes a profile without booting it (`--dump-config`); returns the YAML. */
export function dumpConfig(profile, device = null, mode = DEFAULT_MODE) {
  ensureProfile(profile)
  const env = launchEnv(device, process.env, mode)
  const result = spawnSync(process.execPath, dshArgs(profile, ["--dump-config"], env), {
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.status !== 0) {
    throw new Error(`dsh --dump-config failed for ${profile}: ${(result.stderr || "").trim().slice(0, 500)}`)
  }
  return result.stdout
}
