import { packageGuard } from "../../src/new-package.js"
import { projectRoot } from "../../src/skill-switches.js"
import { toolchain, toolchainText } from "../../src/toolchain.js"
import { cameAlong } from "../../src/transitive.js"

// Environment discovery for the agent (switch toolchain, src/toolchain.js). Off unless --toolchain: the row is
// disabled, and nothing here loads. One look per project and session of the app, before an agent's first request
// (DSH awaits agent/created), so the text is fixed from the first message and the provider's cached prefix holds.
// The new-package check (src/new-package.js) is here too: which packages come in is part of knowing the toolchain.

export const name = "kriya-toolchain"
export const inject = ["systemPrompt", "tools"]

export function apply(ctx, { look = toolchain, waitMs = 4000 } = {}) {
  const texts = new Map()
  const looks = new Map()
  const rootOf = (agent) => agent?.session?.header?.cwd && projectRoot(agent.session.header.cwd)
  ctx.on("agent/created", async ({ agent } = {}) => {
    const root = rootOf(agent)
    if (!root || texts.has(root)) return
    // A look that fails or hangs leaves the agent as it is without this plugin
    if (!looks.has(root)) looks.set(root, Promise.resolve(look(root)).then(toolchainText).catch(() => ""))
    let timer
    const late = new Promise((done) => (timer = setTimeout(done, waitMs, "")))
    const text = await Promise.race([looks.get(root), late])
    clearTimeout(timer)
    // First answer wins, a late one included: the system message must not change once a request has used it
    if (!texts.has(root)) texts.set(root, text)
  })
  // Before the agent's shell adds a package: what the registry says about it (H4-08)
  // and what comes in with it (F4-07)
  const guard = packageGuard({ approval: () => ctx.get("approval"), agents: () => ctx.get("agents"), preset: (agent) => ctx.get("permissionPresets")?.current(agent.session), cwdOf: (agent) => agent?.session?.header?.cwd, came: cameAlong })
  ctx.on("tools/pre-execute", guard)
  ctx.on("tools/post-execute", guard.results)
  ctx.systemPrompt.section({ name: "kriya:toolchain", order: 10243, interpolate: false, text: ({ scope } = {}) => texts.get(rootOf(scope)) ?? "" })
}
