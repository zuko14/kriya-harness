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

/** Words of a path, a name or a request: camelCase and separators split, plural and verb endings trimmed */
const terms = (text) =>
  new Set(
    String(text)
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2)
      .map((w) => (w.length > 4 ? w.replace(/ies$/, "y").replace(/(?:es|s|ing|ed)$/, "") : w)),
  )
// A request word in the path, and in a symbol's name. Set on this repository's own commits (subject → files changed)
// and checked on another's: the changed files were in the map 77% of the time there, 25% with raw substrings
const IN_PATH = 3
const IN_SYMBOL = 1.5

/**
 * The ranked map text (≤ MAX_TOKENS × 4 characters), or "" for a project without source files.
 * @param {{ files: string[], importedBy: Map<string, Set<string>>, importsOf: Map<string, Set<string>>, text: (rel: string) => string, root: string }} graph
 */
export function rankedMap(graph, { request = "", now = Date.now() } = {}) {
  if (!graph.files.length) return ""
  const files = graph.files.map((rel) => {
    const symbols = outlineText(graph.text(rel), extname(rel)).map((s) => s.name)
    return { rel, symbols, path: terms(rel), names: terms(symbols.join(" ")) }
  })
  // Only words the project uses, each worth more the fewer files have it: "the" and "src" say nothing about where to look
  const words = [...terms(request)]
    .map((w) => ({ w, files: files.filter((f) => f.path.has(w) || f.names.has(w)).length }))
    .filter((x) => x.files)
    .map((x) => ({ w: x.w, weight: Math.log(files.length / x.files) }))
  const scored = files.map(({ rel, symbols, path, names }, i) => {
    const by = graph.importedBy.get(rel)?.size ?? 0
    const uses = graph.importsOf.get(rel)?.size ?? 0
    const mentioned = words.reduce((n, { w, weight }) => n + (path.has(w) ? IN_PATH : names.has(w) ? IN_SYMBOL : 0) * weight, 0)
    let recent = false
    try {
      recent = now - statSync(join(graph.root, rel)).mtimeMs < RECENT_MS
    } catch {
      recent = false
    }
    return { rel, symbols, by, i, score: Math.log2(1 + by) * 3 + Math.min(uses, 5) / 5 + (recent ? 2 : 0) + mentioned }
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  const budget = MAX_TOKENS * CHARS_PER_TOKEN
  const lines = ["Project map (ranked by Kriya from the import graph: most imported, recently changed and mentioned first):"]
  let size = lines[0].length
  for (const f of scored) {
    const symbols = f.symbols.slice(0, SYMBOLS).join(", ")
    const line = `- ${f.rel}${f.by ? ` (imported by ${f.by})` : ""}${symbols ? `: ${symbols}` : ""}`
    if (size + line.length + 1 > budget) break
    lines.push(line)
    size += line.length + 1
  }
  return lines.join("\n")
}

/** A cache of maps per project, rebuilt when the tree's hash or the request changes */
export function repoMaps({ graphOf = importGraph } = {}) {
  const cache = new Map()
  return {
    /** @returns {{ text: string, hash: string, rebuilt: boolean }} */
    get(root, request = "") {
      const graph = graphOf(root)
      const hash = treeHash(root, graph.files)
      const hit = cache.get(root)
      if (hit && hit.hash === hash && hit.request === request) return { text: hit.text, hash, rebuilt: false }
      const text = rankedMap(graph, { request })
      cache.set(root, { hash, request, text })
      if (cache.size > 50) cache.delete(cache.keys().next().value)
      return { text, hash, rebuilt: true }
    },
  }
}

/** Which requests carry the map: explore and plan (a lead with no plan yet) and a builder's first attempt */
export const mapWanted = ({ builder, attempt, planned }) => (builder ? attempt === 1 : !planned)
