// The person's daily limit on their own paid models (owner, 2026-12-03: one real run spent over a
// dollar on OpenRouter before anything was built). KRIYA_DAILY_CAP_USD, e.g. 0.50; unset, no limit.
// Counted from the cost the provider itself reports with each answer (OpenRouter does), in integer
// micro-USD; Kriya never prices a model itself. Local models cost nothing and are never counted.
// Checked before each request, so the day can end at most one request past the limit.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

// The most a person can set (a typo of 5000 for 0.50 shouldn't read as a limit)
export const MAX_CAP_MICRO_USD = 1_000_000_000

/** The limit in micro-USD from "0.50" / "2" (at most 6 decimals), or null when unset or unusable */
export function capFromEnv(env = process.env) {
  const raw = String(env.KRIYA_DAILY_CAP_USD ?? "").trim()
  const m = /^(\d{1,4})(?:\.(\d{1,6}))?$/.exec(raw)
  if (!m) return null
  const micro = Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0"))
  return micro > 0 && micro <= MAX_CAP_MICRO_USD ? micro : null
}

const localDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

/** "$0.50" from micro-USD, never a float sum */
export const usd = (micro) => `$${Math.floor(micro / 1_000_000)}.${String(Math.floor((micro % 1_000_000) / 10_000)).padStart(2, "0")}`

/**
 * @param {{ file: string, capMicroUsd: number | null, now?: () => Date }} options
 */
export function spendGuard({ file, capMicroUsd, now = () => new Date() }) {
  const read = () => {
    const day = localDay(now())
    try {
      const saved = JSON.parse(readFileSync(file, "utf8"))
      if (saved?.day === day && Number.isSafeInteger(saved.microUsd) && saved.microUsd >= 0) return { day, microUsd: saved.microUsd, unpriced: Number.isSafeInteger(saved.unpriced) ? saved.unpriced : 0 }
    } catch {
      // A new day, or no file yet
    }
    return { day, microUsd: 0, unpriced: 0 }
  }
  return {
    capMicroUsd,
    today: read,
    /** One answer's usage from the relay; local models are free */
    add(u) {
      if (!u || u.provider === "local") return
      const day = read()
      if (Number.isSafeInteger(u.reportedCostMicroUsd) && u.reportedCostMicroUsd >= 0) day.microUsd += u.reportedCostMicroUsd
      else day.unpriced += 1
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(`${file}.tmp`, JSON.stringify(day), { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
      } catch {
        // Counting goes on in the next answer's read
      }
    },
    /** Why the next paid request is refused, or null */
    refusal() {
      if (capMicroUsd === null) return null
      const { microUsd } = read()
      if (microUsd < capMicroUsd) return null
      return `Your daily limit for your own paid models (${usd(capMicroUsd)}, KRIYA_DAILY_CAP_USD) is used up: ${usd(microUsd)} today, as your provider reported. Switch to your local model in the picker, or raise the limit and restart kriya.`
    },
  }
}
