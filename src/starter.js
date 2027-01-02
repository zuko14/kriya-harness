import { createHash, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { builtinModules } from "node:module"
import { extname, join } from "node:path"

import { errorLine } from "./failure.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { importGraph } from "./recon.js"
import { isTest } from "./sentinel.js"
import { projectRoot, safeRealpath } from "./skill-switches.js"
import { hostedDatabase } from "./stack.js"
import { builtOffers } from "./starter-built.js"
import { powershell5 } from "./strict.js"
import { confirmCheck, packageManager, starterLabel, VerifyError, workTree } from "./verify.js"
import { projectKey } from "./runrecord.js"

// A starter check (Harness 4.0 H4-01) for a project that has none: a few things it does today, seen from outside, that
// the person reads, edits and confirms. These pages open without a console error, this command prints this, this address
// answers this. Confirmed, it is the project's check like any other, and its passes say "starter check: N behaviours".
//
// - Only on this computer: pages from a server of ours on 127.0.0.1, an app started on a free port and stopped again.
//   Nothing is started while an address in the project's env files points at a hosted database (WD-22).
// - What Kriya runs without being told to is read first: a script whose whole code only computes and prints.
// - A behaviour is proposed after it was seen twice, the same both times. One that would change tomorrow isn't.
//
// A built app or a command-line tool is only offered (F4-08, src/starter-built.js): its own code runs when the person
// says `kriya verify starter start`, not before.
//
// shortcut: pages are plain HTML files, and scripts are JavaScript and Python. Everything else is one
// `kriya verify starter add` away; add a language here when projects in it turn up without a check.

export const STARTER_COMMAND = "kriya verify starter run"
const MAX = { pages: 5, commands: 3, endpoints: 4 }
const MAX_OUTPUT = 8 * 1024
const COMMAND_MS = 20_000
export const APP_SECONDS = 20
export const DESKTOP = { name: "desktop", width: 1280, height: 800 }

const slashes = (path) => path.replaceAll("\\", "/")
const read = (file) => {
  try {
    return statSync(file).size < 1_000_000 ? readFileSync(file, "utf8") : ""
  } catch {
    return ""
  }
}

/* ───────────────── looking ───────────────── */

const TYPES = { ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".webm": "video/webm", ".txt": "text/plain", ".xml": "application/xml", ".webmanifest": "application/manifest+json" }

/** A folder's web files on 127.0.0.1, for as long as `use` runs: no dot files, nothing outside the folder */
export async function served(folder, use) {
  const root = safeRealpath(folder)
  const server = createServer((req, res) => {
    let path
    try {
      path = decodeURIComponent(new URL(req.url, "http://x").pathname)
    } catch {
      path = "/."
    }
    const wanted = join(root, path.endsWith("/") ? `${path}index.html` : path)
    const type = TYPES[extname(wanted).toLowerCase()]
    const file = existsSync(wanted) ? safeRealpath(wanted) : ""
    if (!type || /[\\/]\./.test(path) || !slashes(file).startsWith(`${slashes(root)}/`) || !statSync(file).isFile()) return res.writeHead(404).end()
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" })
    createReadStream(file).on("error", () => res.destroy()).pipe(res)
  })
  await new Promise((done, fail) => server.on("error", fail).listen(0, "127.0.0.1", done))
  try {
    return await use(`http://127.0.0.1:${server.address().port}`)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

/** What a command prints, without what differs between computers and folders */
export const plain = (output, root) => {
  let text = String(output ?? "").replace(/\r\n?/g, "\n").replace(/\x1b\[[0-9;]*m/g, "")
  for (const name of root ? new Set([root, slashes(root)]) : []) text = text.replaceAll(name, "<project>")
  return text.replace(/[ \t]+$/gm, "").trim()
}

const quoted = (path) => (process.platform === "win32" ? `& "${path}"` : `'${path.replaceAll("'", "'\\''")}'`)
const starterFile = fileURLToPath(new URL("../bundle/starter-app.js", import.meta.url))
// Import only the bytes we checked, even if the workspace copy was replaced.
const loadStarter = digest => [
  "const b=require('node:fs').readFileSync(process.argv[1])",
  `if(require('node:crypto').createHash('sha256').update(b).digest('hex')!=='${digest}')throw Error('Starter helper changed')`,
  "import('data:text/javascript;base64,'+b.toString('base64'))",
].join(";")
export const appCommand = (app, file = starterFile, helper = readFileSync(starterFile)) => {
  const args = Buffer.from(JSON.stringify({ seconds: APP_SECONDS, ...app })).toString("base64url")
  const digest = createHash("sha256").update(helper).digest("hex")
  return `${quoted(process.execPath)} -e "${loadStarter(digest)}" ${quoted(file).replace(/^& /, "")} ${args}`
}

// The sandbox hides the package and may give the shell a private /tmp.
export async function runApp(run, app, options) {
  const file = `.kriya-starter-${randomUUID()}`
  const path = join(options.workdir, file)
  const helper = readFileSync(starterFile)
  writeFileSync(path, helper, { flag: "wx", mode: 0o600 })
  try {
    return await run(appCommand(app, file, helper), options)
  } finally {
    rmSync(path, { force: true })
  }
}

/** What bundle/starter-app.js said about an app */
export function toldBy(r, root) {
  try {
    return JSON.parse(/^kriya-starter:(.*)$/m.exec(r.output)[1])
  } catch {
    return { error: errorLine(plain(r.output, root)).slice(0, 300) || "no answer" }
  }
}

const shapeOf = (body) => {
  try {
    const value = JSON.parse(body)
    return value && typeof value === "object" ? (Array.isArray(value) ? "a list" : Object.keys(value).sort().join(", ")) : typeof value
  } catch {
    return undefined
  }
}

/** Every behaviour as it is now: { problem } where it can't be seen, else what was seen */
async function look(behaviours, { root, run, browser }) {
  const seen = new Map()
  const pages = behaviours.filter((b) => b.kind === "page")
  if (pages.length) {
    const open = browser ?? (await import("./gates/page.js")).withGateBrowser
    const result = await open(async (visit) => {
      for (const site of new Set(pages.map((p) => p.site)))
        await served(join(root, site), async (origin) => {
          for (const page of pages.filter((p) => p.site === site)) {
            const r = await visit(`${origin}/${page.path.split("/").map(encodeURIComponent).join("/")}`, { viewport: DESKTOP, onlyHere: true })
            // A missing file of the page's own is in `failed`, with its address
            const errors = (r.consoleErrors ?? []).map((e) => e.replaceAll(origin, "")).filter((e) => !/^Failed to load resource: the server responded/.test(e))
            seen.set(page, r.unreachable ? { problem: `didn't open: ${r.unreachable}` } : r.status >= 400 ? { problem: "isn't there" } : { errors, failed: r.failed.map((f) => f.replaceAll(origin, "")), blank: Boolean(r.blank), refused: r.refused ?? [] })
          }
        })
    })
    if (result.unavailable) for (const page of pages) seen.set(page, { problem: `couldn't be opened: ${result.unavailable}` })
  }
  for (const b of behaviours.filter((x) => x.kind === "command")) {
    const r = await run(b.command, { workdir: root, timeoutMs: COMMAND_MS })
    if (r.aborted) return { aborted: true }
    seen.set(b, r.timedOut ? { problem: `took longer than ${COMMAND_MS / 1000} seconds` } : { exitCode: r.exitCode, output: plain(r.output, root) })
  }
  for (const b of behaviours.filter((x) => x.kind === "scenario")) seen.set(b, await (await import("./scenario.js")).replay(b, { root, run, browser }))
  const apps = behaviours.filter((b) => b.kind === "endpoint")
  const hosted = apps.length ? hostedDatabase(root) : null
  for (const start of new Set(apps.map((b) => b.start))) {
    const mine = apps.filter((b) => b.start === start)
    if (hosted) {
      for (const b of mine) seen.set(b, { problem: `wasn't started: ${hosted.variable} in ${hosted.file} isn't on this computer` })
      continue
    }
    const r = await runApp(run, { start, paths: [...new Set(mine.map((b) => b.path))] }, { workdir: root, timeoutMs: (APP_SECONDS + 40) * 1000 })
    if (r.aborted) return { aborted: true }
    const told = toldBy(r, root)
    for (const b of mine) {
      const a = told.answers?.[b.path]
      seen.set(b, told.error || !a || a.error ? { problem: `didn't start: ${told.error ?? a?.error ?? "no answer"}` } : { status: a.status, type: a.type, ...(a.location && { location: a.location }), ...(a.body !== undefined && { body: plain(a.body, root), shape: shapeOf(a.body) }) })
    }
  }
  return { seen }
}

/* ───────────────── saying and judging ───────────────── */

/** The words of a page as served: no scripts, styles or tags, where a dev server puts what differs each time */
export const visible = (html) => String(html ?? "").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<[^>]*>/gi, " ").replace(/\s+/g, " ").trim()

const firstLine = (text) => {
  const line = text.split("\n")[0]
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}
const lines = (text) => {
  const n = text.split("\n").length
  return `${n} line${n === 1 ? "" : "s"}`
}

/** One behaviour in words, as the person reads it before confirming */
export function describe(b) {
  if (b.kind === "scenario") return `"${b.name}": ${b.steps.join(", ")}${b.app ? ` (in \`${b.app}\`)` : ""}`
  if (b.kind === "page") return `${b.site === "." ? "" : `${b.site}/`}${b.path} opens, shows something, and has no ${b.errors.length || b.failed.length ? "new " : ""}console errors or missing files`
  if (b.kind === "command") return `\`${b.command}\` prints what it prints today (${lines(b.output)}: "${firstLine(b.output)}")${b.exitCode ? ` and exits ${b.exitCode}` : ""}`
  if (b.text !== undefined) return `${b.path} of \`${b.start}\` answers ${b.status} and shows what it shows today ("${firstLine(b.text)}")`
  if (b.drawn) return `${b.path} of \`${b.start}\` answers ${b.status} (what a browser draws on it isn't looked at)`
  return `${b.path} of \`${b.start}\` answers ${b.status}${b.body !== undefined ? ` with what it answers today ("${firstLine(b.body)}")` : b.shape ? ` with ${b.shape === "a list" ? b.shape : `the fields ${b.shape}`}` : ""}`
}

/** Where two texts part, so a long output isn't repeated */
function parted(was, is) {
  const [a, b] = [was.split("\n"), is.split("\n")]
  const at = a.findIndex((line, i) => line !== b[i])
  const from = at < 0 ? a.length : at
  const some = (list) => list.slice(from, from + 5).join("\n").slice(0, 600) || "(nothing)"
  return `from line ${from + 1}, it was:\n${some(a)}\nand is now:\n${some(b)}`
}

/** What's wrong with a behaviour now, or undefined */
function wrong(b, now) {
  if (now.problem) return now.problem
  if (b.kind === "scenario") return now.ok ? undefined : `stopped at step ${now.steps.length} of ${now.of}, ${now.steps.at(-1).text}: ${now.steps.at(-1).why}`
  if (b.kind === "page") {
    if (now.blank) return "shows nothing"
    const fresh = [...now.errors.filter((e) => !b.errors.includes(e)).map((e) => `console error: ${e}`), ...now.failed.filter((f) => !b.failed.includes(f)).map((f) => `missing file: ${f}`)]
    const calls = now.refused.length ? ` (Kriya blocked its call to ${[...now.refused].sort().join(", ")}: a starter check stays on this computer)` : ""
    return fresh.length ? `${fresh.slice(0, 6).join("; ")}${calls}` : undefined
  }
  if (b.kind === "command") {
    if (now.exitCode !== b.exitCode) return `exited ${now.exitCode ?? "without a code"}, not ${b.exitCode}${now.output ? `:\n${now.output.slice(-800)}` : ""}`
    return now.output === b.output ? undefined : `printed something else; ${parted(b.output, now.output)}`
  }
  if (now.status !== b.status) return `answered ${now.status}, not ${b.status}`
  if (b.text !== undefined) return visible(now.body) === b.text ? undefined : `shows something else; ${parted(b.text, visible(now.body))}`
  if (b.body !== undefined) return now.body === b.body ? undefined : `answered something else; ${parted(b.body, now.body ?? "")}`
  return b.shape && now.shape !== b.shape ? `answered with other fields: ${now.shape ?? "not JSON"}, not ${b.shape}` : undefined
}

const nameOf = (b) => (b.kind === "scenario" ? `"${b.name}"` : b.kind === "page" ? (b.site === "." ? b.path : `${b.site}/${b.path}`) : b.kind === "command" ? `\`${b.command}\`` : `${b.path} of \`${b.start}\``)

/**
 * The confirmed starter check, run: exit 0 only when every behaviour is as it was.
 * @param {{ behaviours: any[] }} starter
 * @param {{ root: string, run: (command: string, limits: { workdir: string, timeoutMs: number }) => Promise<any>, browser?: Function }} host
 */
export async function runStarter({ behaviours }, host) {
  const { seen, aborted } = await look(behaviours, host)
  if (aborted) return { exitCode: null, timedOut: false, aborted: true, output: "" }
  const rows = behaviours.map((b) => ({ b, why: wrong(b, seen.get(b)) }))
  const failed = rows.filter((r) => r.why)
  const output = failed.length
    ? [`${starterLabel(behaviours.length)}, ${failed.length} not as it was:`, ...failed.map(({ b, why }) => `- ${nameOf(b)} ${why}`), "If the person asked for exactly this difference, don't undo it: tell them which behaviour changed. Only they can record the new one (kriya verify starter, then kriya verify starter use)."].join("\n")
    : rows.map(({ b }) => `ok ${nameOf(b)}`).join("\n")
  return { exitCode: failed.length ? 1 : 0, timedOut: false, output }
}

/* ───────────────── finding something to propose ───────────────── */

const BUILDERS = /^(?:vite|next|nuxt|astro|parcel|webpack|gatsby|react-scripts|@angular\/cli|@sveltejs\/kit|@remix-run\/dev|@11ty\/eleventy|snowpack|expo|@vue\/cli-service)$/
const SITES = [".", "public", "site", "www", "docs", "static", "web", "html", "src", "app"]
/** The folder with the project's front page, or undefined */
export const siteOf = (root) => SITES.find((dir) => existsSync(join(root, dir, "index.html")))

function pagesOf(root, pkg, skipped) {
  const site = siteOf(root) ?? (readdirSync(root).some((f) => /\.html?$/i.test(f)) ? "." : undefined)
  if (!site) return []
  const builder = Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).find((d) => BUILDERS.test(d))
  const files = readdirSync(join(root, site)).filter((f) => /\.html?$/i.test(f)).sort((a, b) => Number(b === "index.html") - Number(a === "index.html") || a.localeCompare(b))
  if (builder) {
    skipped.push({ what: site === "." ? files[0] : `${site}/${files[0]}`, why: `${builder} builds it, so it only works through the app; kriya verify starter start starts it when it is offered below, or add it with kriya verify starter add --app "<how you start it>" /` })
    return []
  }
  // A template shows its own placeholders until a server fills them in
  return files.filter((f) => !/\{\{|\{%|<\?php|<%/.test(read(join(root, site, f)))).slice(0, MAX.pages).map((path) => ({ kind: "page", site, path }))
}

const CALM = new Set(["assert", "buffer", "crypto", "events", "fs", "fs/promises", "module", "os", "path", "querystring", "readline", "stream", "string_decoder", "url", "util", "zlib"])
const CALM_PY = new Set(["__future__", "abc", "argparse", "array", "base64", "bisect", "calendar", "cmath", "collections", "copy", "csv", "dataclasses", "decimal", "difflib", "enum", "fractions", "functools", "hashlib", "heapq", "html", "io", "itertools", "json", "math", "operator", "os", "pathlib", "pprint", "re", "statistics", "string", "sys", "textwrap", "typing", "unicodedata", "xml"])
const SERVERS = new Set(["http", "express", "koa", "@koa/router", "fastify", "hono", "@hono/node-server", "cors", "compression", "morgan", "body-parser", "cookie-parser", "helmet"])
// Writing, starting programs, reaching the network, or code from text
const ACTS = /\b(?:writeFile|appendFile|createWriteStream|unlink|rm|rmdir|mkdir|mkdtemp|rename|copyFile|cp|truncate|chmod|chown|symlink|utimes|open)(?:Sync)?\s*\(|\bfetch\s*\(|\bWebSocket\b|\beval\s*\(|\bnew\s+Function\b|\bimport\s*\(|\bprocess\.(?:kill|binding|dlopen|chdir)\b|\brequire\s*\(\s*[^"'\s]/
const ACTS_PY = /\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?["'][^"']*[wax+]|\.(?:write_text|write_bytes|unlink|mkdir|rmdir|rename|replace_file|touch|chmod|symlink_to)\s*\(|\bos\.(?!path\b|sep\b|linesep\b|getcwd\b|listdir\b|walk\b|scandir\b|fspath\b)\w+|\b(?:eval|exec|__import__|compile|input)\s*\(/
const DRIFTS = /\bnew\s+Date\s*(?:\(\s*\)|;|\.)|\bDate\.now\b|\bDate\s*\(\s*\)|\bMath\.random\b|\brandom(?:UUID|Bytes|Int)\b|\bperformance\.now\b|\bhrtime\b|\bos\.(?:hostname|uptime|freemem|tmpdir|homedir|cpus)\b/
const DRIFTS_PY = /^\s*(?:import|from)\s+(?:random|time|datetime|uuid|secrets|platform|getpass|socket)\b/m
const JS_IMPORT = /(?:from\s*|import\s+|require\(\s*|import\(\s*)["']([^"']+)["']/g
const PY_IMPORT = /^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import|import[ \t]+([^\n#]+))/gm

/** Why a script isn't run without being asked for, or undefined when all of its code only computes and prints */
function notCalm(graph, rel, allowed = new Set()) {
  const seen = new Set()
  const queue = [rel]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    if (seen.size > 40) return "it uses many files"
    const text = graph.text(file)
    const py = file.endsWith(".py")
    const local = [...(graph.importsOf.get(file) ?? [])]
    queue.push(...local)
    if ((py ? ACTS_PY : ACTS).test(text)) return `${file} may write files, start programs or use the network`
    for (const m of text.matchAll(py ? PY_IMPORT : JS_IMPORT))
      for (const name of py ? (m[1] ? [m[1]] : m[2].split(",").map((n) => n.trim().split(/\s+/)[0])) : [m[1]]) {
        if (name.startsWith(".")) {
          if (!py && !/\.json$/.test(name) && !local.length) return `${file} imports ${name}, which Kriya can't find`
          continue
        }
        const top = py ? name.split(".")[0] : name.replace(/^node:/, "")
        if (py ? CALM_PY.has(top) || local.some((f) => slashes(f).split("/").some((p) => p.replace(/\.py$/, "") === top)) : CALM.has(top) || allowed.has(top) || local.some((f) => f.includes(top.replace(/^[@~]\//, "")))) continue
        return `${file} uses ${top}${!py && builtinModules.includes(top) ? "" : ", a package"}`
      }
    if (!allowed.size && (py ? DRIFTS_PY : DRIFTS).test(text)) return `${file} uses the date, a random number or this computer's name, so it can print something else tomorrow`
  }
  return undefined
}

const PRINTS = /\bconsole\.log\s*\(|\bprocess\.stdout\.write\s*\(|^\s*print\s*\(|\bprint\s*\(/m
const SERVES = /\.listen\s*\(|\bserve\s*\(/
const interpreter = (file) => (file.endsWith(".py") ? (process.platform === "win32" ? "python" : "python3") : "node")

function commandsOf(root, graph, skipped) {
  const readme = readdirSync(root).filter((f) => /^readme(?:\.\w+)?$/i.test(f)).map((f) => read(join(root, f))).join("\n")
  const top = graph.files.filter((f) => /^[^/\\]+\.(?:[cm]?js|py)$/.test(f) && !isTest(f) && !/\.config\.|^(?:setup|conftest)\.py$|rc\.[cm]?js$/.test(f) && !graph.importedBy.get(f)?.size)
  const found = []
  for (const file of top) {
    const text = graph.text(file)
    if (!PRINTS.test(text) || SERVES.test(text)) continue
    const why = notCalm(graph, file)
    if (why) {
      skipped.push({ what: file, why: `${why}; add it yourself if it is safe to run at any time` })
      continue
    }
    // As the README runs it, arguments and all
    const uses = [...readme.matchAll(new RegExp(`^\\s*(?:[$>]\\s*)?(?:node|python3?)\\s+(?:\\./)?${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}((?:[ \\t]+[\\w./=:,-]+)*)[ \\t]*$`, "gm"))].map((m) => m[1].trim().replace(/\s+/g, " "))
    for (const args of [...new Set(uses.length ? uses : [""])].slice(0, 2)) found.push({ kind: "command", command: [interpreter(file), file, args].filter(Boolean).join(" ") })
  }
  return found.slice(0, MAX.commands)
}

function appOf(root, graph, pkg, skipped) {
  const started = /^node(?:\s+--[\w=-]+)*\s+(?:\.\/)?([\w./-]+\.[cm]?js)$/.exec(pkg?.scripts?.start ?? "")?.[1]
  const file = [started, "server.js", "app.js", "index.js", "server.mjs", "src/server.js", "src/index.js"].find((f) => f && graph.files.includes(f) && SERVES.test(graph.text(f)))
  if (!file) return []
  const text = [file, ...(graph.importsOf.get(file) ?? [])].map(graph.text).join("\n")
  const skip = (why) => (skipped.push({ what: file, why }), [])
  const hosted = hostedDatabase(root)
  if (hosted) return skip(`it isn't started: ${hosted.variable} in ${hosted.file} isn't on this computer`)
  if (!/process\.env\.PORT|process\.env\[["']PORT/.test(text)) return skip('it doesn\'t take its port from PORT; add it with kriya verify starter add --app "<how you start it on {port}>" /')
  const why = notCalm(graph, file, SERVERS)
  if (why) return skip(`${why}, so Kriya doesn't start it unasked; add it with kriya verify starter add --app "node ${file}" /`)
  const paths = [...text.matchAll(/\.get\(\s*["'`](\/[\w/.-]*)["'`]|(?:url|pathname)\s*===?\s*["'`](\/[\w/.-]*)["'`]/g)].map((m) => m[1] ?? m[2])
  return [...new Set(paths.length ? paths : ["/"])].slice(0, MAX.endpoints).map((path) => ({ kind: "endpoint", start: `node ${file}`, path }))
}

/** Today's date as programs print it: a check that holds it is red tomorrow */
function dated(text, now = new Date()) {
  const [y, m, d] = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  const two = (n) => String(n).padStart(2, "0")
  const month = now.toLocaleString("en", { month: "short" })
  return [`${y}-${two(m)}-${two(d)}`, now.toISOString().slice(0, 10), `${two(d)}/${two(m)}/${y}`, `${m}/${d}/${y}`, `${d}/${m}/${y}`, `${month} ${two(d)} ${y}`, `${month} ${d}, ${y}`, `${d} ${month} ${y}`].some((t) => text.includes(t))
}

/** What was seen twice, as a behaviour; or why it can't be one */
function kept(spec, a, b, asked) {
  if (a.problem || b.problem) return { why: a.problem ?? b.problem }
  if (spec.kind === "scenario") return a.ok && b.ok ? { behaviour: spec } : { why: `it ${wrong(spec, a) ?? wrong(spec, b)}` }
  if (spec.kind === "page") {
    if (a.blank) return { why: "it shows nothing" }
    if (!asked && a.refused.length) return { why: `it calls ${[...a.refused].sort().join(" and ")}, which isn't on this computer` }
    if (!asked && (a.errors.length || a.failed.length)) return { why: `it already has ${a.failed.length ? `a missing file (${a.failed[0]})` : `a console error (${firstLine(a.errors[0])})`}; fix it first, or add it as it is` }
    return { behaviour: { ...spec, errors: [...new Set([...a.errors, ...b.errors])], failed: [...new Set([...a.failed, ...b.failed])] } }
  }
  if (spec.kind === "command") {
    if (!asked && a.exitCode !== 0) return { why: `it exits ${a.exitCode ?? "without a code"}` }
    if (!a.output) return { why: "it prints nothing" }
    if (a.output !== b.output || a.exitCode !== b.exitCode) return { why: "it prints something else each time" }
    if (a.output.length > MAX_OUTPUT) return { why: `it prints more than ${MAX_OUTPUT / 1024} KB` }
    if (dated(a.output)) return { why: "it prints today's date, so it would fail tomorrow" }
    return { behaviour: { ...spec, exitCode: a.exitCode, output: a.output } }
  }
  if (!asked && (a.status === 401 || a.status === 403 || (a.status >= 300 && a.status < 400 && /log-?in|sign-?in|auth/i.test(a.location ?? "")))) return { why: `it is behind a login (it answers ${a.status}), so it isn't covered` }
  if (!asked && a.status >= 400) return { why: `it answers ${a.status}` }
  if (a.status !== b.status) return { why: "it answers something else each time" }
  // A page of a built app is held by its words: its markup carries build names and times
  if (spec.by === "app" && a.type === "text/html") {
    const [one, two] = [visible(a.body), visible(b.body)]
    if (a.body === undefined || b.body === undefined) return { why: "it is too large to compare" }
    if (one !== two) return { why: "it shows something else each time" }
    if (dated(one)) return { why: "it shows today's date, so it would fail tomorrow" }
    return { behaviour: { ...spec, status: a.status, ...(one && one.length <= MAX_OUTPUT ? { text: one } : { drawn: true }) } }
  }
  const whole = a.body !== undefined && a.body === b.body && a.body.length <= MAX_OUTPUT && !dated(a.body)
  return { behaviour: { ...spec, status: a.status, ...(whole ? { body: a.body } : a.shape && a.shape === b.shape && { shape: a.shape }) } }
}

async function record(specs, host, asked) {
  if (!specs.length) return []
  const [one, two] = [await look(specs, host), await look(specs, host)]
  if (one.aborted || two.aborted) throw new VerifyError("Stopped; nothing was recorded.")
  return specs.map((spec) => ({ spec, ...kept(spec, one.seen.get(spec), two.seen.get(spec), asked || spec.by === "person") }))
}

/* ───────────────── the draft ───────────────── */

const draftFile = (root) => join(kriyaHome(), "starter", `${projectKey(root)}.json`)

/** The project's proposal, not a check until the person confirms it */
export function readDraft(cwd) {
  const root = projectRoot(cwd)
  try {
    const draft = JSON.parse(readFileSync(draftFile(root), "utf8"))
    if (Array.isArray(draft.behaviours)) return draft
  } catch {
    // None yet
  }
  return { version: 1, root, behaviours: [], skipped: [] }
}
export function writeDraft(root, draft) {
  mkdirSync(join(kriyaHome(), "starter"), { recursive: true, mode: 0o700 })
  writeAtomic(draftFile(root), `${JSON.stringify(draft, null, 2)}\n`)
  return draft
}

/** What a behaviour is about, without what was seen */
const specOf = ({ kind, name, steps, app, site, path, command, start, by }) => ({ kind, ...(name && { name, steps }), ...(app && { app }), ...(site && { site }), ...(path && { path }), ...(command && { command }), ...(start && { start }), ...(by && { by }) })
const same = (a, b) => JSON.stringify({ ...specOf(a), by: undefined }) === JSON.stringify({ ...specOf(b), by: undefined })

/**
 * Looks at the project as it is now and proposes what could be held. What the person added is recorded again.
 * @param {{ cwd: string, run: Function, browser?: Function, now?: () => Date }} host
 */
export async function proposeStarter({ cwd, run, browser, now = () => new Date() }) {
  const root = projectRoot(cwd)
  const mine = readDraft(root).behaviours.filter((b) => b.by === "person").map(specOf)
  const skipped = []
  let pkg
  try {
    pkg = JSON.parse(read(join(root, "package.json")))
  } catch {
    // None, or not one npm could read
  }
  const graph = importGraph(root)
  const found = [...pagesOf(root, pkg, skipped), ...commandsOf(root, graph, skipped), ...appOf(root, graph, pkg, skipped)].filter((s) => !mine.some((m) => same(m, s)))
  const seen = await record([...found, ...mine], { root, run, browser })
  for (const { spec, why } of seen) if (why) skipped.push({ what: nameOf(spec), why })
  const behaviours = seen.flatMap((s) => (s.behaviour ? [s.behaviour] : []))
  // What the person started once stays as it was seen then: looking again would start their app unasked
  const started = readDraft(root).behaviours.filter((b) => b.by === "app" && !behaviours.some((x) => same(x, b)))
  const offers = offersOf(root, pkg, [...behaviours, ...started])
  if (offers.why) skipped.push({ what: "the app", why: offers.why })
  return writeDraft(root, { version: 1, root, at: now().toISOString(), behaviours: [...behaviours, ...started], skipped: skipped.slice(0, 12), ...((offers.app || offers.commands.length) && { offers: { ...(offers.app && { app: offers.app }), commands: offers.commands } }) })
}

/** What needs the person's yes, without what is already held */
function offersOf(root, pkg, held) {
  const { app, commands, why } = builtOffers(root, pkg, packageManager(root))
  const kept = (spec) => held.some((b) => b.kind === spec.kind && (b.command ?? b.path) === (spec.command ?? spec.path))
  const hosted = app && hostedDatabase(root)
  return {
    app: app && !hosted && !held.some((b) => b.kind === "endpoint") ? app : undefined,
    commands: commands.filter((command) => !kept({ kind: "command", command })),
    why: hosted ? `it isn't started: ${hosted.variable} in ${hosted.file} isn't on this computer` : why,
  }
}

/**
 * The person's yes to what was offered: run, twice each, and what holds is added.
 * @param {{ cwd: string, run: Function, browser?: Function }} host
 */
export async function startStarter({ cwd, run, browser }) {
  const draft = readDraft(cwd)
  const { app, commands = [] } = draft.offers ?? {}
  if (!app && !commands.length) throw new VerifyError("There's nothing waiting to be started: kriya verify starter looks first.")
  const specs = [...(app?.paths ?? []).map((path) => ({ kind: "endpoint", start: app.start, path, by: "app" })), ...commands.map((command) => ({ kind: "command", command, by: "app" }))]
  const seen = await record(specs, { root: draft.root, run, browser })
  const added = seen.flatMap((s) => (s.behaviour ? [s.behaviour] : []))
  const skipped = [...draft.skipped.filter((s) => s.what !== "the app"), ...seen.flatMap((s) => (s.why ? [{ what: nameOf(s.spec), why: s.why }] : []))]
  const { offers: _done, ...rest } = draft
  return writeDraft(draft.root, { ...rest, behaviours: [...draft.behaviours.filter((b) => !added.some((a) => same(a, b))), ...added], skipped: skipped.slice(-12) })
}

/**
 * The person adds what the project does today: a command, a page, or an app's addresses.
 * @param {string} cwd
 * @param {{ command?: string, page?: string, app?: string, paths?: string[] }} what
 */
export async function addStarter(cwd, { command, page, app, paths = ["/"] }, host) {
  const root = projectRoot(cwd)
  const text = (command ?? app ?? "").trim()
  if ((command !== undefined || app !== undefined) && (!text || text.length > 500 || /[\r\n]/.test(text))) throw new VerifyError("A command is one line of at most 500 characters.")
  if (page !== undefined && (!/\.html?$/i.test(page) || !existsSync(join(root, page)))) throw new VerifyError(`There's no page ${page} here: name an .html file from the project's folder.`)
  if (app !== undefined && !paths.every((p) => /^\/[^\s]*$/.test(p))) throw new VerifyError("An app's addresses start with /, for example / and /health.")
  // Its own folder is the site's top, unless the site's index.html is above it
  const at = page === undefined ? undefined : slashes(page).replace(/^\.\//, "")
  const site = at && (SITES.find((s) => s !== "." && at.startsWith(`${s}/`) && existsSync(join(root, s, "index.html"))) ?? ".")
  const specs = at ? [{ kind: "page", site, path: site === "." ? at : at.slice(site.length + 1), by: "person" }] : command !== undefined ? [{ kind: "command", command: text, by: "person" }] : paths.map((path) => ({ kind: "endpoint", start: text, path, by: "person" }))
  const seen = await record(specs, { root, ...host }, true)
  const bad = seen.find((s) => s.why)
  if (bad) throw new VerifyError(`${nameOf(bad.spec)} can't be held to: ${bad.why}.`)
  const draft = readDraft(root)
  const added = seen.map((s) => s.behaviour)
  writeDraft(root, { ...draft, at: draft.at ?? new Date().toISOString(), behaviours: [...draft.behaviours.filter((b) => !added.some((a) => same(a, b))), ...added] })
  return added
}

/** The person takes one out */
export function dropStarter(cwd, n) {
  const draft = readDraft(cwd)
  const gone = draft.behaviours[n - 1]
  if (!gone) throw new VerifyError(`There's no behaviour ${n}; kriya verify starter lists them.`)
  writeDraft(draft.root, { ...draft, behaviours: draft.behaviours.filter((b) => b !== gone) })
  return gone
}

/** The person confirms the draft (or only these of it): from now on it is the project's check */
export function useStarter(cwd, picked = readDraft(cwd).behaviours) {
  if (!picked.length) throw new VerifyError("There's nothing to confirm yet: kriya verify starter proposes some, and kriya verify starter add \"<command>\" adds one.")
  return confirmCheck(cwd, STARTER_COMMAND, undefined, { starter: { behaviours: picked } })
}

/** What Kriya's detectors and secret rules see in the changed files: told beside "not checked", never a pass or a fail */
export async function findingsNow(cwd, detectors = []) {
  const changed = (await workTree(cwd))?.changed ?? []
  if (!changed.length) return []
  const [{ changedFiles, detect, inProject }, { findSecrets }] = await Promise.all([import("./gates/index.js"), import("./gates/detectors.js")])
  const root = projectRoot(cwd)
  const files = await changedFiles(root, changed.slice(0, 60))
  const found = [...files.flatMap((f) => findSecrets(f).map((s) => ({ path: f.path, ...s }))), ...detect(files, detectors, { inProject: inProject(root) })]
  return found.slice(0, 6).map((f) => `${f.path}:${f.line} ${f.why}`)
}

/** A command in the person's own terminal; in a session the loop's sandboxed runner takes this place */
export function personRun(command, { workdir, timeoutMs = COMMAND_MS, env }) {
  return new Promise((done) => {
    let output = ""
    let timedOut = false
    const win = process.platform === "win32"
    const child = spawn(powershell5(command, "powershell.exe"), { shell: win ? "powershell.exe" : "/bin/sh", cwd: workdir, ...(env && { env: { ...process.env, ...env } }), windowsHide: true, detached: !win, stdio: ["ignore", "pipe", "pipe"] })
    const timer = setTimeout(() => {
      timedOut = true
      if (win) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
      else
        try {
          process.kill(-child.pid, "SIGTERM")
        } catch {
          // Gone already
        }
    }, timeoutMs)
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output = (output + chunk).slice(0, 200_000)))
    child.on("error", (error) => (clearTimeout(timer), done({ exitCode: null, timedOut: false, output: error.message })))
    child.on("close", (exitCode) => (clearTimeout(timer), done({ exitCode, timedOut, output })))
  })
}
