import { closeNetwork, FULL_ACCESS, NO_FULL_ACCESS, OFFLINE_NOTE, ShellOfflineError } from "../../src/shell-offline.js"

// The network-off shell (switch shell-offline, src/shell-offline.js). Off unless --shell-offline: the row is
// disabled, and nothing here loads. It narrows two DSH services in place, so whoever starts a command
// (the shell tools, code runs, kriya_verify, hooks) gets the same rule.

export const name = "kriya-shell-offline"
export const inject = ["sandbox", "sandboxPolicy", "shell", "systemPrompt", "tools"]

// The tools that start a process; the others keep working in a full-access session
const RUNS_COMMANDS = /^(bash|pwsh|run_code|workflow|terminal_\w+)$/

/** Refuses a call that would run outside the sandbox before the person is asked to approve it */
export const fullAccessGuard = (modeOf) => (exec, next) =>
  RUNS_COMMANDS.test(exec.name) && (exec.arguments?.sandbox_permissions === FULL_ACCESS || modeOf(exec) === FULL_ACCESS) ? { kind: "deny", reason: NO_FULL_ACCESS } : next()

export function apply(ctx) {
  const { sandbox, shell, sandboxPolicy } = ctx
  const { confine } = sandbox
  sandbox.confine = async (...args) => closeNetwork(await confine.apply(sandbox, args))
  // Full access never reaches confine, so it's stopped where the process would start
  const { execute } = shell
  shell.execute = async (spec, ...rest) => {
    if ((spec.sandboxPolicy?.mode ?? FULL_ACCESS) === FULL_ACCESS) throw new ShellOfflineError(NO_FULL_ACCESS)
    return execute.call(shell, spec, ...rest)
  }
  ctx.on("tools/pre-execute", fullAccessGuard((exec) => exec.agent && sandboxPolicy.resolve({ session: exec.agent.session })?.mode), true)
  ctx.systemPrompt.section({ name: "kriya:shell-offline", order: 10242, interpolate: false, text: OFFLINE_NOTE })
}
