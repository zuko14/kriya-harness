import { spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

import { canonicalPath, safeRealpath } from "./skill-switches.js"

// What came in with the package (Harness 4.x F4-07, part of the new-package check, src/new-package.js). Before an npm or
// pnpm install, the same names are resolved in a temporary copy of the manifest and lockfile, writing only the lockfile,
// with every script off; the difference names each new package and which of them run code when installed. Python's tools
// keep a lockfile but have no such run, so theirs is compared after the install.
//
// Corepack is told not to fetch a package manager for this: one that isn't on this computer is "not looked at".
//
// Nothing of the project runs: only package.json, the lockfiles and the registry lines of .npmrc are copied, pnpm's
// hook file is ignored, and a `packageManager` field (which would fetch and start another pnpm) is removed. npm asks the
// registry with its own login, as the install would; of the environment only what npm needs goes along.
//
// shortcut: npm and pnpm only (yarn and bun aren't run this way); eight seconds in all, then "not looked at".

export const LOOK_ALL_MS = 8000
const MAX_ASKED = 40
const SPEC = /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*(?:@[\w.^~*-]+)?$/i
const URL_SAFE = /^https?:\/\/[\w.:/@~-]+$/
const KEEP_ENV = /^(?:PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_\w+|XDG_\w+|PNPM_HOME|NPM_TOKEN|NODE_AUTH_TOKEN|NODE_EXTRA_CA_CERTS|(?:HTTPS?|NO|ALL)_PROXY|npm_config_\w+|COREPACK_\w+)$/i
const NPMRC = /^\s*(?:(?:@[\w.-]+:)?registry\s*=|\/\/[^=]+:(?:_authToken|_auth|username|_password|email|always-auth|certfile|keyfile)\s*=|always-auth\s*=|strict-ssl\s*=|cafile\s*=|(?:https?-)?proxy\s*=|noproxy\s*=)/i
const LOCKS = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml"]

const read = (file) => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return ""
  }
}
const json = (text) => {
  try {
    return JSON.parse(text) ?? {}
  } catch {
    return {}
  }
}

/** "npm" or "pnpm" when the command installs with one of them, and the folder it says to do it in */
export function installer(command, workdir) {
  const tool = /(?:^|[\s;&|(])(npm|pnpm)(?:\.cmd|\.exe)?\s+(?:-[-\w]+(?:[= ]\S+)?\s+)*(?:add|install|i|in)(?=\s|$)/.exec(command)?.[1]
  if (!tool) return undefined
  const dir = /^\s*cd\s+["']?([^"'&;|]+?)["']?\s*(?:&&|;)/.exec(command)?.[1] ?? /(?:--prefix|--dir|(?<=\s)-C)[= ]["']?([^\s"']+)/.exec(command)?.[1]
  return { tool, workdir: dir ? resolve(workdir, dir) : workdir, ...(/\s(?:-g|--global)(?=\s|$)/.test(command) && { global: true }) }
}

/** The files a resolution needs, and nothing that runs: into `to` */
function copyProject(root, sub, to) {
  const manifest = (dir) => {
    const text = read(join(root, dir, "package.json"))
    if (!text) return undefined
    const { packageManager: _manager, devEngines: _engines, scripts: _scripts, ...rest } = json(text)
    mkdirSync(join(to, dir), { recursive: true })
    writeFileSync(join(to, dir, "package.json"), JSON.stringify(rest))
    return rest
  }
  const top = manifest("") ?? {}
  if (!existsSync(join(to, "package.json"))) writeFileSync(join(to, "package.json"), "{}")
  if (sub) manifest(sub)
  // Workspaces, so that their own dependencies aren't resolved away
  const listed = [...[top.workspaces?.packages ?? top.workspaces ?? []].flat(), ...[...read(join(root, "pnpm-workspace.yaml")).matchAll(/^\s*-\s*["']?([^"'\s#]+)/gm)].map((m) => m[1])]
  for (const pattern of listed.filter((p) => typeof p === "string" && !p.startsWith("!") && !p.includes(".."))) {
    const star = pattern.endsWith("/*") || pattern.endsWith("/**")
    const base = star ? pattern.replace(/\/\*+$/, "") : pattern
    let dirs = [base]
    if (star)
      try {
        dirs = readdirSync(join(root, base), { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "node_modules").map((e) => `${base}/${e.name}`)
      } catch {
        dirs = []
      }
    for (const dir of dirs.slice(0, 200)) manifest(dir)
  }
  for (const file of LOCKS) if (existsSync(join(root, file))) copyFileSync(join(root, file), join(to, file))
  // pnpm 10 would install a workspace's configDependencies and load their hooks
  const workspace = read(join(root, "pnpm-workspace.yaml"))
  if (workspace) writeFileSync(join(to, "pnpm-workspace.yaml"), workspace.replace(/^configDependencies:[\s\S]*?(?=^\S|(?![\s\S]))/m, ""))
  const rc = read(join(root, ".npmrc")).split(/\r?\n/).filter((line) => NPMRC.test(line))
  if (rc.length) writeFileSync(join(to, ".npmrc"), `${rc.join("\n")}\n`, { mode: 0o600 })
}

/** The packages of a lockfile: "name@version" → whether it says an install script (npm does; pnpm doesn't) */
export function lockedPackages(file, text) {
  const out = new Map()
  if (file === "pnpm-lock.yaml") {
    const section = /^packages:\s*$([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(text)?.[1] ?? ""
    for (const [, name, version] of section.matchAll(/^ {2}'?\/?((?:@[^/\s'"]+\/)?[^@\s'"(/]+)[@/](\d[^('":\s]*)/gm)) out.set(`${name}@${version}`, undefined)
    return out
  }
  const doc = json(text)
  for (const [path, p] of Object.entries(doc.packages ?? {})) {
    const at = path.lastIndexOf("node_modules/")
    if (at < 0 || p.link || !p.version) continue
    out.set(`${p.name ?? path.slice(at + 13)}@${p.version}`, Boolean(p.hasInstallScript))
  }
  const old = (deps) => Object.entries(deps ?? {}).forEach(([name, p]) => (out.set(`${name}@${p.version}`, false), old(p.dependencies)))
  if (!doc.packages) old(doc.dependencies)
  return out
}

/** The exit code, or why there is none; its own process group, ended whole at the time limit */
const ran = (bin, args, { cwd, env, timeoutMs }) =>
  new Promise((done) => {
    const win = process.platform === "win32"
    // npm and pnpm are .cmd files on Windows, which only a shell starts; every argument is checked above and quoted
    const child = spawn(win ? `${bin} ${args.map((a) => `"${a}"`).join(" ")}` : bin, win ? [] : args, { cwd, env, shell: win, windowsHide: true, detached: !win, stdio: ["ignore", "ignore", "pipe"] })
    let errors = ""
    let late = false
    child.stderr.on("data", (d) => errors.length < 4000 && (errors += d))
    const timer = setTimeout(() => {
      late = true
      try {
        if (win) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }).on("error", () => {})
        else process.kill(-child.pid, "SIGKILL")
      } catch {
        // It ended in between
      }
    }, timeoutMs)
    const end = (code) => (clearTimeout(timer), done({ code, late, errors }))
    child.on("error", () => end(null))
    child.on("close", end)
  })

/**
 * What installing these would bring along, or why it wasn't seen.
 * @param {{ tool: "npm" | "pnpm", specs: string[], names: string[], root: string, workdir: string, registry?: string,
 *   env?: NodeJS.ProcessEnv, timeoutMs?: number, fetchImpl?: typeof fetch }} input  registry: where new pnpm packages are asked about
 * @returns {Promise<{ added: number, scripts: string[], unseen: number, baseline: boolean } | { why: string }>}
 */
export async function cameAlong({ tool, specs, names, root, workdir, global = false, registry, elsewhere, env = process.env, timeoutMs = LOOK_ALL_MS, fetchImpl = fetch }) {
  const deadline = Date.now() + timeoutMs
  if (!specs.length || !specs.every((s) => SPEC.test(s))) return { why: "a name or version in the command isn't a plain one" }
  if (elsewhere && !URL_SAFE.test(elsewhere)) return { why: "the registry address in the command isn't a plain one" }
  // A global install has nothing to do with this project's lockfile: it is resolved on its own
  const sub = global ? "" : relative(safeRealpath(root), canonicalPath(workdir))
  if (sub.startsWith("..")) return { why: "it installs outside this project" }
  const dir = mkdtempSync(join(tmpdir(), "kriya-lock-"))
  try {
    if (global) {
      copyProject(dir, "", dir)
      const rc = read(join(root, ".npmrc")).split(/\r?\n/).filter((line) => NPMRC.test(line))
      if (rc.length) writeFileSync(join(dir, ".npmrc"), `${rc.join("\n")}\n`, { mode: 0o600 })
    } else copyProject(root, sub, dir)
    const kept = Object.fromEntries(Object.entries(env).filter(([key]) => KEEP_ENV.test(key)))
    const lockName = tool === "pnpm" ? "pnpm-lock.yaml" : existsSync(join(dir, "npm-shrinkwrap.json")) ? "npm-shrinkwrap.json" : "package-lock.json"
    const had = read(join(dir, lockName)) || (tool === "npm" && !global ? read(join(root, "node_modules", ".package-lock.json")) : "")
    const workspaceRoot = tool === "pnpm" && !sub && existsSync(join(dir, "pnpm-workspace.yaml"))
    const args =
      tool === "npm"
        ? ["install", ...specs, "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--git=git", "--fetch-retries=0", "--loglevel=error", ...(elsewhere ? [`--registry=${elsewhere}`] : [])]
        : ["add", ...specs, "--lockfile-only", "--ignore-scripts", "--ignore-pnpmfile", "--config.manage-package-manager-versions=false", "--fetch-retries=0", ...(workspaceRoot ? ["-w"] : []), ...(elsewhere ? [`--registry=${elsewhere}`] : [])]
    const r = await ran(tool, args, { cwd: join(dir, sub), env: { ...kept, npm_config_ignore_scripts: "true", COREPACK_ENABLE_PROJECT_SPEC: "0", COREPACK_ENABLE_NETWORK: "0", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", CI: "true" }, timeoutMs: deadline - Date.now() })
    if (r.late) return { why: `resolving it took over ${Math.round(timeoutMs / 1000)} seconds` }
    if (r.code !== 0) return { why: r.code === null ? `${tool} couldn't be started` : /corepack/i.test(r.errors) ? `${tool} isn't on this computer yet (Corepack would have to download it)` : /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ECONNRESET|network/i.test(r.errors) ? "the registry couldn't be reached" : /E401|E403|ERR_PNPM_FETCH_40[13]/.test(r.errors) ? "the registry refused the login" : `${tool} couldn't resolve it` }
    const now = lockedPackages(lockName, read(join(dir, lockName)))
    if (!now.size) return { why: `${tool} wrote no lockfile` }
    const before = lockedPackages(lockName, had)
    const added = [...now].filter(([key]) => !before.has(key) && !names.includes(key.slice(0, key.lastIndexOf("@"))))
    const scripts = added.filter(([, script]) => script).map(([key]) => key)
    // pnpm's lockfile doesn't say which run code: the registry does, one version at a time, in the time that is left
    const unknown = added.filter(([, script]) => script === undefined).map(([key]) => key)
    let unseen = Math.max(0, unknown.length - MAX_ASKED)
    await Promise.all(
      unknown.slice(0, MAX_ASKED).map(async (key) => {
        const at = key.lastIndexOf("@")
        try {
          const response = await fetchImpl(`${elsewhere ?? registry}/${key.slice(0, at).replace("/", "%2f")}/${encodeURIComponent(key.slice(at + 1))}`, { headers: { accept: "application/json" }, credentials: "omit", signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) })
          if (!response.ok) return void unseen++
          const doc = await response.json()
          if (doc.hasInstallScript || ["preinstall", "install", "postinstall"].some((s) => doc.scripts?.[s])) scripts.push(key)
        } catch {
          unseen++
        }
      })
    )
    return { added: added.length, scripts: scripts.sort(), unseen, baseline: before.size > 0 }
  } catch (error) {
    return { why: String(error?.message ?? error).slice(0, 120) }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

/* ───────────────── Python, after the install ───────────────── */

const PY_LOCKS = ["uv.lock", "poetry.lock", "pdm.lock", "Pipfile.lock"]

/** name@version → whether it has no wheel, so it is built on this computer (not known from Pipfile.lock) */
export function pythonLocked(file, text) {
  if (file === "Pipfile.lock") return new Map(Object.values(json(text)).flatMap((group) => Object.entries(group ?? {}).flatMap(([name, p]) => (typeof p?.version === "string" ? [[`${name}@${p.version.replace(/^==/, "")}`, undefined]] : []))))
  return new Map(
    text.split(/^\[\[package\]\]\s*$/m).slice(1).flatMap((block) => {
      const name = /^name = "([^"]+)"/m.exec(block)?.[1]
      const version = /^version = "([^"]+)"/m.exec(block)?.[1]
      // A package of this project itself is no download
      if (!name || !version || /^source = \{\s*(?:editable|virtual|directory)\b/m.test(block)) return []
      const files = /^(?:sdist = |wheels = |files = )/m.test(block)
      return [[`${name}@${version}`, files ? !/\.whl\b/.test(block) : undefined]]
    })
  )
}

/** The Python lockfiles of a project folder, as they are now */
export const pythonSnapshot = (folders) => folders.flatMap((dir) => PY_LOCKS.map((file) => ({ path: join(dir, file), file, text: read(join(dir, file)) })))

/** What the install added, from the lockfiles before and after: { added, builds } or why not */
export function pythonCameAlong(before, names) {
  let added = 0
  const builds = []
  let changed = false
  for (const { path, file, text } of before) {
    const now = read(path)
    if (now === text) continue
    changed = true
    const had = pythonLocked(file, text)
    for (const [key, built] of pythonLocked(file, now)) {
      if (had.has(key) || names.includes(key.slice(0, key.lastIndexOf("@")).toLowerCase().replace(/[-_.]+/g, "-"))) continue
      added++
      if (built) builds.push(key)
    }
  }
  return changed ? { added, builds: builds.sort() } : { why: before.some((b) => b.text) ? "no lockfile changed" : "this project has no Python lockfile" }
}
