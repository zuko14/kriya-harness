// Offline qualification only. This module has no transport or credential access.
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { capabilityKey } from "./video-bridges.js"
import { digest, snapshot, transaction } from "./local-transaction.js"

function amount(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,39})$/.test(value)) throw Error("Missing or invalid hard cap or amount")
  return BigInt(value)
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    )
  if ((!["string", "number", "boolean"].includes(typeof value) && value !== null) || (typeof value === "number" && !Number.isFinite(value)))
    throw Error("Invalid argument")
  return value
}
export function preview({ args, purpose, cap, assumptions = [] }) {
  return { leaving: Object.keys(args), purpose, assumptions, unit: cap.unit, boundSource: cap.source, maximum: cap.maximum, validUntil: cap.expires }
}
function describe(x, intent, epoch) {
  const { identity, cap, session, project, assetHashes, args } = x
  const toolHash = capabilityKey(identity)
  if (cap.maximum !== undefined) amount(cap.maximum)
  if (cap.expires !== undefined && !Number.isSafeInteger(cap.expires)) throw Error("Invalid expiry")
  if (![session, project, x.purpose].every((v) => typeof v === "string" && v.trim()) || !/^[A-Za-z][\w-]{0,31}$/.test(cap.unit ?? ""))
    throw Error("Missing scope")
  const accountAlias = digest(identity.accountAlias)
  const argsDigest = digest(canonical(args))
  const assets = assetHashes.map((a) => digest(a)).sort()
  // Version and schema drift require fresh approval, and cannot bypass prior work.
  const semantic = digest([accountAlias, identity.server, x.purpose, argsDigest, assets])
  const approvalDigest = digest([intent, epoch, toolHash, semantic, session, project, cap, x.caps, x.purpose, x.assumptions, x.readOnly])
  return {
    intent,
    semantic,
    accountAlias,
    session: digest(session),
    project: digest(project),
    toolHash,
    argsDigest,
    assetHashes: assets,
    unit: cap.unit,
    maxMicros: cap.maximum,
    quoteExpiry: cap.expires,
    approvalDigest,
  }
}

function authorize(row, x, approval) {
  const cap = x.cap
  if (
    approval !== row.approvalDigest ||
    approval !== describe(x, row.intent, row.epoch).approvalDigest ||
    row.toolHash !== cap.key ||
    cap.connected !== true ||
    cap.authenticated !== true ||
    cap.permitted !== true ||
    cap.reachable !== true ||
    cap.priceEvidenced !== true ||
    cap.source !== "contract" ||
    !Number.isSafeInteger(cap.expires) ||
    cap.expires <= Date.now()
  )
    throw Error("Recheck identity, access, evidence and exact approval")
  const free = amount(row.maxMicros) === 0n
  if (free && (cap.lookup !== true || cap.freeScope !== digest([row.toolHash, row.argsDigest, row.quoteExpiry])))
    throw Error("Missing scoped no-charge evidence")
  if (x.readOnly && !free) throw Error("Read-only cannot spend")
}
function capacity(row, rows, caps) {
  const active = rows.filter((r) => r !== row && r.state !== "Draft")
  if (active.some((r) => r.accountAlias === row.accountAlias && r.state === "Disputed")) throw Error("Disputed account")
  if (active.some((r) => r.semantic === row.semantic && r.state !== "Settled")) throw Error("Matching work outstanding")
  for (const [scope, key] of [
    ["session", "session"],
    ["project", "project"],
    ["account", "accountAlias"],
  ]) {
    // A scope has one numeric ceiling. Never sum unlike units, or
    // reset the call count just because a provider changed its quote.
    const same = active.filter((r) => r[key] === row[key])
    if (same.some((r) => r.unit !== row.unit)) throw Error(scope + " cap unit mismatch")
    const used = same.reduce((sum, r) => sum + amount(r.state === "Settled" ? r.reportedMicros : r.maxMicros), 0n)
    if (
      used + amount(row.maxMicros) > amount(caps?.[scope]) ||
      (caps?.calls?.[scope] !== undefined && BigInt(same.length) >= amount(caps.calls[scope]))
    )
      throw Error(scope + " cap exceeded")
  }
}

export function intents(home) {
  const file = join(home, "connector-intents", "ledger.json")
  const blank = () => ({ epoch: 0, rows: {} })
  const change = (id, fn) =>
    transaction(file, blank(), (data) => {
      const row = data.rows[id]
      if (!row || row.intent !== id) throw Error("Unknown intent")
      fn(row, data)
      return row
    })
  // A reopened handle has no knowledge of an in-flight transport. A late
  // receipt can still resolve uncertainty, but nothing can submit again.
  const sent = new Set()
  return {
    file,
    draft(x) {
      return transaction(file, blank(), (data) => {
        const intent = randomUUID()
        return (data.rows[intent] = {
          ...describe(x, intent, data.epoch + 1),
          epoch: ++data.epoch,
          state: "Draft",
          jobRef: null,
          reportedMicros: null,
          artifactHashes: [],
        })
      })
    },
    get(id) {
      const row = snapshot(file, blank()).rows[id]
      if (row && row.intent !== id) throw Error("Invalid intent")
      if (row?.state === "Sending" && !sent.has(id))
        return change(id, (r) => {
          if (r.state === "Sending") r.state = "Unknown submission"
        })
      return row
    },
    reserve(id, x, approval) {
      return change(id, (r, data) => {
        if (r.state !== "Draft") throw Error("Already reserved")
        authorize(r, x, approval)
        capacity(r, Object.values(data.rows), x.caps)
        r.state = "Reserved"
      })
    },
    release(id) {
      return change(id, (r) => {
        if (r.state !== "Reserved") throw Error("Cannot release submitted work")
        r.state = "Draft"
        r.releasedAt = Date.now()
        r.approvalDigest = null
      })
    },
    sending(id, x, epoch) {
      const row = change(id, (r, data) => {
        if (r.state !== "Reserved" || (epoch !== undefined && r.epoch !== epoch)) throw Error("Submission blocked")
        authorize(r, x, r.approvalDigest)
        capacity(r, Object.values(data.rows), x.caps)
        r.state = "Sending"
      })
      sent.add(id)
      return row
    },
    unknown(id) {
      return change(id, (r) => {
        if (r.state !== "Sending") throw Error("No pending submission")
        r.state = "Unknown submission"
      })
    },
    receipt(id, { job, artifacts, evidence }) {
      return change(id, (r) => {
        if ((r.state === "Unknown submission" || (r.state === "Sending" && !sent.has(id))) && evidence !== r.approvalDigest)
          throw Error("Reconcile against original approval")
        if (r.jobRef && job && r.jobRef !== digest(job)) throw Error("Job mismatch")
        const hashes = artifacts?.map((a) => digest(a))
        if (["Result received", "Settled", "Disputed"].includes(r.state) && digest(hashes ?? []) === digest(r.artifactHashes)) return
        if (!["Sending", "Unknown submission", "Known job"].includes(r.state)) throw Error("Unexpected receipt")
        if (job) r.jobRef = digest(job)
        if (hashes?.length) {
          r.artifactHashes = hashes
          r.state = "Result received"
        } else if (r.jobRef) r.state = "Known job"
        else throw Error("Missing receipt")
      })
    },
    settle(id, { verified, unit, micros }) {
      return change(id, (r) => {
        if (verified !== true || !["Result received", "Settled"].includes(r.state)) throw Error("Reliable settlement required")
        const mismatch = amount(micros) > amount(r.maxMicros) || unit !== r.unit || (r.reportedMicros !== null && r.reportedMicros !== micros)
        r.state = mismatch ? "Disputed" : "Settled"
        r.reportedMicros = micros
      })
    },
  }
}
