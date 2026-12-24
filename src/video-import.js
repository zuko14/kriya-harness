import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path"

import { MAX_SKILL_BYTES, SKILL_NAME } from "./local-skills.js"
import { addServer, readServers, removeServer, ServersError } from "./my-mcp.js"
import { kriyaHome } from "./paths.js"
import { planPlugin, PluginsError } from "./plugins-compat.js"
import { safeRealpath } from "./skill-switches.js"
import { addGuides, readKind, removeGuides, VideoError } from "./video-store.js"

// Guides from a folder (Harness 4.x, H4-42 D14): a Claude Code plugin, or a folder with skills, that the person already
// has on this computer. Looked at first (`preview` writes nothing), then added on their click. A skill stays where it is
// and is pinned by its hash: changed afterwards, it isn't used until it is looked at again. Its servers come in for
// Video only, at trust "ask". Hooks, commands and agents are named and left. No address is ever opened, nothing is run.

export const GUIDE_CHARS = 20_000
const sha = (text) => createHash("sha256").update(text).digest("hex")

const folderOf = (given) => {
  const path = String(given ?? "").trim()
  if (/^(?:[a-z][a-z0-9+.-]+:\/\/|git@)/i.test(path)) throw new VideoError("Kriya doesn't download plugins. Get the folder yourself, look at it, then choose it here.")
  const at = /^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path
  if (!isAbsolute(at)) throw new VideoError("Name the folder by its whole path, from the disk on.")
  if (!statSync(at, { throwIfNoEntry: false })?.isDirectory()) throw new VideoError(`There is no folder ${at}.`)
  return safeRealpath(resolve(at))
}

/** The description a SKILL.md gives itself, on one line or folded */
const aboutOf = (text) => {
  const front = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ""
  const m = /^description:[ \t]*(?:[>|][+-]?[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))+)|(.*))/m.exec(front)
  return String(m?.[1] ?? m?.[2] ?? "").replace(/\s+/g, " ").trim().replace(/^(["'])(.*)\1$/, "$2").slice(0, 400)
}
const bodyOf = (text) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---\n?/, "").trim()

function guideAt(folder, file, name) {
  const real = safeRealpath(file)
  if (real !== folder && !real.startsWith(folder + sep)) throw new VideoError("it is a link to a place outside the folder")
  if (statSync(real).size > MAX_SKILL_BYTES) throw new VideoError("it is too long")
  const text = readFileSync(real, "utf8")
  const body = bodyOf(text)
  if (!body) throw new VideoError("it is empty")
  if (body.length > GUIDE_CHARS) throw new VideoError(`it has ${body.length.toLocaleString("en")} characters; at most ${GUIDE_CHARS.toLocaleString("en")} are used`)
  return { name, about: aboutOf(text), file: relative(folder, file).split(sep).join("/"), sha256: sha(text), chars: body.length }
}

/** What adding this folder would do. Writes nothing, runs nothing, opens no address */
export function preview(given) {
  const folder = folderOf(given)
  let plan = { name: basename(folder), skills: [], mcp: [], commands: [], agents: [], hooks: null, skipped: [], unsupported: [] }
  let skills = []
  if (existsSync(join(folder, ".claude-plugin", "plugin.json"))) {
    try {
      plan = planPlugin(folder)
    } catch (error) {
      throw error instanceof PluginsError ? new VideoError(error.message) : error
    }
    skills = plan.skills.map((n) => [n, join(folder, "skills", n, "SKILL.md")])
  } else if (existsSync(join(folder, "SKILL.md"))) skills = [[basename(folder), join(folder, "SKILL.md")]]
  else {
    const at = existsSync(join(folder, "skills")) ? join(folder, "skills") : folder
    skills = readdirSync(at).filter((n) => existsSync(join(at, n, "SKILL.md"))).map((n) => [n, join(at, n, "SKILL.md")])
  }
  const left = plan.skipped.map((s) => ({ part: s.part, why: s.reason }))
  const guides = []
  for (const [raw, file] of skills.slice(0, 60)) {
    const name = raw.toLowerCase()
    try {
      if (!SKILL_NAME.test(name) || name.length > 64) throw new VideoError("its name can't be used")
      guides.push(guideAt(folder, file, name))
    } catch (error) {
      left.push({ part: `skills/${raw}`, why: error instanceof VideoError ? error.message : "it can't be read" })
    }
  }
  const servers = plan.mcp.map(({ id, server }) => ({ id, name: id, transport: server.transport, runs: server.transport === "http" ? String(server.url ?? "") : [server.command, ...(server.args ?? [])].join(" "), keys: server.env ?? [], server }))
  for (const [parts, what] of [[plan.commands, "commands"], [plan.agents, "agents"]]) if (parts.length) left.push({ part: what, why: `${parts.length} left out: Video uses guides and connectors only` })
  if (plan.hooks) left.push({ part: "hooks", why: "left out: Video runs nobody else's commands" })
  for (const part of plan.unsupported) left.push({ part, why: "not something Video uses" })
  if (!guides.length && !servers.length) throw new VideoError(`${folder} has no skills and no connectors Video can use.${left.length ? ` ${left[0].part}: ${left[0].why}.` : ""}`)
  // What the person looked at, in one word: adding asks for the same
  return { folder, name: String(plan.name).slice(0, 80), guides, servers, left, seen: sha(JSON.stringify([folder, guides, servers])).slice(0, 16) }
}

/** Adds what was looked at (`seen`). A server that can't be added is said, the rest goes on */
export function addFolder(given, seen, home = kriyaHome()) {
  const plan = preview(given)
  if (plan.seen !== seen) throw new VideoError("The folder isn't what you looked at any more. Look at it again before you add it.")
  // First, so a damaged store stops it before any connector is added
  const had = readKind("guides", home).find((g) => g.folder === plan.folder)
  const servers = [...(had?.servers ?? [])]
  const left = [...plan.left]
  for (const { id, server } of plan.servers) {
    if (servers.includes(id)) continue
    try {
      addServer({ ...server, trust: "ask", scope: "video" }, home)
      servers.push(id)
    } catch (error) {
      if (!(error instanceof ServersError)) throw error
      left.push({ part: `connector ${id}`, why: error.message })
    }
  }
  return { ...addGuides({ name: plan.name, folder: plan.folder, guides: plan.guides, servers }, home), left }
}

/** Takes a folder's guides and its connectors back out; the folder stays */
export function removeFolder(id, home = kriyaHome()) {
  const gone = removeGuides(id, home)
  const there = new Set(readServers(home).filter((s) => s.scope === "video").map((s) => s.id))
  for (const server of gone.servers) if (there.has(server)) removeServer(server, home)
  return gone
}

const stateOf = (pack, guide) => {
  try {
    return sha(readFileSync(join(pack.folder, ...guide.file.split("/")), "utf8")) === guide.sha256 ? "ready" : "changed"
  } catch {
    return "gone"
  }
}
/** The added folders with each guide as it is now */
export const folders = (packs) => packs.map((p) => ({ ...p, guides: p.guides.map((g) => ({ ...g, state: stateOf(p, g) })) }))

/** One guide's text, only as it was looked at; or why not */
export function guideText(pack, guide) {
  const now = stateOf(pack, guide)
  if (now !== "ready") return { why: now === "gone" ? "Its file isn't there any more." : "It changed since the person looked at it, so it isn't used until they look again (Video, Connectors)." }
  return { text: bodyOf(readFileSync(join(pack.folder, ...guide.file.split("/")), "utf8")).slice(0, GUIDE_CHARS) }
}
