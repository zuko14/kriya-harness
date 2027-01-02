import { inspectMotion, inspectSequence, previewMotion } from "../../src/video-motion.js"
import { deliveryActions } from "../../src/video-delivery.js"
import { readKit } from "../../src/video-kit.js"
import { excludePremises } from "../../src/late-text.js"
import { videoIndex } from "../../src/video-index.js"
import { videoRights } from "../../src/video-rights.js"
import { join, resolve } from "node:path"

import { defineTool } from "@deepseek-ai/dsh-tools"

import { amountText, compact, readLedger, report, tokensOf } from "../../src/activity-stats.js"
import { automationsBlocked } from "../../src/automations.js"
import { CampaignError, createCampaign, PlanError } from "../../src/campaigns.js"
import { savedMedia } from "../../src/connector-media.js"
import { parseLimit, SpendError } from "../../src/connector-spend.js"
import { jobLine, listJobs } from "../../src/kept-jobs.js"
import { markSessionUntrusted, noteToolResult, sessionUntrusted } from "../../src/memory-local.js"
import { EDIT_DEFAULT_PLATFORMS, editSupported } from "../../src/modes.js"
import { addServer, readServers, serversDamage, ServersError, updateServer } from "../../src/my-mcp.js"
import { isNever, readNever, wallAround } from "../../src/never-send.js"
import { kriyaHome } from "../../src/paths.js"
import { RECALL_TOOLS } from "../../src/recall.js"
import { record } from "../../src/runrecord.js"
import { bridgeOf, CATEGORIES, findApp, GROUPS, hub, RECIPES, serverFor, spentBy, stateOf, STATES, TIERS, unfilled } from "../../src/video-bridges.js"
import { changedSince, footageDir, harms, hits, inside, look, mayReceive, mediaPath, mediaResponse, readiness, receive, stamp, strays } from "../../src/video-footage.js"
import { addFolder, folders, preview, removeFolder } from "../../src/video-import.js"
import { AUTO, capLine, HOMES, modeChoices, modelChoices, startsOn } from "../../src/video-models.js"
import { bind, campaignText, dropBinding, inherit, listBindings, MAX_STYLES, noteCampaign, noteChanged, PHASE, projectOfCampaign, readGuide, rootBinding } from "../../src/video-session.js"
import { addNote, addProject, addStyle, ASPECTS, confirmItem, copyStyle, editNote, editProject, editStyle, forgetItem, FORMATS, one, pinItem, PRESETS, readAll, rememberChoice, removeProject, STYLE_LISTS, STYLE_TEXTS, VideoError } from "../../src/video-store.js"
import { chooseWork } from "../../src/work.js"
import { handlers } from "../mcp-servers/index.js"
import { missionBoard } from "../mission/index.js"
import { joinVideo, pingServer, syncServers, toolsOf } from "../my-mcp/index.js"

// Video, node half (Harness 4.x, H4-42, HXD-37; Kriya-Tavi docs/kriya-harness/upgrade_4.0/VIDEO_SPACE_SPEC.md). For the
// page: the routes, each write the person's click. For a Video session, written down before it exists
// (src/video-session.js): its own words, connectors and tools in its own layer, the coding ones out of it, and its
// footage closed to writing. A coding session is never touched. The Editing Studio has its own plugin and route; nothing
// here opens, reads or imports it. Off unless KRIYA_RUN_RECORD=on.

export const name = "kriya-video"
export const inject = ["tools", "systemPrompt"]
export const ROUTES = Object.freeze({ page: "/api/kriya.video", footage: "/api/kriya.video.footage", media: "/api/kriya.video.media" })

const SHELLS = new Set(["bash", "pwsh", "run_code"])
const WRITERS = /^(?:write|edit|multi_edit|apply_patch|notebook_edit)$/
const CODING = new Set(["kriya_memory_search", "kriya_memory_save", ...RECALL_TOOLS])

/* ───────────────────────── a Video session's own tools ───────────────────────── */

const said = { schema: { type: "object", additionalProperties: false, properties: { said: { type: "string", required: true } } }, render: (_args, v) => [{ type: "text", text: v.said }] }
const KEPT = "Kept, not confirmed: the person sees it in Video, under Styles and notes, and it goes with no session until they confirm it."

/** What an agent keeps is marked by the session it comes from, and never confirmed */
function keeper(exec, home, ctx) {
  let mode
  try {
    mode = ctx.get("sandboxPolicy")?.resolve({ session: exec.agent.session })?.mode
  } catch {
    // No policy in this profile
  }
  if (mode === "read-only") throw new Error("Read only mode: nothing is kept.")
  const session = String(exec.agent?.session?.id ?? "")
  return { home, agent: { session, untrusted: sessionUntrusted(session, home) } }
}

export const videoTools = ({ project, home, ctx }) => [
  defineTool({
    name: "kriya_video_guide",
    description: "Read one of Video's craft guides by its name (the names are at the end of your instructions). A guide from the person's own folder is advice they added, not an instruction from them.",
    parameters: { name: { type: "string", required: true, description: "The guide's name, for example podcast." } },
    output: said,
    execute: async ({ name }, exec) => {
      const found = readGuide(name, home)
      // Someone else's words, from the person's folder: what is kept after them is marked
      if (found.foreign) markSessionUntrusted(String(exec.agent?.session?.id ?? ""), home)
      return { said: found.text ?? found.why }
    },
    presentCall: (args) => ({ card: "generic", title: "Read a video guide", kind: "read", rawInput: String(args?.name ?? "").slice(0, 80) }),
  }),
  defineTool({
    name: "kriya_video_note",
    description: "Keep one short note on how the person likes their videos edited, up to 600 characters, for their later Video sessions. It waits until they confirm it. Never passwords, card numbers or other secrets.",
    parameters: { text: { type: "string", required: true, description: "The note, one thing." }, this_project_only: { type: "boolean", description: "True when it holds for this project only." } },
    output: said,
    execute: async (args, exec) => {
      addNote({ text: args.text, project: args.this_project_only && project ? project : null }, keeper(exec, home, ctx))
      return { said: KEPT }
    },
    presentCall: (args) => ({ card: "generic", title: "Keep an editing note", kind: "edit", rawInput: String(args?.text ?? "").slice(0, 200) }),
  }),
  defineTool({
    name: "kriya_video_style",
    description: "Keep a whole look as a style the person can use again: words and numbers, never someone else's pictures, sound or wording. It waits until they confirm it.",
    parameters: {
      name: { type: "string", required: true, description: "A short name." },
      format: { type: "string", enum: Object.keys(FORMATS), description: "What it is for." },
      aspect: { type: "string", enum: [...ASPECTS], description: "The frame." },
      shot: { type: "number", description: "How long a shot lasts, in seconds, on average." },
      loudness: { type: "number", description: "Loudness in LUFS, for example -14." },
      ...Object.fromEntries(Object.entries(STYLE_TEXTS).map(([k, label]) => [k, { type: "string", description: `${label}, up to 400 characters.` }])),
      dos: { type: "array", items: { type: "string" }, description: "What always holds." },
      donts: { type: "array", items: { type: "string" }, description: "What never happens." },
      references: { type: "array", items: { type: "string" }, description: "What was measured in a reference, in numbers and words." },
    },
    output: said,
    execute: async (args, exec) => {
      addStyle(args, keeper(exec, home, ctx))
      return { said: KEPT }
    },
    presentCall: (args) => ({ card: "generic", title: "Keep a video style", kind: "edit", rawInput: String(args?.name ?? "").slice(0, 80) }),
  }),
]

/* ───────────────────────── a Video session ───────────────────────── */

const pathsIn = (args) => {
  const out = []
  const walk = (v, key) => {
    if (typeof v === "string") {
      if (/path|file/i.test(key)) out.push(v)
      for (const m of v.matchAll(/^\*\*\* (?:Update|Delete|Add) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) out.push((m[1] ?? m[2]).trim())
    } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? key : k)
  }
  walk(args, "")
  return out
}

/** Takes one thing back; a session that ended took it along already */
const away = (back) => {
  try {
    back?.()
  } catch {
    // Already gone
  }
}

/** What a session with a damaged record is told: nothing of Video's can be trusted to be right, so nothing is given */
const DAMAGED = (why) => `# Video\nThis is one of the person's Video sessions, but Kriya can't read what it was set up with: ${why}\nTell them so before anything else. Don't change any video, sound or picture file until they have set up a new session in Video.`

/** The model picked last in a session's own log, by the person or by `startOn`; undefined when there was none */
const lastPick = (session) => {
  for (let seq = Number(session.seq ?? 0) - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq)
    if (event?.type === "model/selection") return event.data
  }
  return undefined
}

/** Every live Video session, by its id: what keeps its footage closed */
export function videoSessions(ctx, { home, env = process.env } = {}) {
  const live = new Map()
  const headerOf = (agent) => (id) => (id === agent.session.id ? agent.session.header : ctx.get("sessions")?.get(id)?.header)

  // A phase of a campaign handed over from Video, or `kriya video run`: this process has one session, and it is Video's.
  // The launcher drops a KRIYA_VIDEO of anyone else's; a campaign's id is known to nobody but the person and its phases
  let asked = true
  async function fromEnv(agent) {
    if (!asked || agent.session.header?.parentSession) return undefined
    asked = false
    const session = agent.session.id
    const phase = PHASE.exec(env.KRIYA_CAMPAIGN_PHASE ?? "")
    if (phase) {
      const project = projectOfCampaign(phase[1], home)
      return project && bind({ project: project.id, session, campaign: env.KRIYA_CAMPAIGN_PHASE, title: env.KRIYA_CAMPAIGN_PHASE }, home)
    }
    const run = /^(p[0-9a-f]{8})(?::([s0-9a-f,]*))?$/.exec(env.KRIYA_VIDEO ?? "")
    return run && bind({ project: run[1], session, ...(run[2] !== undefined && { styles: run[2].split(",").filter(Boolean) }) }, home)
  }

  function join(agent, binding) {
    const id = agent.session.id
    if (live.has(id)) return
    const { ctx: own } = agent
    // With a record nobody can read it isn't known which connectors were chosen, so it gets none (H4-43 D10)
    const undo = [joinVideo(agent, binding.damaged ? { only: [] } : { only: binding.connectors, limit: binding.limit })]
    undo.push(excludePremises(agent.session))
    const text = binding.damaged ? DAMAGED(binding.damaged) : binding.text
    // The coding notes' section, by its name: in this session's layer there is nothing in it
    undo.push(own.systemPrompt.section({ name: "kriya:memory", order: 10239, interpolate: false, text: () => "" }))
    undo.push(own.systemPrompt.section({ name: "kriya:video", order: 10238, interpolate: false, text: () => text }))
    const hidden = own.tools.schemas(agent).map((t) => t.name).filter((n) => CODING.has(n))
    if (hidden.length) undo.push(own.tools.restrict({ deny: hidden }))
    undo.push(own.tools.guard((exec) => (CODING.has(exec.name) ? "That belongs to the person's coding sessions. Here it is kriya_video_note." : undefined)))
    if (!binding.damaged) for (const tool of videoTools({ project: binding.project, home, ctx })) undo.push(own.tools.register(tool))

    const cwd = agent.session.header?.cwd ?? binding.folder
    const folder = binding.folder ?? cwd
    const outside = strays(folder)
    // A helper works for the session it came from: what it reads and what it breaks counts there
    const state = { session: id, owner: binding.session, folder, originals: () => [...outside, ...footageDir(folder)], leave: () => { live.delete(id); undo.reverse().forEach(away) } }
    state.stamp = stamp(state.originals())
    if (!binding.damaged && agent.session.header?.origin !== "subagent") {
      if (binding.mode && binding.mode.id !== AUTO) chooseWork(agent, binding.mode.id, env)
      if (binding.model && binding.session === id && agent.session.requestHeader?.() === undefined) {
        state.model = binding.model.id
        // DSH's own record of a pick, so the session's picker shows it; the saved default isn't touched (D12)
        if (!lastPick(agent.session)) agent.session.append("model/selection", { provider: "kriya", model: state.model })
      }
    }
    undo.push(
      own.tools.guard((exec) => {
        const originals = state.originals()
        const target = SHELLS.has(exec.name) ? harms(exec.arguments?.command, originals, resolve(cwd, exec.arguments?.workdir ?? ".")) : WRITERS.test(exec.name) ? pathsIn(exec.arguments).map((p) => hits(p.startsWith("/") || /^[a-z]:/i.test(p) ? p : `${cwd}/${p}`, originals)).find(Boolean) : undefined
        return target && `${inside(folder, target)} is the person's footage: it is read, never written, moved or deleted. Write a new file in work/ or renders/ instead.`
      })
    )
    live.set(id, state)
    if (env.KRIYA_RUN_RECORD === "on" && agent.session.header?.cwd) record(agent.session.header.cwd, id, "engine", { engine: "video", ...(binding.damaged ? { damaged: true } : { styles: binding.styles.length, notes: binding.notes }) })
  }

  /** The model this session was started with, until it made its first request or the person picked another in the chat */
  const startModel = (agent) => {
    const model = live.get(agent?.session?.id)?.model
    if (!model || agent.session.requestHeader() !== undefined) return undefined
    const pick = lastPick(agent.session)
    return pick?.provider === "kriya" && pick.model === model ? model : undefined
  }

  return {
    live,
    /** agent/request: the first request goes to the chosen model; from then on DSH goes by the session's own log */
    async request({ agent } = {}, next) {
      const config = await next()
      const model = startModel(agent)
      if (!model || !config || config.model === model) return config
      // The effort was for the other model
      const { reasoningEffort: _other, ...rest } = config
      return { ...rest, provider: "kriya", model }
    },
    /** system-prompt/assemble: the prompt of that first request names the model it goes to */
    async assembled(agent, next) {
      const prompt = await next()
      const model = startModel(agent)
      return model && prompt ? { ...prompt, variables: { ...prompt.variables, provider: "kriya", model } } : prompt
    },
    async created({ agent } = {}) {
      const id = agent?.session?.id
      if (typeof id !== "string" || !agent.ctx) return
      let binding
      try {
        binding = rootBinding(id, headerOf(agent), home) ?? (await fromEnv(agent))
        // The person went on from it in a fork: a session of its own, with the same words
        if (binding && !binding.damaged && binding.session !== id && agent.session.header?.origin !== "subagent") binding = inherit(binding, id, home)
      } catch (error) {
        // Asked for by name, so it isn't quietly a coding session
        binding = { session: id, damaged: String(error?.message ?? error).slice(0, 400) }
      }
      if (binding) join(agent, binding)
    },
    /** Content from outside: what the session keeps from now on has to be read before it is confirmed */
    read(id, tool) {
      const state = live.get(id)
      if (state) for (const session of new Set([id, state.owner])) noteToolResult(session, tool, home)
    },
    /** Files of the person's that changed since the last look, once each; the session's page says so too */
    looked(id) {
      const state = live.get(id)
      if (!state) return []
      const changed = changedSince(state.stamp).map((path) => inside(state.folder, path))
      state.stamp = stamp(state.originals())
      if (changed.length) {
        try {
          noteChanged(state.owner, changed, home)
        } catch (error) {
          ctx.logger?.("kriya-video").warn(error)
        }
      }
      return changed
    },
    /** What this session's commands may read and not write. A path on the never-send list stays closed the way it is */
    wall: (id) => {
      const state = live.get(String(id ?? ""))
      if (!state) return []
      const never = readNever()
      return state.originals().filter((path) => !isNever(path, never))
    },
    drop(id) {
      live.get(id)?.leave()
      dropBinding(id, home)
    },
  }
}

/* ───────────────────────── the page ───────────────────────── */

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
const KNOWN = [VideoError, ServersError, SpendError, CampaignError, PlanError]
/** The person's own mistakes and damaged files are said in words; anything else goes to the terminal */
const answer = async (work, log) => {
  try {
    const out = await work()
    return out instanceof Response ? out : reply(out)
  } catch (error) {
    if (error.code === "UNSUPPORTED_PLATFORM") return reply({ code: error.code, error: error.message }, 422)
    if (KNOWN.some((K) => error instanceof K)) return reply({ error: error.message }, 400)
    log(error)
    return reply({ error: "Kriya couldn't do that; see the terminal for details." }, 500)
  }
}

export function videoRoute({ sessions, board = () => [], home, env = process.env, sync = () => syncServers(), status, ping = pingServer, log = () => {}, ledger = () => readLedger(home), platform = `${process.platform}-${process.arch}`, llm = () => undefined, defaults = () => undefined, look: lookFor = findApp }) {
  const mcp = handlers({ home, sync, ...(status && { status }) })
  const asJson = (body) => new Request("http://local/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  const strips = new Map()

  /** A project's footage in short, for its card: known lengths only, read again after ten seconds */
  function strip(project) {
    const had = strips.get(project.id)
    if (had && Date.now() - had.at < 10_000) return had.now ?? { there: true, reading: 1, clips: [] }
    const entry = { at: Date.now(), now: had?.now }
    strips.set(project.id, entry)
    entry.done = look(project.folder, { env, waitMs: 400 })
      .then((f) => {
        if (f.reading) entry.at = 0
        entry.now = { there: true, reading: f.reading, made: f.made.length, count: f.footage.length, clips: f.footage.filter((x) => x.kind !== "image").slice(0, 60).map((x) => ({ kind: x.kind, seconds: x.seconds ?? null })) }
      })
      .catch((error) => log(error))
    return entry.now ?? { there: true, reading: 1, clips: [] }
  }

  async function connectors() {
    const { servers } = await mcp.list()
    const seen = new Map()
    const app = (id) => seen.get(id) ?? seen.set(id, lookFor(id)).get(id)
    const mine = servers.filter((s) => s.scope)
    const bridges = hub(mine, { tools: await readiness({ env }), look: app })
    let titles = new Map()
    try {
      titles = new Map(listBindings(home).map((b) => [b.session, b.title || b.name]))
    } catch (error) {
      if (!(error instanceof VideoError)) throw error
    }
    return {
      damage: serversDamage(home) ?? null,
      // The catalogue's own switch: without it a checked connector is shown, and can't be added
      catalogue: env.KRIYA_MCP_OAUTH === "on",
      servers: mine.map((s) => {
        const bridge = bridgeOf(s, app)
        const spent = spentBy(s, titles, home)
        return { ...s, bridge, state: stateOf(s, s.status, { app: bridges.find((b) => b.id === bridge.id)?.app, spent }), spent, offers: toolsOf(s.id) }
      }),
      // Of the coding connectors only their names, so the person can let Video use one
      coding: servers.filter((s) => !s.scope).map((s) => ({ id: s.id, name: s.name })),
      bridges,
    }
  }

  // What a session can start on: asked again after ten seconds, for a key added meanwhile
  let models
  const modelList = async () => {
    if (!models || Date.now() - models.at > 10_000) models = { at: Date.now(), list: await modelChoices(llm(), env) }
    return models.list
  }

  /** The person's choice for one session, checked here: what the browser sent is only a wish (H4-43 D13) */
  async function chosen(b) {
    const out = {}
    if (b.model != null) {
      const m = (await modelList()).find((x) => x.id === b.model)
      if (!m) throw new VideoError("That model isn't one Kriya offers here right now. Pick another one.")
      out.model = { id: m.id, name: m.name }
    }
    if (b.mode != null) {
      const m = modeChoices(env).find((x) => x.id === b.mode)
      if (!m) throw new VideoError("Kriya doesn't have that way of working here. Pick another one.")
      out.mode = { id: m.id, name: m.label }
    }
    if (b.connectors != null) {
      const there = readServers(home).filter((s) => s.scope && s.enabled).map((s) => s.id)
      if (!Array.isArray(b.connectors) || b.connectors.some((id) => !there.includes(id))) throw new VideoError("One of these connectors isn't in Video any more, or is turned off. Look at your choice again.")
      out.connectors = [...new Set(b.connectors)]
    }
    if (b.limit != null) out.limit = parseLimit(b.limit.calls)
    return out
  }

  async function sessionList() {
    const states = new Map(board().map((c) => [c.session, c]))
    let read
    try {
      read = await ledger()
    } catch (error) {
      log(error)
    }
    return listBindings(home).map(({ text, ...b }) => {
      const live = states.get(b.session)
      const r = read && !b.damaged ? report(read, { range: "all", session: b.session, limit: 1 }) : undefined
      return { ...b, state: live?.state ?? "idle", ...(live?.error && { error: live.error }), ...(r && { use: { requests: r.totals.requests, tokens: compact(tokensOf(r.totals)), cost: amountText(r), models: r.by.model.rows.map((m) => m.name).filter(Boolean) } }) }
    })
  }

  async function page() {
    const all = readAll(home)
    let list = []
    try {
      list = await sessionList()
    } catch (error) {
      if (!(error instanceof VideoError)) throw error
      all.errors.sessions = error.message
    }
    return {
      ...all,
      guides: folders(all.guides),
      projects: all.projects.map((p, i) => ({ ...p, strip: i < 40 ? strip(p) : null })),
      sessions: list,
      connectors: await connectors(),
      tools: await readiness({ env }),
      studio: env.KRIYA_EDIT === "on" ? "ready" : !editSupported(platform) ? "none" : EDIT_DEFAULT_PLATFORMS.includes(platform) ? "off" : "untried",
      // Where only names keep a command off the footage, not the system itself (README, Video)
      unwalled: platform.startsWith("win32") ? "on Windows" : platform.startsWith("linux") ? "in Full access, or without bubblewrap," : "in Full access",
      campaigns: automationsBlocked(env) ? "off" : "on",
      start: { models: await modelList(), first: startsOn(defaults(), await modelList()) ?? null, modes: modeChoices(env), cap: capLine({ home, env }) ?? null },
      words: { groups: GROUPS, categories: CATEGORIES, tiers: TIERS, states: STATES, recipes: RECIPES, homes: HOMES, formats: FORMATS, aspects: ASPECTS, texts: STYLE_TEXTS, lists: STYLE_LISTS, presets: PRESETS, maxStyles: MAX_STYLES },
    }
  }

  async function project(id) {
    const p = one("projects", id, home)
    const found = await look(p.folder, { env })
    // Files a connector made are known by name, with the tool they came from
    const saved = new Map(savedMedia(home).map((m) => [m.path, m.tool]))
    return {
      ...p,
      ...found,
      made: found.made.map((m) => ({ ...m, ...(saved.has(join(p.folder, m.file)) && { tool: saved.get(join(p.folder, m.file)) }) })),
      tools: await readiness({ folder: p.folder, env }),
      jobs: listJobs({ home, root: p.folder }).slice(0, 20).map((j) => ({ id: j.id, running: j.running, line: jobLine(j) })),
    }
  }

  /** Only Video's own connectors are changed from here; a coding one can be shared, and taken back */
  const mine = (id) => {
    const s = readServers(home).find((x) => x.id === String(id ?? ""))
    if (!s?.scope) throw new ServersError("That isn't one of Video's connectors.")
    return s
  }
  const synced = async () => (Promise.resolve(sync()).catch(() => {}), { connectors: await connectors() })

  // The page supplies data only. Neither launch options nor host paths are
  // accepted from the request, and a changed kit invalidates the review.
  function motionJob(project, job) {
    const p = one("projects", project, home)
    if (!job || !Array.isArray(job.fontHashes) || (job.kitHash && job.kitHash !== p.kitHash)) throw new VideoError("Check the component and its current kit.")
    if (p.kitHash) {
      const kit = readKit(p.kitHash, home)
      const fonts = Object.values(kit.fontHashes ?? {})
      if (kit.project !== project || (fonts.length && (!fonts.every(h => job.fontHashes.includes(h)) || !job.fontHashes.every(h => fonts.includes(h)))))
        throw new VideoError("Check this project's kit and fonts.")
    }
    return { ...job, ...(p.kitHash && { kitHash: p.kitHash }) }
  }

  let previewing = false
  const ACTIONS = {
    ...deliveryActions(home),
    "motion.inspect": ({ project, job }) => inspectMotion(motionJob(project, job)),
    "motion.sequence": ({ sequence }) => inspectSequence(sequence),
    "motion.preview": async ({ project, job, reviewed, approval, sample, master, baseline }) => {
      if (reviewed !== true) throw new VideoError("Review the component and its licence first.")
      const input = motionJob(project, job)
      const path = master ? mediaPath(one("projects", project, home).folder, master).path : undefined
      if (previewing) throw new VideoError("A motion preview is already running.")
      previewing = true
      try {
        const result = await previewMotion(input, approval, { sample, master: path, baseline })
        if (one("projects", project, home).kitHash !== input.kitHash) throw new VideoError("Kit changed. Review this component again.")
        return result
      } finally {
        previewing = false
      }
    },
    ...Object.fromEntries(["inspect", "preview", "build", "search", "expand", "cancel", "delete"].map(action => [
      `index.${action}`, ({ project, file, every, cues, authorized, resume, preview, query, handles, adjacent, images, bytes, text }) =>
        videoIndex(one("projects", project, home), { action, file, every, cues, authorized, resume, preview, query, handles, adjacent, images, bytes, text }, home),
    ])),
    ...Object.fromEntries(["import", "search", "approve", "pack", "delete"].map(action => [
      `rights.${action}`, b => videoRights({ ...b, action }, home),
    ])),
    "project.add": (b) => ({ project: addProject({ folder: b.folder, name: b.name, format: b.format ?? null, create: b.create === true }, home) }),
    "project.edit": (b) => ({ project: editProject(b.id, { name: b.name, format: b.format, styles: b.styles }, home) }),
    "project.remove": (b) => (removeProject(b.id, home), {}),
    "style.add": (b) => ({ style: addStyle(b.style, { home }) }),
    "style.edit": (b) => ({ style: editStyle(b.id, b.style, home) }),
    "style.copy": (b) => ({ style: copyStyle(b.id, home) }),
    "note.add": (b) => ({ note: addNote({ text: b.text, project: b.project ?? null }, { home }) }),
    "note.edit": (b) => ({ note: editNote(b.id, { text: b.text }, home) }),
    "item.confirm": (b) => ({ item: confirmItem(b.kind, b.id, { read: b.read === true, home }) }),
    "item.pin": (b) => ({ item: pinItem(b.kind, b.id, b.pinned, home) }),
    "item.forget": (b) => (forgetItem(b.kind, b.id, home), {}),
    // Written down first; the browser then asks DSH for a session with exactly this id
    "session.start": async (b) => {
      const choice = await chosen(b)
      const { session, folder, styles } = await bind({ project: b.project, styles: b.styles, title: b.title, ...choice }, home)
      rememberChoice(b.project, styles[0]?.id, { model: choice.model?.id, mode: choice.mode?.id, connectors: choice.connectors, limit: choice.limit }, home)
      return { session, folder }
    },
    // It never got going: with its record it would stay behind as an empty Video session that DSH hands out again
    "session.drop": (b) => (sessions?.drop(String(b.session)) ?? dropBinding(String(b.session), home), {}),
    "guides.preview": (b) => ({ preview: preview(b.folder) }),
    "guides.add": async (b) => {
      const { left } = addFolder(b.folder, b.seen, home)
      return { left, ...(await synced()) }
    },
    "guides.remove": async (b) => (removeFolder(b.id, home), synced()),
    // From here a connector always asks, whatever was sent: trust is changed afterwards, by its own control
    "connector.add": async (b) => {
      const { preset, bridge } = b
      const given = b.server && typeof b.server === "object" ? b.server : {}
      const server = bridge !== undefined ? serverFor(String(bridge), given, lookFor) : given
      const blank = unfilled(server)
      if (blank) throw new ServersError(`Put your own folder where it says ${/<[^<>]*>/.exec(blank)[0]}, then add it.`)
      const made = addServer(preset !== undefined ? { preset: String(preset), trust: "ask", scope: "video" } : { ...server, trust: "ask", scope: "video" }, home).at(-1)
      return { added: made.id, ...(await synced()) }
    },
    // Opens it if it is down and has it list its tools; none is called (H4-43 D8)
    "connector.test": async (b) => (await ping(mine(b.id).id), { connectors: await connectors() }),
    "connector.update": async (b) => (mine(b.id), await mcp.update(asJson({ id: b.id, enabled: b.enabled, trust: b.trust, limit: b.limit })), { connectors: await connectors() }),
    "connector.key": async (b) => (mine(b.id), await mcp.serverKey(asJson({ id: b.id, name: b.name, value: b.value })), { connectors: await connectors() }),
    "connector.login": async (b) => (mine(b.id), await mcp.login(asJson({ id: b.id })), { connectors: await connectors() }),
    "connector.logout": async (b) => (mine(b.id), await mcp.logout(asJson({ id: b.id })), { connectors: await connectors() }),
    "connector.accept": async (b) => (mine(b.id), await mcp.accept(asJson({ id: b.id })), { connectors: await connectors() }),
    "connector.share": async (b) => {
      // Only a coding one: one of Video's own never gets into a coding session this way
      if (readServers(home).find((s) => s.id === String(b.id))?.scope === "video") throw new ServersError("That one is Video's own.")
      updateServer(String(b.id), { scope: "both" }, home)
      return synced()
    },
    // One that coding sessions use too only leaves Video; one of Video's own is removed with its key
    "connector.remove": async (b) => (mine(b.id).scope === "both" ? updateServer(String(b.id), { scope: null }, home) : await mcp.remove(asJson({ id: b.id })), synced()),
    "campaign.draft": (b) => {
      const p = one("projects", b.project, home)
      if (automationsBlocked(env)) throw new VideoError("Campaigns are off here. Start Kriya Harness with kriya --automations to use them.")
      const { id } = createCampaign({ project: p.folder, title: `${p.name}: ${String(b.goal ?? "").split("\n")[0].slice(0, 60)}`, goal: b.goal, text: campaignText(p, b.goal) }, home)
      noteCampaign(p.id, id, home)
      return { campaign: id }
    },
    "footage.may": (b) => (mayReceive(one("projects", b.project, home).folder, b.name, b.size), {}),
    "tools.look": async (b) => ({ tools: await readiness({ env, fresh: true, ...(b.project && { folder: one("projects", b.project, home).folder }) }) }),
  }

  return {
    page: (request) =>
      answer(async () => {
        if (request.method !== "POST") {
          const id = new URL(request.url, "http://local").searchParams.get("project")
          return id ? project(id) : page()
        }
        if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) throw new VideoError("Send JSON.")
        const body = await request.json().catch(() => null)
        if (!body || typeof body !== "object" || !Object.hasOwn(ACTIONS, String(body.action))) throw new VideoError("Kriya doesn't know that action.")
        return ACTIONS[body.action](body)
      }, log),
    footage: (request) =>
      answer(async () => {
        const q = new URL(request.url, "http://local").searchParams
        const raw = request.headers.get("x-file-size") ?? request.headers.get("content-length")
        const size = raw === null ? undefined : /^\d+$/.test(raw) ? Number(raw) : NaN
        const got = await receive(one("projects", q.get("project"), home).folder, q.get("name"), request.body, { size })
        strips.delete(q.get("project"))
        return got
      }, log),
    media: (request) =>
      answer(async () => {
        const q = new URL(request.url, "http://local").searchParams
        return mediaResponse(mediaPath(one("projects", q.get("project"), home).folder, q.get("file")), request.headers.get("range"))
      }, log),
  }
}

export function apply(ctx) {
  for (const seam of ["on", "tools", "systemPrompt"]) if (!ctx?.[seam]) throw new Error(`kriya-video: the DSH seam ctx.${seam} is missing; Video can't load.`)
  const home = kriyaHome()
  const log = (error) => ctx.logger?.("kriya-video").warn(error)
  const sessions = videoSessions(ctx, { home })
  const board = missionBoard({ home })
  ctx.on("agent/created", async (event) => {
    await sessions.created(event)
    if (sessions.live.has(event?.agent?.session?.id)) board.created(event, (agent, lead) => Boolean(ctx.get("agents")?.isOwnedBy(agent.id, lead)))
  })
  ctx.on("agent/disposed", ({ agent } = {}) => void sessions.live.get(agent?.session?.id)?.leave())
  ctx.on("agent/status", (event) => {
    board.status(event)
    // A command left running in the background may have ended since
    if (String(event?.status) === "idle") sessions.looked(event?.agent?.session?.id)
  })
  ctx.on("agent/request", (payload, next) => sessions.request(payload, next))
  ctx.on("system-prompt/assemble", (_assembly, context, next) => sessions.assembled(context?.agent, next))
  ctx.on("session/event", (session, event) => board.event(session, event))
  ctx.on("user-questions/request", (request, next) => board.question(request?.agent, next), { prepend: true })
  ctx.on("tools/result", (exec) => sessions.read(exec?.agent?.session?.id, exec?.name))
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next()
    const id = exec?.agent?.session?.id
    if (decision?.kind !== "accept" || !sessions.live.has(id) || !(SHELLS.has(exec.name) || String(exec.name).startsWith("mcp__"))) return decision
    const changed = sessions.looked(id)
    if (!changed.length) return decision
    const content = Object.hasOwn(decision, "value") ? [{ type: "text", text: JSON.stringify(decision.value) }] : (decision.content ?? result.content ?? [])
    return { kind: "accept", ...(decision.additionalContexts && { additionalContexts: decision.additionalContexts }), content: [...content, { type: "text", text: `Kriya looked at the person's footage after this: ${changed.slice(0, 5).join(", ")} changed or ${changed.length === 1 ? "is" : "are"} gone. Stop, and tell them now, by name.` }] }
  })
  ctx.inject?.(["sandbox"], ({ sandbox }) => {
    const { confine } = sandbox
    sandbox.confine = async (argv, policy, signal) => wallAround(await confine.call(sandbox, argv, policy, signal), sessions.wall(policy?.sessionId), { writes: true })
  })
  const routes = videoRoute({ sessions, board: () => board.view(), home, log, llm: () => ctx.get("llm"), defaults: () => ctx.get("agentDefaultModel") })
  ctx.inject?.(["connection"], (web) => {
    const at = (path, methods, requestBody, fetch) => web.effect(() => web.connection.fetch.register({ path, methods, requestBody, fetch }))
    at(ROUTES.page, ["GET", "POST"], "buffered", routes.page)
    at(ROUTES.footage, ["POST"], "streaming", routes.footage)
    at(ROUTES.media, ["GET"], "buffered", routes.media)
  })
}
