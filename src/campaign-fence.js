import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { digest, snapshot, transaction } from "./local-transaction.js"

const fileOf = (home) => join(home, "campaigns", "fence.json")
const key = (campaign, phase) => digest([campaign, phase])
function live(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error("Unknown writer")
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    if (e.code === "ESRCH") return false
    throw Error("Reconcile writer liveness", { cause: e })
  }
}
export function runnerActive(home) {
  const owner = snapshot(fileOf(home), {})?.owner
  return Boolean(owner && live(owner.pid))
}

export function coordinator(home) {
  const file = fileOf(home)
  const writer = randomUUID()
  let epoch
  const read = () => snapshot(file, { epoch: 0, effects: {} })
  function check(data = read()) {
    if (!epoch || data.epoch !== epoch || data.owner?.writer !== writer || data.owner.pid !== process.pid) throw Error("Stale writer epoch")
  }
  function update(change) {
    return transaction(file, null, (data) => {
      check(data)
      return change(data)
    })
  }
  return {
    mine() {
      if (epoch) {
        check()
        return true
      }
      const current = read()
      if (current.owner && live(current.owner.pid)) return false
      if (existsSync(join(home, "campaigns", "runner.json"))) throw Error("Reconcile legacy campaign writer")
      return transaction(file, { epoch: 0, effects: {} }, (data) => {
        if (data.owner && live(data.owner.pid)) return false
        if (!Number.isSafeInteger(data.epoch + 1)) throw Error("Invalid epoch")
        epoch = ++data.epoch
        data.owner = { writer, pid: process.pid }
        return true
      })
    },
    assert: check,
    beat: () => check(),
    leave() {
      if (!epoch) return
      update((data) => {
        delete data.owner
      })
      epoch = undefined
    },
    outstanding(campaign) {
      return Object.values(read().effects).filter(e => e.campaign === campaign && e.effectState === "sending")
    },
    pending(campaign, phase) {
      return Object.values(read().effects).find((e) => e.campaign === campaign && (!phase || e.phase === phase) && e.effectState === "sending")
    },
    intent(campaign, phase, ref, parents, inputDigests) {
      return update(({ effects }) => {
        const k = key(campaign, phase)
        if (effects[k]?.effectState === "sending") throw Error("Reconcile unfinished effect first")
        const effectId = randomUUID()
        effects[k] = { campaign, phase, epoch, writer, ref, parents, inputDigests, checkReceipt: null, effectId, effectState: "sending" }
        return effectId
      })
    },
    complete(campaign, phase, id, receipt) {
      update(({ effects }) => {
        const effect = effects[key(campaign, phase)]
        if (effect?.effectId !== id || effect.epoch !== epoch || effect.effectState !== "sending") throw Error("Stale effect")
        Object.assign(effect, { effectState: "returned", checkReceipt: digest(receipt) })
      })
    },
  }
}

export function reconcileEffect(home, campaign, phase, effectId) {
  transaction(fileOf(home), null, (data) => {
    const effect = data.effects[key(campaign, phase)]
    if (!effectId || effect?.effectId !== effectId || effect.effectState !== "sending") throw Error("Reconcile this exact effect first")
    if (effect.writer === data.owner?.writer && live(data.owner.pid)) throw Error("Writer still active")
    effect.effectState = "reconciled"
  })
}

export function stalePhases(needs, prior, current) {
  const stale = new Set(Object.keys(prior).filter((id) => digest(prior[id]) !== digest(current[id] ?? null)))
  for (let n = -1; n !== stale.size;) {
    n = stale.size
    for (const [id, parents] of Object.entries(needs)) if (parents.some((p) => stale.has(p))) stale.add(id)
  }
  return [...stale]
}
