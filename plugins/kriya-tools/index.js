import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { defineTool } from "@deepseek-ai/dsh-tools"

import { call, deviceFromEnv } from "../../src/api.js"
import { PACKAGE_ROOT } from "../../src/paths.js"
import { switchProvider } from "../../src/skill-switches.js"
import { MemoryError, noteToolResult, saveMemory, searchMemory } from "../../src/memory-local.js"

// Kriya's skills and memory inside DeepSeek Harness (H7, HD-10):
// - a skill source in DSH's registry (`ctx.skills`): the device agent's
//   Kriya skills, ranked below the person's own local skills so theirs win
//   a name, bodies fetched once per version;
// - `kriya_memory_search`: the notes the device's agent can see in Kriya;
// - `kriya_memory_save`: a note saved to Kriya, always unconfirmed until
//   the person confirms it there (what runs on this machine is untrusted to
//   Kriya);
// - the skill switches (src/skill-switches.js): skills the person turned off
//   for a project or everywhere leave the catalog, in every profile.
// No connector tools: those run only in Kriya's own worker (invariant 5).

export const name = "kriya-tools"
export const inject = ["tools", "skills"]

// The list is rechecked (with its ETag) at most once a minute
const LIST_TTL = 60_000
// Higher ranks lose a duplicate name: local skills come first
const RANK = 100
const SIGNED_OUT = "Kriya Harness is signed out; run kriya login to use Kriya's memory."

/**
 * Kriya's default skills shipped in this package (kriya-skills/index.json,
 * copied from Kriya by scripts/sync-cartridges.js): what the agent gets when
 * Kriya serves none (signed out, unreachable, Standalone Mode). The Editing
 * Studio's only with KRIYA_EDIT on, as Kriya serves them only with
 * editing.skills. A body that doesn't match its sha256 is dropped. Read once.
 */
export const shippedSkills = (() => {
  let items
  return (env = process.env) => {
    if (!items) {
      try {
        const file = JSON.parse(readFileSync(join(PACKAGE_ROOT, "kriya-skills", "index.json"), "utf8"))
        items = (file?.kind === "kriya-skills" ? file.items : []).filter(
          (s) => typeof s?.body === "string" && /^kriya-[a-z0-9-]+$/.test(s.id) && createHash("sha256").update(s.body).digest("hex") === s.sha256
        )
      } catch {
        items = []
      }
    }
    return items.filter((s) => !s.editing || env.KRIYA_EDIT === "on")
  }
})()

/** @param {{ now?: () => number, shipped?: () => any[] }} [options] */
export function kriyaSkills({ now = Date.now, shipped = shippedSkills } = {}) {
  let cached = null
  const bodies = new Map()

  const candidate = (skill) => ({
    name: skill.id,
    description: skill.description,
    whenToUse: `A Kriya skill (${skill.name}, v${skill.version}). Use when the request is about: ${skill.activation.keywords.slice(0, 12).join(", ")}.`,
    // Harness 2.0 cartridges come with modelInvocable false: the loop mounts them, the model's catalogue doesn't list them
    invocation: { modelInvocable: skill.invocation?.modelInvocable !== false, userInvocable: true },
    source: "custom",
    provider: "kriya",
    rank: RANK,
    locator: { id: skill.id, version: skill.version },
  })
  // The shipped copy, marked so `get` reads it from the package, never from Kriya
  let packaged
  const fromPackage = () => {
    const candidates = shipped().map((s) => {
      const c = candidate({ id: s.id, name: s.name, version: s.version, description: s.description, activation: { keywords: s.keywords } })
      return { ...c, locator: { ...c.locator, shipped: true } }
    })
    const identity = JSON.stringify(candidates)
    if (identity !== packaged?.identity) packaged = { identity, candidates }
    return packaged.candidates
  }

  return {
    name: "kriya",
    async list({ signal } = {}) {
      const device = deviceFromEnv()
      // Standalone or signed out: the skills shipped with Kriya Harness
      if (!device) return fromPackage()
      if (cached && now() - cached.at < LIST_TTL) return cached.candidates
      try {
        const response = await call(device.url, "GET", "/skills", {
          token: device.token,
          signal,
          raw: true,
          headers: cached ? { "If-None-Match": cached.etag } : {},
        })
        if (response.status !== 304) {
          const { skills } = await response.json()
          cached = { etag: response.headers.get("etag") ?? "", candidates: skills.map(candidate) }
        }
        cached.at = now()
        return cached.candidates
      } catch {
        // Kriya unreachable: the last list stays, and DSH keeps its last good catalog; none yet: the shipped skills
        if (cached) return { candidates: cached.candidates, complete: false }
        const own = fromPackage()
        return own.length ? own : { candidates: [], complete: false }
      }
    },
    async get(found, { signal } = {}) {
      const device = deviceFromEnv()
      const { id, version } = found.locator
      const key = `${id}@${version}`
      if (found.locator.shipped) bodies.set(key, shipped().find((s) => s.id === id && s.version === version)?.body)
      if (!bodies.has(key) || bodies.get(key) === undefined) {
        if (!device) return undefined
        try {
          const response = await call(device.url, "GET", `/skills/${id}/${version}`, {
            token: device.token,
            signal,
            raw: true,
          })
          bodies.set(key, await response.text())
        } catch {
          return undefined
        }
      }
      const { rank: _rank, locator: _locator, ...summary } = found
      return { ...summary, content: bodies.get(key) }
    },
  }
}

const signedIn = () => {
  const device = deviceFromEnv()
  if (!device) throw new Error(SIGNED_OUT)
  return device
}

const NOTE = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", required: true },
    content: { type: "string", required: true },
    kind: { type: "string", required: true },
    confirmed: { type: "boolean", required: true },
    shared: { type: "boolean", required: true },
  },
}

export const memorySearch = defineTool({
  name: "kriya_memory_search",
  description:
    "Search the person's Kriya memory: the notes their Kriya agent keeps (preferences, facts, decisions). Unconfirmed notes haven't been checked by the person yet.",
  parameters: {
    query: { type: "string", required: true, description: "Words to look for, up to 500 characters." },
    limit: { type: "number", description: "How many notes, 1 to 20 (default 8)." },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: { notes: { type: "array", required: true, items: NOTE } },
    },
    render: (_args, value) => [
      {
        type: "text",
        text: value.notes.length
          ? value.notes
              .map((n) => `- ${n.confirmed ? "" : "(unconfirmed) "}${n.shared ? "(shared) " : ""}${n.content}`)
              .join("\n")
          : "No notes in Kriya match that.",
      },
    ],
  },
  async execute(args, exec) {
    const device = signedIn()
    const body = {
      query: String(args.query).slice(0, 500),
      ...(args.limit !== undefined && { limit: Math.min(20, Math.max(1, Math.trunc(args.limit))) }),
    }
    const { notes } = await call(device.url, "POST", "/memory/search", {
      token: device.token,
      body,
      signal: exec.signal,
    })
    return { notes }
  },
  presentCall: (args) => ({ card: "generic", title: "Search Kriya memory", kind: "read", rawInput: String(args.query) }),
})

export const memorySave = defineTool({
  name: "kriya_memory_save",
  description:
    "Save one short note (a fact, preference or decision, up to 1000 characters) to the person's Kriya memory for their agent. It stays unconfirmed until they confirm it in Kriya. Never save passwords, card numbers, OTPs or other secrets.",
  parameters: {
    content: { type: "string", required: true, description: "The note, one fact per note." },
  },
  output: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", required: true },
        confirmed: { type: "boolean", required: true },
      },
    },
    render: () => [
      {
        type: "text",
        text: "Saved to Kriya. It stays unconfirmed until the person confirms it in Kriya.",
      },
    ],
  },
  async execute(args, exec) {
    const device = signedIn()
    const saved = await call(device.url, "POST", "/memory", {
      token: device.token,
      body: { content: String(args.content) },
      signal: exec.signal,
    })
    return { id: saved.id, confirmed: saved.confirmed }
  },
  presentCall: (args) => ({ card: "generic", title: "Save to Kriya memory", kind: "edit", rawInput: String(args.content) }),
})

// Harness 3.0 HX13 (HXD-11, LEARNING_AND_MEMORY §1): in Standalone with local-memory on, the same two
// tools (same names and schemas) on this computer's memory (src/memory-local.js). A save is always
// unconfirmed; the tool has no way to confirm one, whatever its arguments say
const where = (exec) => ({ cwd: exec.agent?.session?.header?.cwd ?? process.cwd(), session: exec.agent?.session?.id ?? null })
export const localMemorySearch = {
  ...memorySearch,
  description: "Search the person's memory on this computer: notes they confirmed (preferences, facts, decisions), and this session's own unconfirmed notes.",
  async execute(args, exec) {
    return { notes: searchMemory({ ...where(exec), query: String(args.query).slice(0, 500), limit: args.limit }) }
  },
  presentCall: (args) => ({ card: "generic", title: "Search memory", kind: "read", rawInput: String(args.query) }),
}
export const localMemorySave = {
  ...memorySave,
  description: "Save one short note (a fact, preference or decision, up to 1000 characters) to the person's memory on this computer. It stays unconfirmed until they confirm it. Never save passwords, card numbers, OTPs or other secrets: they are refused.",
  output: { ...memorySave.output, render: () => [{ type: "text", text: "Saved on this computer. It stays unconfirmed until the person confirms it (kriya memory, or the Memory page)." }] },
  async execute(args, exec) {
    try {
      const saved = saveMemory({ ...where(exec), content: args.content })
      return { id: saved.id, confirmed: false }
    } catch (error) {
      throw error instanceof MemoryError ? new Error(error.message) : error
    }
  },
  presentCall: (args) => ({ card: "generic", title: "Save to memory", kind: "edit", rawInput: String(args.content) }),
}

export function apply(ctx) {
  ctx.skills.registerProvider(() => kriyaSkills())
  ctx.skills.registerProvider((control) => switchProvider(control))
  // Signed out or Standalone Mode (the launch's sign-in is fixed for DSH's life): no memory
  // tools at all, so the model never spends a step on one that can only answer "signed out";
  // with local-memory on in Standalone (HX13), this computer's memory instead
  if (!deviceFromEnv()) {
    if (process.env.KRIYA_LOCAL_MEMORY !== "on" || process.env.KRIYA_STANDALONE !== "on") return
    ctx.on("tools/result", (exec) => noteToolResult(exec?.agent?.session?.id, exec?.name))
    ctx.tools.register(localMemorySearch)
    ctx.tools.register(localMemorySave)
    return
  }
  ctx.tools.register(memorySearch)
  ctx.tools.register(memorySave)
}
