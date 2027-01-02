import { createHmac, randomBytes } from "node:crypto"

const eligible = new Set(["read", "grep", "glob", "search", "list"])
const sensitive =
  /(?:^|[\\/])(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|id_(?:rsa|ed25519)|[^/\\]*(?:secret|credential|password|token)[^/\\]*|[^/\\]*\.(?:pem|p12|key))(?:[\\/]|$)/i
const normalize = (text) => text.replaceAll("\r\n", "\n")
const bytes = (text) => Buffer.byteLength(normalize(text))
const maxBytes = 1024 * 1024
const maxLines = 20000

// Offsets refer to the LF-normalized UTF-8 stream, including each actual
// terminator. An interval belongs to one result, even if several older windows
// cover it. Only results observed in a request become comparison material.
export function resultOverlap({ maxResults = 128 } = {}) {
  const key = randomBytes(32)
  const hash = (text) => createHmac("sha256", key).update(String(text)).digest("base64url")
  const results = new Map()
  let ordinal = 0,
    partial = false,
    total = 0
  function lines(text) {
    if (typeof text !== "string" || text.length > maxBytes || bytes(text) > maxBytes) return
    const out = []
    let start = 0
    for (const [line] of normalize(text).matchAll(/[^\n]*\n|[^\n]+$/g)) {
      if (out.length >= maxLines) return
      const end = start + Buffer.byteLength(line)
      out.push({ start, end, hash: hash(line) })
      start = end
    }
    return out
  }
  function shape({ id, text, tool, version = "", source = "", offset, originalBytes = 0 }) {
    // Retire a reused ID even when the replacement is excluded. Neither
    // result can be safely attributed to a composed message with this ID.
    if (id && results.has(id)) {
      const old = results.get(id)
      total -= (old.parts ?? old.visible).length
      results.delete(id)
      partial = true
      return
    }
    if (!eligible.has(tool) || sensitive.test(source)) return
    if (!id) {
      partial = true
      id = Symbol()
    }
    const parts = lines(text)
    if (!parts) {
      partial = true
      return
    }
    results.set(id, {
      parts,
      version: hash(version || text),
      signature: hash(normalize(text)),
      tool,
      source: source && hash(source),
      offset,
      omitted: Math.max(0, originalBytes - bytes(text)),
    })
    total += parts.length
    while (results.size > maxResults || total > maxLines) {
      partial = true
      const oldest = results.keys().next().value
      const old = results.get(oldest)
      total -= (old.parts ?? old.visible).length
      results.delete(oldest)
    }
  }
  function request(items, complete = true) {
    const row = {
      class: "text",
      requestOrdinal: ++ordinal,
      freshRepeatBytes: 0,
      historyBytes: 0,
      omittedBytes: 0,
      coverage: complete && !partial ? "complete" : "partial",
    }
    const seen = new Set(),
      index = new Map()
    // Two representatives suffice for cross-source matches. For the same
    // source, look up absolute line numbers directly, even in a log made
    // entirely of identical lines.
    const positioned = new Map()
    const include = (r) => {
      const located = r.source && Number.isInteger(r.offset)
      let positions
      if (located) {
        if (!positioned.has(r.source)) positioned.set(r.source, new Map())
        positions = positioned.get(r.source)
      }
      for (const [i, line] of r.visible.entries()) {
        const ref = { r, i }
        const entry = index.get(line.hash)
        if (!entry || !located) index.set(line.hash, { first: ref })
        else if (entry.first.r.source !== r.source) entry.other = ref
        if (positions) positions.set(`${r.offset + i}:${line.hash}`, ref)
      }
    }
    const lookup = (r, i, hash) => {
      const entry = index.get(hash)
      if (!entry) return
      const old = entry.first.r
      if (!r.source || old.source !== r.source || !Number.isInteger(old.offset) || !Number.isInteger(r.offset)) return entry.first
      return entry.other ?? positioned.get(r.source)?.get(`${r.offset + i}:${hash}`)
    }
    for (const r of results.values()) if (r.visible) include(r)
    for (const { id, text, tool } of items) {
      if (!id || (tool && !eligible.has(tool))) {
        row.coverage = "partial"
        continue
      }
      if (seen.has(id)) continue
      seen.add(id)
      if (!results.has(id) && tool && typeof text === "string" && text.length <= maxBytes) {
        // Some hosts expose the call ID only on the composed message. Bind
        // anonymous results by exact shaped content and tool, never prose.
        const signature = hash(normalize(text))
        for (const [pending, candidate] of results) {
          if (typeof pending === "symbol" && candidate.signature === signature && candidate.tool === tool) {
            results.delete(pending)
            results.set(id, candidate)
            break
          }
        }
      }
      const r = results.get(id)
      if (!r || typeof text !== "string" || text.length > maxBytes || bytes(text) > maxBytes) {
        row.coverage = "partial"
        continue
      }
      const length = bytes(text)
      if (r.visible) {
        if (hash(normalize(text)) !== r.signature) row.coverage = "partial"
        row.historyBytes += length
        continue
      }
      const visible = hash(normalize(text)) === r.signature ? r.parts : lines(text)
      if (!visible) {
        row.coverage = "partial"
        continue
      }
      const size = r.parts.at(-1)?.end ?? 0
      row.omittedBytes += r.omitted + Math.max(0, size - length)
      if (r.parts.length !== visible.length || visible.some((l, i) => l.hash !== r.parts[i]?.hash)) row.coverage = "partial"
      // Extend a contiguous match, restarting at the first changed line.
      // Advancing i past the match unions overlapping windows by construction.
      for (let i = 0; i < visible.length;) {
        const match = lookup(r, i, visible[i].hash)
        if (!match) {
          i++
          continue
        }
        const start = visible[i].start
        let j = match.i
        while (i < visible.length && visible[i].hash === match.r.visible[j++]?.hash) i++
        row.freshRepeatBytes += visible[i - 1].end - start
      }
      total += visible.length - r.parts.length
      r.parts = undefined
      r.visible = visible
      include(r)
    }
    for (const [id, r] of results)
      if (!r.visible) {
        row.omittedBytes += r.omitted + (r.parts.at(-1)?.end ?? 0)
        total -= r.parts.length
        results.delete(id)
      }
    while (total > maxLines) {
      const oldest = results.keys().next().value
      total -= results.get(oldest).visible.length
      results.delete(oldest)
      partial = true
      row.coverage = "partial"
    }
    return row
  }
  return { shape, request }
}

const meters = new Map()
export function overlapFor(project, session) {
  const key = JSON.stringify([project, session])
  if (!meters.has(key)) {
    if (meters.size >= 32) meters.delete(meters.keys().next().value)
    meters.set(key, { meter: resultOverlap(), rows: [] })
  }
  const { meter, rows } = meters.get(key)
  return {
    shape: meter.shape,
    request(items, complete) {
      rows.push(meter.request(items, complete))
      if (rows.length > 200) rows.shift()
    },
  }
}
export function overlapTotals(project, session) {
  return structuredClone(meters.get(JSON.stringify([project, session]))?.rows ?? [])
}
