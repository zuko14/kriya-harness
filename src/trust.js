import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { kriyaHome } from "./paths.js"

// Trust by hash (Harness 3.0 HX14, HXD-12; Kriya-Tavi docs/kriya-harness/upgrade_3.0/CONNECTIVITY.md §1).
// A file of the person's commands (hooks) runs only while the sha256 of its exact bytes is in
// ~/.kriya/trust/hooks.json. Any change, by the person or by the agent's edit tool, makes it untrusted
// until the person trusts it again (`kriya hooks trust`, the Hooks page). Keyguard refuses tool reads and
// writes of ~/.kriya/trust, so an agent can edit a hooks file but never make its own edit run.

export const trustFile = (home = kriyaHome()) => join(home, "trust", "hooks.json")

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

/** The sha256 of a file's bytes, or null when it can't be read */
export function fileHash(path) {
  try {
    return sha256(readFileSync(path))
  } catch {
    return null
  }
}

function readTrust(home) {
  try {
    const value = JSON.parse(readFileSync(trustFile(home), "utf8"))
    return value && typeof value === "object" && value.files && typeof value.files === "object" ? value : { version: 1, files: {} }
  } catch {
    return { version: 1, files: {} }
  }
}

function writeTrust(value, home) {
  const file = trustFile(home)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

/** Whether the file's bytes right now are the ones the person trusted */
export function isTrusted(path, home = kriyaHome()) {
  const hash = fileHash(path)
  return Boolean(hash) && readTrust(home).files[resolve(path)] === hash
}

/** The person trusts the file as it is now (CLI or the Hooks page; no tool calls this) */
export function trust(path, home = kriyaHome()) {
  const hash = fileHash(path)
  if (!hash) throw new Error(`Can't read ${path}.`)
  const value = readTrust(home)
  value.files[resolve(path)] = hash
  writeTrust(value, home)
  return hash
}

export function untrust(path, home = kriyaHome()) {
  const value = readTrust(home)
  delete value.files[resolve(path)]
  writeTrust(value, home)
}
