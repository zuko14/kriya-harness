import { lateText, premisesAllowed } from "../../src/late-text.js"
import { projectsOf } from "../mission/index.js"
import { PROMPT_CHARS, alwaysMemory, confirmAll, confirmMemory, editMemory, forgetMemory, listMemory, memorySection, memoryState, MemoryError, promptNotes } from "../../src/memory-local.js"
import { mergedOn } from "../../src/modes.js"
import { labelRecall, RECALL_GUIDANCE, RECALL_TOOLS } from "../../src/recall.js"
import { confirmRule, dismissRule, listRules, proposeFromProgress, reviewRules, RulesError } from "../../src/rules.js"
import { record } from "../../src/runrecord.js"
import { addOffer, approveDraft, discardDraft, DraftError, draftFromProgress, dropOffer, listDrafts, noteDelivered, pendingOffers, saveDraft } from "../../src/skill-drafts.js"
import { projectRoot } from "../../src/skill-switches.js"
import { readProgress, verdict } from "../../src/verify.js"
import { workOf } from "../../src/work.js"

// Memory and learning, node half (Harness 3.0 HX13; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// LEARNING_AND_MEMORY.md). Each part behind its own switch:
// - local-memory (Standalone): the confirmed notes as one "Memory" section, fixed for the session;
// - recall: the label on DSH's session-search results and the whole-words guidance;
// - rules2: at a lead's turn end, the ledger's verified fixes proposed as rules;
// - skill-drafts: verified runs with ≥ 3 plan steps offered as SKILL.md drafts, and the ≥ 3-runs pattern.
// The Memory page's route takes only the person's clicks (confirm, forget, approve); no agent tool
// reaches any of it. Engines record engine/skip events in the run record (silent-failure guard).

export const name = "kriya-memory"
export const inject = ["tools", "systemPrompt"]
export const ROUTE = "/api/kriya.memory"
const MAX_ELIGIBLE = 30

const on = (env, k) => env[k] === "on"

/** The route the Memory page calls */
export function memoryRoute({ projects = () => [], eligible = new Map(), env = process.env } = {}) {
  return async (request) => {
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    const dirOf = (id) => {
      const p = projects().find((x) => x.id === id)
      if (!p?.directory) throw new MemoryError("Pick a project.")
      return p.directory
    }
    try {
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new MemoryError("Send a JSON object.")
        const a = body.action
        if (a === "draft-approve") return reply({ skill: approveDraft(String(body.name), { text: body.text }) })
        if (a === "draft-discard") return (discardDraft(String(body.name)), reply({ ok: true }))
        if (a === "offer-dismiss") return (dropOffer(String(body.pattern)), reply({ ok: true }))
        if (a === "draft") {
          const run = eligible.get(String(body.session))
          if (!run) throw new DraftError("That run isn't available to save any more.")
          const file = saveDraft(String(body.name), draftFromProgress(readProgress(run.root, run.session), { name: String(body.name), mode: run.mode }))
          return reply({ draft: file })
        }
        const dir = dirOf(String(body.project ?? ""))
        if (a === "confirm") return reply({ confirmed: confirmMemory(dir, body.n, { untrusted: body.untrusted === true, premise: body.premise, approvedFiles: body.approvedFiles }).id })
        // Only the notes the person was looking at: one saved since then waits for its own review
        if (a === "confirm-all") return reply({ confirmed: confirmAll(dir, undefined, Array.isArray(body.ids) ? body.ids.map(String) : []).length })
        if (a === "edit") return reply({ edited: editMemory(dir, body.n, body.text).id })
        if (a === "always") return reply({ always: alwaysMemory(dir, body.n, body.always === true).id })
        if (a === "forget") return reply({ forgot: forgetMemory(dir, body.n).id })
        // By its words when the page sends them: a number moves when another proposal is settled meanwhile
        const ruleAt = () => {
          if (typeof body.rule !== "string") return body.n
          const at = listRules(dir).proposed.indexOf(body.rule)
          if (at === -1) throw new RulesError("That rule isn't waiting any more.")
          return at + 1
        }
        if (a === "rule-confirm") return reply({ rule: confirmRule(dir, ruleAt(), body.text, undefined, body.scope === "personal" ? "personal" : "project") })
        if (a === "rule-dismiss") return reply({ rule: dismissRule(dir, ruleAt()) })
        return reply({ error: "Unknown action." }, 400)
      }
      const url = new URL(request.url)
      const list = projects()
      const id = url.searchParams.get("project") ?? list[0]?.id
      const dir = list.find((p) => p.id === id)?.directory
      const notes = dir ? listMemory(dir) : []
      const sent = dir ? promptNotes(dir) : []
      const state = dir ? memoryState(dir) : { stale: [], conflicts: [] }
      return reply({
        switches: { localMemory: on(env, "KRIYA_LOCAL_MEMORY"), standalone: on(env, "KRIYA_STANDALONE"), recall: on(env, "KRIYA_RECALL"), rules2: on(env, "KRIYA_RULES2"), skillDrafts: mergedOn("KRIYA_SKILL_DRAFTS", env) },
        projects: list.map(({ directory, ...p }) => p),
        project: dir ? id : null,
        notes: notes.map(({ session, about, ...n }) => n),
        // What a new session here reads before its first message ranks them (Standalone; signed in, Kriya's memory is used instead)
        prompt: { ids: sent.map((n) => n.id), text: dir ? memorySection(dir) : "", sent: sent.length, of: notes.filter((n) => n.confirmed).length },
        // H4-27: about things that are gone, and pairs that can't both hold; only the person settles either
        stale: state.stale.map(({ id, gone }) => ({ id, gone })),
        conflicts: state.conflicts,
        review: state.review,
        rules: dir ? { ...listRules(dir), review: reviewRules(dir) } : { proposed: [], confirmed: [], review: [] },
        drafts: listDrafts(),
        offers: pendingOffers(),
        eligible: [...eligible.values()].map(({ root, ...r }) => r).reverse(),
      })
    } catch (error) {
      if (error instanceof MemoryError || error instanceof RulesError || error instanceof DraftError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      process.stderr.write(`kriya memory: ${error.message}\n`)
      return reply({ error: "Memory couldn't do that; see the terminal." }, 500)
    }
  }
}

export function apply(ctx, env = process.env) {
  for (const seam of ["on", "systemPrompt", "tools"]) if (!ctx?.[seam]) throw new Error(`kriya-memory: the DSH seam ctx.${seam} is missing; memory and learning can't load.`)
  const rec = env.KRIYA_RUN_RECORD === "on"
  const localMemory = on(env, "KRIYA_LOCAL_MEMORY")
  const standalone = on(env, "KRIYA_STANDALONE")
  const cwdOf = (agent) => agent?.session?.header?.cwd
  const seen = new Set()
  ctx.on("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    const cwd = cwdOf(agent)
    if (!rec || !id || !cwd || seen.has(id)) return
    seen.add(id)
    if (seen.size > 500) seen.delete(seen.keys().next().value)
    if (localMemory) record(cwd, id, standalone ? "engine" : "skip", { engine: "local-memory", ...(!standalone && { reason: "signed in: Kriya's memory is used (local memory is Standalone only)" }) })
    if (on(env, "KRIYA_RECALL")) {
      // The agent's own view: a tool hidden from it isn't "in this profile" for it
      const has = ctx.tools.schemas(agent).some((s) => RECALL_TOOLS.includes(s.name))
      record(cwd, id, has ? "engine" : "skip", { engine: "recall", ...(!has && { reason: "DSH's session-search tools aren't in this profile" }) })
    }
    if (on(env, "KRIYA_RULES2")) record(cwd, id, "engine", { engine: "rules2" })
    if (mergedOn("KRIYA_SKILL_DRAFTS", env)) record(cwd, id, "engine", { engine: "skill-drafts" })
  })
  // The Memory section: confirmed notes only, read once per session so the prefix stays cached
  if (localMemory && standalone) {
    const fixed = new Map()
    // The first message of the person's in each session ranks its notes, once (H4-27)
    const asked = new Map()
    const wordsOf = (message) => (message?.source?.kind === "user" ? (Array.isArray(message.content) ? message.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n").trim() : "")
    ctx.on("agent/inbox/inserted", ({ agent, message }) => {
      const id = agent?.session?.id
      const text = wordsOf(message)
      if (!id || !text || asked.has(id)) return
      asked.set(id, firstOf(agent.session) || text)
      if (asked.size > 500) asked.delete(asked.keys().next().value)
    })
    const firstOf = (session) => (session?.snapshotEvents?.() ?? []).filter((e) => e?.type === "user/message").map((e) => wordsOf(e.data)).find(Boolean)
    ctx.systemPrompt.section({
      name: "kriya:memory",
      order: 10239,
      interpolate: false,
      text: ({ scope }) => {
        const id = scope?.session?.id
        const cwd = scope?.session?.header?.cwd
        if (!id || !cwd) return ""
        const previous = fixed.get(id)
        // A person may bind an existing note after we cached its prose.
        const had = previous && !listMemory(cwd).some(e => e.premise && previous.ids.has(e.id)) ? previous : undefined
        // Put together before anyone said anything, it is ranked by the first message; from then on it stays
        const message = had?.ranked ? undefined : (asked.get(id) ?? firstOf(scope.session))
        const section = had && !message ? had : {
          text: memorySection(cwd, undefined, { message, legacyOnly: true }),
          ids: new Set(listMemory(cwd).filter(e => !e.premise).map(e => e.id)),
          ranked: Boolean(message),
        }
        // Least recently used first out past 500 sessions: a live session keeps its section (and its cached prefix)
        fixed.delete(id)
        fixed.set(id, section)
        if (fixed.size > 500) fixed.delete(fixed.keys().next().value)
        return section.text
      },
    })
    lateText(ctx, {
      name: "kriya:premises", order: 10265,
      text: ({ scope }) => {
        const cwd = scope?.session?.header?.cwd
        if (!cwd || !premisesAllowed(scope.session)) return ""
        const id = scope.session.id
        let room = PROMPT_CHARS - (fixed.get(id)?.text.length ?? memorySection(cwd, undefined, { legacyOnly: true }).length)
        return promptNotes(cwd, undefined, { message: asked.get(id) }).filter(e => e.premise && (room -= e.content.length + 1) >= 0).map(e => e.content).join("\n")
      },
    }, env)
  }
  if (on(env, "KRIYA_RECALL")) {
    ctx.on("tools/post-execute", labelRecall)
    ctx.systemPrompt.section({ name: "kriya:recall", order: 10241, interpolate: false, text: ({ scope }) => (scope && ctx.tools.schemas(scope).some((s) => s.name === "session_search") ? RECALL_GUIDANCE : "") })
  }
  // Learning at a lead's turn end, from its ledger (code only; proposals wait for the person)
  const eligible = new Map()
  const learning = on(env, "KRIYA_RULES2") || mergedOn("KRIYA_SKILL_DRAFTS", env)
  if (learning)
    ctx.on("agent/status", (event) => {
      const agent = event?.agent
      const cwd = cwdOf(agent)
      if (String(event?.status) !== "idle" || !cwd || !agent?.id) return
      try {
        const root = projectRoot(cwd)
        const progress = readProgress(root, String(agent.id))
        if (!progress.runs.length) return
        if (on(env, "KRIYA_RULES2")) for (const made of proposeFromProgress(root, progress)) rec && record(cwd, agent.session.id, "learn", { kind: "rule-proposed", chars: made.text.length })
        if (mergedOn("KRIYA_SKILL_DRAFTS", env) && verdict(progress).status === "verified") {
          const mode = workOf(agent) ?? null
          if ((progress.plan?.steps.length ?? 0) >= 3) {
            eligible.set(String(agent.id), { session: String(agent.id), root, mode, goal: String(progress.plan.goal).slice(0, 160), steps: progress.plan.steps.length, at: Date.now() })
            while (eligible.size > MAX_ELIGIBLE) eligible.delete(eligible.keys().next().value)
          }
          const paths = [...new Set([...(progress.plan?.steps ?? []).flatMap((s) => s.paths ?? []), ...progress.runs.flatMap((r) => r.touched ?? [])])]
          const offer = noteDelivered({ mode, paths, session: String(agent.id) })
          if (offer) addOffer(offer)
        }
      } catch {
        // Learning never stops a session
      }
    })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: memoryRoute({ projects: () => projectsOf(ctx.get("workspaceRegistry")), eligible, env }) })))
}
