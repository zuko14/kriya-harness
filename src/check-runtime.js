import { spawnSync } from "node:child_process"
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path"
import { executionProof } from "./execution-proof.js"
import { current, digest, evidence, hash, identity, localBytes } from "./evidence.js"
import { readRecipe, RECIPE_FILE } from "./ready.js"

const families = {
  node: [
    ["package.json", ".nvmrc", ".node-version"],
    ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"],
  ],
  python: [
    ["pyproject.toml", ".python-version"],
    ["uv.lock", "poetry.lock", "Pipfile.lock"],
  ],
  rustc: [["Cargo.toml", "rust-toolchain.toml"], ["Cargo.lock"]],
}
const inside = (root, path) => {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)
}
const requireProof = (ok, reason) => {
  if (!ok) throw new RangeError(reason)
}

// Literal subset only. Pins compare the supplied components, lower bounds
// zero-fill omitted components. Cargo's rust-version is a minimum.
function constraint(file, text) {
  if (file.startsWith(".")) return text.trim()
  if (file === "package.json") {
    const pkg = JSON.parse(text)
    requireProof(pkg && typeof pkg === "object" && !Array.isArray(pkg), "invalid manifest")
    requireProof(pkg.engines === undefined || (pkg.engines && typeof pkg.engines === "object" && !Array.isArray(pkg.engines)), "unsupported engines")
    return pkg.engines?.node
  }
  const [section, key] =
    file === "Cargo.toml" ? ["package", "rust-version"] : file === "pyproject.toml" ? ["project", "requires-python"] : ["toolchain", "channel"]
  let table, value
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    if (line.startsWith("[")) table = line.match(/^\[([\w.-]+)\]\s*(?:#.*)?$/)?.[1]
    if (!line.includes(key)) continue
    const matched = line.match(/^([\w-]+)\s*=\s*(["'])([^"']+)\2\s*(?:#.*)?$/)
    requireProof(table === section && matched?.[1] === key && value === undefined, "unsupported manifest")
    value = (file === "Cargo.toml" ? ">=" : "") + matched[3]
  }
  requireProof(file !== "rust-toolchain.toml" || value, "unsupported toolchain")
  return value
}
function accepts(raw, version) {
  const pin = typeof raw === "string" && /^(>=|==|=)?\s*v?(\d{1,5}(?:\.\d{1,5}){0,2})$/.exec(raw)
  requireProof(pin, "unsupported runtime range")
  const actual = version.split(".").map(Number),
    wanted = pin[2].split(".").map(Number)
  if (pin[1] !== ">=") return wanted.every((v, i) => v === actual[i])
  for (let i = 0; i < 3; i++) {
    const delta = actual[i] - (wanted[i] ?? 0)
    if (delta) return delta > 0
  }
  return true
}

// Never execute a project-supplied version manager, or rewrite the approved command.
export function missingManager(root, command, env) {
  const manager = /^\s*(pnpm|yarn|npm)(?:\s|$)/.exec(command)?.[1]
  if (!manager || !root) return
  let pin
  try {
    pin = localBytes(root, ".node-version", true, 64)?.toString().trim()
  } catch {
    return // No trustworthy literal pin. The existing approved shell still decides.
  }
  if (!/^v?\d{1,3}(?:\.\d{1,5}){0,2}$/.test(pin) || accepts(pin, process.versions.node)) return
  const path = env.PATH ?? Object.entries(env).find(([name]) => name.toLowerCase() === "path")?.[1]
  const suffixes = process.platform === "win32" ? [".cmd", ".exe", ".bat", ".ps1", ""] : [""]
  if (!path || path.split(delimiter).some(dir => !isAbsolute(dir) || suffixes.some(ext => existsSync(join(dir, manager + ext))))) return
  const [major, minor = 0] = pin.replace(/^v/, "").split(".").map(Number)
  // Keep in sync with MIN_NODE in src/doctor.js / package.json engines.node
  const fitsKriya = major > 24 || (major === 24 && minor >= 9)
  if (fitsKriya) {
    return `${manager} is missing from the launch PATH (Node ${process.versions.node}). The project pins Node ${pin}. Check fnm exec --using=${pin} -- ${manager} --version, then start Kriya from a shell with that runtime and retry the confirmed check.`
  }
  const parts = command.split(/\s*&&\s*/).map((part) => part.trim())
  const safeWrap = parts.every((part) => !/[|&;()"`'$\\]/.test(part) && new RegExp(`^${manager}(?:\\s|$)`).test(part))
  const fix = safeWrap
    ? `kriya verify use "${parts.map((part) => `fnm exec --using=${pin} -- ${part}`).join(" && ")}"`
    : `kriya verify use (wrap each ${manager} command with fnm exec --using=${pin} -- ${manager} …)`
  return `${manager} is missing from the launch PATH (Node ${process.versions.node}). The project pins Node ${pin}, which is older than Kriya needs (24.9+). Keep Kriya on Node ${process.versions.node}, check fnm exec --using=${pin} -- ${manager} --version, then update this project's check with ${fix}.`
}

function binary(executable, root) {
  requireProof(
    typeof executable === "string" && isAbsolute(executable) && !/^[\\/]{2}|[\r\n]|\.(?:bat|cmd|ps1|sh)$/i.test(executable),
    "absolute native executable required"
  )
  const file = realpathSync.native(executable)
  const st = lstatSync(file)
  requireProof(
    !inside(root, file) &&
      !inside(root, executable) &&
      st.isFile() &&
      st.size < 256 * 1024 * 1024 &&
      !/rustup|[\\/]shims[\\/]/i.test(file) &&
      (process.platform === "win32" ? /\.exe$/i.test(file) : !(st.mode & 0o022)),
    "untrusted executable"
  )
  const bytes = readFileSync(file)
  requireProof(/^(?:7f454c46|cffaedfe|feedfacf|cafebabe|cafebabf|4d5a)/.test(bytes.subarray(0, 4).toString("hex")), "opaque shim")
  return { file, exeHash: digest(bytes) }
}

// Called only by the person's confirmCheck. Pin the target as well as its bytes.
export function approveRuntime(root, { executable, runner, policy = "existing-shell" }) {
  const { file, exeHash } = binary(executable, realpathSync.native(root))
  requireProof(Object.hasOwn(families, runner) && typeof policy === "string" && policy.length <= 100, "unsupported runner")
  return { executable: file, runner, policy, exeHash }
}

function inspect({ root, cwd, command, runtime, owner = root }) {
  const fields = { manifestHashes: {}, runner: "unknown", policy: hash(runtime?.policy ?? "existing-shell") }
  const result = (state, reason, launch) => ({ proof: evidence(fields.rootId ?? hash(null), fields, [hash(fields)], state, reason), launch })
  try {
    root = realpathSync.native(root)
    cwd = realpathSync.native(cwd)
    fields.rootId = identity(root)
    fields.owner = identity(owner)
    fields.platform = process.platform
    fields.cwd = identity(cwd)
    const { runner, executable } = runtime ?? {}
    requireProof(typeof command === "string", "missing command")
    requireProof(inside(root, cwd) && Object.hasOwn(families, runner), "unapproved package or runner")
    fields.runner = runner
    const [name, ...argv] = command.split(/ +/)
    requireProof(
      command.length <= 4096 &&
        argv.every((a) => /^[\w./=:+-]+$/.test(a)) &&
        ((runner === "node" && name === "node" && argv[0] === "--test") ||
          (runner === "python" && /^python3?$/.test(name) && argv[0] === "-m" && ["pytest", "unittest"].includes(argv[1])) ||
          (runner === "rustc" && name === "rustc" && argv[0] === "--test")),
      "opaque or unsupported check"
    )
    fields.argvHash = hash([command, ...argv])
    const locks = {},
      ranges = []
    const [manifests, lockfiles] = families[runner]
    for (let dir = cwd, depth = 0; ; dir = dirname(dir)) {
      requireProof(++depth <= 32, "package depth exhausted")
      for (const file of [...manifests, ...lockfiles]) {
        const bytes = localBytes(dir, file, true, 4 * 1024 * 1024)
        if (!bytes) continue
        const key = hash([depth, file])
        if (lockfiles.includes(file)) locks[key] = digest(bytes)
        else {
          fields.manifestHashes[key] = digest(bytes)
          const value = constraint(file, new TextDecoder("utf8", { fatal: true }).decode(bytes))
          if (value !== undefined) ranges.push(value)
        }
      }
      if (dir === root) break
    }
    fields.lockHash = hash(locks)
    requireProof(ranges.length, "no literal runtime constraint")
    const recipe = localBytes(root, RECIPE_FILE, true, 16384)
    if (owner !== root) localBytes(owner, RECIPE_FILE, true, 16384)
    fields.recipeHash = recipe ? digest(recipe) : null
    const approved = readRecipe(owner)
    requireProof(
      (!approved && !recipe) || (approved?.confirmed && !approved.error && digest(approved.text) === fields.recipeHash),
      "reconfirm the worktree recipe"
    )
    requireProof(owner === root || !recipe, "linked recipe requires a prepared worktree")
    const { file, exeHash } = binary(executable, root)
    fields.exeHash = exeHash
    fields.executable = digest(file)
    requireProof(!runtime.exeHash || (runtime.exeHash === exeHash && file === executable), "reconfirm the executable")
    requireProof(!inside(realpathSync.native(owner), file) && !/['\r\n]/.test(file), "unsafe executable path")
    if (runner === "rustc") requireProof(lstatSync(file).nlink === 1 && !/[\\/]\.cargo[\\/]bin/i.test(file), "opaque Rust proxy")
    requireProof(!inside(root, realpathSync.native(tmpdir())), "no isolated probe directory")
    const probeDir = mkdtempSync(join(tmpdir(), "kriya-probe-"))
    try {
      requireProof(!inside(root, realpathSync.native(probeDir)), "no isolated probe directory")
      const env = { PATH: "", HOME: probeDir, PYTHONNOUSERSITE: "1", RUSTUP_AUTO_INSTALL: "0", CARGO_NET_OFFLINE: "true" }
      if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot
      const probe = spawnSync(file, runner === "python" ? ["-I", "-S", "--version"] : ["--version"], {
        cwd: probeDir,
        env,
        encoding: "utf8",
        timeout: 3000,
        maxBuffer: 4096,
        windowsHide: true,
        killSignal: "SIGKILL",
      })
      const pattern = { node: /^v(\d+\.\d+\.\d+)$/, python: /^Python (\d+\.\d+\.\d+)$/, rustc: /^rustc (\d+\.\d+\.\d+)(?: \([^)]+\))?$/ }[runner]
      const version = probe.stdout?.trim().match(pattern)?.[1]
      requireProof(!probe.error && probe.status === 0 && version, "runtime probe unavailable")
      fields.version = version
    } finally {
      rmSync(probeDir, { recursive: true, force: true })
    }
    if (!ranges.map((raw) => accepts(raw, fields.version)).every(Boolean)) return result("fail", "runtime version mismatch")
    if (process.platform === "win32" && runner === "node" && runtime.policy === "confined") {
      requireProof(argv.includes("--test-isolation=none"), "confirm a separate in-process Node check")
    }
    const launch = (process.platform === "win32" ? "& " : "") + "'" + file + "' " + argv.join(" ")
    return result("pass", "bound direct runner", launch)
  } catch (error) {
    if (error instanceof RangeError && !error.code) return result("unknown", error.message)
    if (error.code || error instanceof SyntaxError) return result("unknown", "unavailable or invalid runtime input")
    throw error
  }
}

export const runtimeProof = (args) => inspect(args).proof
export const runtimeCurrent = (saved, args) => current(saved, runtimeProof(args))
export async function runBound(args, run) {
  const scope = { root: args.root, operationClass: "check", policy: args.runtime?.policy, writerState: args.writerState }
  const boundary = executionProof(scope)
  if (boundary.state !== "pass") return { exitCode: 1, timedOut: false, output: boundary.reason, own: true, kind: "runtime", boundary }
  const { proof, launch } = inspect(args)
  const refused = (runtime) => ({ exitCode: 1, timedOut: false, output: runtime.reason, own: true, kind: "runtime", runtime })
  if (!launch) return refused(proof)
  const checked = await run(launch, { workdir: args.cwd })
  if (checked.aborted) return { ...checked, runtime: proof }
  if (!current(boundary, executionProof(scope)) || !runtimeCurrent(proof, args))
    return refused({ ...proof, state: "stale", reason: "runtime inputs changed during check" })
  return { ...checked, runtime: proof }
}
