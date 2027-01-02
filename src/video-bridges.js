import { digest } from "./local-transaction.js"
import { existsSync, readdirSync } from "node:fs"
import { posix, win32 } from "node:path"

import { overLimit, spentPer } from "./connector-spend.js"
import { CATALOG, officialOf, ServersError, spends } from "./my-mcp.js"
import { findOnPath } from "./toolchain.js"

// Video's connector hub (Harness 4.x, H4-43; Kriya-Tavi docs/kriya-harness/upgrade_4.0/VIDEO_SPACE_SPEC.md §9): what there is
// beside the catalogue (src/mcp-catalog.json), what is on this computer, and one word for how a connector is. It adds,
// starts and calls nothing: every connector goes through src/my-mcp.js. Kriya hasn't run a community bridge and says so.

export const GROUPS = Object.freeze([
  { id: "desktop", label: "Editors on this computer", about: "The agent works in a program you already have, while it is open.", categories: ["desktop"] },
  { id: "cloud", label: "Editors in the cloud", about: "They edit on their own servers, in your account there.", categories: ["cloud"] },
  { id: "render", label: "Render services", about: "A template or a description goes in, a finished file comes out.", categories: ["render"] },
  { id: "support", label: "Voice, vision and assets", about: "What a cut needs besides the cutting.", categories: ["voice", "vision", "assets"] },
])
export const CATEGORIES = Object.freeze({ desktop: "Desktop", cloud: "Cloud editors", render: "Render", voice: "Voice", vision: "Vision", assets: "Assets" })

/** Who stands behind a connector. Only `official` was checked address by address, and only an exact match may carry it (D3) */
export const TIERS = Object.freeze({
  official: ["Verified official", "Its maker's own, at the address or version in its maker's documentation."],
  hand: ["Official, by hand", "Its maker offers it, but not in a way Kriya can add on its own. You do a step or two yourself."],
  community: ["Unofficial", "Made by someone else, not by the editor's maker. Kriya hasn't run it. Read what it does before you add it."],
  cli: ["Local CLI", "A program on this computer that Video Agent runs by itself. It needs no connector."],
  custom: ["Custom / unofficial", "You added it yourself. Kriya hasn't checked who runs it."],
})

const CHECKED = "2026-12-24"
export const FILL_IN = /<[^<>]*>/

/** Beside the catalogue. `form`: what the person's own form starts from; `program`: the maker's own, added only where it is found */
export const BRIDGES = Object.freeze([
  { id: "davinci-resolve", name: "DaVinci Resolve Studio", category: "desktop", tier: "hand", app: "resolve", program: true, needs: "Resolve Studio 21.1 or later; the free version doesn't have it", about: "Blackmagic's own server, inside Resolve Studio: reads your projects, sorts media, changes settings, renders.", source: "https://www.blackmagicdesign.com/media/partial/release/20260908-03", steps: ["Install DaVinci Resolve Studio 21.1 or later.", "In Resolve: File, then Setup AI Assistants.", "Come back here. When Kriya finds the program Resolve installed for this, you can add it."] },
  { id: "chatcut", name: "ChatCut Desktop", category: "desktop", tier: "hand", about: "Edits a project that is open in ChatCut Desktop, with your files staying on this computer.", source: "https://chatcut.io/docs/desktop-app", steps: ["Open your project in ChatCut Desktop.", "Under Agents on this computer, choose Connect any agent. ChatCut copies a text with the command in it.", "Add that command here as your own connector."], form: { id: "chatcut", line: "" } },
  { id: "resolve-community", name: "DaVinci Resolve, by samuelgursky", category: "desktop", tier: "community", app: "resolve", licence: "MIT", about: "Drives Resolve through its scripting interface. Its author says the free version works only up to 21.0, through a script you start inside Resolve.", source: "https://github.com/samuelgursky/davinci-resolve-mcp", steps: ["In Resolve Studio: Preferences, General, External scripting using: Local.", "For the free version, follow the author's own steps.", "Add it here, with Resolve open."], form: { id: "resolve-community", line: "npx -y davinci-resolve-mcp@11.11.3" } },
  { id: "premiere-pro", name: "Premiere Pro, by leancoderkavy", category: "desktop", tier: "community", app: "premiere", licence: "MIT", about: "Works in an open Premiere Pro project through an extension its author wrote. Adobe has no server of its own for this yet.", source: "https://github.com/leancoderkavy/premiere-pro-mcp", steps: ["Install the author's extension for Premiere Pro, as the project's page says.", "Open your project in Premiere Pro.", "Add it here."], form: { id: "premiere-pro", line: "npx -y premiere-pro-mcp@1.33.0" } },
  { id: "after-effects", name: "After Effects, by DaxPerera", category: "desktop", tier: "community", app: "aftereffects", licence: "MIT", about: "Makes and changes compositions through a script panel its author wrote.", source: "https://github.com/DaxPerera/after-effects-mcp", steps: ["Get the project, build it and install its panel, as its page says.", "Open the panel in After Effects.", "Put its folder in the command below."], form: { id: "after-effects", line: "node \"<folder>/after-effects-mcp/build/index.js\"" } },
  { id: "capcut", name: "CapCut, by VectCutAPI", category: "desktop", tier: "community", app: "capcut", licence: "Apache-2.0", about: "Writes draft projects that you open and finish in CapCut or Jianying. CapCut itself has no server of its own.", source: "https://github.com/sun-guannan/VectCutAPI", steps: ["Get the project and install what it needs with Python 3.10 or later, as its page says.", "Put its folder in the command below."], form: { id: "capcut", line: `${process.platform === "win32" ? "python" : "python3"} "<folder>/VectCutAPI/mcp_server.py"` } },
  { id: "final-cut-pro", name: "Final Cut Pro, by DareDev256", category: "desktop", tier: "community", app: "finalcut", licence: "MIT", about: "Reads and writes the FCPXML files Final Cut Pro exports. It never touches the open library. Apple has no server of its own.", source: "https://github.com/DareDev256/fcp-mcp-server", steps: ["In Final Cut Pro: File, Export XML.", "Add it here, and tell the agent where the file is.", "Import the file it writes back."], form: { id: "final-cut-pro", line: "uvx fcp-mcp-server@0.51.0" } },
  { id: "ffmpeg", name: "FFmpeg", category: "render", tier: "cli", about: "Cuts, joins, captions, mixes and renders on this computer. Video Agent runs it by itself; you don't need a server around it.", source: "https://ffmpeg.org" },
  { id: "whisper", name: "Whisper", category: "voice", tier: "cli", about: "Writes down speech with its times, on this computer. Nothing is sent anywhere.", source: "https://github.com/openai/whisper" },
  { id: "elevenlabs", name: "ElevenLabs", category: "voice", tier: "hand", about: "Voices, sound effects, music and transcription, on your account. ElevenLabs no longer develops this local server; its hosted one doesn't let Kriya sign in.", source: "https://elevenlabs.io/docs/eleven-api/resources/mcp-server", spends: "ElevenLabs credits", needs: "An ElevenLabs API key",
    steps: ["Install uv, if it isn't on this computer.", "Add it here, then paste an API key of your ElevenLabs account."],
    // No cloned voices (Track E rule 10), no phone calls and no agents of someone else's from a video session
    exclude: ["voice_clone", "make_outbound_call", "list_phone_numbers", "create_agent", "add_knowledge_base_to_agent", "simulate_conversation"], form: { id: "elevenlabs", line: "uvx elevenlabs-mcp@0.12.2", env: "ELEVENLABS_API_KEY" } },
].map((b) => Object.freeze({ checked: CHECKED, ...b })))

/** What goes well together for one kind of video. `any`: one of them is enough. Nothing here is added or installed by itself (D9) */
export const RECIPES = Object.freeze([
  { id: "longform", name: "YouTube long-form", format: "long", mode: "marathon", about: "Hours of footage into chapters people stay for.", steps: [
    { any: ["ffmpeg"], why: "Cuts and renders here, without a service." },
    { any: ["whisper", "scriptivox", "elevenlabs"], why: "A transcript with times. The agent finds what to keep by reading it." },
    { any: ["videodb", "cloudglue"], why: "Finds a moment in more footage than anyone can watch again.", optional: true },
    { any: ["davinci-resolve", "resolve-community", "premiere-pro", "final-cut-pro"], why: "The last hand on it, in the editor you know.", optional: true },
    { any: ["envato"], why: "Licensed music and stock.", optional: true },
  ] },
  { id: "shorts", name: "Reels and Shorts", format: "short", mode: "boost", about: "One idea, seen on a phone, with the sound off.", steps: [
    { any: ["ffmpeg"], why: "Cuts, crops to 9:16 and burns the captions in." },
    { any: ["whisper", "scriptivox"], why: "Captions that fall on the word." },
    { any: ["opusclip", "eddie", "descript"], why: "Finds the clips in a long video for you.", optional: true },
    { any: ["capcut"], why: "Finish the draft in CapCut.", optional: true },
  ] },
  { id: "motion", name: "Motion graphics and 3D", format: "motion", mode: "boost", about: "Drawn, animated or modelled: a product, a number, an idea.", steps: [
    { any: ["blender", "after-effects"], why: "Builds and animates the scene, in a program you can open afterwards." },
    { any: ["ffmpeg"], why: "Puts frames, sound and cuts together." },
    { any: ["hyperframes"], why: "Titles and charts as web pages, rendered on a server.", optional: true },
    { any: ["higgsfield", "fal"], why: "Pictures and shots that don't exist yet.", optional: true },
  ] },
  { id: "podcast", name: "Podcast cut", format: "podcast", mode: "marathon", about: "Several people, several cameras, and the clips out of it.", steps: [
    { any: ["ffmpeg"], why: "Switches cameras, levels the voices, renders." },
    { any: ["whisper", "scriptivox"], why: "Who said what, and when." },
    { any: ["descript", "eddie"], why: "Edits the talk by its text.", optional: true },
    { any: ["opusclip"], why: "The clips for the week after.", optional: true },
  ] },
  { id: "cloud-render", name: "Cloud render line", format: null, mode: "quick", about: "One template, many videos, none of them rendered here.", steps: [
    { any: ["creatomate", "shotstack", "json2video"], why: "Renders from a template. One of them is enough." },
    { any: ["cloudinary"], why: "Holds the pictures and clips the template asks for.", optional: true },
    { any: ["ffmpeg"], why: "Checks length, size and loudness of what comes back." },
  ] },
])

/* ─────────────────────────────── what is on this computer ─────────────────────────────── */

// Where an app is when it is installed the usual way. `begins`: the folder's name goes on with a year
const APPS = {
  resolve: { name: "DaVinci Resolve Studio", at: { darwin: ["/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Applications/ResolveMCP"], win32: ["%ProgramFiles%\\Blackmagic Design\\DaVinci Resolve\\ResolveMCP.exe"], linux: ["/opt/resolve/bin/ResolveMCP"] } },
  blender: { name: "Blender", needs: ["uvx", "git"], onPath: "blender", at: { darwin: ["/Applications/Blender.app"], win32: ["%ProgramFiles%\\Blender Foundation"], linux: [] } },
  premiere: { name: "Premiere Pro", begins: { darwin: ["/Applications", "Adobe Premiere Pro"], win32: ["%ProgramFiles%\\Adobe", "Adobe Premiere Pro"] } },
  aftereffects: { name: "After Effects", begins: { darwin: ["/Applications", "Adobe After Effects"], win32: ["%ProgramFiles%\\Adobe", "Adobe After Effects"] } },
  capcut: { name: "CapCut", at: { darwin: ["/Applications/CapCut.app"], win32: ["%LOCALAPPDATA%\\CapCut"] } },
  finalcut: { name: "Final Cut Pro", at: { darwin: ["/Applications/Final Cut Pro.app"] } },
}

/**
 * Whether an app is where it usually is. Nothing is started. `missing`: programs it can't be connected without
 * @returns {{ name: string, there: boolean, path?: string, missing: string[] } | null} null: Kriya doesn't know where to look here
 */
export function findApp(id, { platform = process.platform, env = process.env, exists = existsSync, list = readdirSync, which = (bin) => findOnPath([bin], env.PATH ?? env.Path)?.path } = {}) {
  const app = APPS[id]
  const at = app?.at?.[platform]
  const begins = app?.begins?.[platform]
  if (!at && !begins) return null
  const full = (path) => path.replace(/%(\w+)%/g, (_, name) => env[name] ?? "")
  let path = at?.map(full).find((p) => exists(p))
  if (begins) {
    const [dir, name] = [full(begins[0]), begins[1]]
    try {
      const found = list(dir).find((n) => String(n).startsWith(name))
      if (found) path = (platform === "win32" ? win32 : posix).join(dir, String(found))
    } catch {
      // No such folder: not there
    }
  }
  if (!path && app.onPath) path = which(app.onPath)
  return { name: app.name, there: Boolean(path), ...(path && { path }), missing: (app.needs ?? []).filter((p) => !which(p)) }
}

/* ─────────────────────────────── a connector the person has ─────────────────────────────── */

const words = (line) => [...String(line).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3])

/** The bridge a stored server is, and so the badge it may carry: by its exact address or program, never by its name (D3) */
export function bridgeOf(server, look = findApp) {
  const official = officialOf(server)
  if (official) return { id: official.id, tier: "official" }
  if (server.transport === "stdio")
    for (const b of BRIDGES.filter((x) => x.tier === "hand")) {
      if (b.program ? server.args.length === 0 && server.command === look(b.app)?.path : b.form.line && [server.command, ...server.args].join("\0") === words(b.form.line).join("\0")) return { id: b.id, tier: "hand" }
    }
  return { id: BRIDGES.find((b) => b.tier === "community" && b.id === server.id)?.id ?? null, tier: "custom" }
}

export const STATES = Object.freeze({
  ready: ["Ready", "ok"],
  connecting: ["Connecting", "run"],
  "sign-in": ["Needs sign-in", "wait"],
  "no-app": ["Local app not detected", "wait"],
  off: ["Disabled", ""],
  over: ["Over limit", "wait"],
  unreachable: ["Unreachable", "bad"],
  error: ["Error", "bad"],
})

const LOCAL = /^https?:\/\/(?:localhost|127\.|\[::1\])/i
/**
 * One word for how a connector is, from what happened to Kriya itself: its switch, its key, the errors of Kriya's own
 * client (src/mcp.js, src/my-mcp.js), the count of paid calls. What a server says of itself has no part in it (D7).
 */
export function stateOf(server, status = {}, { app, spent } = {}) {
  if (!server.enabled) return "off"
  if (status.state === "needs-key") return "sign-in"
  const error = String(status.pinged?.error ?? (status.state === "failed" ? status.error : "") ?? "")
  if (error) {
    if (/needs a token|refused the token|needs you to sign in|needs its keys?/.test(error)) return "sign-in"
    if (server.transport === "stdio" ? /didn't start: .*ENOENT/.test(error) : LOCAL.test(server.url) && /connection refused/.test(error)) return "no-app"
    if (server.transport === "http" && /wasn't found|couldn't be reached|connection refused|didn't answer|redirects to|limiting requests|answered 5\d\d/.test(error)) return "unreachable"
    return "error"
  }
  if (status.state !== "connected") return "connecting"
  if (app && !app.there) return "no-app"
  if (spent?.over) return "over"
  return "ready"
}

/** What a connector's sessions have sent it. `over`: the session that used it last has no paid call left */
export function spentBy(server, titles, home) {
  if (!spends(server)) return null
  let all
  try {
    all = spentPer(server.id, home)
  } catch (error) {
    return { error: error.message, sessions: [], calls: 0, micros: 0, over: false }
  }
  const last = all.at(-1)
  return {
    calls: all.reduce((n, s) => n + s.calls, 0),
    micros: all.reduce((n, s) => n + s.micros, 0),
    over: Boolean(last && overLimit(server, last)),
    sessions: all.slice(-5).reverse().map((s) => ({ ...s, title: titles.get(s.session) ?? null })),
  }
}

/** The index: every connector for video there is, with who stands behind it and whether the person has it */
export function hub(servers, { tools = [], look = findApp } = {}) {
  const mine = new Map()
  for (const s of servers) {
    const { id } = bridgeOf(s, look)
    if (id && !mine.has(id)) mine.set(id, s.id)
  }
  const known = CATALOG.filter((c) => c.category).map((c) => ({ id: c.id, name: c.name, category: c.category, tier: "official", about: c.about, source: c.source, checked: c.checked, signIn: c.signIn, runs: c.server.url ?? [c.server.command, ...c.server.args].join(" "), ...(c.app && { app: c.app }), ...(c.spends && { spends: c.spends }), ...(c.needs && { needs: c.needs }), ...(c.keys && { keys: c.keys }), ...(c.server.exclude?.length && { leftOut: c.server.exclude }), steps: c.steps ?? [] }))
  return [...known, ...BRIDGES.map(({ exclude, ...b }) => ({ ...b, ...(exclude && { leftOut: exclude }), steps: b.steps ?? [] }))].map(({ app, ...b }) => {
    const found = app ? look(app) : null
    const tool = b.tier === "cli" ? tools.find((t) => t.id === b.id) : undefined
    return { ...b, added: mine.get(b.id) ?? null, ...(found && { app: found }), ...(tool && { tool: { state: tool.state, ...(tool.version && { version: tool.version }), ...(tool.hint && { hint: tool.hint }) } }) }
  })
}

/** What the person's click adds for a bridge outside the catalogue. Their form's words, checked; the maker's own program only where it is */
export function serverFor(id, given = {}, look = findApp) {
  const b = BRIDGES.find((x) => x.id === id && x.tier !== "cli")
  if (!b) throw new ServersError("Kriya doesn't know that connector.")
  if (b.program) {
    const app = look(b.app)
    if (!app?.there) throw new ServersError(`Kriya doesn't find ${app?.name ?? b.name} on this computer, so there is nothing to connect. ${b.steps[0]}`)
    return { id: b.id, name: b.name, transport: "stdio", command: app.path, args: [] }
  }
  return { ...given, exclude: [...(b.exclude ?? [])], ...(b.spends && { spends: b.spends }) }
}

/** A starting point still has a blank in it */
export const unfilled = (server) => [server?.command, ...(Array.isArray(server?.args) ? server.args : []), server?.url].find((v) => typeof v === "string" && FILL_IN.test(v))

// Offline handoff checks are independent of connector availability.
export { preflight, confirmImport } from "./video-preflight.js"
export { normalizeOTIO, relink } from "./video-interchange.js"

// A local review is evidence for simulation only. No metadata supplied by a
// server (including readOnlyHint) can promote a tool to a free operation.
export function capabilityKey({ server, endpoint, accountAlias, tool, version }) {
  if (![server, endpoint, accountAlias, version, tool?.name].every((v) => typeof v === "string" && v.trim()))
    throw Error("Incomplete connector identity")
  return digest([server, endpoint, accountAlias, digest(tool), version])
}
export function reviewCapability(identity, review) {
  const key = capabilityKey(identity)
  const { unit, maximum, expires, source } = review
  const priceEvidenced =
    typeof maximum === "string" && /^(0|[1-9]\d*)$/.test(maximum) && source === "contract" && Number.isSafeInteger(expires) && expires > Date.now()
  return {
    key,
    unit,
    maximum,
    expires,
    source,
    priceEvidenced,
    lookup: review.lookup === true,
    freeScope:
      review.lookup === true && maximum === "0" && /^[a-f0-9]{64}$/.test(review.argsDigest) ? digest([key, review.argsDigest, expires]) : null,
    connected: review.connected === true,
    authenticated: review.authenticated === true,
    permitted: review.permitted === true,
    reachable: review.reachable === true,
    outputVerified: review.outputVerified === true,
  }
}
