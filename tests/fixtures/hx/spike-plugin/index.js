import { appendFileSync } from "node:fs"

import { defineTool } from "@deepseek-ai/dsh-tools"

import { sideEngine } from "../../../../plugins/side/index.js"

// Test-only plugin for the Harness 3.0 HX0 spikes (Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/IMPLEMENTATION_PLAN.md HX0). Loaded only by
// tests/fixtures/hx/spike.js through a throwaway Kriya home's cordis.patch.yml
// (DSH's documented home patch layer); never in bundle/cordis.patch.yml. Each
// spike is picked by HX_SPIKE and writes what it saw as JSON lines to
// HX_SPIKE_OUT. It probes DSH seams only; it changes nothing outside the run.

export const name = "kriya-hx-spike"
export const inject = ["tools", "commands"]

const note = (entry) => process.env.HX_SPIKE_OUT && appendFileSync(process.env.HX_SPIKE_OUT, `${JSON.stringify(entry)}\n`)
const text = (blocks) => (Array.isArray(blocks) ? blocks.filter((b) => b?.type === "text").map((b) => b.text).join("") : String(blocks ?? ""))
const OBJECT = { schema: { type: "object", additionalProperties: true, properties: {} }, render: (_a, v) => [{ type: "text", text: String(v.text) }] }
const message = (error) => String(error?.message ?? error)

export function apply(ctx) {
  const spike = process.env.HX_SPIKE
  // Children of these parents get every tool masked before their first request (the loop's mask pattern)
  const masked = new Set()
  ctx.on("agent/created", ({ agent }) => {
    for (const parent of masked)
      if (ctx.get("agents")?.isOwnedBy(agent.id, parent)) {
        agent.ctx.tools.restrict({ deny: ctx.tools.schemas().map((s) => s.name) })
        note({ event: "masked-child", child: String(agent.id) })
      }
  })

  const start = async (exec, provider, prompt, agentOptions) => {
    const subagents = ctx.get("subagents")
    if (!subagents) throw new Error("no subagents service")
    masked.add(exec.agent)
    let activation
    try {
      activation = await subagents.startActivation({
        provider,
        label: "Side",
        request: { prompt: [{ type: "text", text: prompt }], parent: exec.agent, signal: exec.signal, maxDepth: 1, ...(agentOptions && { agentOptions }) },
        signal: exec.signal,
        delivery: "caller",
      })
    } finally {
      masked.delete(exec.agent)
    }
    const result = await activation.result
    return { childId: String(activation.childId), output: text(result?.output) }
  }

  // H4-28: what the person answers to a question card, or no card at all
  if (spike === "answer")
    ctx.on("user-questions/request", async (request) => {
      const [q] = request.questions
      note({ event: "question", id: q.id, question: q.question, detail: q.detail })
      return { answers: [{ id: q.id, selected: [process.env.HX_SPIKE_ANSWER] }] }
    })

  // HXS-1: a fork child started while the parent's turn is in flight
  if (spike === "fork")
    ctx.tools.register(
      defineTool({
        name: "hx_side",
        description: "Spike: ask a side question.",
        parameters: {},
        output: OBJECT,
        execute: async (_args, exec) => {
          if (process.env.HX_SPIKE_NOFORK === "1") return { text: "ok" }
          try {
            note({ event: "fork", ...(await start(exec, "fork", "HXSIDE: what is 2+2?")), parent: String(exec.agent.id), session: String(exec.agent.session?.header?.id ?? "") })
            // dsh-session-projection-cache writes behind asynchronously; flush explicitly so HXS-1 (c) never races exit
            const cache = ctx.get("sessionProjectionCache")
            if (cache && exec.agent.session) await cache.write(exec.agent.session)
          } catch (error) {
            note({ event: "fork-error", error: message(error) })
          }
          // Constant, so the parent's next request is the same with and without the fork
          return { text: "ok" }
        },
      }),
    )

  // HX6: the real side engine (plugins/side) asked from inside the parent's turn
  if (spike === "side") {
    const engine = sideEngine(ctx)
    ctx.tools.register(
      defineTool({
        name: "hx_side",
        description: "Spike: ask a side question.",
        parameters: {},
        output: OBJECT,
        execute: async (_args, exec) => {
          if (process.env.HX_SPIKE_NOFORK === "1") return { text: "ok" }
          try {
            const answer = await engine.ask({ agent: exec.agent, question: process.env.HX_SIDE_Q ?? "HXSIDE: what is 2+2?", read: process.env.HX_SIDE_READ === "1" })
            note({ event: "side", ...answer, session: String(exec.agent.session?.id ?? "") })
          } catch (error) {
            note({ event: "side-error", error: message(error) })
          }
          return { text: "ok" }
        },
      }),
    )
  }

  // HXS-5: can agent/request add a header; does a child's agentOptions.model reach the wire
  if (spike === "tag") {
    ctx.on("agent/request", async ({ agent }, next) => {
      const config = await next()
      return { ...config, headers: { "x-kriya-role": "side" }, kriyaRole: "side", ...(agent && {}) }
    })
    ctx.tools.register(
      defineTool({
        name: "hx_spawn",
        description: "Spike: start a child on another tier.",
        parameters: {},
        output: OBJECT,
        execute: async (_args, exec) => {
          try {
            note({ event: "spawn", ...(await start(exec, "spawn", "HXCHILD: say hi", { model: process.env.HX_CHILD_MODEL ?? "balanced" })) })
          } catch (error) {
            note({ event: "spawn-error", error: message(error) })
          }
          return { text: "ok" }
        },
      }),
    )
  }

  // HXS-6: a tool made callable in the middle of a session
  if (spike === "late")
    ctx.tools.register(
      defineTool({
        name: "hx_enable",
        description: "Spike: make one more tool callable.",
        parameters: {},
        output: OBJECT,
        execute: async () => {
          try {
            ctx.tools.register(
              defineTool({
                name: "hx_late",
                description: "Spike: the tool registered mid-session.",
                parameters: {},
                output: OBJECT,
                execute: async () => ({ text: "late tool ran" }),
              }),
            )
            note({ event: "registered" })
          } catch (error) {
            note({ event: "register-error", error: message(error) })
          }
          return { text: "ok" }
        },
      }),
    )

  // HXS-10: the command registry
  if (spike === "commands") {
    const tries = []
    const attempt = (label, fn) => {
      try {
        fn()
        tries.push({ label, ok: true })
      } catch (error) {
        tries.push({ label, ok: false, error: message(error) })
      }
    }
    const def = (name, said = name) => ({ name, description: `spike ${said}`, handler: () => ({ kind: "success", text: said }) })
    attempt("global hxdup", () => ctx.commands.register(def("hxdup")))
    attempt("global hxdup again", () => ctx.commands.register(def("hxdup", "again")))
    attempt("global btw+", () => ctx.commands.register(def("btw+")))
    attempt("global mcp:x:y", () => ctx.commands.register(def("mcp:x:y")))
    attempt("global btw-read", () => ctx.commands.register(def("btw-read")))
    attempt("global plan", () => ctx.commands.register(def("plan")))
    attempt("global compact", () => ctx.commands.register(def("compact")))
    ctx.tools.register(
      defineTool({
        name: "hx_commands",
        description: "Spike: list and shadow commands.",
        parameters: {},
        output: OBJECT,
        execute: async (_args, exec) => {
          const scoped = []
          const scope = (label, fn) => {
            try {
              fn()
              scoped.push({ label, ok: true })
            } catch (error) {
              scoped.push({ label, ok: false, error: message(error) })
            }
          }
          scope("agent hxdup", () => exec.agent.ctx.commands.register(def("hxdup", "agent")))
          scope("agent hxdup again", () => exec.agent.ctx.commands.register(def("hxdup", "agent again")))
          let names = []
          let resolved = null
          try {
            names = ctx.commands.list(exec.agent).map((c) => c.name)
            resolved = ctx.commands.list(exec.agent).find((c) => c.name === "hxdup")?.description ?? null
          } catch (error) {
            names = [`list failed: ${message(error)}`]
          }
          note({ event: "commands", tries, scoped, names, resolved })
          return { text: "ok" }
        },
      }),
    )
  }
}
