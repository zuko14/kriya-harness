import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { chooseWork, WORK_MODES, WORK_NAMES, workSummary } from "../../src/work.js"

// Work modes in the app (src/work.js, Kriya-Tavi docs/kriya-harness/WORK_MODES.md): one
// slash command per mode and /work. A mode command holds for the session until another
// one or /work auto; with a task after it, the task goes to the agent as the person's
// message. The commands only record the person's choice; the Kriya loop applies it
// (effort, engines, tools, guidance) from their next message. Off unless
// KRIYA_WORK_MODES=on, and only in the app (headless runs have no command surface;
// they take --work).

export const name = "kriya-work"
export const inject = ["commands"]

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
  return { kind: "success", text: `${WORK_MODES[mode].label}: ${WORK_MODES[mode].what}${task ? "" : " Holds until /work auto or another mode."}` }
}

export function handleWork({ agent, rawInput = "" }) {
  const value = String(rawInput).trim().toLowerCase()
  if (!value) return { kind: "success", text: workSummary(agent) }
  if (value !== "auto" && !WORK_NAMES.includes(value)) return { kind: "error", text: `Usage: /work [auto|${WORK_NAMES.join("|")}]` }
  chooseWork(agent, value)
  return { kind: "success", text: workSummary(agent, value === "auto" ? "Kriya picks the work mode per message again." : "") }
}

export function apply(ctx) {
  for (const mode of WORK_NAMES)
    ctx.commands.register({
      name: mode,
      description: `${WORK_MODES[mode].label} work mode: ${WORK_MODES[mode].what}`,
      input: { hint: "[task]", attachments: true },
      handler: (invocation) => handleMode(mode, invocation),
    })
  ctx.commands.register({
    name: "work",
    description: "Show the work modes, or pick one: /work auto lets Kriya pick per message",
    input: { hint: "[auto|mode]" },
    handler: handleWork,
  })
}
