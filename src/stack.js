import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { connect } from "node:net"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path"

import { localUrl } from "./browser.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { projectRoot, safeRealpath } from "./skill-switches.js"

// Harness 2.0 W4, the local stack (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// GATES.md §2, WD-05): the app and database the person runs on this computer
// for live gates (G-UI, G-A11Y, G-STACK). The harness never starts Docker or a
// database itself. The person confirms them once per project with `kriya
// stack use`; both must be loopback addresses. Kept in ~/.kriya/stack.json,
// outside the project, so the agent can't point a gate somewhere else.
// Session 1B adds what the other domains run locally, under the same rule:
// services (a cache, a queue, a registry, an object store), a cluster on this
// computer, a data and an artifact folder, and a simulator or emulator. The
// agent is told of them (src/toolchain.js); none is started or changed here.

export class StackError extends Error {}

export const stackFile = () => join(kriyaHome(), "stack.json")

const LOOPBACK = (host) => host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host)

/** The host a postgres URL really reaches, if it parses; "" for a socket path (local by definition) */
export function databaseHost(url) {
  try {
    const u = new URL(url)
    if (!/^postgres(ql)?:$/.test(u.protocol)) return null
    // libpq lets these win over the host in front of them, and a service file can name any host
    if (u.searchParams.has("service")) return null
    const host = u.searchParams.get("hostaddr") ?? u.searchParams.get("host") ?? u.hostname
    return host.startsWith("/") && !host.includes(",") ? "" : host.replace(/^\[|\]$/g, "")
  } catch {
    return null
  }
}

export const isLocalDatabase = (url) => {
  const host = databaseHost(url)
  return host !== null && (host === "" || LOOPBACK(host))
}

/** The database URL in a form safe to show: no password. */
export function shownDatabase(url) {
  try {
    const u = new URL(url)
    u.password = u.password ? "****" : ""
    return u.href
  } catch {
    return "(unreadable)"
  }
}

function read() {
  try {
    const value = JSON.parse(readFileSync(stackFile(), "utf8"))
    return value && typeof value.projects === "object" ? value.projects : {}
  } catch {
    return {}
  }
}

function write(projects) {
  const file = stackFile()
  mkdirSync(dirname(file), { recursive: true })
  writeAtomic(file, `${JSON.stringify({ version: 1, projects }, null, 2)}\n`)
}

const SERVICE = /^(?:https?|rediss?|amqps?|mongodb|mysql|mariadb|nats|mqtt|grpc|tcp|clickhouse):$/

/** `name=url` as [name, url], when the url is on this computer */
function service(text) {
  const [, name, url] = /^([a-z][a-z0-9-]{0,30})=(\S+)$/.exec(String(text)) ?? []
  if (!name) throw new StackError("--service takes <name>=<url>, for example redis=redis://127.0.0.1:6379.")
  let u
  try {
    u = new URL(url)
  } catch {
    throw new StackError(`--service ${name}: that isn't a URL.`)
  }
  if (!SERVICE.test(u.protocol) || !LOOPBACK(u.hostname.replace(/^\[|\]$/g, ""))) throw new StackError(`--service ${name} must be a service on this computer (localhost, 127.0.0.1 or ::1).`)
  return [name, u.href]
}

/** The address a kubectl context points at, from kubectl's own redacted view; nothing is asked of the cluster */
function kubectlServer(context) {
  try {
    return execFileSync("kubectl", ["config", "view", "--minify", "--context", context, "-o", "jsonpath={.clusters[0].cluster.server}"], { encoding: "utf8", timeout: 5000, cwd: tmpdir(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim()
  } catch {
    return undefined
  }
}

function cluster(name, clusterServer) {
  if (!/^[\w.@:/-]{1,120}$/.test(name)) throw new StackError("--cluster takes a kubectl context's name.")
  let host
  try {
    host = new URL(clusterServer(name)).hostname.replace(/^\[|\]$/g, "")
  } catch {
    throw new StackError(`--cluster ${name}: kubectl doesn't know that context, or isn't installed.`)
  }
  // Docker Desktop's own name for this computer
  if (!LOOPBACK(host) && host !== "kubernetes.docker.internal") throw new StackError(`--cluster ${name} isn't a cluster on this computer (kind, minikube, k3d and Docker Desktop are). Kriya never works on a hosted one.`)
  return name
}

/** A real folder for data or artifacts, in full; never the whole disk, the home folder, keys or Kriya's own files */
function dataFolder(flag, root, given) {
  const bad = (why) => new StackError(`${flag} must be a folder on this computer: ${why}.`)
  if (/^\w[\w+.-]+:\/\/|^\\\\|^\/\//.test(given)) throw bad("that is a remote address")
  const path = safeRealpath(isAbsolute(given) ? given : resolve(root, given))
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw bad("there is no such folder")
  const home = safeRealpath(homedir())
  const inside = (dir) => path === dir || path.startsWith(`${dir}${sep}`)
  if (path === parse(path).root || path === home) throw bad("that is too wide")
  if (inside(safeRealpath(kriyaHome())) || [".ssh", ".aws", ".gnupg", ".kube", ".config"].some((d) => inside(join(home, d)))) throw bad("that one holds keys or settings")
  return path
}

function device(name) {
  const [, host] = /^(.+):\d+$/.exec(name) ?? []
  if (!/^[\w .():-]{1,60}$/.test(name) || (host && !LOOPBACK(host))) throw new StackError("--device takes a simulator's or emulator's name on this computer, for example emulator-5554 or \"iPhone 17\".")
  return name
}

/** `entry` with what was given, checked: everything must be on this computer. Nothing is saved */
export function checkStack(root, { app, db, services = [], cluster: context, data, artifacts, device: name } = {}, entry = {}, { clusterServer = kubectlServer } = {}) {
  if (!app && !db && !services.length && !context && !data && !artifacts && !name)
    throw new StackError("Give --app http://localhost:<port> and/or --db postgresql://…@127.0.0.1:<port>/<db>, --service <name>=<url>, --cluster <context>, --data <folder>, --artifacts <folder> or --device <name>.")
  if (app) {
    const checked = localUrl(app)
    if (checked.error) throw new StackError(`--app: ${checked.error}`)
    entry.app = checked.url
  }
  if (db) {
    if (!isLocalDatabase(db)) throw new StackError("--db must be a postgres URL on this computer (localhost, 127.0.0.1, ::1 or a socket). Gates never touch a hosted database.")
    entry.db = db
  }
  if (services.length) entry.services = { ...entry.services, ...Object.fromEntries(services.map(service)) }
  if (context) entry.cluster = cluster(context, clusterServer)
  if (data) entry.data = dataFolder("--data", root, data)
  if (artifacts) entry.artifacts = dataFolder("--artifacts", root, artifacts)
  if (name) entry.device = device(name)
  return entry
}

/** Confirms what the project uses on this computer; refuses anything that isn't on it. */
export function useStack(cwd, given = {}, now = () => new Date(), tools = {}) {
  const root = projectRoot(cwd)
  const entry = checkStack(root, given, { ...(read()[root] ?? {}) }, tools)
  entry.confirmedAt = now().toISOString()
  const projects = read()
  projects[root] = entry
  write(projects)
  return { root, ...entry }
}

export function forgetStack(cwd) {
  const root = projectRoot(cwd)
  const projects = read()
  const had = root in projects
  delete projects[root]
  write(projects)
  return had
}

/** The confirmed stack for this project, or {} */
export function readStack(cwd) {
  return read()[projectRoot(cwd)] ?? {}
}

/** Whether the app, the database and each service take a connection now; nothing is sent. Keys: app, db, "service <name>" */
export async function stackState({ app, db, services = {} } = {}, { timeoutMs = 1000 } = {}) {
  const PORTS = { "http:": 80, "https:": 443, "postgres:": 5432, "postgresql:": 5432, "redis:": 6379, "rediss:": 6379, "amqp:": 5672, "mongodb:": 27017, "mysql:": 3306, "mariadb:": 3306, "nats:": 4222, "mqtt:": 1883, "clickhouse:": 9000 }
  const answers = (url) =>
    new Promise((done) => {
      const u = new URL(url)
      const port = Number(u.port) || PORTS[u.protocol]
      // A database on a socket path, or a scheme with no usual port: nothing to try
      if (!u.hostname || !port) return done(undefined)
      const socket = connect({ host: u.hostname.replace(/^\[|\]$/g, ""), port })
      const end = (yes) => (socket.destroy(), done(yes))
      socket.setTimeout(timeoutMs, () => end(false)).once("connect", () => end(true)).once("error", () => end(false))
    })
  const all = [...(app ? [["app", app]] : []), ...(db ? [["db", db]] : []), ...Object.entries(services).map(([n, url]) => [`service ${n}`, url])]
  const states = await Promise.all(all.map(async ([key, url]) => [key, await answers(url)]))
  return Object.fromEntries(states.filter(([, yes]) => yes !== undefined))
}

/** A folder as the person would write it: relative inside the project, ~ inside the home folder */
export function shownFolder(path, root) {
  const inside = root && relative(root, path)
  if (inside !== undefined && inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) return inside.split(sep).join("/")
  const home = safeRealpath(homedir())
  return path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path
}

/** `kriya stack`'s lines, without passwords */
export function shownStack(stack, state = {}, root) {
  const now = (key) => (state[key] === undefined ? "" : state[key] ? " (answering)" : " (not answering now)")
  return [
    `App: ${stack.app ? `${stack.app}${now("app")}` : "none"}`,
    `Database: ${stack.db ? `${shownDatabase(stack.db)}${now("db")}` : "none"}`,
    ...Object.entries(stack.services ?? {}).map(([name, url]) => `${name}: ${shownDatabase(url)}${now(`service ${name}`)}`),
    stack.cluster && `Cluster: ${stack.cluster}`,
    stack.data && `Data: ${shownFolder(stack.data, root)}`,
    stack.artifacts && `Artifacts: ${shownFolder(stack.artifacts, root)}`,
    stack.device && `Device: ${stack.device}`,
  ].filter(Boolean)
}

const STORE_URL = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*["']?((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|kafka|clickhouse|sqlserver|libsql|nats):\/\/[^"'\s#]+)/

/**
 * Every data store in the project's env files that points off this computer: names and files only. A name with no
 * dot (`db`) is a compose service, and host.docker.internal is this computer.
 */
export function hostedTargets(root) {
  const found = []
  for (const file of ENV_FILES) {
    const path = join(root, file)
    if (!existsSync(path)) continue
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const [, variable, url] = STORE_URL.exec(line) ?? []
      if (!variable) continue
      // Several hosts, or a password with odd characters, can defeat URL: the last @ still precedes the hosts
      const host = url.replace(/^[^:]+:\/\//, "").split(/[/?]/)[0].split("@").at(-1).split(",")[0].replace(/:\d+$/, "").replace(/^\[|\]$/g, "")
      if (host.includes(".") && !LOOPBACK(host) && host !== "host.docker.internal") found.push({ variable, file })
    }
  }
  return found
}

const ENV_FILES = [".env", ".env.local", ".env.development", ".env.development.local"]
const DB_VARS = /^\s*(?:export\s+)?(DATABASE_URL|DIRECT_URL|POSTGRES_URL|POSTGRES_PRISMA_URL|SUPABASE_DB_URL|PG_URL|DB_URL)\s*=\s*["']?([^"'\s#]+)/
/** The name of a variable in this environment that points at a database off this computer, or undefined */
export const hostedVariable = (env) => Object.entries(env).find(([name, value]) => DB_VARS.test(`${name}=x`) && /^postgres(ql)?:\/\//.test(value) && !isLocalDatabase(value))?.[0]

/** The postgres addresses in the project's own env files: { variable, file, url }. The url is a secret: never shown or logged */
export function databasesInEnv(root) {
  const found = []
  for (const file of ENV_FILES) {
    const path = join(root, file)
    if (!existsSync(path)) continue
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = DB_VARS.exec(line)
      if (m && /^postgres(ql)?:\/\//.test(m[2])) found.push({ variable: m[1], file, url: m[2] })
    }
  }
  return found
}

/**
 * A database URL in the project's own env files that points off this computer
 * (operator rule 6's lesson: a project's .env may be the live database). Stack
 * gates refuse to run while one exists. Returns the variable and file, never the URL.
 */
export function hostedDatabase(root) {
  const away = databasesInEnv(root).find((e) => !isLocalDatabase(e.url))
  return away ? { variable: away.variable, file: away.file } : null
}
