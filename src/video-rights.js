import { createHash } from "node:crypto"
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { pixelsOf, sniff } from "./connector-media.js"
import { kriyaHome } from "./paths.js"
import { privateDir, sidecar } from "./private-sidecar.js"
import { VideoError, one, projectFolder } from "./video-store.js"

const fail = (message) => {
  throw new VideoError(message)
}
const canonical = (value) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  )
const digest = (value) =>
  createHash("sha256")
    .update(Buffer.isBuffer(value) ? value : canonical(value))
    .digest("hex")
const date = (s) => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
const text = (s = "") => (typeof s === "string" && s.length <= 256 && !/[\x00-\x1f]/.test(s) ? s.trim() : fail("Expected a short text field."))
const list = (a = []) => (Array.isArray(a) && a.length <= 50 ? [...new Set(a.map(text).filter(Boolean))].sort() : fail("Expected a short list."))
function page(raw) {
  if (!raw) return ""
  const u = URL.parse(text(raw))
  if (!u || u.protocol !== "https:") fail("Use an HTTPS source page.")
  return u.origin + u.pathname
}

// Only explicit selections from project footage. Catalogue paths are ignored.
function original(folder, file) {
  if (typeof file !== "string" || !/^footage\/[^/\\:\0]{1,200}\.(png|jpe?g|webp|gif)$/i.test(file)) fail("Choose a local photograph in footage.")
  const path = join(folder, file)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(path) !== path || stat.size > 16 * 1024 * 1024)
    fail("Choose a regular local photograph up to 16 MiB.")
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = fstatSync(fd)
    if (s.ino !== stat.ino || s.dev !== stat.dev || s.size !== stat.size) fail("The original changed.")
    const bytes = readFileSync(fd)
    const kind = sniff(bytes)
    const [w, h] = pixelsOf(bytes, kind) ?? []
    if (!w || !h || w * h > 50000000 || bytes.length !== s.size || !["png", "jpg", "webp", "gif"].includes(kind))
      fail("Unsupported image bytes or dimensions.")
    return digest(bytes)
  } finally {
    closeSync(fd)
  }
}

function normalize(input, file, folder) {
  const item = {}
  for (const key of [
    "originKind",
    "sourceId",
    "creator",
    "place",
    "event",
    "licenseRef",
    "termsDigest",
    "expires",
    "credit",
    "releaseState",
    "publicationDate",
  ])
    item[key] = text(input[key])
  if (!item.sourceId || !["agency", "licensed", "owned", "generated", "page"].includes(item.originKind))
    fail("Identify each local catalogue item by source ID and origin.")
  if (input.generated !== undefined && typeof input.generated !== "boolean") fail("Specify whether the image was generated.")
  if (input.generated && item.originKind !== "page") item.originKind = "generated"
  item.canonicalPage = page(input.canonicalPage)
  item.captureWindow = Array.isArray(input.captureWindow) && input.captureWindow.length === 2 ? input.captureWindow.map(text) : ["", ""]
  item.permittedUses = list(input.permittedUses)
  item.territories = list(input.territories)
  item.file = file ?? null
  item.assetHash = file ? original(folder, file) : null
  item.review = digest(item)
  return { ...item, approvals: [] }
}
function byAsset(items) {
  const groups = new Map()
  for (const a of items) {
    if (!a.assetHash) continue
    const terms = digest([
      a.licenseRef, a.termsDigest, a.permittedUses, a.territories, a.expires, a.releaseState, a.credit,
      a.creator, a.place, a.captureWindow, a.event, a.originKind === "generated",
    ])
    if (!groups.has(a.assetHash)) groups.set(a.assetHash, { terms, ids: [], conflict: false })
    const group = groups.get(a.assetHash)
    group.ids.push(a.sourceId)
    if (terms !== group.terms) group.conflict = true
  }
  return groups
}
function inspect(a, groups) {
  const group = groups.get(a.assetHash)
  const issues = []
  if (!a.assetHash || a.originKind === "page") issues.push("Lead only")
  if (group?.conflict) issues.push("Conflicting records for identical bytes")
  const [from, to] = a.captureWindow
  if (!date(from) || !date(to) || from > to || (a.publicationDate && (!date(a.publicationDate) || a.publicationDate < from)))
    issues.push("Missing or conflicting dates")
  if (
    !a.creator ||
    !a.place ||
    !a.event ||
    !a.licenseRef ||
    !a.credit ||
    !a.permittedUses.length ||
    !a.territories.length ||
    !/^[a-f0-9]{64}$/.test(a.termsDigest)
  )
    issues.push("Incomplete provenance or terms")
  if (!["cleared", "not-required"].includes(a.releaseState)) issues.push("Release unresolved")
  if (!date(a.expires) || a.expires < new Date().toISOString().slice(0, 10)) issues.push("Expired or missing expiry")
  return { duplicate: group?.ids.filter((id) => id !== a.sourceId) ?? [], issues }
}
function matches(a, q = {}) {
  for (const k of ["from", "to"]) if (q[k] && !date(text(q[k]))) fail("Use ISO dates.")
  return (
    ["creator", "place", "event", "sourceId"].every((k) => a[k].toLowerCase().includes(text(q[k]).toLowerCase())) &&
    (!q.from || a.captureWindow[1] >= q.from) &&
    (!q.to || (a.captureWindow[0] && a.captureWindow[0] <= q.to))
  )
}
function evaluate(store, p, b) {
  const { action } = b
  if (Buffer.byteLength(JSON.stringify(b)) > 1024 * 1024) fail("Rights request too large.")
  const data = store.read() ?? { v: 1, projectId: p.id, folderHash: digest(p.folder), items: [] }
  if (data.v !== 1 || data.projectId !== p.id || data.folderHash !== digest(p.folder) || !Array.isArray(data.items) || data.items.length > 500)
    fail("Invalid rights register.")
  const { items } = data
  if (new Set(items.map((a) => a.sourceId)).size !== items.length) fail("Ambiguous source IDs.")
  for (const { approvals, review, ...item } of items) if (review !== digest(item) || !Array.isArray(approvals)) fail("Damaged source record.")
  if (action === "import") {
    let originals = 0
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 100 || Buffer.byteLength(JSON.stringify(b.items)) > 512 * 1024)
      fail("Select up to 100 catalogue entries.")
    const seen = new Set()
    for (const input of b.items) {
      const id = text(input.sourceId)
      if (seen.has(id)) fail("Duplicate source ID.")
      seen.add(id)
      const i = items.findIndex((a) => a.sourceId === id)
      const selected = Object.hasOwn(b.originals ?? {}, id)
      const file = selected ? b.originals[id] : items[i]?.file
      if (file && ++originals > 12) fail("Select up to 12 photographs per import.")
      const item = normalize(input, file, p.folder)
      if (!selected && i >= 0 && item.assetHash !== items[i].assetHash) fail("Select the changed original again.")
      if (i < 0) items.push(item)
      else items[i] = item
    }
    if (items.length > 500) fail("The catalogue is full.")
  }
  const groups = byAsset(items)
  if (["search", "import"].includes(action)) {
    if (action === "import") {
      // Removing the other record later must not revive a disputed approval.
      for (const a of items) if (groups.get(a.assetHash)?.conflict) a.approvals = []
      store.write(data)
    }
    return { items: items.filter((a) => action === "import" || matches(a, b.query)).map((a) => ({ ...a, ...inspect(a, groups) })) }
  }
  const ids = list(b.ids)
  if (!ids.length || ids.length > 12 || ids.length !== b.ids.length) fail("Select distinct sources.")
  const selected = ids.map((id) => items.find((a) => a.sourceId === id) ?? fail("Unknown source."))
  if (action === "delete") {
    if (b.confirm !== true || b.review !== selected[0].review || ids.length !== 1) fail("Review the affected variants first.")
    data.items = items.filter((a) => !selected.includes(a))
    if (data.items.length) store.write(data)
    else store.remove()
    return { deleted: ids }
  }
  if (!["approve", "pack"].includes(action)) fail("Unknown source action.")
  const s = b.scope ?? {}
  const scope = { realEvent: s.realEvent }
  for (const key of ["variant", "event", "channel", "use", "territory"]) scope[key] = text(s[key]) || fail("Complete the variant scope.")
  if (typeof scope.realEvent !== "boolean" || !["commercial", "editorial"].includes(scope.use)) fail("Specify the use and event requirement.")
  const policyHash = digest(scope)
  const inputHashes = selected.map((a) => a.review)
  const receipt = {
    v: 1,
    project: p.id,
    subjectHash: digest([inputHashes, policyHash]),
    inputs: inputHashes,
    toolVersion: 1,
    observedAt: Date.now(),
    projectId: p.id,
    kind: "rights",
    id: scope.variant,
    inputHashes,
    policyHash,
    toolBuild: 1,
    createdAt: Date.now(),
    outputHashes: [],
    parentIds: ids,
  }
  const block = (reason, state = "fail") => ({ ...receipt, state, reason, credits: [] })
  const credits = []
  for (const a of selected) {
    const { issues } = inspect(a, groups)
    if (issues.length) return block(issues.join(". "))
    if (scope.realEvent && a.originKind === "generated") return block("Generated image in a real event")
    if (scope.event !== a.event || !a.permittedUses.includes(scope.use) || !a.territories.includes(scope.territory))
      return block("Event, use or territory mismatch")
    try {
      if (original(p.folder, a.file) !== a.assetHash) return block("Original changed", "stale")
    } catch {
      return block("Original unavailable", "unknown")
    }
    const decision = (reviewer) => digest([p.id, a.review, policyHash, reviewer, 1])
    if (action === "approve") {
      if (ids.length !== 1 || b.confirm !== true || !text(b.reviewer) || b.review !== a.review)
        return block("Review the current original and terms", "unknown")
      const reviewer = text(b.reviewer)
      a.approvals = a.approvals.filter((x) => x.variant !== scope.variant)
      if (a.approvals.length >= 50) fail("Too many variants for this source.")
      a.approvals.push({
        ...receipt,
        variant: scope.variant,
        reviewer,
        decisionHash: decision(reviewer),
        state: "pass",
        reason: "Confirmed by reviewer",
        outputHashes: [a.assetHash],
      })
      store.write(data)
    } else if (
      !a.approvals.some(
        (x) =>
          x.v === 1 &&
          x.toolBuild === 1 &&
          x.projectId === p.id &&
          x.outputHashes?.[0] === a.assetHash &&
          x.inputHashes?.[0] === a.review &&
          x.state === "pass" &&
          x.variant === scope.variant &&
          x.policyHash === policyHash &&
          x.decisionHash === decision(x.reviewer)
      )
    )
      return block("Review required for this scope", "unknown")
    credits.push(a.credit)
  }
  return { ...receipt, state: "pass", reason: "Confirmed terms match", credits, outputHashes: [digest(credits)] }
}

export function videoRights(b, home = kriyaHome()) {
  const p = one("projects", b.project, home)
  try {
    if (projectFolder(p.folder, home) !== p.folder) fail("Project folder changed.")
    const store = sidecar(privateDir(home, "video-rights", digest([p.id, p.folder])), "sources")
    return store.locked(() => evaluate(store, p, b))
  } catch (error) {
    if (error instanceof VideoError) throw error
    fail("Check the original, catalogue and private storage permissions. Another window may be using this register.")
  }
}
