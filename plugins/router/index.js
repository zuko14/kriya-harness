import { brief,
  INLINE_SKILLS,
  inlineSkills,
  MAX_INLINE_BODY,
  pickSkills,
} from "../../src/intent.js"
import { lateText } from "../../src/late-text.js"
import { leanAgent } from "../../src/lean.js"
import { workOf } from "../../src/work.js"
import { noteInlined } from "../../src/usage.js"

// The intent router (Kriya-Tavi docs/kriya-harness/INTENT_ROUTER_AND_LONG_HORIZON.md):
// for the person's latest message, a short brief naming the skills of the
// live catalog likely to help and the tools to start with (src/intent.js),
// in a late system-prompt section, so DSH's cached prefix stays the same.
// It hides no skill or tool and adds none (KriyaBench showed hiding tools
// cost this model passes): a hint the model may ignore. The skill catalog is
// read in the background (it's asynchronous; the prompt section isn't), on
// start and on each message, so the brief uses the newest copy it has.
// The best one or two picks, when small, ride along whole (src/intent.js
// inlineSkills): a model told to load skills often didn't.
// Always on since 4.0 (src/modes.js RETIRED); KRIYA_ROUTER=off still turns it off until 5.0.

export const name = "kriya-router"
export const inject = ["systemPrompt", "skills", "tools"]

const textOf = (message) =>
  (Array.isArray(message?.content) ? message.content : [])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim()

/**
 * The router's state, apart from DSH so tests drive it directly.
 * @param {{ listSkills: (agent?: any) => Promise<any[]>, toolNames: (agent?: any) => Iterable<string>, getSkill?: (name: string, agent?: any) => Promise<{ name: string, content: string } | undefined>, modeOf?: (agent?: any) => string | undefined }} host
 */
export function router(host) {
  // The agent's work mode for this message (src/work.js, set on the same inbox event), when modes are on
  const modeOf = (agent) => {
    try {
      return host.modeOf?.(agent)
    } catch {
      return undefined
    }
  }
  const requests = new WeakMap()
  const catalogs = new WeakMap()
  // agent → { request, bodies }: the inlined picks for that request only
  const loaded = new WeakMap()
  const load = async (agent, request) => {
    if (!host.getSkill) return
    const catalog = catalogs.get(agent) ?? shared
    const names = pickSkills(request, catalog, undefined, modeOf(agent)).slice(0, INLINE_SKILLS + 1)
    // A lean agent's window is small: its best skill only
    const most = leanAgent(agent) ? 1 : INLINE_SKILLS
    const bodies = []
    for (const name of names) {
      if (bodies.length >= most) break
      try {
        const skill = await host.getSkill(name, agent)
        if (
          typeof skill?.content === "string" &&
          skill.content.trim() &&
          skill.content.length <= MAX_INLINE_BODY
        )
          bodies.push({ name, content: skill.content })
      } catch {
        // Named only, as before
      }
    }
    // A newer message won the race: its own load sets the bodies
    if (requests.get(agent) === request) {
      loaded.set(agent, { request, bodies })
      for (const b of bodies)
        if (agent?.id !== undefined) noteInlined(agent.id, b.name)
    }
  }
  let shared = []
  const refresh = async (agent) => {
    try {
      const list = await host.listSkills(agent)
      if (agent) catalogs.set(agent, list)
      else shared = list
    } catch {
      // The last catalog stays
    }
  }
  return {
    refresh,
    /** agent/inbox/inserted: the person's newest message for that agent */
    onMessage({ agent, message }) {
      if (message?.source?.kind !== "user") return undefined
      const text = textOf(message)
      if (!text) return undefined
      requests.set(agent, text)
      return refresh(agent).then(() => load(agent, text))
    },
    /** The section's text for one agent: "" before any message */
    text(agent) {
      const request = agent && requests.get(agent)
      if (!request) return ""
      let tools = []
      try {
        tools = [...host.toolNames(agent)]
      } catch {
        // No tool list: skills only
      }
      const own = loaded.get(agent)
      const bodies = own?.request === request ? own.bodies : []
      const text = brief(request, catalogs.get(agent) ?? shared, tools,
        bodies.map((b) => b.name),
        modeOf(agent),
      )
      return text && `${text}${inlineSkills(bodies)}`
    },
  }
}

// The session's folder (one Web UI holds sessions in several, HXF-01); the launch folder only with no session
const cwdOf = (agent) => agent?.session?.header?.cwd ?? process.cwd()

export async function apply(ctx) {
  const r = router({
    // The session's folder selects workspace skills (project and .agents ones)
    listSkills: (agent) => ctx.skills.list({ cwd: cwdOf(agent), ...(agent && { scope: agent }) }),
    toolNames: (agent) => ctx.tools.schemas(agent).map((s) => s.name),
    modeOf: workOf,
    getSkill: (name, agent) =>
      ctx.skills.get(name, {
        cwd: cwdOf(agent),
        ...(agent && { scope: agent }),
      }),
  })
  ctx.on("agent/inbox/inserted", (event) => {
    r.onMessage(event)
  })
  lateText(ctx, {
    name: "kriya:router",
    // After DSH's suffix and the loop state, before the anchor
    order: 10260,
    text: ({ scope }) => r.text(scope),
  })
  // The first catalog is read before the plugin is up, so a headless run's
  // first request already has it (about 0.1 s); never more than 3 s
  await Promise.race([r.refresh(), new Promise((done) => setTimeout(done, 3000).unref?.())])
}
