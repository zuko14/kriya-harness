import { spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs"
import { connect } from "node:net"
import { cpus, homedir, tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { hostedTargets, readStack, shownDatabase, shownFolder, stackState } from "./stack.js"

// Session 1B (switch toolchain): which tools of this project's domains this
// computer has, so the agent stops guessing and `kriya doctor` can say what's
// missing. It looks on PATH first, then runs only what is there, only for its
// version: from the temp folder (a project's rust-toolchain.toml or .envrc
// can't act), with a two-second limit and an environment that holds no secret.
// Nothing is installed, imported or started. What it returns are names,
// versions and yes or no: never a path, an environment value or an address.

const LIMIT_MS = 2000
/** The only variables a probed program sees, besides the "don't call home" ones below */
export const SAFE_ENV = Object.freeze(["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "SystemRoot", "COMSPEC", "ComSpec", "TEMP", "TMP", "TMPDIR", "LANG", "LOCALAPPDATA", "APPDATA", "PATHEXT", "CARGO_HOME", "RUSTUP_HOME", "JAVA_HOME", "ANDROID_HOME"])
const QUIET = { CHECKPOINT_DISABLE: "1", GH_NO_UPDATE_NOTIFIER: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", RUSTUP_AUTO_INSTALL: "0", NO_COLOR: "1" }

const v = (...args) => args
/** id → { bins: names on PATH, version: its arguments (absent: slow or calls home, so only looked for), get: how to have it } */
export const TOOLS = {
  node: { bins: ["node"], version: v("--version"), get: "install Node 24 from nodejs.org" },
  npm: { bins: ["npm"], version: v("--version"), get: "it comes with Node" },
  pnpm: { bins: ["pnpm"], version: v("--version"), get: "npm install -g pnpm" },
  yarn: { bins: ["yarn"], version: v("--version"), get: "npm install -g yarn" },
  bun: { bins: ["bun"], version: v("--version"), get: "brew install oven-sh/bun/bun" },
  python3: { bins: ["python3", "python"], version: v("--version"), get: "brew install python, or python.org" },
  uv: { bins: ["uv"], version: v("--version"), get: "brew install uv" },
  conda: { bins: ["conda", "mamba", "micromamba"], get: "only if the project uses it: brew install miniforge" },
  jupyter: { bins: ["jupyter"], get: "uv tool install jupyter-core" },
  dbt: { bins: ["dbt"], get: "uv tool install dbt-core with your adapter" },
  duckdb: { bins: ["duckdb"], version: v("--version"), get: "brew install duckdb" },
  "nvidia-smi": { bins: ["nvidia-smi"], version: v("--query-gpu=driver_version", "--format=csv,noheader"), get: "it comes with NVIDIA's driver" },
  psql: { bins: ["psql"], version: v("--version"), get: "brew install libpq (then link it), or your system's postgresql-client" },
  sqlite3: { bins: ["sqlite3"], version: v("--version"), get: "brew install sqlite" },
  supabase: { bins: ["supabase"], version: v("--version"), get: "brew install supabase/tap/supabase" },
  docker: { bins: ["docker", "podman"], version: v("--version"), get: "install Docker Desktop, OrbStack or Podman" },
  gh: { bins: ["gh"], version: v("--version"), get: "brew install gh" },
  actionlint: { bins: ["actionlint"], version: v("-version"), get: "brew install actionlint" },
  shellcheck: { bins: ["shellcheck"], version: v("--version"), get: "brew install shellcheck" },
  hadolint: { bins: ["hadolint"], version: v("--version"), get: "brew install hadolint" },
  terraform: { bins: ["tofu", "terraform"], version: v("version"), get: "brew install opentofu" },
  kubectl: { bins: ["kubectl"], version: v("version", "--client"), get: "brew install kubectl" },
  helm: { bins: ["helm"], version: v("version", "--short", "--client"), get: "brew install helm" },
  kubeconform: { bins: ["kubeconform"], version: v("-v"), get: "brew install kubeconform" },
  tflint: { bins: ["tflint"], version: v("--version"), get: "brew install tflint" },
  trivy: { bins: ["trivy"], version: v("--version"), get: "brew install trivy" },
  "cloud CLI": { bins: ["aws", "gcloud", "az"], get: "only to read a real account yourself; no gate needs one" },
  cargo: { bins: ["cargo"], version: v("--version"), get: "install Rust with rustup" },
  clang: { bins: ["clang", "gcc"], version: v("--version"), get: "xcode-select --install on a Mac, or your system's build tools" },
  cmake: { bins: ["cmake"], version: v("--version"), get: "brew install cmake" },
  go: { bins: ["go"], version: v("version"), get: "brew install go" },
  java: { bins: ["java"], version: v("-version"), get: "brew install openjdk" },
  valgrind: { bins: ["valgrind"], version: v("--version"), get: "Linux only; on a Mac use the compiler's sanitizers" },
  xcodebuild: { bins: ["xcodebuild"], version: v("-version"), get: "install Xcode from the App Store" },
  swift: { bins: ["swift"], version: v("--version"), get: "it comes with Xcode" },
  adb: { bins: ["adb"], version: v("--version"), get: "install Android Studio, or brew install android-platform-tools" },
  emulator: { bins: ["emulator"], get: "install Android Studio and create a device" },
  flutter: { bins: ["flutter"], get: "brew install flutter" },
  gradle: { bins: ["gradle"], get: "use the project's own ./gradlew" },
  godot: { bins: ["godot", "godot4"], version: v("--version"), get: "brew install godot" },
  blender: { bins: ["blender"], get: "brew install --cask blender" },
  glslang: { bins: ["glslangValidator", "glslang"], version: v("--version"), get: "brew install glslang" },
  ffmpeg: { bins: ["ffmpeg"], version: v("-version"), get: "brew install ffmpeg" },
  semgrep: { bins: ["semgrep"], get: "brew install semgrep" },
  gitleaks: { bins: ["gitleaks"], version: v("version"), get: "brew install gitleaks" },
  k6: { bins: ["k6"], version: v("version"), get: "brew install k6" },
}

const NODE = ["node", "npm"]
/** Each domain: what in a project's files says it's there, and the tools its work and its gates use */
export const DOMAINS = {
  frontend: { when: (p) => p.dep(/^(react|vue|svelte|solid-js|preact|@angular\/core|astro)$/) || p.file(/\.(vue|svelte)$/), tools: NODE },
  designer: { when: (p) => p.file(/\.(css|scss)$/) && p.has("package.json"), tools: NODE },
  backend: { when: (p) => p.dep(/^(express|fastify|hono|koa|@nestjs\/core|next)$/) || p.py(/^(fastapi|flask|django|starlette)\b/) || p.file(/(^|\/)(go\.mod|pom\.xml)$/), tools: [...NODE, "python3", "go", "java", "psql"] },
  fullstack: { when: (p) => p.dep(/^(next|nuxt|@remix-run\/\w+|@sveltejs\/kit|@tanstack\/react-start)$/), tools: [...NODE, "psql", "docker"] },
  mobile: { when: (p) => p.dep(/^(react-native|expo)$/) || p.file(/(^|\/)(pubspec\.yaml|Podfile|AndroidManifest\.xml)$|\.xcodeproj\/|\.xcworkspace\//), tools: ["xcodebuild", "swift", "java", "adb", "emulator", "gradle", "flutter"] },
  game: { when: (p) => p.dep(/^(phaser|pixi\.js|@babylonjs\/core|kaplay|playcanvas)$/) || p.file(/(^|\/)project\.godot$|(^|\/)ProjectSettings\/|\.uproject$/), tools: ["node", "godot", "blender", "ffmpeg"] },
  graphics: { when: (p) => p.dep(/^(three|@react-three\/\w+|@babylonjs\/core|regl|ogl)$/) || p.file(/\.(glsl|frag|vert|wgsl)$/), tools: ["node", "glslang", "blender", "ffmpeg"] },
  devops: { when: (p) => p.file(/(^|\/)(Dockerfile|[^/]*\.dockerfile|docker-compose[^/]*\.ya?ml|\.gitlab-ci\.yml)$|(^|\/)\.github\/workflows\//i), tools: ["docker", "gh", "actionlint", "shellcheck", "hadolint", "trivy"] },
  cloud: { when: (p) => p.file(/\.tf$|(^|\/)(Chart\.yaml|kustomization\.ya?ml|Pulumi\.yaml|cdk\.json)$|(^|\/)(k8s|kubernetes|helm)\//), tools: ["terraform", "tflint", "kubectl", "helm", "kubeconform", "cloud CLI"] },
  systems: { when: (p) => p.file(/(^|\/)(Cargo\.toml|CMakeLists\.txt|go\.mod)$|\.(c|cc|cpp|rs|zig)$/), tools: ["cargo", "clang", "cmake", "go", "valgrind"] },
  data: { when: (p) => p.file(/(^|\/)(dbt_project\.yml|dags\/)/) || p.py(/^(pandas|polars|pyspark|apache-airflow|dagster|prefect|dbt-\w+)\b/), tools: ["python3", "uv", "dbt", "duckdb", "psql"] },
  ml: { when: (p) => p.file(/\.ipynb$/) || p.py(/^(torch|tensorflow|scikit-learn|sklearn|transformers|xgboost|lightgbm|jax|keras)\b/), tools: ["python3", "uv", "conda", "jupyter", "nvidia-smi"] },
  database: { when: (p) => p.file(/(^|\/)migrations\/|\.prisma$|(^|\/)supabase\/|(^|\/)alembic\.ini$/) || p.dep(/^(drizzle-orm|prisma|knex|typeorm)$/), tools: ["psql", "sqlite3", "supabase", "docker"] },
  security: { when: (p) => p.file(/(^|\/)\.?(semgrep|gitleaks|trivy)[^/]*\.(ya?ml|toml)$/), tools: ["semgrep", "gitleaks", "trivy"] },
  qa: { when: (p) => p.dep(/^(vitest|jest|mocha|@playwright\/test|cypress)$/) || p.py(/^pytest\b/), tools: [...NODE, "python3"] },
  sdet: { when: (p) => p.file(/(^|\/)(playwright|cypress|wdio)\.config\.\w+$|(^|\/)(e2e|load-?tests?)\//), tools: [...NODE, "k6", "adb"] },
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", "target", "vendor", ".venv", "venv", ".next", ".terraform", "Pods", "DerivedData", "__pycache__", "coverage", ".cache"])
const text = (path) => {
  try {
    return readFileSync(path, "utf8").slice(0, 200_000)
  } catch {
    return ""
  }
}
const json = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return {}
  }
}

/** Up to 4,000 of the project's file names, four folders deep; other people's code left out */
function projectFiles(root) {
  const files = []
  const walk = (rel, depth) => {
    let entries = []
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true })
    } catch {
      // A folder that can't be read has nothing to say
    }
    for (const e of entries) {
      if (files.length >= 4000) return
      const path = rel ? `${rel}/${e.name}` : e.name
      if (!e.isDirectory()) files.push(path)
      else if (depth < 4 && !SKIP.has(e.name)) walk(path, depth + 1)
    }
  }
  walk("", 0)
  return files
}

/** What the project declares, as the DOMAINS table asks for it */
function project(root) {
  const files = projectFiles(root)
  const deps = new Set()
  for (const rel of files.filter((f) => /(^|\/)package\.json$/.test(f)).slice(0, 20)) {
    const { dependencies, devDependencies } = json(join(root, rel))
    for (const name of Object.keys({ ...dependencies, ...devDependencies })) deps.add(name)
  }
  const python = files
    .filter((f) => /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|environment\.ya?ml)$/.test(f))
    .slice(0, 20)
    .flatMap((f) => text(join(root, f)).split("\n").map((l) => l.trim().replace(/^[-\s"']+/, "").toLowerCase()))
  return { files, dep: (re) => [...deps].some((d) => re.test(d)), py: (re) => python.some((l) => re.test(l)), file: (re) => files.some((f) => re.test(f)), has: (name) => files.includes(name) }
}

/** The domains a folder's files show */
export const domainsOf = (root, seen = project(root)) => Object.keys(DOMAINS).filter((d) => DOMAINS[d].when(seen))

export const findOnPath = (bins, path) => {
  const dirs = String(path ?? "").split(delimiter).filter(Boolean)
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""]
  for (const bin of bins) for (const dir of dirs) for (const ext of exts) if (existsSync(join(dir, bin + ext))) return { bin, dir, path: join(dir, bin + ext) }
  return undefined
}

const runVersion = (path, args, env, timeoutMs) =>
  new Promise((done) => {
    const safe = { ...Object.fromEntries(SAFE_ENV.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), ...QUIET }
    const win = process.platform === "win32"
    // .cmd shims (npm, pnpm) only start through cmd.exe, which needs the path quoted; the arguments are ours, never a person's
    const shim = /\.(cmd|bat)$/i.test(path)
    // Its own process group, so a wrapper and whatever it started end together
    const child = spawn(shim ? `"${path}" ${args.join(" ")}` : path, shim ? [] : args, { cwd: tmpdir(), env: safe, windowsHide: true, detached: !win, shell: shim, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    const read = (d) => out.length < 20_000 && (out += d)
    child.stdout.on("data", read)
    child.stderr.on("data", read)
    const stop = () => {
      try {
        if (win) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }).on("error", () => {})
        else process.kill(-child.pid, "SIGKILL")
      } catch {
        // It ended by itself in between
      }
      end(undefined)
    }
    const timer = setTimeout(stop, timeoutMs)
    const end = (result) => {
      clearTimeout(timer)
      child.stdout.destroy()
      child.stderr.destroy()
      done(result)
    }
    child.on("error", () => end(undefined))
    child.on("close", (code) => end(code === 0 ? (/\d+\.\d+[\w.+-]*/.exec(out)?.[0] ?? "") : undefined))
  })

/** A full Xcode, whatever its app is called: where xcode-select points, or the usual place */
export const xcode = () => {
  try {
    if (/\.app\//.test(`${readlinkSync("/var/db/xcode_select_link")}/`)) return true
  } catch {
    // Never selected
  }
  return existsSync("/Applications/Xcode.app")
}
/** On a Mac, /usr/bin holds stand-ins that ask to install Xcode when it isn't there: those are "missing", and aren't run */
const macStub = ({ bin, dir }) => {
  if (process.platform !== "darwin" || dir !== "/usr/bin") return false
  if (bin === "xcodebuild") return !xcode()
  if (bin === "java") return !existsSync("/Library/Java/JavaVirtualMachines") || !readdirSync("/Library/Java/JavaVirtualMachines").length
  return ["clang", "gcc", "swift", "python3", "git"].includes(bin) && !existsSync("/Library/Developer/CommandLineTools") && !xcode()
}
/** Windows puts a python that opens the Store on PATH */
const storeStub = ({ dir }) => process.platform === "win32" && /\\WindowsApps\b/i.test(dir)

/**
 * Looks for tools, and asks the ones it finds for their version.
 * @returns {Promise<Record<string, { state: "ready" | "missing" | "broken", version?: string, as?: string }>>}
 */
export async function probe(ids, { env = process.env, timeoutMs = LIMIT_MS, tools = TOOLS } = {}) {
  const one = async (id) => {
    const tool = tools[id]
    const found = findOnPath(tool.bins, env.PATH ?? env.Path)
    if (!found || macStub(found) || storeStub(found)) return { state: "missing" }
    const as = found.bin !== id ? { as: found.bin } : {}
    if (!tool.version) return { state: "ready", ...as }
    const version = await runVersion(found.path, tool.version, env, timeoutMs)
    return version === undefined ? { state: "broken", ...as } : { state: "ready", ...as, ...(version && { version }) }
  }
  return Object.fromEntries(await Promise.all([...new Set(ids)].map(async (id) => [id, await one(id)])))
}

/** Whether a container engine answers on this computer's own socket; nothing is asked of it */
export async function dockerRunning(sockets = ["/var/run/docker.sock", join(homedir(), ".docker/run/docker.sock"), join(homedir(), ".orbstack/run/docker.sock"), join(homedir(), ".colima/default/docker.sock"), "//./pipe/docker_engine"]) {
  const answers = (path) =>
    new Promise((done) => {
      if (process.platform === "win32" ? !path.startsWith("//") : !existsSync(path)) return done(false)
      const socket = connect(path)
      const end = (yes) => (socket.destroy(), done(yes))
      socket.setTimeout(1000, () => end(false)).once("connect", () => end(true)).once("error", () => end(false))
    })
  return (await Promise.all(sockets.map(answers))).includes(true)
}

/** The graphics processor a model could train on, in words */
export async function gpuOf(tools = {}) {
  if (process.platform === "darwin" && process.arch === "arm64") return `${cpus()[0]?.model ?? "Apple silicon"} GPU (MPS)`
  return tools["nvidia-smi"]?.state === "ready" ? "NVIDIA GPU (CUDA)" : undefined
}

const PYTHON_NAMES = /^(torch|torchvision|tensorflow|keras|jax|scikit_learn|transformers|datasets|accelerate|peft|xgboost|lightgbm|numpy|pandas|polars|pyspark|dbt_core|duckdb|great_expectations|pandera|apache_airflow|fastapi|django|flask|sqlalchemy|alembic|pytest|ruff|mypy)$/
const NODE_NAMES = /^(typescript|next|react|vue|svelte|three|phaser|expo|react-native|drizzle-orm|prisma|fastify|express|hono|vitest|jest|@playwright\/test|playwright|cypress|@axe-core\/playwright|eslint|tailwindcss)$/

/** Versions from the packages' own folders; nothing is imported */
export function projectPackages(root) {
  const out = {}
  const folder = [".venv", "venv", "env"].find((d) => existsSync(join(root, d, "pyvenv.cfg")))
  if (folder) {
    const lib = join(root, folder, "lib")
    const site = existsSync(lib) ? readdirSync(lib).filter((n) => n.startsWith("python")).map((n) => join(lib, n, "site-packages")).find(existsSync) : join(root, folder, "Lib", "site-packages")
    const names = site && existsSync(site) ? readdirSync(site) : []
    out.python = {
      version: /^version(?:_info)?\s*=\s*([\d.]+)/m.exec(text(join(root, folder, "pyvenv.cfg")))?.[1],
      folder,
      packages: names.flatMap((n) => {
        const m = /^(.+)-(\d[\w.+!]*)\.dist-info$/.exec(n)
        return m && PYTHON_NAMES.test(m[1].toLowerCase()) ? [`${m[1].replaceAll("_", "-")} ${m[2]}`] : []
      }).sort(),
    }
  }
  const { dependencies, devDependencies } = json(join(root, "package.json"))
  const declared = Object.keys({ ...dependencies, ...devDependencies }).filter((n) => NODE_NAMES.test(n)).sort()
  if (declared.length) {
    const version = (n) => json(join(root, "node_modules", n, "package.json")).version
    out.node = { installed: declared.filter(version).map((n) => `${n} ${version(n)}`), missing: declared.filter((n) => !version(n)) }
  }
  return out
}

const LOCKS = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"]]

/** Everything known about this project's tools here. `all`: every domain, for `kriya doctor --tools` */
export async function toolchain(root, { all = false, probe: look = probe, gpu = gpuOf, docker = dockerRunning } = {}) {
  const seen = project(root)
  const domains = all ? Object.keys(DOMAINS) : domainsOf(root, seen)
  if (!domains.length) return { domains, tools: {}, packages: {} }
  const manager = LOCKS.find(([lock]) => seen.has(lock))?.[1]
  // Of a domain's tools, one the project plainly doesn't use isn't missed
  const unused = (id) => !all && ((id === "go" && !seen.file(/(^|\/)go\.mod$|\.go$/)) || (id === "java" && !seen.file(/\.(java|kt|gradle|kts)$/)) || (id === "python3" && !seen.file(/\.py$|\.ipynb$|(^|\/)(requirements[^/]*\.txt|pyproject\.toml)$/)) || (id === "cargo" && !seen.file(/(^|\/)Cargo\.toml$|\.rs$/)) || (id === "cmake" && !seen.has("CMakeLists.txt")) || (id === "flutter" && !seen.file(/(^|\/)pubspec\.yaml$/)) || (id === "node" && !seen.file(/(^|\/)package\.json$|\.m?js$/)) || (id === "npm" && !seen.file(/(^|\/)package\.json$/)) || (id === "godot" && !seen.file(/(^|\/)project\.godot$/)) || (id === "supabase" && !seen.file(/(^|\/)supabase\//)) || (id === "dbt" && !seen.file(/(^|\/)dbt_project\.yml$/)) || (id === "conda" && !seen.file(/(^|\/)environment\.ya?ml$/)) || (["terraform", "tflint"].includes(id) && !seen.file(/\.tf$/)) || (["kubectl", "helm", "kubeconform"].includes(id) && !seen.file(/(^|\/)(Chart\.yaml|kustomization\.ya?ml)$|(^|\/)(k8s|kubernetes|helm)\//)))
  const ids = [...new Set([...domains.flatMap((d) => DOMAINS[d].tools), ...(manager ? [manager] : [])])].filter((id) => !unused(id))
  const tools = await look(ids)
  const stack = readStack(root)
  const [stackNow, accelerator, running] = await Promise.all([stackState(stack), domains.some((d) => ["ml", "game", "graphics"].includes(d)) ? gpu(tools) : undefined, tools.docker?.state === "ready" ? docker() : undefined])
  return { domains, tools, packages: projectPackages(root), ...(accelerator && { gpu: accelerator }), ...(running !== undefined && { docker: running }), stack, stackState: stackNow, hosted: hostedTargets(root), root }
}

// Said as missing only when a domain can't do its main work without it; the rest are extras
const EXTRA = new Set(["conda", "jupyter", "nvidia-smi", "cloud CLI", "valgrind", "blender", "glslang", "emulator", "gradle", "k6", "trivy", "hadolint", "actionlint", "shellcheck", "tflint", "kubeconform", "helm", "gitleaks", "duckdb", "sqlite3", "ffmpeg", "supabase", "gh"])
export const isExtra = (id) => EXTRA.has(id)
const shown = (id, t) => `${t.as ?? id}${t.version ? ` ${t.version}` : ""}`

/** What wasn't looked at, said as such: a model that reads "Ready: python3" otherwise guesses that torch and pandas are there (R4-03) */
export const pythonUnknown = ({ tools, packages }) => {
  const python = tools.python3
  if (python?.state !== "ready") return ""
  return `Python packages${packages.python ? ` outside ${packages.python.folder}` : ""} weren't read: which ones ${python.as ?? "python3"} has is unknown, not missing. Before you say or assume one is there, look it up: ${python.as ?? "python3"} -c "import importlib.util as u; print(u.find_spec('torch'))".`
}

/** What the agent is told once, at the start of a session: at most 1,200 characters, or nothing for a folder with no project */
export function toolchainText({ domains, tools, packages, gpu, docker, stack = {}, stackState: answering = {}, hosted = [], root }) {
  if (!domains.length) return ""
  const of = (state) => Object.entries(tools).filter(([, t]) => t.state === state)
  const now = (key) => (answering[key] === false ? " (not answering now)" : "")
  const confirmed = [
    stack.app && `app ${stack.app}${now("app")}`,
    stack.db && `a local database${now("db")}`,
    ...Object.entries(stack.services ?? {}).map(([n, url]) => `${n} ${shownDatabase(url)}${now(`service ${n}`)}`),
    stack.cluster && `Kubernetes context ${stack.cluster} (use no other)`,
    stack.data && `data in ${shownFolder(stack.data, root)}`,
    stack.artifacts && `artifacts go to ${shownFolder(stack.artifacts, root)}`,
    stack.device && `device ${stack.device}`,
  ].filter(Boolean)
  const missing = of("missing").sort(([a], [b]) => isExtra(a) - isExtra(b)).map(([id]) => id)
  const lines = [
    "# Tools on this computer",
    "Kriya looked when this session began; don't probe for these again.",
    hosted.length && `${[...new Set(hosted.map((h) => h.variable))].slice(0, 6).join(", ")} in ${[...new Set(hosted.map((h) => h.file))].join(" and ")} ${hosted.length > 1 ? "point" : "points"} off this computer: never run migrations, seeds or tests against ${hosted.length > 1 ? "them" : "it"}.`,
    of("ready").length && `Ready: ${of("ready").map(([id, t]) => `${shown(id, t)}${id === "docker" ? (docker ? " (running)" : " (not running)") : ""}`).join(", ")}.`,
    packages.python && `Python environment ${packages.python.folder}${packages.python.version ? ` (${packages.python.version})` : ""}: ${packages.python.packages.slice(0, 12).join(", ") || "no known data or web packages"}.`,
    pythonUnknown({ tools, packages }),
    packages.node?.missing.length && `Declared in package.json but not installed: ${packages.node.missing.slice(0, 8).join(", ")}; run the project's install first.`,
    gpu && `Accelerator: ${gpu}.`,
    confirmed.length && `Confirmed on this computer: ${confirmed.join(", ")}.`,
    missing.length && `Not installed: ${missing.slice(0, 14).join(", ")}. Don't install system tools yourself: work with what is here, or say which one is needed and why.`,
    of("broken").length && `Found but not answering: ${of("broken").map(([id]) => id).join(", ")}.`,
  ].filter(Boolean)
  // Whole lines go, from the end: the database warning and what is ready stay
  while (lines.join("\n").length > 1200 && lines.length > 3) lines.pop()
  return lines.join("\n").slice(0, 1200)
}
