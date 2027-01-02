import { randomUUID } from "node:crypto"
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// Where things live: this package, the pinned DSH it launches, and the
// Kriya home (DSH_HOME for every profile it boots).

/**
 * Writes `file` whole or not at all: through a temp file of this process and call (two processes
 * writing at once never share one), renamed over it; the temp is removed when either step fails.
 */
export function writeAtomic(file, data, mode = 0o600, { rename = renameSync, platform = process.platform } = {}) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  let created = false
  try {
    writeFileSync(temp, data, { mode, flag: "wx" })
    created = true
    for (let wait = 10; ; wait *= 2)
      try {
        rename(temp, file)
        break
      } catch (error) {
        // Windows refuses the rename while another process has the target open for a moment; about 0.6 s in all
        if (platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error?.code) || wait > 320) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
      }
  } catch (error) {
    if (created) rmSync(temp, { force: true })
    throw error
  }
}

export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

const require = createRequire(join(PACKAGE_ROOT, "package.json"))

export const PACKAGE = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"))

/** The client version sent as X-Kriya-Harness (plain x.y.z, as the contract requires). */
export const CLIENT_VERSION = PACKAGE.version

const DSH_PACKAGE = require.resolve("@deepseek-ai/dsh/package.json")

/** The pinned DSH version (exact, from its own package.json). */
export const DSH_VERSION = JSON.parse(readFileSync(DSH_PACKAGE, "utf8")).version

/** DSH's own launcher; booting stays DSH's ("only dsh profiles launch"). */
export const DSH_BIN = join(dirname(DSH_PACKAGE), "lib", "bin.js")

/** The Kriya home: KRIYA_HOME, else ~/.kriya. Read per call so tests can set it. */
export function kriyaHome() {
  return process.env.KRIYA_HOME || join(homedir(), ".kriya")
}

// Git sets these while it runs a hook: with them, a git started by Kriya would work on the repository
// (and write to the index) of the hook's commit, whatever folder it's started in
const GIT_LOCATION = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE"]

/** The environment for a git that Kriya runs, or a child that will run one: `base` without a surrounding git's own location, plus `more` */
export function gitEnv(more = {}, base = process.env) {
  const env = { ...base }
  for (const name of GIT_LOCATION) delete env[name]
  return { ...env, ...more }
}
