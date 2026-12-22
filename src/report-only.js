import { AsyncLocalStorage } from "node:async_hooks"

import { topAgent } from "./auto-safety.js"

// The modes that promise "changes nothing" (Review, Security, Investigate, Design, Learn) used to only hide the
// edit tools: the shell, and every helper the lead starts, could still write (HXR-123d, owner 2026-12-22).
// Here a tool that runs commands or writes files gets DSH's own read-only sandbox for that one call, so the
// system refuses the write, whatever the command says. Other tools (the browser, REA) and the person's own
// hooks keep the session's policy, and nothing is written to the session: the next mode has its rights back.
// kriya_verify isn't narrowed: it runs only the check the person confirmed, never a command of the model's.

const RUNS = /^(bash|pwsh|run_code|terminal_\w+)$/
const WRITES = /^(write|edit|multi_edit|apply_patch|notebook_edit|str_replace_editor)$/

// Said with the first refused write, not in the mode's guidance: that prompt stays 2.6.0's to the byte (HXT-REG-02/03)
export const REPORT_ONLY_NOTE =
  "This mode changes nothing, so Kriya runs the shell read-only, for you and for every helper you start: a command that writes any file fails, caches, builds and temporary files too. To run the project's check use kriya_verify, or a form of it that writes nothing. If a check can't run for that reason, say so; don't look for a way around it."
const REFUSED = /sandbox|EPERM|EROFS|EACCES|not permitted|permission denied|read-only file system|access (?:to the path .{0,300})?is denied/i
export const NO_WIDER = "This mode changes nothing, so its commands never get wider access. Finish the report and propose the change; the person can switch modes to have it made."
export const NO_SANDBOX = "This mode changes nothing, and this computer has no sandbox that could hold a command to that, so it wasn't run. Use the read and search tools, or tell the person what to run."

/**
 * @param {any} ctx the plugin's context
 * @param {(agent: any) => boolean} promised whether the session's lead is in a mode that changes nothing
 */
export function reportOnly(ctx, promised) {
  const narrow = new AsyncLocalStorage()
  const sandboxPolicy = ctx.shell.sandboxMode === undefined ? undefined : ctx.get("sandboxPolicy")
  const held = (exec) => (RUNS.test(exec.name) || WRITES.test(exec.name)) && Boolean(exec.agent) && promised(topAgent(exec.agent, ctx.get("agents")) ?? exec.agent)
  if (sandboxPolicy) {
    // Every tool that confines asks this one method for its mode, at the moment it runs
    const { resolve } = sandboxPolicy
    sandboxPolicy.resolve = function (...args) {
      const policy = resolve.apply(this, args)
      return narrow.getStore() ? { ...policy, mode: "read-only" } : policy
    }
    ctx.effect(() => () => void (sandboxPolicy.resolve = resolve))
  }
  ctx.on(
    "tools/pre-execute",
    (exec, next) => {
      if (!held(exec)) return next()
      if (!sandboxPolicy) return { kind: "deny", reason: NO_SANDBOX }
      return exec.arguments?.sandbox_permissions === undefined ? next() : { kind: "deny", reason: NO_WIDER }
    },
    true,
  )
  const told = new WeakSet()
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next()
    if (decision?.kind !== "accept" || Object.hasOwn(decision, "value") || !held(exec)) return decision
    const source = decision.content ?? result.content ?? []
    if (!source.some((block) => block?.type === "text" && REFUSED.test(block.text))) return decision
    // DSH's own hint offers wider access, which this mode refuses
    const content = source.map((block) => (block?.type === "text" ? { ...block, text: block.text.replace(/\n?\[sandbox: escalation available[^\]]*\]/g, "") } : block))
    if (told.has(exec.agent)) return { ...decision, content }
    told.add(exec.agent)
    return { ...decision, content: [...content, { type: "text", text: REPORT_ONLY_NOTE }] }
  })
  // Also where nothing is held: a tool called from inside a code run has its own answer, not the run's
  ctx.on("tools/execute", (exec, next) => narrow.run(held(exec), next), true)
}
