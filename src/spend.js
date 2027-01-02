// The person's daily limit on their own paid models (owner, 2026-12-03: one real run spent over a
// dollar on OpenRouter before anything was built). KRIYA_DAILY_CAP_USD, e.g. 0.50, or the limit saved with their
// keys in the Developer tab (R4-10), read before each request; neither, no limit.
// Counted from the cost the provider itself reports with each answer (OpenRouter does), in integer
// micro-USD; Kriya never prices a model itself. Local models cost nothing and are never counted.
// Checked before each request, so the day can end at most one request past the limit.

import { serialized } from "./budget-settings.js"
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
export function dailyCap({ env = process.env, file, project } = {}) {
  const shell = capFromEnv(env)
  if (shell !== null) return { microUsd: shell, from: "shell" }
  let own
  try {
    own = readOwn(file, { strict: true })
  } catch {
    // Zero is a refusal sentinel. User-configurable caps are strictly positive.
    return { microUsd: 0, from: "damaged", unusable: true }
  }
  const saved = own.dailyCapMicroUsd ?? null
  const here = own.projectCaps?.[project]
  if (here && (saved === null || here < saved)) return { microUsd: here, from: "project" }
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

const unavailable = new Map()

/**
 * `today()` has `damaged: true` when the day's file can't be read: its amount is then unknown, not zero.
 * @param {{ file: string, capMicroUsd?: number | null, cap?: () => ReturnType<typeof dailyCap>, now?: () => Date }} options
 */
export function spendGuard({ file, write = writeAtomic, capMicroUsd = null, cap = () => ({ microUsd: capMicroUsd, from: "shell" }), now = () => new Date() }) {
  // The receipt is authoritative until the replace succeeds. It carries
  // the full new total, so replay after a crash cannot double the charge.
  const receipt = file + ".pending"
  const failure = file + ".failed"
  const read = () => {
    const day = localDay(now())
    const none = { day, microUsd: 0, unpriced: 0 }
    // What was spent isn't known, and must not read as nothing (F4-03)
    const damaged = { day, damaged: true }
    try {
      const stat = lstatSync(file, { throwIfNoEntry: false })
      if (stat && !stat.isFile()) return damaged
      if (unavailable.get(file)===day || lstatSync(failure,{throwIfNoEntry:false})) return { ...damaged, interrupted:true }
      let raw
      try {
        raw = readFileSync(receipt, "utf8")
      } catch (error) {
        if (error.code !== "ENOENT") return damaged
        raw = readFileSync(file, "utf8")
      }
      const saved = JSON.parse(raw)
      if (typeof saved?.day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(saved.day) || new Date(saved.day).toISOString().slice(0, 10) !== saved.day) return damaged
      if (saved.day !== day) return none
      if (saved.unpriced !== undefined && (!Number.isSafeInteger(saved.unpriced) || saved.unpriced < 0)) return damaged
      if (!Number.isSafeInteger(saved.microUsd) || saved.microUsd < 0) return damaged
      return { day, microUsd: saved.microUsd, unpriced: Number.isSafeInteger(saved.unpriced) ? saved.unpriced : 0 }
    } catch (error) {
      return error.code==="ENOENT" ? none : damaged
    }
  }
  return {
    today: read,
    /** One answer's usage from the relay; local models are free */
    add(u) {
      if (!u || u.provider === "local") return
      try {
        mkdirSync(dirname(file), { recursive: true, mode:0o700 })
        serialized(file, () => {
          const day = read()
          if (day.damaged) return
          if (Number.isSafeInteger(u.reportedCostMicroUsd) && u.reportedCostMicroUsd >= 0) day.microUsd += u.reportedCostMicroUsd
          else day.unpriced++
          const raw = JSON.stringify(day)
          writeAtomic(receipt, raw)
          try {
            write(file, raw)
            rmSync(receipt)
          } catch {
            // Keep the durable receipt for every guard and the next writer.
          }
        })
      } catch {
        unavailable.set(file,localDay(now()))
        try { writeFileSync(failure,"Accounting interrupted",{flag:"wx",mode:0o600}) } catch {}
      }
    },
    /** Why the next paid request is refused, or null */
    refusal() {
      const { microUsd: most, from } = cap()
      if (from === "damaged") return "Daily limit settings cannot be read safely. Repair own-models.json before making paid calls."
      if (most === null) return null
      const { microUsd, damaged, interrupted } = read()
      if (interrupted) return "Accounting interrupted. Paid calls are blocked. Reconcile today's receipts and repair " + failure + " before resuming."
      if (damaged) return `Kriya can't read what your own paid models cost today (${file}), so it sends them nothing: a damaged count must not read as $0. Switch to your local model in the picker, or move the file away, and today's count starts again at zero:\n${moveAway(file)}`
      if (microUsd < most) return null
      if (from === "project") return `Your daily limit for your own paid models (${usd(most)}) is used up for this project. Review Budget & Limits in Settings.`
      const saved = from === "saved"
      return `Your daily limit for your own paid models (${usd(most)}${saved ? "" : ", KRIYA_DAILY_CAP_USD"}) is used up: ${usd(microUsd)} today, as your provider reported. Switch to your local model in the picker, or raise the limit ${saved ? "in the Developer tab under Models & API keys" : "and restart kriya"}.`
    },
  }
}
