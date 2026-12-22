import { createHash } from "node:crypto"

import { CLIENT_VERSION } from "./paths.js"

// Harness 2.0 W16, MCP P3a (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// GROUNDING_AND_CONNECTORS.md §4): servers from the owner's registry that need
// no sign-in, each tool used only if its full definition still hashes to what
// the owner pinned. The hash is Kriya's own (lib/mcp/tools.ts definitionHash
// over lib/agent/episodes.ts canonical), so a device and Kriya agree on drift.
// A minimal Streamable HTTP client: https only (http only to this machine),
// no redirects followed, and no credential of any kind sent: no
// Authorization, no cookie, never the device's Kriya token. The one
// exception is `bearer`, passed only for a server the person added with
// their own token (src/my-mcp.js), never for a registry server.

const PINNED = ["name", "title", "description", "inputSchema", "outputSchema", "annotations"]

/** Kriya's canonical JSON: keys sorted, undefined dropped (lib/agent/episodes.ts). */
export const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

/** The pinned parts of a tool definition, hashed as Kriya hashes them. */
export function definitionHash(definition) {
  const pinned = Object.fromEntries(PINNED.filter((k) => definition?.[k] !== undefined).map((k) => [k, definition[k]]))
  return createHash("sha256").update(canonical(pinned)).digest("hex")
}

/**
 * The tools a server lists that the owner pinned, unchanged: `{ tool, pin }`.
 * A listed tool with no pin, or whose definition drifted, is left out.
 */
export function pinnedTools(listed, pins) {
  const out = []
  const dropped = []
  for (const tool of listed ?? []) {
    const pin = (pins ?? []).find((p) => p.name === tool?.name)
    if (!pin) continue
    if (definitionHash(tool) !== pin.definitionHash) dropped.push(tool.name)
    else out.push({ tool, pin })
  }
  return { tools: out, drifted: dropped }
}

export class McpError extends Error {}

/** https, or http only to this machine; no credentials in the address. */
export function serverUrl(text) {
  let url
  try {
    url = new URL(text)
  } catch {
    throw new McpError("That isn't a server address.")
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.username || url.password) throw new McpError("A server address carries no credentials.")
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new McpError("Registry servers are https.")
  return url
}

const PROTOCOL = "2025-06-18"
export const MAX_SSE_BYTES = 16 * 1024 * 1024
export const MAX_RESULT_TEXT = 100_000
export const MAX_RESULT_DATA = 8_000_000

/** A response body as text, at most `max` bytes: past it, reading stops and the call fails */
export async function readCapped(response, max = MAX_SSE_BYTES) {
  if (!response.body?.getReader) {
    const text = await response.text()
    if (Buffer.byteLength(text) > max) throw new McpError(`The server's answer passed ${max / 1048576} MB; Kriya stopped reading it.`)
    return text
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > max) {
      await reader.cancel().catch(() => {})
      throw new McpError(`The server's answer passed ${max / 1048576} MB; Kriya stopped reading it.`)
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/**
 * A tools/call result within bounds: text blocks up to `text` characters in all, binary data (images, audio) up
 * to `data` characters; what's cut is said in a last text block. Every other field (isError, _meta, …) is kept;
 * structuredContent only while it fits the text bound.
 */
export function capResult(result, { text: maxText = MAX_RESULT_TEXT, data: maxData = MAX_RESULT_DATA } = {}) {
  if (!result || typeof result !== "object") return result
  const content = Array.isArray(result.content) ? result.content : []
  let text = maxText
  let data = maxData
  let cut = false
  const out = []
  for (const block of content) {
    if (typeof block?.text === "string") {
      if (block.text.length <= text) {
        out.push(block)
        text -= block.text.length
      } else {
        cut = true
        if (text > 0) out.push({ ...block, text: block.text.slice(0, text) })
        text = 0
      }
    } else {
      const size = typeof block?.data === "string" ? block.data.length : JSON.stringify(block ?? null).length
      if (size <= data) {
        out.push(block)
        data -= size
      } else cut = true
    }
  }
  const capped = { ...result, content: out }
  if (result.structuredContent !== undefined && JSON.stringify(result.structuredContent).length > maxText) {
    delete capped.structuredContent
    cut = true
  }
  if (cut) out.push({ type: "text", text: `[Kriya cut this result: at most ${maxText} characters of text and ${maxData} of binary data reach the model. Ask the server for less.]` })
  return capped
}

/** Why a request didn't get an answer, in words: fetch says only "fetch failed" */
function reachError(url, error, ms) {
  if (error instanceof McpError) return error
  const code = error?.cause?.code ?? error?.code
  const why =
    error?.name === "TimeoutError" ? `didn't answer within ${Math.round(ms / 1000)} s`
    : code === "ENOTFOUND" || code === "EAI_AGAIN" ? "wasn't found: check the address and this computer's connection"
    : code === "ECONNREFUSED" ? "isn't running (connection refused)"
    : /redirect/i.test(String(error?.cause?.message ?? "")) ? "redirects to another address, which Kriya doesn't follow: use the server's own address"
    : `couldn't be reached${typeof code === "string" ? ` (${code})` : ""}`
  return new McpError(`${url.host} ${why}.`)
}

/** One server's session: initialize, list, call. `fetchImpl` for tests. */
export function mcpSession(address, { fetchImpl = fetch, timeoutMs = 30_000, callMs = 120_000, bearer } = {}) {
  const url = serverUrl(address)
  let session
  // What the server agreed to at initialize; the spec wants it on every later request
  let protocol = PROTOCOL
  let id = 0
  const post = (body, signal) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": protocol }
    if (session) headers["mcp-session-id"] = session
    // Only for a server the person added with its token (src/my-mcp.js); the owner's registry never has one
    if (bearer) headers.authorization = `Bearer ${bearer}`
    return fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal })
  }
  async function exchange(method, params, signal, reopened) {
    const want = ++id
    const response = await post({ jsonrpc: "2.0", id: want, method, params }, signal)
    const next = response.headers.get("mcp-session-id")
    if (next) session = next
    // The server forgot this session (idle, restarted): the spec's 404 says it ran nothing, so open again and ask once more
    if (response.status === 404 && session && method !== "initialize" && !reopened) {
      session = undefined
      await open(signal)
      return exchange(method, params, signal, true)
    }
    if ((response.status === 401 || response.status === 403) && bearer) throw new McpError(`The server refused the token (${response.status}): check or replace it on the MCP page.`)
    if (response.status === 401 && !bearer) {
      const browser = /resource_metadata/.test(response.headers.get("www-authenticate") ?? "") ? " Or, since it signs in through your browser, add it with --oauth." : ""
      throw new McpError(`The server needs a token (401). Remove it and add it again with "It needs a token" ticked, then paste the token.${browser}`)
    }
    if (response.status === 429) throw new McpError(`The server is limiting requests (429)${/^\d{1,5}$/.test(response.headers.get("retry-after") ?? "") ? `: try again in ${response.headers.get("retry-after")} s` : ": try again in a minute"}.`)
    if (!response.ok) throw new McpError(`The server answered ${response.status}.`)
    const type = response.headers.get("content-type") ?? ""
    let message
    if (type.includes("text/event-stream")) {
      const text = await readCapped(response)
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue
        try {
          const m = JSON.parse(line.slice(5))
          if (m?.id === want) message = m
        } catch {
          // Not a message
        }
      }
    } else message = await response.json()
    if (!message) throw new McpError("The server sent no answer.")
    if (message.error) throw new McpError(`The server refused: ${String(message.error.message ?? "error").slice(0, 300)}`)
    return message.result
  }
  // The time limit holds beside the turn's own signal: Stop ends a call at once, and a silent server can't hold the turn
  async function request(method, params, signal, ms = timeoutMs) {
    const limit = AbortSignal.timeout(ms)
    try {
      return await exchange(method, params, signal ? AbortSignal.any([signal, limit]) : limit)
    } catch (error) {
      if (signal?.aborted) throw new McpError("Cancelled.")
      throw reachError(url, error, ms)
    }
  }
  async function open(signal) {
    protocol = PROTOCOL
    const agreed = await exchange("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "kriya-harness", version: CLIENT_VERSION } }, signal)
    if (typeof agreed?.protocolVersion === "string" && /^[\w.-]{1,32}$/.test(agreed.protocolVersion)) protocol = agreed.protocolVersion
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, signal)
  }
  return {
    async open() {
      try {
        await open(AbortSignal.timeout(timeoutMs))
      } catch (error) {
        throw reachError(url, error, timeoutMs)
      }
    },
    async tools() {
      const all = []
      let cursor
      for (let page = 0; page < 10; page++) {
        const result = await request("tools/list", cursor ? { cursor } : {})
        all.push(...(result?.tools ?? []))
        cursor = result?.nextCursor
        if (!cursor) break
      }
      return all
    },
    call: (name, args, signal) => request("tools/call", { name, arguments: args ?? {} }, signal, callMs),
    // Harness 3.0 HX15: any other request (resources, prompts) for the person's own servers (src/my-mcp.js)
    rpc: (method, params, signal) => request(method, params, signal),
  }
}

/** A model-facing name: mcp__<server>__<tool>, within DeepSeek's function-name rules. */
export const toolName = (serverId, name) =>
  `mcp__${serverId}__${name}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64)
