// KriyaBench v3 arms (EVALUATION_PLAN §3). An arm is harness flags for `kriya run --mode auto`; the
// model is the owner's (HXD-23: which models stand for C2 and C4), so a paid arm takes the agent
// command that selects it rather than a model name guessed here. Arm L is free (a model on this
// computer). Paid arms refuse to start without --paid and a budget in ₹ (KRIYA_BENCH_BUDGET_INR).
import { HARNESS3_SWITCHES, STANDALONE_SWITCHES } from "../../src/modes.js"

/** The 3.0 switches proposed for default-on, to be tested (HXD-15 decides; nothing is on until then) */
export const CANDIDATE = Object.freeze(["run-record", "modes3", "verify-at-end", "context-engine", "tool-search", "tool-repair", "diagnostics", "best-of-n", "route-policy", "governor"])

/** Engines one ablation each removes from the candidate */
export const ABLATIONS = Object.freeze(["critic", "best-of-n", "diagnostics", "tool-search", "route-policy", "context-engine"])

const on = (list) => list.map((s) => `--${s}`)
const off = (list) => list.map((s) => `--no-${s}`)
// The model alone: no loop and every Standalone default off
const MINIMAL = ["--no-loop", ...off(STANDALONE_SWITCHES)]
const CANDIDATE_FLAGS = ["--run-record", ...on(CANDIDATE.filter((s) => s !== "run-record"))]

export const ARMS = Object.freeze({
  A: { model: "C4", flags: MINIMAL, paid: true, about: "C4, the model alone" },
  B0: { model: "C2", flags: MINIMAL, paid: true, about: "C2, the model alone" },
  C: { model: "C2", flags: ["--run-record"], paid: true, about: "C2, 2.6.0 defaults" },
  B: { model: "C2", flags: CANDIDATE_FLAGS, paid: true, about: "C2, 3.0 candidate defaults" },
  F: { model: "C4", flags: CANDIDATE_FLAGS, paid: true, about: "C4, 3.0 candidate defaults" },
  V: { model: "C2", flags: ["--run-record", "--verify-at-end"], paid: true, about: "C2, 2.6.0 defaults + verify-at-end" },
  "L-C": { model: "local", flags: ["--standalone", "--run-record"], paid: false, about: "local model, 2.6.0 defaults" },
  "L-B": { model: "local", flags: ["--standalone", ...CANDIDATE_FLAGS], paid: false, about: "local model, 3.0 candidate defaults" },
  ...Object.fromEntries(ABLATIONS.map((e) => [`B-${e}`, { model: "C2", flags: [...CANDIDATE_FLAGS.filter((f) => f !== `--${e}`), `--no-${e}`], paid: true, about: `C2, candidate without ${e}` }])),
})

/** Every switch an arm names must be a real one (a typo would silently test the wrong thing) */
export function checkArms(switches = new Set([...HARNESS3_SWITCHES, ...STANDALONE_SWITCHES, "critic", "loop"])) {
  for (const [name, arm] of Object.entries(ARMS))
    for (const flag of arm.flags) {
      const s = flag.replace(/^--(no-)?/, "")
      if (s !== "standalone" && !switches.has(s)) throw new Error(`arm ${name}: unknown switch ${s}`)
    }
  return true
}

/** The kriya run command line for an arm; paid arms need the owner's go-ahead in the environment */
export function armCommand(name, { kriya = ["kriya"], localModel, paid = false, env = process.env } = {}) {
  const arm = ARMS[name]
  if (!arm) throw new Error(`no arm ${name} (${Object.keys(ARMS).join(", ")})`)
  if (arm.paid) {
    if (!paid) throw new Error(`arm ${name} makes paid model calls: it needs --paid and the owner's go-ahead (HXD-23)`)
    const budget = Number(env.KRIYA_BENCH_BUDGET_INR)
    if (!Number.isFinite(budget) || budget <= 0) throw new Error(`arm ${name}: set KRIYA_BENCH_BUDGET_INR to the owner's approved budget in ₹`)
  }
  if (arm.model === "local" && !localModel) throw new Error(`arm ${name} needs --local-model <url>`)
  return [...kriya, "run", "--mode", "auto", ...arm.flags, ...(arm.model === "local" ? ["--local-model", localModel] : [])]
}
