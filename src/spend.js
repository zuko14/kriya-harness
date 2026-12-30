// The person's daily limit on their own paid models (owner, 2026-12-03: one real run spent over a
// dollar on OpenRouter before anything was built). KRIYA_DAILY_CAP_USD, e.g. 0.50, or the limit saved with their
// keys in the Developer tab (R4-10), read before each request; neither, no limit.
// Counted from the cost the provider itself reports with each answer (OpenRouter does), in integer
// micro-USD; Kriya never prices a model itself. Local models cost nothing and are never counted.
// Checked before each request, so the day can end at most one request past the limit.

import { mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"

import { MAX_CAP_MICRO_USD, readOwn } from "./own-models.js"
import { writeAtomic } from "./paths.js"

/** Micro-USD from "0.50", "2" or "$2" (at most 6 decimals), or null when it is none of these */
export function parseCap(raw) {
  const m = /^\$?(\d{1,4})(?:\.(\d{1,6}))?$/.exec(String(raw ?? "").trim())
  if (!m) return null
  const micro = Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0"))
  return micro > 0 && micro <= MAX_CAP_MICRO_USD ? micro : null
}

/** The limit from KRIYA_DAILY_CAP_USD alone, or null when unset or unusable */
export const capFromEnv = (env = process.env) => parseCap(env.KRIYA_DAILY_CAP_USD)

/**
 * The limit that applies now and where it is from: the shell's wins over the saved one.
 * @returns {{ microUsd: number | null, from: "shell" | "saved" | null, unusable?: true }} unusable: the shell's isn't an amount
 */
export function dailyCap({ env = process.env, file } = {}) {
  const shell = capFromEnv(env)
  if (shell !== null) return { microUsd: shell, from: "shell" }
  const saved = readOwn(file).dailyCapMicroUsd ?? null
  return { microUsd: saved, from: saved === null ? null : "saved", ...(String(env.KRIYA_DAILY_CAP_USD ?? "").trim() && { unusable: true }) }
}

const localDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

/** "$0.50" from micro-USD, never a float sum */
export const usd = (micro) => `$${Math.floor(micro / 1_000_000)}.${String(Math.floor((micro % 1_000_000) / 10_000)).padStart(2, "0")}`

/** The command that moves a file aside, for the person's own terminal */
function moveAway(file, platform = process.platform) {
  if (platform !== "win32") return `mv ${[file, `${file}.damaged`].map((f) => `'${f.replaceAll("'", `'\\''`)}'`).join(" ")}`
  const quoted = (f) => `'${f.replaceAll("'", "''")}'`
  return `Move-Item -Force -LiteralPath ${quoted(file)} -Destination ${quoted(`${file}.damaged`)}`
}

/**
 * `today()` has `damaged: true` when the day's file can't be read: its amount is then unknown, not zero.
 * @param {{ file: string, capMicroUsd?: number | null, cap?: () => ReturnType<typeof dailyCap>, now?: () => Date }} options
 */
export function spendGuard({ file, capMicroUsd = null, cap = () => ({ microUsd: capMicroUsd, from: "shell" }), now = () => new Date() }) {
  // A total that couldn't be written: spent all the same
  let unsaved
  const read = () => {
    const day = localDay(now())
    if (unsaved?.day === day) return { ...unsaved }
    const none = { day, microUsd: 0, unpriced: 0 }
    // What was spent isn't known, and must not read as nothing (F4-03)
    const damaged = { ...none, damaged: true }
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"))
      if (typeof saved?.day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(saved.day) || new Date(saved.day).toISOString().slice(0, 10) !== saved.day) return damaged
      if (saved.day !== day) return none
      if (!Number.isSafeInteger(saved.microUsd) || saved.microUsd < 0) return damaged
      return { day, microUsd: saved.microUsd, unpriced: Number.isSafeInteger(saved.unpriced) ? saved.unpriced : 0 }
    } catch (error) {
      // No file yet; a folder in its place never held a count either
      return ["ENOENT", "EISDIR"].includes(error.code) ? none : damaged
    }
  }
  return {
    today: read,
    /** One answer's usage from the relay; local models are free */
    add(u) {
      if (!u || u.provider === "local") return
      const day = read()
      if (day.damaged) return
      if (Number.isSafeInteger(u.reportedCostMicroUsd) && u.reportedCostMicroUsd >= 0) day.microUsd += u.reportedCostMicroUsd
      else day.unpriced += 1
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeAtomic(file, JSON.stringify(day))
        unsaved = undefined
      } catch {
        unsaved = day
      }
    },
    /** Why the next paid request is refused, or null */
    refusal() {
      const { microUsd: most, from } = cap()
      if (most === null) return null
      const { microUsd, damaged } = read()
      if (damaged) return `Kriya can't read what your own paid models cost today (${file}), so it sends them nothing: a damaged count must not read as $0. Switch to your local model in the picker, or move the file away, and today's count starts again at zero:\n${moveAway(file)}`
      if (microUsd < most) return null
      const saved = from === "saved"
      return `Your daily limit for your own paid models (${usd(most)}${saved ? "" : ", KRIYA_DAILY_CAP_USD"}) is used up: ${usd(microUsd)} today, as your provider reported. Switch to your local model in the picker, or raise the limit ${saved ? "in the Developer tab under Models & API keys" : "and restart kriya"}.`
    },
  }
}
