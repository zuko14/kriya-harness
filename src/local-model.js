// S-1 local models (Kriya-Tavi docs/kriya-harness/LOCAL_MODELS.md; owner
// decision SI-01, 2026-11-24): with the owner's harness.localModels and
// `kriya --local-model`, a model on this computer or the person's own network
// (Ollama, LM Studio, vLLM: any OpenAI-compatible server) builds the
// orchestra's worker steps. Kriya's head still plans, reviews and takes over;
// the person stays signed in. Only loopback and private addresses: code never
// goes to a public host this way. The relay (src/gateway-proxy.js) sends the
// `local` model's requests there, without the Kriya device token.

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { isIP } from "node:net"
import { delimiter, dirname, join } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"

/** The model id DSH and the loop use for the local worker; never a Kriya tier */
export const LOCAL_WORKER = "local"

/** Where a local server usually answers: Ollama, then LM Studio */
export const KNOWN_SERVERS = [
  { name: "Ollama", url: "http://127.0.0.1:11434/v1" },
  { name: "LM Studio", url: "http://127.0.0.1:1234/v1" },
]

export const PROBE_MS = 1500
// Ollama serves 4,096 tokens unless told otherwise (OLLAMA_CONTEXT_LENGTH); a builder needs more
export const DEFAULT_CONTEXT = 32_768
const MODEL_ID = /^[\w.:\/@+-]{1,120}$/

/** Loopback, private (RFC 1918, IPv6 ULA) or a .local name: the person's own computer or network */
export function isLocalAddress(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  if (url.username || url.password) return false
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (host === "localhost" || host.endsWith(".local")) return true
  if (isIP(host) === 4) {
    const [a, b] = host.split(".").map(Number)
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  if (isIP(host) === 6) return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host)
  return false
}

/** The model to use: the one named (only if served), else the first "coder", else the first */
export function chooseModel(ids, wanted) {
  const served = ids.filter((id) => typeof id === "string" && MODEL_ID.test(id))
  if (wanted) return served.includes(wanted) ? wanted : null
  return served.find((id) => /coder/i.test(id)) ?? served[0] ?? null
}

/* ───────────────── Ollama: what each installed model can do ───────────────── */

// Below this, the harness's own instructions and tools don't fit and Ollama drops the start
export const MIN_CONTEXT = 16_384
// The Kriya variant's name: the same weights, a larger window (Ollama's `from` + `parameters`)
export const VARIANT = "-kriya"
// A model that runs agents needs tools; these are small, tool-capable and free
export const SUGGESTED = "qwen2.5-coder:7b"
// The picker lists the chosen local model and at most this many more
export const MAX_OTHERS = 11

/* ───────────── Ollama installed but not running: started, as its own app would ───────────── */

/** Where Ollama is installed on this computer, and how it starts; null when it isn't. */
export function ollamaInstall({ platform = process.platform, env = process.env, exists = existsSync, home = homedir() } = {}) {
  const onPath = (file) => (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, file)).find((p) => exists(p))
  if (platform === "darwin") {
    for (const app of ["/Applications/Ollama.app", join(home, "Applications", "Ollama.app")]) if (exists(app)) return { how: "the Ollama app", command: "open", args: ["-g", "-a", app] }
  }
  if (platform === "win32") {
    const base = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs", "Ollama") : null
    if (base && exists(join(base, "ollama app.exe"))) return { how: "the Ollama app", command: join(base, "ollama app.exe"), args: [] }
    const cli = (base && exists(join(base, "ollama.exe")) && join(base, "ollama.exe")) || onPath("ollama.exe")
    if (cli) return { how: "ollama serve", command: cli, args: ["serve"] }
    return null
  }
  const cli = onPath("ollama") ?? ["/usr/local/bin/ollama", "/opt/homebrew/bin/ollama", "/usr/bin/ollama"].find((p) => exists(p))
  return cli ? { how: "ollama serve", command: cli, args: ["serve"] } : null
}

/**
 * Starts Ollama when it's installed and not answering, and waits for it (at most `waitMs`).
 * Left running afterwards, as Ollama's own app leaves it. Never anything not installed.
 * @returns {Promise<{ started: true, how: string } | { started: false, why?: string }>}
 */
export async function startOllama({ fetchImpl = fetch, spawnImpl = spawn, install = ollamaInstall(), waitMs = 15_000, stepMs = 500, url = KNOWN_SERVERS[0].url } = {}) {
  const up = async () => {
    try {
      return (await fetchImpl(`${url}/models`, { signal: AbortSignal.timeout(PROBE_MS), redirect: "error" })).ok
    } catch {
      return false
    }
  }
  if (await up()) return { started: false }
  if (!install) return { started: false, why: "not installed" }
  try {
    const child = spawnImpl(install.command, install.args, { detached: true, stdio: "ignore", windowsHide: true })
    child.on?.("error", () => {})
    child.unref?.()
  } catch {
    return { started: false, why: "couldn't start" }
  }
  for (let waited = 0; waited < waitMs; waited += stepMs) {
    await new Promise((done) => setTimeout(done, stepMs))
    if (await up()) return { started: true, how: install.how }
  }
  return { started: false, why: "didn't answer in time" }
}

const ollamaRoot = (url) => url.replace(/\/v1\/?$/, "")
const json = async (fetchImpl, url, init = {}, timeoutMs = PROBE_MS * 2) => {
  const answer = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: "error" })
  if (!answer.ok) throw new Error(`${answer.status}`)
  return answer.json()
}

/**
 * One installed Ollama model, from /api/show: whether it can call tools, its
 * trained window and the window it's set to serve (null where Ollama doesn't say).
 */
export function describeOllama(name, show) {
  const caps = Array.isArray(show?.capabilities) ? show.capabilities : null
  const info = show?.model_info ?? {}
  const arch = info["general.architecture"]
  const trained = Number(info[`${arch}.context_length`]) || null
  const numCtx = Number(/(?:^|\n)\s*num_ctx\s+(\d+)/.exec(String(show?.parameters ?? ""))?.[1]) || null
  return { name, tools: caps ? caps.includes("tools") : null, vision: caps ? caps.includes("vision") : null, trained, numCtx }
}

/** Every model a local server offers, with what's known about it. Ollama answers fully; others list names only. */
export async function localModels(url, { fetchImpl = fetch } = {}) {
  const base = url.replace(/\/+$/, "")
  let tags = null
  try {
    tags = (await json(fetchImpl, `${ollamaRoot(base)}/api/tags`)).models
  } catch {
    tags = null
  }
  if (Array.isArray(tags)) {
    const names = tags.map((m) => m?.name ?? m?.model).filter((n) => typeof n === "string" && MODEL_ID.test(n)).slice(0, 40)
    const out = []
    for (const name of names) {
      try {
        out.push(describeOllama(name, await json(fetchImpl, `${ollamaRoot(base)}/api/show`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name }) })))
      } catch {
        out.push({ name, tools: null, vision: null, trained: null, numCtx: null })
      }
    }
    return { ollama: true, models: out }
  }
  const body = await json(fetchImpl, `${base}/models`)
  const ids = Array.isArray(body?.data) ? body.data.map((m) => m?.id).filter((id) => typeof id === "string" && MODEL_ID.test(id)) : []
  return { ollama: false, models: ids.map((name) => ({ name, tools: null, vision: null, trained: null, numCtx: null })) }
}

/**
 * The model to run: the one named, else a tool-capable coder, else any tool-capable one,
 * else one whose tools are unknown. Never one Ollama says can't call tools.
 * @returns {{ model: object } | { error: string }}
 */
export function pickLocal(models, wanted, where) {
  if (wanted) {
    const m = models.find((x) => x.name === wanted)
    if (!m) return { error: `${where} doesn't serve ${wanted}.` }
    if (m.tools === false) return { error: `${wanted} can't call tools, and Kriya Harness works through tools. Choose another, or: ollama pull ${SUGGESTED}` }
    return { model: m }
  }
  // Kriya's own variants aren't choices of their own: their model is (ensureContext reuses the variant)
  const pool = models.filter((m) => !m.name.endsWith(VARIANT))
  const rank = (m) => (m.tools === true ? 0 : 2) + (/coder|code/i.test(m.name) ? 0 : 1)
  const candidates = pool.filter((m) => m.tools !== false).sort((a, b) => rank(a) - rank(b))
  if (candidates.length) return { model: candidates[0] }
  if (models.length) return { error: `None of the models in ${where} can call tools (${models.map((m) => m.name).slice(0, 5).join(", ")}). Kriya Harness works through tools: ollama pull ${SUGGESTED}` }
  return { error: `${where} has no model yet. For example: ollama pull ${SUGGESTED}` }
}

/**
 * Ollama serves a model at its set window (num_ctx), 4,096 tokens unless set;
 * the OpenAI-compatible API can't change it per request. Below MIN_CONTEXT,
 * Kriya uses (and once creates) `<model>-kriya`: the same weights, a window of
 * 32k or the model's trained maximum. Nothing is downloaded or copied.
 * @returns {Promise<{ name: string, context: number, created: boolean } | { name: string, context: number | null, warning: string }>}
 */
export async function ensureContext(url, m, installed, { fetchImpl = fetch } = {}) {
  const want = Math.min(DEFAULT_CONTEXT, m.trained ?? DEFAULT_CONTEXT)
  if (m.numCtx && m.numCtx >= MIN_CONTEXT) return { name: m.name, context: m.numCtx, created: false }
  if (want < MIN_CONTEXT) return { name: m.name, context: m.trained, warning: `${m.name} was trained for ${m.trained} tokens only; Kriya Harness needs ${MIN_CONTEXT}. Choose a larger model.` }
  const variant = `${m.name}${VARIANT}`
  const existing = installed.find((x) => x.name === variant)
  if (existing?.numCtx && existing.numCtx >= MIN_CONTEXT) return { name: variant, context: existing.numCtx, created: false }
  try {
    await json(fetchImpl, `${ollamaRoot(url)}/api/create`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: variant, from: m.name, parameters: { num_ctx: want }, stream: false }) }, 60_000)
    return { name: variant, context: want, created: true }
  } catch {
    return { name: m.name, context: null, warning: `Ollama may serve ${m.name} with only 4,096 tokens, too few for Kriya Harness. Start Ollama with OLLAMA_CONTEXT_LENGTH=32768 ollama serve.` }
  }
}

/* ───────────────── the person's choice, kept on this computer ───────────────── */

const choiceFile = (home = kriyaHome()) => join(home, "local-model.json")

/** The local model the person chose in the Developer tab, or null. */
export function chosenLocal(home = kriyaHome()) {
  try {
    const v = JSON.parse(readFileSync(choiceFile(home), "utf8"))
    return typeof v?.name === "string" && MODEL_ID.test(v.name) ? { name: v.name } : null
  } catch {
    return null
  }
}

export function chooseLocal(name, home = kriyaHome()) {
  if (name === null) return rmSync(choiceFile(home), { force: true })
  if (typeof name !== "string" || !MODEL_ID.test(name)) throw new Error("That isn't a model name.")
  const path = choiceFile(home)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeAtomic(path, `${JSON.stringify({ name })}\n`)
}

/**
 * Finds the local server and its model. `url` from the person, else the known servers in turn.
 * @returns {Promise<{ url: string, model: string, server: string } | { error: string }>}
 */
export async function findLocalModel({ url, name, fetchImpl = fetch, timeoutMs = PROBE_MS } = {}) {
  const candidates = url ? [{ name: "your server", url: url.replace(/\/+$/, "") }] : KNOWN_SERVERS
  if (url && !isLocalAddress(url)) return { error: `${url} isn't on this computer or a private network; --local-model takes a loopback or private address only.` }
  for (const candidate of candidates) {
    // Is anything there? (fast; a closed port fails at once)
    try {
      const answer = await fetchImpl(`${candidate.url}/models`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" })
      if (!answer.ok) continue
    } catch {
      continue
    }
    let listed
    try {
      listed = await localModels(candidate.url, { fetchImpl })
    } catch {
      continue
    }
    const where = `${candidate.name} at ${candidate.url}`
    const picked = pickLocal(listed.models, name, where)
    if ("error" in picked) return picked
    if (!listed.ollama) return { url: candidate.url, model: picked.model.name, server: candidate.name, tools: picked.model.tools, ...(picked.model.vision === true && { vision: true }), others: listed.models.filter((x) => x !== picked.model && x.tools !== false).slice(0, MAX_OTHERS).map((x) => ({ model: x.name, base: x.name, context: null, tools: x.tools, ...(x.vision === true && { vision: true }) })), warning: `Set ${picked.model.name}'s context length to 32768 in ${candidate.name === "LM Studio" ? "LM Studio" : "your server"} (it often serves 4,096 tokens), or Kriya Harness's instructions won't fit.` }
    // Ollama: a window the harness fits in, and the server's own name for it
    const server = candidate.url.includes(":11434") ? "Ollama" : candidate.name
    const sized = await ensureContext(candidate.url, picked.model, listed.models, { fetchImpl })
    // Every other model that can call tools and fits, each in the picker too (sized the same way)
    const others = []
    for (const m of listed.models.filter((x) => x !== picked.model && !x.name.endsWith(VARIANT) && x.tools !== false && !(x.trained && x.trained < MIN_CONTEXT)).slice(0, MAX_OTHERS)) {
      const o = await ensureContext(candidate.url, m, listed.models, { fetchImpl })
      if (!o.warning) others.push({ model: o.name, base: m.name, context: o.context, tools: m.tools, ...(m.vision === true && { vision: true }) })
    }
    return { url: candidate.url, model: sized.name, base: picked.model.name, server, tools: picked.model.tools, ...(picked.model.vision === true && { vision: true }), ...(sized.context && { context: sized.context }), ...(sized.created && { created: true }), ...(sized.warning && { warning: sized.warning }), others }
  }
  return { error: url ? `Nothing answered at ${url}.` : "No local model server is running (Ollama on port 11434 or LM Studio on 1234)." }
}

/** Takes `--local-model [url]` and `--local-model-name <name>` out of `args` into `env` */
export function localModelArgs(args, env = process.env) {
  const at = args.indexOf("--local-model")
  if (at !== -1) {
    const next = args[at + 1]
    const withUrl = typeof next === "string" && /^https?:\/\//.test(next)
    args.splice(at, withUrl ? 2 : 1)
    env.KRIYA_LOCAL_MODEL = withUrl ? next : "on"
  }
  const named = args.indexOf("--local-model-name")
  if (named !== -1) {
    env.KRIYA_LOCAL_MODEL_NAME = args[named + 1] ?? ""
    args.splice(named, 2)
  }
}

/**
 * Whether and where the local worker runs for this launch: the person asked
 * (KRIYA_LOCAL_MODEL), the owner offers it (GET /models `localModels: 1`), the
 * orchestra is on (the local model only builds), and a server answered.
 * @returns {Promise<{ local?: { url: string, model: string, server: string }, note?: string }>}
 */
export async function localWorker(env, { offered, orchestra, alone = false }, find = findLocalModel, start = startOllama, lmStudioUp = serverUp) {
  const asked = env.KRIYA_LOCAL_MODEL
  if (!asked || asked === "off") return {}
  if (!offered) return { note: "local models aren't turned on for your Kriya account yet (the owner's harness.localModels); using Kriya's models." }
  // Standalone, the local model may run the whole session by itself
  if (!orchestra && !alone) return { note: "a local model builds the orchestra's worker steps, and the orchestra is off; using Kriya's models." }
  // Looking on this computer (not at an address the person gave): Ollama installed but not running is started
  // LM Studio already answering: it is used, and Ollama isn't started for nothing
  const started = (asked === "on" || asked === "auto") && !(await lmStudioUp(KNOWN_SERVERS[1].url)) ? await start() : { started: false }
  const found = await find({ url: asked === "on" || asked === "auto" ? undefined : asked, name: env.KRIYA_LOCAL_MODEL_NAME || undefined })
  // Found on its own (nothing asked): quiet when nothing is there
  if ("error" in found) return asked === "auto" && /No local model server is running/.test(found.error) ? {} : { note: `${found.error} ${alone ? "Using your own models only." : "Using Kriya's models."}` }
  const extra = [started.started && `Started ${started.how}.`, found.others?.length && `${found.others.length} more local model${found.others.length === 1 ? "" : "s"} in the picker: ${found.others.map((o) => o.base).join(", ")}.`, found.created && `Made ${found.model}: the same model with a ${found.context.toLocaleString("en")}-token window, so Kriya Harness's instructions fit.`, found.warning].filter(Boolean).join(" ")
  if (!orchestra) return { local: found, note: `${found.base ?? found.model} (${found.server}, ${found.url}) runs on this computer${asked === "auto" ? ", found on its own" : ""}; it's in the model picker.${extra ? ` ${extra}` : ""}` }
  return {
    local: found,
    note: `${found.base ?? found.model} (${found.server}, ${found.url}) builds on this computer; ${orchestra.head === LOCAL_WORKER ? "it" : `Kriya's ${orchestra.head}`} plans, reviews and takes over when it's stuck.${extra ? ` ${extra}` : ""}`,
  }
}

/** Whether a local server answers GET <url>/models (fast; a closed port fails at once) */
export async function serverUp(url, { fetchImpl = fetch, timeoutMs = PROBE_MS } = {}) {
  try {
    return (await fetchImpl(`${url}/models`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" })).ok
  } catch {
    return false
  }
}

/** The other local models as picker entries: ids local-2…, "Local · <model>", their windows; `vision` when Ollama says so. */
export const localPicks = (local) =>
  (local?.others ?? []).slice(0, MAX_OTHERS).map((o, i) => ({ id: `local-${i + 2}`, name: `Local · ${o.base}`.slice(0, 80), contextWindow: o.context ?? DEFAULT_CONTEXT, ...(o.vision === true && { vision: true }) }))

/** The relay's routes for them: each id to the same local server, under the model's real (sized) name; no key. */
export const localRoutes = (local) =>
  Object.fromEntries((local?.others ?? []).slice(0, MAX_OTHERS).map((o, i) => [`local-${i + 2}`, { url: local.url, model: o.model, provider: "local" }]))
