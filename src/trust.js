import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { kriyaHome } from "./paths.js"
import { canonicalPath } from "./skill-switches.js"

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

// Canonical key so Windows 8.3 short paths (RUNNER~1), symlinks and letter case match projectRoot(cwd)
const trustKey = (path) => {
  const key = canonicalPath(path)
  return process.platform === "win32" ? key.toLowerCase() : key
}

/** The file's text when its bytes are the ones the person trusted, else null: what is used is what was compared */
export function trustedText(path, home = kriyaHome()) {
  let bytes
  try {
    bytes = readFileSync(path)
  } catch {
    return null
  }
  const hash = sha256(bytes)
  const files = readTrust(home).files
  const key = canonicalPath(path)
  return files[key] === hash || (process.platform === "win32" && Object.entries(files).some(([k, v]) => v === hash && k.toLowerCase() === trustKey(path))) ? bytes.toString("utf8") : null
}

/** Whether the file's bytes right now are the ones the person trusted */
export const isTrusted = (path, home = kriyaHome()) => trustedText(path, home) !== null

/** The person trusts the file as it is now (CLI or the Hooks page; no tool calls this) */
export function trust(path, home = kriyaHome()) {
  const hash = fileHash(path)
  if (!hash) throw new Error(`Can't read ${path}.`)
  const value = readTrust(home)
  value.files[canonicalPath(path)] = hash
  writeTrust(value, home)
  return hash
}

export function untrust(path, home = kriyaHome()) {
  const value = readTrust(home)
  const key = canonicalPath(path)
  delete value.files[key]
  if (process.platform === "win32") for (const k of Object.keys(value.files)) if (k.toLowerCase() === key.toLowerCase()) delete value.files[k]
  writeTrust(value, home)
}
