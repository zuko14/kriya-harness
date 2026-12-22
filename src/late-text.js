// Text of Kriya's that changes while a session runs (the plan's state, the router's brief, a digest): as a system
// section, every change rewrites the system message, and the provider's cached prefix is lost for the whole
// conversation after it (39 recorded sessions: 60 such changes, 3.7M of 9.9M uncached input tokens). With
// `context-engine` on it is DSH runtime context instead, the seam its docs name for changing facts: a new snapshot
// is appended after the cached history, and sent again after a compaction. Off: a section, exactly as before.

/** Registers `{ name, order, text }` as runtime context (context-engine on) or as a system section */
export function lateText(ctx, entry, env = process.env) {
  ctx.systemPrompt[env.KRIYA_CONTEXT_ENGINE === "on" ? "context" : "section"]({ interpolate: false, ...entry })
}

/** Counts the compactions that worked (a failed one leaves the prefix as it was): text in the system message may change then, the prefix is new anyway */
export function compactions(ctx) {
  const seen = new WeakMap()
  ctx.on("session/event", (session, event) => {
    if (event?.type === "compaction/end" && !event.data?.error) seen.set(session, (seen.get(session) ?? 0) + 1)
  })
  return (session) => (session && seen.get(session)) || 0
}
