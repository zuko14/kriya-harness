import { lstatSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { digest, evidence, hash, localBytes } from "./evidence.js"
import { isNever, readNever, wallAround } from "./never-send.js"
import { kriyaHome } from "./paths.js"

const refusal = "No proven file wall. Use an in-process read of an allowed project file."
const writers = new Map()
const overlaps = (root, path) => {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)
}

// Track dispatch through completion. A caller can report additional writers,
// but cannot clear another dispatch's lease.
export function beginWriter(key, root) {
  writers.set(key, realpathSync.native(root))
}
export const endWriter = (key) => writers.delete(key)
export function writerAt(root) {
  if (!writers.size) return false
  const path = realpathSync.native(root)
  return [...writers.values()].some((w) => overlaps(w, path) || overlaps(path, w))
}

function assess({ root, home, operationClass, policy, writerState }, list, wallKind) {
  const project = digest(realpathSync.native(root))
  const coveredRoots = list.map((p) => digest(resolve(p))).sort()
  const config = ["git", "release", "check"].includes(operationClass)
  const writer = writerAt(root) ? "active" : writerState === undefined ? "none" : writerState === "none" ? "none" : "unverified"
  const reason =
    config && (writer !== "none" || operationClass === "git")
      ? "This operation needs an immutable reviewed snapshot isolated from writers."
      : list.length && wallKind === "none"
        ? refusal
        : ""
  return evidence(
    project,
    {
      operationClass: ["shell", "git", "release", "check", "external"].includes(operationClass) ? operationClass : "external",
      wallKind,
      coveredRoots,
      writerState: writer,
      configScope: config ? "project" : "none",
    },
    [hash([policy ?? null, home ?? kriyaHome(), process.platform]), hash(coveredRoots)],
    reason ? "fail" : "pass",
    reason || "preflight satisfied"
  )
}
export function executionProof(options) {
  return assess(options, readNever(options.home), "none")
}

// Only the actual launch vector from the host's confiner can establish a
// wall. A runner name, claimed sandbox mode or earlier receipt cannot.
export function confinedExecution(confined, options) {
  const list = readNever(options.home)
  if (!list.length) return confined
  if (!Array.isArray(confined?.argv)) throw Error(refusal)
  const [runner, ...args] = confined.argv
  const mac = process.platform === "darwin" && runner === "/usr/bin/sandbox-exec" && args[0] === "-p" && typeof args[1] === "string" && args.length >= 3
  const linux = process.platform === "linux" && runner === "/usr/bin/bwrap" && args.indexOf("--") >= 0 && args.indexOf("--") < args.length - 1
  if (!mac && !linux) throw Error(refusal)
  const binary = lstatSync(runner, { throwIfNoEntry: false })
  if (!binary?.isFile() || binary.uid !== 0 || binary.mode & 0o022) throw Error(refusal)
  for (const file of list) {
    const info = lstatSync(file)
    if (realpathSync.native(file) !== file || /[\r\n]/.test(file) || !(info.isDirectory() || (info.isFile() && info.nlink === 1))) throw Error(refusal)
  }
  const launch = wallAround(confined, list)
  const proof = assess(options, list, mac ? "sandbox-exec" : "bubblewrap")
  if (launch === confined) throw Error(refusal)
  if (proof.state !== "pass") throw Error(proof.reason)
  return launch
}

export function readAllowed({ root, home = kriyaHome() }, name) {
  const base = realpathSync.native(root)
  if (typeof name !== "string" || /^[\\/]{2}/.test(name) || name.split(/[\\/]/).includes("..")) throw Error(refusal)
  if (isAbsolute(name)) {
    if (!overlaps(base, name)) throw Error(refusal)
    name = relative(base, name)
  }
  name = name.split(sep).join("/")
  const path = join(base, name)
  if (name.split("/").some((p) => /^\.kriya$/i.test(p))) throw Error(refusal)
  if (overlaps(resolve(home), path) || isNever(path, readNever(home))) throw Error(refusal)
  const data = localBytes(base, name, false, 64 * 1024)
  if (data.includes(0) || isNever(path, readNever(home))) throw Error(refusal)
  return new TextDecoder("utf8", { fatal: true }).decode(data)
}
