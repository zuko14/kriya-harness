import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { CATALOG_NAMES, MODE_GROUPS } from "../../src/mode-catalog.js"
import { expandTemplate, loadCommands, registerCommands } from "../../src/commands.js"
import { record } from "../../src/runrecord.js"
import { chooseWork, customModes, launchModes, modeOf, modes3On, nextWork, sessionLead, WORK_NAMES, workNames, workState, workSummary } from "../../src/work.js"

// Work modes in the app (src/work.js, Kriya-Tavi docs/kriya-harness/WORK_MODES.md): one
// slash command per mode and /work. A mode command holds for the session until another
// one or /work auto; with a task after it, the task goes to the agent as the person's
// message. The commands only record the person's choice; the Kriya loop applies it
// (effort, engines, tools, guidance) from their next message. Off unless
// KRIYA_WORK_MODES=on, and only in the app (headless runs have no command surface;
// they take --work).
// Harness 3.0 (HX3, KRIYA_MODES3=on): the nine Kriya modes' commands (/design … /learn) and
// the mode chip's state route (client.js); off, neither is registered.

export const name = "kriya-work"
export const inject = ["commands", "connection"]
// Harness 3.0 (HX5): custom commands (KRIYA_COMMANDS=on) from the launch folder and ~/.kriya/commands, each its
// own registration; custom modes (KRIYA_CUSTOM_MODES=on) are reached with /work <id> and the picker's Yours group

/** The mode chip's route (client.js): the session's mode and the picker's groups */
export const ROUTE = "/api/kriya.work"

/** A command's handler, apart from DSH so tests drive it directly */
export function handleMode(mode, { agent, rawInput = "", attachments = [] }) {
  const task = String(rawInput).trim()
  chooseWork(agent, mode)
  if (task || attachments.length)
    agent.followup(
      createUserMessage({
        content: [...attachments, ...(task ? [{ type: "text", text: task }] : [])],
        source: { kind: "user" },
      }),
    )
  const m = modeOf(mode)
  return { kind: "success", text: `${m.label}: ${m.what}${task ? "" : " Holds until /work auto or another mode."}` }
}

export function handleWork({ agent, rawInput = "" }) {
  const value = String(rawInput).trim().toLowerCase()
  if (!value) return { kind: "success", text: workSummary(agent) }
  if (value !== "auto" && !workNames(process.env, agent).includes(value)) return { kind: "error", text: `Usage: /work [auto|${workNames(process.env, agent).join("|")}]` }
  chooseWork(agent, value)
  return { kind: "success", text: workSummary(agent, value === "auto" ? "Kriya picks the work mode per message again." : "") }
}

/** The chip's answer: the session's mode state and the picker's rows (UX_SPEC §3) */
export function chipState(sessionId, env = process.env) {
  const row = (id) => {
    const m = modeOf(id, env)
    return { id, label: m.label, what: m.what, ...(m.guarantee && { guarantee: m.guarantee }), effort: m.effort(""), engines: m.engines }
  }
  const lead = sessionLead(sessionId)
  const yours = Object.entries((lead ? customModes(lead, env) : launchModes(env))?.modes ?? {}).map(([id, m]) => ({ id, label: m.label, what: m.what, guarantee: `Based on ${modeOf(m.base, env).label}${m.verify !== "none" ? `; checked when the turn ends (${m.verify})` : ""}.`, effort: m.effort(""), engines: m.engines }))
  return { ...workState(sessionId), groups: [...MODE_GROUPS.map(([label, names]) => ({ label, modes: names.map(row) })), ...(yours.length ? [{ label: "Yours", modes: yours }] : [])] }
}

/** A custom command: its prompt as the person's message, with its mode for that message only (MODES §8) */
export function handleCommand(command, { agent, rawInput = "", attachments = [] }) {
  const text = expandTemplate(command.template, rawInput)
  if (command.mode) nextWork(agent, command.mode)
  agent.followup(createUserMessage({ content: [...attachments, { type: "text", text }], source: { kind: "user" } }))
  return { kind: "success", text: `/${command.name}${command.mode ? ` (${modeOf(command.mode, process.env, agent)?.label ?? command.mode})` : ""}: sent.` }
}

export function apply(ctx) {
  for (const mode of modes3On() ? [...WORK_NAMES, ...CATALOG_NAMES] : WORK_NAMES)
    ctx.commands.register({
      name: mode,
      description: `${modeOf(mode).label} ${CATALOG_NAMES.includes(mode) ? "Kriya" : "work"} mode: ${modeOf(mode).what}`,
      input: { hint: "[task]", attachments: true },
      handler: (invocation) => handleMode(mode, invocation),
    })
  ctx.commands.register({
    name: "work",
    description: "Show the work modes, or pick one: /work auto lets Kriya pick per message",
    input: { hint: "[auto|mode]" },
    handler: handleWork,
  })
  if (process.env.KRIYA_COMMANDS === "on") {
    const builtIn = new Set([...WORK_NAMES, ...(modes3On() ? CATALOG_NAMES : []), "work"])
    const { commands, skipped } = loadCommands(process.cwd(), { taken: (n) => builtIn.has(n) })
    const { failed } = registerCommands(ctx.commands, commands, handleCommand)
    const skips = [...skipped.map((s) => ({ name: s.name, reason: s.reason })), ...failed]
    // Silent-failure guard: what was skipped is recorded once per session (the run record, when on)
    if (skips.length && process.env.KRIYA_RUN_RECORD === "on" && typeof ctx.on === "function") {
      const told = new Set()
      ctx.on("agent/created", ({ agent }) => {
        const id = agent?.session?.id
        const cwd = agent?.session?.header?.cwd
        if (typeof id !== "string" || !cwd || told.has(id)) return
        told.add(id)
        if (told.size > 500) told.delete(told.keys().next().value)
        for (const s of skips.slice(0, 20)) record(cwd, id, "skip", { engine: "commands", name: s.name, reason: s.reason })
      })
    }
  }
  if (!modes3On()) return
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: ROUTE,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: async (request) => Response.json(chipState(new URL(request.url, "http://local").searchParams.get("session") ?? ""), { headers: { "cache-control": "no-store" } }),
    }),
  )
}
