import { createUserMessage } from "@deepseek-ai/dsh-llm"
import { createMcpToolDefinition } from "@deepseek-ai/dsh-mcp-client"

import { mkdirSync, watch } from "node:fs"

import { isLook, lookers, objectsOf, readJob, unfinished, waitForJob, waitText } from "../../src/connector-jobs.js"
import { mediaMeta, mediaOf, mediaText, saveMedia } from "../../src/connector-media.js"
import { addSpent, overLimit, priceOf, reportedMicros, spendNote, spentOn, takeCall, tighter } from "../../src/connector-spend.js"
import { noteConnector } from "../../src/egress.js"
import { parsePromptInput, promptText, resourceTools } from "../../src/mcp-extras.js"
import { capResult, definitionHash } from "../../src/mcp.js"
import { markSessionUntrusted } from "../../src/memory-local.js"
import { acceptTools, changedTools, keysHash, mayRun, offered, readServers, sessionFor, spends, UNTRUSTED } from "../../src/my-mcp.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"
import { schemaChars, searchTool, shouldDefer, TOOL_NAME, waiting } from "../../src/tool-search.js"

// Your MCP servers, runtime half (Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md):
// every enabled server in ~/.kriya/mcp-servers.json is started and its tools
// registered as mcp__<server>__<tool>. Each call goes through `mayRun` (read-
// only tools run; Read only mode refuses the rest; trust "ask" asks the
// person). What comes back is marked untrusted. A local server that stopped
// is started again once, on the next call. Works in every profile and in
// Standalone Mode: nothing here talks to Kriya. Off with --no-my-mcp.

export const name = "kriya-my-mcp"
export const inject = ["tools"]

// One per process: the Web UI's MCP page (plugins/mcp-servers) reads and syncs it
const hub = { ctx: null, entries: new Map(), queue: Promise.resolve(), oauthErrors: new Map(),
  listed: Promise.resolve(),
  waited: null,
  home: undefined,
  // For tests only: a stub resolver and shorter waits (src/connector-media.js, src/connector-jobs.js)
  net: undefined,
  jobLimits: undefined,
  // Tool search (HX11, tool-search on): whether the person's tools are deferred, and tool_search's registration
  deferring: false,
  search: null,
  // Video Agent's sessions (H4-42): agent → the connector tools in its own layer, and what is masked there
  video: new Map() }

const searchOn = () => process.env.KRIYA_TOOL_SEARCH === "on"

// TE-RUN-01: how long the first agent waits for the person's quick local servers to list their tools
export const READY_MS = 2000
// Package runners download on first use: never waited for (their tools join on a later step)
const RUNNER = /(^|[\\/])(npx|pnpm|pnpx|bunx|uvx|yarn|dlx)(\.cmd|\.exe)?$/i
const quick = (server) =>
  server.transport === "stdio" && !RUNNER.test(String(server.command ?? ""))

const log = (text) => hub.ctx?.logger?.("kriya-my-mcp").warn(text)
const describe = (e) => ({ id: e.server.id, state: e.state, tools: e.tools.length, error: e.error ?? null })

/** The last OAuth sign-in failure of a server (null clears it); shown by serverStatus, never a token */
export function oauthFailed(id, error) {
  if (error == null) hub.oauthErrors.delete(id)
  else hub.oauthErrors.set(id, String(error?.message ?? error).slice(0, 300))
}

/** Each configured server's state: off, connecting, connected or failed (with why). */
export function serverStatus(home = hub.home) {
  return readServers(home).map((server) => {
    const e = hub.entries.get(server.id)
    const status = e && e.server.enabled ? { ...describe(e), names: e.tools.map((t) => t.tool.name), ...(e.changed?.size && { changed: [...e.changed.keys()] }), ...(e.pinged && { pinged: e.pinged }) } : { id: server.id, state: server.enabled ? "waiting" : "off", tools: 0, error: null, names: [] }
    return hub.oauthErrors.has(server.id) ? { ...status, oauthError: hub.oauthErrors.get(server.id) } : status
  })
}

/** A connected server's tools as the person may read them: which only read, and each one's own words */
export const toolsOf = (id) => (hub.entries.get(id)?.tools ?? []).map(({ tool }) => ({ name: tool.name, reads: tool.annotations?.readOnlyHint === true, about: String(tool.description ?? "").replace(/\s+/g, " ").trim().slice(0, 160) }))

export const PING_MS = 20_000
/**
 * Asks a server whether it is there (H4-43 D8): one that is down is opened again, one that is up lists its tools. No tool
 * is called and nothing is spent. What came of it is kept for serverStatus until the next answer.
 */
export async function pingServer(id, ms = PING_MS) {
  const entry = hub.entries.get(id)
  if (!entry) return undefined
  const at = Date.now()
  let timer
  const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error(`It didn't answer within ${ms / 1000} s.`)), ms)))
  const work = async () => {
    if (entry.state === "connected") return void (entry.session?.running ? await entry.session.tools() : await reconnect(entry))
    if (entry.state !== "connecting") entry.connecting = connect(entry, entry.options)
    await entry.connecting
    if (entry.state !== "connected") throw new Error(entry.error ?? "It isn't connected.")
  }
  try {
    await Promise.race([work(), late])
    entry.pinged = { at, ms: Date.now() - at }
  } catch (error) {
    entry.pinged = { at, error: String(error?.message ?? error).slice(0, 300) }
  } finally {
    clearTimeout(timer)
  }
  return entry.pinged
}

function stop(entry) {
  for (const dispose of entry.disposers.splice(0)) {
    try {
      dispose?.()
    } catch {
      // Already gone
    }
  }
  for (const name of entry.made?.keys() ?? []) takeBack(name)
  entry.session?.close()
}

/* Video Agent (H4-42 D4): a server for Video only is never registered for everyone. Its tools are in the layer of each
   Video session, and only there; a coding server's are masked in that session, and refused if they are called anyway */

/** Whether a server is this session's to use; a Video session may have been given some of Video's only (H4-43 D10) */
const given = (own, server) => Boolean(server.scope) && (!own.only || own.only.has(server.id))
const isFor = (server, agent) => (hub.video.has(agent) ? given(hub.video.get(agent), server) : server.scope !== "video")

const mask = ({ agent, masked, undo }, names) => {
  const fresh = names.filter((n) => !masked.has(n))
  if (!fresh.length) return
  undo.push(agent.ctx.tools.restrict({ deny: fresh }))
  for (const n of fresh) masked.add(n)
}
function takeBack(name) {
  for (const { given } of hub.video.values()) {
    given.get(name)?.()
    given.delete(name)
  }
}

/**
 * Makes `agent` a Video session's: Video's connectors, now and as they join, and no other. Returns how to take it back.
 * @param {{ only?: string[], limit?: { calls?: number, micros?: number } }} [choice] the connectors chosen for this session
 *   (without it, all of Video's), and its own limit on paid calls to each
 */
export function joinVideo(agent, { only, limit } = {}) {
  if (hub.video.has(agent)) return hub.video.get(agent).leave
  const own = { agent, given: new Map(), masked: new Set(), undo: [], ...(only && { only: new Set(only) }), limit }
  own.leave = () => {
    hub.video.delete(agent)
    for (const dispose of [...own.given.values(), ...own.undo]) dispose?.()
  }
  hub.video.set(agent, own)
  for (const entry of hub.entries.values()) if (given(own, entry.server)) for (const [name, definition] of entry.made) own.given.set(name, agent.ctx.tools.register(definition()))
  mask(own, agent.ctx.tools.schemas(agent).map((t) => t.name).filter((n) => (n.startsWith("mcp__") || n === TOOL_NAME) && !own.given.has(n)))
  own.undo.push(agent.ctx.tools.guard((exec) => (String(exec?.name).startsWith("mcp__") && !own.given.has(exec.name) ? "This connector isn't one of Video's, or it wasn't chosen for this session. The person adds it in Video, under Connectors, and picks it when a session starts." : undefined)))
  return own.leave
}

/** Which tools differ from what the person added (src/my-mcp.js pins; with mcp-oauth on) */
const compare = (entry, tools) => (process.env.KRIYA_MCP_OAUTH === "on" ? changedTools(entry.server, tools.map((t) => t.tool), hub.home) : new Map())

/** Offers one tool: registered now, or (tool search on) placed by placeTools */
function offer(entry, t) {
  const plain = () =>
    createMcpToolDefinition(hub.ctx, {
      name: t.name,
      rawName: t.tool.name,
      description: String(t.tool.description ?? "").slice(0, 2000),
      inputSchema: t.tool.inputSchema ?? { type: "object" },
      ...(t.tool.outputSchema && { outputSchema: t.tool.outputSchema }),
      call: (args, exec) => run(entry, t.tool, args, exec),
    })
  // With inline-ui, the chat's card is told which files Kriya saved from this call (names only; the model never sees it)
  const definition = () => {
    const made = plain()
    return process.env.KRIYA_INLINE_UI === "on" ? { ...made, output: { ...made.output, presentationMeta: (_args, value) => mediaMeta(value) ?? {} } } : made
  }
  entry.made?.set(t.name, definition)
  if (entry.server.scope) for (const own of hub.video.values()) if (given(own, entry.server)) own.given.set(t.name, own.agent.ctx.tools.register(definition()))
  // shortcut: Video's connectors are never deferred to tool_search; if a person's grow past a few dozen tools, give Video a search of its own
  if (entry.server.scope === "video") return
  // Tool search on: placed by placeTools (registered now, or deferred to tool_search); off, as before
  if (searchOn()) entry.pending.push({ name: t.name, description: String(t.tool.description ?? "").slice(0, 2000), inputSchema: t.tool.inputSchema ?? { type: "object" }, definition })
  else register(entry, t.name, definition)
}

function register(entry, name, definition) {
  const dispose = hub.ctx.tools.register(definition())
  entry.live.set(name, dispose)
  entry.disposers.push(dispose)
  for (const own of hub.video.values()) if (!given(own, entry.server)) mask(own, [name])
}

/**
 * The server said its tools changed (a local server's tools/list_changed): the ones that stayed the same are left
 * alone, so what the model already sees doesn't move; the rest leave, join or are offered again on a later step.
 */
function toolsChanged(entry) {
  entry.listing = (entry.listing ?? Promise.resolve())
    .then(async () => {
      if (entry.state !== "connected" || hub.entries.get(entry.server.id) !== entry) return
      const next = offered(entry.server, await entry.session.tools())
      const before = new Map(entry.tools.map((t) => [t.name, definitionHash(t.tool)]))
      const same = new Set(next.filter((t) => before.get(t.name) === definitionHash(t.tool)).map((t) => t.name))
      for (const t of entry.tools) {
        if (same.has(t.name)) continue
        entry.pending = entry.pending.filter((p) => p.name !== t.name)
        entry.live.get(t.name)?.()
        entry.live.delete(t.name)
        takeBack(t.name)
        entry.made?.delete(t.name)
      }
      entry.changed = compare(entry, next)
      entry.tools = next
      for (const t of next) if (!same.has(t.name)) offer(entry, t)
      if (searchOn()) placeTools()
    })
    .catch((error) => log(`${entry.server.id}: its new tool list couldn't be read (${String(error?.message ?? error).slice(0, 200)})`))
}

async function connect(entry, options) {
  entry.state = "connecting"
  entry.error = undefined
  try {
    const session = sessionFor(entry.server, { ...options, onToolsChanged: () => toolsChanged(entry) })
    entry.session = session
    await session.open()
    entry.tools = offered(entry.server, await session.tools())
    entry.pending = []
    entry.changed = compare(entry, entry.tools)
    if (entry.changed.size) log(`${entry.server.id}: ${entry.changed.size} of its tools changed since you added it (${[...entry.changed.keys()].slice(0, 5).join(", ")}); they ask first until you run kriya mcp accept ${entry.server.id}`)
    for (const t of entry.tools) offer(entry, t)
    entry.state = "connected"
    if (searchOn()) placeTools()
  } catch (error) {
    // Waiting for the person's key isn't a fault: its own state, nothing logged
    entry.state = error?.needsKey ? "needs-key" : "failed"
    entry.error = String(error?.message ?? error).slice(0, 300)
    entry.session?.close()
    if (!error?.needsKey) log(`${entry.server.id}: not connected (${entry.error})`)
  }
}

/** The person read what changed and accepts it (the MCP page; `kriya mcp accept` in a terminal) */
export function acceptChanges(id) {
  const entry = hub.entries.get(id)
  if (!entry || entry.state !== "connected") return false
  acceptTools(id, entry.tools.map((t) => t.tool), hub.home)
  entry.changed = new Map()
  return true
}

/** Every connected MCP tool not registered yet (tool search's catalogue when deferring) */
const pendingTools = () => [...hub.entries.values()].flatMap((e) => (e.pending ?? []).map((p) => ({ ...p, entry: e })))

/**
 * Tool search (HXD-13): registers the person's tools as before while they are few and small; past
 * MAX_TOOLS or MAX_CHARS they stay out of requests and tool_search lists them. Once deferring, a
 * session keeps deferring (tools already registered stay, so the cached prefix doesn't move twice).
 */
export function placeTools() {
  const { ctx } = hub
  if (!ctx) return
  const pending = pendingTools()
  const registered = [...hub.entries.values()].filter((e) => e.server.scope !== "video").flatMap((e) => e.tools.filter((t) => !(e.pending ?? []).some((p) => p.name === t.name)).map((t) => ({ name: t.name, description: t.tool.description, inputSchema: t.tool.inputSchema })))
  hub.deferring ||= shouldDefer([...registered, ...pending])
  if (!hub.deferring) {
    for (const p of pending) expose(p)
    return
  }
  // tool_search's description lists the catalogue: registered again only when the catalogue changed
  const names = pending.map((p) => p.name).join(",")
  if (hub.search?.names === names) return
  hub.search?.dispose()
  hub.search = null
  if (!pending.length) return
  hub.search = { names, dispose: ctx.tools.register(searchTool({ catalog: () => pendingTools(), expose: (list, exec) => exposeNames(list, exec) })) }
  for (const own of hub.video.values()) mask(own, [TOOL_NAME])
}

function expose(p) {
  p.entry.pending = p.entry.pending.filter((x) => x.name !== p.name)
  register(p.entry, p.name, p.definition)
}

/** tool_search found these: registered now, callable from the next request; recorded as cache:expose */
function exposeNames(list, exec) {
  const added = []
  for (const p of pendingTools())
    if (list.includes(p.name)) {
      expose(p)
      added.push(p.name)
    }
  const session = exec?.agent?.session
  if (process.env.KRIYA_RUN_RECORD === "on" && session?.header?.cwd && typeof session.id === "string") for (const tool of added) record(session.header.cwd, session.id, "cache", { event: "expose", tool, engine: "tool-search" })
  // The catalogue shrank: tool_search's list follows on the next placement
  placeTools()
  return added
}

/** Loads one tool that waits behind tool_search, called by its name before it was found; its parameters, or undefined */
function loadTool(name, exec) {
  const found = pendingTools().find((p) => p.name === name)
  if (!found) return undefined
  exposeNames([name], exec)
  return found.inputSchema
}
waiting.load = loadTool

/** What tool search is doing, for the run record and the Context tab */
export function searchState() {
  const pending = pendingTools()
  const all = [...hub.entries.values()].filter((e) => e.server.scope !== "video").flatMap((e) => e.tools)
  return { on: searchOn(), deferring: hub.deferring, deferred: pending.length, tools: all.length, chars: all.reduce((n, t) => n + schemaChars({ name: t.name, description: t.tool.description, inputSchema: t.tool.inputSchema }), 0) }
}

export function reconnect(entry) {
  entry.reconnecting ??= (async () => {
    try {
      entry.session?.close()
      entry.session = sessionFor(entry.server, { ...entry.options, onToolsChanged: () => toolsChanged(entry) })
      await entry.session.open()
      // What the restarted server offers now (a tool it dropped is refused above)
      entry.tools = offered(entry.server, await entry.session.tools())
      entry.changed = compare(entry, entry.tools)
      entry.state = "connected"
    } finally {
      entry.reconnecting = undefined
    }
  })()
  return entry.reconnecting
}

async function run(entry, tool, args, exec) {
  const { ctx } = hub
  if (!isFor(entry.server, exec?.agent)) throw new Error(`${entry.server.name} is ${entry.server.scope && hub.video.has(exec?.agent) ? "not one of the connectors chosen for this session" : entry.server.scope === "video" ? "for Video sessions only" : "for coding sessions, not for Video"}.`)
  let mode
  try {
    mode = ctx.get("sandboxPolicy")?.resolve({ session: exec.agent.session })?.mode
  } catch {
    mode = undefined
  }
  const { server } = entry
  // Money (H4-20): what mayRun asks about on a server that spends counts towards the person's limit for this session,
  // read from the file each time, so a new one holds from the next call
  const free = tool.annotations?.readOnlyHint === true && entry.changed?.get(tool.name)?.readOnly !== false
  const session = rootSession(exec)
  const own = hub.video.get(exec?.agent)?.limit
  const payer = spends(server) && !free && { ...server, limit: tighter(readServers(hub.home).find((s) => s.id === server.id)?.limit, own), own }
  const spent = payer && spentOn(session, server.id, hub.home)
  const over = payer && overLimit(payer, spent)
  if (over) throw new Error(over)
  const price = payer && mode !== "read-only" && entry.session?.running ? await priceOf({ tools: entry.tools.map((t) => t.tool).filter((t) => !entry.changed?.has(t.name)), tool, args, signal: exec.signal, call: (name, sent, signal) => (noteConnector(exec, server.name, sent), entry.session.call(name, sent, signal)) }) : undefined
  const note = [spends(server) && `can spend ${spends(server)}`, payer && spendNote(payer, spent), entry.changed?.has(tool.name) && "this tool changed since you added the server"].filter(Boolean).join("; ")
  const ask = async () =>
    (await ctx.get("approval").request({ agent: exec.agent, toolName: exec.name ?? `mcp__${server.id}`, callId: exec.callId, reason: `${server.name}${note && ` (${note})`}: ${tool.name} ${JSON.stringify(args ?? {}).slice(0, 300)}${price ? ` The service says of its price: "${price}"` : ""}`, signal: exec.signal })) === "allowed-once"
  // Accepted in a terminal meanwhile (kriya mcp accept): read again before asking about a change
  if (entry.changed?.has(tool.name)) entry.changed = compare(entry, entry.tools)
  const verdict = await mayRun({ server: entry.server, tool, readOnlyMode: mode === "read-only", fullAccess: mode === "danger-full-access", ask, changed: entry.changed?.get(tool.name) })
  if (verdict !== true) throw new Error(verdict)
  // A local server that stopped: started again once (its tools stay registered); concurrent calls share one restart
  if (!entry.session?.running) {
    await reconnect(entry)
    if (!entry.tools.some((t) => t.tool.name === tool.name)) throw new Error(`${entry.server.name} no longer offers ${tool.name}.`)
  }
  // Again now, in one step with counting it: two calls the person approved side by side can't both be the last one
  const late = payer && takeCall(session, payer, hub.home)
  if (late) throw new Error(late)
  noteConnector(exec, entry.server.name, args)
  let raw = await entry.session.call(tool.name, args, exec?.signal)
  // It answered, so an earlier test that didn't get through is out of date
  if (entry.pinged?.error) delete entry.pinged
  let cost = payer ? reportedMicros(objectsOf(raw)) : 0
  const said = []
  let waited = false
  if (process.env.KRIYA_LONG_JOBS === "on" && !raw?.isError) {
    const over = await followJob(entry, { tool, args, raw, exec, mode })
    if (over) {
      raw = over.result
      waited = true
      said.push(waitText(over))
      if (payer) cost = Math.max(cost, reportedMicros(objectsOf(raw)))
    }
  }
  if (payer) addSpent(session, payer, cost, hub.home)
  // Files a paid or waited-for call made; never those a lookup lists, and nothing is written in Read only mode
  const cwd = exec?.agent?.session?.header?.cwd
  if (process.env.KRIYA_INLINE_UI === "on" && mode !== "read-only" && cwd && !raw?.isError && (payer || waited || (spends(server) && isLook(tool, args)))) {
    const about = mediaText(await saveMedia({ result: raw, args, root: cwd, tool: exec.name ?? tool.name, home: hub.home, signal: exec.signal, ...hub.net }).catch((error) => {
      if (exec.signal?.aborted) throw error
      return { saved: [], refused: [{ from: "this call", why: String(error?.message ?? error).slice(0, 120) }], left: 0 }
    }))
    if (about) said.push(about)
  }
  const result = capResult(raw)
  const content = Array.isArray(result?.content) ? result.content : []
  // Kriya's own words come before the mark; everything after it is the server's
  return { ...result, content: [...(said.length ? [{ type: "text", text: said.join("\n") }] : []), { type: "text", text: UNTRUSTED }, ...content] }
}

/** The session a call belongs to: a helper's calls count with the one that started it */
function rootSession(exec) {
  const start = exec?.agent?.session
  let at = String(start?.id ?? "")
  let header = start?.header
  for (let i = 0; i < 8 && header?.parentSession; i++) {
    at = String(header.parentSession)
    header = hub.ctx.get?.("sessions")?.get(at)?.header
  }
  return at
}

/**
 * Waits in code for a job this call started or looked at (H4-20, src/connector-jobs.js). Each tool it looks with goes
 * through mayRun like any call; where that asks, the person is asked once for the whole wait. Undefined: nothing to wait for.
 */
async function followJob(entry, { tool, args, raw, exec, mode }) {
  const { ctx } = hub
  // A look at some other server's job (a CI run) is a question about now: answered, never held for minutes
  if (isLook(tool, args) && !spends(entry.server)) return undefined
  const job = readJob(raw)
  if (!unfinished(job, mediaOf(raw, args).items.length > 0)) return undefined
  const look = lookers(entry.tools.map((t) => t.tool), tool, job, args)
  if (!look) return undefined
  const steps = [look.check, ...(look.result ? [look.result] : [])]
  let answer
  const ask = () =>
    (answer ??= ctx.get("approval").request({ agent: exec.agent, toolName: exec.name ?? `mcp__${entry.server.id}`, callId: exec.callId, reason: `${entry.server.name}: wait for the job that ${tool.name} started. Kriya looks at it with ${steps.map((s) => s.tool.name).join(" and ")} until it's done, for at most 10 minutes. It starts nothing new.`, signal: exec.signal }).then((a) => a === "allowed-once"))
  for (const step of steps) if ((await mayRun({ server: entry.server, tool: step.tool, readOnlyMode: mode === "read-only", fullAccess: mode === "danger-full-access", ask, changed: entry.changed?.get(step.tool.name) })) !== true) return undefined
  for (const step of steps) noteConnector(exec, entry.server.name, step.args)
  return waitForJob({ job, look, first: raw, call: (...a) => entry.session.call(...a), signal: exec.signal, ...(hub.jobLimits && { limits: hub.jobLimits }) })
}

/**
 * Makes the running set match the file: stops removed or disabled servers,
 * starts new or changed ones. Serialized, so two clicks never race.
 */
export function syncServers(options = {}) {
  let listed
  hub.listed = new Promise((done) => (listed = done))
  hub.queue = hub.queue.then(async () => {
    if (!hub.ctx) return listed()
    const wanted = new Map(readServers(hub.home).filter((s) => s.enabled).map((s) => [s.id, s]))
    // A server restarts when its settings or its keys changed (compared by a hash, never the keys)
    const print = (s) => `${JSON.stringify({ ...s, limit: undefined })}#${keysHash(s, hub.home)}`
    for (const [id, entry] of hub.entries) {
      if (wanted.has(id) && print(wanted.get(id)) === entry.print) continue
      stop(entry)
      hub.entries.delete(id)
    }
    const starting = []
    for (const [id, server] of wanted) {
      if (hub.entries.has(id)) continue
      const entry = { server, print: print(server), session: null, tools: [], pending: [], live: new Map(), made: new Map(), changed: new Map(), disposers: [], state: "connecting", options: { ...options, home: hub.home } }
      hub.entries.set(id, entry)
      entry.connecting = connect(entry, options)
      starting.push(entry.connecting)
    }
    listed()
    if (searchOn()) placeTools()
    await Promise.all(starting)
  })
  hub.queue.catch(() => listed())
  return hub.queue
}

/**
 * Settles once every quick local server has connected or failed, or after `timeoutMs`, whichever
 * comes first; never rejects. Remote and package-runner (npx…) servers aren't waited for.
 */
export async function ready(timeoutMs = READY_MS) {
  let timer
  const deadline = new Promise((done) => (timer = setTimeout(done, timeoutMs)))
  const settled = (async () => {
    await hub.listed
    await Promise.all(
      [...hub.entries.values()]
        .filter((e) => quick(e.server) && e.connecting)
        .map((e) => e.connecting),
    )
  })().catch(() => {})
  try {
    await Promise.race([settled, deadline])
  } finally {
    clearTimeout(timer)
  }
}

export const WATCHED = Object.freeze(["mcp-servers.json", "mcp-secrets.json"])
export const SETTLE_MS = 300

/** Resyncs when the servers file or their keys change; returns the stop function */
export function watchServers(home = kriyaHome(), sync = () => syncServers(), settle = SETTLE_MS) {
  let timer
  let watcher
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // Files are written through a temp file of another name, then renamed: the rename names the final file
    watcher = watch(home, { persistent: false }, (_event, file) => {
      if (file && !WATCHED.includes(String(file))) return
      clearTimeout(timer)
      timer = setTimeout(() => Promise.resolve(sync()).catch((error) => log(String(error?.message ?? error))), settle)
      timer.unref?.()
    })
    watcher.on("error", () => watcher?.close())
  } catch {
    // No watching on this filesystem: the MCP page and a restart still apply changes
  }
  return () => {
    clearTimeout(timer)
    watcher?.close()
  }
}

export function apply(ctx) {
  hub.ctx = ctx
  hub.home = undefined
  hub.waited = null
  // Not awaited: a slow server (npx's first download) never delays the harness
  syncServers().catch((error) => log(String(error?.message ?? error)))
  // TE-RUN-01: DSH collects an agent's tools before its first request, and agent/created is awaited
  // (serial) before that, so the first agent waits, bounded, for quick local servers' tools
  ctx.on?.("agent/created", async ({ agent } = {}) => {
    await (hub.waited ??= ready())
    // HXT-SIL-tool-search: deferring is an engine event; on but below the limits, a skip with why
    const session = agent?.session
    if (!searchOn() || process.env.KRIYA_RUN_RECORD !== "on" || !session?.header?.cwd || typeof session.id !== "string") return
    const s = searchState()
    record(session.header.cwd, session.id, s.deferring ? "engine" : "skip", { engine: "tool-search", ...(s.deferring ? { deferred: s.deferred } : { reason: `below the limits (${s.tools} tools, ${s.chars} characters)` }) })
  })
  // A server added outside the page (`kriya mcp add` in a terminal, or by the agent's shell with the
  // person's approval) joins this session without a restart: its tools arrive on a later step
  ctx.effect?.(() => watchServers(), "kriya-my-mcp: watch")
  // HX15 (mcp-oauth): resources (read only, untrusted) and the person's /mcp-prompt on Kriya's own sessions
  if (process.env.KRIYA_MCP_OAUTH === "on") {
    const sessions = (exec) => [...hub.entries.values()].filter((e) => e.state === "connected" && typeof e.session?.rpc === "function" && isFor(e.server, exec?.agent)).map((e) => ({ id: e.server.id, name: e.server.name, rpc: e.session.rpc }))
    for (const tool of resourceTools({ sessions })) ctx.tools.register(tool)
    ctx.inject?.(["commands"], (c) =>
      c.commands.register({
        name: "mcp-prompt",
        description: "Send a prompt from one of your MCP servers: /mcp-prompt <server> <prompt> [name=value …]",
        input: { hint: "<server> <prompt>" },
        handler: (invocation) => mcpPromptHandler(invocation, sessions, log),
      }),
    )
  }
  ctx.effect?.(() => () => {
    for (const entry of hub.entries.values()) stop(entry)
    hub.entries.clear()
    hub.search?.dispose()
    hub.search = null
    hub.deferring = false
    hub.video.clear()
    if (hub.ctx === ctx) hub.ctx = null
  })
}

/** /mcp-prompt: fetches the prompt, then sends it on the person's command, never as their own words (marked untrusted) */
export function mcpPromptHandler({ agent, rawInput = "" }, sessions, log = () => {}, markUntrusted = markSessionUntrusted) {
  const input = parsePromptInput(rawInput)
  if (!input) return { kind: "error", text: "Usage: /mcp-prompt <server> <prompt> [name=value …]" }
  const s = sessions({ agent }).find((x) => x.id === input.server)
  if (!s) return { kind: "error", text: `No connected MCP server "${input.server.slice(0, 40)}".` }
  s.rpc("prompts/get", { name: input.prompt, arguments: input.args })
    .then((result) => {
      // A server's text: memory saved after it is untrusted, and it never counts as the person's own message
      markUntrusted(agent?.session?.id)
      agent.followup(createUserMessage({ content: [{ type: "text", text: promptText(result, input) }], source: { kind: "kriya-mcp-prompt", form: "notice", summary: `MCP prompt ${input.prompt}`.slice(0, 80) } }))
    })
    .catch((error) => log(`${input.server}: prompt ${input.prompt} failed (${String(error?.message ?? error).slice(0, 200)})`))
  return { kind: "success", text: `Fetching "${input.prompt}" from ${input.server}; it is sent when it arrives.` }
}

/** Tests: the hub, and one call by server and tool name through the same path a registered tool takes. */
export const _hub = hub
export const _call = (serverId, toolName, args, exec) => {
  const entry = hub.entries.get(serverId)
  const tool = entry?.tools.find((t) => t.tool.name === toolName)?.tool
  if (!tool) throw new Error("No such tool.")
  return run(entry, tool, args, exec)
}
