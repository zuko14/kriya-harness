import { createMcpToolDefinition } from "@deepseek-ai/dsh-mcp-client"

import { mkdirSync, watch } from "node:fs"

import { keysHash, mayRun, offered, readServers, sessionFor, UNTRUSTED } from "../../src/my-mcp.js"
import { kriyaHome } from "../../src/paths.js"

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
const hub = { ctx: null, entries: new Map(), queue: Promise.resolve(),
  listed: Promise.resolve(),
  waited: null,
  home: undefined }

// TE-RUN-01: how long the first agent waits for the person's quick local servers to list their tools
export const READY_MS = 2000
// Package runners download on first use: never waited for (their tools join on a later step)
const RUNNER = /(^|[\\/])(npx|pnpm|pnpx|bunx|uvx|yarn|dlx)(\.cmd|\.exe)?$/i
const quick = (server) =>
  server.transport === "stdio" && !RUNNER.test(String(server.command ?? ""))

const log = (text) => hub.ctx?.logger?.("kriya-my-mcp").warn(text)
const describe = (e) => ({ id: e.server.id, state: e.state, tools: e.tools.length, error: e.error ?? null })

/** Each configured server's state: off, connecting, connected or failed (with why). */
export function serverStatus(home = hub.home) {
  return readServers(home).map((server) => {
    const e = hub.entries.get(server.id)
    return e && e.server.enabled ? { ...describe(e), names: e.tools.map((t) => t.tool.name) } : { id: server.id, state: server.enabled ? "waiting" : "off", tools: 0, error: null, names: [] }
  })
}

function stop(entry) {
  for (const dispose of entry.disposers.splice(0)) {
    try {
      dispose?.()
    } catch {
      // Already gone
    }
  }
  entry.session?.close()
}

async function connect(entry, options) {
  const { ctx } = hub
  entry.state = "connecting"
  entry.error = undefined
  try {
    const session = sessionFor(entry.server, options)
    entry.session = session
    await session.open()
    const tools = offered(entry.server, await session.tools())
    entry.tools = tools
    for (const t of tools)
      entry.disposers.push(
        ctx.tools.register(
          createMcpToolDefinition(ctx, {
            name: t.name,
            rawName: t.tool.name,
            description: String(t.tool.description ?? "").slice(0, 2000),
            inputSchema: t.tool.inputSchema ?? { type: "object" },
            ...(t.tool.outputSchema && { outputSchema: t.tool.outputSchema }),
            call: (args, exec) => run(entry, t.tool, args, exec),
          })
        )
      )
    entry.state = "connected"
  } catch (error) {
    // Waiting for the person's key isn't a fault: its own state, nothing logged
    entry.state = error?.needsKey ? "needs-key" : "failed"
    entry.error = String(error?.message ?? error).slice(0, 300)
    entry.session?.close()
    if (!error?.needsKey) log(`${entry.server.id}: not connected (${entry.error})`)
  }
}

async function run(entry, tool, args, exec) {
  const { ctx } = hub
  let mode
  try {
    mode = ctx.get("sandboxPolicy")?.resolve({ session: exec.agent.session })?.mode
  } catch {
    mode = undefined
  }
  const ask = async () =>
    (await ctx.get("approval").request({ agent: exec.agent, toolName: exec.name ?? `mcp__${entry.server.id}`, callId: exec.callId, reason: `${entry.server.name}: ${tool.name} ${JSON.stringify(args ?? {}).slice(0, 300)}`, signal: exec.signal })) === "allowed-once"
  const verdict = await mayRun({ server: entry.server, tool, readOnlyMode: mode === "read-only", fullAccess: mode === "danger-full-access", ask })
  if (verdict !== true) throw new Error(verdict)
  // A local server that stopped: started again once (its tools stay registered)
  if (!entry.session?.running) {
    entry.session?.close()
    entry.session = sessionFor(entry.server, entry.options)
    await entry.session.open()
    entry.state = "connected"
  }
  const result = await entry.session.call(tool.name, args, exec?.signal)
  const content = Array.isArray(result?.content) ? result.content : []
  return { ...result, content: [{ type: "text", text: UNTRUSTED }, ...content] }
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
    const print = (s) => `${JSON.stringify(s)}#${keysHash(s, hub.home)}`
    for (const [id, entry] of hub.entries) {
      if (wanted.has(id) && print(wanted.get(id)) === entry.print) continue
      stop(entry)
      hub.entries.delete(id)
    }
    const starting = []
    for (const [id, server] of wanted) {
      if (hub.entries.has(id)) continue
      const entry = { server, print: print(server), session: null, tools: [], disposers: [], state: "connecting", options: { ...options, home: hub.home } }
      hub.entries.set(id, entry)
      entry.connecting = connect(entry, options)
      starting.push(entry.connecting)
    }
    listed()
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
    // Files are written as <name>.saving then renamed: the rename names the final file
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
  ctx.on?.("agent/created", () => (hub.waited ??= ready()))
  // A server added outside the page (`kriya mcp add` in a terminal, or by the agent's shell with the
  // person's approval) joins this session without a restart: its tools arrive on a later step
  ctx.effect?.(() => watchServers(), "kriya-my-mcp: watch")
  ctx.effect?.(() => () => {
    for (const entry of hub.entries.values()) stop(entry)
    hub.entries.clear()
    if (hub.ctx === ctx) hub.ctx = null
  })
}

/** Tests: the hub, and one call by server and tool name through the same path a registered tool takes. */
export const _hub = hub
export const _call = (serverId, toolName, args, exec) => {
  const entry = hub.entries.get(serverId)
  const tool = entry?.tools.find((t) => t.tool.name === toolName)?.tool
  if (!tool) throw new Error("No such tool.")
  return run(entry, tool, args, exec)
}
