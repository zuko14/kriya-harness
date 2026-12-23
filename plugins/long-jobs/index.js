import { jobLine, jobLog, KeptJobError, listJobs, stopJob } from "../../src/kept-jobs.js"
import { DETACHED, detaches, GUIDANCE, LAUNCHED, launches, logKeeper, postExecute, tally } from "../../src/long-jobs.js"

// Long commands (switch long-jobs, src/long-jobs.js). Off unless --long-jobs: the row is disabled, and nothing here
// loads. It starts nothing itself: it follows DSH's own job registry, sums a shell job's output up when the agent
// reads it, and refuses a command that would leave a process DSH can't end or start one outside its sandbox.
// /jobs shows, reads and stops the jobs the person keeps running after a session (src/kept-jobs.js); typed by them only.

export const name = "kriya-long-jobs"
export const inject = ["jobs", "tools", "systemPrompt"]

const SHELL = new Set(["bash", "pwsh"])

/** /jobs [logs <id> | stop <id>], from any session; its answer never enters the model's history */
export async function jobsCommand(input = "") {
  const [action, id, more] = input.trim().split(/\s+/)
  try {
    if (action === "logs" && id && !more) return { kind: "success", text: jobLog(id) }
    if (action === "stop" && id && !more) return { kind: "success", text: jobLine(await stopJob(id)) }
    if (action) return { kind: "error", text: 'Type /jobs, /jobs logs <id> or /jobs stop <id>. A new one starts in your terminal: kriya jobs start --max 6h "<command>".' }
    return { kind: "success", text: listJobs().map((j) => jobLine(j)).join("\n") || "No job is kept running." }
  } catch (error) {
    if (error instanceof KeptJobError) return { kind: "error", text: error.message }
    throw error
  }
}

export function apply(ctx, _config, env = process.env) {
  // KriyaBench's tool-minimal arm has no job tools to speak of
  if (env.KRIYA_MINIMAL === "on") return
  const { jobs } = ctx
  const live = new Map()
  const keeper = logKeeper()
  // Read without consuming: the agent's own cursor and its completion notice are untouched
  const pump = (id) => {
    const entry = live.get(id)
    if (!entry) return
    const { chunks, next, lossy } = jobs.readAt(id, entry.from, entry.owner)
    for (const [i, chunk] of chunks.entries()) if (chunk.channel !== "log") entry.tally.push(chunk.text, { channel: chunk.channel, lossy: (lossy && i === 0) || chunk.gapBefore === true })
    entry.from = next
  }
  ctx.effect(
    () =>
      jobs.events.subscribe({ owners: "all" }, (event) => {
        if (event.type === "registered") {
          if (SHELL.has(event.job.kind)) live.set(event.job.id, { from: 0, owner: event.job.owner, tally: tally() })
        } else if (event.type === "output") pump(event.id)
        else if (event.type === "removed") live.delete(event.job.id)
      }),
    "kriya-long-jobs: follow"
  )
  ctx.effect(() => () => keeper.dispose(), "kriya-long-jobs: logs")
  const view = (id) => {
    const entry = live.get(id)
    return entry && jobs.get(id, entry.owner)
  }
  ctx.on(
    "tools/post-execute",
    postExecute({
      tallyOf: (id) => (pump(id), live.get(id)?.tally),
      keep: keeper.keep,
      jobOf: view,
      spillsOf: (id) => view(id)?.output?.spillPaths ?? [],
    })
  )
  const sandboxed = (exec) => !["danger-full-access", undefined].includes(ctx.get?.("sandboxPolicy")?.resolve({ session: exec.agent?.session })?.mode)
  ctx.on("tools/pre-execute", (exec, next) => {
    if (exec.name !== "bash") return next()
    if (detaches(exec.arguments?.command)) return { kind: "deny", reason: DETACHED }
    return launches(exec.arguments?.command) && sandboxed(exec) ? { kind: "deny", reason: LAUNCHED } : next()
  })
  ctx.inject?.(["commands"], (ui) => ui.commands.register({ name: "jobs", description: "The jobs you keep running after a session: list, logs <id>, stop <id>", input: { hint: "[logs <id> | stop <id>]" }, handler: ({ rawInput }) => jobsCommand(rawInput) }))
  ctx.systemPrompt.section({ name: "kriya:long-jobs", order: 10244, interpolate: false, text: ({ scope } = {}) => (scope && ctx.tools.schemas(scope).some((t) => t.name === "job_output") ? GUIDANCE : "") })
}
