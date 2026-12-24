import { join } from "node:path"

import { effortModels } from "./effort.js"
import { MODE_GROUPS } from "./mode-catalog.js"
import { ownFile } from "./own-models.js"
import { kriyaHome } from "./paths.js"
import { pickerModels } from "./side.js"
import { dailyCap, spendGuard, usd } from "./spend.js"
import { launchModes, modeOf, workModesOn, workNames } from "./work.js"

// What a Video session can start on (Harness 4.x, H4-43 D13, D14, HXD-38; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// VIDEO_SPACE_SPEC.md): the models the picker offers right now and Kriya's own modes, each with what is known of it.
// Known means DSH's own answer about the model, or the launcher's list; what neither says isn't said here.

const list = (value) => String(value ?? "").split(",").filter(Boolean)

/** Whose account a model runs on, by the id the launcher gave it (src/launch.js) */
export function homeOf(id, env = process.env) {
  if (id === "local" || /^local-\d{1,2}$/.test(id)) return "local"
  if ([env.KRIYA_ORCHESTRA_PICK, env.KRIYA_CASCADE_PICK, env.KRIYA_LOCAL_LEAD_PICK].some((p) => p && p === id)) return "several"
  return list(env.KRIYA_OWN_MODEL_IDS).includes(id) ? "own" : "kriya"
}

export const HOMES = Object.freeze({
  kriya: ["Kriya", "Runs on your Kriya plan."],
  several: ["Several models together", "One leads and hands parts of the work to others."],
  own: ["Your own keys", "Paid by you, at your provider."],
  local: ["On this computer", "Free. Nothing is sent anywhere."],
})

/** What to know before a model is given a video, or undefined. Said, never a reason to refuse */
export function adviceOn({ pictures, home }) {
  const small = home === "local" ? "On this computer it gets fewer tools and less room: good for one cut at a time, not for a long edit." : ""
  const blind = pictures ? "" : `It can't be shown pictures, so it never sees a frame. It works from ffprobe's facts, transcripts and what you tell it${pictures === null ? ", as far as Kriya knows" : ""}.`
  return [blind, small].filter(Boolean).join(" ") || undefined
}

/** Today's limit for the person's own models, in words; undefined without one */
export function capLine({ home = kriyaHome(), env = process.env } = {}) {
  const { microUsd: most } = dailyCap({ env, file: ownFile(home) })
  if (most === null) return undefined
  const { microUsd, damaged } = spendGuard({ file: join(home, "own-spend.json") }).today()
  if (damaged) return { text: "Kriya can't read what your own models cost today, so it sends them nothing.", used: true }
  return { text: `Your limit for your own models: ${usd(microUsd)} of ${usd(most)} today.`, used: microUsd >= most }
}

/**
 * The models a session can start on.
 * @returns {Promise<{ id: string, name: string, home: string, pictures: boolean | null, window: number | null, thinks: boolean, advice?: string }[]>}
 */
export async function modelChoices(llm, env = process.env) {
  const sees = list(env.KRIYA_MODEL_IMAGES)
  return Promise.all(
    (await pickerModels(llm, env)).map(async ({ id, name }) => {
      const info = await llm?.resolveModelInfo?.("kriya", id)?.catch?.(() => undefined)
      // DSH refuses a picture for a model that doesn't declare it, so "no" is a fact; without DSH's word it isn't known
      const pictures = info?.inputModalities ? info.inputModalities.includes("image") : sees.includes(id) ? true : null
      const home = homeOf(id, env)
      const advice = adviceOn({ pictures, home })
      return { id, name, home, pictures, window: info?.context?.contextWindow ?? null, thinks: Boolean(info?.reasoning?.efforts?.length) || effortModels(env).includes(id), ...(advice && { advice }) }
    })
  )
}

/** The model a new session starts on when none is chosen, from DSH's own service; undefined when it isn't one of these */
export function startsOn(defaults, models) {
  let current
  try {
    current = defaults?.currentSelection?.()
  } catch {
    // Not known here
  }
  return current?.provider === "kriya" && models.some((m) => m.id === current.model) ? current.model : undefined
}

/* ─────────────────────────────── ways of working ─────────────────────────────── */

/** What each of Kriya's modes is for when the work is a video. The rest keep their own line */
const FOR_VIDEO = Object.freeze({
  quick: "One small change: a trim, a caption, another export.",
  boost: "One hard thing done right: a cut that doesn't flow, a motion that jumps. Each step is checked.",
  marathon: "A long edit in milestones, each one finished and checked before the next.",
  review: "Looks over a cut or a script and lists what to change. Changes nothing.",
  design: "A plan for the edit that you approve first. Nothing is made yet.",
  investigate: "Finds out why sound drifts or a render fails. Changes nothing.",
  frontend: "Titles and motion drawn as web pages, looked at in a browser.",
  swarm: "Several parts at once, each in its own copy. The copies come from Git, and footage usually isn't in it.",
})
const FIRST = Object.freeze(["quick", "boost", "marathon", "review", "design", "investigate", "frontend", "swarm"])
export const AUTO = "auto"

/** The modes a session can start in; none while work modes are off */
export function modeChoices(env = process.env) {
  if (!workModesOn(env)) return []
  const row = (id, video) => {
    const m = modeOf(id, env)
    return { id, label: m.label, about: FOR_VIDEO[id] ?? m.what, video, reads: m.readOnly === true }
  }
  const names = workNames(env)
  const rest = [...new Set([...MODE_GROUPS.flatMap(([, ids]) => ids), ...names])].filter((id) => names.includes(id) && !FIRST.includes(id))
  const yours = Object.entries(launchModes(env)?.modes ?? {}).map(([id, m]) => ({ id, label: m.label, about: m.what, video: false, reads: m.readOnly === true, yours: true }))
  return [{ id: AUTO, label: "Kriya picks", about: "A way of working for each message, from what you write.", video: true, reads: false }, ...FIRST.filter((id) => names.includes(id)).map((id) => row(id, true)), ...rest.map((id) => row(id, false)), ...yours]
}
