// Text of Kriya's that changes while a session runs (the plan's state, the router's brief, a digest): as a system
// section, every change rewrites the system message, and the provider's cached prefix is lost for the whole
// conversation after it (39 recorded sessions: 60 such changes, 3.7M of 9.9M uncached input tokens). With
// `context-engine` on it is DSH runtime context instead, the seam its docs name for changing facts: a new snapshot
// is appended after the cached history, and sent again after a compaction. Off: a section, exactly as before.
//
// H4-22 (Harness 4.x): DSH joins all of these into one snapshot and sends the whole again when one byte differs. So
// when one text changes, a long one that didn't goes as one line that points back; the earlier snapshots stay in the
// conversation until a compaction. What the model was sent is known from the snapshots DSH committed to that agent's
// session, not from what was assembled: an assembly can be dropped, and a text counted as sent would then be lost.

// A section override does not cover runtime context. Keep coding facts out
// of every Video agent, including helpers and damaged bindings.
const withoutFacts = new WeakSet()
export function excludePremises(session) {
  withoutFacts.add(session)
  return () => withoutFacts.delete(session)
}
export const premisesAllowed = (session) => !withoutFacts.has(session)

const LONG = 400

/** One line for a text the conversation already has. DSH sends no names, so it is known by how it begins */
const pointer = (text) => `The text that begins "${text.trimStart().slice(0, 80).replace(/\s+/g, " ")}": unchanged; the text under this name in the snapshot before this one still holds, back to the last one that has it in full.`

/** By app (cordis root): every late text registered there */
const registered = new WeakMap()
/** By session: the last snapshot committed, and what the last assembly made. Neither survives the process, so a resumed session starts whole */
const committed = new WeakMap()
const assembled = new WeakMap()
/** By agent: the assembly under way. DSH reads all texts in one go, so it lives no longer than that */
const passes = new WeakMap()

function follow(session, event) {
  const last = committed.get(session)
  // Condensed or cleared away: DSH forgets its own snapshot by the same field
  if ((event?.type === "compaction/end" && !event.data?.error) || (last && event?.sourceEventSeqs?.some((seq) => last.seqs.has(seq)))) {
    committed.delete(session)
    assembled.delete(session)
  }
  if (event?.type !== "user/message" || event.data?.source?.kind !== "runtime-context") return
  const made = assembled.get(session)
  const texts = new Map((event.data.source.sections ?? []).map((s) => [s.name, made?.get(s.name)?.shown === s.text ? made.get(s.name) : { shown: s.text, full: s.text }]))
  // A delta can be empty when a different section changes. DSH leaves
  // empty sections out, but the previously committed references still hold.
  const facts = made?.get("kriya:premises")
  if (facts && !facts.shown) texts.set("kriya:premises", facts)
  committed.set(session, { texts, seqs: new Set(committed.get(session)?.seqs).add(event.seq) })
}

/** What each text says in this assembly, for one agent */
function assemble(entries, context) {
  const now = [...entries.values()].map((e) => ({ name: e.name, full: e.text(context) || "", always: e.always?.(context) || "" }))
  const before = committed.get(context.scope.session)?.texts
  const changed = (t) => t.full !== (before.get(t.name)?.full ?? "")
  const moved = before && now.some(changed)
  const shown = (t) => {
    if (!before) return t.full
    if (!moved) return before.get(t.name)?.shown ?? ""
    if (t.name === "kriya:premises") {
      const old = new Set((before.get(t.name)?.full || "").split("\n"))
      const current = new Set(t.full.split("\n"))
      const delta = [...current].filter(s => s && !old.has(s))
      for (const line of old) {
        const id = /^\[([a-f0-9-]+)\]/.exec(line)?.[1]
        if (id && !current.has(line)) delta.unshift(`Withdraw [${id}]`)
      }
      return delta.join("\n")
    }
    if (changed(t) || t.full.length <= LONG || t.full === t.always) return t.full
    return t.always ? `${t.always}\n\n${pointer(t.full.replace(t.always, ""))}` : pointer(t.full)
  }
  const made = new Map(now.map((t) => [t.name, { full: t.full, shown: shown(t) }]))
  assembled.set(context.scope.session, made)
  return made
}

/**
 * Registers `{ name, order, text }` as runtime context (context-engine on) or as a system section.
 * `always(context)`: the part of the text that goes in full with every snapshot, because DSH's heading says a new one
 * supersedes the earlier ones and a model may read "unchanged" as "gone".
 */
export function lateText(ctx, { always, ...entry }, env = process.env) {
  if (env.KRIYA_CONTEXT_ENGINE !== "on") return void ctx.systemPrompt.section({ interpolate: false, ...entry })
  const app = ctx.root ?? ctx
  if (!registered.has(app)) registered.set(app, new Map())
  const entries = registered.get(app)
  const own = { ...entry, always }
  entries.set(entry.name, own)
  ctx.effect?.(() => () => entries.get(entry.name) === own && entries.delete(entry.name), `kriya: ${entry.name}`)
  // One for each text: it does the same thing twice at worst, and holds when another plugin is reloaded
  ctx.on?.("session/event", follow)
  ctx.systemPrompt.context({
    interpolate: false,
    ...entry,
    text: (context) => {
      const { scope } = context ?? {}
      if (!scope?.session) return entry.text(context)
      let pass = passes.get(scope)
      // A text asked for a second time begins the next assembly
      if (!pass || pass.made !== assembled.get(scope.session) || pass.asked.has(entry.name)) {
        pass = { asked: new Set(), made: assemble(entries, context) }
        passes.set(scope, pass)
        queueMicrotask(() => passes.get(scope) === pass && passes.delete(scope))
      }
      pass.asked.add(entry.name)
      return pass.made.get(entry.name).shown
    },
  })
}

/** Counts the compactions that worked (a failed one leaves the prefix as it was): text in the system message may change then, the prefix is new anyway */
export function compactions(ctx) {
  const seen = new WeakMap()
  ctx.on("session/event", (session, event) => {
    if (event?.type === "compaction/end" && !event.data?.error) seen.set(session, (seen.get(session) ?? 0) + 1)
  })
  return (session) => (session && seen.get(session)) || 0
}
