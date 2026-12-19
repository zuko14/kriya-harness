// The cost forecast (Harness 3.0 HX11, switch context-engine; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §8): before and during a run, the expected
// requests × tokens per request for the mode and model class, from the person's own run records
// (a fixed table marked "rough" until 10 runs exist), × a price only when one is known: a Kriya
// tier's price as served to the device, or the price the person entered for their own model.
// Otherwise "price unknown". Kriya never invents a price (invariant 6). Integers only: tokens and
// micro-USD.

export const MIN_RUNS = 10

// Rough starting figures (requests per run by work mode; input and output tokens per request by
// model class). Estimates of size, not prices; replaced by the person's own averages after MIN_RUNS
export const ROUGH_REQUESTS = Object.freeze({ quick: 8, lean: 10, investigate: 20, boost: 30, swarm: 40, marathon: 80, default: 15 })
export const ROUGH_TOKENS = Object.freeze({ C1: [6000, 600], C2: [12000, 800], C3: [14000, 900], C4: [16000, 1200] })

/** A model's class: local C1; Kriya tiers budget C2, balanced C3, escalation C4; else the person's label; unknown C3 */
export function modelClass({ model, provider, label } = {}) {
  if (provider === "local" || /^local(?:$|[:/])/.test(String(model ?? ""))) return "C1"
  if (["C1", "C2", "C3", "C4"].includes(label)) return label
  return { budget: "C2", balanced: "C3", escalation: "C4" }[model] ?? "C3"
}

const whole = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)

/** A Kriya tier's served price from KRIYA_MODEL_PRICES (HXR-44), or null when absent/invalid */
export function servedTierPrice(model, env = process.env) {
  if (!model || !["budget", "balanced", "escalation"].includes(model)) return null
  try {
    const map = JSON.parse(env.KRIYA_MODEL_PRICES || "{}")
    const p = map?.[model]
    return p && Number.isSafeInteger(p.inputPerMTok) && Number.isSafeInteger(p.outputPerMTok) && p.inputPerMTok >= 0 && p.outputPerMTok >= 0
      ? { inputPerMTok: p.inputPerMTok, outputPerMTok: p.outputPerMTok }
      : null
  } catch {
    return null
  }
}

/**
 * Past runs from run-record events (the `session` event and each request's `usage` event).
 * @param {{ session: string, kind: string, work?: string, model?: string, inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number }[]} events
 */
export function runsFrom(events) {
  const runs = new Map()
  for (const e of events) {
    const run = runs.get(e.session) ?? { mode: "default", cls: undefined, requests: 0, input: 0, output: 0 }
    runs.set(e.session, run)
    if (e.kind === "session") {
      run.mode = e.work || "default"
      run.cls = modelClass({ model: e.model })
    }
    if (e.kind === "usage") {
      run.requests++
      run.input += whole(e.inputTokens) + whole(e.cacheReadTokens) + whole(e.cacheWriteTokens)
      run.output += whole(e.outputTokens)
      run.cls ??= modelClass({ model: e.model })
    }
  }
  return [...runs.values()].filter((r) => r.requests > 0)
}

/**
 * @param {{ mode?: string, cls?: string, runs?: ReturnType<typeof runsFrom>, price?: { inputPerMTok: number, outputPerMTok: number } | null }} input
 *   price in integer micro-USD per million tokens, or null/undefined when unknown
 * @returns {{ requests: number, inputTokens: number, outputTokens: number, basis: "rough" | "your runs", runs: number, costMicroUsd: number | null, price: "known" | "unknown" }}
 */
export function forecast({ mode = "default", cls = "C3", runs = [], price = null } = {}) {
  const same = runs.filter((r) => r.mode === mode && r.cls === cls)
  let requests
  let perIn
  let perOut
  let basis
  if (same.length >= MIN_RUNS) {
    const reqs = same.reduce((n, r) => n + r.requests, 0)
    requests = Math.ceil(reqs / same.length)
    perIn = Math.ceil(same.reduce((n, r) => n + r.input, 0) / reqs)
    perOut = Math.ceil(same.reduce((n, r) => n + r.output, 0) / reqs)
    basis = "your runs"
  } else {
    requests = ROUGH_REQUESTS[mode] ?? ROUGH_REQUESTS.default
    ;[perIn, perOut] = ROUGH_TOKENS[cls] ?? ROUGH_TOKENS.C3
    basis = "rough"
  }
  const inputTokens = requests * perIn
  const outputTokens = requests * perOut
  const priced = price && Number.isSafeInteger(price.inputPerMTok) && Number.isSafeInteger(price.outputPerMTok) && price.inputPerMTok >= 0 && price.outputPerMTok >= 0
  // Rounded up: a forecast never understates
  const costMicroUsd = priced ? Math.ceil((inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok) / 1_000_000) : null
  return { requests, inputTokens, outputTokens, basis, runs: same.length, costMicroUsd, price: priced ? "known" : "unknown" }
}
