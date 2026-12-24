import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { Ajv2020 } from "ajv/dist/2020.js"

export const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")

/** A fresh, empty Kriya home for one test (never the person's ~/.kriya). */
export function freshHome() {
  const home = mkdtempSync(join(tmpdir(), "kriya-test-"))
  process.env.KRIYA_HOME = home
  return home
}

export const contract = JSON.parse(readFileSync(join(ROOT, "contract", "contract.json"), "utf8"))

// Formats are carried by patterns in the contract; strict mode would refuse
// the `format` keywords zod emits
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true })

export function route(method, path) {
  const found = contract.routes.find((r) => r.method === method && r.path === path)
  if (!found) throw new Error(`contract has no ${method} ${path}`)
  return found
}

/** @returns {string[]} schema errors, empty when valid */
export function violations(schema, value) {
  if (!schema) return value === null || value === undefined ? [] : ["expected no body"]
  const validate = ajv.compile(schema)
  return validate(value) ? [] : validate.errors.map((e) => `${e.instancePath || "/"} ${e.message}`)
}

/**
 * A file only its owner can read: mode 600 on macOS and Linux. Windows has no
 * such mode bits (the home folder's per-user permissions protect it), so there
 * the check is that the file exists.
 */
export const privateFile = (path) => (process.platform === "win32" ? statSync(path).isFile() : (statSync(path).mode & 0o777) === 0o600)

/** Ends a program a test started. One that has already ended is done: its exit is never announced again, and a test that waits for it hangs its whole run */
export const stopped = (child) =>
  child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((done) => (child.on("exit", done), child.kill("SIGTERM")))

/** A text file as written in the repository, whatever line endings a Windows checkout gave it. */
export const readText = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n")
