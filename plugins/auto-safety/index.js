import { askRun, autoSafetyGuard, judge, personWords, topAgent } from "../../src/auto-safety.js"
import { record } from "../../src/runrecord.js"

// Auto's safety check (switch auto-safety, src/auto-safety.js). Off unless --auto-safety: the row is disabled,
// and nothing here loads. Registered first, so every other guard's refusal stands before this one looks.

export const name = "kriya-auto-safety"
export const inject = ["tools", "agents", "permissionPresets"]

/** The preset `--mode auto` and the Web UI's Auto both set (src/modes.js) */
const AUTO = "folder-auto"

export function apply(ctx, _config, env = process.env) {
  const cwdOf = (agent) => agent.session?.header?.cwd
  ctx.on(
    "tools/pre-execute",
    autoSafetyGuard({
      isAuto: (agent) => ctx.permissionPresets.current(agent.session) === AUTO,
      cwdOf,
      policyOf: agent => [ctx.permissionPresets.current(agent.session), ctx.get("sandboxPolicy")?.resolve?.({ session: agent.session })],
      words: (agent) => personWords(agent, ctx.agents, env),
      judge: (exec, about) => judge(ctx.get("llm"), exec.agent, about, exec.signal),
      // DSH takes a question only from the session the person is in, never from a helper
      ask: (exec, about) => askRun(ctx.get("userQuestions"), { agent: topAgent(exec.agent, ctx.agents), signal: exec.signal }, about),
      // What was decided and by whom, never the call itself
      note: (exec, fields) => env.KRIYA_RUN_RECORD === "on" && cwdOf(exec.agent) && record(cwdOf(exec.agent), exec.agent.session.id, "engine", { engine: "auto-safety", ...fields }),
    }),
    true,
  )
}
