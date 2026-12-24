import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

import { isTest } from "./test-files.js"

// A built app or a command-line tool (Harness 4.x F4-08): what a starter check could look at, worked out from the files
// alone. Nothing here runs anything: the person's `kriya verify starter start` is what starts it (src/starter.js).
//
// shortcut: Vite, Next and servers that take their port from PORT; routes written out in the source (a path with a
// parameter is left out). A page is what the server answers, not what a browser draws from it.

const MAX_PATHS = 5
const PAGE_FILE = /^page\.(?:[cm]?[jt]sx?)$/
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/

const read = (file) => {
  try {
    return statSync(file).size < 1_000_000 ? readFileSync(file, "utf8") : ""
  } catch {
    return ""
  }
}

function filesUnder(dir, depth = 6, out = []) {
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= 500 || entry.name === "node_modules" || entry.name.startsWith(".")) continue
    if (entry.isDirectory()) depth && filesUnder(join(dir, entry.name), depth - 1, out)
    else out.push(join(dir, entry.name))
  }
  return out
}

/** Next's folders, app router and pages router: the addresses with nothing to fill in */
function nextPaths(root) {
  const paths = []
  for (const base of ["app", "src/app"])
    for (const file of filesUnder(join(root, base))) {
      const parts = file.slice(join(root, base).length + 1).split(/[\\/]/)
      if (!PAGE_FILE.test(parts.pop())) continue
      // (groups) aren't in the address; [parameters], @slots and _private folders aren't pages to ask for
      if (parts.some((p) => /^[[@_]/.test(p))) continue
      paths.push(`/${parts.filter((p) => !p.startsWith("(")).join("/")}`)
    }
  for (const base of ["pages", "src/pages"])
    for (const file of filesUnder(join(root, base))) {
      const rel = file.slice(join(root, base).length + 1).replaceAll("\\", "/")
      if (!CODE.test(rel) || /(?:^|\/)[_[]|^api\//.test(rel) || isTest(rel)) continue
      paths.push(`/${rel.replace(/\.[^.]+$/, "").replace(/(?:^|\/)index$/, "")}`)
    }
  return paths
}

/** Routes written in the source of a single-page app (react-router, vue-router) */
const routedPaths = (root) =>
  filesUnder(join(root, "src"))
    .filter((f) => CODE.test(f) && !isTest(f.slice(root.length + 1).replaceAll("\\", "/")))
    .flatMap((f) => [...read(f).matchAll(/(?:<Route\b[^>]*?\bpath=\{?|\bpath\s*:\s*)["'](\/[\w/.-]*)["']/g)].map((m) => m[1]))

const paths = (found) => [...new Set(["/", ...found.map((p) => p.replace(/(?<=.)\/$/, ""))])].sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, MAX_PATHS)

/** How the app is started, as the project's own scripts do it, on a port Kriya picks */
function appOffer(root, pkg, pm) {
  const scripts = pkg.scripts ?? {}
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const own = (name, word) => typeof scripts[name] === "string" && new RegExp(`^(?:\\w+=\\S+\\s+)*${word}(?=\\s|$)`).test(scripts[name])
  // npm needs `--` before a script's own arguments; the others pass `--` on to the script
  const run = (script, args) => `${pm === "npm" ? "npm run" : pm === "yarn" ? "yarn" : `${pm} run`} ${script}${args ? `${pm === "npm" ? " --" : ""} ${args}` : ""}`
  if (deps.next && (own("dev", "next dev") || own("start", "next start"))) {
    // A build that is there looks the same each time; the dev server puts the hour into its pages
    const script = own("start", "next start") && existsSync(join(root, ".next", "BUILD_ID")) ? "start" : own("dev", "next dev") ? "dev" : undefined
    return script ? { start: run(script, "-p {port} -H 127.0.0.1"), paths: paths(nextPaths(root)) } : { why: "it needs a build first: build it, then ask again" }
  }
  if (deps.vite && (own("dev", "vite") || own("preview", "vite preview"))) {
    const script = own("preview", "vite preview") && existsSync(join(root, "dist", "index.html")) ? "preview" : own("dev", "vite") ? "dev" : undefined
    return script ? { start: run(script, "--port {port} --strictPort --host 127.0.0.1"), paths: paths(routedPaths(root)) } : { why: "it needs a build first: build it, then ask again" }
  }
  // Anything else has to take its port from PORT, or Kriya can't say where it will be
  const script = ["start", "dev", "preview"].find((name) => typeof scripts[name] === "string")
  if (!script) return undefined
  const file = /^(?:node|nodemon)(?:\s+--[\w=-]+)*\s+(?:\.\/)?([\w./-]+\.[cm]?js)$/.exec(scripts[script])?.[1]
  if (!file) return { why: `\`${scripts[script].slice(0, 80)}\` isn't one Kriya knows how to put on a free port; add it with kriya verify starter add --app "<how you start it on {port}>" /` }
  const text = read(join(root, file))
  if (!/\.listen\s*\(|\bserve\s*\(/.test(text)) return undefined
  if (!/process\.env\.PORT|process\.env\[["']PORT/.test(text)) return { why: `${file} doesn't take its port from PORT` }
  return { start: run(script), paths: paths([...text.matchAll(/\.get\(\s*["'`](\/[\w/.-]*)["'`]/g)].map((m) => m[1])) }
}

/** --help and --version of what the manifest says is a program */
function binOffers(root, pkg) {
  const files = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {})
  return [...new Set(files.filter((f) => typeof f === "string"))]
    .map((f) => f.replace(/^\.\//, ""))
    .filter((f) => /^[\w./-]+\.[cm]?js$/.test(f) && !f.includes("..") && existsSync(join(root, f)))
    .slice(0, 2)
    .flatMap((file) => ["--help", "--version"].map((flag) => `node ${file} ${flag}`))
}

/**
 * What could be looked at with the person's yes: { app: { start, paths } | undefined, commands, why }.
 * @param {string} root
 * @param {any} pkg the manifest, or undefined
 * @param {string} pm the project's package manager
 */
export function builtOffers(root, pkg, pm) {
  if (!pkg) return { commands: [] }
  const app = appOffer(root, pkg, pm)
  return { ...(app?.start && { app }), ...(app?.why && { why: app.why }), commands: binOffers(root, pkg) }
}
