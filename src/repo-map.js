import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { extname, join } from "node:path"

import { importGraph, outlineText } from "./recon.js"

// The repo map (Harness 3.0 HX12, under context-engine; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §7): a ranked map of the project built by
// code from the import graph the code_outline / code_impact tools use: files ranked by how many
// files import them, how many they import, recent change and a mention in the request, with each
// file's top symbols, at most 1,500 tokens. Injected only on explore, plan and first-build requests
// (so the cached prefix isn't moved every step) and rebuilt only when the tree's hash changes.

export const MAX_TOKENS = 1500
export const CHARS_PER_TOKEN = 4
export const SYMBOLS = 6
const RECENT_MS = 7 * 24 * 3600 * 1000

/** A hash of the tree: every source file's path, size and modification time */
export function treeHash(root, files) {
  const h = createHash("sha256")
  for (const rel of files) {
    try {
      const s = statSync(join(root, rel))
      h.update(`${rel}\0${s.size}\0${Math.floor(s.mtimeMs)}\n`)
    } catch {
      h.update(`${rel}\0gone\n`)
    }
  }
  return h.digest("hex").slice(0, 16)
}

/**
 * The ranked map text (≤ MAX_TOKENS × 4 characters), or "" for a project without source files.
 * @param {{ files: string[], importedBy: Map<string, Set<string>>, importsOf: Map<string, Set<string>>, text: (rel: string) => string, root: string }} graph
 */
export function rankedMap(graph, { request = "", now = Date.now() } = {}) {
  if (!graph.files.length) return ""
  const words = new Set(String(request).toLowerCase().split(/[^a-z0-9_.-]+/).filter((w) => w.length > 2))
  const scored = graph.files.map((rel, i) => {
    const by = graph.importedBy.get(rel)?.size ?? 0
    const uses = graph.importsOf.get(rel)?.size ?? 0
    const base = rel.toLowerCase().split("/").pop()
    const mentioned = [...words].some((w) => base.includes(w) || rel.toLowerCase().includes(w))
    let recent = false
    try {
      recent = now - statSync(join(graph.root, rel)).mtimeMs < RECENT_MS
    } catch {
      recent = false
    }
    return { rel, by, i, score: by * 3 + uses + (recent ? 2 : 0) + (mentioned ? 10 : 0) }
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  const budget = MAX_TOKENS * CHARS_PER_TOKEN
  const lines = ["Project map (ranked by Kriya from the import graph: most imported, recently changed and mentioned first):"]
  let size = lines[0].length
  for (const f of scored) {
    const symbols = outlineText(graph.text(f.rel), extname(f.rel)).slice(0, SYMBOLS).map((s) => s.name)
    const line = `- ${f.rel}${f.by ? ` (imported by ${f.by})` : ""}${symbols.length ? `: ${symbols.join(", ")}` : ""}`
    if (size + line.length + 1 > budget) break
    lines.push(line)
    size += line.length + 1
  }
  return lines.join("\n")
}

/** A cache of maps per project, rebuilt when the tree's hash changes */
export function repoMaps({ graphOf = importGraph } = {}) {
  const cache = new Map()
  return {
    /** @returns {{ text: string, hash: string, rebuilt: boolean }} */
    get(root, request = "") {
      const graph = graphOf(root)
      const hash = treeHash(root, graph.files)
      const hit = cache.get(root)
      if (hit && hit.hash === hash) return { text: hit.text, hash, rebuilt: false }
      const text = rankedMap(graph, { request })
      cache.set(root, { hash, text })
      if (cache.size > 50) cache.delete(cache.keys().next().value)
      return { text, hash, rebuilt: true }
    },
  }
}

/** Which requests carry the map: explore and plan (a lead with no plan yet) and a builder's first attempt */
export const mapWanted = ({ builder, attempt, planned }) => (builder ? attempt === 1 : !planned)
