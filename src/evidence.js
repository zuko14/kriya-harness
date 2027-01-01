import { createHash } from "node:crypto"
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
export const canonical = (value) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  )
export const hash = (value) => digest(canonical(value))
export const identity = (root) => digest(realpathSync.native(root))

export function evidence(project, fields, inputs, state, reason) {
  const subject = { v: 1, toolVersion: "h41.1", project, inputs, ...fields }
  return JSON.parse(canonical({ ...subject, subjectHash: hash(subject), observedAt: new Date().toISOString(), state, reason }))
}

// Compare the entire recomputed record, except for the observation time.
export function current(saved, fresh) {
  return (
    fresh.state === "pass" &&
    saved?.state === "pass" &&
    typeof saved.observedAt === "string" &&
    Number.isFinite(Date.parse(saved.observedAt)) &&
    new Date(saved.observedAt).toISOString() === saved.observedAt &&
    Date.parse(saved.observedAt) <= Date.now() &&
    canonical({ ...saved, observedAt: fresh.observedAt }) === canonical(fresh)
  )
}

export function localName(name) {
  if (
    typeof name !== "string" ||
    name.length > 1024 ||
    /[\\:\x00-\x1f]/.test(name) ||
    name.split("/").some((p) => !p || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p) || /[. ]$/.test(p) || /^\.git$/i.test(p))
  )
    throw new RangeError("Unsafe local path")
  return name
}

// No following links, devices, ambiguous spellings or multiply linked files.
export function localBytes(root, name, optional = false, limit = 1024 * 1024) {
  const base = realpathSync.native(root)
  let path = base
  for (const part of localName(name).split("/")) {
    const folded = part.normalize().toLowerCase()
    const names = readdirSync(path).filter((n) => n.normalize().toLowerCase() === folded)
    if (!names.length && optional) return undefined
    if (names.length !== 1 || names[0] !== part) throw new RangeError("Missing or ambiguous file")
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink() || realpathSync.native(path) !== path) throw new RangeError("Linked file")
  }
  const before = lstatSync(path)
  if (!before.isFile() || before.size > limit || before.nlink !== 1) throw new RangeError("Unsafe file")
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = fstatSync(fd)
    if (st.ino !== before.ino || st.dev !== before.dev || realpathSync.native(path) !== resolve(base, name)) throw new RangeError("File moved")
    const bytes = Buffer.alloc(before.size + 1)
    let n = 0
    while (n < bytes.length) {
      const count = readSync(fd, bytes, n, bytes.length - n, null)
      if (!count) break
      n += count
    }
    if (n !== before.size) throw new RangeError("File changed")
    return bytes.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}
